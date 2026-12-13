'use client';
// 記入画面でカテゴリ「医療費」を選んだときに追加で出す入力欄。
// 値は親（page.js）が draft として持ち、送信時に buildMedicalRecord() で医療費記録に変換する。
import { useState } from 'react';
import {
  VISIT_TYPES, KUBUNS, TRANSPORTS,
  defaultKubunFor, nonDeductibleReasons, isNonDeductibleVisit, calcTransport, childFareFromAdult, patientFare
} from '../../lib/medical';
import { api, yen, digitsOnly } from './client';

export function emptyMedicalDraft() {
  return {
    patient: '',
    providerId: null,
    visitType: '診察・治療',
    kubun: '診療・治療',
    kubunTouched: false,
    noTransport: false,
    roundTrip: true,
    companion: false,
    companions: 1,
    transportOverride: null, // 手で直した交通費（null なら自動計算）
    reimbursed: '',
    inNotice: false,
    excluded: false,
    excludedTouched: false,
    treatmentFollowed: false,
    // 病院の帰りに寄った薬局（家計簿には病院と別の支出として記入する）
    withPharmacy: false,
    pharmacyId: null,
    pharmacyAmount: '',
    pharmacyMethod: ''
  };
}

// 送信直後も続けて入力しやすいよう、受診者・医療機関・受診内容は残す
export function resetMedicalDraft(prev) {
  return {
    ...emptyMedicalDraft(),
    patient: prev.patient, providerId: prev.providerId, visitType: prev.visitType, kubun: prev.kubun, kubunTouched: prev.kubunTouched,
    // 付き添い・往復も受診者に合わせて残す（未就学児の運賃が変わってしまわないように）
    roundTrip: prev.roundTrip, companion: prev.companion, companions: prev.companions,
    pharmacyId: prev.pharmacyId
  };
}

function derive(draft, providers, patients, memo) {
  const provider = providers.find((p) => p.id === draft.providerId) || null;
  const fareType = patients.find((p) => p.name === draft.patient)?.fare_type || '大人';
  const fareAdult = Number(provider?.fare_adult) || 0;
  const fareChild = Number(provider?.fare_child) || childFareFromAdult(fareAdult);
  const companions = draft.companion ? draft.companions : 0;
  const selfFare = patientFare({ fareAdult, fareChild, fareType, companions });
  const autoTransport = provider && !draft.noTransport
    ? calcTransport({ fareAdult, fareChild, fareType, transport: provider.transport, roundTrip: draft.roundTrip, companions })
    : 0;
  const transportAmount = draft.transportOverride !== null ? Number(draft.transportOverride) || 0 : autoTransport;
  const reasons = nonDeductibleReasons({ visitType: draft.visitType, memo, providerName: provider?.name });
  const suggestedExcluded = isNonDeductibleVisit(draft.visitType, draft.treatmentFollowed)
    || (reasons.length > 0 && !draft.treatmentFollowed && draft.visitType !== '健康診断・人間ドック');
  const excluded = draft.excludedTouched ? draft.excluded : suggestedExcluded;
  const kubun = draft.kubunTouched ? draft.kubun : defaultKubunFor(draft.visitType);
  return { provider, fareType, fareAdult, fareChild, selfFare, autoTransport, transportAmount, reasons, excluded, kubun };
}

export function validateMedicalDraft(draft) {
  if (!draft.patient) return '受診した人を選んでください。';
  if (!draft.providerId) return '医療機関を選ぶか、新しく登録してください。';
  if (draft.withPharmacy) {
    if (!draft.pharmacyId) return '薬局を選ぶか、新しく登録してください。';
    if (draft.pharmacyId === draft.providerId) return '病院と薬局に同じところが選ばれています。';
    if (draft.pharmacyAmount === '') return '薬局で払った金額を入力してください（0円なら0）。';
  }
  return '';
}

// 薬局の記録。交通費は病院の分に含めるので0円。対象外の判定などは病院の記録に合わせる
export function buildPharmacyRecord(draft, providers, mainRecord) {
  const pharmacy = providers.find((p) => p.id === draft.pharmacyId);
  return {
    patient: mainRecord.patient,
    provider_id: draft.pharmacyId,
    provider_name: pharmacy?.name || '',
    visit_type: '調剤薬局',
    kubun: '医薬品購入',
    reimbursed: 0,
    transport_amount: 0,
    round_trip: false,
    companions: 0,
    in_notice: mainRecord.in_notice,
    excluded: mainRecord.excluded,
    treatment_followed: mainRecord.treatment_followed,
    memo: mainRecord.memo
  };
}

// 記入画面の「支払い方法」の下に出す、薬局の入力欄
export function PharmacyFields({ draft, setDraft, providers, methods, mainMethod, onProvidersChanged }) {
  const [adding, setAdding] = useState(false);
  const set = (patch) => setDraft((prev) => ({ ...prev, ...patch }));
  const method = draft.pharmacyMethod || mainMethod;
  const candidates = providers.filter((p) => p.id !== draft.providerId);

  return (
    <>
      <label className="check-row pharmacy-toggle">
        <input type="checkbox" checked={draft.withPharmacy} onChange={(e) => set({ withPharmacy: e.target.checked })} />
        帰りに薬局にも寄った
      </label>
      {draft.withPharmacy && (
        <div className="medical-box pharmacy-box">
          <label>薬局</label>
          <div className="chip-group">
            {candidates.map((p) => (
              <div key={p.id} className={'chip' + (draft.pharmacyId === p.id ? ' selected' : '')} onClick={() => set({ pharmacyId: p.id })}>{p.name}</div>
            ))}
            <div className={'chip chip-add' + (adding ? ' selected' : '')} onClick={() => setAdding((v) => !v)}>＋ 新しく登録</div>
          </div>
          {adding && (
            <ProviderAdder
              forPharmacy
              onProvidersChanged={onProvidersChanged}
              onAdded={(id) => { set({ pharmacyId: id }); setAdding(false); }}
            />
          )}
          <label>薬局で払った金額（円）</label>
          <input
            type="text" inputMode="numeric" placeholder="例）540（0円なら0）"
            value={draft.pharmacyAmount}
            onFocus={(e) => e.target.select()}
            onChange={(e) => set({ pharmacyAmount: digitsOnly(e.target.value) })}
          />
          {draft.pharmacyAmount !== '' && Number(draft.pharmacyAmount) === 0 && (
            <div><span className="medical-only-pill">0円のため家計簿には入れず、医療費記録だけに保存します</span></div>
          )}
          <label>薬局の支払い方法</label>
          <div className="chip-group">
            {methods.map((m) => (
              <div key={m} className={'chip' + (m === '楽天Pay' ? ' rakuten' : '') + (method === m ? ' selected' : '')} onClick={() => set({ pharmacyMethod: m })}>{m}</div>
            ))}
          </div>
          <div className="medical-hint">交通費は病院の分に含めるので、薬局の交通費は0円で記録します。</div>
        </div>
      )}
    </>
  );
}

export function buildMedicalRecord(draft, providers, patients, memo) {
  const d = derive(draft, providers, patients, memo);
  return {
    patient: draft.patient,
    provider_id: draft.providerId,
    provider_name: d.provider?.name || '',
    visit_type: draft.visitType,
    kubun: d.kubun,
    reimbursed: Number(draft.reimbursed) || 0,
    transport_amount: d.transportAmount,
    round_trip: draft.roundTrip,
    companions: draft.companion && !draft.noTransport ? draft.companions : 0,
    in_notice: draft.inNotice,
    excluded: d.excluded,
    treatment_followed: draft.treatmentFollowed,
    memo: memo || null
  };
}

// 医療機関・薬局を新しく登録する小さなフォーム。薬局用（forPharmacy）は運賃の欄を出さない
function ProviderAdder({ forPharmacy, onAdded, onProvidersChanged }) {
  const [newName, setNewName] = useState('');
  const [newFare, setNewFare] = useState('');
  const [newFareChild, setNewFareChild] = useState('');
  const [newTransport, setNewTransport] = useState('公共交通機関');
  const [addError, setAddError] = useState('');

  async function addProvider() {
    if (!newName.trim()) return;
    try {
      const res = await api('/api/medical/providers', {
        method: 'POST',
        body: JSON.stringify(forPharmacy
          ? { name: newName.trim(), fare_adult: 0, fare_child: 0, transport: '公共交通機関' }
          : {
              name: newName.trim(),
              fare_adult: Number(newFare) || 0,
              fare_child: newFareChild === '' ? childFareFromAdult(newFare) : Number(newFareChild) || 0,
              transport: newTransport
            })
      });
      await onProvidersChanged();
      onAdded(res.provider.id);
      setNewName(''); setNewFare(''); setNewFareChild(''); setNewTransport('公共交通機関'); setAddError('');
    } catch (err) {
      setAddError(err.message || '登録に失敗しました');
    }
  }

  return (
    <div className="medical-subform">
      <input type="text" placeholder={forPharmacy ? '例）□□薬局' : '例）〇〇クリニック'} value={newName} onChange={(e) => setNewName(e.target.value)} />
      {!forPharmacy && (
        <div className="chip-group" style={{ marginTop: 8 }}>
          {TRANSPORTS.map((t) => (
            <div key={t} className={'chip' + (newTransport === t ? ' selected' : '')} onClick={() => setNewTransport(t)}>{t}</div>
          ))}
        </div>
      )}
      {!forPharmacy && newTransport !== '車・徒歩など' && (
        <>
          <div className="grid2" style={{ marginTop: 8 }}>
            <input
              type="text" inputMode="numeric"
              placeholder="片道・大人 例）230"
              value={newFare}
              onChange={(e) => setNewFare(digitsOnly(e.target.value, 6))}
            />
            <input
              type="text" inputMode="numeric"
              placeholder={newFare ? `片道・子供（${childFareFromAdult(newFare)}）` : '片道・子供 例）120'}
              value={newFareChild}
              onChange={(e) => setNewFareChild(digitsOnly(e.target.value, 6))}
            />
          </div>
          <div className="medical-hint">子供料金を空欄にすると、大人の半額（10円未満切り上げ）で登録します。未就学児は付き添いがあれば0円で計算します。</div>
        </>
      )}
      <button type="button" className="btn-secondary" onClick={addProvider}>{forPharmacy ? 'この薬局を登録' : 'この医療機関を登録'}</button>
      {addError && <div className="medical-warn">{addError}</div>}
    </div>
  );
}

export default function MedicalFields({ draft, setDraft, providers, patients, memo, onProvidersChanged }) {
  const [adding, setAdding] = useState(false);
  const [showDetail, setShowDetail] = useState(false);

  const set = (patch) => setDraft((prev) => ({ ...prev, ...patch }));
  const d = derive(draft, providers, patients, memo);
  const showTreatmentFollowed = draft.visitType === '健康診断・人間ドック'
    || d.reasons.some((r) => r.startsWith('健康診断'));

  return (
    <div className="medical-box">
      <div className="medical-box-title">医療費控除の記録</div>

      <label>受診した人</label>
      <div className="chip-group">
        {patients.map((p) => (
          <div
            key={p.id}
            className={'chip' + (draft.patient === p.name ? ' selected' : '')}
            // 子供・未就学児は付き添いありを初期値にする（未就学児は付き添いがあると運賃0円）
            onClick={() => set({ patient: p.name, companion: p.fare_type !== '大人', transportOverride: null })}
          >{p.name}{p.fare_type !== '大人' && <span className="chip-sub">{p.fare_type}</span>}</div>
        ))}
        {patients.length === 0 && <div className="medical-hint">「医療費」タブで家族を登録してください。</div>}
      </div>

      <label>医療機関・薬局</label>
      <div className="chip-group">
        {providers.map((p) => (
          <div
            key={p.id}
            className={'chip' + (draft.providerId === p.id ? ' selected' : '')}
            onClick={() => set({ providerId: p.id, transportOverride: null })}
          >{p.name}</div>
        ))}
        <div className={'chip chip-add' + (adding ? ' selected' : '')} onClick={() => setAdding((v) => !v)}>＋ 新しく登録</div>
      </div>
      {adding && (
        <ProviderAdder
          onProvidersChanged={onProvidersChanged}
          onAdded={(id) => { set({ providerId: id, transportOverride: null }); setAdding(false); }}
        />
      )}

      <label>受診内容</label>
      <div className="chip-group">
        {VISIT_TYPES.map((v) => (
          <div key={v} className={'chip' + (draft.visitType === v ? ' selected' : '')} onClick={() => set({ visitType: v, excludedTouched: false })}>{v}</div>
        ))}
      </div>

      {d.reasons.length > 0 && (
        <div className="medical-warn">
          {d.reasons.map((r) => (<div key={r}>⚠ {r}</div>))}
        </div>
      )}
      {showTreatmentFollowed && (
        <label className="check-row">
          <input type="checkbox" checked={draft.treatmentFollowed} onChange={(e) => set({ treatmentFollowed: e.target.checked, excludedTouched: false })} />
          健診で異常が見つかり、治療につながった
        </label>
      )}

      {d.provider && (
        <div className="medical-transport">
          <div className="medical-transport-head">
            <span>通院の交通費</span>
            <b>{yen(d.transportAmount)}</b>
          </div>
          <div><span className="medical-only-pill">控除用の記録のみ・家計簿には入りません</span></div>
          {d.provider.transport === '車・徒歩など' ? (
            <div className="medical-hint">自家用車のガソリン代・駐車場代は対象外のため0円です。</div>
          ) : (
            <>
              {d.fareType === '未就学児' && !draft.companion && !draft.noTransport && (
                <div className="medical-warn">⚠ 未就学児は大人の付き添いがあれば運賃が無料です。付き添いありにすると本人分は0円になります。</div>
              )}
              {d.provider.transport === 'タクシー' && (
                <div className="medical-warn">⚠ タクシー代は、急病や歩けないなど公共交通機関を使えない場合だけ対象です。</div>
              )}
              <div className="check-group">
                <label className="check-row">
                  <input type="checkbox" checked={draft.noTransport} onChange={(e) => set({ noTransport: e.target.checked, transportOverride: null })} />
                  今回は交通費なし
                </label>
                {!draft.noTransport && (
                  <>
                    <label className="check-row">
                      <input type="checkbox" checked={draft.roundTrip} onChange={(e) => set({ roundTrip: e.target.checked, transportOverride: null })} />
                      往復
                    </label>
                    <label className="check-row">
                      <input type="checkbox" checked={draft.companion} onChange={(e) => set({ companion: e.target.checked, transportOverride: null })} />
                      付き添いあり
                    </label>
                    {draft.companion && (
                      <select value={draft.companions} onChange={(e) => set({ companions: Number(e.target.value), transportOverride: null })} className="companion-select">
                        {[1, 2, 3].map((n) => (<option key={n} value={n}>付添人 {n}人</option>))}
                      </select>
                    )}
                  </>
                )}
              </div>
              {!draft.noTransport && (
                <div className="medical-hint">
                  （本人・{d.fareType}{yen(d.selfFare)}
                  {draft.companion ? ` ＋ 付添の大人${yen(d.fareAdult)}×${draft.companions}人` : ''}）
                  × {draft.roundTrip ? '往復' : '片道'} = {yen(d.autoTransport)}
                  {draft.transportOverride !== null && <>（手入力 {yen(d.transportAmount)}・<span className="link" onClick={() => set({ transportOverride: null })}>自動に戻す</span>）</>}
                </div>
              )}
              {!draft.noTransport && (
                <input
                  type="text" inputMode="numeric" placeholder="金額が違うときは入力して直す"
                  value={draft.transportOverride ?? ''}
                  onChange={(e) => { const v = digitsOnly(e.target.value, 6); set({ transportOverride: v === '' ? null : v }); }}
                />
              )}
            </>
          )}
        </div>
      )}


      <div className="medical-detail-toggle" onClick={() => setShowDetail((v) => !v)}>
        {showDetail ? '▲ 詳細を閉じる' : '▼ 詳細（区分・補填額・医療費通知・対象外）'}
        {d.excluded && <span className="excluded-tag">対象外</span>}
      </div>
      {(showDetail || d.excluded) && (
        <div className="medical-detail">
          {showDetail && (
            <>
              <label>医療費の区分</label>
              <select value={d.kubun} onChange={(e) => set({ kubun: e.target.value, kubunTouched: true })}>
                {KUBUNS.map((k) => (<option key={k} value={k}>{k}</option>))}
              </select>
              <label>保険などで補填される金額（任意）</label>
              <input type="text" inputMode="numeric" placeholder="高額療養費・入院給付金など" value={draft.reimbursed} onChange={(e) => set({ reimbursed: digitsOnly(e.target.value) })} />
              <label className="check-row">
                <input type="checkbox" checked={draft.inNotice} onChange={(e) => set({ inNotice: e.target.checked })} />
                医療費通知（マイナポータル）に載る分
              </label>
            </>
          )}
          <label className="check-row">
            <input type="checkbox" checked={d.excluded} onChange={(e) => set({ excluded: e.target.checked, excludedTouched: true })} />
            医療費控除の対象外にする（家計簿には記入されます）
          </label>
        </div>
      )}
    </div>
  );
}
