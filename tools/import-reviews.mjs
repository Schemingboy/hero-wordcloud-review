// tools/import-reviews.mjs — 把已有的「导出评价」JSON 批量提交到云端
//
// 用法:
//   node tools/import-reviews.mjs <目录或文件...> [--base https://hero-wordcloud-review.pages.dev] [--dry]
//
// 每份 JSON 原样 POST 到 /api/submissions（按 reviewer upsert，重复跑不会多出记录）。
// 校验规则在服务端（functions/_lib/validate.js）：只接受与当前词典 r183 匹配、id 合法的评价。

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
let base = 'https://hero-wordcloud-review.pages.dev';
let dry = false;
const inputs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base') base = args[++i];
  else if (args[i] === '--dry') dry = true;
  else inputs.push(args[i]);
}
if (!inputs.length) {
  console.log('用法: node tools/import-reviews.mjs <目录或文件...> [--base URL] [--dry]');
  process.exit(1);
}
base = base.replace(/\/$/, '');

function collect(p) {
  const st = fs.statSync(p);
  if (st.isDirectory()) return fs.readdirSync(p).filter((f) => f.endsWith('.json')).map((f) => path.join(p, f));
  return [p];
}
const files = inputs.flatMap(collect);

let ok = 0, fail = 0;
for (const f of files) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    console.log(`[skip] ${path.basename(f)} 不是合法 JSON`);
    fail++;
    continue;
  }
  const label = `${doc.name || '?'} (${String(doc.reviewer || '').slice(0, 8)}) cells=${(doc.cells || []).length}`;
  if (dry) {
    console.log(`[dry] ${path.basename(f)} → ${label}`);
    continue;
  }
  try {
    const r = await fetch(base + '/api/submissions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(doc),
    });
    const j = await r.json().catch(() => null);
    if (r.ok && j && j.ok) {
      ok++;
      console.log(`[ok] ${label} → ${j.updatedAt}`);
    } else {
      fail++;
      console.log(`[fail] ${label} → HTTP ${r.status} ${j ? j.error : ''}`);
    }
  } catch (e) {
    fail++;
    console.log(`[fail] ${label} → ${e.message}`);
  }
}
console.log(`\n合计 ${files.length} 份：成功 ${ok}，失败 ${fail}${dry ? '（dry run）' : ''}`);
process.exit(fail ? 1 : 0);
