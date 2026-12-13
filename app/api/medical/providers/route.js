import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabaseAdmin';

// 毎回DBから読む（ビルド時に結果を固定させない）
export const dynamic = 'force-dynamic';
import { TRANSPORTS } from '../../../../lib/medical';

const TABLE = 'kakeibo_medical_providers';

function cleanFare(v) {
  return Math.max(0, Math.min(999999, Math.round(Number(v) || 0)));
}

export async function GET() {
  const { data, error } = await supabaseAdmin()
    .from(TABLE)
    .select('*')
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ providers: data });
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const name = (body.name || '').trim();
  if (!name) return NextResponse.json({ error: '医療機関名は必須です' }, { status: 400 });
  const transport = TRANSPORTS.includes(body.transport) ? body.transport : '公共交通機関';

  const { data: maxRow } = await supabaseAdmin()
    .from(TABLE).select('sort_order').order('sort_order', { ascending: false }).limit(1).maybeSingle();

  const { data, error } = await supabaseAdmin()
    .from(TABLE)
    .insert({
      name,
      fare_adult: cleanFare(body.fare_adult),
      fare_child: cleanFare(body.fare_child),
      transport,
      sort_order: (maxRow?.sort_order || 0) + 1
    })
    .select()
    .single();
  if (error) {
    const msg = error.code === '23505' ? '同じ名前の医療機関がすでに登録されています' : error.message;
    return NextResponse.json({ error: msg }, { status: 500 });
  }
  return NextResponse.json({ provider: data });
}

export async function PATCH(request) {
  const body = await request.json().catch(() => ({}));
  const { id } = body;
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

  const update = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return NextResponse.json({ error: '医療機関名は必須です' }, { status: 400 });
    update.name = name;
  }
  if (body.fare_adult !== undefined) update.fare_adult = cleanFare(body.fare_adult);
  if (body.fare_child !== undefined) update.fare_child = cleanFare(body.fare_child);
  if (body.transport !== undefined && TRANSPORTS.includes(body.transport)) update.transport = body.transport;

  const { data, error } = await supabaseAdmin().from(TABLE).update(update).eq('id', id).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // 名前を変えたら、過去の記録の表記も揃える
  if (update.name) {
    await supabaseAdmin().from('kakeibo_medical_records').update({ provider_name: update.name }).eq('provider_id', id);
  }
  return NextResponse.json({ provider: data });
}

export async function DELETE(request) {
  const id = request.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  // 過去の記録は provider_name を持っているので、マスタを消しても名前は残る
  const { error } = await supabaseAdmin().from(TABLE).delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
