# 英雄词云盲评 · 在线多人版

**在线地址：<https://hero-wordcloud-review.pages.dev>**（Cloudflare Pages 默认域名，大陆可直连）

把 `英雄词云盲评-通用-r183`（单文件 HTML，本地存档）做成了在线版：打开网页就能填，填完提交到云端，
其他人（和发起人）都能看到大家填过的评价与汇总结果。

## 和原版有什么不同

| | 原版（r183 单文件） | 本仓库 |
|---|---|---|
| 打开方式 | 本地双击 HTML | <https://hero-wordcloud-review.pages.dev> |
| 评价数据 | 只在本机 `localStorage` | 云端 D1（按 `reviewer` upsert），本机仍留一份 |
| 别人能不能看到 | 不能，只能导出 JSON 发给组织者 | 提交后所有人可在结果页看到 |
| 结果页 | 无 | `/results`：汇总词云 / 按人下钻 / 标签分布 + 备注 / 一键下载全部 JSON |

原版的全部功能（0–5 评级、依据备注、词云布局与拖动、完成进度、收藏、导入进度、导出备份、快捷键）原样保留，
改动只有加了两颗按钮、一个状态位、放开 `connect-src 'self'`。

## 怎么用

1. 打开 <https://hero-wordcloud-review.pages.dev>
2. 右上角「填写昵称」：昵称必填，擅长分路选填
3. 给英雄的标签打 0–5 级（左键编辑依据、右键快速评级、数字键 0–5）
4. 点「**提交到云端**」→ 顶部出现 `云端已保存 · HH:MM`。之后再改动会 4 秒防抖自动再同步
5. 点「**看大家的结果**」：汇总词云、点标签看 0–5 分布与每个人的备注、点人只看他那份、下载全部 JSON
   （页面地址 `/results`；访问 `/results.html` 会 308 跳到 `/results`，两条都能用）

> 盲评提示：结果页对所有人公开。想保持盲评，先提交自己的评价再去看结果。

已有数据导入：原版导出的 `BP-*.json` 可以继续用「导入进度」载入，再点「提交到云端」；
也可以由组织者批量跑 `npm run import -- <目录>`（本仓库已把 8 份历史导出导进云端）。

## 云端接口

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/submissions` | 全部已提交评价的摘要（`reviewer/name/specialty/cells/rated/completed/updatedAt`），不含 cells |
| `POST` | `/api/submissions` | 提交或更新一份评价（按 `reviewer` 幂等 upsert）；返回 `{ok, updatedAt, cells, rated}` |
| `GET` | `/api/submissions/:reviewer` | 一份完整评价（含 `cells`），结果页按人下钻用 |
| `GET` | `/meta.json` | 英雄 / 标签目录（`heroes` 173、`tags` 54，revision 183），结果页用 |

### 提交的数据格式（`bp-review-v1`，与「导出评价」完全一致）

```jsonc
{
  "schema_id": "bp-review-v1",
  "reviewer": "<32 位小写十六进制，档案 id，由前端随机生成一次>",
  "name": "评价昵称",
  "specialty": "top | jungle | mid | bot | support | ''",
  "patch": "general",
  "revision": "183",
  "exported": "2026-12-17T09:00:00.000Z",
  "completed": [1, 22],                       // 已完成的英雄 id
  "favorites": [1],                           // 擅长英雄 id
  "cells": [[1, "984e2c...", 4, "备注", 1]]   // [英雄id, 标签id, 评级(null/0-5/"removed"), 备注(<=180), seq]
}
```

服务端校验（`functions/_lib/validate.js`）：`schema_id`、`reviewer` 形如 32 位十六进制、昵称 1–32 字、
`patch`/`revision` 必须等于当前词典（r183）、英雄 id 与标签 id 必须在 `catalog.js`（由构建脚本从原文件生成）里、
评级只能是 `null / 0-5 / "removed"`、`cells` 不允许重复的「英雄+标签」、单项请求 ≤ 1.5 MB。

## 目录

```text
source/hero-wordcloud-review-r183.html   原始单文件（只读，SHA256 见 source/ORIGINAL.sha256）
static/results.html                       公开结果页（构建时拷进 dist/）
tools/build.mjs                           唯一构建入口：原始文件 → dist/ + functions/_lib/catalog.js
tools/ui-smoke.mjs                        无头 Chrome 端到端（CDP，无依赖）
tools/import-reviews.mjs                 批量导入已有「导出评价」JSON
functions/api/submissions/index.js        GET 列表 / POST 提交
functions/api/submissions/[id].js         GET 单份
functions/_lib/validate.js                校验
functions/_lib/catalog.js                 合法 id 集合（构建产物，勿手改）
migrations/0001_submissions.sql           D1 建表
wrangler.toml                             Pages 项目 + D1 绑定
dist/                                     构建产物（已提交，可直接静态部署）
```

## 本地开发 / 部署

```powershell
npm run build                 # source/ → dist/index.html、dist/results.html、dist/meta.json
npx wrangler d1 execute hero-wordcloud-review --local  --file=migrations/0001_submissions.sql
npm run dev                   # wrangler pages dev dist --port 8788 → http://127.0.0.1:8788
npm run smoke                 # 对本地 8788 跑端到端（可传 URL：npm run smoke -- https://hero-wordcloud-review.pages.dev）
npx wrangler d1 execute hero-wordcloud-review --remote --file=migrations/0001_submissions.sql  # 首次
npm run deploy                # wrangler pages deploy dist --project-name hero-wordcloud-review --branch main
npm run import -- 某目录      # 批量 POST 已有 JSON
```

删掉一份评价 / 测试数据：

```powershell
npx wrangler d1 execute hero-wordcloud-review --remote --command "DELETE FROM submissions WHERE name LIKE 'ui-smoke-%'"
```

## 为什么这么选

- **托管：Cloudflare Pages（默认 `*.pages.dev` 域名）**。工作区 2026-08-18 实测的结论是「封锁按域名生效」：
  `*.pages.dev` 不在名单里、大陆直连可用；`workers.dev` 已 DNS 污染；自定义域名（`zgragon.com` 下的子域）不保证，所以不作为主入口。
- **存储：D1**，一份评价一行（`payload` 存整份 JSON，满分答卷约 450 KB，D1 单行上限 2 MB）。
  D1 免费额度 10 万行写/天，够多人反复自动同步；KV 免费仅 1000 写/天，会被写满，故不用 KV。
- **不改原文件**：构建脚本只做 6 处文本补丁（CSP、按钮、状态位、文案、样式、尾部脚本），源文件 SHA256 校验。
  以后出 r184，扔进 `source/` 改个文件名重新 `npm run build` 即可。
- **不加账号系统**：`reviewer` id 既身份也主键；改自己的评价发同一个 id 就是 upsert，没有登录、没有验证码。

## 数据与隐私

- 存的内容：昵称、擅长分路、评级、备注、完成/收藏的 id。**不要填联系方式**（原界面已有同样提示）。
- 提交即公开：任何人打开结果页或调 `GET /api/submissions` 都能看到。
- 没有鉴权：知道某人的 `reviewer` id 的人可以覆盖他那份（id 不主动公开完整值，摘要接口给的是完整 id —— 这是取舍，见 `docs/ARCHITECTURE.md`）。
- 想清空：直接删 D1 行（见上面命令）。
