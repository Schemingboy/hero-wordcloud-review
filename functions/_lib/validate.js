// functions/_lib/validate.js — 校验云端提交的评价 JSON。
//
// 规则与前端「导出评价」的 schema 一致（bp-review-v1），并对照构建产物 catalog.js
// 核对英雄 / 标签 id，避免脏数据进库把结果页算坏。

import catalog from './catalog.js';

export const MAX_BODY = 1_500_000; // 一份满分答卷约 450 KB，留 3 倍余量
const HEX32 = /^[a-f0-9]{32}$/;
const SPECIALTIES = new Set(['', 'top', 'jungle', 'mid', 'bot', 'support']);
const MAX_NOTE = 180;
const MAX_NAME = 32;

const HERO = new Set(catalog.heroIds);
const TAG = new Set(catalog.tagIds);
const MAX_CELLS = catalog.heroIds.length * catalog.tagIds.length;

function bad(error) {
  return { ok: false, error };
}

export function validateSubmission(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return bad('请求体不是 JSON 对象');
  if (doc.schema_id !== 'bp-review-v1') return bad('schema_id 必须是 bp-review-v1');
  if (typeof doc.reviewer !== 'string' || !HEX32.test(doc.reviewer)) return bad('reviewer 必须是 32 位小写十六进制');
  if (typeof doc.name !== 'string' || !doc.name.trim() || doc.name.trim().length > MAX_NAME) return bad('昵称必填，且不超过 32 个字符');
  if (typeof doc.specialty !== 'string' || !SPECIALTIES.has(doc.specialty)) return bad('specialty 不合法');
  if (doc.patch !== catalog.patch) return bad('patch 与当前词典不一致');
  if (String(doc.revision) !== catalog.revision) return bad('revision 与当前词典不一致（当前 r' + catalog.revision + '）');
  if (doc.exported !== undefined && typeof doc.exported !== 'string') return bad('exported 必须是字符串');
  if (!Array.isArray(doc.cells)) return bad('cells 必须是数组');
  if (doc.cells.length > MAX_CELLS) return bad('cells 数量超出上限');

  const seen = new Set();
  const cells = [];
  let rated = 0;
  for (const c of doc.cells) {
    if (!Array.isArray(c) || c.length !== 5) return bad('cells 的每一项必须是 [英雄id, 标签id, 评级, 备注, seq]');
    const [hid, tid, value, note, seq] = c;
    if (!Number.isInteger(hid) || !HERO.has(hid)) return bad('cells 里有未知英雄 id');
    if (typeof tid !== 'string' || !TAG.has(tid)) return bad('cells 里有未知标签 id');
    if (!(value === null || value === 'removed' || (Number.isInteger(value) && value >= 0 && value <= 5))) return bad('评级只能是 null / 0-5 / removed');
    if (typeof note !== 'string' || note.length > MAX_NOTE) return bad('备注必须是不超过 180 字的字符串');
    if (!Number.isInteger(seq) || seq < 1) return bad('seq 必须是从 1 开始的正整数');
    const key = hid + ':' + tid;
    if (seen.has(key)) return bad('cells 里有重复的英雄 + 标签');
    seen.add(key);
    if (Number.isInteger(value)) rated++;
    cells.push([hid, tid, value, note, seq]);
  }

  const completed = cleanHeroIds(doc.completed);
  if (!completed) return bad('completed 必须是英雄 id 数组');
  const favorites = cleanHeroIds(doc.favorites);
  if (!favorites) return bad('favorites 必须是英雄 id 数组');

  return {
    ok: true,
    value: {
      schema_id: 'bp-review-v1',
      reviewer: doc.reviewer,
      name: doc.name.trim(),
      specialty: doc.specialty,
      patch: doc.patch,
      revision: String(doc.revision),
      exported: typeof doc.exported === 'string' ? doc.exported.slice(0, 40) : null,
      completed,
      favorites,
      cells,
      rated,
    },
  };
}

function cleanHeroIds(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return null;
  const out = [];
  const set = new Set();
  for (const id of v) {
    if (!Number.isInteger(id) || !HERO.has(id)) return null;
    if (set.has(id)) continue;
    set.add(id);
    out.push(id);
  }
  return out;
}
