-- 0002: v2 专业 BP 盲评数据表（与旧版 submissions 表并存，保留 v1 历史存档不破坏）。
-- 按 (reviewer, hero_id) 分行存储，天然支持：
--   1. 单英雄独立提交与幂等覆盖（无需每次重传 450 KB 整份大 JSON）
--   2. SQL 侧高效查询与按英雄预聚合（扛住几百~数千人盲评）
--   3. 跨设备用 reviewer 口令直接拉回自己的全部已评英雄
--
-- 安全边界：reviewer 是写入口令，绝不对外暴露；对外只返回 sid = sha256('bp-v2:' + reviewer)[:16]。
-- 应用方式：npx wrangler d1 execute hero-wordcloud-review --remote --file=migrations/0002_v2_reviews.sql

CREATE TABLE IF NOT EXISTS v2_reviewers (
  reviewer    TEXT PRIMARY KEY,          -- 32 位小写十六进制写入口令，仅提交者本机保存
  sid         TEXT NOT NULL UNIQUE,      -- 公开编号 = sha256('bp-v2:' + reviewer)[:16]
  name        TEXT NOT NULL,             -- 昵称（<=32 字）
  tier        TEXT NOT NULL DEFAULT 'high', -- pro / high / ranked / aram
  main_roles  TEXT NOT NULL DEFAULT '[]',-- JSON 数组：擅长分路
  hero_count  INTEGER NOT NULL DEFAULT 0,-- 已提交英雄数
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_v2_reviewers_updated ON v2_reviewers (updated_at DESC);

CREATE TABLE IF NOT EXISTS v2_hero_reviews (
  reviewer    TEXT NOT NULL,
  sid         TEXT NOT NULL,
  hero_id     INTEGER NOT NULL,
  tier        TEXT NOT NULL,             -- 冗余存一份，加速聚合按视角筛选
  version     TEXT NOT NULL DEFAULT '2.1',
  patch       TEXT NOT NULL DEFAULT 'general',
  payload     TEXT NOT NULL,             -- 规范化单英雄 JSON（l1 / l2 / l3 / l4 / deps / summary）
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (reviewer, hero_id)
);

CREATE INDEX IF NOT EXISTS idx_v2_hr_hero ON v2_hero_reviews (hero_id);
CREATE INDEX IF NOT EXISTS idx_v2_hr_sid ON v2_hero_reviews (sid);
CREATE INDEX IF NOT EXISTS idx_v2_hr_updated ON v2_hero_reviews (updated_at DESC);

CREATE TABLE IF NOT EXISTS v2_hero_agg (
  hero_id       INTEGER PRIMARY KEY,
  total_count   INTEGER NOT NULL DEFAULT 0,
  hardcore_count INTEGER NOT NULL DEFAULT 0,
  agg_all       TEXT NOT NULL,           -- 全员汇总 JSON（均值 / 标准差 / L4 提及率与均分 / 词云投影）
  agg_hardcore  TEXT NOT NULL,           -- 高分段+教练向汇总 JSON
  updated_at    TEXT NOT NULL
);
