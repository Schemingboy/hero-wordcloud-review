// GET /api/v2/summary
// 一次请求返回：全站覆盖率 + 全部已有评价英雄的双视角预聚合结果 + 参与评审人摘要（不暴露 reviewer）。

import { json } from '../../_lib/util.js';
import catalog from '../../_lib/v2-catalog.js';

export async function onRequestGet({ env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  try {
    const [aggRes, revRes] = await Promise.all([
      env.DB.prepare(
        'SELECT hero_id, total_count, hardcore_count, agg_all, agg_hardcore, updated_at ' +
          'FROM v2_hero_agg ORDER BY total_count DESC, hero_id ASC'
      ).all(),
      env.DB.prepare(
        'SELECT sid, name, tier, main_roles, hero_count, created_at, updated_at ' +
          'FROM v2_reviewers WHERE hero_count > 0 ORDER BY hero_count DESC, updated_at DESC LIMIT 500'
      ).all(),
    ]);

    const heroes = {};
    let totalReviews = 0;
    let coveredHeroes = 0;
    let multiReviewedHeroes = 0;

    for (const r of aggRes.results || []) {
      let all = null;
      let hardcore = null;
      try {
        all = JSON.parse(r.agg_all);
        hardcore = JSON.parse(r.agg_hardcore);
      } catch {
        continue;
      }
      heroes[r.hero_id] = {
        heroId: r.hero_id,
        totalCount: r.total_count,
        hardcoreCount: r.hardcore_count,
        all,
        hardcore,
        updatedAt: r.updated_at,
      };
      totalReviews += r.total_count;
      if (r.total_count >= 1) coveredHeroes++;
      if (r.total_count >= 2) multiReviewedHeroes++;
    }

    const reviewers = (revRes.results || []).map((r) => {
      let mainRoles = [];
      try {
        mainRoles = JSON.parse(r.main_roles || '[]');
      } catch {
        mainRoles = [];
      }
      return {
        sid: r.sid,
        name: r.name,
        tier: r.tier,
        mainRoles,
        heroCount: r.hero_count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    });

    return json({
      ok: true,
      version: catalog.version,
      patch: catalog.patch,
      inviteRequired: Boolean(env.INVITE_CODE && String(env.INVITE_CODE).trim()),
      stats: {
        totalHeroes: catalog.heroIds.length,
        coveredHeroes,
        multiReviewedHeroes,
        totalReviews,
        reviewerCount: reviewers.length,
      },
      heroes,
      reviewers,
    });
  } catch (e) {
    return json({ ok: false, error: '读取汇总失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'GET' });
}
