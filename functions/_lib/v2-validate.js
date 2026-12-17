// functions/_lib/v2-validate.js
// 校验 v2.1 专业 BP 单英雄盲评提交（schema_id = bp-review-v2）。

import catalog from './v2-catalog.js';

export const MAX_V2_BODY = 32_000; // 单英雄评测 JSON 实际约 1–3 KB，留足安全上限
export const HEX32 = /^[a-f0-9]{32}$/;
export const SID16 = /^[a-f0-9]{16}$/;

const MAX_NAME = 32;
const MAX_NOTE = 100;
const MAX_SUMMARY = 140;

const HERO_SET = new Set(catalog.heroIds);
const ROLE_SET = new Set(catalog.roleIds);
const TIER_SET = new Set(catalog.tierIds);
const TRAIT_SET = new Set(catalog.l4TraitIds);
const DEP_SET = new Set(catalog.depIds);

function bad(error) {
  return { ok: false, error };
}

function intInRange(v, min, max) {
  return Number.isInteger(v) && v >= min && v <= max;
}

function cleanRoleList(arr, maxLen = 5) {
  if (arr === undefined || arr === null) return [];
  if (!Array.isArray(arr)) return null;
  const out = [];
  const seen = new Set();
  for (const r of arr) {
    if (typeof r !== 'string' || !ROLE_SET.has(r)) return null;
    if (seen.has(r)) continue;
    seen.add(r);
    out.push(r);
    if (out.length > maxLen) return null;
  }
  return out;
}

export async function publicSidV2(reviewer) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('bp-review-v2:' + reviewer));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

export function validateHeroReview(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return bad('请求体必须是 JSON 对象');
  if (doc.schema_id !== catalog.schemaId) return bad('schema_id 必须是 ' + catalog.schemaId);
  if (String(doc.version || '') !== catalog.version) return bad('词典版本不匹配（当前 v' + catalog.version + '）');
  if (doc.patch !== catalog.patch) return bad('patch 必须是 ' + catalog.patch);

  if (typeof doc.reviewer !== 'string' || !HEX32.test(doc.reviewer)) return bad('reviewer 口令不合法');
  if (typeof doc.name !== 'string' || !doc.name.trim() || doc.name.trim().length > MAX_NAME) {
    return bad('昵称必填，且不超过 32 个字符');
  }
  const tier = typeof doc.tier === 'string' && TIER_SET.has(doc.tier) ? doc.tier : null;
  if (!tier) return bad('评审段位/视角不合法');

  const mainRoles = cleanRoleList(doc.mainRoles);
  if (!mainRoles) return bad('擅长分路不合法');

  if (!Number.isInteger(doc.heroId) || !HERO_SET.has(doc.heroId)) return bad('未知英雄 ID');

  // L1
  const l1 = doc.l1;
  if (!l1 || typeof l1 !== 'object' || Array.isArray(l1)) return bad('缺少 L1 BP 定位数据');
  const primaryLanes = cleanRoleList(l1.primaryLanes);
  if (!primaryLanes || primaryLanes.length < 1) return bad('请至少选择 1 个主流分路');
  const rawFlex = cleanRoleList(l1.flexLanes);
  if (!rawFlex) return bad('摇摆副位不合法');
  const primarySet = new Set(primaryLanes);
  const flexLanes = rawFlex.filter((r) => !primarySet.has(r));
  const buildFlex = Boolean(l1.buildFlex);

  const l1Clean = { primaryLanes, flexLanes, buildFlex };
  for (const id of catalog.l1MetricIds) {
    if (!intInRange(l1[id], 1, 5)) return bad(`L1 指标 ${id} 必须是 1–5 的整数`);
    l1Clean[id] = l1[id];
  }

  // L2
  const l2 = doc.l2;
  if (!l2 || typeof l2 !== 'object' || Array.isArray(l2)) return bad('缺少 L2 发力与节奏数据');
  const l2Clean = {};
  for (const id of [...catalog.l2CurveIds, ...catalog.l2TempoIds]) {
    if (!intInRange(l2[id], 1, 5)) return bad(`L2 指标 ${id} 必须是 1–5 的整数`);
    l2Clean[id] = l2[id];
  }

  // L3
  const l3 = doc.l3;
  if (!l3 || typeof l3 !== 'object' || Array.isArray(l3)) return bad('缺少 L3 团战体系数据');
  const l3Clean = {};
  for (const id of catalog.l3CompIds) {
    if (!intInRange(l3[id], 0, 5)) return bad(`L3 体系 ${id} 必须是 0–5 的整数`);
    l3Clean[id] = l3[id];
  }

  // L4（稀疏点选对象：{ [traitId]: { score: 1..5, note?: string } }）
  const l4 = doc.l4;
  if (!l4 || typeof l4 !== 'object' || Array.isArray(l4)) return bad('L4 特质数据格式不对');
  const l4Clean = {};
  let traitCount = 0;
  for (const [tid, item] of Object.entries(l4)) {
    if (!TRAIT_SET.has(tid)) return bad('包含未知 L4 特质 ID：' + tid);
    if (!item || typeof item !== 'object' || Array.isArray(item)) return bad('L4 特质项格式不对');
    if (!intInRange(item.score, 1, 5)) return bad(`L4 特质 ${tid} 强度必须是 1–5 整数`);
    const note = typeof item.note === 'string' ? item.note.trim() : '';
    if (note.length > MAX_NOTE) return bad(`L4 特质 ${tid} 依据备注超过 ${MAX_NOTE} 字`);
    l4Clean[tid] = note ? { score: item.score, note } : { score: item.score };
    traitCount++;
  }

  // Deps（2 项独立依赖提醒）
  const rawDeps = doc.deps === undefined || doc.deps === null ? [] : doc.deps;
  if (!Array.isArray(rawDeps)) return bad('deps 必须是数组');
  const deps = [];
  const depSeen = new Set();
  for (const d of rawDeps) {
    if (typeof d !== 'string' || !DEP_SET.has(d)) return bad('未知依赖提醒 ID：' + d);
    if (depSeen.has(d)) continue;
    depSeen.add(d);
    deps.push(d);
  }

  const summary = typeof doc.summary === 'string' ? doc.summary.trim() : '';
  if (summary.length > MAX_SUMMARY) return bad(`一句话评语不能超过 ${MAX_SUMMARY} 字`);

  return {
    ok: true,
    value: {
      schema_id: catalog.schemaId,
      version: catalog.version,
      patch: catalog.patch,
      reviewer: doc.reviewer,
      name: doc.name.trim(),
      tier,
      mainRoles,
      heroId: doc.heroId,
      l1: l1Clean,
      l2: l2Clean,
      l3: l3Clean,
      l4: l4Clean,
      deps,
      summary,
      traitCount,
    },
  };
}
