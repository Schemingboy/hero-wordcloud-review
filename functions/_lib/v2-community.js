// functions/_lib/v2-community.js — v2 讨论区与词典提议共享校验/防重名/限流
import catalog from './v2-catalog.js';
import { HEX32, SID16, publicSidV2 } from './v2-validate.js';

export const MAX_COMM_BODY = 8192;
const INVALID_TEXT_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/;

export const HERO_SET = new Set(catalog.heroIds);
export const TIER_SET = new Set(catalog.tierIds);
export const VALID_TARGET_TAGS = new Set([
  'general',
  ...catalog.l1MetricIds.map((id) => 'l1:' + id),
  ...catalog.l2CurveIds.map((id) => 'l2:' + id),
  ...catalog.l2TempoIds.map((id) => 'l2:' + id),
  ...catalog.l3CompIds.map((id) => 'l3:' + id),
  ...catalog.l4TraitIds.map((id) => 'l4:' + id),
  ...catalog.depIds.map((id) => 'dep:' + id),
]);
export const EXISTING_CANONICAL_NAMES = new Set(catalog.canonicalTagNames || []);

export function canonicalName(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function cleanText(v, minLen, maxLen) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (INVALID_TEXT_RE.test(s)) return null;
  if (s.length < minLen || s.length > maxLen) return null;
  return s;
}

export function checkSameOrigin(request) {
  const site = request.headers.get('sec-fetch-site') || 'same-origin';
  return site === 'same-origin' || site === 'none';
}

export function checkInviteCode(request, env, doc) {
  const expected = env.INVITE_CODE ? String(env.INVITE_CODE).trim() : '';
  if (!expected) return true;
  const provided = String(doc?.inviteCode || request.headers.get('x-invite-code') || '').trim();
  return provided === expected;
}

export async function parseViewerSid(request) {
  const rawSid = (request.headers.get('x-viewer-sid') || '').trim();
  if (rawSid && SID16.test(rawSid)) return rawSid;
  return '';
}

export async function resolveActorSid(doc) {
  const reviewer = String(doc?.reviewer || '');
  if (!HEX32.test(reviewer)) return null;
  return publicSidV2(reviewer);
}

export async function checkRateLimit(db, table, sid, limitPerMin = 15) {
  const since = Date.now() - 60_000;
  const row = await db
    .prepare(`SELECT count(*) AS cnt FROM ${table} WHERE sid = ? AND created_ms > ?`)
    .bind(sid, since)
    .first();
  return (row?.cnt ?? 0) < limitPerMin;
}
