'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MEDICAL_CATEGORY } from '../lib/medical';
import MedicalFields, {
  PharmacyFields, emptyMedicalDraft, resetMedicalDraft, validateMedicalDraft, buildMedicalRecord, buildPharmacyRecord
} from './medical/MedicalFields';
import MedicalTab from './medical/MedicalTab';

const HEADER_CATEGORIES = ['食費', '外食費', '娯楽費'];
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

function monthKeyOf(offset) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
function monthLabelOf(offset) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offset);
  return d.getFullYear() + '年 ' + (d.getMonth() + 1) + '月';
}
// 家計の集計期間は「前月20日〜当月19日」。例：2026年8月分 → 7/20〜8/19
const PERIOD_START_DAY = 20;
function periodLabelOf(offset) {
  const end = new Date();
  end.setDate(1);
  end.setMonth(end.getMonth() + offset);
  const start = new Date(end);
  start.setMonth(start.getMonth() - 1);
  return `${start.getMonth() + 1}/${PERIOD_START_DAY}〜${end.getMonth() + 1}/${PERIOD_START_DAY - 1}`;
}
function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function yen(n) {
  return '¥' + Math.round(n || 0).toLocaleString('ja-JP');
}
function calendarCellsOf(offset) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offset);
  const year = d.getFullYear(), monthIdx = d.getMonth();
  const firstWeekday = new Date(year, monthIdx, 1).getDay();
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    cells.push(`${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  return cells;
}
async function api(path, options) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) }
  });
  if (res.status === 401) {
    window.location.href = '/login';
    throw new Error('unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'request failed');
  return data;
}

// 並び替え用のシンプルなヘルパー。
// ドラッグ操作は端末による差が大きく不安定だったため、▲▼ボタンで1つずつ動かす方式にしている。
// 表示は常に親が持つ配列そのものを使い（ローカルの複製を持たない）、
// 並び替え後の順序を onCommit に渡すだけ、という単純な作りにして不具合の余地をなくしている。
function useReorder(items, keyOf, onCommit) {
  function move(index, delta) {
    const target = index + delta;
    if (index < 0 || index >= items.length) return;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onCommit(next.map(keyOf));
  }
  return { move, count: items.length };
}

// 推移グラフ。台帳タブを離れたら破棄し、表示中は「作り直さず中身だけ更新」するので
// 数秒ごとに再描画されてチラつくことがない。合計用にもカテゴリ別にも使える。
function TrendChart({ active, trend, category, budgetValue, color }) {
  const canvasRef = useRef(null);
  const chartRef = useRef(null);

  const labels = useMemo(() => trend.map((m) => m.label.replace('年', '/').replace('月', '')), [trend]);
  const actual = useMemo(
    () => trend.map((m) => (category ? Number((m.byCategory || {})[category] || 0) : Number(m.total || 0))),
    [trend, category]
  );

  useEffect(() => {
    let cancelled = false;
    if (!active) {
      if (chartRef.current) { chartRef.current.destroy(); chartRef.current = null; }
      return undefined;
    }
    (async () => {
      if (!canvasRef.current || !labels.length) return;
      const { Chart, registerables } = await import('chart.js');
      if (cancelled || !canvasRef.current) return;
      Chart.register(...registerables);
      const budgetLine = labels.map(() => budgetValue);
      if (chartRef.current) {
        chartRef.current.data.labels = labels;
        chartRef.current.data.datasets[0].data = actual;
        chartRef.current.data.datasets[0].backgroundColor = color;
        chartRef.current.data.datasets[1].data = budgetLine;
        chartRef.current.update();
        return;
      }
      chartRef.current = new Chart(canvasRef.current.getContext('2d'), {
        data: {
          labels,
          datasets: [
            { type: 'bar', label: '実績', data: actual, backgroundColor: color, borderRadius: 6 },
            { type: 'line', label: '予算', data: budgetLine, borderColor: '#8C8577', borderWidth: 2, pointRadius: 0 }
          ]
        },
        options: {
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom', labels: { font: { size: 11 } } } },
          scales: { y: { ticks: { callback: (v) => yen(v) } } }
        }
      });
    })();
    return () => { cancelled = true; };
  }, [active, labels, actual, budgetValue, color]);

  // 画面から外れるときに後片付けをする
  useEffect(() => () => { if (chartRef.current) { chartRef.current.destroy(); chartRef.current = null; } }, []);

  return <div className="chart-wrap"><canvas ref={canvasRef} /></div>;
}

// 上下ボタン。先頭/末尾では押せないようにしてある。
function ReorderButtons({ index, count, onMove }) {
  return (
    <span className="reorder-btns">
      <button className="reorder-btn" onClick={() => onMove(index, -1)} disabled={index === 0} aria-label="上へ移動">▲</button>
      <button className="reorder-btn" onClick={() => onMove(index, 1)} disabled={index === count - 1} aria-label="下へ移動">▼</button>
    </span>
  );
}

export default function Home() {
  const router = useRouter();
  const [tab, setTab] = useState('add'); // 起動時は記入画面から始める
  const [monthOffset, setMonthOffset] = useState(0);
  const monthOffsetRef = useRef(0);
  useEffect(() => { monthOffsetRef.current = monthOffset; }, [monthOffset]);

  const [categories, setCategories] = useState([]);
  const [methods, setMethods] = useState([]);
  const [registrants, setRegistrants] = useState([]);
  const [budgets, setBudgets] = useState({});
  const [expenses, setExpenses] = useState([]);
  const [budgetItems, setBudgetItems] = useState([]);
  const [carriedNotice, setCarriedNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [syncedAt, setSyncedAt] = useState(null);

  const [who, setWho] = useState('');
  const [selectedCat, setSelectedCat] = useState('');
  const [selectedMethod, setSelectedMethod] = useState('');
  const [date, setDate] = useState(todayISO());
  const [amount, setAmount] = useState('');
  const [store, setStore] = useState('');
  const [memo, setMemo] = useState('');
  const [addedNote, setAddedNote] = useState('');
  const amountRef = useRef(null);
  const addedTimer = useRef(null);

  // 医療費記録（カテゴリ「医療費」を選んだときだけ使う）
  const [medicalProviders, setMedicalProviders] = useState([]);
  const [medicalPatients, setMedicalPatients] = useState([]);
  const [medicalDraft, setMedicalDraft] = useState(emptyMedicalDraft);
  const [submitting, setSubmitting] = useState(false);
  const isMedical = selectedCat === MEDICAL_CATEGORY;

  // 起動直後、データが揃うまではタイトル画面を出して画面のガタつきを隠す
  const [booted, setBooted] = useState(false);
  const [splashGone, setSplashGone] = useState(false);

  // お店の名前サジェスト（過去の入力履歴から候補を出して表記ゆれを減らす）
  const [storeOptions, setStoreOptions] = useState([]);
  const [storeFocused, setStoreFocused] = useState(false);
  const storeBoxRef = useRef(null);

  const [filterCat, setFilterCat] = useState('all');
  const [filterMethod, setFilterMethod] = useState('all');
  const [calendarDay, setCalendarDay] = useState(null);

  const [editingExpenseId, setEditingExpenseId] = useState(null);
  const [editDraft, setEditDraft] = useState({});

  const [budgetDraft, setBudgetDraft] = useState({});
  const [budgetNote, setBudgetNote] = useState('');
  const [newCatName, setNewCatName] = useState('');
  const [newCatColor, setNewCatColor] = useState('#7B98AC');
  const [newMethodName, setNewMethodName] = useState('');
  const [newRegistrantName, setNewRegistrantName] = useState('');
  const [editingRegistrantId, setEditingRegistrantId] = useState(null);
  const [editRegistrantName, setEditRegistrantName] = useState('');
  const [sampleNote, setSampleNote] = useState('');

  const [newIncomeLabel, setNewIncomeLabel] = useState('');
  const [newIncomeAmount, setNewIncomeAmount] = useState('');
  const [newFixedLabel, setNewFixedLabel] = useState('');
  const [newFixedAmount, setNewFixedAmount] = useState('');
  const [newVariableLabel, setNewVariableLabel] = useState('');
  const [newVariableAmount, setNewVariableAmount] = useState('');
  const [newDiscretionaryLabel, setNewDiscretionaryLabel] = useState('');
  const [newDiscretionaryAmount, setNewDiscretionaryAmount] = useState('');
  const [newAssetLabel, setNewAssetLabel] = useState('');
  const [newAssetAmount, setNewAssetAmount] = useState('');
  const [editingBudgetItemId, setEditingBudgetItemId] = useState(null);
  const [editBudgetItemDraft, setEditBudgetItemDraft] = useState({});
  const [prevBudgetItems, setPrevBudgetItems] = useState([]);

  const [trend, setTrend] = useState([]);

  async function loadCore() {
    const [catRes, methodRes, budgetRes, registrantRes] = await Promise.allSettled([
      api('/api/categories'),
      api('/api/methods'),
      api('/api/budgets'),
      api('/api/registrants')
    ]);
    // どれか1つのAPIが失敗しても、成功した分は反映する（1つの不調で全データが止まらないように）
    if (catRes.status === 'fulfilled') setCategories(catRes.value.categories || []);
    if (methodRes.status === 'fulfilled') setMethods((methodRes.value.methods || []).map((m) => m.name));
    if (budgetRes.status === 'fulfilled') setBudgets(budgetRes.value.budgets || {});
    if (registrantRes.status === 'fulfilled') setRegistrants(registrantRes.value.registrants || []);

    const anyFailed = [catRes, methodRes, budgetRes, registrantRes].some((r) => r.status === 'rejected');
    if (anyFailed) {
      setErrorMsg('一部のデータの読み込みに失敗しました。通信状況を確認してください。');
    } else {
      setErrorMsg('');
      setSyncedAt(new Date());
    }
  }
  async function loadMedicalMasters() {
    try {
      const [prov, pat] = await Promise.all([api('/api/medical/providers'), api('/api/medical/patients')]);
      setMedicalProviders(prov.providers || []);
      setMedicalPatients(pat.patients || []);
    } catch { /* 医療費のテーブルが未作成でも、家計簿の機能は止めない */ }
  }
  async function loadExpenses(offset) {
    try {
      const res = await api('/api/expenses?month=' + monthKeyOf(offset));
      setExpenses(res.expenses || []);
      setErrorMsg('');
      setSyncedAt(new Date());
    } catch {
      setErrorMsg('支出データの読み込みに失敗しました。');
    }
  }
  async function loadBudgetItems(offset) {
    try {
      const res = await api('/api/budget-items?month=' + monthKeyOf(offset));
      setBudgetItems(res.items || []);
      if (res.carried) {
        setCarriedNotice(`${res.carriedFrom}の内容を引き継ぎました。金額を確認してください。`);
        setTimeout(() => setCarriedNotice(''), 6000);
      }
    } catch {
      // 収支データはダッシュボードの主目的ではないため、静かに失敗させる
    }
    try {
      const prevRes = await api('/api/budget-items?month=' + monthKeyOf(offset - 1) + '&noCarry=1');
      setPrevBudgetItems(prevRes.items || []);
    } catch {
      setPrevBudgetItems([]);
    }
  }

  useEffect(() => {
    // 初回はデータが出そろってからタイトル画面を閉じる。
    // 速すぎる点滅を避けるため、最低でも0.8秒は表示する。
    const minShow = new Promise((resolve) => setTimeout(resolve, 800));
    Promise.all([
      Promise.allSettled([loadCore(), loadExpenses(0), loadBudgetItems(0), loadTrend(), loadStores(), loadMedicalMasters()]),
      minShow
    ]).finally(() => setBooted(true));

    const interval = setInterval(() => {
      loadCore();
      loadExpenses(monthOffsetRef.current);
      loadBudgetItems(monthOffsetRef.current);
      loadTrend();
      loadStores();
    }, 8000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 読み込み完了後、ふわっと消えてから要素自体を取り除く
  useEffect(() => {
    if (!booted) return undefined;
    const t = setTimeout(() => setSplashGone(true), 450);
    return () => clearTimeout(t);
  }, [booted]);

  // お店名の入力欄の外をタップしたら候補を閉じる
  useEffect(() => {
    if (!storeFocused) return undefined;
    function onDocPointerDown(e) {
      if (storeBoxRef.current && !storeBoxRef.current.contains(e.target)) setStoreFocused(false);
    }
    document.addEventListener('pointerdown', onDocPointerDown);
    return () => document.removeEventListener('pointerdown', onDocPointerDown);
  }, [storeFocused]);

  useEffect(() => {
    setCalendarDay(null);
    loadExpenses(monthOffset);
    loadBudgetItems(monthOffset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthOffset]);

  useEffect(() => {
    if (categories.length && !categories.find((c) => c.name === selectedCat)) {
      setSelectedCat(categories[0].name);
    }
  }, [categories, selectedCat]);
  useEffect(() => {
    if (methods.length && !methods.includes(selectedMethod)) {
      setSelectedMethod(methods[0]);
    }
  }, [methods, selectedMethod]);
  const registrantNames = useMemo(() => registrants.map((r) => r.name), [registrants]);
  useEffect(() => {
    if (registrantNames.length && !registrantNames.includes(who)) {
      setWho(registrantNames[0]);
    }
  }, [registrantNames, who]);

  // 8秒ごとのポーリングでcategories/budgetsの参照が変わっても、中身が同じなら予算の入力途中をリセットしないようにする
  const categoryNamesKey = useMemo(() => categories.map((c) => c.name).join(','), [categories]);
  const budgetsKey = useMemo(() => JSON.stringify(budgets), [budgets]);
  useEffect(() => {
    if (tab === 'settings') {
      const draft = {};
      categories.forEach((c) => { draft[c.name] = budgets[c.name] || 0; });
      setBudgetDraft(draft);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, categoryNamesKey, budgetsKey]);

  // 推移データの取得。中身が前回と同じなら状態を更新しない
  // （毎回更新するとグラフが描き直されてチラつくため）
  async function loadStores() {
    try {
      const res = await api('/api/stores');
      const next = res.stores || [];
      setStoreOptions((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch { /* 候補が出ないだけなので、失敗しても記入の邪魔はしない */ }
  }

  async function loadTrend() {
    try {
      const res = await api('/api/trend');
      const next = res.months || [];
      setTrend((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch { /* 推移グラフは補助的な表示なので、取得失敗時は前回の内容を残す */ }
  }

  const methodItems = useMemo(() => methods.map((m) => ({ name: m })), [methods]);
  const categoryReorder = useReorder(categories, (c) => c.name, reorderCategories);
  const methodReorder = useReorder(methodItems, (m) => m.name, reorderMethods);

  const totalBudget = useMemo(() => categories.reduce((s, c) => s + (Number(budgets[c.name]) || 0), 0), [categories, budgets]);
  const totalSpent = useMemo(() => expenses.reduce((s, e) => s + Number(e.amount), 0), [expenses]);

  const incomeItems = useMemo(() => budgetItems.filter((i) => i.type === 'income'), [budgetItems]);
  const fixedItems = useMemo(() => budgetItems.filter((i) => i.type === 'fixed'), [budgetItems]);
  const variableItems = useMemo(() => budgetItems.filter((i) => i.type === 'variable'), [budgetItems]);
  const discretionaryItems = useMemo(() => budgetItems.filter((i) => i.type === 'discretionary'), [budgetItems]);
  const assetItems = useMemo(() => budgetItems.filter((i) => i.type === 'asset'), [budgetItems]);
  const fixedReorder = useReorder(fixedItems, (i) => i.id, (order) => reorderBudgetItems('fixed', order));
  const variableReorder = useReorder(variableItems, (i) => i.id, (order) => reorderBudgetItems('variable', order));
  const discretionaryReorder = useReorder(discretionaryItems, (i) => i.id, (order) => reorderBudgetItems('discretionary', order));
  const incomeTotal = useMemo(() => incomeItems.reduce((s, i) => s + Number(i.amount), 0), [incomeItems]);
  const fixedTotal = useMemo(() => fixedItems.reduce((s, i) => s + Number(i.amount), 0), [fixedItems]);
  const fixedExcludedTotal = useMemo(() => fixedItems.filter((i) => i.excluded).reduce((s, i) => s + Number(i.amount), 0), [fixedItems]);
  const variableTotal = useMemo(() => variableItems.reduce((s, i) => s + Number(i.amount), 0), [variableItems]);
  const variableExcludedTotal = useMemo(() => variableItems.filter((i) => i.excluded).reduce((s, i) => s + Number(i.amount), 0), [variableItems]);
  const discretionaryTotal = useMemo(() => discretionaryItems.reduce((s, i) => s + Number(i.amount), 0), [discretionaryItems]);
  const assetTotal = useMemo(() => assetItems.reduce((s, i) => s + Number(i.amount), 0), [assetItems]);
  // 全体の収支には、カード払いなどで二重計上になる「除外」項目の金額を含めない
  const expenseTotal = (fixedTotal - fixedExcludedTotal) + (variableTotal - variableExcludedTotal) + discretionaryTotal;
  const balance = incomeTotal - expenseTotal;

  function sumByType(items, type, onlyIncluded) {
    return items.filter((i) => i.type === type && (!onlyIncluded || !i.excluded)).reduce((s, i) => s + Number(i.amount), 0);
  }
  const prevIncomeTotal = useMemo(() => sumByType(prevBudgetItems, 'income'), [prevBudgetItems]);
  const prevExpenseTotal = useMemo(() => sumByType(prevBudgetItems, 'fixed', true) + sumByType(prevBudgetItems, 'variable', true) + sumByType(prevBudgetItems, 'discretionary'), [prevBudgetItems]);
  const prevBalance = prevIncomeTotal - prevExpenseTotal;
  const prevAssetTotal = useMemo(() => sumByType(prevBudgetItems, 'asset'), [prevBudgetItems]);
  const deltaIncome = incomeTotal - prevIncomeTotal;
  const deltaExpense = expenseTotal - prevExpenseTotal;
  const deltaBalance = balance - prevBalance;
  const deltaAsset = assetTotal - prevAssetTotal;

  function deltaFor(current, label, type) {
    const prev = prevBudgetItems.find((i) => i.type === type && i.label === label);
    if (!prev) return null;
    return current - Number(prev.amount);
  }
  function DeltaTag({ value }) {
    if (value === null || value === undefined || value === 0) return null;
    const cls = value > 0 ? 'pos' : 'neg';
    const sign = value > 0 ? '+' : '';
    return <span className={'delta ' + cls}>（先月比 {sign}{yen(value)}）</span>;
  }

  async function submitExpense(e) {
    e.preventDefault();
    const amt = Number(amount);
    // 小児医療証などで窓口0円の受診は、医療費記録だけに残す（家計簿には入れない）
    const zeroMedical = isMedical && amount !== '' && amt === 0;
    if ((!amt || amt <= 0) && !zeroMedical) return;
    if (!selectedCat || !selectedMethod || submitting) return;
    if (isMedical) {
      const problem = validateMedicalDraft(medicalDraft);
      if (problem) { setErrorMsg(problem); return; }
    }
    setSubmitting(true);
    try {
      let note = `${yen(amt)}（${selectedCat}）を記入しました。`;
      if (isMedical) {
        // 家計簿の支出（医療費の金額だけ。交通費は入れない）と医療費記録を1回で保存する
        const record = buildMedicalRecord(medicalDraft, medicalProviders, medicalPatients, memo);
        // 1件分の送信データ。0円なら家計簿の支出は作らず、医療費記録だけにする
        const entryFor = (rec, amountYen, payMethod) => (amountYen > 0
          ? { expense: { date, amount: amountYen, category: selectedCat, method: payMethod, who, store: rec.provider_name, memo }, record: rec }
          : { record: { ...rec, paid_on: date, amount: 0 } });
        const entries = [entryFor(record, amt, selectedMethod)];
        const parts = [`${record.provider_name} ${yen(amt)}`];
        let pharmacyAmt = 0;
        if (medicalDraft.withPharmacy) {
          const pharmacyRecord = buildPharmacyRecord(medicalDraft, medicalProviders, record);
          pharmacyAmt = Number(medicalDraft.pharmacyAmount) || 0;
          entries.push(entryFor(pharmacyRecord, pharmacyAmt, medicalDraft.pharmacyMethod || selectedMethod));
          parts.push(`${pharmacyRecord.provider_name} ${yen(pharmacyAmt)}`);
        }
        await api('/api/medical/records', { method: 'POST', body: JSON.stringify({ entries }) });
        const toKakeibo = (amt > 0 ? 1 : 0) + (medicalDraft.withPharmacy && pharmacyAmt > 0 ? 1 : 0);
        note = `${record.patient}の医療費（${parts.join('・')}）を記録しました。`
          + (toKakeibo > 0 ? ` 家計簿には${toKakeibo}件記入しました。` : ' 0円のため家計簿には記入していません。')
          + (record.transport_amount > 0 ? ` 交通費${yen(record.transport_amount)}は医療費記録だけに入れました。` : '')
          + (record.excluded ? ' 医療費控除の対象外として記録しています。' : '');
        setMedicalDraft((prev) => resetMedicalDraft(prev));
      } else {
        await api('/api/expenses', {
          method: 'POST',
          body: JSON.stringify({ date, amount: amt, category: selectedCat, method: selectedMethod, who, store, memo })
        });
      }
      // 続けて入力しやすいように金額・店名・メモだけ消し、記入タブに留まる
      // （日付・カテゴリ・支払い方法・入力者は前回のまま残す）
      setAmount(''); setStore(''); setMemo('');
      setAddedNote(note);
      if (addedTimer.current) clearTimeout(addedTimer.current);
      addedTimer.current = setTimeout(() => setAddedNote(''), 5000);
      if (amountRef.current) amountRef.current.focus();
      await loadExpenses(monthOffset);
    } catch (err) {
      setErrorMsg('支出の保存に失敗しました。もう一度お試しください。' + (isMedical && err?.message ? `（${err.message}）` : ''));
    } finally {
      setSubmitting(false);
    }
  }
  function startEditExpense(e) {
    setEditingExpenseId(e.id);
    setEditDraft({ date: e.date, amount: e.amount, category: e.category, method: e.method, who: e.who || registrantNames[0] || '', store: e.store || '', memo: e.memo || '' });
  }
  function cancelEditExpense() { setEditingExpenseId(null); setEditDraft({}); }
  async function saveEditExpense(id) {
    try {
      await api('/api/expenses', { method: 'PATCH', body: JSON.stringify({ id, ...editDraft, amount: Number(editDraft.amount) }) });
      setEditingExpenseId(null);
      await loadExpenses(monthOffset);
    } catch { setErrorMsg('支出の更新に失敗しました。'); }
  }
  async function deleteExpense(id) {
    try { await api('/api/expenses?id=' + id, { method: 'DELETE' }); await loadExpenses(monthOffset); }
    catch { setErrorMsg('削除に失敗しました。'); }
  }

  async function saveBudgets() {
    try {
      // 現在存在するカテゴリのぶんだけ送る（削除済みカテゴリの古い値が紛れて失敗するのを防ぐ）＋ 空欄は0として保存
      const payload = {};
      categories.forEach((c) => { payload[c.name] = Number(budgetDraft[c.name]) || 0; });
      await api('/api/budgets', { method: 'POST', body: JSON.stringify({ budgets: payload }) });
      setBudgets(payload);
      setBudgetDraft(payload);
      setBudgetNote('保存しました。');
      setTimeout(() => setBudgetNote(''), 2500);
    } catch (err) {
      setBudgetNote('保存に失敗しました：' + (err?.message || '不明なエラー'));
    }
  }
  async function addCategory() {
    if (!newCatName.trim()) return;
    try { await api('/api/categories', { method: 'POST', body: JSON.stringify({ name: newCatName.trim(), color: newCatColor }) }); setNewCatName(''); await loadCore(); }
    catch { setErrorMsg('カテゴリの追加に失敗しました。'); }
  }
  async function deleteCategory(name) {
    if (categories.length <= 1) return;
    try { await api('/api/categories?name=' + encodeURIComponent(name), { method: 'DELETE' }); await loadCore(); }
    catch { setErrorMsg('カテゴリの削除に失敗しました。'); }
  }
  async function addMethod() {
    if (!newMethodName.trim()) return;
    try { await api('/api/methods', { method: 'POST', body: JSON.stringify({ name: newMethodName.trim() }) }); setNewMethodName(''); await loadCore(); }
    catch { setErrorMsg('支払い方法の追加に失敗しました。'); }
  }
  async function deleteMethod(name) {
    if (methods.length <= 1) return;
    try { await api('/api/methods?name=' + encodeURIComponent(name), { method: 'DELETE' }); await loadCore(); }
    catch { setErrorMsg('支払い方法の削除に失敗しました。'); }
  }
  async function reorderCategories(order) {
    setCategories((prev) => order.map((name) => prev.find((c) => c.name === name)).filter(Boolean));
    try { await api('/api/categories', { method: 'POST', body: JSON.stringify({ order }) }); }
    catch { setErrorMsg('カテゴリの並び替えの保存に失敗しました。'); await loadCore(); }
  }
  async function reorderMethods(order) {
    setMethods(order);
    try { await api('/api/methods', { method: 'POST', body: JSON.stringify({ order }) }); }
    catch { setErrorMsg('支払い方法の並び替えの保存に失敗しました。'); await loadCore(); }
  }

  async function addRegistrant() {
    if (!newRegistrantName.trim()) return;
    try { await api('/api/registrants', { method: 'POST', body: JSON.stringify({ name: newRegistrantName.trim() }) }); setNewRegistrantName(''); await loadCore(); }
    catch { setErrorMsg('登録者の追加に失敗しました。'); }
  }
  function startEditRegistrant(r) { setEditingRegistrantId(r.id); setEditRegistrantName(r.name); }
  function cancelEditRegistrant() { setEditingRegistrantId(null); setEditRegistrantName(''); }
  async function saveEditRegistrant(id) {
    if (!editRegistrantName.trim()) return;
    try {
      await api('/api/registrants', { method: 'PATCH', body: JSON.stringify({ id, name: editRegistrantName.trim() }) });
      setEditingRegistrantId(null);
      await loadCore();
      await loadExpenses(monthOffset);
    } catch { setErrorMsg('登録者の更新に失敗しました。'); }
  }
  async function deleteRegistrant(name) {
    if (registrants.length <= 1) return;
    try { await api('/api/registrants?name=' + encodeURIComponent(name), { method: 'DELETE' }); await loadCore(); }
    catch { setErrorMsg('登録者の削除に失敗しました。'); }
  }

  const BUDGET_ITEM_INPUTS = {
    income: [newIncomeLabel, setNewIncomeLabel, newIncomeAmount, setNewIncomeAmount],
    fixed: [newFixedLabel, setNewFixedLabel, newFixedAmount, setNewFixedAmount],
    variable: [newVariableLabel, setNewVariableLabel, newVariableAmount, setNewVariableAmount],
    discretionary: [newDiscretionaryLabel, setNewDiscretionaryLabel, newDiscretionaryAmount, setNewDiscretionaryAmount],
    asset: [newAssetLabel, setNewAssetLabel, newAssetAmount, setNewAssetAmount]
  };
  async function addBudgetItem(type) {
    const [label, setLabel, amt, setAmt] = BUDGET_ITEM_INPUTS[type];
    if (!label.trim()) return;
    try {
      await api('/api/budget-items', { method: 'POST', body: JSON.stringify({ month: monthKeyOf(monthOffset), type, label: label.trim(), amount: Number(amt) || 0 }) });
      setLabel(''); setAmt('');
      await loadBudgetItems(monthOffset);
    } catch { setErrorMsg('項目の追加に失敗しました。'); }
  }
  function startEditBudgetItem(item) { setEditingBudgetItemId(item.id); setEditBudgetItemDraft({ label: item.label, amount: item.amount }); }
  function cancelEditBudgetItem() { setEditingBudgetItemId(null); setEditBudgetItemDraft({}); }
  async function saveEditBudgetItem(id) {
    try {
      await api('/api/budget-items', { method: 'PATCH', body: JSON.stringify({ id, ...editBudgetItemDraft, amount: Number(editBudgetItemDraft.amount) || 0 }) });
      setEditingBudgetItemId(null);
      await loadBudgetItems(monthOffset);
    } catch { setErrorMsg('項目の更新に失敗しました。'); }
  }
  async function deleteBudgetItem(id) {
    try { await api('/api/budget-items?id=' + id, { method: 'DELETE' }); await loadBudgetItems(monthOffset); }
    catch { setErrorMsg('項目の削除に失敗しました。'); }
  }
  async function reorderBudgetItems(type, order) {
    setBudgetItems((prev) => {
      const reordered = order.map((id) => prev.find((i) => i.id === id)).filter(Boolean);
      const others = prev.filter((i) => i.type !== type);
      return [...others, ...reordered];
    });
    try { await api('/api/budget-items', { method: 'POST', body: JSON.stringify({ order }) }); }
    catch { setErrorMsg('並び替えの保存に失敗しました。'); await loadBudgetItems(monthOffset); }
  }
  async function toggleBudgetItemExcluded(item) {
    setBudgetItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, excluded: !i.excluded } : i)));
    try { await api('/api/budget-items', { method: 'PATCH', body: JSON.stringify({ id: item.id, excluded: !item.excluded }) }); }
    catch { setErrorMsg('項目の更新に失敗しました。'); await loadBudgetItems(monthOffset); }
  }

  const SAMPLE_TAG = 'サンプル:';
  async function addSampleData() {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + monthOffset);
    const y = d.getFullYear(), m = d.getMonth();
    const cats = categories.length ? categories : [{ name: '食費' }];
    const meths = methods.length ? methods : ['現金'];
    const pick = (arr, i) => arr[i % arr.length];
    const samples = [
      { day: 2, amount: 3480, store: '〇〇スーパー' },
      { day: 3, amount: 1200, store: '△△食堂' },
      { day: 5, amount: 780, store: 'ドラッグストア□□' },
      { day: 8, amount: 5600, store: '焼肉屋さん', memo: '誕生日祝い' },
      { day: 11, amount: 2150, store: 'ホームセンター' },
      { day: 14, amount: 980, store: 'カフェ' },
      { day: 18, amount: 4300, store: '映画館', memo: '前売り券込み' },
      { day: 22, amount: 1650, store: 'コンビニ' }
    ];
    try {
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        await api('/api/expenses', {
          method: 'POST',
          body: JSON.stringify({
            date: `${y}-${String(m + 1).padStart(2, '0')}-${String(s.day).padStart(2, '0')}`,
            amount: s.amount,
            category: pick(cats, i).name,
            method: pick(meths, i),
            who: pick(registrantNames.length ? registrantNames : ['自分'], i),
            store: SAMPLE_TAG + s.store,
            memo: s.memo || ''
          })
        });
      }
      await loadExpenses(monthOffset);
      setSampleNote(samples.length + '件のサンプルを入れました。');
    } catch { setSampleNote('サンプルの追加に失敗しました。'); }
    setTimeout(() => setSampleNote(''), 2500);
  }
  async function clearSampleData() {
    const targets = expenses.filter((e) => (e.store || '').startsWith(SAMPLE_TAG));
    try {
      for (const t of targets) await api('/api/expenses?id=' + t.id, { method: 'DELETE' });
      await loadExpenses(monthOffset);
      setSampleNote(targets.length > 0 ? targets.length + '件のサンプルを消しました。' : '消せるサンプルはありませんでした。');
    } catch { setSampleNote('削除に失敗しました。'); }
    setTimeout(() => setSampleNote(''), 2500);
  }

  function exportCsv() {
    let list = [...expenses].sort((a, b) => a.date.localeCompare(b.date));
    if (filterCat !== 'all') list = list.filter((e) => e.category === filterCat);
    if (filterMethod !== 'all') list = list.filter((e) => e.method === filterMethod);
    if (calendarDay) list = list.filter((e) => e.date === calendarDay);
    const header = ['日付', 'カテゴリ', '支払い方法', '金額', '入力者', '店舗', 'メモ'];
    const rows = list.map((e) => [e.date, e.category, e.method, e.amount, e.who || '', (e.store || '').replace(/"/g, '""'), (e.memo || '').replace(/"/g, '""')]);
    const csv = [header, ...rows].map((r) => r.map((v) => `"${String(v)}"`).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `kakeibo_${monthKeyOf(monthOffset)}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function logout() { await fetch('/api/logout', { method: 'POST' }); router.replace('/login'); }

  const dayTotals = useMemo(() => {
    const map = {};
    expenses.forEach((e) => { map[e.date] = (map[e.date] || 0) + Number(e.amount); });
    return map;
  }, [expenses]);
  const calendarCells = useMemo(() => calendarCellsOf(monthOffset), [monthOffset]);

  let filteredHistory = [...expenses].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  if (filterCat !== 'all') filteredHistory = filteredHistory.filter((e) => e.category === filterCat);
  if (filterMethod !== 'all') filteredHistory = filteredHistory.filter((e) => e.method === filterMethod);
  if (calendarDay) filteredHistory = filteredHistory.filter((e) => e.date === calendarDay);

  const printRows = [...expenses].sort((a, b) => a.date.localeCompare(b.date));

  // 入力中の文字を含む候補を上から8件。未入力ならよく使う店をそのまま出す。
  const storeSuggestions = useMemo(() => {
    const q = store.trim().toLowerCase();
    const list = q
      ? storeOptions.filter((s) => s.name.toLowerCase().includes(q))
      : storeOptions;
    // 入力した文字とちょうど同じ候補しかないときは、出す意味がないので隠す
    if (q && list.length === 1 && list[0].name.toLowerCase() === q) return [];
    return list.slice(0, 8);
  }, [store, storeOptions]);

  return (
    <>
      {!splashGone && (
        <div className={'splash' + (booted ? ' hide' : '')}>
          <div className="splash-inner">
            <div className="splash-title mincho">おうち帳簿</div>
            <div className="splash-sub">読み込んでいます…</div>
          </div>
        </div>
      )}
      {errorMsg && <div id="storageError">⚠ {errorMsg}</div>}

      <header className="cover">
        <div className="cover-top">
          <div className="cover-title mincho">おうち帳簿</div>
        </div>
        <div className="month-nav">
          <button onClick={() => setMonthOffset((v) => v - 1)} aria-label="前の月">‹</button>
          <div className="month-label mincho">{monthLabelOf(monthOffset)}</div>
          <button onClick={() => monthOffset < 0 && setMonthOffset((v) => v + 1)} aria-label="次の月">›</button>
        </div>
        <div className="mini-dash-wrap">
          <div className="mini-dash-label mincho">今月、あと使える</div>
          <div className="mini-dash">
            {HEADER_CATEGORIES.filter((name) => categories.find((c) => c.name === name)).map((name) => {
              const cat = categories.find((c) => c.name === name);
              const budget = Number(budgets[name]) || 0;
              const spent = expenses.filter((e) => e.category === name).reduce((s, e) => s + Number(e.amount), 0);
              const remainCat = budget - spent;
              const over = remainCat < 0;
              return (
                <div key={name} className={'mini-card' + (over ? ' over' : '')}>
                  <span className="mini-card-dot" style={{ background: over ? '#B3A99A' : cat.color }} />
                  <div className="mini-card-name">{name}</div>
                  <div className="mini-card-amount">{yen(remainCat)}</div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="sync-row">
          <span className="sync-dot" />
          <button className="sync-text" onClick={logout}>
            {syncedAt ? '同期済み・' + syncedAt.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '同期中…'}　|　ログアウト
          </button>
        </div>
      </header>

      <nav className="tabs no-print">
        {[
          ['dashboard', '台帳'],
          ['add', '記入'],
          ['history', '履歴'],
          ['budget', '収支'],
          ['medical', '医療費'],
          ['settings', '設定']
        ].map(([key, label]) => (
          <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}</button>
        ))}
      </nav>

      <main className="no-print">
        {tab === 'dashboard' && (
          <>
            <div className="card">
              <div className="section-title">今月のカテゴリ別収支</div>
              {categories.map((c) => {
                const budget = Number(budgets[c.name]) || 0;
                const spent = expenses.filter((e) => e.category === c.name).reduce((s, e) => s + Number(e.amount), 0);
                const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : spent > 0 ? 100 : 0;
                const over = spent > budget;
                return (
                  <div className="cat-row" key={c.name}>
                    <div className="cat-row-top">
                      <div className="cat-name"><span className="cat-mark" style={{ background: c.color }} />{c.name}</div>
                      <div className="cat-figures"><b>{yen(spent)}</b> / {yen(budget)}</div>
                    </div>
                    <div className="bar-track"><div className="bar-fill" style={{ width: pct + '%', background: over ? '#A8543D' : c.color }} /></div>
                    <div className={'cat-remain' + (over ? ' over' : '')}>{over ? '予算オーバー ' + yen(spent - budget) : '残り ' + yen(budget - spent)}</div>
                  </div>
                );
              })}
              <div className="total-row">
                <div className="label mincho">合計</div>
                <div className={'value' + (totalSpent > totalBudget ? ' over' : '')}>{yen(totalSpent)} / {yen(totalBudget)}</div>
              </div>
            </div>
            <div className="card">
              <div className="section-title">支払い方法ごとの合計（今月）</div>
              {expenses.length === 0 ? (
                <div style={{ color: 'var(--ink-soft)' }}>今月はまだ記録がありません。</div>
              ) : (
                Object.entries(expenses.reduce((acc, e) => { acc[e.method] = (acc[e.method] || 0) + Number(e.amount); return acc; }, {}))
                  .sort((a, b) => b[1] - a[1]).map(([m, total]) => (
                    <div key={m} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px dashed var(--rule)' }}>
                      <span>{m}</span><b>{yen(total)}</b>
                    </div>
                  ))
              )}
            </div>

            <div className="card">
              <div className="section-title">直近6か月の推移（実績と予算）</div>
              <TrendChart active={tab === 'dashboard'} trend={trend} category={null} budgetValue={totalBudget} color="#C1694F" />
            </div>

            {HEADER_CATEGORIES.filter((name) => categories.find((c) => c.name === name)).map((name) => (
              <div className="card" key={name}>
                <div className="section-title">直近6か月の推移：{name}</div>
                <TrendChart
                  active={tab === 'dashboard'}
                  trend={trend}
                  category={name}
                  budgetValue={Number(budgets[name]) || 0}
                  color={(categories.find((c) => c.name === name) || {}).color || '#C1694F'}
                />
              </div>
            ))}
          </>
        )}

        {tab === 'add' && (
          <>
            <div className="card">
              <div className="section-title">支出を記入</div>
              <form onSubmit={submitExpense}>
                <label>入力者</label>
                <div className="chip-group">
                  {registrantNames.map((w) => (<div key={w} className={'chip' + (who === w ? ' selected' : '')} onClick={() => setWho(w)}>{w}</div>))}
                </div>
                <label>日付</label>
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
                <label>カテゴリ</label>
                <div className="chip-group">
                  {categories.map((c) => (<div key={c.name} className={'chip' + (selectedCat === c.name ? ' selected' : '')} onClick={() => setSelectedCat(c.name)}>{c.name}</div>))}
                </div>
                {isMedical && (
                  <MedicalFields
                    draft={medicalDraft}
                    setDraft={setMedicalDraft}
                    providers={medicalProviders}
                    patients={medicalPatients}
                    memo={memo}
                    onProvidersChanged={loadMedicalMasters}
                  />
                )}
                <label>{!isMedical ? '金額（円）' : medicalDraft.withPharmacy ? '病院で払った医療費（円）' : '窓口で払った医療費（円）'}</label>
                <input
                  ref={amountRef}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  lang="en"
                  enterKeyHint="done"
                  placeholder="例）1280"
                  value={amount}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, '').slice(0, 9))}
                  required
                />
                {isMedical && (
                  amount !== '' && Number(amount) === 0
                    ? <div><span className="medical-only-pill">0円のため家計簿には入れず、医療費記録だけに保存します</span></div>
                    : <div className="medical-hint">小児医療証などで窓口が0円のときは「0」と入力してください。</div>
                )}
                <label>{isMedical && medicalDraft.withPharmacy ? '病院の支払い方法' : '支払い方法'}</label>
                <div className="chip-group">
                  {methods.map((m) => (<div key={m} className={'chip' + (m === '楽天Pay' ? ' rakuten' : '') + (selectedMethod === m ? ' selected' : '')} onClick={() => setSelectedMethod(m)}>{m}</div>))}
                </div>
                {isMedical && (
                  <PharmacyFields
                    draft={medicalDraft}
                    setDraft={setMedicalDraft}
                    providers={medicalProviders}
                    methods={methods}
                    mainMethod={selectedMethod}
                    onProvidersChanged={loadMedicalMasters}
                  />
                )}
                {!isMedical && <label>お店の名前（任意）</label>}
                {!isMedical && <div className="store-box" ref={storeBoxRef}>
                  <input
                    type="text"
                    placeholder="例）〇〇スーパー"
                    value={store}
                    autoComplete="off"
                    onChange={(e) => { setStore(e.target.value); setStoreFocused(true); }}
                    onFocus={() => setStoreFocused(true)}
                  />
                  {storeFocused && storeSuggestions.length > 0 && (
                    <div className="store-suggest">
                      {storeSuggestions.map((s) => (
                        <button
                          type="button"
                          className="store-suggest-item"
                          key={s.name}
                          onClick={() => { setStore(s.name); setStoreFocused(false); }}
                        >
                          <span className="store-suggest-name">{s.name}</span>
                          <span className="store-suggest-count">{s.count}回</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>}
                <label>メモ（任意）</label>
                <input type="text" placeholder="例）友人の誕生日プレゼント" value={memo} onChange={(e) => setMemo(e.target.value)} />
                <button type="submit" className="btn-primary" disabled={submitting}>{submitting ? '記入しています…' : 'この内容で記入する'}</button>
                {isMedical && <div className="medical-hint" style={{ textAlign: 'center' }}>家計簿（医療費の金額のみ）と医療費記録に同時に保存します</div>}
                {addedNote && <div className="added-note">{addedNote}　続けて記入できます。</div>}
              </form>
            </div>
          </>
        )}

        {tab === 'history' && (
          <>
            <div className="card">
              <div className="section-title">{monthLabelOf(monthOffset)}のカレンダー</div>
              <div className="calendar">
                {WEEKDAYS.map((w) => (<div className="calendar-weekday" key={w}>{w}</div>))}
                {calendarCells.map((dateStr, i) => {
                  if (!dateStr) return <div className="calendar-cell empty" key={'empty' + i} />;
                  const total = dayTotals[dateStr] || 0;
                  const day = Number(dateStr.slice(-2));
                  const selected = calendarDay === dateStr;
                  return (
                    <div
                      key={dateStr}
                      className={'calendar-cell' + (total > 0 ? ' has-spend' : '') + (selected ? ' selected' : '')}
                      onClick={() => setCalendarDay(selected ? null : dateStr)}
                    >
                      <div className="calendar-day">{day}</div>
                      {total > 0 && <div className="calendar-amount">{yen(total)}</div>}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <div className="section-title">絞り込み</div>
              {calendarDay && (
                <div className="filter-row">
                  <div className="filter-chip active" onClick={() => setCalendarDay(null)}>{calendarDay.slice(5).replace('-', '/')} のみ表示中 ✕</div>
                </div>
              )}
              <div className="filter-row">
                {['all', ...categories.map((c) => c.name)].map((k) => (<div key={k} className={'filter-chip' + (filterCat === k ? ' active' : '')} onClick={() => setFilterCat(k)}>{k === 'all' ? 'すべて' : k}</div>))}
              </div>
              <div className="filter-row">
                {['all', ...methods].map((k) => (<div key={k} className={'filter-chip' + (filterMethod === k ? ' active' : '')} onClick={() => setFilterMethod(k)}>{k === 'all' ? '支払方法すべて' : k}</div>))}
              </div>
            </div>

            <div className="card">
              {filteredHistory.length === 0 ? (
                <div className="empty-state">この条件の記録はまだありません。</div>
              ) : (
                filteredHistory.map((e) => editingExpenseId === e.id ? (
                  <div className="entry-edit-form" key={e.id}>
                    <div className="grid2" style={{ marginBottom: 8 }}>
                      <div>
                        <label style={{ margin: '0 0 4px' }}>日付</label>
                        <input type="date" value={editDraft.date} onChange={(ev) => setEditDraft({ ...editDraft, date: ev.target.value })} />
                      </div>
                      <div>
                        <label style={{ margin: '0 0 4px' }}>金額</label>
                        <input type="number" value={editDraft.amount} onChange={(ev) => setEditDraft({ ...editDraft, amount: ev.target.value })} />
                      </div>
                    </div>
                    <div className="grid2" style={{ marginBottom: 8 }}>
                      <div>
                        <label style={{ margin: '0 0 4px' }}>カテゴリ</label>
                        <select value={editDraft.category} onChange={(ev) => setEditDraft({ ...editDraft, category: ev.target.value })}>
                          {categories.map((c) => (<option key={c.name} value={c.name}>{c.name}</option>))}
                        </select>
                      </div>
                      <div>
                        <label style={{ margin: '0 0 4px' }}>支払い方法</label>
                        <select value={editDraft.method} onChange={(ev) => setEditDraft({ ...editDraft, method: ev.target.value })}>
                          {methods.map((m) => (<option key={m} value={m}>{m}</option>))}
                        </select>
                      </div>
                    </div>
                    <label style={{ margin: '0 0 4px' }}>入力者</label>
                    <select value={editDraft.who} onChange={(ev) => setEditDraft({ ...editDraft, who: ev.target.value })}>
                      {registrantNames.map((w) => (<option key={w} value={w}>{w}</option>))}
                    </select>
                    <label style={{ margin: '8px 0 4px' }}>お店の名前</label>
                    <input type="text" value={editDraft.store} onChange={(ev) => setEditDraft({ ...editDraft, store: ev.target.value })} />
                    <label style={{ margin: '8px 0 4px' }}>メモ</label>
                    <input type="text" value={editDraft.memo} onChange={(ev) => setEditDraft({ ...editDraft, memo: ev.target.value })} />
                    <div className="btn-row">
                      <button className="btn-secondary" onClick={() => saveEditExpense(e.id)}>保存</button>
                      <button className="btn-secondary" onClick={cancelEditExpense}>キャンセル</button>
                    </div>
                  </div>
                ) : (
                  <div className="entry" key={e.id}>
                    <div className="entry-left">
                      <div className="entry-date">{e.date.slice(5).replace('-', '/')}　{e.who || ''}</div>
                      <div className="entry-memo">{e.store || e.category}</div>
                      {e.memo && <div className="entry-note">{e.memo}</div>}
                      <div className="entry-tags">
                        <span className="tag">{e.category}</span>
                        <span className={'tag' + (e.method === '楽天Pay' ? ' rakuten' : '')}>{e.method}</span>
                      </div>
                    </div>
                    <div className="entry-right">
                      <div className="entry-amount">{yen(e.amount)}</div>
                      <button className="del-btn" onClick={() => startEditExpense(e)} aria-label="編集">✎</button>
                      <button className="del-btn" onClick={() => deleteExpense(e.id)} aria-label="削除">✕</button>
                    </div>
                  </div>
                ))
              )}
              <div className="btn-row">
                <button className="btn-secondary" onClick={exportCsv}>CSVでダウンロード</button>
                <button className="btn-secondary" onClick={() => window.print()}>PDFで保存（印刷）</button>
              </div>
            </div>
          </>
        )}

        {tab === 'budget' && (
          <>
            {carriedNotice && <div className="card" style={{ fontSize: 12, color: 'var(--good)' }}>{carriedNotice}</div>}

            <div className="card">
              <div className="section-title">収支サマリー（{monthLabelOf(monthOffset)}：{periodLabelOf(monthOffset)}）</div>
              <div className="budget-summary-row"><span>収入合計</span><span><b>{yen(incomeTotal)}</b><DeltaTag value={deltaIncome} /></span></div>
              <div className="budget-summary-row"><span>支出合計</span><span><b>{yen(expenseTotal)}</b><DeltaTag value={deltaExpense} /></span></div>
              <div className="budget-summary-row total">
                <span>収支（収入 − 支出）＝手残り</span>
                <span><b className={balance < 0 ? 'neg' : ''}>{yen(balance)}</b><DeltaTag value={deltaBalance} /></span>
              </div>
              <div className="budget-summary-row muted"><span>参考：台帳の変動費実績（食費・外食費など）</span><span>{yen(totalSpent)}</span></div>
              <p style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 8, lineHeight: 1.6 }}>
                固定費・変動費はカード請求額などから概算で手入力する想定です。翌月以降は前月の内容を自動で引き継ぐので、金額だけ調整してください。
              </p>
            </div>

            <div className="card">
              <div className="section-title">収入</div>
              {incomeItems.length === 0 && <div className="empty-state">まだ収入の記録がありません。</div>}
              {incomeItems.map((item) => editingBudgetItemId === item.id ? (
                <div className="manage-row" key={item.id}>
                  <input type="text" style={{ flex: 1 }} value={editBudgetItemDraft.label} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, label: ev.target.value })} />
                  <input type="number" style={{ width: 100 }} value={editBudgetItemDraft.amount} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, amount: ev.target.value })} />
                  <button className="manage-del" onClick={() => saveEditBudgetItem(item.id)} aria-label="保存">✓</button>
                  <button className="manage-del" onClick={cancelEditBudgetItem} aria-label="キャンセル">✕</button>
                </div>
              ) : (
                <div className="manage-row" key={item.id}>
                  <div className="manage-name">{item.label}</div>
                  <div style={{ textAlign: 'right' }}><div style={{ fontWeight: 700 }}>{yen(item.amount)}</div><DeltaTag value={deltaFor(item.amount, item.label, 'income')} /></div>
                  <button className="manage-del" onClick={() => startEditBudgetItem(item)} aria-label="編集">✎</button>
                  <button className="manage-del" onClick={() => deleteBudgetItem(item.id)} aria-label="削除">✕</button>
                </div>
              ))}
              <div className="add-row">
                <input type="text" placeholder="例）給与（自分）" value={newIncomeLabel} onChange={(e) => setNewIncomeLabel(e.target.value)} style={{ flex: 2 }} />
                <input type="number" placeholder="金額" value={newIncomeAmount} onChange={(e) => setNewIncomeAmount(e.target.value)} style={{ flex: 1 }} />
                <button onClick={() => addBudgetItem('income')}>追加</button>
              </div>
            </div>

            <div className="card">
              <div className="section-title">支出</div>

              <div className="budget-subheading">固定費（定額）<span className="budget-subtotal">{yen(fixedTotal)}</span></div>
              {fixedExcludedTotal > 0 && <div className="budget-subhint">うち{yen(fixedExcludedTotal)}はカード分のため合計から除外</div>}
              {fixedItems.length === 0 && <div className="empty-state">まだ固定費（定額）の記録がありません。</div>}
              <div>
                {fixedItems.map((item, i) => editingBudgetItemId === item.id ? (
                  <div className="manage-row" key={item.id}>
                    <input type="text" style={{ flex: 1 }} value={editBudgetItemDraft.label} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, label: ev.target.value })} />
                    <input type="number" style={{ width: 100 }} value={editBudgetItemDraft.amount} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, amount: ev.target.value })} />
                    <button className="manage-del" onClick={() => saveEditBudgetItem(item.id)} aria-label="保存">✓</button>
                    <button className="manage-del" onClick={cancelEditBudgetItem} aria-label="キャンセル">✕</button>
                  </div>
                ) : (
                  <div className={'manage-row' + (item.excluded ? ' excluded' : '')} key={item.id}>
                    <ReorderButtons index={i} count={fixedReorder.count} onMove={fixedReorder.move} />
                    <div className="manage-name">{item.label}{item.excluded && <span className="excluded-tag">集計外</span>}</div>
                    <div style={{ textAlign: 'right' }}><div style={{ fontWeight: 700 }}>{yen(item.amount)}</div><DeltaTag value={deltaFor(item.amount, item.label, 'fixed')} /></div>
                    <button className={'manage-del' + (item.excluded ? ' active' : '')} onClick={() => toggleBudgetItemExcluded(item)} aria-label="集計から除外" title="集計から除外（他の項目と二重計上になる場合）">⦸</button>
                    <button className="manage-del" onClick={() => startEditBudgetItem(item)} aria-label="編集">✎</button>
                    <button className="manage-del" onClick={() => deleteBudgetItem(item.id)} aria-label="削除">✕</button>
                  </div>
                ))}
              </div>
              <div className="add-row">
                <input type="text" placeholder="例）家賃・保険" value={newFixedLabel} onChange={(e) => setNewFixedLabel(e.target.value)} style={{ flex: 2 }} />
                <input type="number" placeholder="金額" value={newFixedAmount} onChange={(e) => setNewFixedAmount(e.target.value)} style={{ flex: 1 }} />
                <button onClick={() => addBudgetItem('fixed')}>追加</button>
              </div>

              <div className="budget-subheading" style={{ marginTop: 16 }}>固定費（変動）<span className="budget-subtotal">{yen(variableTotal)}</span></div>
              {variableExcludedTotal > 0 && <div className="budget-subhint">うち{yen(variableExcludedTotal)}はカード分のため合計から除外</div>}
              {variableItems.length === 0 && <div className="empty-state">まだ固定費（変動）の記録がありません。</div>}
              <div>
                {variableItems.map((item, i) => editingBudgetItemId === item.id ? (
                  <div className="manage-row" key={item.id}>
                    <input type="text" style={{ flex: 1 }} value={editBudgetItemDraft.label} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, label: ev.target.value })} />
                    <input type="number" style={{ width: 100 }} value={editBudgetItemDraft.amount} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, amount: ev.target.value })} />
                    <button className="manage-del" onClick={() => saveEditBudgetItem(item.id)} aria-label="保存">✓</button>
                    <button className="manage-del" onClick={cancelEditBudgetItem} aria-label="キャンセル">✕</button>
                  </div>
                ) : (
                  <div className={'manage-row' + (item.excluded ? ' excluded' : '')} key={item.id}>
                    <ReorderButtons index={i} count={variableReorder.count} onMove={variableReorder.move} />
                    <div className="manage-name">{item.label}{item.excluded && <span className="excluded-tag">集計外</span>}</div>
                    <div style={{ textAlign: 'right' }}><div style={{ fontWeight: 700 }}>{yen(item.amount)}</div><DeltaTag value={deltaFor(item.amount, item.label, 'variable')} /></div>
                    <button className={'manage-del' + (item.excluded ? ' active' : '')} onClick={() => toggleBudgetItemExcluded(item)} aria-label="集計から除外" title="集計から除外（変動費と二重計上になる場合）">⦸</button>
                    <button className="manage-del" onClick={() => startEditBudgetItem(item)} aria-label="編集">✎</button>
                    <button className="manage-del" onClick={() => deleteBudgetItem(item.id)} aria-label="削除">✕</button>
                  </div>
                ))}
              </div>
              <div className="add-row">
                <input type="text" placeholder="例）現金おろした分・カード引き落とし" value={newVariableLabel} onChange={(e) => setNewVariableLabel(e.target.value)} style={{ flex: 2 }} />
                <input type="number" placeholder="金額" value={newVariableAmount} onChange={(e) => setNewVariableAmount(e.target.value)} style={{ flex: 1 }} />
                <button onClick={() => addBudgetItem('variable')}>追加</button>
              </div>

              <div className="budget-subheading" style={{ marginTop: 16 }}>変動費<span className="budget-subtotal">{yen(discretionaryTotal)}</span></div>
              {discretionaryItems.length === 0 && <div className="empty-state">まだ変動費の記録がありません。</div>}
              <div>
                {discretionaryItems.map((item, i) => editingBudgetItemId === item.id ? (
                  <div className="manage-row" key={item.id}>
                    <input type="text" style={{ flex: 1 }} value={editBudgetItemDraft.label} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, label: ev.target.value })} />
                    <input type="number" style={{ width: 100 }} value={editBudgetItemDraft.amount} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, amount: ev.target.value })} />
                    <button className="manage-del" onClick={() => saveEditBudgetItem(item.id)} aria-label="保存">✓</button>
                    <button className="manage-del" onClick={cancelEditBudgetItem} aria-label="キャンセル">✕</button>
                  </div>
                ) : (
                  <div className="manage-row" key={item.id}>
                    <ReorderButtons index={i} count={discretionaryReorder.count} onMove={discretionaryReorder.move} />
                    <div className="manage-name">{item.label}</div>
                    <div style={{ textAlign: 'right' }}><div style={{ fontWeight: 700 }}>{yen(item.amount)}</div><DeltaTag value={deltaFor(item.amount, item.label, 'discretionary')} /></div>
                    <button className="manage-del" onClick={() => startEditBudgetItem(item)} aria-label="編集">✎</button>
                    <button className="manage-del" onClick={() => deleteBudgetItem(item.id)} aria-label="削除">✕</button>
                  </div>
                ))}
              </div>
              <div className="add-row">
                <input type="text" placeholder="例）交際費・お小遣い" value={newDiscretionaryLabel} onChange={(e) => setNewDiscretionaryLabel(e.target.value)} style={{ flex: 2 }} />
                <input type="number" placeholder="金額" value={newDiscretionaryAmount} onChange={(e) => setNewDiscretionaryAmount(e.target.value)} style={{ flex: 1 }} />
                <button onClick={() => addBudgetItem('discretionary')}>追加</button>
              </div>
            </div>

            <div className="card">
              <div className="section-title">資産（手残りの内訳）</div>
              {assetItems.length === 0 && <div className="empty-state">まだ資産の記録がありません。現金や各銀行口座の残高を入れてみてください。</div>}
              {assetItems.map((item) => editingBudgetItemId === item.id ? (
                <div className="manage-row" key={item.id}>
                  <input type="text" style={{ flex: 1 }} value={editBudgetItemDraft.label} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, label: ev.target.value })} />
                  <input type="number" style={{ width: 100 }} value={editBudgetItemDraft.amount} onChange={(ev) => setEditBudgetItemDraft({ ...editBudgetItemDraft, amount: ev.target.value })} />
                  <button className="manage-del" onClick={() => saveEditBudgetItem(item.id)} aria-label="保存">✓</button>
                  <button className="manage-del" onClick={cancelEditBudgetItem} aria-label="キャンセル">✕</button>
                </div>
              ) : (
                <div className="manage-row" key={item.id}>
                  <div className="manage-name">{item.label}</div>
                  <div style={{ textAlign: 'right' }}><div style={{ fontWeight: 700 }}>{yen(item.amount)}</div><DeltaTag value={deltaFor(item.amount, item.label, 'asset')} /></div>
                  <button className="manage-del" onClick={() => startEditBudgetItem(item)} aria-label="編集">✎</button>
                  <button className="manage-del" onClick={() => deleteBudgetItem(item.id)} aria-label="削除">✕</button>
                </div>
              ))}
              <div className="add-row">
                <input type="text" placeholder="例）現金・〇〇銀行" value={newAssetLabel} onChange={(e) => setNewAssetLabel(e.target.value)} style={{ flex: 2 }} />
                <input type="number" placeholder="金額" value={newAssetAmount} onChange={(e) => setNewAssetAmount(e.target.value)} style={{ flex: 1 }} />
                <button onClick={() => addBudgetItem('asset')}>追加</button>
              </div>
              <div className="total-row">
                <div className="label mincho">合計</div>
                <div className="value">{yen(assetTotal)}<DeltaTag value={deltaAsset} /></div>
              </div>
            </div>
          </>
        )}

        {tab === 'medical' && (
          <MedicalTab
            providers={medicalProviders}
            patients={medicalPatients}
            onMastersChanged={loadMedicalMasters}
            onExpensesChanged={() => loadExpenses(monthOffset)}
          />
        )}

        {tab === 'settings' && (
          <>
            <div className="card">
              <div className="section-title">月の予算設定</div>
              {categories.map((c) => (
                <div className="budget-input-row" key={c.name}>
                  <div className="cat-name"><span className="cat-mark" style={{ background: c.color }} />{c.name}</div>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    placeholder="0"
                    value={budgetDraft[c.name] ? String(budgetDraft[c.name]) : ''}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 9); // 億超えの誤入力を防止
                      setBudgetDraft({ ...budgetDraft, [c.name]: digits === '' ? 0 : Number(digits) });
                    }}
                  />
                </div>
              ))}
              <div className="budget-total-row">合計：{yen(Object.values(budgetDraft).reduce((s, v) => s + (Number(v) || 0), 0))}</div>
              <button className="btn-primary" onClick={saveBudgets}>予算を保存</button>
              <div className="save-note">{budgetNote}</div>
            </div>

            <div className="card">
              <div className="section-title">カテゴリの管理<span className="reorder-hint">▲▼で並び替え</span></div>
              <div>
                {categories.map((c, i) => (
                  <div className="manage-row" key={c.name}>
                    <ReorderButtons index={i} count={categoryReorder.count} onMove={categoryReorder.move} />
                    <div className="manage-name"><span className="cat-mark" style={{ background: c.color }} />{c.name}</div>
                    <button className="manage-del" onClick={() => deleteCategory(c.name)} aria-label="削除">✕</button>
                  </div>
                ))}
              </div>
              <div className="add-row">
                <input type="color" value={newCatColor} onChange={(e) => setNewCatColor(e.target.value)} />
                <input type="text" placeholder="新しいカテゴリ名" value={newCatName} onChange={(e) => setNewCatName(e.target.value)} />
                <button onClick={addCategory}>追加</button>
              </div>
            </div>

            <div className="card">
              <div className="section-title">支払い方法の管理<span className="reorder-hint">▲▼で並び替え</span></div>
              <div>
                {methodItems.map((m, i) => (
                  <div className="manage-row" key={m.name}>
                    <ReorderButtons index={i} count={methodReorder.count} onMove={methodReorder.move} />
                    <div className="manage-name">{m.name}</div>
                    <button className="manage-del" onClick={() => deleteMethod(m.name)} aria-label="削除">✕</button>
                  </div>
                ))}
              </div>
              <div className="add-row">
                <input type="text" placeholder="新しい支払い方法（例：家族カード）" value={newMethodName} onChange={(e) => setNewMethodName(e.target.value)} />
                <button onClick={addMethod}>追加</button>
              </div>
            </div>

            <div className="card">
              <div className="section-title">登録者の管理</div>
              {registrants.map((r) => editingRegistrantId === r.id ? (
                <div className="manage-row" key={r.id}>
                  <input type="text" style={{ flex: 1 }} value={editRegistrantName} onChange={(e) => setEditRegistrantName(e.target.value)} />
                  <button className="manage-del" onClick={() => saveEditRegistrant(r.id)} aria-label="保存">✓</button>
                  <button className="manage-del" onClick={cancelEditRegistrant} aria-label="キャンセル">✕</button>
                </div>
              ) : (
                <div className="manage-row" key={r.id}>
                  <div className="manage-name">{r.name}</div>
                  <button className="manage-del" onClick={() => startEditRegistrant(r)} aria-label="編集">✎</button>
                  <button className="manage-del" onClick={() => deleteRegistrant(r.name)} aria-label="削除">✕</button>
                </div>
              ))}
              <div className="add-row">
                <input type="text" placeholder="新しい登録者名" value={newRegistrantName} onChange={(e) => setNewRegistrantName(e.target.value)} />
                <button onClick={addRegistrant}>追加</button>
              </div>
            </div>

            <div className="card">
              <div className="section-title">テスト用データ</div>
              <p style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--ink-soft)', margin: '0 0 10px' }}>
                動作確認用に、今月分のサンプル支出を何件か入れてみることができます。あとからまとめて消せます。
              </p>
              <div className="btn-row">
                <button className="btn-secondary" onClick={addSampleData}>サンプルデータを入れる</button>
                <button className="btn-secondary" onClick={clearSampleData}>サンプルデータを消す</button>
              </div>
              <div className="save-note">{sampleNote}</div>
            </div>

            <div className="card">
              <div className="section-title">このアプリについて</div>
              <p style={{ fontSize: 12.5, lineHeight: 1.7, color: 'var(--ink-soft)' }}>
                データはSupabase（自分たちのデータベース）に保存され、PINでログインした人だけが読み書きできます。約8秒ごとに最新の状態へ更新します。<br /><br />
                楽天Payは支払い方法として選んで手入力する運用です。<br /><br />
                PDF出力はブラウザの印刷機能を使っています。<br /><br />
                「収支」タブの固定費は、いずれカード請求額などと連動させる想定ですが、現在は手入力のみです。
              </p>
            </div>
          </>
        )}
      </main>

      <div className="print-only">
        <div className="print-title">おうち帳簿</div>
        <div className="print-sub">{monthLabelOf(monthOffset)}　合計 {yen(totalSpent)} / {yen(totalBudget)}</div>
        <table className="print-table">
          <thead><tr><th>カテゴリ</th><th>予算</th><th>実績</th><th>残り</th></tr></thead>
          <tbody>
            {categories.map((c) => {
              const spent = expenses.filter((e) => e.category === c.name).reduce((s, e) => s + Number(e.amount), 0);
              return (<tr key={c.name}><td>{c.name}</td><td>{yen(budgets[c.name] || 0)}</td><td>{yen(spent)}</td><td>{yen((budgets[c.name] || 0) - spent)}</td></tr>);
            })}
          </tbody>
        </table>
        <table className="print-table">
          <thead><tr><th>日付</th><th>カテゴリ</th><th>支払い方法</th><th>金額</th><th>入力者</th><th>店舗</th><th>メモ</th></tr></thead>
          <tbody>
            {printRows.map((e) => (
              <tr key={e.id}><td>{e.date}</td><td>{e.category}</td><td>{e.method}</td><td>{yen(e.amount)}</td><td>{e.who || ''}</td><td>{e.store || ''}</td><td>{e.memo || ''}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
