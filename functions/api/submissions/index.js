// GET  /api/submissions → 全部已提交评价的摘要（不含 cells；不暴露 reviewer）
// POST /api/submissions → 提交/更新一份评价（按 reviewer 幂等 upsert）
//
// 存储：Cloudflare D1 表 submissions（见 migrations/0001_submissions.sql）。
// 设计取舍见 docs/ARCHITECTURE.md：一份评价一行，payload 存整份 JSON（≤ 450 KB）。

import { json } from '../../_lib/util.js';
import { validateSubmission, MAX_BODY } from '../../_lib/validate.js';

/** 公开编号：sha256(reviewer) 的前 16 位十六进制；反推不出 reviewer（写入口令）。 */
async function publicId(reviewer) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('hero-wordcloud-review:' + reviewer));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, 16);
}

export async function onRequestGet({ env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);
  try {
    const { results } = await env.DB.prepare(
      'SELECT sid, name, specialty, patch, revision, cells, rated, completed, created_at, updated_at ' +
        'FROM submissions ORDER BY updated_at DESC LIMIT 500'
    ).all();
    const submissions = (results || []).map((r) => ({
      sid: r.sid,
      name: r.name,
      specialty: r.specialty,
      patch: r.patch,
      revision: r.revision,
      cells: r.cells,
      rated: r.rated,
      completed: r.completed,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
    return json({ ok: true, count: submissions.length, submissions });
  } catch (e) {
    return json({ ok: false, error: '读取失败' }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) return json({ ok: false, error: '提交内容过大' }, 413);

  let doc;
  try {
    doc = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }

  const checked = validateSubmission(doc);
  if (!checked.ok) return json({ ok: false, error: checked.error }, 400);
  const s = checked.value;
  const sid = await publicId(s.reviewer);

  const now = new Date().toISOString();
  const payload = JSON.stringify({
    schema_id: s.schema_id,
    reviewer: s.reviewer,
    name: s.name,
    specialty: s.specialty,
    patch: s.patch,
    revision: s.revision,
    exported: s.exported,
    completed: s.completed,
    favorites: s.favorites,
    cells: s.cells,
  });

  try {
    await env.DB.prepare(
      'INSERT INTO submissions (reviewer, sid, name, specialty, patch, revision, exported, completed, cells, rated, created_at, updated_at, payload) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(reviewer) DO UPDATE SET ' +
        'name = excluded.name, specialty = excluded.specialty, exported = excluded.exported, ' +
        'completed = excluded.completed, cells = excluded.cells, rated = excluded.rated, ' +
        'updated_at = excluded.updated_at, payload = excluded.payload'
    )
      .bind(
        s.reviewer,
        sid,
        s.name,
        s.specialty,
        s.patch,
        s.revision,
        s.exported,
        s.completed.length,
        s.cells.length,
        s.rated,
        now,
        now,
        payload
      )
      .run();
  } catch (e) {
    return json({ ok: false, error: '写入失败，请稍后再试' }, 500);
  }

  return json({ ok: true, sid, updatedAt: now, cells: s.cells.length, rated: s.rated });
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'GET, POST' });
}
