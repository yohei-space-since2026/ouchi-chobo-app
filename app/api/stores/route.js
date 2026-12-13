import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabaseAdmin';

// 記入画面のお店名サジェスト用。過去に入力した店名を「よく使う順」で返す。
// 表記ゆれ（略称・正式名）をそろえやすくするのが目的。
export async function GET() {
  const { data, error } = await supabaseAdmin()
    .from('kakeibo_expenses')
    .select('store')
    .not('store', 'is', null)
    .order('date', { ascending: false })
    .limit(3000);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const counts = new Map();
  for (const row of data || []) {
    const name = (row.store || '').trim();
    if (!name) continue;
    if (name.startsWith('サンプル:')) continue; // サンプルデータは候補に出さない
    counts.set(name, (counts.get(name) || 0) + 1);
  }

  const stores = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'))
    .slice(0, 300)
    .map(([name, count]) => ({ name, count }));

  return NextResponse.json({ stores });
}
