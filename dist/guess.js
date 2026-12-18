// src/guess.js — BP 词云猜英雄（基于 v2.1 云端共识 & 个人出题挑战码）

import {
  $,
  esc,
  norm,
  toast,
  loadState,
  loadMeta,
  loadSummary,
  roleName,
  buildGuessQuestion,
  encodeGuessChallenge,
  decodeGuessChallenge,
  renderWordCloud,
  renderPowerCurveSvg,
  renderRadarSvg,
  exportGuessCardPng,
} from './shared.js';

let meta = null;
let taxonomy = null;
let heroes = [];
let heroMap = new Map();
let summary = null;
const myState = loadState();

let mode = 'play'; // 'play' | 'make'
let makeSource = 'cloud'; // 'cloud' | 'mine'
let makeSearch = '';
let makeSelectedQuestion = null;

let pool = []; // heroId[] shuffled cloud-consensus pool
let streak = 0;
let pickRole = '';
let pickSearch = '';

let round = null; // { q, step, wrong: number[], end: ''|'win'|'reveal', code }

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
    err.innerHTML = `<h3>读取题库失败</h3><p class="muted">${esc(e.message)}（请刷新重试）</p>`;
    return;
  }

  buildRoleButtons();
  rebuildPool();
  $('guessWrap').classList.remove('hidden');
  updateStatLine();

  // 检查是否通过 #q= 挑战链接进入，或 ?make=<heroId> 快捷出题进入
  const qp = new URLSearchParams(location.search);
  const makeHeroId = Number(qp.get('make'));

  if (location.hash.startsWith('#q=')) {
    loadFromHash();
  } else if (Number.isInteger(makeHeroId) && heroMap.has(makeHeroId)) {
    switchMode('make');
    selectMakeHero(makeHeroId);
  } else {
    startNextFromPool();
  }
}

function updateStatLine() {
  const cloudCnt = Object.keys(summary?.heroes || {}).length;
  const mineCnt = Object.keys({ ...myState.drafts, ...myState.submitted }).length;
  $('guessStatLine').textContent = `云端题库 ${cloudCnt} 英雄 · 本机可出题 ${mineCnt} 英雄`;
}

function getCloudBucket(heroId) {
  const entry = summary?.heroes?.[heroId];
  if (!entry) return null;
  if (entry.hardcoreCount >= 2 && entry.hardcore) return entry.hardcore;
  return entry.all || null;
}

function rebuildPool() {
  const ids = Object.keys(summary?.heroes || {})
    .map(Number)
    .filter((id) => heroMap.has(id) && buildGuessQuestion(taxonomy, heroMap.get(id), getCloudBucket(id), true));
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  pool = ids;
}

function buildRoleButtons() {
  const seg = $('qRoleSeg');
  seg.replaceChildren();
  for (const r of [{ id: '', short: '全' }, ...taxonomy.roles]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = r.short;
    b.className = r.id === pickRole ? 'active' : '';
    b.onclick = () => {
      pickRole = r.id;
      for (const ch of seg.children) ch.classList.toggle('active', ch === b);
      renderHeroPicker();
    };
    seg.append(b);
  }
}

function loadFromHash() {
  try {
    const q = decodeGuessChallenge(taxonomy, location.hash.slice(3));
    if (!heroMap.has(q.heroId)) throw new Error('题码中的英雄不在当前目录中');
    startRound(q);
    toast('已载入好友挑战题！');
  } catch (e) {
    toast(e.message || '题码无效', true);
    history.replaceState(null, '', location.pathname);
    startNextFromPool();
  }
}

function startNextFromPool() {
  if (!pool.length) rebuildPool();
  if (!pool.length) {
    // 兜底：若云端为空，尝试使用本地已评/草稿英雄直接可玩
    const localIds = Object.keys({ ...myState.submitted, ...myState.drafts }).map(Number);
    for (const id of localIds) {
      const h = heroMap.get(id);
      const src = myState.submitted[id] || myState.drafts[id];
      const q = buildGuessQuestion(taxonomy, h, src, false);
      if (q) {
        startRound(q);
        return;
      }
    }
    $('emptyPoolBox').classList.remove('hidden');
    $('stageWrap').classList.add('hidden');
    return;
  }
  const nextId = pool.pop();
  const h = heroMap.get(nextId);
  const q = buildGuessQuestion(taxonomy, h, getCloudBucket(nextId), true);
  startRound(q);
}

function startRound(q) {
  $('emptyPoolBox').classList.add('hidden');
  $('stageWrap').classList.remove('hidden');
  round = {
    q,
    step: 1,
    wrong: [],
    end: '',
    code: encodeGuessChallenge(taxonomy, q),
  };
  pickSearch = '';
  $('qSearch').value = '';
  renderStage();
  renderHeroPicker();
}

function renderStage() {
  if (!round) return;
  const { q, step, wrong, end } = round;
  const hero = heroMap.get(q.heroId);
  const revealed = Boolean(end);
  const effectiveStep = revealed ? 4 : step;

  $('qSourceBadge').textContent =
    q.origin === 'cloud' ? `云端共识（${q.sampleCount} 份盲评）` : '好友盲评出题';
  $('qStepBadge').textContent = revealed ? '答案已揭晓' : `第 ${step} / 4 批线索`;
  $('qStreakBadge').textContent = `连胜 ${streak}`;

  // 4 格进度指示器
  const meter = $('qMeter');
  meter.replaceChildren();
  for (let i = 1; i <= 4; i++) {
    const dot = document.createElement('span');
    dot.className = 'guess-meter-seg' + (i <= effectiveStep ? ' lit' : '');
    meter.append(dot);
  }

  // 结果横幅
  const banner = $('qResultBanner');
  if (revealed && hero) {
    banner.classList.remove('hidden');
    const scoreLine = end === 'win'
      ? `第 ${step} 批线索猜中 · 猜错 ${wrong.length} 次`
      : `答案揭晓 · 猜错 ${wrong.length} 次`;
    banner.innerHTML =
      `<img src="/icons/${hero.id}.png" class="hero-portrait" alt="">` +
      `<div style="flex:1;min-width:0">` +
      `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">` +
      `<span class="pill ${end === 'win' ? 'pill-mint' : 'pill-gold'}">${end === 'win' ? '猜对了！' : '揭晓答案'}</span>` +
      `<h2 style="margin:0">${esc(hero.title)} · ${esc(hero.name)}</h2>` +
      `</div>` +
      `<div class="small muted" style="margin-top:4px">${esc(scoreLine)}</div>` +
      `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">` +
      `<a class="btn-primary btn-sm" style="text-decoration:none;display:inline-flex;align-items:center" href="/?hero=${hero.id}">觉得词云不准？去盲评这位英雄 →</a>` +
      `<a class="btn-ghost btn-sm" style="text-decoration:none;display:inline-flex;align-items:center" href="/results?hero=${hero.id}">看众人分歧与讨论</a>` +
      `</div></div>`;
  } else {
    banner.classList.add('hidden');
    banner.replaceChildren();
  }

  // 第 1 批只给前 6 个最强核心词；第 2 批起给全部词云
  const shownWords = effectiveStep === 1 ? q.words.slice(0, 6) : q.words;
  $('qCloudCaption').textContent =
    effectiveStep === 1
      ? `第 1 批线索 · 最核心 ${shownWords.length} 项 BP 词云`
      : `完整 BP 词云（共 ${shownWords.length} 项）`;
  renderWordCloud($('qWordCloud'), shownWords);

  // 第 2 批：发力曲线
  const curvePanel = $('qCurvePanel');
  if (effectiveStep >= 2) {
    curvePanel.classList.remove('hidden');
    renderPowerCurveSvg($('qCurveSvg'), q.curve);
  } else {
    curvePanel.classList.add('hidden');
  }

  // 第 3 批：六大体系雷达
  const radarPanel = $('qRadarPanel');
  if (effectiveStep >= 3) {
    radarPanel.classList.remove('hidden');
    renderRadarSvg($('qRadarSvg'), taxonomy.l3Comps, q.comps);
  } else {
    radarPanel.classList.add('hidden');
  }

  // 第 4 批：L0 基础属性与分路
  const l0Panel = $('qL0Panel');
  if (effectiveStep >= 4 && hero) {
    l0Panel.classList.remove('hidden');
    const l0 = hero.l0 || {};
    const chips = [
      taxonomy.l0Labels.range[l0.range],
      taxonomy.l0Labels.damage[l0.damage],
      taxonomy.l0Labels.baseClass[l0.baseClass],
    ].filter(Boolean);
    const lanes = q.lanes.map((r) => roleName(taxonomy, r));
    $('qL0Row').innerHTML =
      chips.map((c) => `<span class="pill">${esc(c)}</span>`).join('') +
      lanes.map((l) => `<span class="pill pill-sky">${esc(l)}</span>`).join('');
  } else {
    l0Panel.classList.add('hidden');
  }

  // 猜错列表
  const wRow = $('qWrongRow');
  if (!wrong.length) {
    wRow.innerHTML = `<span class="small muted">${revealed ? '0 次失误' : '在右侧点击头像作答（猜错自动解锁下一批线索）'}</span>`;
  } else {
    const imgs = wrong
      .slice(-5)
      .map((id) => {
        const h = heroMap.get(id);
        return h ? `<img src="/icons/${h.id}.png" alt="${esc(h.title)}" title="${esc(h.title)}">` : '';
      })
      .join('');
    const last = heroMap.get(wrong[wrong.length - 1]);
    wRow.innerHTML = `${imgs}<span class="small muted">已排除 ${wrong.length} 位（上次：${esc(last?.title || '')}）</span>`;
  }

  $('qHintBtn').classList.toggle('hidden', revealed || step >= 4);
  $('qRevealBtn').classList.toggle('hidden', revealed);
  $('qNextBtn').classList.toggle('hidden', !revealed);
  $('qCardPngBtn').textContent = revealed ? '保存战绩图 PNG' : '保存无答案出题图 PNG';
}

function getFilteredPickerHeroes() {
  const q = norm(pickSearch);
  return heroes.filter((h) => {
    if (pickRole && !(h.roles || []).includes(pickRole)) return false;
    if (q) {
      const hay = [h.id, h.key, h.title, h.name, ...(h.search || [])];
      if (!hay.some((s) => norm(s).includes(q))) return false;
    }
    return true;
  });
}

function renderHeroPicker() {
  const list = getFilteredPickerHeroes();
  $('qPickCount').textContent = `${list.length} 位`;
  const grid = $('qHeroGrid');
  grid.replaceChildren();
  const wrongSet = new Set(round?.wrong || []);
  const locked = Boolean(round?.end);

  for (const h of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'guess-hero-btn' + (wrongSet.has(h.id) ? ' wrong' : '');
    btn.dataset.heroId = String(h.id);
    btn.disabled = locked || wrongSet.has(h.id);
    btn.title = `${h.title} · ${h.name}`;
    btn.innerHTML =
      `<img src="/icons/${h.id}.png" alt="" loading="lazy">` +
      `<span>${esc(h.title)}</span>`;
    btn.onclick = () => submitGuess(h.id);
    grid.append(btn);
  }
}

function submitGuess(heroId) {
  if (!round || round.end || round.wrong.includes(heroId)) return;
  if (heroId === round.q.heroId) {
    round.end = 'win';
    streak++;
    toast('猜对了！');
  } else {
    round.wrong.push(heroId);
    if (round.step < 4) round.step++;
    const h = heroMap.get(heroId);
    toast(`不是 ${h?.title || ''}，已解锁更多线索`, true);
  }
  renderStage();
  renderHeroPicker();
}

// ==================== 模式 2：我来出题考朋友 ====================

function switchMode(next) {
  mode = next;
  $('guessModeSeg').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === next);
  });
  $('playView').classList.toggle('hidden', next !== 'play');
  $('makeView').classList.toggle('hidden', next !== 'make');
  if (next === 'make') renderMakeGrid();
}

function renderMakeGrid() {
  const q = norm(makeSearch);
  const candidates = heroes.filter((h) => {
    const hasSrc =
      makeSource === 'cloud'
        ? Boolean(getCloudBucket(h.id))
        : Boolean(myState.submitted[h.id] || myState.drafts[h.id]);
    if (!hasSrc) return false;
    if (q) {
      const hay = [h.id, h.key, h.title, h.name, ...(h.search || [])];
      if (!hay.some((s) => norm(s).includes(q))) return false;
    }
    return true;
  });

  $('makeCountHint').textContent = `可出题英雄：${candidates.length} 位`;
  const grid = $('makeGrid');
  grid.replaceChildren();

  if (!candidates.length) {
    grid.innerHTML =
      `<div style="grid-column:1/-1;padding:24px;text-align:center" class="muted">` +
      `${makeSource === 'mine' ? '你本机还没有评过英雄，先去盲评 1 位即可出题！' : '云端暂无可出题英雄。'}` +
      `</div>`;
    return;
  }

  for (const h of candidates) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'hero-card' + (makeSelectedQuestion?.heroId === h.id ? ' sel' : '');
    const count = summary?.heroes?.[h.id]?.totalCount || 0;
    const badge =
      makeSource === 'cloud'
        ? `<span class="hero-badge c2">${count} 人共识</span>`
        : `<span class="hero-badge mine">${myState.submitted[h.id] ? '已提交' : '草稿'}</span>`;
    card.innerHTML =
      `<img src="/icons/${h.id}.png" alt="" loading="lazy">` +
      `<div class="hero-card-title">${esc(h.title)}</div>` +
      `<div class="hero-card-sub">${esc(h.name)}</div>` +
      badge;
    card.onclick = () => selectMakeHero(h.id);
    grid.append(card);
  }
}

function selectMakeHero(heroId) {
  const h = heroMap.get(heroId);
  if (!h) return;
  const mineSrc = myState.submitted[heroId] || myState.drafts[heroId];
  const cloudSrc = getCloudBucket(heroId);
  const useMine = makeSource === 'mine' ? Boolean(mineSrc) : !cloudSrc && Boolean(mineSrc);
  const src = useMine ? mineSrc : cloudSrc;
  const q = buildGuessQuestion(taxonomy, h, src, !useMine);
  if (!q) {
    toast('该英雄线索不足，建议先点选几个 L4 特质再出题', true);
    return;
  }
  makeSelectedQuestion = q;
  const code = encodeGuessChallenge(taxonomy, q);
  const link = `${location.origin}/guess#q=${code}`;
  $('makePreviewTitle').textContent = `已为「${h.title} · ${h.name}」打包 ${q.words.length} 项 BP 线索`;
  $('makeLinkOutput').value = link;
  $('makePreviewPanel').classList.remove('hidden');
  renderMakeGrid();
}

async function copyText(str, okMsg) {
  try {
    await navigator.clipboard.writeText(str);
    toast(okMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = str;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(okMsg);
  }
}

function bindEvents() {
  $('brandGoHome').onclick = () => { location.href = '/'; };
  $('goFillBtn').onclick = () => { location.href = '/'; };
  $('goResultsBtn').onclick = () => { location.href = '/results'; };
  $('emptyGoFillBtn').onclick = () => { location.href = '/'; };

  $('guessModeSeg').querySelectorAll('button').forEach((b) => {
    b.onclick = () => switchMode(b.dataset.mode);
  });

  $('makeSourceSeg').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      makeSource = b.dataset.src;
      $('makeSourceSeg').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      renderMakeGrid();
    };
  });
  $('makeSearch').oninput = (e) => {
    makeSearch = e.target.value;
    renderMakeGrid();
  };
  $('makeCopyLinkBtn').onclick = () => {
    const link = $('makeLinkOutput').value;
    if (link) copyText(link, '已复制挑战链接，发给好友即可开猜！');
  };
  $('makeTryBtn').onclick = () => {
    if (!makeSelectedQuestion) return;
    switchMode('play');
    startRound(makeSelectedQuestion);
  };
  $('makeSavePngBtn').onclick = () => {
    if (!makeSelectedQuestion) return;
    exportGuessCardPng({
      hero: heroMap.get(makeSelectedQuestion.heroId),
      taxonomy,
      question: makeSelectedQuestion,
      step: 1,
      revealed: false,
    });
  };

  $('qSearch').oninput = (e) => {
    pickSearch = e.target.value;
    renderHeroPicker();
  };
  $('qSearch').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      const list = getFilteredPickerHeroes().filter((h) => !round?.wrong?.includes(h.id));
      if (list.length === 1) {
        e.preventDefault();
        submitGuess(list[0].id);
      }
    }
  };

  $('qHintBtn').onclick = () => {
    if (!round || round.end || round.step >= 4) return;
    round.step++;
    renderStage();
  };
  $('qRevealBtn').onclick = () => {
    if (!round || round.end) return;
    round.end = 'reveal';
    streak = 0;
    renderStage();
    renderHeroPicker();
  };
  $('qNextBtn').onclick = () => {
    if (location.hash) history.replaceState(null, '', location.pathname);
    startNextFromPool();
  };
  $('qShareLinkBtn').onclick = () => {
    if (!round) return;
    copyText(`${location.origin}/guess#q=${round.code}`, '已复制本题挑战链接，不含答案！');
  };
  $('qCardPngBtn').onclick = () => {
    if (!round) return;
    const h = heroMap.get(round.q.heroId);
    const scoreLine = round.end === 'win' ? `第 ${round.step} 批猜中 · 错 ${round.wrong.length} 次` : '答案揭晓';
    exportGuessCardPng({
      hero: h,
      taxonomy,
      question: round.q,
      step: round.step,
      revealed: Boolean(round.end),
      scoreLine,
    });
  };

  const openCodeDlg = () => {
    $('codeInput').value = '';
    $('codeDialog').showModal();
  };
  $('pasteCodeOpenBtn').onclick = openCodeDlg;
  $('emptyPasteCodeBtn').onclick = openCodeDlg;
  $('codeConfirmBtn').onclick = () => {
    const raw = $('codeInput').value.trim();
    if (!raw) return;
    try {
      const q = decodeGuessChallenge(taxonomy, raw);
      if (!heroMap.has(q.heroId)) throw new Error('英雄不在目录中');
      $('codeDialog').close();
      switchMode('play');
      startRound(q);
      toast('已载入好友挑战题！');
    } catch (e) {
      toast(e.message || '题码无效', true);
    }
  };

  document.querySelectorAll('[data-close]').forEach((b) => {
    b.onclick = () => b.closest('dialog')?.close();
  });
  window.addEventListener('hashchange', () => {
    if (location.hash.startsWith('#q=')) {
      switchMode('play');
      loadFromHash();
    }
  });
}

boot();
