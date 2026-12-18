// POST /api/v2/proposals/:id/vote → 支持(1) / 取消支持(0)

import { json } from '../../../../_lib/util.js';
import {
  MAX_COMM_BODY,
  checkSameOrigin,
  resolveActorSid,
} from '../../../../_lib/v2-community.js';

export async function onRequestPost({ request, env, params }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);
  if (!checkSameOrigin(request)) return json({ ok: false, error: '仅允许同源访问' }, 403);
  if (Number(request.headers.get('content-length') || 0) > MAX_COMM_BODY) {
    return json({ ok: false, error: '请求内容过大' }, 413);
  }

  const rawId = String(params?.id || '');
  const id = Number(rawId);
  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id < 1) {
    return json({ ok: false, error: '提议不存在' }, 404);
  }

  let doc;
  try {
    doc = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }

  const sid = await resolveActorSid(doc);
  if (!sid) return json({ ok: false, error: '身份校验失败' }, 401);
  const value = doc?.value;
  if (value !== 0 && value !== 1) {
    return json({ ok: false, error: '投票值须为 0 或 1' }, 400);
  }

  try {
    const exists = await env.DB.prepare('SELECT 1 AS ok FROM v2_proposals WHERE id = ?').bind(id).first();
    if (!exists) return json({ ok: false, error: '提议不存在' }, 404);

    if (value === 0) {
      await env.DB.prepare('DELETE FROM v2_proposal_votes WHERE proposal_id = ? AND sid = ?').bind(id, sid).run();
    } else {
      await env.DB.prepare('INSERT OR IGNORE INTO v2_proposal_votes (proposal_id, sid, value) VALUES (?, ?, 1)')
        .bind(id, sid)
        .run();
    }

    const row = await env.DB.prepare('SELECT count(*) AS votes FROM v2_proposal_votes WHERE proposal_id = ?')
      .bind(id)
      .first();
    return json({ ok: true, id, mine: value, votes: row?.votes ?? 0 });
  } catch {
    return json({ ok: false, error: '投票失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'POST' });
}
