'use client';
// 「医療費」タブ：年間集計・記録一覧・確定申告用CSV・医療機関と家族の管理
import { useEffect, useMemo, useState } from 'react';
import {
  VISIT_TYPES, KUBUNS, TRANSPORTS, FARE_TYPES,
  DEDUCTION_THRESHOLD, summarize, calcTransport, childFareFromAdult, nonDeductibleReasons
} from '../../lib/medical';
import { api, yen, digitsOnly } from './client';

function csvCell(v) {
  return `"${String(v ?? '').replace(/"/g, '""')}"`;
}

// 国税庁「医療費集計フォーム」と同じ列の並び。交通費は「その他の医療費」として別の行にする
const CSV_HEADER = [
  '医療を受けた方の氏名', '病院・薬局などの支払先の名称',
  '診療・治療', '介護保険サービス', '医薬品購入', 'その他の医療費',
  '支払った医療費の額', '左のうち補填される金額', '支払年月日'
];
function csvRow(name, payee, kubun, amount, reimbursed, date) {
  return [
    name, payee,
    kubun === '診療・治療' ? '該当する' : '',
    kubun === '介護保険サービス' ? '該当する' : '',
    kubun === '医薬品購入' ? '該当する' : '',
    kubun === 'その他の医療費' ? '該当する' : '',
    amount, reimbursed, date.replace(/-/g, '/')
  ];
}

export default function MedicalTab({ providers, patients, onMastersChanged, onExpensesChanged }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [filterPatient, setFilterPatient] = useState('all');
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState({});
  const [csvSkipNotice, setCsvSkipNotice] = useState(true);

  // 管理欄
  const [newPatient, setNewPatient] = useState('');
  const [newPatientType, setNewPatientType] = useState('大人');
  const [editingPatientId, setEditingPatientId] = useState(null);
  const [patientName, setPatientName] = useState('');
  const [newProv, setNewProv] = useState({ name: '', fare_adult: '', fare_child: '', transport: '公共交通機関' });
  const [editingProvId, setEditingProvId] = useState(null);
  const [provDraft, setProvDraft] = useState({});

  async function loadRecords(y = year) {
    try {
      const res = await api('/api/medical/records?year=' + y);
      setRecords(res.records || []);
      setError('');
    } catch (err) {
      setError('医療費記録の読み込みに失敗しました。' + (err?.message ? `（${err.message}）` : ''));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { setLoading(true); loadRecords(year); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [year]);

  function flash(msg) {
    setNote(msg);
    setTimeout(() => setNote(''), 3000);
  }

  const sum = useMemo(() => summarize(records), [records]);
  const progress = Math.min(100, (sum.net / DEDUCTION_THRESHOLD) * 100);

  const byPatient = useMemo(() => {
    const map = {};
    records.filter((r) => !r.excluded).forEach((r) => {
      map[r.patient] = (map[r.patient] || 0) + Number(r.amount) + Number(r.transport_amount) - Number(r.reimbursed);
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [records]);
  const byProvider = useMemo(() => {
    const map = {};
    records.filter((r) => !r.excluded).forEach((r) => {
      map[r.provider_name] = (map[r.provider_name] || 0) + Number(r.amount) + Number(r.transport_amount);
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [records]);

  const shown = filterPatient === 'all' ? records : records.filter((r) => r.patient === filterPatient);
  const patientNames = useMemo(() => {
    const names = patients.map((p) => p.name);
    records.forEach((r) => { if (!names.includes(r.patient)) names.push(r.patient); });
    return names;
  }, [patients, records]);

  // ---------- 記録の編集 ----------
  function startEdit(r) {
    setEditingId(r.id);
    setDraft({
      paid_on: r.paid_on, amount: String(r.amount), patient: r.patient, provider_id: r.provider_id,
      visit_type: r.visit_type, kubun: r.kubun, reimbursed: String(r.reimbursed || ''),
      transport_amount: String(r.transport_amount || ''), round_trip: r.round_trip, companions: r.companions,
      in_notice: r.in_notice, excluded: r.excluded, treatment_followed: r.treatment_followed, memo: r.memo || ''
    });
  }
  function recalcTransport() {
    const prov = providers.find((p) => p.id === draft.provider_id);
    if (!prov) return;
    const fareType = patients.find((p) => p.name === draft.patient)?.fare_type || '大人';
    const v = calcTransport({
      fareAdult: prov.fare_adult, fareChild: prov.fare_child, fareType,
      transport: prov.transport, roundTrip: draft.round_trip, companions: draft.companions
    });
    setDraft({ ...draft, transport_amount: String(v) });
  }
  async function saveEdit(r) {
    try {
      await api('/api/medical/records', {
        method: 'PATCH',
        body: JSON.stringify({
          id: r.id,
          ...draft,
          provider_name: draft.provider_id ? undefined : r.provider_name,
          amount: Number(draft.amount) || 0,
          reimbursed: Number(draft.reimbursed) || 0,
          transport_amount: Number(draft.transport_amount) || 0
        })
      });
      setEditingId(null);
      await loadRecords();
      onExpensesChanged();
      flash('保存しました。');
    } catch (err) { setError('保存に失敗しました：' + err.message); }
  }
  async function removeRecord(r) {
    const msg = r.expense_id
      ? `${r.paid_on} ${r.provider_name}（${yen(r.amount)}）を削除します。家計簿の支出も一緒に削除されます。よろしいですか？`
      : `${r.paid_on} ${r.provider_name}（${yen(r.amount)}）を削除します。よろしいですか？`;
    if (!window.confirm(msg)) return;
    try {
      await api(`/api/medical/records?id=${r.id}&withExpense=1`, { method: 'DELETE' });
      await loadRecords();
      if (r.expense_id) onExpensesChanged();
    } catch (err) { setError('削除に失敗しました：' + err.message); }
  }
  async function toggleField(r, field) {
    setRecords((prev) => prev.map((x) => (x.id === r.id ? { ...x, [field]: !x[field] } : x)));
    try { await api('/api/medical/records', { method: 'PATCH', body: JSON.stringify({ id: r.id, [field]: !r[field] }) }); }
    catch (err) { setError('更新に失敗しました：' + err.message); await loadRecords(); }
  }

  // ---------- CSV ----------
  function exportCsv() {
    const target = records
      .filter((r) => !r.excluded && !(csvSkipNotice && r.in_notice))
      .sort((a, b) => a.paid_on.localeCompare(b.paid_on) || a.id - b.id);
    const rows = [];
    target.forEach((r) => {
      rows.push(csvRow(r.patient, r.provider_name, r.kubun, r.amount, r.reimbursed || 0, r.paid_on));
      if (Number(r.transport_amount) > 0) {
        rows.push(csvRow(r.patient, `${r.provider_name}（通院交通費）`, 'その他の医療費', r.transport_amount, 0, r.paid_on));
      }
    });
    // 医療費通知に載っている分を除いても、その分の交通費は通知に載らないので出力する
    if (csvSkipNotice) {
      records
        .filter((r) => !r.excluded && r.in_notice && Number(r.transport_amount) > 0)
        .forEach((r) => rows.push(csvRow(r.patient, `${r.provider_name}（通院交通費）`, 'その他の医療費', r.transport_amount, 0, r.paid_on)));
      rows.sort((a, b) => a[8].localeCompare(b[8]));
    }
    const csv = [CSV_HEADER, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `iryouhi_${year}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ---------- 家族の管理 ----------
  async function addPatient() {
    if (!newPatient.trim()) return;
    try {
      await api('/api/medical/patients', { method: 'POST', body: JSON.stringify({ name: newPatient.trim(), fare_type: newPatientType }) });
      setNewPatient(''); setNewPatientType('大人'); await onMastersChanged();
    } catch (err) { setError(err.message); }
  }
  async function patchPatient(id, body) {
    try { await api('/api/medical/patients', { method: 'PATCH', body: JSON.stringify({ id, ...body }) }); await onMastersChanged(); await loadRecords(); }
    catch (err) { setError(err.message); }
  }
  async function deletePatient(p) {
    if (!window.confirm(`「${p.name}」を受診者の一覧から外します。過去の記録は残ります。`)) return;
    try { await api('/api/medical/patients?id=' + p.id, { method: 'DELETE' }); await onMastersChanged(); }
    catch (err) { setError(err.message); }
  }

  // ---------- 医療機関の管理 ----------
  async function addProvider() {
    if (!newProv.name.trim()) return;
    try {
      await api('/api/medical/providers', {
        method: 'POST',
        body: JSON.stringify({
          ...newProv,
          fare_adult: Number(newProv.fare_adult) || 0,
          fare_child: newProv.fare_child === '' ? childFareFromAdult(newProv.fare_adult) : Number(newProv.fare_child) || 0
        })
      });
      setNewProv({ name: '', fare_adult: '', fare_child: '', transport: '公共交通機関' });
      await onMastersChanged();
    } catch (err) { setError(err.message); }
  }
  function startEditProv(p) {
    setEditingProvId(p.id);
    setProvDraft({ name: p.name, fare_adult: String(p.fare_adult), fare_child: String(p.fare_child), transport: p.transport });
  }
  async function saveProv(id) {
    try {
      await api('/api/medical/providers', {
        method: 'PATCH',
        body: JSON.stringify({ id, ...provDraft, fare_adult: Number(provDraft.fare_adult) || 0, fare_child: Number(provDraft.fare_child) || 0 })
      });
      setEditingProvId(null);
      await onMastersChanged(); await loadRecords();
    } catch (err) { setError(err.message); }
  }
  async function deleteProv(p) {
    if (!window.confirm(`「${p.name}」を医療機関の一覧から外します。過去の記録は残ります。`)) return;
    try { await api('/api/medical/providers?id=' + p.id, { method: 'DELETE' }); await onMastersChanged(); }
    catch (err) { setError(err.message); }
  }

  const thisYear = new Date().getFullYear();

  return (
    <>
      {error && <div className="medical-warn" style={{ marginBottom: 12 }}>⚠ {error}</div>}

      <div className="card">
        <div className="month-nav medical-year-nav">
          <button onClick={() => setYear((y) => y - 1)} aria-label="前の年">‹</button>
          <div className="month-label mincho">{year}年</div>
          <button onClick={() => year < thisYear && setYear((y) => y + 1)} aria-label="次の年">›</button>
        </div>
        <div className="medical-stats">
          <div className="medical-stat"><div>医療費</div><b>{yen(sum.medical)}</b></div>
          <div className="medical-stat"><div>交通費</div><b>{yen(sum.transport)}</b></div>
          <div className="medical-stat"><div>補填される金額</div><b>−{yen(sum.reimbursed)}</b></div>
          <div className={'medical-stat' + (sum.deduction > 0 ? ' good' : '')}><div>控除の見込み</div><b>{yen(sum.deduction)}</b></div>
        </div>
        <div className="cat-row-top" style={{ marginTop: 12 }}>
          <div className="cat-name" style={{ fontSize: 12 }}>10万円ラインまで</div>
          <div className="cat-figures"><b>{yen(sum.net)}</b> / {yen(DEDUCTION_THRESHOLD)}</div>
        </div>
        <div className="bar-track"><div className="bar-fill" style={{ width: progress + '%', background: sum.net >= DEDUCTION_THRESHOLD ? 'var(--good)' : 'var(--gold)' }} /></div>
        <div className="cat-remain">
          {sum.net >= DEDUCTION_THRESHOLD ? '10万円を超えました' : `あと ${yen(DEDUCTION_THRESHOLD - sum.net)}`}
        </div>
        <div className="medical-hint">
          総所得が200万円未満の場合は、10万円ではなく「所得の5%」を超えた分が控除の対象になります。
          {sum.excludedCount > 0 && ` 対象外の記録${sum.excludedCount}件は集計に入れていません。`}
        </div>
      </div>

      {byPatient.length > 0 && (
        <div className="card">
          <div className="section-title">受診者別（補填後）</div>
          {byPatient.map(([name, v]) => (
            <div className="budget-summary-row" key={name}><span>{name}</span><b>{yen(v)}</b></div>
          ))}
          <div className="section-title" style={{ marginTop: 14 }}>医療機関別（上位5件）</div>
          {byProvider.map(([name, v]) => (
            <div className="budget-summary-row" key={name}><span>{name}</span><b>{yen(v)}</b></div>
          ))}
        </div>
      )}

      <div className="card">
        <div className="section-title">記録一覧</div>
        <div className="filter-row">
          {['all', ...patientNames].map((k) => (
            <div key={k} className={'filter-chip' + (filterPatient === k ? ' active' : '')} onClick={() => setFilterPatient(k)}>{k === 'all' ? 'すべて' : k}</div>
          ))}
        </div>
        {loading ? (
          <div className="empty-state">読み込んでいます…</div>
        ) : shown.length === 0 ? (
          <div className="empty-state">{year}年の記録はまだありません。「記入」タブでカテゴリ「医療費」を選ぶと記録できます。</div>
        ) : shown.map((r) => editingId === r.id ? (
          <div className="entry-edit-form" key={r.id}>
            <div className="grid2">
              <div><label>支払日</label><input type="date" value={draft.paid_on} onChange={(e) => setDraft({ ...draft, paid_on: e.target.value })} /></div>
              <div><label>医療費</label><input type="text" inputMode="numeric" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: digitsOnly(e.target.value) })} /></div>
            </div>
            <div className="grid2">
              <div>
                <label>受診者</label>
                <select value={draft.patient} onChange={(e) => setDraft({ ...draft, patient: e.target.value })}>
                  {patientNames.map((n) => (<option key={n} value={n}>{n}</option>))}
                </select>
              </div>
              <div>
                <label>医療機関</label>
                <select value={draft.provider_id ?? ''} onChange={(e) => setDraft({ ...draft, provider_id: e.target.value ? Number(e.target.value) : null })}>
                  {!draft.provider_id && <option value="">{r.provider_name}</option>}
                  {providers.map((p) => (<option key={p.id} value={p.id}>{p.name}</option>))}
                </select>
              </div>
            </div>
            <div className="grid2">
              <div>
                <label>受診内容</label>
                <select value={draft.visit_type} onChange={(e) => setDraft({ ...draft, visit_type: e.target.value })}>
                  {VISIT_TYPES.map((v) => (<option key={v} value={v}>{v}</option>))}
                </select>
              </div>
              <div>
                <label>区分</label>
                <select value={draft.kubun} onChange={(e) => setDraft({ ...draft, kubun: e.target.value })}>
                  {KUBUNS.map((k) => (<option key={k} value={k}>{k}</option>))}
                </select>
              </div>
            </div>
            <div className="grid2">
              <div>
                <label>交通費</label>
                <input type="text" inputMode="numeric" value={draft.transport_amount} onChange={(e) => setDraft({ ...draft, transport_amount: digitsOnly(e.target.value, 6) })} />
              </div>
              <div>
                <label>補填される金額</label>
                <input type="text" inputMode="numeric" value={draft.reimbursed} onChange={(e) => setDraft({ ...draft, reimbursed: digitsOnly(e.target.value) })} />
              </div>
            </div>
            <div className="check-group">
              <label className="check-row"><input type="checkbox" checked={draft.round_trip} onChange={(e) => setDraft({ ...draft, round_trip: e.target.checked })} />往復</label>
              <select className="companion-select" value={draft.companions} onChange={(e) => setDraft({ ...draft, companions: Number(e.target.value) })}>
                {[0, 1, 2, 3].map((n) => (<option key={n} value={n}>{n === 0 ? '付き添いなし' : `付添人 ${n}人`}</option>))}
              </select>
              <button type="button" className="mini-btn" onClick={recalcTransport}>交通費を再計算</button>
            </div>
            {nonDeductibleReasons({ visitType: draft.visit_type, memo: draft.memo }).map((m) => (<div className="medical-warn" key={m}>⚠ {m}</div>))}
            <label className="check-row"><input type="checkbox" checked={draft.treatment_followed} onChange={(e) => setDraft({ ...draft, treatment_followed: e.target.checked })} />健診で異常が見つかり、治療につながった</label>
            <label className="check-row"><input type="checkbox" checked={draft.in_notice} onChange={(e) => setDraft({ ...draft, in_notice: e.target.checked })} />医療費通知（マイナポータル）に載っている</label>
            <label className="check-row"><input type="checkbox" checked={draft.excluded} onChange={(e) => setDraft({ ...draft, excluded: e.target.checked })} />医療費控除の対象外</label>
            <label>メモ</label>
            <input type="text" value={draft.memo} onChange={(e) => setDraft({ ...draft, memo: e.target.value })} />
            {r.expense_id && <div className="medical-hint">支払日・医療費・医療機関の変更は、家計簿の支出にも反映されます。</div>}
            <div className="btn-row">
              <button className="btn-secondary" onClick={() => saveEdit(r)}>保存</button>
              <button className="btn-secondary" onClick={() => setEditingId(null)}>キャンセル</button>
            </div>
          </div>
        ) : (
          <div className={'entry' + (r.excluded ? ' medical-excluded' : '')} key={r.id}>
            <div className="entry-left">
              <div className="entry-date">{r.paid_on.slice(5).replace('-', '/')}　{r.patient}</div>
              <div className="entry-memo">{r.provider_name}</div>
              {r.memo && <div className="entry-note">{r.memo}</div>}
              <div className="entry-tags">
                <span className="tag">{r.visit_type}</span>
                {Number(r.transport_amount) > 0 && <span className="tag">交通費{yen(r.transport_amount)}{r.companions > 0 ? `（付添${r.companions}）` : ''}</span>}
                {Number(r.reimbursed) > 0 && <span className="tag">補填−{yen(r.reimbursed)}</span>}
                {r.excluded && <span className="excluded-tag">対象外</span>}
                {!r.expense_id && <span className="tag">家計簿なし</span>}
                <span className={'tag tag-toggle' + (r.in_notice ? ' on' : '')} onClick={() => toggleField(r, 'in_notice')}>{r.in_notice ? '通知に記載' : '通知？'}</span>
              </div>
            </div>
            <div className="entry-right">
              <div className="entry-amount">{yen(r.amount)}</div>
              <button className="del-btn" onClick={() => startEdit(r)} aria-label="編集">✎</button>
              <button className="del-btn" onClick={() => removeRecord(r)} aria-label="削除">✕</button>
            </div>
          </div>
        ))}
        <div className="save-note">{note}</div>
      </div>

      <div className="card">
        <div className="section-title">確定申告用のCSV</div>
        <p className="medical-text">
          国税庁の「医療費集計フォーム」と同じ列の順番で出力します。対象外の記録は含みません。通院の交通費は「その他の医療費」として別の行にします。
        </p>
        <label className="check-row">
          <input type="checkbox" checked={csvSkipNotice} onChange={(e) => setCsvSkipNotice(e.target.checked)} />
          医療費通知に載っている分を除く（その分の交通費は出力します）
        </label>
        <button className="btn-secondary" onClick={exportCsv}>{year}年分のCSVをダウンロード</button>
      </div>

      <div className="card">
        <div className="section-title">受診者（家族）の管理</div>
        {patients.map((p) => editingPatientId === p.id ? (
          <div className="manage-row" key={p.id}>
            <input type="text" style={{ flex: 1 }} value={patientName} onChange={(e) => setPatientName(e.target.value)} />
            <button className="manage-del" onClick={() => { patchPatient(p.id, { name: patientName }); setEditingPatientId(null); }} aria-label="保存">✓</button>
            <button className="manage-del" onClick={() => setEditingPatientId(null)} aria-label="キャンセル">✕</button>
          </div>
        ) : (
          <div className="manage-row" key={p.id}>
            <div className="manage-name">{p.name}</div>
            <select className="fare-type-select" value={p.fare_type} onChange={(e) => patchPatient(p.id, { fare_type: e.target.value })}>
              {FARE_TYPES.map((t) => (<option key={t} value={t}>{t}</option>))}
            </select>
            <button className="manage-del" onClick={() => { setEditingPatientId(p.id); setPatientName(p.name); }} aria-label="編集">✎</button>
            <button className="manage-del" onClick={() => deletePatient(p)} aria-label="削除">✕</button>
          </div>
        ))}
        <div className="add-row">
          <input type="text" placeholder="例）長男" value={newPatient} onChange={(e) => setNewPatient(e.target.value)} />
          <select className="fare-type-select" value={newPatientType} onChange={(e) => setNewPatientType(e.target.value)}>
            {FARE_TYPES.map((t) => (<option key={t} value={t}>{t}</option>))}
          </select>
          <button onClick={addPatient}>追加</button>
        </div>
        <div className="medical-hint">
          料金区分：中学生以上は「大人」、小学生は「子供」、小学校入学前は「未就学児」。未就学児は大人の付き添いがあれば運賃0円で計算します（付き添いの大人1人につき2人までが一般的です）。
        </div>
      </div>

      <div className="card">
        <div className="section-title">医療機関の管理</div>
        {providers.map((p) => editingProvId === p.id ? (
          <div className="entry-edit-form" key={p.id}>
            <input type="text" value={provDraft.name} onChange={(e) => setProvDraft({ ...provDraft, name: e.target.value })} />
            <div className="chip-group" style={{ marginTop: 8 }}>
              {TRANSPORTS.map((t) => (<div key={t} className={'chip' + (provDraft.transport === t ? ' selected' : '')} onClick={() => setProvDraft({ ...provDraft, transport: t })}>{t}</div>))}
            </div>
            <div className="grid2">
              <div><label>片道・大人</label><input type="text" inputMode="numeric" value={provDraft.fare_adult} onChange={(e) => setProvDraft({ ...provDraft, fare_adult: digitsOnly(e.target.value, 6) })} /></div>
              <div><label>片道・子供</label><input type="text" inputMode="numeric" value={provDraft.fare_child} onChange={(e) => setProvDraft({ ...provDraft, fare_child: digitsOnly(e.target.value, 6) })} /></div>
            </div>
            <div className="btn-row">
              <button className="btn-secondary" onClick={() => saveProv(p.id)}>保存</button>
              <button className="btn-secondary" onClick={() => setEditingProvId(null)}>キャンセル</button>
            </div>
          </div>
        ) : (
          <div className="manage-row" key={p.id}>
            <div className="manage-name" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
              {p.name}
              <span className="medical-hint" style={{ margin: 0 }}>
                {p.transport === '車・徒歩など' ? '車・徒歩など（交通費なし）' : `${p.transport}　片道 大人${yen(p.fare_adult)} / 子供${yen(p.fare_child)}`}
              </span>
            </div>
            <button className="manage-del" onClick={() => startEditProv(p)} aria-label="編集">✎</button>
            <button className="manage-del" onClick={() => deleteProv(p)} aria-label="削除">✕</button>
          </div>
        ))}
        <div className="entry-edit-form" style={{ borderBottom: 'none' }}>
          <input type="text" placeholder="新しい医療機関 例）〇〇クリニック" value={newProv.name} onChange={(e) => setNewProv({ ...newProv, name: e.target.value })} />
          <div className="chip-group" style={{ marginTop: 8 }}>
            {TRANSPORTS.map((t) => (<div key={t} className={'chip' + (newProv.transport === t ? ' selected' : '')} onClick={() => setNewProv({ ...newProv, transport: t })}>{t}</div>))}
          </div>
          {newProv.transport !== '車・徒歩など' && (
            <div className="grid2" style={{ marginTop: 8 }}>
              <input type="text" inputMode="numeric" placeholder="片道・大人" value={newProv.fare_adult} onChange={(e) => setNewProv({ ...newProv, fare_adult: digitsOnly(e.target.value, 6) })} />
              <input
                type="text" inputMode="numeric"
                placeholder={newProv.fare_adult ? `片道・子供（${childFareFromAdult(newProv.fare_adult)}）` : '片道・子供'}
                value={newProv.fare_child}
                onChange={(e) => setNewProv({ ...newProv, fare_child: digitsOnly(e.target.value, 6) })}
              />
            </div>
          )}
          <button className="btn-secondary" onClick={addProvider}>医療機関を追加</button>
        </div>
      </div>

      <div className="card">
        <div className="section-title">医療費控除のメモ</div>
        <p className="medical-text">
          ・交通費の対象は電車・バスなどの公共交通機関です。自家用車のガソリン代・駐車場代は対象外、タクシーは急病などやむを得ない場合のみ。<br />
          ・子供の通院などで必要な付き添いの交通費は対象になります。<br />
          ・予防接種、健康診断（治療につながった場合を除く）、美容目的の施術、サプリは対象外です。<br />
          ・小児医療証などで窓口が0円の受診も、通院の交通費は控除の対象になるので記録しておきます（家計簿には入りません）。<br />
          ・領収書は確定申告の期限から5年間保存します。紙の原本を年ごとにまとめて保管しておくと安心です。
        </p>
      </div>
    </>
  );
}
