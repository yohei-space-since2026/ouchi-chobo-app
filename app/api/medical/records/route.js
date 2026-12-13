import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabaseAdmin';

// 毎回DBから読む（ビルド時に結果を固定させない）
export const dynamic = 'force-dynamic';
import { VISIT_TYPES, KUBUNS, defaultKubunFor } from '../../../../lib/medical';

const TABLE = 'kakeibo_medical_records';

function int(v, max = 999999999) {
  return Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
}

// 画面から来た値を、DBに入れてよい形に整える（undefined の項目は触らない）
function normalize(input) {
  const out = {};
  if (input.paid_on !== undefined) out.paid_on = input.paid_on;
  if (input.patient !== undefined) out.patient = String(input.patient || '').trim();
  if (input.provider_id !== undefined) out.provider_id = input.provider_id ? Number(input.provider_id) : null;
  if (input.provider_name !== undefined) out.provider_name = String(input.provider_name || '').trim();
  if (input.visit_type !== undefined) out.visit_type = VISIT_TYPES.includes(input.visit_type) ? input.visit_type : 'その他';
  if (input.kubun !== undefined) out.kubun = KUBUNS.includes(input.kubun) ? input.kubun : defaultKubunFor(out.visit_type);
  if (input.amount !== undefined) out.amount = int(input.amount);
  if (input.reimbursed !== undefined) out.reimbursed = int(input.reimbursed);
  if (input.transport_amount !== undefined) out.transport_amount = int(input.transport_amount);
  if (input.round_trip !== undefined) out.round_trip = !!input.round_trip;
  if (input.companions !== undefined) out.companions = int(input.companions, 9);
  if (input.in_notice !== undefined) out.in_notice = !!input.in_notice;
  if (input.excluded !== undefined) out.excluded = !!input.excluded;
  if (input.treatment_followed !== undefined) out.treatment_followed = !!input.treatment_followed;
  if (input.memo !== undefined) out.memo = input.memo ? String(input.memo) : null;
  return out;
}

// provider_id が指定されていれば、名称はマスタの正式名に合わせる
async function fillProviderName(rec) {
  if (!rec.provider_id) return rec;
  const { data } = await supabaseAdmin().from('kakeibo_medical_providers').select('name').eq('id', rec.provider_id).maybeSingle();
  if (data) rec.provider_name = data.name;
  return rec;
}

export async function GET(request) {
  const year = request.nextUrl.searchParams.get('year');
  if (!/^\d{4}$/.test(year || '')) return NextResponse.json({ error: 'year is required' }, { status: 400 });

  const { data, error } = await supabaseAdmin()
    .from(TABLE)
    .select('*')
    .gte('paid_on', `${year}-01-01`)
    .lt('paid_on', `${Number(year) + 1}-01-01`)
    .order('paid_on', { ascending: false })
    .order('id', { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ records: data });
}

// 家計簿の支出と医療費記録を1回でまとめて作る。病院＋薬局のように複数件をまとめて送れる。
// body: { entries: [{ expense?, record }] }（1件なら { expense?, record } でもよい）
//   expense: { date, amount, category, method, who, store, memo }。0円の受診は expense なしで送る
export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const entries = Array.isArray(body.entries) ? body.entries : [{ expense: body.expense, record: body.record }];
  if (entries.length === 0 || entries.length > 5) {
    return NextResponse.json({ error: '記録の件数が正しくありません' }, { status: 400 });
  }

  // 先に全件を検査してから保存する（途中で入力ミスが見つかって半端に残るのを防ぐ）
  const prepared = [];
  for (const entry of entries) {
    const { expense } = entry;
    const rec = normalize(entry.record || {});
    if (expense) {
      if (!expense.date || !expense.amount || !expense.category || !expense.method) {
        return NextResponse.json({ error: 'date, amount, category, method は必須です' }, { status: 400 });
      }
      rec.paid_on = expense.date;
      rec.amount = int(expense.amount);
    }
    await fillProviderName(rec);
    if (!rec.paid_on || !rec.patient || !rec.provider_name) {
      return NextResponse.json({ error: '支払日・受診者・医療機関は必須です' }, { status: 400 });
    }
    prepared.push({ expense, rec });
  }

  const createdExpenseIds = [];
  const createdRecordIds = [];
  // 失敗したら、それまでに作った分を取り消す
  async function rollback() {
    if (createdRecordIds.length) await supabaseAdmin().from(TABLE).delete().in('id', createdRecordIds);
    if (createdExpenseIds.length) await supabaseAdmin().from('kakeibo_expenses').delete().in('id', createdExpenseIds);
  }

  const results = [];
  for (const { expense, rec } of prepared) {
    let expenseRow = null;
    if (expense) {
      const { data, error } = await supabaseAdmin()
        .from('kakeibo_expenses')
        .insert({
          date: expense.date,
          amount: int(expense.amount),
          category: expense.category,
          method: expense.method,
          who: expense.who || null,
          store: expense.store || rec.provider_name,
          memo: expense.memo || null
        })
        .select()
        .single();
      if (error) { await rollback(); return NextResponse.json({ error: error.message }, { status: 500 }); }
      expenseRow = data;
      createdExpenseIds.push(data.id);
      rec.expense_id = data.id;
    }
    const { data, error } = await supabaseAdmin().from(TABLE).insert(rec).select().single();
    if (error) { await rollback(); return NextResponse.json({ error: error.message }, { status: 500 }); }
    createdRecordIds.push(data.id);
    results.push({ record: data, expense: expenseRow });
  }
  return NextResponse.json({ results, record: results[0].record, expense: results[0].expense });
}

export async function PATCH(request) {
  const body = await request.json().catch(() => ({}));
  if (!body.id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  const update = await fillProviderName(normalize(body));

  // 医療費を0円に直したら、家計簿の支出は外す（0円は家計簿に入れない）。
  // 支出を消すと記録も一緒に消える設定なので、先につながりを切ってから消す
  let detachedExpenseId = null;
  if (update.amount === 0) {
    const { data: cur } = await supabaseAdmin().from(TABLE).select('expense_id').eq('id', body.id).maybeSingle();
    if (cur?.expense_id) { detachedExpenseId = cur.expense_id; update.expense_id = null; }
  }

  const { data, error } = await supabaseAdmin().from(TABLE).update(update).eq('id', body.id).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (detachedExpenseId) {
    await supabaseAdmin().from('kakeibo_expenses').delete().eq('id', detachedExpenseId);
  }

  // 家計簿側の支出とつながっていれば、日付・金額・お店の名前を揃える
  if (data.expense_id) {
    const sync = {};
    if (update.paid_on !== undefined) sync.date = update.paid_on;
    if (update.amount !== undefined) sync.amount = update.amount;
    if (update.provider_name !== undefined) sync.store = update.provider_name;
    if (Object.keys(sync).length) {
      await supabaseAdmin().from('kakeibo_expenses').update(sync).eq('id', data.expense_id);
    }
  }
  return NextResponse.json({ record: data });
}

// ?id=..&withExpense=1 で、家計簿側の支出もまとめて消す
export async function DELETE(request) {
  const id = request.nextUrl.searchParams.get('id');
  const withExpense = request.nextUrl.searchParams.get('withExpense') === '1';
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

  const { data: rec } = await supabaseAdmin().from(TABLE).select('expense_id').eq('id', id).maybeSingle();
  const { error } = await supabaseAdmin().from(TABLE).delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (withExpense && rec?.expense_id) {
    await supabaseAdmin().from('kakeibo_expenses').delete().eq('id', rec.expense_id);
  }
  return NextResponse.json({ ok: true });
}
