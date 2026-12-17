// functions/_lib/v2-aggregate.js
// 单英雄盲评预聚合：输入该英雄全部评审 payload，算出全员 & 硬核视角（pro/high）统计对象，
// 写入 v2_hero_agg 表，供列表总览、词云投影、高分歧榜和 BP 反向筛选使用。

import catalog from './v2-catalog.js';

const HARDCORE = new Set(catalog.hardcoreTiers);
const round2 = (n) => Math.round(n * 100) / 100;
const round3 = (n) => Math.round(n * 1000) / 1000;

function statsForValues(vals, maxScore) {
  const n = vals.length;
  const dist = new Array(maxScore + 1).fill(0);
  if (!n) return { mean: 0, std: 0, dist };
  let sum = 0;
  for (const v of vals) {
    sum += v;
    if (v >= 0 && v <= maxScore) dist[v]++;
  }
  const mean = sum / n;
  let sq = 0;
  for (const v of vals) sq += (v - mean) * (v - mean);
  const std = Math.sqrt(sq / n);
  return { mean: round2(mean), std: round2(std), dist };
}

export function computeBucket(docs) {
  const n = docs.length;
  if (!n) {
    return {
      count: 0,
      lanes: {},
      flexRate: 0,
      buildFlexRate: 0,
      l1: {},
      l2: {},
      l3: {},
      l4: {},
      deps: {},
      topComps: [],
      topTraits: [],
      controversy: 0,
    };
  }

  // L1 lanes
  const lanes = {};
  for (const r of catalog.roleIds) lanes[r] = { primary: 0, flex: 0, primaryRate: 0, anyRate: 0 };
  let flexMulti = 0;
  let buildFlexCnt = 0;
  for (const d of docs) {
    const p = d.l1?.primaryLanes || [];
    const f = d.l1?.flexLanes || [];
    for (const r of p) if (lanes[r]) lanes[r].primary++;
    for (const r of f) if (lanes[r]) lanes[r].flex++;
    if (p.length + f.length >= 2) flexMulti++;
    if (d.l1?.buildFlex) buildFlexCnt++;
  }
  for (const r of catalog.roleIds) {
    lanes[r].primaryRate = round3(lanes[r].primary / n);
    lanes[r].anyRate = round3((lanes[r].primary + lanes[r].flex) / n);
  }

  // L1 metrics (1..5)
  const l1 = {};
  const allStds = [];
  for (const id of catalog.l1MetricIds) {
    const st = statsForValues(docs.map((d) => d.l1[id]), 5);
    l1[id] = st;
    if (n >= 2) allStds.push(st.std);
  }

  // L2 curve + tempo (1..5)
  const l2 = {};
  for (const id of [...catalog.l2CurveIds, ...catalog.l2TempoIds]) {
    const st = statsForValues(docs.map((d) => d.l2[id]), 5);
    l2[id] = st;
    if (n >= 2) allStds.push(st.std);
  }

  // L3 comps (0..5)
  const l3 = {};
  const topComps = [];
  for (const id of catalog.l3CompIds) {
    const st = statsForValues(docs.map((d) => d.l3[id]), 5);
    l3[id] = st;
    if (n >= 2) allStds.push(st.std);
    if (st.mean >= 1.5) topComps.push({ id, mean: st.mean, std: st.std });
  }
  topComps.sort((a, b) => b.mean - a.mean);

  // L4 sparse traits: mentionRate * condMean = global mean (unselected = 0)
  const l4 = {};
  const topTraits = [];
  for (const tid of catalog.l4TraitIds) {
    const vals = [];
    const dist = [0, 0, 0, 0, 0, 0];
    for (const d of docs) {
      const item = d.l4 && d.l4[tid];
      if (item && Number.isInteger(item.score)) {
        vals.push(item.score);
        dist[item.score]++;
      }
    }
    if (!vals.length) continue;
    const count = vals.length;
    const mentionRate = count / n;
    const condMean = vals.reduce((a, b) => a + b, 0) / count;
    const score = mentionRate * condMean;
    const entry = {
      count,
      mentionRate: round3(mentionRate),
      condMean: round2(condMean),
      score: round2(score),
      dist,
    };
    l4[tid] = entry;
    topTraits.push({ id: tid, ...entry });
  }
  topTraits.sort((a, b) => b.score - a.score || b.count - a.count);

  // Deps
  const deps = {};
  for (const did of catalog.depIds) {
    let cnt = 0;
    for (const d of docs) if (Array.isArray(d.deps) && d.deps.includes(did)) cnt++;
    deps[did] = { count: cnt, rate: round3(cnt / n) };
  }

  // Controversy index: average of top-3 standard deviations when n >= 2
  let controversy = 0;
  if (allStds.length) {
    allStds.sort((a, b) => b - a);
    const topK = allStds.slice(0, 3);
    controversy = round2(topK.reduce((a, b) => a + b, 0) / topK.length);
  }

  return {
    count: n,
    lanes,
    flexRate: round3(flexMulti / n),
    buildFlexRate: round3(buildFlexCnt / n),
    l1,
    l2,
    l3,
    l4,
    deps,
    topComps,
    topTraits: topTraits.slice(0, 14),
    controversy,
  };
}

export async function recomputeHeroAgg(db, heroId) {
  const { results } = await db
    .prepare('SELECT tier, payload FROM v2_hero_reviews WHERE hero_id = ?')
    .bind(heroId)
    .all();

  const rows = results || [];
  if (!rows.length) {
    await db.prepare('DELETE FROM v2_hero_agg WHERE hero_id = ?').bind(heroId).run();
    return null;
  }

  const allDocs = [];
  const hardcoreDocs = [];
  for (const r of rows) {
    try {
      const doc = JSON.parse(r.payload);
      allDocs.push(doc);
      if (HARDCORE.has(r.tier)) hardcoreDocs.push(doc);
    } catch {
      /* ignore corrupt row */
    }
  }

  const aggAll = computeBucket(allDocs);
  const aggHardcore = computeBucket(hardcoreDocs);
  const now = new Date().toISOString();

  await db
    .prepare(
      'INSERT INTO v2_hero_agg (hero_id, total_count, hardcore_count, agg_all, agg_hardcore, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(hero_id) DO UPDATE SET ' +
        'total_count = excluded.total_count, hardcore_count = excluded.hardcore_count, ' +
        'agg_all = excluded.agg_all, agg_hardcore = excluded.agg_hardcore, updated_at = excluded.updated_at'
    )
    .bind(heroId, allDocs.length, hardcoreDocs.length, JSON.stringify(aggAll), JSON.stringify(aggHardcore), now)
    .run();

  return {
    heroId,
    totalCount: allDocs.length,
    hardcoreCount: hardcoreDocs.length,
    all: aggAll,
    hardcore: aggHardcore,
    updatedAt: now,
  };
}

export async function refreshReviewerCount(db, reviewer) {
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM v2_hero_reviews WHERE reviewer = ?')
    .bind(reviewer)
    .first();
  const cnt = Number(row?.cnt || 0);
  if (cnt === 0) {
    await db.prepare('DELETE FROM v2_reviewers WHERE reviewer = ?').bind(reviewer).run();
  } else {
    await db
      .prepare('UPDATE v2_reviewers SET hero_count = ?, updated_at = ? WHERE reviewer = ?')
      .bind(cnt, new Date().toISOString(), reviewer)
      .run();
  }
  return cnt;
}
