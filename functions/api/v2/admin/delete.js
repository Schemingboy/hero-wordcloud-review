// POST /api/v2/admin/delete
// 可选管理清理接口：仅当 Cloudflare Pages 配置了环境变量 ADMIN_TOKEN 且请求头 X-Admin-Token 匹配时可用。
// Body: { sid: "<16位>", heroId?: 123 }  —— 传 heroId 删单条，不传删该评审人全部评价；自动重算受影响英雄聚合。

import { json } from '../../../_lib/util.js';
import { SID16 } from '../../../_lib/v2-validate.js';
import { recomputeHeroAgg, refreshReviewerCount } from '../../../_lib/v2-aggregate.js';

export async function onRequestPost({ request, env }) {
  const token = env.ADMIN_TOKEN ? String(env.ADMIN_TOKEN).trim() : '';
  if (!token) return json({ ok: false, error: '未启用管理接口' }, 404);

  const provided = String(request.headers.get('x-admin-token') || '').trim();
  if (provided !== token) return json({ ok: false, error: '鉴权失败' }, 403);
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }

  const sid = String(body?.sid || '');
  if (!SID16.test(sid)) return json({ ok: false, error: 'sid 不合法' }, 400);

  const heroId = body?.heroId === undefined || body?.heroId === null ? null : Number(body.heroId);
  if (heroId !== null && !Number.isInteger(heroId)) return json({ ok: false, error: 'heroId 不合法' }, 400);

  try {
    const revRow = await env.DB.prepare('SELECT reviewer FROM v2_reviewers WHERE sid = ?').bind(sid).first();
    if (!revRow) return json({ ok: false, error: '未找到该评审人' }, 404);

    let affectedHeroes = [];
    if (heroId !== null) {
      await env.DB.prepare('DELETE FROM v2_hero_reviews WHERE sid = ? AND hero_id = ?').bind(sid, heroId).run();
      affectedHeroes = [heroId];
    } else {
      const rows = await env.DB.prepare('SELECT hero_id FROM v2_hero_reviews WHERE sid = ?').bind(sid).all();
      affectedHeroes = (rows.results || []).map((r) => r.hero_id);
      await env.DB.prepare('DELETE FROM v2_hero_reviews WHERE sid = ?').bind(sid).run();
    }

    const remaining = await refreshReviewerCount(env.DB, revRow.reviewer);
    for (const hid of affectedHeroes) {
      await recomputeHeroAgg(env.DB, hid);
    }

    return json({ ok: true, sid, deletedHeroes: affectedHeroes, remaining });
  } catch (e) {
    return json({ ok: false, error: '删除失败' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'POST' });
}
