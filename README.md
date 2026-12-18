# 英雄 BP 盲评 · 在线多人版（v2.1）

**在线地址：<https://hero-wordcloud-review.pages.dev>**（Cloudflare Pages 默认域名，大陆可直连）

面向高分段玩家、赛事复盘与教练向硬核圈子的 **LOL 英雄 BP 专业词云盲评平台**（召唤师峡谷 5v5 通用基准，173 位英雄）。

## v2.1 核心特性（相对早期 r183 单文件版全面重构）

- **专业正交的 L0–L4 BP 标签体系**（经 LPL/LCK 复盘与国际职业赛训 Draft Checklist 双路校准）：
  - **L0 客观预填**（0 点击）：攻击距离（近/远/形态切换）、伤害构成（AD/AP/混/真伤）、基础定位由系统预填，不再消耗评审精力。
  - **L1 BP 顺位与生态位**：实战分路（主流位 / 摇摆副位）+ 可出装摇摆 + 盲选安全度 / 资源依赖度 / 弱侧抗压单挂。
  - **L2 发力曲线与前期节奏**：前/中/后期折线 + 3 项前期节奏（**选打野/辅助主位时自动切换专属文案与标杆**）。
  - **L3 六大团战体系职能**：强开冲阵 / 正面阵地 / 远程消耗 / 反开保排 / 边带牵制 / 抓单小团（0–5 快捷条）。
  - **L4 23 项正向稀疏战术特质**：4 组固定芯片墙（绝不跳动），**只需点亮显著具备的 4–10 项并给 1–5 强度，彻底告别逐个打 0 或删 30 次**；另配 2 项独立「BP 风险与依赖」提醒 + 一句话 BP 评语。
- **60 秒单英雄闭环 UX + 极速首屏**：
  - 173 张英雄头像解包为静态 PNG 并配永久边缘缓存，**首页从 6.26 MB 压缩至 12 KB**，手机/微信打开秒开。
  - 进站即选最熟英雄或认领「0 人急缺 / 1 人待交叉」缺口，右侧实时渲染词云与六维体系雷达。
  - **提交瞬间盲评开奖**：对比「我的评分 vs 大家均值」双折线/双雷达与最大分歧项，支持一键导出高颜值 **PNG 英雄词云卡**回群讨论。
- **公开结果页与教练级 BP 工具（`/results`）**：
  - **盲评防剧透护盾**：本机未评过的英雄默认折叠汇总（支持先评解锁或跳过浏览）。
  - **双视角分层**：`高分段 / 教练向` 与 `全员汇总` 一键切换。
  - **五大视图**：英雄档案与观点讨论区（盖楼/赞踩/按维度筛选） / 173 英雄缺口认领热力板 / **BP 反向查缺补漏筛选器** / 评审人下钻与争议榜 / **词典改进建议板**（新增/完善/精简/点赞 + NFKC 防重名 + 支持票）。
- **BP 词云猜英雄 & 好友出题挑战（`/guess`）**：
  - 基于云端众人共识或个人盲评自动生成 4 批渐进线索（词云 → 发力折线 → 六大体系雷达 → L0/分路）；支持无答案加密题码链接（`#q=`）、无答案/战绩 PNG 卡导出，猜完顺手导流盲评与分歧页。
- **零账号但支持跨设备续填**：`reviewer`（32 位本地写入口令）绝不对外暴露，公开标识统一用 `sid = sha256('bp-review-v2:' + reviewer)[:16]`；凭私密续填链接（URL `#restore=`）或口令即可跨设备找回全部云端提交。

## 云端接口（v2）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v2/summary` | 全站覆盖率 + 全部已评英雄双视角预聚合结果 + 评审人摘要（无 `reviewer`） |
| `POST` | `/api/v2/reviews` | 提交/更新单英雄盲评（按 `(reviewer, hero_id)` 幂等 upsert），同步重算预聚合并返回开奖数据 |
| `DELETE` | `/api/v2/reviews` | 本人凭 `reviewer` 口令撤回指定英雄提交并重算聚合 |
| `GET` | `/api/v2/heroes/:id` | 单英雄完整双视角聚合 + 逐人评价详情与依据备注（不含 `reviewer`） |
| `GET` | `/api/v2/reviewers/:sid` | 按公开 `sid` 查某评审人公开档案与已提交英雄列表 |
| `POST` | `/api/v2/me` | 跨设备恢复：POST body 传 `{ reviewer }`（不走 URL）拉回个人档案与全部已评英雄 |
| `GET/POST/DELETE` | `/api/v2/comments` | 英雄观点讨论与盖楼回复（按英雄/维度筛选、最热/最新、本人撤回，仅存派生 `sid`） |
| `POST` | `/api/v2/comments/:id/vote` | 评论赞(+1) / 踩(-1) / 取消(0) |
| `GET/POST/DELETE` | `/api/v2/proposals` | 词典改进提议（新增/完善/精简/点赞 + NFKC 防重名校验） |
| `POST` | `/api/v2/proposals/:id/vote` | 词典提议支持票(1) / 取消(0) |
| `POST` | `/api/v2/admin/delete` | 可选管理清理（需配 `ADMIN_TOKEN` 环境变量，按 `sid` / `heroId` 删除并重算聚合） |
| `GET` | `/meta-v2.json` | v2.1 词典 + 173 英雄元数据（含拼音搜索与 L0） |

> 兼容保留：旧版 r183 的 8 份历史提交与 `/api/submissions` 接口仍保留在 D1 `submissions` 表中，互不干扰。

## 可选运维开关（Cloudflare Pages 环境变量）

- `INVITE_CODE`：默认留空（开放提交）；若扩圈后需要圈内暗号准入，在 Pages 后台配置该变量，前端会自动展示暗号输入框。
- `ADMIN_TOKEN`：默认留空（管理接口返回 404）；配置后可用 `X-Admin-Token` 调 `POST /api/v2/admin/delete` 清理灌水数据。

## 目录结构

```text
source/hero-wordcloud-review-r183.html   只读源（提供 173 英雄名录/搜索词/离线头像，SHA256 校验）
config/taxonomy-v2.json                  v2.1 专业 BP 词典配置（L0–L4 + 标杆定义）
config/hero-l0.mjs                       173 位英雄 L0 客观基础属性表
src/{index,results}.html                 前端页面源码
src/{styles.css,shared.js,app.js,results.js}  轻量原生 ESM 前端与 SVG/Canvas 渲染引擎
tools/build.mjs                          唯一构建入口（解包 173 头像 + 生成 meta-v2 + catalog）
tools/ui-smoke.mjs                       无头 Chrome 端到端冒烟测试（自动清理测试数据）
functions/api/v2/*                       Cloudflare Pages Functions v2 接口
functions/_lib/v2-{validate,aggregate,catalog}.js  服务端校验、预聚合与构建白名单
migrations/0002_v2_reviews.sql           D1 v2 三表结构（reviewers / hero_reviews / hero_agg）
dist/                                    构建产物（Pages 发布目录）
```

## 本地开发 / 部署 / 验收

```powershell
npm run build                                                                     # 构建 dist/ 与 catalog
npx wrangler d1 execute hero-wordcloud-review --local --file=migrations/0002_v2_reviews.sql
npm run dev                                                                       # 本地 8788
npm run smoke                                                                     # 无头 Chrome 15 项端到端（自动清理）
npx wrangler d1 execute hero-wordcloud-review --remote --file=migrations/0002_v2_reviews.sql  # 首次远程建表
npm run deploy                                                                    # 部署到 Pages
npm run smoke -- https://hero-wordcloud-review.pages.dev                          # 线上 15 项端到端
```
