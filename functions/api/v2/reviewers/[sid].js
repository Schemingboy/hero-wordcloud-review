// GET /api/v2/reviewers/:sid
// 按公开 sid 查某位评审人的公开档案与已提交英雄清单（严格不含 reviewer）。

import { json } from '../../../_lib/util.js';
import { SID16 } from '../../../_lib/v2-validate.js';

export async function onRequestGet({ params, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  const sid = String(params.sid || '');
  if (!SID16.test(sid)) return json({ ok: false, error: '评审编号不合法' }, 400);

  try {
    const [profileRow, revRes] = await Promise.all([
      env.DB.prepare(
        'SELECT sid, name, tier, main_roles, hero_count, created_at, updated_at ' +
          'FROM v2_reviewers WHERE sid = ?'
      )
        .bind(sid)
        .first(),
      env.DB.prepare(
        'SELECT hero_id, tier, payload, created_at, updated_at ' +
          'FROM v2_hero_reviews WHERE sid = ? ORDER BY updated_at DESC'
      )
        .bind(sid)
        .all(),
    ]);

    if (!profileRow) return json({ ok: false, error: '未找到该评审人' }, 404);

    let mainRoles = [];
    try {
      mainRoles = JSON.parse(profileRow.main_roles || '[]');
    } catch {
      mainRoles = [];
    }

    const reviews = [];
    for (const r of revRes.results || []) {
      let payload;
      try {
        payload = JSON.parse(r.payload);
      } catch {
        continue;
      }
      reviews.push({
        heroId: r.hero_id,
        tier: r.tier,
        ...payload,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      });
    }

    return json({
      ok: true,
      reviewer: {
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
    return json({ ok: false, error: '读取评审人详情失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'GET' });
}
