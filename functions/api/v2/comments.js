// GET    /api/v2/comments?heroId=64&sort=latest|hot&targetTag=...&parentId=...&offset=0&limit=20
// POST   /api/v2/comments  → 发布英雄评论或回复（仅存派生 sid，绝不泄露 reviewer）
// DELETE /api/v2/comments  → 本人凭 reviewer 口令撤回自己的评论

import { json } from '../../_lib/util.js';
import { HEX32 } from '../../_lib/v2-validate.js';
import {
  HERO_SET,
  MAX_COMM_BODY,
  TIER_SET,
  VALID_TARGET_TAGS,
  checkInviteCode,
  checkRateLimit,
  checkSameOrigin,
  cleanText,
  parseViewerSid,
  resolveActorSid,
} from '../../_lib/v2-community.js';

export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);
  if (!checkSameOrigin(request)) return json({ ok: false, error: '仅允许同源访问' }, 403);

  const url = new URL(request.url);
  const heroId = Number(url.searchParams.get('heroId'));
  if (!Number.isInteger(heroId) || !HERO_SET.has(heroId)) {
    return json({ ok: false, error: '未知英雄 ID' }, 400);
  }
  const sort = url.searchParams.get('sort') === 'hot' ? 'hot' : 'latest';
  const targetTag = (url.searchParams.get('targetTag') || '').trim();
  if (targetTag && !VALID_TARGET_TAGS.has(targetTag)) {
    return json({ ok: false, error: '未知标签筛选' }, 400);
  }

  let parentId = null;
  const rawParent = url.searchParams.get('parentId');
  if (rawParent !== null && rawParent !== '') {
    parentId = Number(rawParent);
    if (!Number.isInteger(parentId) || parentId < 1) {
      return json({ ok: false, error: 'parentId 无效' }, 400);
    }
  }

  const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0);
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 20) || 20));
  const viewerSid = await parseViewerSid(request);

  const whereParts = ['c.hero_id = ?'];
  const binds = [viewerSid, heroId];
  if (parentId === null) {
    whereParts.push('c.parent_id IS NULL');
  } else {
    whereParts.push('c.parent_id = ?');
    binds.push(parentId);
  }
  if (targetTag) {
    whereParts.push('c.target_tag = ?');
    binds.push(targetTag);
  }
  binds.push(limit + 1, offset);

  const order =
    parentId !== null
      ? 'c.id ASC'
      : sort === 'hot'
        ? 'score DESC, c.id DESC'
        : 'c.id DESC';

  try {
    const sql = `
      SELECT c.id, c.hero_id AS heroId, c.parent_id AS parentId, c.target_tag AS targetTag,
             c.sid, c.name, c.tier, c.body, c.created_at AS createdAt,
             count(CASE WHEN v.value = 1 THEN 1 END) AS up,
             count(CASE WHEN v.value = -1 THEN 1 END) AS down,
             coalesce(sum(v.value), 0) AS score,
             coalesce(max(CASE WHEN v.sid = ? THEN v.value END), 0) AS mine,
             (SELECT count(*) FROM v2_comments r WHERE r.parent_id = c.id) AS replies
      FROM v2_comments c
      LEFT JOIN v2_comment_votes v ON v.comment_id = c.id
      WHERE ${whereParts.join(' AND ')}
      GROUP BY c.id
      ORDER BY ${order}
      LIMIT ? OFFSET ?
    `;
    const { results } = await env.DB.prepare(sql).bind(...binds).all();
    const rows = results || [];
    const items = rows.slice(0, limit);
    const totalRow = await env.DB.prepare(
      'SELECT count(*) AS cnt FROM v2_comments WHERE hero_id = ? AND parent_id IS NULL'
    )
      .bind(heroId)
      .first();

    return json({
      ok: true,
      items,
      more: rows.length > limit,
      totalRoot: totalRow?.cnt ?? 0,
    });
  } catch {
    return json({ ok: false, error: '读取讨论失败' }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);
  if (!checkSameOrigin(request)) return json({ ok: false, error: '仅允许同源访问' }, 403);
  if (Number(request.headers.get('content-length') || 0) > MAX_COMM_BODY) {
    return json({ ok: false, error: '请求内容过大' }, 413);
  }

  let doc;
  try {
    doc = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }
  if (!checkInviteCode(request, env, doc)) {
    return json({ ok: false, error: '需要正确的圈内暗号才能发言' }, 403);
  }

  const sid = await resolveActorSid(doc);
  if (!sid) return json({ ok: false, error: '缺少有效的设备身份标识' }, 401);

  const heroId = Number(doc?.heroId);
  if (!Number.isInteger(heroId) || !HERO_SET.has(heroId)) {
    return json({ ok: false, error: '未知英雄 ID' }, 400);
  }
  const name = cleanText(doc?.name, 1, 32);
  if (!name) return json({ ok: false, error: '请先设置评审昵称（1–32 字）' }, 400);
  const tier = typeof doc?.tier === 'string' && TIER_SET.has(doc.tier) ? doc.tier : 'high';
  const body = cleanText(doc?.body, 1, 500);
  if (!body) return json({ ok: false, error: '评论内容需 1–500 字' }, 400);
  const targetTag = typeof doc?.targetTag === 'string' && VALID_TARGET_TAGS.has(doc.targetTag)
    ? doc.targetTag
    : 'general';
  const requestId = String(doc?.requestId || '');
  if (!HEX32.test(requestId)) return json({ ok: false, error: 'requestId 格式无效' }, 400);

  let parentId = null;
  if (doc?.parentId !== undefined && doc?.parentId !== null) {
    parentId = Number(doc.parentId);
    if (!Number.isInteger(parentId) || parentId < 1) {
      return json({ ok: false, error: 'parentId 无效' }, 400);
    }
  }

  try {
    const old = await env.DB.prepare(
      'SELECT id, hero_id, parent_id, target_tag, body FROM v2_comments WHERE sid = ? AND request_id = ?'
    )
      .bind(sid, requestId)
      .first();
    if (old) {
      if (old.hero_id !== heroId || old.parent_id !== parentId || old.body !== body) {
        return json({ ok: false, error: '提交编号已使用' }, 409);
      }
      return json({ ok: true, id: old.id, sid });
    }

    if (parentId !== null) {
      const root = await env.DB.prepare(
        'SELECT 1 AS ok FROM v2_comments WHERE id = ? AND hero_id = ? AND parent_id IS NULL'
      )
        .bind(parentId, heroId)
        .first();
      if (!root) return json({ ok: false, error: '原评论不存在' }, 404);
    }

    if (!(await checkRateLimit(env.DB, 'v2_comments', sid, 15))) {
      return json({ ok: false, error: '发言过于频繁，请稍后再试' }, 429);
    }

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const res = await env.DB.prepare(
      `INSERT INTO v2_comments (hero_id, parent_id, target_tag, sid, name, tier, body, request_id, created_at, created_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(heroId, parentId, targetTag, sid, name, tier, body, requestId, nowIso, nowMs)
      .run();

    return json({ ok: true, id: Number(res.meta.last_row_id), sid, createdAt: nowIso });
  } catch {
    return json({ ok: false, error: '发布评论失败' }, 500);
  }
}

export async function onRequestDelete({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);
  if (!checkSameOrigin(request)) return json({ ok: false, error: '仅允许同源访问' }, 403);

  let doc;
  try {
    doc = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }
  const sid = await resolveActorSid(doc);
  if (!sid) return json({ ok: false, error: '身份校验失败' }, 401);
  const id = Number(doc?.id);
  if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: '评论 ID 无效' }, 400);

  try {
    const row = await env.DB.prepare('SELECT id FROM v2_comments WHERE id = ? AND sid = ?').bind(id, sid).first();
    if (!row) return json({ ok: false, error: '找不到你的评论' }, 404);
    await env.DB.prepare('DELETE FROM v2_comment_votes WHERE comment_id = ? OR comment_id IN (SELECT id FROM v2_comments WHERE parent_id = ?)')
      .bind(id, id)
      .run();
    await env.DB.prepare('DELETE FROM v2_comments WHERE parent_id = ?').bind(id).run();
    await env.DB.prepare('DELETE FROM v2_comments WHERE id = ? AND sid = ?').bind(id, sid).run();
    return json({ ok: true, id });
  } catch {
    return json({ ok: false, error: '撤回评论失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'GET, POST, DELETE' });
}
