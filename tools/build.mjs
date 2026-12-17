// tools/build.mjs
// 从原始单文件（source/hero-wordcloud-review-r183.html）生成在线版：
//   dist/index.html   —— 原应用 + 云端提交/结果入口（CSP 放开 connect-src 'self'）
//   dist/results.html —— 公开结果页（静态拷贝）
//   dist/meta.json    —— 英雄/标签目录（结果页用，不含 base64 图标）
//   functions/_lib/catalog.js —— Worker 侧校验用的合法 id 集合（构建产物，提交进仓库）
//
// 原始文件只读；每次构建都从它重新生成，不改源。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'source', 'hero-wordcloud-review-r183.html');
const DIST = path.join(ROOT, 'dist');
const p = (...a) => path.join(ROOT, ...a);

function die(msg) {
  console.error('[build] FAIL: ' + msg);
  process.exit(1);
}
function must(text, needle, label) {
  if (!text.includes(needle)) die(`源文件里找不到锚点「${label}」：${needle.slice(0, 80)}`);
  return text;
}

const html = fs.readFileSync(SRC, 'utf8');
const srcHash = crypto.createHash('sha256').update(html, 'utf8').digest('hex').toUpperCase();

// ---------- 1. 模板数据 ----------
const dm = html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/);
if (!dm) die('找不到 #data 模板 JSON');
const tpl = JSON.parse(dm[1]);

const meta = {
  revision: tpl.revision,
  patch: tpl.patch,
  generatedFrom: srcHash,
  heroes: tpl.heroes.map((h) => ({ id: h.id, title: h.title, name: h.name, key: h.key, roles: h.roles })),
  tags: tpl.tags.map((t) => ({ id: t.id, name: t.name, category: t.category, description: t.description || '' })),
};

// ---------- 2. 需要打补丁的锚点 ----------
// a) CSP：原文件 connect-src 'none'；云端提交要同源 fetch，改为 'self'
let out = html;
if (!out.includes("connect-src 'none'")) die('CSP 里没有 connect-src \'none\'');
out = out.replace("connect-src 'none'", "connect-src 'self'");

// b) 底部操作栏：加「提交到云端」「看大家的结果」
const bottomOld =
  '<div class="bottom"><span id="mobileTotal"></span><button id="share" hidden>分享文件</button><button id="pickFile">导入进度</button><button id="download">备份并导出</button></div>';
const bottomNew =
  '<div class="bottom"><span id="mobileTotal"></span><button id="share" hidden>分享文件</button><button id="pickFile">导入进度</button><button id="download">备份并导出</button><button id="cloudSubmit" class="primary">提交到云端</button><button id="resultsLink">看大家的结果</button></div>';
must(out, bottomOld, 'bottom actions');
out = out.replace(bottomOld, bottomNew);

// c) 顶部状态位：云端同步状态
const statusOld = '<small id="edition"></small><small id="save" role="status"></small>';
const statusNew = '<small id="edition"></small><small id="save" role="status"></small><small id="cloudState" role="status"></small>';
must(out, statusOld, 'save status');
out = out.replace(statusOld, statusNew);

// d) 规则文案：说明线上提交方式
const rulesOld = '完成后导出 JSON 文件发回组织者。';
const rulesNew = '完成后点「提交到云端」，会上传到网上、其他人也能看到；也可以「导出」JSON 文件发给组织者。';
must(out, rulesOld, 'rules text');
out = out.replace(rulesOld, rulesNew);

// e) 样式补充
const styleOld = '</style></head>';
const styleNew =
  '#cloudState{color:var(--mint)}#cloudState.bad{color:#ffabab}#resultsLink{border-color:#3f6c8f}' +
  '</style></head>';
must(out, styleOld, 'style close');
out = out.replace(styleOld, styleNew);

// f) 云端脚本（单独一个 script，排在主脚本之后；共享主脚本的全局绑定 state/persist/toast/profile）
const cloudScript = `
<script id="cloud-sync">
(function () {
  'use strict';
  var online = location.protocol === 'http:' || location.protocol === 'https:';
  var $c = function (id) { return document.getElementById(id); };
  var statusEl = $c('cloudState'), submitBtn = $c('cloudSubmit'), resultsBtn = $c('resultsLink');
  var busy = false, timer = 0;
  var origPersist = persist;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function stamp(iso) { var d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function setStatus(text, bad) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = bad ? 'bad' : '';
  }

  if (!online) {
    if (submitBtn) submitBtn.hidden = true;
    if (resultsBtn) resultsBtn.hidden = true;
    setStatus('离线版 · 不连接云端');
    return;
  }
  if (resultsBtn) resultsBtn.onclick = function () { location.href = '/results.html'; };

  function buildPayload() {
    var cells = [];
    for (var k in state.entries) {
      if (!Object.prototype.hasOwnProperty.call(state.entries, k)) continue;
      var r = state.entries[k], parts = k.split(':');
      cells.push([Number(parts[0]), parts[1], r.value, r.note || '', r.seq || 1]);
    }
    return {
      schema_id: 'bp-review-v1',
      reviewer: state.reviewer,
      name: (state.name || '').trim(),
      specialty: state.specialty || '',
      patch: patch,
      revision: String(revision),
      exported: new Date().toISOString(),
      completed: state.done || [],
      favorites: state.stars || [],
      cells: cells
    };
  }

  function submit() {
    if (busy) return;
    if (!Object.keys(state.entries).length) { toast('请先评价至少一个标签，再提交到云端'); return; }
    if (!state.name) { profile(); return; }
    busy = true;
    setStatus('正在提交到云端…');
    fetch('/api/submissions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildPayload())
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (j) { return { res: res, j: j }; });
    }).then(function (o) {
      if (!o.res.ok || !o.j || !o.j.ok) throw new Error((o.j && o.j.error) || ('HTTP ' + o.res.status));
      state.cloudAt = o.j.updatedAt || new Date().toISOString();
      origPersist();
      setStatus('云端已保存 · ' + stamp(state.cloudAt));
      toast('已提交到云端，其他人也能看到了');
    }).catch(function (e) {
      setStatus('提交失败：' + ((e && e.message) || '网络错误'), true);
      toast('提交失败，请稍后再试；也可以先导出 JSON 备份');
    }).then(function () { busy = false; });
  }

  // 首次提交成功后，后续改动自动同步（4 秒防抖）
  persist = function () {
    origPersist();
    if (state.cloudAt && !busy) {
      clearTimeout(timer);
      setStatus('有改动 · 稍后自动同步…');
      timer = setTimeout(submit, 4000);
    }
  };

  submitBtn.onclick = submit;
  if (state.cloudAt) setStatus('云端已保存 · ' + stamp(state.cloudAt));
  else setStatus('尚未提交到云端');
})();
</script>
`;

must(out, '</body></html>', 'body close');
out = out.replace('</body></html>', cloudScript + '</body></html>');

// ---------- 3. 写出 ----------
fs.mkdirSync(DIST, { recursive: true });
fs.writeFileSync(path.join(DIST, 'index.html'), out, 'utf8');
fs.writeFileSync(path.join(DIST, 'meta.json'), JSON.stringify(meta), 'utf8');
fs.copyFileSync(p('static', 'results.html'), path.join(DIST, 'results.html'));

// Worker 校验目录（只放 id，不放图标）
const catalog = {
  revision: String(tpl.revision),
  patch: tpl.patch,
  heroIds: tpl.heroes.map((h) => h.id),
  tagIds: tpl.tags.map((t) => t.id),
};
const catalogFile = p('functions', '_lib', 'catalog.js');
const catalogSrc =
  '// 由 tools/build.mjs 生成，勿手改。来源：source/hero-wordcloud-review-r183.html\n' +
  'export default ' + JSON.stringify(catalog) + ';\n';
const prevCatalog = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf8') : '';
if (prevCatalog !== catalogSrc) fs.writeFileSync(catalogFile, catalogSrc, 'utf8');

const outHash = crypto.createHash('sha256').update(out, 'utf8').digest('hex').toUpperCase();
console.log('[build] source  ' + srcHash);
console.log('[build] index   ' + outHash + '  ' + out.length + ' chars');
console.log('[build] meta    heroes=' + meta.heroes.length + ' tags=' + meta.tags.length + ' revision=' + meta.revision);
console.log('[build] dist -> ' + DIST);
