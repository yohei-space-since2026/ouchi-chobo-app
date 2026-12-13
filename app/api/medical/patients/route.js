import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabaseAdmin';

// 毎回DBから読む（ビルド時に結果を固定させない）
export const dynamic = 'force-dynamic';
import { FARE_TYPES } from '../../../../lib/medical';

const TABLE = 'kakeibo_medical_patients';

export async function GET() {
  const { data, error } = await supabaseAdmin()
    .from(TABLE)
    .select('*')
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ patients: data });
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const name = (body.name || '').trim();
  if (!name) return NextResponse.json({ error: '名前は必須です' }, { status: 400 });

  const { data: maxRow } = await supabaseAdmin()
    .from(TABLE).select('sort_order').order('sort_order', { ascending: false }).limit(1).maybeSingle();

  const { data, error } = await supabaseAdmin()
    .from(TABLE)
    .insert({ name, fare_type: FARE_TYPES.includes(body.fare_type) ? body.fare_type : '大人', sort_order: (maxRow?.sort_order || 0) + 1 })
    .select()
    .single();
  if (error) {
    const msg = error.code === '23505' ? '同じ名前がすでに登録されています' : error.message;
    return NextResponse.json({ error: msg }, { status: 500 });
  }
  return NextResponse.json({ patient: data });
}

export async function PATCH(request) {
  const body = await request.json().catch(() => ({}));
  if (!body.id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  const update = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return NextResponse.json({ error: '名前は必須です' }, { status: 400 });
    update.name = name;
  }
  if (body.fare_type !== undefined && FARE_TYPES.includes(body.fare_type)) update.fare_type = body.fare_type;
  const name = update.name;

  const { data: current } = await supabaseAdmin().from(TABLE).select('name').eq('id', body.id).maybeSingle();
  const { data, error } = await supabaseAdmin().from(TABLE).update(update).eq('id', body.id).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // 過去の記録の受診者名も新しい名前に揃える
  if (name && current && current.name !== name) {
    await supabaseAdmin().from('kakeibo_medical_records').update({ patient: name }).eq('patient', current.name);
  }
  return NextResponse.json({ patient: data });
}

export async function DELETE(request) {
  const id = request.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  const { error } = await supabaseAdmin().from(TABLE).delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
