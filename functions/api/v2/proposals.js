// GET    /api/v2/proposals?sort=hot|latest&offset=0&limit=30
// POST   /api/v2/proposals  → 发起词典改进提议（add / improve / delete / favorite）
// DELETE /api/v2/proposals  → 本人凭 reviewer 口令撤回自己的提议

import { json } from '../../_lib/util.js';
import { HEX32 } from '../../_lib/v2-validate.js';
import {
  EXISTING_CANONICAL_NAMES,
  MAX_COMM_BODY,
  TIER_SET,
  VALID_TARGET_TAGS,
  canonicalName,
  checkInviteCode,
  checkRateLimit,
  checkSameOrigin,
  cleanText,
  parseViewerSid,
  resolveActorSid,
} from '../../_lib/v2-community.js';

const KINDS = new Set(['add', 'improve', 'delete', 'favorite']);

export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);
  if (!checkSameOrigin(request)) return json({ ok: false, error: '仅允许同源访问' }, 403);

  const url = new URL(request.url);
  const sort = url.searchParams.get('sort') === 'hot' ? 'hot' : 'latest';
  const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0);
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 30) || 30));
  const viewerSid = await parseViewerSid(request);
  const order = sort === 'hot' ? 'votes DESC, p.id DESC' : 'p.id DESC';

  try {
    const sql = `
      SELECT p.id, p.kind, p.target_tag AS targetTag, p.name, p.body,
             p.sid, p.author_name AS authorName, p.tier, p.created_at AS createdAt,
             count(v.sid) AS votes,
             coalesce(max(CASE WHEN v.sid = ? THEN 1 ELSE 0 END), 0) AS mine
      FROM v2_proposals p
      LEFT JOIN v2_proposal_votes v ON v.proposal_id = p.id
      GROUP BY p.id
      ORDER BY ${order}
      LIMIT ? OFFSET ?
    `;
    const { results } = await env.DB.prepare(sql).bind(viewerSid, limit + 1, offset).all();
    const rows = results || [];
    return json({
      ok: true,
      items: rows.slice(0, limit),
      more: rows.length > limit,
    });
  } catch {
    return json({ ok: false, error: '读取词典提议失败' }, 500);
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
    return json({ ok: false, error: '需要正确的圈内暗号才能提交' }, 403);
  }

  const sid = await resolveActorSid(doc);
  if (!sid) return json({ ok: false, error: '缺少有效的设备身份标识' }, 401);

  const kind = String(doc?.kind || '');
  if (!KINDS.has(kind)) return json({ ok: false, error: '提议类型无效' }, 400);

  const authorName = cleanText(doc?.authorName || doc?.nameAuthor, 1, 32);
  if (!authorName) return json({ ok: false, error: '请先设置评审昵称（1–32 字）' }, 400);
  const tier = typeof doc?.tier === 'string' && TIER_SET.has(doc.tier) ? doc.tier : 'high';
  const requestId = String(doc?.requestId || '');
  if (!HEX32.test(requestId)) return json({ ok: false, error: 'requestId 格式无效' }, 400);

  const body = cleanText(doc?.body ?? '', 0, 500);
  if (body === null) return json({ ok: false, error: '说明内容过长或含无效字符' }, 400);

  let targetTag = null;
  let newName = null;
  let norm = null;

  if (kind === 'add') {
    newName = cleanText(doc?.name, 1, 32);
    norm = newName ? canonicalName(newName) : '';
    if (!newName || !norm) return json({ ok: false, error: '请填写有效的新特质名称（1–32 字）' }, 400);
    if (EXISTING_CANONICAL_NAMES.has(norm)) {
      return json({ ok: false, error: 'v2.1 词典中已有同名维度或特质' }, 409);
    }
  } else {
    targetTag = typeof doc?.targetTag === 'string' ? doc.targetTag.trim() : '';
    if (!targetTag || targetTag === 'general' || !VALID_TARGET_TAGS.has(targetTag)) {
      return json({ ok: false, error: '请选择一个已有词典维度或特质' }, 400);
    }
    if (kind === 'improve' && !body) {
      return json({ ok: false, error: '请填写建议修改的口径描述' }, 400);
    }
  }

  try {
    const old = await env.DB.prepare(
      'SELECT id, kind, target_tag, name, body FROM v2_proposals WHERE sid = ? AND request_id = ?'
    )
      .bind(sid, requestId)
      .first();
    if (old) {
      if (old.kind !== kind || old.target_tag !== targetTag || old.name !== newName || old.body !== body) {
        return json({ ok: false, error: '提交编号已使用' }, 409);
      }
      return json({ ok: true, id: old.id, sid });
    }

    if (norm) {
      const dup = await env.DB.prepare('SELECT 1 AS ok FROM v2_proposals WHERE canonical = ?').bind(norm).first();
      if (dup) return json({ ok: false, error: '已有同名新增提议，可以直接在列表里点赞支持' }, 409);
    }

    if (!(await checkRateLimit(env.DB, 'v2_proposals', sid, 15))) {
      return json({ ok: false, error: '提交过于频繁，请稍后再试' }, 429);
    }

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const res = await env.DB.prepare(
      `INSERT INTO v2_proposals (kind, target_tag, name, canonical, body, sid, author_name, tier, request_id, created_at, created_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(kind, targetTag, newName, norm, body, sid, authorName, tier, requestId, nowIso, nowMs)
      .run();

    const id = Number(res.meta.last_row_id);
    // 发起人默认投 1 票支持
    await env.DB.prepare('INSERT OR IGNORE INTO v2_proposal_votes (proposal_id, sid, value) VALUES (?, ?, 1)')
      .bind(id, sid)
      .run();

    return json({ ok: true, id, sid, createdAt: nowIso });
  } catch (err) {
    if (String(err?.message || '').includes('canonical')) {
      return json({ ok: false, error: '已有同名新增提议，请直接点赞支持' }, 409);
    }
    return json({ ok: false, error: '提交提议失败' }, 500);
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
  if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: '提议 ID 无效' }, 400);

  try {
    const row = await env.DB.prepare('SELECT id FROM v2_proposals WHERE id = ? AND sid = ?').bind(id, sid).first();
    if (!row) return json({ ok: false, error: '找不到你的提议' }, 404);
    await env.DB.prepare('DELETE FROM v2_proposal_votes WHERE proposal_id = ?').bind(id).run();
    await env.DB.prepare('DELETE FROM v2_proposals WHERE id = ? AND sid = ?').bind(id, sid).run();
    return json({ ok: true, id });
  } catch {
    return json({ ok: false, error: '撤回提议失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'GET, POST, DELETE' });
}
