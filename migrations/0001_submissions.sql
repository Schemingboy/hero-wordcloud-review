-- 0001: 云端评价表。一份评价（一个 reviewer）一行，payload 存整份 JSON。
-- 应用方式：npx wrangler d1 execute hero-wordcloud-review --remote --file=migrations/0001_submissions.sql
--
-- reviewer 是写入口令（知道它就能覆盖这份评价），只出现在 POST body 里、不外泄。
-- 对外（列表 / 详情 / 结果页）只用 sid = sha256(reviewer) 前 16 位，反推不出 reviewer。

CREATE TABLE IF NOT EXISTS submissions (
  reviewer   TEXT PRIMARY KEY,          -- 32 位小写十六进制，来自评价档案的 reviewer id
  sid        TEXT NOT NULL UNIQUE,      -- 公开编号 = sha256(reviewer) 的前 16 位十六进制
  name       TEXT NOT NULL,             -- 评价昵称（≤32 字）
  specialty  TEXT NOT NULL DEFAULT '',  -- top / jungle / mid / bot / support / ''
  patch      TEXT NOT NULL,             -- general
  revision   TEXT NOT NULL,             -- 词典版本，如 183
  exported   TEXT,                      -- 客户端导出时间（ISO）
  completed  INTEGER NOT NULL DEFAULT 0,-- 已标记完成的英雄数
  cells      INTEGER NOT NULL DEFAULT 0,-- 评级单元总数
  rated      INTEGER NOT NULL DEFAULT 0,-- 其中 0-5 的评级数
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  payload    TEXT NOT NULL              -- 规范化后的整份评价 JSON（cells / completed / favorites）
);

CREATE INDEX IF NOT EXISTS idx_submissions_updated_at ON submissions (updated_at DESC);
