// POST /api/v2/me
// 跨设备恢复接口：凭本机保存的 32 位 reviewer 口令（放 POST body，不放 URL 以免进访问日志）
// 拉回本人的档案及全部云端已评英雄记录。

import { json } from '../../_lib/util.js';
import { HEX32 } from '../../_lib/v2-validate.js';

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }

  const reviewer = String(body?.reviewer || '').trim().toLowerCase();
  if (!HEX32.test(reviewer)) return json({ ok: false, error: '续填口令格式不对（应为 32 位十六进制）' }, 400);

  try {
    const [profileRow, revRes] = await Promise.all([
      env.DB.prepare(
        'SELECT sid, name, tier, main_roles, hero_count, created_at, updated_at ' +
          'FROM v2_reviewers WHERE reviewer = ?'
      )
        .bind(reviewer)
        .first(),
      env.DB.prepare(
        'SELECT hero_id, payload, updated_at FROM v2_hero_reviews WHERE reviewer = ? ORDER BY updated_at DESC'
      )
        .bind(reviewer)
        .all(),
    ]);

    if (!profileRow) {
      return json({ ok: true, found: false, profile: null, reviews: {} });
    }

    let mainRoles = [];
    try {
      mainRoles = JSON.parse(profileRow.main_roles || '[]');
    } catch {
      mainRoles = [];
    }

    const reviews = {};
    for (const r of revRes.results || []) {
      try {
        reviews[r.hero_id] = { ...JSON.parse(r.payload), updatedAt: r.updated_at };
      } catch {
        /* ignore */
      }
    }

    return json({
      ok: true,
      found: true,
      profile: {
        sid: profileRow.sid,
        name: profileRow.name,
        tier: profileRow.tier,
        mainRoles,
        heroCount: profileRow.hero_count,
        createdAt: profileRow.created_at,
        updatedAt: profileRow.updated_at,
      },
      reviews,
    });
  } catch (e) {
    return json({ ok: false, error: '恢复失败，请稍后再试' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'POST' });
}
