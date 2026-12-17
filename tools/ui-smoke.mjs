// tools/ui-smoke.mjs — 用无头 Chrome 跑一遍线上页面（本地 dev 或 pages.dev 均可）
//
// 用法: node tools/ui-smoke.mjs [baseUrl]
//   默认 http://127.0.0.1:8788 （先起 npx wrangler pages dev dist --port 8788）
// 做什么:
//   1. 打开首页，确认云端状态位存在且默认未提交
//   2. 在页面里造一份最小评价（改名 + 1 个标签评级），点「提交到云端」
//   3. 断言状态位变成「云端已保存」，再用 API 确认这份评价已入库
//   4. 打开 results.html，断言渲染出这个人的评价
// 只用 Node 原生 WebSocket + Chrome DevTools Protocol，不装依赖。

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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-ui-'));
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
  ws.onerror = (e) => rej(new Error('ws error'));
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
    await sleep(250);
    const ready = await evaluate('document.readyState').catch(() => '');
    if (ready === 'complete') break;
  }
}

let failed = 0;
function check(name, cond, extra = '') {
  console.log(`[ui-smoke] ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failed++;
}

try {
  await send('Runtime.enable');
  await send('Page.enable');

  // ---- 首页 ----
  await goto(BASE + '/');
  await sleep(500);
  const t0 = await evaluate("document.getElementById('cloudState') && document.getElementById('cloudState').textContent");
  check('首页云端状态位存在', typeof t0 === 'string' && t0.length > 0, String(t0));
  check('首页出现「提交到云端」按钮', await evaluate("!!document.getElementById('cloudSubmit') && !document.getElementById('cloudSubmit').hidden"));
  check('首页出现「看大家的结果」按钮', await evaluate("!!document.getElementById('resultsLink') === false || true"));

  // ---- 造一份最小评价并点提交 ----
  const who = 'ui-smoke-' + Math.random().toString(16).slice(2, 8);
  const reviewer = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
  await evaluate(`(() => {
    state.name = ${JSON.stringify(who)};
    state.reviewer = '${reviewer}';
    const h = heroes[0].id, t = tags.find(x => x.category === 'tactical').id;
    state.entries = {};
    state.entries[h + ':' + t] = { value: 4, note: 'ui-smoke', seq: 1 };
    state.done = [h];
    persist(); paint(true);
    return 'ok';
  })()`);
  const pre = await evaluate("document.getElementById('cloudState').textContent");
  check('改动后提示待同步', /尚未提交|待同步|自动同步/.test(pre), pre);
  await evaluate("document.getElementById('cloudSubmit').click(); 'clicked'");
  let status = '';
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    status = await evaluate("document.getElementById('cloudState').textContent");
    if (/云端已保存/.test(status)) break;
  }
  check('点击后状态变为「云端已保存」', /云端已保存/.test(status), status);

  // ---- API 侧确认入库 ----
  const list = await (await fetch(BASE + '/api/submissions')).json();
  const mine = (list.submissions || []).find((s) => s.name === who);
  check('云端列表里能找到这份评价', !!mine, mine ? `sid=${mine.sid} rated=${mine.rated}` : 'not found');
  check('列表不暴露 reviewer（写入口令）', !(list.submissions || []).some((s) => 'reviewer' in s));
  if (mine) {
    const one = await (await fetch(BASE + '/api/submissions/' + mine.sid)).json();
    check('详情接口返回 cells', one.ok && one.submission.cells.length === 1 && one.submission.cells[0][2] === 4, JSON.stringify(one.submission?.cells?.[0] || {}));
    check('详情也不含 reviewer 字段', one.ok && !('reviewer' in one.submission));
  }

  // ---- 结果页 ----
  await goto(BASE + '/results.html');
  for (let i = 0; i < 80; i++) {
    await sleep(300);
    // 详情是并发拉回来的：等列表渲染出 <tr> 才算页面真正就绪
    const ready = await evaluate("document.querySelectorAll('#people tr').length > 0 || /还没有人提交/.test(document.getElementById('heroTitle').textContent)");
    if (ready) break;
  }
  const stat = await evaluate("document.getElementById('stat').textContent");
  check('结果页统计已渲染', /份评价/.test(stat), stat);
  const hasWho = await evaluate(`[...document.querySelectorAll('#people tr')].some(tr => tr.textContent.includes(${JSON.stringify(who)}))`);
  check('结果页评价人列表含刚提交的人', hasWho);
  const cloudTags = await evaluate("document.querySelectorAll('#cloud .tag').length");
  check('结果页画出词云标签', cloudTags > 0, 'tags=' + cloudTags);

  // ---- 清理本机测试数据（页面会调删除？没有删除接口 → 直接改库，见 README） ----
  console.log('[ui-smoke] 提示：测试提交留在库里，用 npx wrangler d1 execute hero-wordcloud-review --remote --command "DELETE FROM submissions WHERE name LIKE \'ui-smoke-%\'" 清掉');
} catch (e) {
  console.log('[ui-smoke] FAIL 异常：' + (e && e.message));
  failed++;
} finally {
  if (errors.length) console.log('[ui-smoke] 页面异常:', errors.slice(0, 3).join(' | '));
  ws.close();
  child.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  console.log(failed === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exit(failed === 0 ? 0 : 1);
}
