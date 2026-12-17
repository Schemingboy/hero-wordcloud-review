// GET /api/v2/heroes/:id
// 返回单英雄双视角聚合 + 所有已提交单人详情（严格不含 reviewer）。

import { json } from '../../../_lib/util.js';
import catalog from '../../../_lib/v2-catalog.js';

const HERO_SET = new Set(catalog.heroIds);

export async function onRequestGet({ params, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  const heroId = Number(params.id);
  if (!Number.isInteger(heroId) || !HERO_SET.has(heroId)) {
    return json({ ok: false, error: '未知英雄 ID' }, 400);
  }

  try {
    const [aggRow, revRes] = await Promise.all([
      env.DB.prepare(
        'SELECT hero_id, total_count, hardcore_count, agg_all, agg_hardcore, updated_at ' +
          'FROM v2_hero_agg WHERE hero_id = ?'
      )
        .bind(heroId)
        .first(),
      env.DB.prepare(
        'SELECT h.sid, r.name, h.tier, r.main_roles, h.payload, h.created_at, h.updated_at ' +
          'FROM v2_hero_reviews h ' +
          'LEFT JOIN v2_reviewers r ON h.sid = r.sid ' +
          'WHERE h.hero_id = ? ORDER BY h.updated_at DESC LIMIT 500'
      )
        .bind(heroId)
        .all(),
    ]);

    let agg = null;
    if (aggRow) {
      agg = {
        heroId: aggRow.hero_id,
        totalCount: aggRow.total_count,
        hardcoreCount: aggRow.hardcore_count,
        all: JSON.parse(aggRow.agg_all),
        hardcore: JSON.parse(aggRow.agg_hardcore),
        updatedAt: aggRow.updated_at,
      };
    }

    const reviews = [];
    for (const row of revRes.results || []) {
      let payload;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        continue;
      }
      let mainRoles = [];
      try {
        mainRoles = JSON.parse(row.main_roles || '[]');
      } catch {
        mainRoles = [];
      }
      reviews.push({
        sid: row.sid,
        name: row.name || '匿名评审',
        tier: row.tier,
        mainRoles,
        ...payload,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    }

    return json({ ok: true, heroId, agg, reviews });
  } catch (e) {
    return json({ ok: false, error: '读取英雄详情失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'GET' });
}
