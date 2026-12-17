// POST   /api/v2/reviews → 提交/更新单英雄盲评，同步重算该英雄双视角聚合，直接返回开奖结果
// DELETE /api/v2/reviews → 本人凭 reviewer 口令撤回某个英雄的提交

import { json } from '../../_lib/util.js';
import { validateHeroReview, publicSidV2, MAX_V2_BODY, HEX32 } from '../../_lib/v2-validate.js';
import { recomputeHeroAgg, refreshReviewerCount } from '../../_lib/v2-aggregate.js';
import catalog from '../../_lib/v2-catalog.js';

const HERO_SET = new Set(catalog.heroIds);

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_V2_BODY) return json({ ok: false, error: '提交内容过大' }, 413);

  let doc;
  try {
    doc = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }

  // 可选社群暗号准入（配置 INVITE_CODE 环境变量时生效）
  const expectedInvite = env.INVITE_CODE ? String(env.INVITE_CODE).trim() : '';
  if (expectedInvite) {
    const provided = String(doc?.inviteCode || request.headers.get('x-invite-code') || '').trim();
    if (provided !== expectedInvite) {
      return json({ ok: false, error: '需要正确的圈内暗号才能提交' }, 403);
    }
  }

  const checked = validateHeroReview(doc);
  if (!checked.ok) return json({ ok: false, error: checked.error }, 400);
  const v = checked.value;
  const sid = await publicSidV2(v.reviewer);
  const now = new Date().toISOString();

  const payloadObj = {
    l1: v.l1,
    l2: v.l2,
    l3: v.l3,
    l4: v.l4,
    deps: v.deps,
    summary: v.summary,
  };
  const payload = JSON.stringify(payloadObj);

  try {
    // 1. upsert 评审人档案（更新昵称/视角/主分路，但不暴露 reviewer）
    await env.DB.prepare(
      'INSERT INTO v2_reviewers (reviewer, sid, name, tier, main_roles, hero_count, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, 0, ?, ?) ' +
        'ON CONFLICT(reviewer) DO UPDATE SET ' +
        'name = excluded.name, tier = excluded.tier, main_roles = excluded.main_roles, updated_at = excluded.updated_at'
    )
      .bind(v.reviewer, sid, v.name, v.tier, JSON.stringify(v.mainRoles), now, now)
      .run();

    // 若评审人改了 tier，把其已提交英雄行的冗余 tier 也同步掉
    const prevTierRows = await env.DB.prepare(
      'SELECT DISTINCT hero_id FROM v2_hero_reviews WHERE reviewer = ? AND tier != ?'
    )
      .bind(v.reviewer, v.tier)
      .all();
    const tierChangedHeroes = (prevTierRows.results || []).map((r) => r.hero_id);
    if (tierChangedHeroes.length) {
      await env.DB.prepare('UPDATE v2_hero_reviews SET tier = ? WHERE reviewer = ?')
        .bind(v.tier, v.reviewer)
        .run();
    }

    // 2. upsert 该英雄盲评
    await env.DB.prepare(
      'INSERT INTO v2_hero_reviews (reviewer, sid, hero_id, tier, version, patch, payload, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(reviewer, hero_id) DO UPDATE SET ' +
        'tier = excluded.tier, version = excluded.version, patch = excluded.patch, ' +
        'payload = excluded.payload, updated_at = excluded.updated_at'
    )
      .bind(v.reviewer, sid, v.heroId, v.tier, v.version, v.patch, payload, now, now)
      .run();

    // 3. 刷新该评审人英雄总数 + 重算本英雄聚合（以及改 tier 影响到的其他英雄，限 20 个以内防超时）
    const heroCount = await refreshReviewerCount(env.DB, v.reviewer);
    const agg = await recomputeHeroAgg(env.DB, v.heroId);
    for (const hid of tierChangedHeroes.slice(0, 20)) {
      if (hid !== v.heroId) await recomputeHeroAgg(env.DB, hid);
    }

    return json({
      ok: true,
      sid,
      heroId: v.heroId,
      heroCount,
      updatedAt: now,
      agg,
    });
  } catch (e) {
    return json({ ok: false, error: '写入失败，请稍后再试' }, 500);
  }
}

export async function onRequestDelete({ request, env }) {
  if (!env.DB) return json({ ok: false, error: '服务端未绑定数据库' }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: '请求不是合法 JSON' }, 400);
  }
  const reviewer = String(body?.reviewer || '');
  const heroId = Number(body?.heroId);
  if (!HEX32.test(reviewer)) return json({ ok: false, error: 'reviewer 口令不合法' }, 400);
  if (!Number.isInteger(heroId) || !HERO_SET.has(heroId)) return json({ ok: false, error: '英雄 ID 不合法' }, 400);

  try {
    await env.DB.prepare('DELETE FROM v2_hero_reviews WHERE reviewer = ? AND hero_id = ?')
      .bind(reviewer, heroId)
      .run();
    const heroCount = await refreshReviewerCount(env.DB, reviewer);
    const agg = await recomputeHeroAgg(env.DB, heroId);
    return json({ ok: true, heroId, heroCount, agg });
  } catch (e) {
    return json({ ok: false, error: '撤回失败，请稍后再试' }, 500);
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method not allowed' }, 405, { allow: 'POST, DELETE' });
}
