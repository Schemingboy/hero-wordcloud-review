// src/app.js — 英雄 BP 盲评 v2.1 填写工作台主逻辑

import {
  $,
  esc,
  norm,
  toast,
  loadState,
  saveState,
  loadMeta,
  loadSummary,
  createEmptyReview,
  tierMeta,
  roleName,
  buildWordCloudItems,
  renderWordCloud,
  renderPowerCurveSvg,
  renderRadarSvg,
  exportHeroCardPng,
  buildGuessQuestion,
  encodeGuessChallenge,
} from './shared.js';

let meta = null;
let taxonomy = null;
let heroes = [];
let heroMap = new Map();
let summary = null;
let state = loadState();

let filterRole = '';
let filterMode = 'need';
let searchQuery = '';
let currentHeroId = null;
let currentReview = null;
let pendingSubmitAfterProfile = false;
let submitting = false;
let lastRevealAgg = null;

async function boot() {
  bindStaticEvents();

  // 检查 URL hash 跨设备恢复（#restore=<32位口令>），解析后立刻清除 hash 防转发泄漏
  const hashMatch = location.hash.match(/restore=([a-f0-9]{32})/i);
  if (hashMatch) {
    history.replaceState(null, '', location.pathname + location.search);
    await restoreFromCloud(hashMatch[1].toLowerCase(), true);
  }

  try {
    meta = await loadMeta();
    taxonomy = meta.taxonomy;
    heroes = meta.heroes;
    heroMap = new Map(heroes.map((h) => [h.id, h]));
    $('dictBadge').textContent = `v${taxonomy.version} · 召唤师峡谷通用 BP 基准`;
  } catch (e) {
    showLoadError('加载词典失败：' + e.message);
    return;
  }

  try {
    summary = await loadSummary();
  } catch (e) {
    summary = {
      inviteRequired: false,
      stats: { totalHeroes: heroes.length, coveredHeroes: 0, multiReviewedHeroes: 0, totalReviews: 0, reviewerCount: 0 },
      heroes: {},
      reviewers: [],
    };
    toast('云端汇总暂时不可达，已切换本机草稿模式', true);
  }

  renderHeader();
  buildRoleFilters();
  buildProfileDialogOptions();

  // 若 URL 指定了 ?hero=<id>，直接进入该英雄工作台
  const qp = new URLSearchParams(location.search);
  const reqHero = Number(qp.get('hero'));
  if (Number.isInteger(reqHero) && heroMap.has(reqHero)) {
    openHero(reqHero, false);
  } else {
    showPicker();
  }
}

function showLoadError(msg) {
  const el = $('loadError');
  el.classList.remove('hidden');
  el.innerHTML = `<h3>页面初始化失败</h3><p class="muted">${esc(msg)}</p>`;
}

function renderHeader() {
  const st = summary.stats;
  $('coveragePill').textContent = `覆盖 ${st.coveredHeroes}/${st.totalHeroes} 英雄 · ${st.totalReviews} 份盲评`;
  const btn = $('profileBtn');
  if (state.name) {
    const t = tierMeta(taxonomy, state.tier);
    const mineCnt = Object.keys(state.submitted).length;
    btn.textContent = `${state.name} · ${t.short}${mineCnt ? ` (${mineCnt})` : ''}`;
  } else {
    btn.textContent = '设置昵称与视角';
  }
}

function buildRoleFilters() {
  const wrap = $('roleFilter');
  wrap.replaceChildren();
  const list = [{ id: '', name: '全部' }, ...taxonomy.roles];
  for (const r of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = r.name;
    b.className = r.id === filterRole ? 'active' : '';
    b.onclick = () => {
      filterRole = r.id;
      for (const ch of wrap.children) ch.classList.toggle('active', ch === b);
      renderHeroGrid();
    };
    wrap.append(b);
  }
}

function showPicker() {
  currentHeroId = null;
  $('workbenchView').classList.add('hidden');
  $('pickerView').classList.remove('hidden');
  const url = new URL(location.href);
  if (url.searchParams.has('hero')) {
    url.searchParams.delete('hero');
    history.replaceState(null, '', url.pathname + url.search);
  }
  renderHeroGrid();
}

function peerCount(heroId) {
  return summary?.heroes?.[heroId]?.totalCount || 0;
}

function getFilteredHeroes() {
  const q = norm(searchQuery);
  let list = heroes.filter((h) => {
    if (filterRole && !(h.roles || []).includes(filterRole)) return false;
    if (filterMode === 'mine' && !state.submitted[h.id]) return false;
    if (filterMode === 'draft' && (!state.drafts[h.id] || state.submitted[h.id])) return false;
    if (q) {
      const hay = [h.id, h.key, h.title, h.name, ...(h.search || [])];
      if (!hay.some((s) => norm(s).includes(q))) return false;
    }
    return true;
  });

  if (filterMode === 'need') {
    // 急缺优先：先自己未交的 → 评价数 0 → 1 → 2+
    list = [...list].sort((a, b) => {
      const am = state.submitted[a.id] ? 1 : 0;
      const bm = state.submitted[b.id] ? 1 : 0;
      if (am !== bm) return am - bm;
      const ac = peerCount(a.id);
      const bc = peerCount(b.id);
      if (ac !== bc) return ac - bc;
      return a.id - b.id;
    });
  } else if (filterMode === 'mine') {
    list = [...list].sort((a, b) => (state.submitted[b.id]?.updatedAt || '').localeCompare(state.submitted[a.id]?.updatedAt || ''));
  }
  return list;
}

function renderHeroGrid() {
  const list = getFilteredHeroes();
  $('heroCountHint').textContent = `显示 ${list.length} 位`;
  const grid = $('heroGrid');
  grid.replaceChildren();
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.style.gridColumn = '1 / -1';
    p.textContent = filterMode === 'mine' ? '你还没有提交过任何英雄，切到「急缺优先」挑一个最熟的开始吧。' : '没有匹配的英雄。';
    grid.append(p);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const h of list) {
    const cnt = peerCount(h.id);
    const mine = Boolean(state.submitted[h.id]);
    const hasDraft = Boolean(state.drafts[h.id]) && !mine;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'hero-card' + (mine ? ' mine' : cnt === 0 ? ' need' : '');
    card.dataset.heroId = String(h.id);
    const rolesTxt = (h.roles || []).map((r) => roleName(taxonomy, r)).join('/');
    const badgeHtml = mine
      ? `<span class="mini-tag mine">★ 已提交</span>`
      : hasDraft
        ? `<span class="mini-tag draft">草稿中</span>`
        : '';
    const cntHtml =
      cnt === 0
        ? `<span class="mini-tag need0">急缺 · 0人</span>`
        : cnt === 1
          ? `<span class="mini-tag need1">待交叉 · 1人</span>`
          : `<span class="mini-tag ok">${cnt}人已评</span>`;
    card.innerHTML =
      `<img src="/icons/${h.id}.png" alt="" loading="lazy" decoding="async">` +
      `<div class="hero-card-info">` +
      `<div class="hero-card-title">${esc(h.title)}</div>` +
      `<div class="hero-card-sub">${esc(h.name)}${rolesTxt ? ' · ' + esc(rolesTxt) : ''}</div>` +
      `<div class="hero-card-meta">${cntHtml}${badgeHtml}</div>` +
      `</div>`;
    card.onclick = () => openHero(h.id, true);
    frag.append(card);
  }
  grid.append(frag);
}

function pickNextNeedHero(excludeId = null) {
  const candidates = heroes
    .filter((h) => h.id !== excludeId && !state.submitted[h.id])
    .filter((h) => !state.mainRoles.length || (h.roles || []).some((r) => state.mainRoles.includes(r)));
  const pool = candidates.length ? candidates : heroes.filter((h) => h.id !== excludeId && !state.submitted[h.id]);
  if (!pool.length) return heroes[0];
  const minCnt = Math.min(...pool.map((h) => peerCount(h.id)));
  const lowest = pool.filter((h) => peerCount(h.id) === minCnt);
  return lowest[Math.floor(Math.random() * lowest.length)];
}

// ==================== 工作台渲染 ====================

function openHero(heroId, pushUrl = true) {
  const h = heroMap.get(heroId);
  if (!h) return;
  currentHeroId = heroId;

  // 载入草稿或已提交记录，都没有则按英雄基础分路生成默认结构
  const saved = state.drafts[heroId] || state.submitted[heroId];
  currentReview = saved ? structuredClone(saved) : createEmptyReview(h);
  // 清理多余元数据字段
  delete currentReview.updatedAt;

  if (pushUrl) {
    const url = new URL(location.href);
    url.searchParams.set('hero', String(heroId));
    history.replaceState(null, '', url.pathname + url.search);
  }

  $('pickerView').classList.add('hidden');
  $('workbenchView').classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'instant' });

  renderWorkbenchHeader(h);
  renderL1();
  renderL2();
  renderL3();
  renderL4();
  renderL5();
  refreshPreview();
}

function persistDraft() {
  if (!currentHeroId || !currentReview) return;
  state.drafts[currentHeroId] = structuredClone(currentReview);
  saveState(state);
  const sub = state.submitted[currentHeroId];
  $('saveStatus').textContent = sub ? '有未同步改动 · 点击更新云端' : '本机草稿已自动暂存';
}

function renderWorkbenchHeader(h) {
  $('wbPortrait').src = `/icons/${h.id}.png`;
  $('wbTitle').textContent = h.title;
  $('wbName').textContent = `${h.name} (${h.key})`;
  const cnt = peerCount(h.id);
  $('wbPeerBadge').textContent = cnt ? `云端已有 ${cnt} 份盲评` : '暂无评价 · 抢占首评';

  const isSub = Boolean(state.submitted[h.id]);
  $('wbSubmittedBadge').classList.toggle('hidden', !isSub);
  $('postSubmitLinks').classList.toggle('hidden', !isSub);
  $('topSubmitBtn').textContent = isSub ? '更新云端评价' : '提交本英雄到云端';
  $('sideSubmitBtn').textContent = isSub ? '更新云端评价并看对比' : '提交到云端并解锁众人结果';

  // L0 客观预填
  const l0 = h.l0 || {};
  const row = $('wbL0Row');
  row.replaceChildren();
  const chips = [
    ['攻击距离', taxonomy.l0Labels.range[l0.range] || '—'],
    ['伤害构成', taxonomy.l0Labels.damage[l0.damage] || '—'],
    ['基础定位', taxonomy.l0Labels.baseClass[l0.baseClass] || '—'],
  ];
  for (const [k, v] of chips) {
    const sp = document.createElement('span');
    sp.className = 'pill';
    sp.innerHTML = `<span class="dim">${esc(k)}</span> <b style="color:var(--text)">${esc(v)}</b>`;
    row.append(sp);
  }
}

function getTempoMode() {
  const primaries = currentReview?.l1?.primaryLanes || [];
  if (primaries.length === 1 && primaries[0] === 'jungle') return 'jungle';
  if (primaries.length === 1 && primaries[0] === 'support') return 'support';
  if (primaries.includes('jungle') && !primaries.some((r) => ['top', 'mid', 'bot'].includes(r))) return 'jungle';
  if (primaries.includes('support') && !primaries.some((r) => ['top', 'mid', 'bot'].includes(r))) return 'support';
  return 'default';
}

function renderL1() {
  const wrap = $('l1Lanes');
  wrap.replaceChildren();
  const l1 = currentReview.l1;

  for (const r of taxonomy.roles) {
    const isP = l1.primaryLanes.includes(r.id);
    const isF = l1.flexLanes.includes(r.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lane-btn' + (isP ? ' primary' : isF ? ' flex' : '');
    btn.innerHTML = `<span>${esc(r.name)}</span><small>${isP ? '主流位' : isF ? '摇摆副位' : '未选'}</small>`;
    btn.onclick = () => {
      if (isP) {
        // 主位 -> 副位（但若这是唯一主位且没有其他主位，先转副位会缺主位，所以直接允许循环，提交时校验）
        l1.primaryLanes = l1.primaryLanes.filter((x) => x !== r.id);
        if (!l1.flexLanes.includes(r.id)) l1.flexLanes.push(r.id);
      } else if (isF) {
        l1.flexLanes = l1.flexLanes.filter((x) => x !== r.id);
      } else {
        l1.primaryLanes.push(r.id);
      }
      persistDraft();
      renderL1();
      renderL2Tempo(); // 主分路变更立刻切换 L2 文案
      refreshPreview();
    };
    wrap.append(btn);
  }

  // 出装摇摆轻勾选
  const bf = document.createElement('button');
  bf.type = 'button';
  bf.className = 'check-chip' + (l1.buildFlex ? ' active' : '');
  bf.textContent = (l1.buildFlex ? '✓ ' : '+ ') + '可出装摇摆（多套成型流派）';
  bf.title = '例如穿甲/特效韦鲁斯、AP/AD 卡莎、输出/半肉杰斯';
  bf.onclick = () => {
    l1.buildFlex = !l1.buildFlex;
    persistDraft();
    renderL1();
    refreshPreview();
  };
  wrap.append(bf);

  // L1 3 条核心滑块
  const mWrap = $('l1Metrics');
  mWrap.replaceChildren();
  for (const m of taxonomy.l1Metrics) {
    const val = l1[m.id];
    const row = document.createElement('div');
    row.className = 'metric-row';
    row.innerHTML =
      `<div class="metric-top">` +
      `<div class="metric-name">${esc(m.name)}</div>` +
      `<div class="scale-bar" data-metric="${m.id}">` +
      `<span class="scale-pole" style="text-align:right">${esc(m.leftLabel)}</span>` +
      [1, 2, 3, 4, 5]
        .map((v) => `<button type="button" class="scale-btn${val === v ? ' sel' : ''}" data-v="${v}">${v}</button>`)
        .join('') +
      `<span class="scale-pole">${esc(m.rightLabel)}</span>` +
      `</div></div>` +
      `<div class="metric-desc">${esc(m.description)}</div>` +
      `<div class="metric-bench"><b>1分</b> ${esc(m.anchors['1'])} ｜ <b>3分</b> ${esc(m.anchors['3'])} ｜ <b>5分</b> ${esc(m.anchors['5'])}</div>`;

    row.querySelectorAll('.scale-btn').forEach((b) => {
      b.onclick = () => {
        l1[m.id] = Number(b.dataset.v);
        row.querySelectorAll('.scale-btn').forEach((x) => x.classList.toggle('sel', x === b));
        persistDraft();
        refreshPreview();
      };
    });
    mWrap.append(row);
  }
}

function renderL2() {
  const cWrap = $('l2Curve');
  cWrap.replaceChildren();
  const l2 = currentReview.l2;

  for (const c of taxonomy.l2Curve) {
    const val = l2[c.id];
    const row = document.createElement('div');
    row.className = 'metric-row';
    row.innerHTML =
      `<div class="metric-top">` +
      `<div class="metric-name">${esc(c.name)} <span class="small muted" style="font-weight:400">${esc(c.window)}</span></div>` +
      `<div class="scale-bar">` +
      [1, 2, 3, 4, 5]
        .map((v) => `<button type="button" class="scale-btn${val === v ? ' sel' : ''}" data-v="${v}">${v}</button>`)
        .join('') +
      `</div></div>` +
      `<div class="metric-bench"><b>5分标杆：</b>${esc(c.benchmark)}</div>`;

    row.querySelectorAll('.scale-btn').forEach((b) => {
      b.onclick = () => {
        l2[c.id] = Number(b.dataset.v);
        row.querySelectorAll('.scale-btn').forEach((x) => x.classList.toggle('sel', x === b));
        persistDraft();
        refreshL2CurveSvg();
        refreshPreview();
      };
    });
    cWrap.append(row);
  }
  refreshL2CurveSvg();
  renderL2Tempo();
}

function refreshL2CurveSvg() {
  const vals = taxonomy.l2Curve.map((c) => currentReview.l2[c.id]);
  renderPowerCurveSvg($('l2CurveSvg'), vals);
}

function renderL2Tempo() {
  const mode = getTempoMode();
  const hintMap = {
    default: '线上对线口径（可切打野/辅助自动适配）',
    jungle: '已切换为 · 打野刷野与野区口径',
    support: '已切换为 · 辅助下路与游走口径',
  };
  $('l2ContextHint').textContent = hintMap[mode];

  const tWrap = $('l2Tempo');
  tWrap.replaceChildren();
  const l2 = currentReview.l2;

  for (const m of taxonomy.l2Tempo) {
    const val = l2[m.id];
    const label = m.labels[mode] || m.labels.default;
    const desc = m.descriptions[mode] || m.descriptions.default;
    const bench = m.benchmarks[mode] || m.benchmarks.default;

    const row = document.createElement('div');
    row.className = 'metric-row';
    row.innerHTML =
      `<div class="metric-top">` +
      `<div class="metric-name">${esc(label)}</div>` +
      `<div class="scale-bar">` +
      [1, 2, 3, 4, 5]
        .map((v) => `<button type="button" class="scale-btn${val === v ? ' sel' : ''}" data-v="${v}">${v}</button>`)
        .join('') +
      `</div></div>` +
      `<div class="metric-desc">${esc(desc)}</div>` +
      `<div class="metric-bench"><b>5分标杆：</b>${esc(bench)}</div>`;

    row.querySelectorAll('.scale-btn').forEach((b) => {
      b.onclick = () => {
        l2[m.id] = Number(b.dataset.v);
        row.querySelectorAll('.scale-btn').forEach((x) => x.classList.toggle('sel', x === b));
        persistDraft();
        refreshPreview();
      };
    });
    tWrap.append(row);
  }
}

function renderL3() {
  const wrap = $('l3Comps');
  wrap.replaceChildren();
  const l3 = currentReview.l3;

  for (const c of taxonomy.l3Comps) {
    const val = l3[c.id];
    const item = document.createElement('div');
    item.className = 'comp-item' + (val >= 3 ? ' active' : '');
    item.innerHTML =
      `<div class="metric-top">` +
      `<div class="metric-name">${esc(c.name)} <span class="small dim" style="font-weight:400">${esc(c.en)}</span></div>` +
      `<div class="scale-bar">` +
      [0, 1, 2, 3, 4, 5]
        .map((v) => `<button type="button" class="scale-btn${val === v ? ' sel' : ''}" data-v="${v}">${v}</button>`)
        .join('') +
      `</div></div>` +
      `<div class="metric-desc" style="margin-top:0">${esc(c.description)}</div>` +
      `<div class="metric-bench" style="margin-top:0"><b>5分标杆：</b>${esc(c.benchmark)}</div>`;

    item.querySelectorAll('.scale-btn').forEach((b) => {
      b.onclick = () => {
        const nv = Number(b.dataset.v);
        l3[c.id] = nv;
        item.classList.toggle('active', nv >= 3);
        item.querySelectorAll('.scale-btn').forEach((x) => x.classList.toggle('sel', x === b));
        persistDraft();
        refreshPreview();
      };
    });
    wrap.append(item);
  }
}

function showTraitInspector(t) {
  const box = $('l4Inspector');
  box.innerHTML =
    `<div class="small"><b style="color:var(--mint)">${esc(t.fullName)}</b> — ${esc(t.description)}</div>` +
    `<div class="metric-bench" style="margin-top:2px"><b>5分标杆：</b>${esc(t.benchmark)}</div>`;
}

function updateL4Counter() {
  const n = Object.keys(currentReview.l4).length;
  const el = $('l4CountBadge');
  el.textContent = `已点亮 ${n} 项（建议 4–10 项）`;
  el.className = 'pill num ' + (n >= 4 && n <= 12 ? 'pill-mint' : n > 12 ? 'pill-coral' : 'pill-gold');
}

function renderL4() {
  const wrap = $('l4Groups');
  wrap.replaceChildren();
  const l4 = currentReview.l4;
  updateL4Counter();

  for (const g of taxonomy.l4Groups) {
    const groupEl = document.createElement('div');
    groupEl.className = 'trait-group';
    groupEl.style.setProperty('--group-color', g.color);
    const groupTraits = taxonomy.l4Traits.filter((t) => t.group === g.id);

    const titleEl = document.createElement('div');
    titleEl.className = 'trait-group-title';
    titleEl.innerHTML = `<span>${esc(g.name)}</span><span class="dim small" style="font-weight:400">${groupTraits.length} 项</span>`;
    groupEl.append(titleEl);

    const grid = document.createElement('div');
    grid.className = 'trait-grid';

    for (const t of groupTraits) {
      grid.append(buildTraitChip(t));
    }
    groupEl.append(grid);
    wrap.append(groupEl);
  }
}

function buildTraitChip(t) {
  const l4 = currentReview.l4;
  const entry = l4[t.id];
  const on = Boolean(entry);
  let noteOpen = Boolean(entry?.note);

  const chip = document.createElement('div');
  chip.className = 'trait-chip' + (on ? ' on' : '');
  chip.dataset.traitId = t.id;
  chip.onmouseenter = () => showTraitInspector(t);

  const renderInner = () => {
    const cur = l4[t.id];
    const isOn = Boolean(cur);
    chip.className = 'trait-chip' + (isOn ? ' on' : '');
    chip.replaceChildren();

    const head = document.createElement('div');
    head.className = 'trait-chip-head';
    head.innerHTML = `<span class="trait-chip-name">${esc(t.name)}</span><span class="trait-chip-badge">${isOn ? cur.score : '+'}</span>`;
    head.onclick = () => {
      showTraitInspector(t);
      if (l4[t.id]) {
        delete l4[t.id];
        noteOpen = false;
      } else {
        l4[t.id] = { score: 3 };
      }
      persistDraft();
      updateL4Counter();
      renderInner();
      refreshPreview();
    };
    chip.append(head);

    if (isOn) {
      const ctrl = document.createElement('div');
      ctrl.className = 'trait-controls';
      for (let v = 1; v <= 5; v++) {
        const sb = document.createElement('button');
        sb.type = 'button';
        sb.className = 't-score' + (cur.score === v ? ' sel' : '');
        sb.dataset.v = String(v);
        sb.textContent = String(v);
        sb.onclick = () => {
          cur.score = v;
          persistDraft();
          renderInner();
          refreshPreview();
        };
        ctrl.append(sb);
      }
      const nb = document.createElement('button');
      nb.type = 'button';
      nb.className = 't-note-btn' + (cur.note ? ' has' : '');
      nb.textContent = cur.note ? '注✓' : '注';
      nb.title = '填写简短依据（选填，≤100 字）';
      nb.onclick = () => {
        noteOpen = !noteOpen;
        renderInner();
      };
      ctrl.append(nb);
      chip.append(ctrl);

      if (noteOpen) {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'trait-note-input';
        inp.maxLength = 100;
        inp.placeholder = '一句话依据（选填）';
        inp.value = cur.note || '';
        inp.oninput = () => {
          const val = inp.value.trim();
          if (val) cur.note = val;
          else delete cur.note;
          persistDraft();
        };
        chip.append(inp);
      }
    }
  };

  renderInner();
  return chip;
}

function renderL5() {
  const wrap = $('l5Deps');
  wrap.replaceChildren();
  for (const d of taxonomy.dependencies) {
    const on = currentReview.deps.includes(d.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'check-chip' + (on ? ' active' : '');
    btn.innerHTML = `<span>${on ? '✓ ' : '+ '}${esc(d.name)}</span>`;
    btn.title = `${d.description}（代表：${d.benchmark}）`;
    btn.onclick = () => {
      if (currentReview.deps.includes(d.id)) {
        currentReview.deps = currentReview.deps.filter((x) => x !== d.id);
      } else {
        currentReview.deps.push(d.id);
      }
      persistDraft();
      renderL5();
    };
    wrap.append(btn);
  }

  const ta = $('l5Summary');
  ta.value = currentReview.summary || '';
  ta.oninput = () => {
    currentReview.summary = ta.value;
    persistDraft();
  };
}

function refreshPreview() {
  if (!currentReview) return;
  const items = buildWordCloudItems(taxonomy, currentReview, false);
  renderWordCloud($('previewCloud'), items);
  renderRadarSvg($('previewRadar'), taxonomy.l3Comps, currentReview.l3);
}

// ==================== 档案与跨设备恢复 ====================

function buildProfileDialogOptions() {
  const tWrap = $('pfTierGroup');
  tWrap.replaceChildren();
  for (const t of taxonomy.tiers) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.tier = t.id;
    b.textContent = t.label;
    b.style.flex = '1';
    b.onclick = () => {
      for (const ch of tWrap.children) ch.classList.toggle('active', ch === b);
    };
    tWrap.append(b);
  }

  const rWrap = $('pfRolesGroup');
  rWrap.replaceChildren();
  for (const r of taxonomy.roles) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.role = r.id;
    b.className = 'check-chip';
    b.textContent = r.name;
    b.onclick = () => b.classList.toggle('active');
    rWrap.append(b);
  }
}

function openProfileDialog(fromSubmit = false) {
  pendingSubmitAfterProfile = fromSubmit;
  $('pfName').value = state.name || '';
  for (const b of $('pfTierGroup').children) {
    b.classList.toggle('active', b.dataset.tier === (state.tier || 'high'));
  }
  for (const b of $('pfRolesGroup').children) {
    b.classList.toggle('active', state.mainRoles.includes(b.dataset.role));
  }
  const needInvite = Boolean(summary?.inviteRequired);
  $('pfInviteWrap').classList.toggle('hidden', !needInvite);
  $('pfInvite').value = state.inviteCode || '';
  $('pfKeyPreview').textContent = state.reviewer.slice(0, 8) + '…' + state.reviewer.slice(-4);
  $('pfSaveBtn').textContent = fromSubmit ? '保存并立即提交到云端' : '保存档案';
  $('profileDialog').showModal();
  $('pfName').focus();
}

async function restoreFromCloud(key, silentIfNotFound = false) {
  if (!/^[a-f0-9]{32}$/.test(key)) {
    toast('续填口令应为 32 位小写十六进制字符串', true);
    return false;
  }
  try {
    const r = await fetch('/api/v2/me', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewer: key }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
    state.reviewer = key;
    if (j.found && j.profile) {
      state.sid = j.profile.sid;
      state.name = j.profile.name;
      state.tier = j.profile.tier;
      state.mainRoles = j.profile.mainRoles || [];
      state.submitted = j.reviews || {};
      saveState(state);
      toast(`已从云端恢复 ${state.name} 的 ${Object.keys(state.submitted).length} 份已提交评价`);
      if (taxonomy) {
        renderHeader();
        if (currentHeroId) openHero(currentHeroId, false);
        else renderHeroGrid();
      }
      return true;
    } else {
      saveState(state);
      if (!silentIfNotFound) toast('已切换至该口令（云端暂未查到已提交记录）');
      return true;
    }
  } catch (e) {
    toast('云端恢复失败：' + e.message, true);
    return false;
  }
}

// ==================== 提交与开奖对比 ====================

async function submitCurrentHero() {
  if (submitting || !currentHeroId || !currentReview) return;

  if (!currentReview.l1.primaryLanes.length) {
    toast('请先在 L1 至少选择 1 个主流分路', true);
    return;
  }
  if (!state.name.trim() || (summary?.inviteRequired && !state.inviteCode.trim())) {
    openProfileDialog(true);
    return;
  }

  submitting = true;
  $('topSubmitBtn').disabled = true;
  $('sideSubmitBtn').disabled = true;
  $('saveStatus').textContent = '正在提交到云端并计算汇总…';

  const body = {
    schema_id: taxonomy.schemaId,
    version: taxonomy.version,
    patch: taxonomy.patch,
    reviewer: state.reviewer,
    name: state.name.trim(),
    tier: state.tier,
    mainRoles: state.mainRoles,
    heroId: currentHeroId,
    l1: currentReview.l1,
    l2: currentReview.l2,
    l3: currentReview.l3,
    l4: currentReview.l4,
    deps: currentReview.deps,
    summary: (currentReview.summary || '').trim(),
  };
  if (state.inviteCode) body.inviteCode = state.inviteCode.trim();

  try {
    const r = await fetch('/api/v2/reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));

    state.sid = j.sid;
    state.submitted[currentHeroId] = { ...structuredClone(currentReview), updatedAt: j.updatedAt };
    delete state.drafts[currentHeroId];
    saveState(state);

    // 同步本地 summary 缓存
    if (j.agg) {
      const existed = Boolean(summary.heroes[currentHeroId]);
      summary.heroes[currentHeroId] = j.agg;
      if (!existed) summary.stats.coveredHeroes++;
      summary.stats.totalReviews = Object.values(summary.heroes).reduce((n, x) => n + (x.totalCount || 0), 0);
    }

    renderHeader();
    renderWorkbenchHeader(heroMap.get(currentHeroId));
    $('saveStatus').textContent = '✓ 已保存到云端';
    toast('提交成功！已解锁该英雄的众人汇总与分歧对比');
    openRevealDialog(heroMap.get(currentHeroId), currentReview, j.agg);
  } catch (e) {
    $('saveStatus').textContent = '提交失败：' + e.message;
    toast('提交失败：' + e.message, true);
  } finally {
    submitting = false;
    $('topSubmitBtn').disabled = false;
    $('sideSubmitBtn').disabled = false;
  }
}

function openRevealDialog(hero, mine, agg) {
  lastRevealAgg = agg;
  const bucket = agg && agg.hardcoreCount >= 2 ? agg.hardcore : agg?.all;
  const bucketLabel = agg && agg.hardcoreCount >= 2 ? `高分段/教练视角 (${agg.hardcoreCount} 人)` : `全员汇总 (${agg?.totalCount || 1} 人)`;

  $('rvTitle').textContent = `${hero.title} · 盲评提交成功`;
  $('rvBadge').textContent = (agg?.totalCount || 1) === 1 ? '首评达成' : `已解锁 · 共 ${agg.totalCount} 份`;
  $('rvSub').textContent =
    (agg?.totalCount || 1) === 1
      ? '你是全站第一位给这位英雄做专业盲评的人！继续转发词云卡拉圈友来交叉验证吧。'
      : `当前对比基准：${bucketLabel}。下面高亮你与群体均值偏差最大的维度。`;

  const myCurve = taxonomy.l2Curve.map((c) => mine.l2[c.id]);
  const peerCurve = bucket && bucket.count >= 2 ? taxonomy.l2Curve.map((c) => bucket.l2[c.id]?.mean || 0) : null;
  renderPowerCurveSvg($('rvCurveSvg'), myCurve, peerCurve);

  const peerComps =
    bucket && bucket.count >= 2
      ? Object.fromEntries(taxonomy.l3Comps.map((c) => [c.id, bucket.l3[c.id]?.mean || 0]))
      : null;
  renderRadarSvg($('rvRadarSvg'), taxonomy.l3Comps, mine.l3, peerComps);

  const diffBox = $('rvDiffBox');
  if (!bucket || bucket.count < 2) {
    diffBox.innerHTML = `<div class="small muted">目前样本数还只有 1 份，等你把链接发回群里、有第 2 位朋友提交后，这里就会显示你们的分歧对比。</div>`;
  } else {
    const diffs = [];
    for (const m of taxonomy.l1Metrics) {
      const mVal = mine.l1[m.id];
      const pVal = bucket.l1[m.id]?.mean || 0;
      diffs.push({ name: m.name, mine: mVal, peer: pVal, delta: mVal - pVal });
    }
    for (const c of taxonomy.l2Curve) {
      const mVal = mine.l2[c.id];
      const pVal = bucket.l2[c.id]?.mean || 0;
      diffs.push({ name: c.name, mine: mVal, peer: pVal, delta: mVal - pVal });
    }
    for (const c of taxonomy.l3Comps) {
      const mVal = mine.l3[c.id];
      const pVal = bucket.l3[c.id]?.mean || 0;
      diffs.push({ name: c.name + '体系', mine: mVal, peer: pVal, delta: mVal - pVal });
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    const top3 = diffs.slice(0, 3);
    diffBox.innerHTML =
      `<div class="small" style="font-weight:700;margin-bottom:6px">你与大家看法最不一样的 3 处：</div>` +
      top3
        .map((d) => {
          const dir = d.delta > 0 ? `+${d.delta.toFixed(1)}（你给得更高）` : d.delta < 0 ? `${d.delta.toFixed(1)}（你给得更低）` : '完全一致';
          return `<div class="small" style="margin:3px 0">· <b>${esc(d.name)}</b>：你打 <b style="color:var(--mint)">${d.mine}</b> vs 大家均值 <b style="color:var(--gold)">${d.peer.toFixed(1)}</b> <span class="muted">${dir}</span></div>`;
        })
        .join('');
  }

  $('revealDialog').showModal();
}

async function withdrawCurrentHero() {
  if (!currentHeroId || !state.submitted[currentHeroId]) return;
  const h = heroMap.get(currentHeroId);
  if (!confirm(`确定撤回你对「${h.title}」的云端提交吗？本机草稿会保留。`)) return;
  try {
    const r = await fetch('/api/v2/reviews', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewer: state.reviewer, heroId: currentHeroId }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));

    state.drafts[currentHeroId] = structuredClone(currentReview);
    delete state.submitted[currentHeroId];
    saveState(state);

    if (j.agg) summary.heroes[currentHeroId] = j.agg;
    else delete summary.heroes[currentHeroId];
    summary.stats.coveredHeroes = Object.keys(summary.heroes).length;
    summary.stats.totalReviews = Object.values(summary.heroes).reduce((n, x) => n + (x.totalCount || 0), 0);

    renderHeader();
    renderWorkbenchHeader(h);
    $('saveStatus').textContent = '已从云端撤回 · 草稿仍保留';
    toast('已撤回云端提交');
  } catch (e) {
    toast('撤回失败：' + e.message, true);
  }
}

// ==================== 事件绑定 ====================

function bindStaticEvents() {
  $('brandHome').onclick = () => showPicker();
  $('backPickerBtn').onclick = () => showPicker();
  $('goGuessBtn').onclick = () => { location.href = '/guess'; };
  $('goResultsBtn').onclick = () => { location.href = '/results'; };
  $('profileBtn').onclick = () => openProfileDialog(false);
  $('restoreOpenBtn').onclick = () => {
    openProfileDialog(false);
    const det = $('profileDialog').querySelector('details');
    if (det) det.open = true;
  };

  $('randomNeedBtn').onclick = () => {
    const next = pickNextNeedHero();
    if (next) openHero(next.id, true);
  };

  $('modeFilter').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      filterMode = b.dataset.mode;
      $('modeFilter').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      renderHeroGrid();
    };
  });

  $('heroSearch').oninput = (e) => {
    searchQuery = e.target.value;
    renderHeroGrid();
  };

  $('topSubmitBtn').onclick = () => submitCurrentHero();
  $('sideSubmitBtn').onclick = () => submitCurrentHero();
  $('withdrawHeroBtn').onclick = () => withdrawCurrentHero();
  $('viewHeroResultsBtn').onclick = () => {
    if (currentHeroId) location.href = `/results?hero=${currentHeroId}`;
  };

  $('resetHeroBtn').onclick = () => {
    const h = heroMap.get(currentHeroId);
    if (!h || !confirm(`重置「${h.title}」当前表单为初始默认值？`)) return;
    currentReview = createEmptyReview(h);
    persistDraft();
    renderL1();
    renderL2();
    renderL3();
    renderL4();
    renderL5();
    refreshPreview();
    toast('已重置当前英雄表单');
  };

  $('exportCardBtn').onclick = () => {
    const h = heroMap.get(currentHeroId);
    if (!h) return;
    exportHeroCardPng({
      hero: h,
      taxonomy,
      source: currentReview,
      isAgg: false,
      footerText: `${state.name || '我的盲评'} · BP 词云 v2.1`,
    });
  };

  async function copyQuizLinkForCurrent(useAggIfAvailable = false) {
    const h = heroMap.get(currentHeroId);
    if (!h) return;
    const useAgg = useAggIfAvailable && lastRevealAgg && lastRevealAgg.totalCount >= 2;
    const src = useAgg
      ? (lastRevealAgg.hardcoreCount >= 2 ? lastRevealAgg.hardcore : lastRevealAgg.all)
      : currentReview;
    const q = buildGuessQuestion(taxonomy, h, src, useAgg);
    if (!q) {
      toast('请先点选几个 L4 特质或体系分，再出题考朋友', true);
      return;
    }
    const link = `${location.origin}/guess#q=${encodeGuessChallenge(taxonomy, q)}`;
    try {
      await navigator.clipboard.writeText(link);
      toast(`已复制「${h.title}」无答案猜英雄链接，发给好友即可开猜！`);
    } catch {
      prompt('复制这条无答案猜英雄链接发给朋友：', link);
    }
  }
  $('makeQuizBtn').onclick = () => copyQuizLinkForCurrent(false);

  // 档案弹窗保存
  $('pfSaveBtn').onclick = () => {
    const name = $('pfName').value.trim();
    if (!name) {
      $('pfName').focus();
      toast('请填写评审昵称', true);
      return;
    }
    const activeTierBtn = $('pfTierGroup').querySelector('button.active');
    state.name = name;
    state.tier = activeTierBtn ? activeTierBtn.dataset.tier : 'high';
    state.mainRoles = [...$('pfRolesGroup').querySelectorAll('button.active')].map((b) => b.dataset.role);
    if (summary?.inviteRequired) {
      state.inviteCode = $('pfInvite').value.trim();
      if (!state.inviteCode) {
        $('pfInvite').focus();
        toast('请输入圈内提交暗号', true);
        return;
      }
    }
    saveState(state);
    renderHeader();
    $('profileDialog').close();
    const shouldSubmit = pendingSubmitAfterProfile;
    pendingSubmitAfterProfile = false;
    if (shouldSubmit) submitCurrentHero();
    else toast('评审档案已保存');
  };

  $('copyRestoreLinkBtn').onclick = async () => {
    const link = `${location.origin}/#restore=${state.reviewer}`;
    try {
      await navigator.clipboard.writeText(link);
      toast('已复制私密续填链接（请勿发到公开群！）');
    } catch {
      prompt('复制这条私密续填链接（仅自己保存）：', link);
    }
  };
  $('copyKeyBtn').onclick = async () => {
    try {
      await navigator.clipboard.writeText(state.reviewer);
      toast('已复制 32 位续填口令');
    } catch {
      prompt('你的续填口令：', state.reviewer);
    }
  };
  $('doRestoreBtn').onclick = async () => {
    const key = $('restoreKeyInput').value.trim().toLowerCase();
    const ok = await restoreFromCloud(key, false);
    if (ok) $('profileDialog').close();
  };

  // 开奖弹窗按钮
  $('rvExportPngBtn').onclick = () => {
    const h = heroMap.get(currentHeroId);
    if (!h) return;
    const useAgg = lastRevealAgg && lastRevealAgg.totalCount >= 2;
    const bucket = useAgg ? (lastRevealAgg.hardcoreCount >= 2 ? lastRevealAgg.hardcore : lastRevealAgg.all) : currentReview;
    exportHeroCardPng({
      hero: h,
      taxonomy,
      source: bucket,
      isAgg: useAgg,
      footerText: useAgg ? `全站 ${lastRevealAgg.totalCount} 人盲评汇总 · v2.1` : `${state.name} 首评 · v2.1`,
    });
  };
  $('rvQuizBtn').onclick = () => copyQuizLinkForCurrent(true);
  $('rvViewDetailBtn').onclick = () => {
    location.href = `/results?hero=${currentHeroId}`;
  };
  $('rvNextNeedBtn').onclick = () => {
    $('revealDialog').close();
    const next = pickNextNeedHero(currentHeroId);
    if (next) openHero(next.id, true);
  };

  document.querySelectorAll('[data-close]').forEach((b) => {
    b.onclick = () => b.closest('dialog').close();
  });
}

boot();
