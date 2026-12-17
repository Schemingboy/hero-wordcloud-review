// GET /api/submissions/:sid → 一份完整评价（含 cells），结果页按人下钻用
//
// :sid 是公开编号 sha256(reviewer) 的前 16 位十六进制，不是 reviewer 本身。
// reviewer 是覆盖这份评价的口令，只存在于提交者本机，不对外返回。

import { json } from '../../_lib/util.js';

const SID16 = /^[a-f0-9]{16}$/;

export async function onRequestGet({ params, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);
  const sid = String(params.id || '');
  if (!SID16.test(sid)) return json({ ok: false, error: '评价编号不合法' }, 400);
  try {
    const row = await env.DB.prepare(
      'SELECT payload, created_at, updated_at FROM submissions WHERE sid = ?'
    )
      .bind(sid)
      .first();
    if (!row) return json({ ok: false, error: '没有这份评价' }, 404);
    let payload;
    try {
      payload = JSON.parse(row.payload);
    } catch {
      return json({ ok: false, error: '这份评价的数据损坏了' }, 500);
    }
    const { reviewer, ...rest } = payload; // 不外泄 reviewer（写入口令）
    return json({ ok: true, submission: { ...rest, sid, createdAt: row.created_at, updatedAt: row.updated_at } });
  } catch (e) {
    return json({ ok: false, error: '读取失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'GET' });
}
