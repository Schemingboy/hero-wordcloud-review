// src/shared.js — v2.1 共享状态、词典加载、SVG 可视化（发力折线/六维雷达/词云）与 PNG 档案卡导出

export const STORAGE_KEY = 'bp-review-v2:state';
export const SCORE_TONES = ['#74859c', '#b7c7d9', '#7dc4ff', '#62e2c9', '#f0c46c', '#ff8585'];

export const $ = (id) => document.getElementById(id);

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function norm(s) {
  return String(s || '').toLowerCase().replace(/[\s·'._-]/g, '');
}

export function uid32() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = (n) => (n < 10 ? '0' : '') + n;
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

let toastTimer = 0;
export function toast(msg, bad = false) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = bad ? 'bad' : '';
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

export function defaultState() {
  return {
    reviewer: uid32(),
    sid: '',
    name: '',
    tier: 'high',
    mainRoles: [],
    inviteCode: '',
    drafts: {},      // { [heroId]: reviewPayload }
    submitted: {},   // { [heroId]: { ...reviewPayload, updatedAt } }
  };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const st = { ...defaultState(), ...parsed };
    if (!/^[a-f0-9]{32}$/.test(st.reviewer || '')) st.reviewer = uid32();
    if (!st.drafts || typeof st.drafts !== 'object') st.drafts = {};
    if (!st.submitted || typeof st.submitted !== 'object') st.submitted = {};
    if (!Array.isArray(st.mainRoles)) st.mainRoles = [];
    return st;
  } catch {
    return defaultState();
  }
}

export function saveState(st) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    return true;
  } catch {
    return false;
  }
}

export async function loadMeta() {
  const r = await fetch('/meta-v2.json');
  if (!r.ok) throw new Error('无法读取词典 meta-v2.json (HTTP ' + r.status + ')');
  return r.json();
}

export async function loadSummary() {
  const r = await fetch('/api/v2/summary');
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
  return j;
}

export function createEmptyReview(hero) {
  const primary = Array.isArray(hero?.roles) && hero.roles.length ? [hero.roles[0]] : ['top'];
  const flex = Array.isArray(hero?.roles) && hero.roles.length > 1 ? hero.roles.slice(1) : [];
  return {
    l1: {
      primaryLanes: primary,
      flexLanes: flex,
      buildFlex: false,
      blind_safety: 3,
      econ_need: 3,
      weakside_self: 3,
    },
    l2: {
      power_early: 3,
      power_mid: 3,
      power_late: 3,
      lane_prio: 3,
      lane_bully: 3,
      roam_tempo: 3,
    },
    l3: {
      comp_engage: 0,
      comp_front_to_back: 0,
      comp_poke: 0,
      comp_disengage: 0,
      comp_split: 0,
      comp_pick: 0,
    },
    l4: {},
    deps: [],
    summary: '',
  };
}

export function tierMeta(taxonomy, tierId) {
  return taxonomy.tiers.find((t) => t.id === tierId) || taxonomy.tiers[1];
}

export function roleName(taxonomy, roleId) {
  const r = taxonomy.roles.find((x) => x.id === roleId);
  return r ? r.name : roleId;
}

/** 构造用于词云渲染的投影列表（统一支持单人预览和群体聚合） */
export function buildWordCloudItems(taxonomy, source, isAgg = false) {
  const items = [];
  if (!source) return items;

  const l1 = source.l1 || {};
  const l3 = source.l3 || {};
  const l4 = source.l4 || {};

  // 1. L1 极值特征标签
  for (const m of taxonomy.l1Metrics) {
    const val = isAgg ? l1[m.id]?.mean : l1[m.id];
    if (typeof val !== 'number') continue;
    if (m.cloudHigh && val >= m.cloudHigh.min) {
      items.push({
        id: 'l1:' + m.id,
        kind: 'l1',
        label: m.cloudHigh.label,
        score: val,
        sub: val.toFixed(1),
        color: '#f0c46c',
      });
    } else if (m.cloudLow && val <= m.cloudLow.max) {
      items.push({
        id: 'l1:' + m.id,
        kind: 'l1',
        label: m.cloudLow.label,
        score: 6 - val,
        sub: val.toFixed(1),
        color: '#7dc4ff',
      });
    }
  }

  // 摇摆位标签
  if (isAgg) {
    if ((source.flexRate || 0) >= 0.5) {
      items.push({ id: 'l1:flex', kind: 'l1', label: '多路摇摆', score: 3.6 + source.flexRate, sub: Math.round(source.flexRate * 100) + '%', color: '#4ce2c7' });
    }
    if ((source.buildFlexRate || 0) >= 0.45) {
      items.push({ id: 'l1:buildFlex', kind: 'l1', label: '出装摇摆', score: 3.3 + source.buildFlexRate, sub: Math.round(source.buildFlexRate * 100) + '%', color: '#c99eff' });
    }
  } else {
    if ((l1.primaryLanes?.length || 0) + (l1.flexLanes?.length || 0) >= 2) {
      items.push({ id: 'l1:flex', kind: 'l1', label: '多路摇摆', score: 3.8, sub: 'Flex', color: '#4ce2c7' });
    }
    if (l1.buildFlex) {
      items.push({ id: 'l1:buildFlex', kind: 'l1', label: '出装摇摆', score: 3.4, sub: '多流派', color: '#c99eff' });
    }
  }

  // 2. L3 高分体系词（>= 2.5）
  for (const c of taxonomy.l3Comps) {
    const val = isAgg ? l3[c.id]?.mean : l3[c.id];
    if (typeof val === 'number' && val >= 2.5) {
      items.push({
        id: 'l3:' + c.id,
        kind: 'l3',
        refId: c.id,
        label: c.name,
        score: val,
        sub: val.toFixed(1),
        color: SCORE_TONES[Math.min(5, Math.round(val))],
      });
    }
  }

  // 3. L4 特质词
  const traitItems = [];
  const groupColors = Object.fromEntries(taxonomy.l4Groups.map((g) => [g.id, g.color]));
  for (const t of taxonomy.l4Traits) {
    if (isAgg) {
      const e = l4[t.id];
      if (!e || e.count <= 0) continue;
      traitItems.push({
        id: 'l4:' + t.id,
        kind: 'l4',
        refId: t.id,
        label: t.name,
        score: e.score,
        mentionRate: e.mentionRate,
        condMean: e.condMean,
        count: e.count,
        sub: e.score.toFixed(1),
        color: groupColors[t.group] || '#62e2c9',
      });
    } else {
      const e = l4[t.id];
      if (!e || !e.score) continue;
      traitItems.push({
        id: 'l4:' + t.id,
        kind: 'l4',
        refId: t.id,
        label: t.name,
        score: e.score,
        sub: String(e.score),
        color: groupColors[t.group] || '#62e2c9',
      });
    }
  }
  traitItems.sort((a, b) => b.score - a.score);
  items.push(...traitItems.slice(0, 14));

  items.sort((a, b) => b.score - a.score);
  return items;
}

export function renderWordCloud(container, items, selectedId = '', onPick = null) {
  container.replaceChildren();
  if (!items.length) {
    const p = document.createElement('p');
    p.className = 'muted small';
    p.style.margin = '0';
    p.textContent = '点选体系或 L4 特质后，这里将实时生成英雄能力词云';
    container.append(p);
    return;
  }
  for (const it of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wc-item' + (selectedId === it.id ? ' selected' : '');
    const size = Math.max(13, Math.min(28, 12 + it.score * 3.1));
    btn.style.fontSize = size.toFixed(1) + 'px';
    btn.style.color = it.color || '#eef5ff';
    btn.textContent = it.label;
    if (it.sub) {
      const sup = document.createElement('sup');
      sup.textContent = it.sub;
      btn.append(sup);
    }
    if (it.mentionRate != null) {
      btn.title = `${it.label} · 综合 ${it.score.toFixed(2)}（${Math.round(it.mentionRate * 100)}% 提及，提及均分 ${it.condMean.toFixed(1)}）`;
    } else {
      btn.title = `${it.label} · ${it.sub || ''}`;
    }
    if (onPick) btn.onclick = () => onPick(it);
    container.append(btn);
  }
}

/** 渲染前/中/后期发力折线图 SVG（支持主值 + 可选对比线） */
export function renderPowerCurveSvg(el, values, compareValues = null) {
  const w = 220, h = 112;
  const xs = [36, 110, 184];
  const yFor = (v) => 86 - ((Math.max(1, Math.min(5, v || 1)) - 1) / 4) * 66;
  const pts = (arr) => arr.map((v, i) => `${xs[i]},${yFor(v).toFixed(1)}`).join(' ');
  const labels = ['前期', '中期', '后期'];

  let grid = '';
  for (let lv = 1; lv <= 5; lv++) {
    const y = yFor(lv).toFixed(1);
    grid += `<line x1="22" y1="${y}" x2="198" y2="${y}" stroke="#223654" stroke-width="1" stroke-dasharray="${lv === 3 ? '3 3' : ''}"/>`;
    if (lv === 1 || lv === 3 || lv === 5) {
      grid += `<text x="14" y="${Number(y) + 3}" fill="#6f89a6" font-size="9.5" text-anchor="end">${lv}</text>`;
    }
  }

  let cmpSvg = '';
  if (compareValues) {
    cmpSvg =
      `<polyline fill="none" stroke="#f0c46c" stroke-width="2" stroke-dasharray="4 3" points="${pts(compareValues)}"/>` +
      compareValues
        .map((v, i) => `<circle cx="${xs[i]}" cy="${yFor(v).toFixed(1)}" r="3.5" fill="#f0c46c"/>`)
        .join('');
  }

  const areaPts = `${xs[0]},86 ${pts(values)} ${xs[2]},86`;
  const mainSvg =
    `<polygon points="${areaPts}" fill="rgba(76,226,199,0.14)"/>` +
    `<polyline fill="none" stroke="#4ce2c7" stroke-width="2.5" stroke-linejoin="round" points="${pts(values)}"/>` +
    values
      .map(
        (v, i) =>
          `<circle cx="${xs[i]}" cy="${yFor(v).toFixed(1)}" r="4.2" fill="#071322" stroke="#4ce2c7" stroke-width="2.2"/>` +
          `<text x="${xs[i]}" y="${(yFor(v) - 8).toFixed(1)}" fill="#e6fff9" font-size="10.5" font-weight="700" text-anchor="middle">${Number(v).toFixed(Number.isInteger(v) ? 0 : 1)}</text>`
      )
      .join('');

  const xLabels = labels
    .map((lb, i) => `<text x="${xs[i]}" y="104" fill="#98b1cc" font-size="11" text-anchor="middle">${lb}</text>`)
    .join('');

  el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="发力曲线">${grid}${cmpSvg}${mainSvg}${xLabels}</svg>`;
}

/** 渲染六大团战体系雷达图 SVG（支持主多边形 + 可选对比多边形） */
export function renderRadarSvg(el, comps, valuesMap, compareMap = null) {
  const cx = 148, cy = 108, R = 64;
  const n = comps.length;
  const point = (i, val) => {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const r = (Math.max(0, Math.min(5, val || 0)) / 5) * R;
    return [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
  };

  let grid = '';
  for (let lv = 1; lv <= 5; lv++) {
    const ring = comps.map((_, i) => point(i, lv).map((x) => x.toFixed(1)).join(',')).join(' ');
    grid += `<polygon points="${ring}" fill="none" stroke="#223654" stroke-width="${lv === 3 || lv === 5 ? 1.1 : 0.7}"/>`;
  }
  for (let i = 0; i < n; i++) {
    const [x, y] = point(i, 5);
    grid += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#223654" stroke-width="0.9"/>`;
    const [lx, ly] = point(i, 6.75);
    const anchor = Math.abs(lx - cx) < 10 ? 'middle' : lx > cx ? 'start' : 'end';
    grid += `<text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" fill="#a9c2dc" font-size="10.5" text-anchor="${anchor}">${esc(comps[i].name)}</text>`;
  }

  let cmpSvg = '';
  if (compareMap) {
    const cPts = comps.map((c, i) => point(i, compareMap[c.id] || 0).map((x) => x.toFixed(1)).join(',')).join(' ');
    cmpSvg = `<polygon points="${cPts}" fill="rgba(240,196,108,0.16)" stroke="#f0c46c" stroke-width="1.8" stroke-dasharray="4 3"/>`;
  }

  const mPts = comps.map((c, i) => point(i, valuesMap[c.id] || 0).map((x) => x.toFixed(1)).join(',')).join(' ');
  const dots = comps
    .map((c, i) => {
      const [x, y] = point(i, valuesMap[c.id] || 0);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="#4ce2c7"/>`;
    })
    .join('');

  el.innerHTML = `<svg viewBox="0 0 296 216" width="100%" style="max-height:216px" role="img" aria-label="六大体系雷达">${grid}${cmpSvg}<polygon points="${mPts}" fill="rgba(76,226,199,0.22)" stroke="#4ce2c7" stroke-width="2"/>${dots}</svg>`;
}

/** 导出高颜值英雄 BP 词云档案卡 PNG（适合直接甩回群里讨论） */
export async function exportHeroCardPng({ hero, taxonomy, source, isAgg = false, footerText = '' }) {
  const W = 960, H = 600;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 背景
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#0a1628');
  grad.addColorStop(1, '#060c17');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 装饰光晕
  const rad = ctx.createRadialGradient(740, 120, 20, 740, 120, 420);
  rad.addColorStop(0, 'rgba(76, 226, 199, 0.14)');
  rad.addColorStop(1, 'rgba(76, 226, 199, 0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, W, H);

  // 外框
  ctx.strokeStyle = '#253b5c';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 18, W - 36, H - 36);

  // 英雄头像
  const iconUrl = `/icons/${hero.id}.png`;
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = iconUrl;
    });
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(42, 42, 84, 84, 14);
    ctx.clip();
    ctx.drawImage(img, 42, 42, 84, 84);
    ctx.restore();
    ctx.strokeStyle = '#4ce2c7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(42, 42, 84, 84, 14);
    ctx.stroke();
  } catch { /* ignore */ }

  // 标题与 L0
  ctx.fillStyle = '#eef5ff';
  ctx.font = '800 32px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText(hero.title, 144, 78);
  ctx.fillStyle = '#98b1cc';
  ctx.font = '500 17px system-ui, "Microsoft YaHei", sans-serif';
  const l0 = hero.l0 || {};
  const l0Text = [
    hero.name,
    taxonomy.l0Labels.range[l0.range] || '',
    taxonomy.l0Labels.damage[l0.damage] || '',
    taxonomy.l0Labels.baseClass[l0.baseClass] || '',
  ].filter(Boolean).join(' · ');
  ctx.fillText(l0Text, 144, 110);

  // 右上角标签
  ctx.fillStyle = '#4ce2c7';
  ctx.font = '700 15px system-ui, "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(footerText || '英雄 BP 盲评 v2.1', W - 44, 68);
  ctx.fillStyle = '#7f9ab8';
  ctx.font = '500 13px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText('hero-wordcloud-review.pages.dev', W - 44, 92);
  ctx.textAlign = 'left';

  // 左半：发力折线 + 六大体系条
  const l2 = source.l2 || {};
  const l3 = source.l3 || {};
  const curveVals = taxonomy.l2Curve.map((c) => (isAgg ? l2[c.id]?.mean || 0 : l2[c.id] || 0));

  ctx.fillStyle = '#101d32';
  ctx.beginPath();
  ctx.roundRect(42, 152, 370, 140, 12);
  ctx.fill();
  ctx.strokeStyle = '#243a59';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#98b1cc';
  ctx.font = '700 14px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText('前 / 中 / 后期发力曲线', 60, 178);

  const cxs = [104, 227, 350];
  const cyFor = (v) => 264 - ((Math.max(1, Math.min(5, v || 1)) - 1) / 4) * 62;
  ctx.strokeStyle = '#223654';
  for (let lv = 1; lv <= 5; lv += 2) {
    ctx.beginPath();
    ctx.moveTo(64, cyFor(lv));
    ctx.lineTo(390, cyFor(lv));
    ctx.stroke();
  }
  ctx.strokeStyle = '#4ce2c7';
  ctx.lineWidth = 3;
  ctx.beginPath();
  curveVals.forEach((v, i) => (i === 0 ? ctx.moveTo(cxs[i], cyFor(v)) : ctx.lineTo(cxs[i], cyFor(v))));
  ctx.stroke();
  ['前期', '中期', '后期'].forEach((lb, i) => {
    const x = cxs[i], y = cyFor(curveVals[i]);
    ctx.fillStyle = '#071322';
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#4ce2c7';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = '#eef5ff';
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(curveVals[i].toFixed(isAgg ? 1 : 0), x, y - 10);
    ctx.fillStyle = '#98b1cc';
    ctx.font = '500 12px system-ui, "Microsoft YaHei", sans-serif';
    ctx.fillText(lb, x, 283);
  });
  ctx.textAlign = 'left';

  // 左下：六大团战体系条
  ctx.fillStyle = '#101d32';
  ctx.beginPath();
  ctx.roundRect(42, 308, 370, 246, 12);
  ctx.fill();
  ctx.strokeStyle = '#243a59';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#98b1cc';
  ctx.font = '700 14px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText('六大团战体系职能', 60, 336);

  taxonomy.l3Comps.forEach((c, idx) => {
    const y = 366 + idx * 31;
    const v = isAgg ? l3[c.id]?.mean || 0 : l3[c.id] || 0;
    ctx.fillStyle = '#dbe9f8';
    ctx.font = '600 13.5px system-ui, "Microsoft YaHei", sans-serif';
    ctx.fillText(c.name, 60, y);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.roundRect(140, y - 11, 210, 12, 6);
    ctx.fill();
    ctx.fillStyle = SCORE_TONES[Math.min(5, Math.round(v))];
    ctx.beginPath();
    ctx.roundRect(140, y - 11, Math.max(4, (v / 5) * 210), 12, 6);
    ctx.fill();
    ctx.fillStyle = '#eef5ff';
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(v.toFixed(isAgg ? 1 : 0), 394, y);
    ctx.textAlign = 'left';
  });

  // 右半：英雄能力词云卡片
  ctx.fillStyle = '#101d32';
  ctx.beginPath();
  ctx.roundRect(434, 152, 484, 402, 12);
  ctx.fill();
  ctx.strokeStyle = '#243a59';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#98b1cc';
  ctx.font = '700 14px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText('核心能力词云投影', 454, 180);

  const wcItems = buildWordCloudItems(taxonomy, source, isAgg).slice(0, 18);
  let wx = 456, wy = 224, rowH = 38;
  for (const it of wcItems) {
    const fz = Math.round(Math.max(15, Math.min(31, 14 + it.score * 3.2)));
    ctx.font = `800 ${fz}px system-ui, "Microsoft YaHei", sans-serif`;
    const txt = it.label + (it.sub ? ` ${it.sub}` : '');
    const tw = ctx.measureText(txt).width + 24;
    if (wx + tw > 900) {
      wx = 456;
      wy += rowH + 8;
      rowH = fz + 16;
    }
    if (wy > 515) break;
    rowH = Math.max(rowH, fz + 16);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.beginPath();
    ctx.roundRect(wx, wy - fz, tw, fz + 12, 8);
    ctx.fill();
    ctx.fillStyle = it.color || '#eef5ff';
    ctx.fillText(it.label, wx + 10, wy);
    if (it.sub) {
      const lw = ctx.measureText(it.label).width;
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.globalAlpha = 0.78;
      ctx.fillText(it.sub, wx + 14 + lw, wy - Math.round(fz * 0.25));
      ctx.globalAlpha = 1;
    }
    wx += tw + 10;
  }

  // 下载
  const url = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = `BP-${hero.title}-${isAgg ? '汇总' : '我的评价'}.png`;
  document.body.append(a);
  a.click();
  a.remove();
}

/** 派生与服务端一致的公开 sid（绝不外泄 reviewer 口令） */
export async function computePublicSid(reviewer) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('bp-review-v2:' + reviewer));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

// ==================== BP 词云猜英雄：题码编解码与出题卡导出 ====================

function fnv1aHex(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64) {
  const normB64 = b64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(normB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** 从单人或群体聚合数据构建谜题对象（不含昵称、口令或个人备注） */
export function buildGuessQuestion(taxonomy, hero, source, isAgg = true) {
  if (!hero || !source) return null;
  const wcItems = buildWordCloudItems(taxonomy, source, isAgg).slice(0, 14);
  if (!wcItems.length) return null;

  const l2 = source.l2 || {};
  const l3 = source.l3 || {};
  const curve = taxonomy.l2Curve.map((c) => {
    const v = isAgg ? l2[c.id]?.mean : l2[c.id];
    return typeof v === 'number' ? Math.round(v * 10) / 10 : 3;
  });
  const comps = Object.fromEntries(
    taxonomy.l3Comps.map((c) => {
      const v = isAgg ? l3[c.id]?.mean : l3[c.id];
      return [c.id, typeof v === 'number' ? Math.round(v * 10) / 10 : 0];
    })
  );

  let lanes = [];
  if (isAgg && source.lanes) {
    lanes = taxonomy.roles
      .map((r) => ({ id: r.id, st: source.lanes[r.id] }))
      .filter((x) => x.st && x.st.anyRate >= 0.35)
      .sort((a, b) => b.st.primaryRate - a.st.primaryRate || b.st.anyRate - a.st.anyRate)
      .map((x) => x.id);
  } else if (source.l1) {
    lanes = [...(source.l1.primaryLanes || []), ...(source.l1.flexLanes || [])];
  }
  if (!lanes.length) lanes = hero.roles || [];

  return {
    heroId: hero.id,
    origin: isAgg ? 'cloud' : 'personal',
    sampleCount: isAgg ? (source.count || 0) : 1,
    words: wcItems.map((it) => ({
      id: it.id,
      kind: it.kind,
      label: it.label,
      score: Math.round(it.score * 10) / 10,
      sub: it.sub || it.score.toFixed(1),
      color: it.color || '#62e2c9',
    })),
    curve,
    comps,
    lanes: [...new Set(lanes)],
  };
}

export function encodeGuessChallenge(taxonomy, question) {
  const compVals = taxonomy.l3Comps.map((c) => Math.round((question.comps[c.id] || 0) * 10));
  const payload = {
    v: 2,
    h: question.heroId,
    o: question.origin === 'cloud' ? 'c' : 'p',
    n: question.sampleCount || 1,
    w: question.words.slice(0, 14).map((w) => [w.label, Math.round(w.score * 10), w.color]),
    c: question.curve.map((v) => Math.round(v * 10)),
    p: compVals,
    r: question.lanes.slice(0, 5),
  };
  const body = toBase64Url(JSON.stringify(payload));
  return `${body}.${fnv1aHex(body)}`;
}

export function decodeGuessChallenge(taxonomy, code) {
  const clean = String(code || '').trim().replace(/^.*#q=/, '');
  const parts = clean.split('.');
  if (parts.length !== 2 || !parts[0] || parts[0].length > 4096) {
    throw new Error('题码格式不完整，请重新复制');
  }
  if (fnv1aHex(parts[0]) !== parts[1]) {
    throw new Error('题码校验未通过，可能复制残缺');
  }
  const p = JSON.parse(fromBase64Url(parts[0]));
  if (p?.v !== 2 || !Number.isInteger(p.h) || !Array.isArray(p.w) || !p.w.length) {
    throw new Error('题码版本不兼容或线索为空');
  }
  const comps = Object.fromEntries(
    taxonomy.l3Comps.map((c, idx) => [c.id, Math.max(0, Math.min(5, (Number(p.p?.[idx]) || 0) / 10))])
  );
  return {
    heroId: p.h,
    origin: p.o === 'c' ? 'cloud' : 'personal',
    sampleCount: Number(p.n) || 1,
    words: p.w.slice(0, 14).map(([label, s10, color], idx) => ({
      id: 'q:' + idx,
      kind: 'q',
      label: String(label).slice(0, 24),
      score: Math.max(0.5, Math.min(5, (Number(s10) || 30) / 10)),
      sub: ((Number(s10) || 30) / 10).toFixed(1),
      color: /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#62e2c9',
    })),
    curve: (Array.isArray(p.c) && p.c.length === 3 ? p.c : [30, 30, 30]).map((v) => Math.max(1, Math.min(5, (Number(v) || 30) / 10))),
    comps,
    lanes: Array.isArray(p.r) ? p.r.filter((x) => typeof x === 'string').slice(0, 5) : [],
  };
}

/** 导出无答案出题卡或揭晓战绩卡 PNG（纯前端 Canvas） */
export async function exportGuessCardPng({ hero, taxonomy, question, step, revealed, scoreLine }) {
  const W = 900, H = 640;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0a1628');
  bg.addColorStop(0.55, '#07111e');
  bg.addColorStop(1, '#102136');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(240, 196, 108, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(18, 18, W - 36, H - 36, 16);
  ctx.stroke();

  // 顶栏
  ctx.fillStyle = '#4ce2c7';
  ctx.font = '800 26px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText(revealed ? 'BP 词云猜英雄 · 战绩揭晓' : 'BP 词云猜英雄 · 你能猜出是谁吗？', 44, 68);

  ctx.fillStyle = '#98b1cc';
  ctx.font = '500 15px system-ui, "Microsoft YaHei", sans-serif';
  const subTitle = revealed
    ? `${hero.title} · ${hero.name}  ｜  ${scoreLine || ''}`
    : `${question.origin === 'cloud' ? `来自全站 ${question.sampleCount} 份盲评共识` : '来自好友 BP 盲评出题'} · 第 ${step} / 4 批线索`;
  ctx.fillText(subTitle, 44, 98);

  // 如果揭晓，绘制头像
  if (revealed && hero) {
    try {
      const img = new Image();
      img.src = `/icons/${hero.id}.png`;
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(W - 122, 38, 76, 76, 14);
      ctx.clip();
      ctx.drawImage(img, W - 122, 38, 76, 76);
      ctx.restore();
      ctx.strokeStyle = '#f0c46c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(W - 122, 38, 76, 76, 14);
      ctx.stroke();
    } catch { /* ignore */ }
  }

  // 核心词云区域
  ctx.fillStyle = '#101d32';
  ctx.beginPath();
  ctx.roundRect(42, 124, W - 84, 300, 14);
  ctx.fill();
  ctx.strokeStyle = '#243a59';
  ctx.lineWidth = 1;
  ctx.stroke();

  const shownWords = step <= 1 ? question.words.slice(0, 6) : question.words;
  let wx = 66, wy = 180, rowH = 44;
  for (const it of shownWords) {
    const fz = Math.round(Math.max(18, Math.min(34, 15 + it.score * 3.6)));
    ctx.font = `800 ${fz}px system-ui, "Microsoft YaHei", sans-serif`;
    const txt = `${it.label} ${it.sub}`;
    const tw = ctx.measureText(txt).width + 26;
    if (wx + tw > W - 64) {
      wx = 66;
      wy += rowH + 10;
      rowH = fz + 18;
    }
    if (wy > 400) break;
    rowH = Math.max(rowH, fz + 18);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath();
    ctx.roundRect(wx, wy - fz, tw, fz + 14, 9);
    ctx.fill();
    ctx.fillStyle = it.color || '#eef5ff';
    ctx.fillText(it.label, wx + 12, wy);
    const lw = ctx.measureText(it.label).width;
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.globalAlpha = 0.78;
    ctx.fillText(it.sub, wx + 16 + lw, wy - Math.round(fz * 0.22));
    ctx.globalAlpha = 1;
    wx += tw + 12;
  }

  // 下方发力曲线 + 体系提示
  ctx.fillStyle = '#101d32';
  ctx.beginPath();
  ctx.roundRect(42, 444, W - 84, 130, 14);
  ctx.fill();
  ctx.strokeStyle = '#243a59';
  ctx.stroke();

  ctx.fillStyle = '#98b1cc';
  ctx.font = '700 14px system-ui, "Microsoft YaHei", sans-serif';
  if (step >= 2 || revealed) {
    ctx.fillText(
      `发力曲线：前期 ${question.curve[0].toFixed(1)}  →  中期 ${question.curve[1].toFixed(1)}  →  后期 ${question.curve[2].toFixed(1)}`,
      64,
      482
    );
  } else {
    ctx.fillText('进阶提示：第 2 批将解锁发力曲线，第 3 批解锁六大体系，第 4 批解锁定位与分路', 64, 482);
  }

  if (step >= 3 || revealed) {
    const topComps = taxonomy.l3Comps
      .map((c) => ({ name: c.name, v: question.comps[c.id] || 0 }))
      .filter((x) => x.v >= 2)
      .sort((a, b) => b.v - a.v)
      .slice(0, 3)
      .map((x) => `${x.name} ${x.v.toFixed(1)}`)
      .join(' · ');
    ctx.fillStyle = '#f0c46c';
    ctx.fillText('核心体系：' + (topComps || '均衡摇摆'), 64, 518);
  }

  if (step >= 4 || revealed) {
    const lanes = question.lanes.map((r) => roleName(taxonomy, r)).join(' / ');
    ctx.fillStyle = '#7dc4ff';
    ctx.fillText(`定位与分路：${lanes}`, 64, 552);
  }

  ctx.fillStyle = '#6f85a3';
  ctx.font = '500 13px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText('英雄 BP 盲评词云 · /guess', 44, H - 30);

  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = revealed ? `BP猜英雄-战绩-${hero.title}.png` : `BP猜英雄-出题卡.png`;
  document.body.append(a);
  a.click();
  a.remove();
}
