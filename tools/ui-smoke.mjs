// tools/ui-smoke.mjs — v2.1 专业 BP 盲评端到端无头 Chrome 冒烟测试（本地 8788 或线上 pages.dev）
//
// 用法: node tools/ui-smoke.mjs [baseUrl]
// 默认: http://127.0.0.1:8788
// 特点: 全流程真实点击（选英雄 → 切主分路验证 L2 自适应文案 → 打分+点选 L4 → 弹窗填档案自动续跑提交
//       → 开奖对比 → 校验 API 与不暴露 reviewer → 跨设备 POST /api/v2/me 恢复 → 验证 /results 四视图
//       → 结束自动 DELETE 撤回测试数据，不污染线上库！）

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = (process.argv[2] || 'http://127.0.0.1:8788').replace(/\/$/, '');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!CHROME) {
  console.log('[ui-smoke] SKIP: 找不到 Chrome/Edge');
  process.exit(0);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-v2-ui-'));
const child = spawn(
  CHROME,
  ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'],
  { stdio: 'ignore' }
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port = 0;
for (let i = 0; i < 100 && !port; i++) {
  await sleep(200);
  const f = path.join(profile, 'DevToolsActivePort');
  if (fs.existsSync(f)) {
    const line = fs.readFileSync(f, 'utf8').split(/\r?\n/)[0];
    if (line) port = Number(line);
  }
}
if (!port) {
  child.kill();
  throw new Error('Chrome 没开出来调试端口');
}

let target = null;
for (let i = 0; i < 50 && !target; i++) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  target = list.find((t) => t.type === 'page');
  if (!target) await sleep(200);
}
if (!target) throw new Error('找不到 page target');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = () => rej(new Error('ws error'));
});

let seq = 0;
const pending = new Map();
const errors = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails.text + ' ' + (msg.params.exceptionDetails.exception?.description || ''));
  }
};
function send(method, params = {}) {
  return new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function goto(url) {
  await send('Page.navigate', { url });
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    const ready = await evaluate('document.readyState').catch(() => '');
    if (ready === 'complete') break;
  }
}
async function waitFor(expr, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await evaluate(expr).catch(() => false);
    if (val) return val;
    await sleep(200);
  }
  return false;
}

let failed = 0;
function check(name, cond, extra = '') {
  console.log(`[ui-smoke] ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failed++;
}

let smokeReviewerKey = '';
let smokeCommentId = 0;
let smokeProposalId = 0;
const TEST_HERO_ID = 64; // 盲僧 李青（打野主位，顺便验证打野自适应文案）
const who = 'ui-smoke-' + Math.random().toString(16).slice(2, 8);

try {
  await send('Runtime.enable');
  await send('Page.enable');

  // 1. 打开首页大厅
  await goto(BASE + '/');
  const gridReady = await waitFor("document.querySelectorAll('#heroGrid .hero-card').length === 173");
  check('首页认领大厅渲染全 173 位英雄', Boolean(gridReady));

  // 2. 搜索并点击盲僧（ID 64）进入工作台
  await evaluate(`(() => {
    const el = document.querySelector('#heroGrid .hero-card[data-hero-id="${TEST_HERO_ID}"]');
    el && el.click();
    return !!el;
  })()`);
  const wbReady = await waitFor("document.getElementById('wbTitle').textContent === '盲僧'");
  check('点击英雄进入工作台（盲僧）', Boolean(wbReady));

  // 3. 验证打野主位自动切换 L2 文案
  const l2Text = await evaluate("document.getElementById('l2Tempo').textContent");
  check('主位打野自动切换 L2 为打野口径', l2Text.includes('刷野效率与控河权') && l2Text.includes('野区 1v1 与入侵压制'));

  // 4. 点选体系与 3 个 L4 特质，并填写依据 + 评语
  await evaluate(`(() => {
    // 体系：抓单小团设 5、强开冲阵设 4
    const comps = document.querySelectorAll('#l3Comps .comp-item');
    comps[0].querySelector('.scale-btn[data-v="4"]').click();
    comps[5].querySelector('.scale-btn[data-v="5"]').click();
    // L4 点选 3 项：钩子强制位移、强越塔消仇恨、控龙拼惩速龙
    for (const tid of ['trait_hook_pick', 'trait_tower_dive', 'trait_objective_secure']) {
      const chip = document.querySelector('#l4Groups .trait-chip[data-trait-id="' + tid + '"] .trait-chip-head');
      chip && chip.click();
    }
    const hook5 = document.querySelector('#l4Groups .trait-chip[data-trait-id="trait_hook_pick"] .t-score[data-v="5"]');
    hook5 && hook5.click();
    document.getElementById('l5Summary').value = 'ui-smoke 测试评语：前期节奏与 R 闪强抓位移';
    document.getElementById('l5Summary').dispatchEvent(new Event('input'));
    return true;
  })()`);

  const previewTags = await evaluate("document.querySelectorAll('#previewCloud .wc-item').length");
  check('右侧实时词云即时渲染', previewTags >= 4, 'items=' + previewTags);

  // 5. 未填昵称时点顶部主提交按钮 → 弹出档案框 → 保存并自动续跑提交 → 弹出开奖对比弹窗
  await evaluate("document.getElementById('topSubmitBtn').click()");
  const dlgOpen = await waitFor("document.getElementById('profileDialog').open");
  check('未填昵称点提交自动弹出档案设置框', Boolean(dlgOpen));

  await evaluate(`(() => {
    document.getElementById('pfName').value = ${JSON.stringify(who)};
    document.querySelector('#pfTierGroup button[data-tier="pro"]').click();
    document.getElementById('pfSaveBtn').click();
    return true;
  })()`);

  const revealOpen = await waitFor("document.getElementById('revealDialog').open", 15000);
  check('保存档案后自动续跑提交并弹出开奖对比弹窗', Boolean(revealOpen));

  smokeReviewerKey = await evaluate("JSON.parse(localStorage.getItem('bp-review-v2:state')).reviewer");
  check('本机保存了 32 位续填口令', /^[a-f0-9]{32}$/.test(smokeReviewerKey));

  // 6. 校验 API 汇总、英雄详情、不暴露 reviewer、以及跨设备 POST /api/v2/me
  const sumRes = await (await fetch(BASE + '/api/v2/summary')).json();
  check('GET /api/v2/summary 返回成功且含盲僧聚合', Boolean(sumRes.ok && sumRes.heroes[TEST_HERO_ID]?.totalCount >= 1));
  const rawSumText = JSON.stringify(sumRes);
  check('summary 接口不暴露 reviewer 口令', !rawSumText.includes(smokeReviewerKey));

  const heroRes = await (await fetch(BASE + '/api/v2/heroes/' + TEST_HERO_ID)).json();
  check('GET /api/v2/heroes/64 返回单人详情且不含 reviewer', Boolean(heroRes.ok && heroRes.reviews.some((r) => r.name === who) && !JSON.stringify(heroRes).includes(smokeReviewerKey)));

  const meRes = await (
    await fetch(BASE + '/api/v2/me', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewer: smokeReviewerKey }),
    })
  ).json();
  check('POST /api/v2/me 跨设备恢复成功', Boolean(meRes.ok && meRes.found && meRes.reviews[TEST_HERO_ID]));

  // 7. 结果页验证（自己评过的英雄自动绕过防剧透直接展示 + 四大 Tab）
  await goto(BASE + '/results?hero=' + TEST_HERO_ID);
  const resLoaded = await waitFor("document.querySelectorAll('#resCloud .wc-item').length > 0");
  check('结果页对已评英雄自动解锁并渲染汇总词云', Boolean(resLoaded));

  // 切缺口看板和 BP 反查 Tab
  await evaluate("document.querySelector('#mainTabs button[data-tab=\"coverage\"]').click()");
  const covCnt = await waitFor("document.querySelectorAll('#covGrid .hero-card').length === 173");
  check('结果页「173 英雄缺口看板」正常渲染', Boolean(covCnt));

  await evaluate("document.querySelector('#mainTabs button[data-tab=\"finder\"]').click()");
  await evaluate("document.querySelector('#finderTraits button[data-tid=\"trait_hook_pick\"]').click()");
  const finderHit = await waitFor("document.getElementById('finderResults').textContent.includes('盲僧')");
  check('结果页「BP 反向查缺补漏」按特质准确命中盲僧', Boolean(finderHit));

  // 7b. 英雄讨论区评论 + 赞踩 + 词典提议板（均不泄露 reviewer）
  const reqIdC = 'a'.repeat(24) + Math.random().toString(16).slice(2, 10).padEnd(8, '0');
  const cPost = await (await fetch(BASE + '/api/v2/comments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      reviewer: smokeReviewerKey,
      name: who,
      tier: 'pro',
      heroId: TEST_HERO_ID,
      targetTag: 'l4:trait_hook_pick',
      body: 'ui-smoke 讨论：R 闪回旋踢抓单价值极高',
      requestId: reqIdC,
    }),
  })).json();
  smokeCommentId = cPost?.id || 0;
  const cVote = smokeCommentId
    ? await (await fetch(BASE + '/api/v2/comments/' + smokeCommentId + '/vote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reviewer: smokeReviewerKey, value: 1 }),
      })).json()
    : null;
  const cList = await (await fetch(BASE + '/api/v2/comments?heroId=' + TEST_HERO_ID)).json();
  check(
    '英雄讨论区评论+赞踩接口正常且不泄露 reviewer',
    Boolean(cPost?.ok && cVote?.ok && cVote.up === 1 && cList.items?.some((x) => x.id === smokeCommentId) && !JSON.stringify(cList).includes(smokeReviewerKey))
  );

  const reqIdP = 'b'.repeat(24) + Math.random().toString(16).slice(2, 10).padEnd(8, '0');
  const pPost = await (await fetch(BASE + '/api/v2/proposals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      reviewer: smokeReviewerKey,
      authorName: who,
      tier: 'pro',
      kind: 'favorite',
      targetTag: 'l4:trait_hook_pick',
      body: 'ui-smoke 提议测试',
      requestId: reqIdP,
    }),
  })).json();
  smokeProposalId = pPost?.id || 0;
  const pDup = await fetch(BASE + '/api/v2/proposals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      reviewer: smokeReviewerKey,
      authorName: who,
      tier: 'pro',
      kind: 'add',
      name: '盲选安全度',
      body: 'dup',
      requestId: 'c'.repeat(24) + Math.random().toString(16).slice(2, 10).padEnd(8, '0'),
    }),
  });
  await evaluate("document.querySelector('#mainTabs button[data-tab=\"proposals\"]').click()");
  const propVisible = await waitFor("document.getElementById('proposalsList').textContent.includes('ui-smoke 提议测试')");
  check('词典建议板提交+防重名 409+前端展示正常', Boolean(pPost?.ok && pDup.status === 409 && propVisible));

  // 7c. /guess BP 词云猜英雄页端到端验证
  await goto(BASE + '/guess');
  const guessReady = await waitFor("document.querySelectorAll('#qWordCloud .wc-item').length > 0 && document.querySelectorAll('#qHeroGrid .guess-hero-btn').length === 173");
  check('/guess「BP 词云猜英雄」页面与 173 英雄作答面板正常渲染', Boolean(guessReady));

  // 8. 自动清理本次冒烟测试写入的数据（盲评 + 评论 + 提议）
  const delRes = await (
    await fetch(BASE + '/api/v2/reviews', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewer: smokeReviewerKey, heroId: TEST_HERO_ID }),
    })
  ).json();
  const delComm = smokeCommentId
    ? await (await fetch(BASE + '/api/v2/comments', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reviewer: smokeReviewerKey, id: smokeCommentId }),
      })).json()
    : { ok: true };
  const delProp = smokeProposalId
    ? await (await fetch(BASE + '/api/v2/proposals', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reviewer: smokeReviewerKey, id: smokeProposalId }),
      })).json()
    : { ok: true };
  if (delComm?.ok) smokeCommentId = 0;
  if (delProp?.ok) smokeProposalId = 0;
  check('DELETE 自动清理冒烟测试数据（盲评+评论+提议）', Boolean(delRes.ok && delComm?.ok && delProp?.ok));
} catch (e) {
  console.log('[ui-smoke] FAIL 异常：' + (e && e.message));
  failed++;
} finally {
  // 兜底清理
  if (smokeReviewerKey && failed > 0) {
    await fetch(BASE + '/api/v2/reviews', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewer: smokeReviewerKey, heroId: TEST_HERO_ID }),
    }).catch(() => {});
    if (smokeCommentId) {
      await fetch(BASE + '/api/v2/comments', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reviewer: smokeReviewerKey, id: smokeCommentId }),
      }).catch(() => {});
    }
    if (smokeProposalId) {
      await fetch(BASE + '/api/v2/proposals', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reviewer: smokeReviewerKey, id: smokeProposalId }),
      }).catch(() => {});
    }
  }
  if (errors.length) console.log('[ui-smoke] 页面异常:', errors.slice(0, 3).join(' | '));
  ws.close();
  child.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  console.log(failed === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exit(failed === 0 ? 0 : 1);
}
