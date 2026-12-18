// tools/build.mjs — 英雄 BP 盲评 v2.1 唯一构建入口
//
// 输入（只读源）：
//   source/hero-wordcloud-review-r183.html  —— 提供 173 英雄名录、搜索词、离线 PNG 头像（零外链，SHA256 校验）
//   config/taxonomy-v2.json                 —— v2.1 专业 BP 词典（L0–L4 + 2 项依赖提醒）
//   config/hero-l0.mjs                      —— 173 英雄 L0 客观基础属性
//   src/{index,results}.html, src/*.{css,js} —— 轻量前端源码
//
// 产物：
//   dist/index.html, dist/results.html, dist/styles.css, dist/shared.js, dist/app.js, dist/results.js
//   dist/icons/<heroId>.png                 —— 173 张解包后的静态头像（首页从 6.26 MB 压至 ~15 KB）
//   dist/meta-v2.json                       —— v2.1 词典 + 173 英雄元数据（含搜索词与 L0）
//   dist/meta.json                          —— 保留 v1 兼容目录
//   dist/_headers                           —— Cloudflare Pages 缓存与安全头
//   functions/_lib/v2-catalog.js            —— Worker 侧 v2 校验/聚合白名单
//   functions/_lib/catalog.js               —— Worker 侧 v1 兼容白名单

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HERO_L0 } from '../config/hero-l0.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_HTML = path.join(ROOT, 'source', 'hero-wordcloud-review-r183.html');
const TAXONOMY_FILE = path.join(ROOT, 'config', 'taxonomy-v2.json');
const SRC_DIR = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const ICONS_DIR = path.join(DIST, 'icons');

const EXPECTED_SRC_HASH = '3483054C39CDE81E9E3D8FB9C51C962EB333C4D96EF91BFD3913550A969EB063';

function die(msg) {
  console.error('[build] FAIL: ' + msg);
  process.exit(1);
}

// 1. 校验并读取只读源文件（提取 173 英雄与本地头像）
const html = fs.readFileSync(SRC_HTML, 'utf8');
const srcHash = crypto.createHash('sha256').update(html, 'utf8').digest('hex').toUpperCase();
if (srcHash !== EXPECTED_SRC_HASH) {
  die(`源文件 SHA256 不匹配：got ${srcHash}, expect ${EXPECTED_SRC_HASH}`);
}

const dm = html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/);
if (!dm) die('源文件里找不到 #data 模板 JSON');
const tpl = JSON.parse(dm[1]);

// 2. 读取 v2.1 专业 BP 词典
const taxonomy = JSON.parse(fs.readFileSync(TAXONOMY_FILE, 'utf8'));
if (taxonomy.schemaId !== 'bp-review-v2') die('taxonomy-v2.json 的 schemaId 不对');

// 3. 校验 L0 覆盖全部 173 位英雄，并解包 PNG 头像
fs.mkdirSync(ICONS_DIR, { recursive: true });
const missingL0 = [];
const heroesV2 = [];
let iconsWritten = 0;

for (const h of tpl.heroes) {
  const l0 = HERO_L0[h.id];
  if (!l0) {
    missingL0.push(`${h.id}:${h.title}`);
    continue;
  }

  // 兜底极少数新英雄（如 805 Locke）原表 roles 为空的情况
  const roles = Array.isArray(h.roles) && h.roles.length ? h.roles : ['top'];

  // 解包 base64 PNG（只在文件缺失或内容变化时写入，保证构建快速且可复现）
  const iconB64 = String(h.icon || '').replace(/^data:image\/png;base64,/, '');
  if (!iconB64) die(`英雄 #${h.id} ${h.title} 缺少内联图标`);
  const pngBuf = Buffer.from(iconB64, 'base64');
  const iconPath = path.join(ICONS_DIR, `${h.id}.png`);
  if (!fs.existsSync(iconPath) || Buffer.compare(fs.readFileSync(iconPath), pngBuf) !== 0) {
    fs.writeFileSync(iconPath, pngBuf);
    iconsWritten++;
  }

  heroesV2.push({
    id: h.id,
    title: h.title,
    name: h.name,
    key: h.key,
    roles,
    search: Array.isArray(h.search) ? h.search : [],
    l0,
  });
}

if (missingL0.length) {
  die(`config/hero-l0.mjs 缺少以下英雄的 L0 数据：${missingL0.join(', ')}`);
}

// 4. 复制轻量前端静态文件进 dist/
const frontendFiles = ['index.html', 'results.html', 'guess.html', 'styles.css', 'shared.js', 'app.js', 'results.js', 'guess.js'];
for (const f of frontendFiles) {
  const srcPath = path.join(SRC_DIR, f);
  if (!fs.existsSync(srcPath)) die('缺少前端源码文件：src/' + f);
  fs.copyFileSync(srcPath, path.join(DIST, f));
}

// 5. 生成 dist/_headers（静态头像永久缓存 + 基础安全头）
const headersContent = [
  '/*',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: same-origin',
  '',
  '/icons/*',
  '  Cache-Control: public, max-age=31536000, immutable',
  '',
  '/meta-v2.json',
  '  Cache-Control: public, max-age=300',
  '',
].join('\n');
fs.writeFileSync(path.join(DIST, '_headers'), headersContent, 'utf8');

// 6. 写出 dist/meta-v2.json & 兼容 dist/meta.json
const metaV2 = {
  schemaId: taxonomy.schemaId,
  version: taxonomy.version,
  patch: taxonomy.patch,
  generatedFrom: srcHash,
  taxonomy,
  heroes: heroesV2,
};
fs.writeFileSync(path.join(DIST, 'meta-v2.json'), JSON.stringify(metaV2), 'utf8');

const metaV1 = {
  revision: tpl.revision,
  patch: tpl.patch,
  generatedFrom: srcHash,
  heroes: tpl.heroes.map((h) => ({ id: h.id, title: h.title, name: h.name, key: h.key, roles: h.roles })),
  tags: tpl.tags.map((t) => ({ id: t.id, name: t.name, category: t.category, description: t.description || '' })),
};
fs.writeFileSync(path.join(DIST, 'meta.json'), JSON.stringify(metaV1), 'utf8');

// 7. 生成 Worker 侧白名单：functions/_lib/v2-catalog.js + 保留 catalog.js
const normCanonical = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const canonicalTagNames = [...new Set([
  ...taxonomy.l1Metrics.map((m) => m.name),
  ...taxonomy.l2Curve.map((c) => c.name),
  ...taxonomy.l2Tempo.map((t) => t.labels.default),
  ...taxonomy.l3Comps.map((c) => c.name),
  ...taxonomy.l4Traits.map((t) => t.name),
  ...taxonomy.dependencies.map((d) => d.name),
].map(normCanonical).filter(Boolean))].sort();

const v2Catalog = {
  schemaId: taxonomy.schemaId,
  version: taxonomy.version,
  patch: taxonomy.patch,
  heroIds: heroesV2.map((h) => h.id),
  roleIds: taxonomy.roles.map((r) => r.id),
  tierIds: taxonomy.tiers.map((t) => t.id),
  hardcoreTiers: taxonomy.tiers.filter((t) => t.hardcore).map((t) => t.id),
  l1MetricIds: taxonomy.l1Metrics.map((m) => m.id),
  l2CurveIds: taxonomy.l2Curve.map((c) => c.id),
  l2TempoIds: taxonomy.l2Tempo.map((t) => t.id),
  l3CompIds: taxonomy.l3Comps.map((c) => c.id),
  l4TraitIds: taxonomy.l4Traits.map((t) => t.id),
  depIds: taxonomy.dependencies.map((d) => d.id),
  canonicalTagNames,
};

const v2CatalogFile = path.join(ROOT, 'functions', '_lib', 'v2-catalog.js');
const v2CatalogSrc =
  '// 由 tools/build.mjs 生成，勿手改。来源：config/taxonomy-v2.json + source/hero-wordcloud-review-r183.html\n' +
  'export default ' + JSON.stringify(v2Catalog) + ';\n';
if (!fs.existsSync(v2CatalogFile) || fs.readFileSync(v2CatalogFile, 'utf8') !== v2CatalogSrc) {
  fs.writeFileSync(v2CatalogFile, v2CatalogSrc, 'utf8');
}

const v1Catalog = {
  revision: String(tpl.revision),
  patch: tpl.patch,
  heroIds: tpl.heroes.map((h) => h.id),
  tagIds: tpl.tags.map((t) => t.id),
};
const v1CatalogFile = path.join(ROOT, 'functions', '_lib', 'catalog.js');
const v1CatalogSrc =
  '// 由 tools/build.mjs 生成，勿手改。来源：source/hero-wordcloud-review-r183.html\n' +
  'export default ' + JSON.stringify(v1Catalog) + ';\n';
if (!fs.existsSync(v1CatalogFile) || fs.readFileSync(v1CatalogFile, 'utf8') !== v1CatalogSrc) {
  fs.writeFileSync(v1CatalogFile, v1CatalogSrc, 'utf8');
}

const idxSize = fs.statSync(path.join(DIST, 'index.html')).size;
const metaSize = fs.statSync(path.join(DIST, 'meta-v2.json')).size;
console.log(`[build] source     ${srcHash}`);
console.log(`[build] index.html ${(idxSize / 1024).toFixed(1)} KB (v1 原为 6415 KB)`);
console.log(`[build] meta-v2    ${(metaSize / 1024).toFixed(1)} KB | heroes=${heroesV2.length} l4=${v2Catalog.l4TraitIds.length} version=${taxonomy.version}`);
console.log(`[build] icons      ${heroesV2.length} PNGs (${iconsWritten} updated) -> dist/icons/`);
console.log(`[build] dist    -> ${DIST}`);
