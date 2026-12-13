'use client';
// 医療費画面で使うブラウザ側の小道具

export function yen(n) {
  return '¥' + Math.round(n || 0).toLocaleString('ja-JP');
}

export function digitsOnly(v, max = 9) {
  return String(v ?? '').replace(/[^0-9]/g, '').slice(0, max);
}

export async function api(path, options) {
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
