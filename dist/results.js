// src/results.js — 公开结果、盲评防剧透护盾、173 英雄缺口看板与 BP 反向筛选

import {
  $,
  esc,
  norm,
  fmtTime,
  toast,
  loadState,
  loadMeta,
  loadSummary,
  tierMeta,
  roleName,
  SCORE_TONES,
  buildWordCloudItems,
  renderWordCloud,
  renderPowerCurveSvg,
  renderRadarSvg,
  exportHeroCardPng,
} from './shared.js';

let meta = null;
let taxonomy = null;
let heroes = [];
let heroMap = new Map();
let summary = null;
const myState = loadState();

let activeTab = 'heroes';
let viewScope = 'hardcore'; // 'hardcore' | 'all'
let selectedHeroId = null;
let selectedCloudItemId = '';
let heroDetailCache = new Map(); // heroId -> { agg, reviews }
let revealedSet = new Set(); // 本次会话跳过盲评的 heroId（或通过 sessionStorage 记住「全部跳过」）
let skipAllSpoilers = sessionStorage.getItem('bp-v2-skip-spoilers') === '1';

// Tab 1 筛选
let resSearch = '';
let resRole = '';
let resSort = 'count';

// Tab 2 缺口看板筛选
let covRole = '';
let covStatus = 'all';
let covSearch = '';

// Tab 3 BP 反查筛选
let finderTraits = new Set();

// Tab 4 评审人下钻
let selectedSid = '';

async function boot() {
  bindEvents();
  try {
    [meta, summary] = await Promise.all([loadMeta(), loadSummary()]);
    taxonomy = meta.taxonomy;
    heroes = meta.heroes;
    heroMap = new Map(heroes.map((h) => [h.id, h]));
  } catch (e) {
    const err = $('loadError');
    err.classList.remove('hidden');
    err.innerHTML = `<h3>读取公开结果失败</h3><p class="muted">${esc(e.message)}（请刷新重试）</p>`;
    return;
  }

  // 如果全站暂时没有高分段样本，自动默认切到全员视角以免空白
  const hasHardcore = Object.values(summary.heroes).some((h) => h.hardcoreCount > 0);
  if (!hasHardcore) {
    viewScope = 'all';
    updateScopeButtons();
  }

  $('appWrap').classList.remove('hidden');
  renderTopStats();
  populateFilterControls();

  const qp = new URLSearchParams(location.search);
  const reqHero = Number(qp.get('hero'));
  const reqTab = qp.get('tab');

  const evaluatedIds = Object.keys(summary.heroes).map(Number);
  if (Number.isInteger(reqHero) && heroMap.has(reqHero)) {
    selectedHeroId = reqHero;
  } else if (evaluatedIds.length) {
    evaluatedIds.sort((a, b) => (summary.heroes[b]?.totalCount || 0) - (summary.heroes[a]?.totalCount || 0));
    selectedHeroId = evaluatedIds[0];
  }

  if (reqTab && ['heroes', 'coverage', 'finder', 'people'].includes(reqTab)) {
    switchTab(reqTab);
  } else {
    renderHeroSidebar();
    renderHeroDetailPane();
  }
}

function getBucket(heroId) {
  const entry = summary?.heroes?.[heroId];
  if (!entry) return null;
  if (viewScope === 'hardcore' && entry.hardcoreCount > 0) return { bucket: entry.hardcore, actualScope: 'hardcore', entry };
  return { bucket: entry.all, actualScope: 'all', entry };
}

function renderTopStats() {
  const s = summary.stats;
  $('statLine').textContent = `v${taxonomy.version} · 已覆盖 ${s.coveredHeroes}/${s.totalHeroes} 英雄 · ${s.totalReviews} 份盲评 · ${s.reviewerCount} 位评审`;
}

function updateScopeButtons() {
  $('viewScopeSeg').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.scope === viewScope);
  });
}

function populateFilterControls() {
  for (const r of taxonomy.roles) {
    $('resHeroRole').add(new Option(r.name, r.id));
    $('fRole').add(new Option(r.name, r.id));
  }
  for (const c of taxonomy.l3Comps) {
    $('fComp').add(new Option(`${c.name}（≥3.0）`, c.id));
  }

  // Tab 2 缺口分路按钮
  const covRoleSeg = $('covRoleSeg');
  covRoleSeg.replaceChildren();
  for (const r of [{ id: '', name: '全部' }, ...taxonomy.roles]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = r.name;
    b.className = r.id === covRole ? 'active' : '';
    b.onclick = () => {
      covRole = r.id;
      for (const ch of covRoleSeg.children) ch.classList.toggle('active', ch === b);
      renderCoverageBoard();
    };
    covRoleSeg.append(b);
  }

  // Tab 3 L4 特质筛选芯片
  const fWrap = $('finderTraits');
  fWrap.replaceChildren();
  for (const t of taxonomy.l4Traits) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'check-chip';
    b.style.padding = '5px 10px';
    b.style.fontSize = '12.5px';
    b.dataset.tid = t.id;
    b.textContent = t.name;
    b.title = t.description;
    b.onclick = () => {
      if (finderTraits.has(t.id)) finderTraits.delete(t.id);
      else finderTraits.add(t.id);
      b.classList.toggle('active', finderTraits.has(t.id));
      renderFinderResults();
    };
    fWrap.append(b);
  }
}

function switchTab(tab) {
  activeTab = tab;
  $('mainTabs').querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  for (const name of ['heroes', 'coverage', 'finder', 'people']) {
    $('tab-' + name).classList.toggle('hidden', name !== tab);
  }
  if (tab === 'heroes') {
    renderHeroSidebar();
    renderHeroDetailPane();
  } else if (tab === 'coverage') {
    renderCoverageBoard();
  } else if (tab === 'finder') {
    renderFinderResults();
  } else if (tab === 'people') {
    renderPeopleTab();
  }
}

// ==================== Tab 1：英雄档案与盲评对比 ====================

function renderHeroSidebar() {
  const q = norm(resSearch);
  const evaluated = heroes.filter((h) => {
    if (!summary.heroes[h.id]) return false;
    if (resRole && !(h.roles || []).includes(resRole)) return false;
    if (q) {
      const hay = [h.id, h.key, h.title, h.name, ...(h.search || [])];
      if (!hay.some((s) => norm(s).includes(q))) return false;
    }
    return true;
  });

  evaluated.sort((a, b) => {
    const ga = getBucket(a.id)?.bucket;
    const gb = getBucket(b.id)?.bucket;
    if (resSort === 'controversy') return (gb?.controversy || 0) - (ga?.controversy || 0) || (gb?.count || 0) - (ga?.count || 0);
    if (resSort === 'blind') return (gb?.l1?.blind_safety?.mean || 0) - (ga?.l1?.blind_safety?.mean || 0);
    if (resSort === 'late') return (gb?.l2?.power_late?.mean || 0) - (ga?.l2?.power_late?.mean || 0);
    return (summary.heroes[b.id]?.totalCount || 0) - (summary.heroes[a.id]?.totalCount || 0);
  });

  $('resHeroListHint').textContent = `已有评价：${evaluated.length} / ${heroes.length} 位`;
  const listEl = $('resHeroList');
  listEl.replaceChildren();

  if (!evaluated.length) {
    listEl.innerHTML = `<p class="muted small" style="padding:10px 4px">还没有匹配的已评英雄。</p>`;
    return;
  }

  for (const h of evaluated) {
    const entry = summary.heroes[h.id];
    const bInfo = getBucket(h.id);
    const mine = Boolean(myState.submitted[h.id]);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hero-row-btn' + (selectedHeroId === h.id ? ' sel' : '');
    const rightMeta =
      resSort === 'controversy'
        ? `分歧 ${(bInfo?.bucket?.controversy || 0).toFixed(2)}`
        : resSort === 'blind'
          ? `盲选 ${(bInfo?.bucket?.l1?.blind_safety?.mean || 0).toFixed(1)}`
          : resSort === 'late'
            ? `后期 ${(bInfo?.bucket?.l2?.power_late?.mean || 0).toFixed(1)}`
            : `${entry.totalCount} 人`;
    btn.innerHTML =
      `<img src="/icons/${h.id}.png" alt="" loading="lazy">` +
      `<div style="min-width:0;flex:1">` +
      `<div style="font-weight:700;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(h.title)}${mine ? ' <span style="color:var(--mint)">★</span>' : ''}</div>` +
      `<div class="small muted" style="font-size:11.5px">${esc(h.name)} · ${rightMeta}</div>` +
      `</div>`;
    btn.onclick = () => {
      selectedHeroId = h.id;
      selectedCloudItemId = '';
      renderHeroSidebar();
      renderHeroDetailPane();
    };
    listEl.append(btn);
  }
}

async function fetchHeroDetail(heroId) {
  if (heroDetailCache.has(heroId)) return heroDetailCache.get(heroId);
  const r = await fetch(`/api/v2/heroes/${heroId}`);
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
  heroDetailCache.set(heroId, j);
  return j;
}

async function renderHeroDetailPane() {
  const pane = $('heroDetailPane');
  if (!Object.keys(summary.heroes).length) {
    pane.innerHTML =
      `<div class="panel" style="text-align:center;padding:42px 20px">` +
      `<h2>还没有人提交 v2.1 盲评</h2>` +
      `<p class="muted">第一个提交单英雄盲评的人，这里就会立刻呈现词云、发力曲线、六大体系雷达与分歧分析。</p>` +
      `<button type="button" class="btn-primary btn-lg" onclick="location.href='/'">挑一位拿手英雄开评 →</button>` +
      `</div>`;
    return;
  }

  const hero = heroMap.get(selectedHeroId);
  if (!hero) {
    pane.innerHTML = `<div class="panel"><p class="muted">请从左侧选择一位英雄查看分析结果。</p></div>`;
    return;
  }

  const entry = summary.heroes[hero.id];
  if (!entry) {
    pane.innerHTML =
      `<div class="panel" style="text-align:center;padding:36px 20px">` +
      `<h2>${esc(hero.title)} · 暂无盲评</h2>` +
      `<p class="muted">这位英雄目前还是 0 人评价的急缺位，欢迎抢占首评！</p>` +
      `<button type="button" class="btn-primary" onclick="location.href='/?hero=${hero.id}'">立即盲评 ${esc(hero.title)} →</button>` +
      `</div>`;
    return;
  }

  // 盲评防剧透护盾：自己评过该英雄、已跳过本英雄、或本次会话开启了跳过，才直接展开
  const myReview = myState.submitted[hero.id] || null;
  const unlocked = Boolean(myReview) || skipAllSpoilers || revealedSet.has(hero.id);

  if (!unlocked) {
    pane.innerHTML =
      `<div class="spoiler-box">` +
      `<img src="/icons/${hero.id}.png" class="hero-portrait" alt="">` +
      `<h3>盲评防剧透保护 · ${esc(hero.title)}（已有 ${entry.totalCount} 份评价）</h3>` +
      `<p>为了避免你的独立判断被现有结果带偏，你尚未盲评过的英雄默认折叠汇总。评完只需约 60 秒，提交瞬间立刻解锁并对比「你的观点 vs 大家均值」。</p>` +
      `<div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:6px">` +
      `<button type="button" class="btn-primary btn-lg" id="spGoRateBtn">先去盲评 ${esc(hero.title)} 解锁 →</button>` +
      `<button type="button" class="btn-ghost" id="spRevealOneBtn">跳过盲评，查看本英雄</button>` +
      `<button type="button" class="btn-ghost btn-sm" id="spRevealAllBtn">本次浏览全部跳过</button>` +
      `</div></div>`;
    $('spGoRateBtn').onclick = () => { location.href = `/?hero=${hero.id}`; };
    $('spRevealOneBtn').onclick = () => { revealedSet.add(hero.id); renderHeroDetailPane(); };
    $('spRevealAllBtn').onclick = () => {
      skipAllSpoilers = true;
      sessionStorage.setItem('bp-v2-skip-spoilers', '1');
      renderHeroDetailPane();
    };
    return;
  }

  pane.innerHTML = `<div class="panel"><p class="muted">正在读取 ${esc(hero.title)} 的详细分布与评审依据…</p></div>`;

  let detail;
  try {
    detail = await fetchHeroDetail(hero.id);
  } catch (e) {
    pane.innerHTML = `<div class="panel"><p class="muted">加载详情失败：${esc(e.message)}</p></div>`;
    return;
  }

  const agg = detail.agg || entry;
  const useHardcore = viewScope === 'hardcore' && agg.hardcoreCount > 0;
  const bucket = useHardcore ? agg.hardcore : agg.all;
  const fallbackNotice =
    viewScope === 'hardcore' && agg.hardcoreCount === 0
      ? `<span class="pill pill-gold">该英雄暂无高分段样本，已自动展示全员汇总 (${agg.totalCount} 份)</span>`
      : `<span class="pill pill-mint">${useHardcore ? `高分段/教练向 · ${agg.hardcoreCount} 人` : `全员汇总 · ${agg.totalCount} 人`}</span>`;

  const l0 = hero.l0 || {};
  const l0Chips = [
    taxonomy.l0Labels.range[l0.range],
    taxonomy.l0Labels.damage[l0.damage],
    taxonomy.l0Labels.baseClass[l0.baseClass],
  ].filter(Boolean);

  // 分路共识胶囊
  const lanePills = taxonomy.roles
    .map((r) => ({ r, st: bucket.lanes?.[r.id] }))
    .filter((x) => x.st && x.st.anyRate >= 0.2)
    .sort((a, b) => b.st.primaryRate - a.st.primaryRate || b.st.anyRate - a.st.anyRate)
    .map((x) => {
      const pct = Math.round(x.st.anyRate * 100);
      const isMain = x.st.primaryRate >= 0.45;
      return `<span class="pill ${isMain ? 'pill-mint' : 'pill-sky'}">${esc(x.r.name)} ${pct}%${isMain ? ' 主' : ' 摇摆'}</span>`;
    })
    .join('');

  pane.innerHTML =
    `<div style="display:flex;flex-direction:column;gap:14px">` +
    // 头部卡
    `<div class="panel">` +
    `<div class="hero-banner">` +
    `<img src="/icons/${hero.id}.png" class="hero-portrait" alt="">` +
    `<div class="hero-banner-text">` +
    `<div class="hero-banner-title">` +
    `<h1>${esc(hero.title)}</h1><span class="muted">${esc(hero.name)} (${esc(hero.key)})</span>` +
    `${fallbackNotice}` +
    `${bucket.controversy >= 1.1 ? `<span class="pill pill-coral">高分歧 σ=${bucket.controversy}</span>` : ''}` +
    `</div>` +
    `<div class="l0-row">${l0Chips.map((c) => `<span class="pill">${esc(c)}</span>`).join('')}${lanePills}</div>` +
    `</div>` +
    `<div class="hero-banner-actions">` +
    `<button type="button" class="btn-sm" id="resExportCardBtn">导出汇总词云卡 PNG</button>` +
    `<button type="button" class="btn-primary btn-sm" id="resGoEditBtn">${myReview ? '修改我的盲评' : '我也要评这位英雄'}</button>` +
    `</div></div></div>` +

    // 能力词云 + 点词看分布
    `<div class="panel">` +
    `<div class="panel-head"><h3>英雄能力词云投影</h3><span class="small muted">字号 = 提及率 × 均分（点任意词查看分布与每人依据）</span></div>` +
    `<div class="wordcloud" id="resCloud"></div>` +
    `<div id="resDepRow" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"></div>` +
    `<div id="resCloudDetail" style="margin-top:12px"></div>` +
    `</div>` +

    // 发力曲线 + 六大体系雷达
    `<div class="two-col">` +
    `<div class="panel">` +
    `<div class="panel-head"><h3>发力曲线与前期节奏</h3><span class="small muted">${myReview ? '青实线=大家，金虚线=你' : ''}</span></div>` +
    `<div id="resCurveSvg"></div>` +
    `<div id="resTempoBars" style="margin-top:10px;display:flex;flex-direction:column;gap:8px"></div>` +
    `</div>` +
    `<div class="panel">` +
    `<div class="panel-head"><h3>六大团战体系雷达</h3><span class="small muted">${myReview ? '青=大家，金=你' : '0–5 均值'}</span></div>` +
    `<div id="resRadarSvg"></div>` +
    `<div id="resL1Bars" style="margin-top:8px;display:flex;flex-direction:column;gap:8px"></div>` +
    `</div></div>` +

    // 全部评审人明细与一句话评语
    `<div class="panel">` +
    `<div class="panel-head"><h3>逐人盲评记录与一句话 BP 评语（${detail.reviews.length} 份）</h3><span class="small muted">含个人视角徽标与重点特质</span></div>` +
    `<div id="resReviewsList" style="display:flex;flex-direction:column;gap:9px"></div>` +
    `</div></div>`;

  $('resGoEditBtn').onclick = () => { location.href = `/?hero=${hero.id}`; };
  $('resExportCardBtn').onclick = () => {
    exportHeroCardPng({
      hero,
      taxonomy,
      source: bucket,
      isAgg: true,
      footerText: `${useHardcore ? '高分段/教练向' : '全员汇总'} (${bucket.count}人) · v2.1`,
    });
  };

  // 渲染词云
  const wcItems = buildWordCloudItems(taxonomy, bucket, true);
  if (!selectedCloudItemId && wcItems.length) selectedCloudItemId = wcItems[0].id;
  const pickCloud = (it) => {
    selectedCloudItemId = it.id;
    renderWordCloud($('resCloud'), wcItems, selectedCloudItemId, pickCloud);
    renderCloudItemDetail(it, bucket, detail.reviews, useHardcore);
  };
  renderWordCloud($('resCloud'), wcItems, selectedCloudItemId, pickCloud);
  const firstPicked = wcItems.find((x) => x.id === selectedCloudItemId) || wcItems[0];
  if (firstPicked) renderCloudItemDetail(firstPicked, bucket, detail.reviews, useHardcore);

  // BP 风险依赖提示条
  const depRow = $('resDepRow');
  for (const d of taxonomy.dependencies) {
    const st = bucket.deps?.[d.id];
    if (st && st.count > 0) {
      const sp = document.createElement('span');
      sp.className = 'pill pill-gold';
      sp.textContent = `⚠ ${d.name}：${Math.round(st.rate * 100)}% 评审提醒 (${st.count}/${bucket.count})`;
      depRow.append(sp);
    }
  }

  // 折线 + 雷达
  const peerCurve = taxonomy.l2Curve.map((c) => bucket.l2?.[c.id]?.mean || 0);
  const myCurve = myReview ? taxonomy.l2Curve.map((c) => myReview.l2[c.id]) : null;
  renderPowerCurveSvg($('resCurveSvg'), peerCurve, myCurve);

  const peerCompMap = Object.fromEntries(taxonomy.l3Comps.map((c) => [c.id, bucket.l3?.[c.id]?.mean || 0]));
  renderRadarSvg($('resRadarSvg'), taxonomy.l3Comps, peerCompMap, myReview ? myReview.l3 : null);

  // L2 前期节奏条
  const tempoWrap = $('resTempoBars');
  for (const m of taxonomy.l2Tempo) {
    const st = bucket.l2?.[m.id] || { mean: 0, std: 0 };
    const myV = myReview?.l2?.[m.id];
    const row = document.createElement('div');
    row.innerHTML =
      `<div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:3px">` +
      `<span>${esc(m.labels.default)}</span>` +
      `<span class="num"><b>${st.mean.toFixed(1)}</b> <span class="dim">σ=${st.std.toFixed(2)}</span>${myV ? ` <span style="color:var(--gold)">(你:${myV})</span>` : ''}</span>` +
      `</div><div class="bar-track"><div class="bar-fill" style="width:${(st.mean / 5) * 100}%"></div></div>`;
    tempoWrap.append(row);
  }

  // L1 三指标条
  const l1Wrap = $('resL1Bars');
  for (const m of taxonomy.l1Metrics) {
    const st = bucket.l1?.[m.id] || { mean: 0, std: 0 };
    const myV = myReview?.l1?.[m.id];
    const row = document.createElement('div');
    row.innerHTML =
      `<div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:3px">` +
      `<span>${esc(m.name)} <span class="dim">(${esc(m.leftLabel)} ↔ ${esc(m.rightLabel)})</span></span>` +
      `<span class="num"><b>${st.mean.toFixed(1)}</b> <span class="dim">σ=${st.std.toFixed(2)}</span>${myV ? ` <span style="color:var(--gold)">(你:${myV})</span>` : ''}</span>` +
      `</div><div class="bar-track"><div class="bar-fill" style="width:${(st.mean / 5) * 100}%"></div></div>`;
    l1Wrap.append(row);
  }

  // 逐人盲评记录
  const filteredReviews = useHardcore
    ? detail.reviews.filter((r) => tierMeta(taxonomy, r.tier).hardcore)
    : detail.reviews;
  const revList = $('resReviewsList');
  const traitNameMap = Object.fromEntries(taxonomy.l4Traits.map((t) => [t.id, t.name]));

  for (const rv of filteredReviews) {
    const tInfo = tierMeta(taxonomy, rv.tier);
    const lanesStr = [
      ...(rv.l1?.primaryLanes || []).map((r) => roleName(taxonomy, r)),
      ...(rv.l1?.flexLanes || []).map((r) => roleName(taxonomy, r) + '(摇)'),
    ].join(' / ');
    const topL4 = Object.entries(rv.l4 || {})
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, 6)
      .map(([tid, o]) => `<span class="mini-tag">${esc(traitNameMap[tid] || tid)} ${o.score}</span>`)
      .join('');

    const card = document.createElement('div');
    card.className = 'review-item';
    card.innerHTML =
      `<div class="review-item-head">` +
      `<b>${esc(rv.name)}</b>` +
      `<span class="pill ${tInfo.hardcore ? 'pill-mint' : ''}" style="padding:1px 8px;font-size:11px">${esc(tInfo.short)}</span>` +
      `<span class="small muted">${esc(lanesStr)}</span>` +
      `<span class="small dim num">盲选 ${rv.l1?.blind_safety} · 资源 ${rv.l1?.econ_need} · 抗压 ${rv.l1?.weakside_self} · 前/中/后 ${rv.l2?.power_early}/${rv.l2?.power_mid}/${rv.l2?.power_late}</span>` +
      `<span class="grow"></span>` +
      `<span class="small dim">${fmtTime(rv.updatedAt)}</span>` +
      `</div>` +
      `${rv.summary ? `<div style="color:#eef5ff;font-size:13.5px">「${esc(rv.summary)}」</div>` : ''}` +
      `<div style="display:flex;gap:5px;flex-wrap:wrap">${topL4}</div>`;
    revList.append(card);
  }
}

function renderCloudItemDetail(item, bucket, allReviews, useHardcore) {
  const box = $('resCloudDetail');
  const reviews = useHardcore
    ? allReviews.filter((r) => tierMeta(taxonomy, r.tier).hardcore)
    : allReviews;

  if (item.kind === 'l4') {
    const tDef = taxonomy.l4Traits.find((x) => x.id === item.refId);
    const st = bucket.l4?.[item.refId];
    if (!tDef || !st) { box.replaceChildren(); return; }
    const distCells = [1, 2, 3, 4, 5]
      .map((v) => `<div class="dist-cell"><b style="color:${SCORE_TONES[v]}">${st.dist[v] || 0}</b><span>${v} 分</span></div>`)
      .join('');
    const unpicked = Math.max(0, bucket.count - st.count);

    const notes = reviews
      .filter((r) => r.l4 && r.l4[item.refId])
      .sort((a, b) => b.l4[item.refId].score - a.l4[item.refId].score)
      .map((r) => {
        const e = r.l4[item.refId];
        return `<div class="small" style="padding:5px 8px;background:var(--bg-2);border-radius:7px;display:flex;gap:8px;align-items:baseline">` +
          `<b style="color:${SCORE_TONES[e.score]};min-width:16px">${e.score}</b>` +
          `<span class="muted">${esc(r.name)}</span>` +
          `<span>${e.note ? esc(e.note) : '<span class="dim">（未附备注）</span>'}</span></div>`;
      })
      .join('');

    box.innerHTML =
      `<div style="border-top:1px dashed var(--line);padding-top:12px">` +
      `<div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap">` +
      `<b style="font-size:15px;color:${item.color}">${esc(tDef.fullName)}</b>` +
      `<span class="small muted">提及率 <b>${Math.round(st.mentionRate * 100)}%</b>（${st.count}/${bucket.count} 人）· 提及均分 <b>${st.condMean.toFixed(2)}</b> · 综合得分 <b>${st.score.toFixed(2)}</b></span>` +
      `</div>` +
      `<div class="small muted" style="margin-top:3px">${esc(tDef.description)}（5分标杆：${esc(tDef.benchmark)}）</div>` +
      `<div class="dist-bars"><div class="dist-cell"><b style="color:var(--dim)">${unpicked}</b><span>未点亮</span></div>${distCells}</div>` +
      `<div style="display:flex;flex-direction:column;gap:5px">${notes}</div>` +
      `</div>`;
  } else if (item.kind === 'l3') {
    const cDef = taxonomy.l3Comps.find((x) => x.id === item.refId);
    const st = bucket.l3?.[item.refId];
    if (!cDef || !st) { box.replaceChildren(); return; }
    const distCells = [0, 1, 2, 3, 4, 5]
      .map((v) => `<div class="dist-cell"><b style="color:${SCORE_TONES[v]}">${st.dist[v] || 0}</b><span>${v} 分</span></div>`)
      .join('');
    box.innerHTML =
      `<div style="border-top:1px dashed var(--line);padding-top:12px">` +
      `<b style="font-size:15px;color:var(--mint)">${esc(cDef.name)}（${esc(cDef.en)}）</b> ` +
      `<span class="small muted">均分 <b>${st.mean.toFixed(2)}</b> · 标准差 σ=<b>${st.std.toFixed(2)}</b></span>` +
      `<div class="small muted" style="margin-top:3px">${esc(cDef.description)}</div>` +
      `<div class="dist-bars">${distCells}</div>` +
      `</div>`;
  } else {
    box.innerHTML =
      `<div style="border-top:1px dashed var(--line);padding-top:10px" class="small muted">` +
      `<b>${esc(item.label)}</b> — 由 L1 BP 定位指标自动投影生成（${esc(item.sub)}）。` +
      `</div>`;
  }
}

// ==================== Tab 2：173 英雄缺口认领看板 ====================

function renderCoverageBoard() {
  let c0 = 0, c1 = 0, c2 = 0;
  for (const h of heroes) {
    const n = summary.heroes[h.id]?.totalCount || 0;
    if (n === 0) c0++;
    else if (n === 1) c1++;
    else c2++;
  }
  $('covStatPills').innerHTML =
    `<span class="pill pill-gold num">0 人急缺：${c0}</span>` +
    `<span class="pill pill-sky num">1 人待交叉：${c1}</span>` +
    `<span class="pill pill-mint num">≥2 人已交叉：${c2}</span>`;

  const q = norm(covSearch);
  const list = heroes.filter((h) => {
    const n = summary.heroes[h.id]?.totalCount || 0;
    if (covRole && !(h.roles || []).includes(covRole)) return false;
    if (covStatus === '0' && n !== 0) return false;
    if (covStatus === '1' && n !== 1) return false;
    if (covStatus === '2' && n < 2) return false;
    if (q && ![h.id, h.key, h.title, h.name, ...(h.search || [])].some((s) => norm(s).includes(q))) return false;
    return true;
  });

  list.sort((a, b) => (summary.heroes[a.id]?.totalCount || 0) - (summary.heroes[b.id]?.totalCount || 0));

  const grid = $('covGrid');
  grid.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const h of list) {
    const n = summary.heroes[h.id]?.totalCount || 0;
    const mine = Boolean(myState.submitted[h.id]);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'hero-card' + (mine ? ' mine' : n === 0 ? ' need' : '');
    const rolesTxt = (h.roles || []).map((r) => roleName(taxonomy, r)).join('/');
    card.innerHTML =
      `<img src="/icons/${h.id}.png" alt="" loading="lazy" decoding="async">` +
      `<div class="hero-card-info">` +
      `<div class="hero-card-title">${esc(h.title)}</div>` +
      `<div class="hero-card-sub">${esc(h.name)}${rolesTxt ? ' · ' + esc(rolesTxt) : ''}</div>` +
      `<div class="hero-card-meta">` +
      `<span class="mini-tag ${n === 0 ? 'need0' : n === 1 ? 'need1' : 'ok'}">${n === 0 ? '去抢首评' : n + ' 人已评'}</span>` +
      `${mine ? '<span class="mini-tag mine">★ 我已交</span>' : ''}` +
      `</div></div>`;
    card.onclick = () => { location.href = `/?hero=${h.id}`; };
    frag.append(card);
  }
  grid.append(frag);
}

// ==================== Tab 3：BP 反向查缺补漏 ====================

function renderFinderResults() {
  const role = $('fRole').value;
  const comp = $('fComp').value;
  const minBlind = Number($('fBlind').value || 0);
  const minWeak = Number($('fWeakside').value || 0);
  const minLate = Number($('fLate').value || 0);
  const reqTraits = [...finderTraits];

  const matches = [];
  for (const h of heroes) {
    const bInfo = getBucket(h.id);
    if (!bInfo || !bInfo.bucket || !bInfo.bucket.count) continue;
    const b = bInfo.bucket;

    if (role && (b.lanes?.[role]?.anyRate || 0) < 0.25) continue;
    if (comp && (b.l3?.[comp]?.mean || 0) < 3.0) continue;
    if (minBlind > 0 && (b.l1?.blind_safety?.mean || 0) < minBlind) continue;
    if (minWeak > 0 && (b.l1?.weakside_self?.mean || 0) < minWeak) continue;
    if (minLate > 0 && (b.l2?.power_late?.mean || 0) < minLate) continue;

    let traitScoreSum = 0;
    let traitOk = true;
    for (const tid of reqTraits) {
      const ts = b.l4?.[tid]?.score || 0;
      if (ts < 1.2) { traitOk = false; break; }
      traitScoreSum += ts;
    }
    if (!traitOk) continue;

    const rankScore =
      traitScoreSum +
      (comp ? b.l3[comp].mean : 0) +
      (minBlind ? b.l1.blind_safety.mean * 0.5 : 0) +
      (minLate ? b.l2.power_late.mean * 0.5 : 0) +
      b.count * 0.05;

    matches.push({ hero: h, bucket: b, rankScore });
  }

  matches.sort((a, b) => b.rankScore - a.rankScore);
  $('finderCount').textContent = `匹配 ${matches.length} 位（基于当前已评 ${Object.keys(summary.heroes).length} 位英雄）`;

  const box = $('finderResults');
  box.replaceChildren();
  if (!matches.length) {
    box.innerHTML = `<p class="muted">当前条件下没有匹配的已评英雄。可以放宽条件，或先去盲评补齐更多英雄数据。</p>`;
    return;
  }

  const traitNameMap = Object.fromEntries(taxonomy.l4Traits.map((t) => [t.id, t.name]));
  const grid = document.createElement('div');
  grid.className = 'hero-grid';
  grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(260px, 1fr))';

  for (const m of matches.slice(0, 60)) {
    const { hero: h, bucket: b } = m;
    const topChips = (b.topTraits || [])
      .slice(0, 4)
      .map((t) => `<span class="mini-tag ok">${esc(traitNameMap[t.id] || t.id)} ${t.score.toFixed(1)}</span>`)
      .join('');
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'hero-card';
    card.style.alignItems = 'flex-start';
    card.innerHTML =
      `<img src="/icons/${h.id}.png" alt="" loading="lazy">` +
      `<div class="hero-card-info">` +
      `<div class="hero-card-title">${esc(h.title)} <span class="dim small" style="font-weight:400">${b.count}人</span></div>` +
      `<div class="hero-card-sub num">盲选 ${(b.l1.blind_safety?.mean || 0).toFixed(1)} · 抗压 ${(b.l1.weakside_self?.mean || 0).toFixed(1)} · 后期 ${(b.l2.power_late?.mean || 0).toFixed(1)}</div>` +
      `<div class="hero-card-meta">${topChips}</div>` +
      `</div>`;
    card.onclick = () => {
      selectedHeroId = h.id;
      switchTab('heroes');
    };
    grid.append(card);
  }
  box.append(grid);
}

// ==================== Tab 4：评审人榜单 & 争议榜 ====================

function renderPeopleTab() {
  const tb = $('peopleTbody');
  tb.replaceChildren();
  if (!summary.reviewers.length) {
    tb.innerHTML = `<tr><td colspan="4" class="muted">暂无已提交的评审人。</td></tr>`;
  } else {
    for (const r of summary.reviewers) {
      const tInfo = tierMeta(taxonomy, r.tier);
      const tr = document.createElement('tr');
      tr.className = 'clickable' + (selectedSid === r.sid ? ' sel' : '');
      tr.innerHTML =
        `<td><b>${esc(r.name)}</b></td>` +
        `<td><span class="pill ${tInfo.hardcore ? 'pill-mint' : ''}" style="padding:1px 7px;font-size:11px">${esc(tInfo.short)}</span></td>` +
        `<td class="num">${r.heroCount} 位</td>` +
        `<td class="small dim">${fmtTime(r.updatedAt)}</td>`;
      tr.onclick = () => {
        selectedSid = selectedSid === r.sid ? '' : r.sid;
        renderPeopleTab();
        if (selectedSid) loadReviewerDrill(selectedSid);
        else $('reviewerDrill').replaceChildren();
      };
      tb.append(tr);
    }
  }

  // 高分歧榜
  const cList = $('controversyList');
  cList.replaceChildren();
  const multi = heroes
    .map((h) => ({ hero: h, b: getBucket(h.id)?.bucket }))
    .filter((x) => x.b && x.b.count >= 2)
    .sort((a, b) => (b.b.controversy || 0) - (a.b.controversy || 0));

  if (!multi.length) {
    cList.innerHTML = `<p class="muted small">当有英雄获得 ≥2 位朋友盲评后，这里会自动列出大家分歧最大的争议英雄。</p>`;
  } else {
    for (const x of multi.slice(0, 15)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hero-row-btn';
      btn.style.marginBottom = '6px';
      btn.innerHTML =
        `<img src="/icons/${x.hero.id}.png" alt="" loading="lazy">` +
        `<div style="flex:1;min-width:0">` +
        `<div style="font-weight:700">${esc(x.hero.title)} <span class="small muted">${x.b.count} 人评</span></div>` +
        `<div class="small muted">综合分歧指数 σ = <b style="color:var(--coral)">${x.b.controversy.toFixed(2)}</b></div>` +
        `</div><span class="small" style="color:var(--mint)">看分歧 →</span>`;
      btn.onclick = () => {
        selectedHeroId = x.hero.id;
        switchTab('heroes');
      };
      cList.append(btn);
    }
  }
}

async function loadReviewerDrill(sid) {
  const box = $('reviewerDrill');
  box.innerHTML = `<p class="muted small">读取该评审人的提交清单…</p>`;
  try {
    const r = await fetch(`/api/v2/reviewers/${encodeURIComponent(sid)}`);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
    const chips = j.reviews
      .map((rv) => {
        const h = heroMap.get(rv.heroId);
        if (!h) return '';
        return `<button type="button" class="btn-sm" data-goto-hero="${h.id}">${esc(h.title)}${rv.summary ? ' · 有评语' : ''}</button>`;
      })
      .join('');
    box.innerHTML =
      `<div style="padding:10px 12px;background:var(--bg-2);border:1px solid var(--line);border-radius:10px">` +
      `<div class="small" style="margin-bottom:8px"><b>${esc(j.reviewer.name)}</b> 共提交 ${j.reviews.length} 位英雄（点击直达英雄页）：</div>` +
      `<div style="display:flex;gap:6px;flex-wrap:wrap">${chips}</div>` +
      `</div>`;
    box.querySelectorAll('[data-goto-hero]').forEach((b) => {
      b.onclick = () => {
        selectedHeroId = Number(b.dataset.gotoHero);
        switchTab('heroes');
      };
    });
  } catch (e) {
    box.innerHTML = `<p class="muted small">读取失败：${esc(e.message)}</p>`;
  }
}

// ==================== 事件绑定 ====================

function bindEvents() {
  $('brandGoFill').onclick = () => { location.href = '/'; };
  $('goFillBtn').onclick = () => { location.href = '/'; };

  $('viewScopeSeg').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      viewScope = b.dataset.scope;
      updateScopeButtons();
      if (activeTab === 'heroes') { renderHeroSidebar(); renderHeroDetailPane(); }
      else if (activeTab === 'finder') renderFinderResults();
      else if (activeTab === 'people') renderPeopleTab();
    };
  });

  $('mainTabs').querySelectorAll('.tab-btn').forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tab);
  });

  $('resHeroSearch').oninput = (e) => { resSearch = e.target.value; renderHeroSidebar(); };
  $('resHeroRole').onchange = (e) => { resRole = e.target.value; renderHeroSidebar(); };
  $('resHeroSort').onchange = (e) => { resSort = e.target.value; renderHeroSidebar(); };

  $('covStatusSeg').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      covStatus = b.dataset.st;
      $('covStatusSeg').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      renderCoverageBoard();
    };
  });
  $('covSearch').oninput = (e) => { covSearch = e.target.value; renderCoverageBoard(); };

  for (const id of ['fRole', 'fComp', 'fBlind', 'fWeakside', 'fLate']) {
    $(id).onchange = () => renderFinderResults();
  }
  $('finderResetBtn').onclick = () => {
    $('fRole').value = '';
    $('fComp').value = '';
    $('fBlind').value = '0';
    $('fWeakside').value = '0';
    $('fLate').value = '0';
    finderTraits.clear();
    $('finderTraits').querySelectorAll('button').forEach((b) => b.classList.remove('active'));
    renderFinderResults();
  };

  $('downloadSummaryBtn').onclick = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      schema: taxonomy.schemaId,
      version: taxonomy.version,
      stats: summary.stats,
      heroes: summary.heroes,
      reviewers: summary.reviewers,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `hero-bp-review-v2-summary-${Date.now()}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    toast('已下载全站 v2 汇总 JSON');
  };
}

boot();
