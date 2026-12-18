-- 0003: v2 英雄讨论区（评论/回复/赞踩）与词典改进提议表
-- 与既有 4 表完全独立并存；仅存公开派生 sid（绝不存明文 reviewer 口令）。
-- 应用方式：npx wrangler d1 execute hero-wordcloud-review --remote --file=migrations/0003_v2_community.sql

CREATE TABLE IF NOT EXISTS v2_comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  hero_id     INTEGER NOT NULL,
  parent_id   INTEGER REFERENCES v2_comments(id) ON DELETE CASCADE,
  target_tag  TEXT NOT NULL DEFAULT 'general',
  sid         TEXT NOT NULL,
  name        TEXT NOT NULL,
  tier        TEXT NOT NULL DEFAULT 'high',
  body        TEXT NOT NULL,
  request_id  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  created_ms  INTEGER NOT NULL,
  UNIQUE(sid, request_id)
);

CREATE INDEX IF NOT EXISTS idx_v2_comments_hero ON v2_comments (hero_id, parent_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_v2_comments_parent ON v2_comments (parent_id, id ASC);
CREATE INDEX IF NOT EXISTS idx_v2_comments_recent ON v2_comments (sid, created_ms DESC);

CREATE TABLE IF NOT EXISTS v2_comment_votes (
  comment_id  INTEGER NOT NULL REFERENCES v2_comments(id) ON DELETE CASCADE,
  sid         TEXT NOT NULL,
  value       INTEGER NOT NULL CHECK(value IN (-1, 1)),
  PRIMARY KEY (comment_id, sid)
);

CREATE TABLE IF NOT EXISTS v2_proposals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL CHECK(kind IN ('add', 'improve', 'delete', 'favorite')),
  target_tag  TEXT,
  name        TEXT,
  canonical   TEXT UNIQUE,
  body        TEXT NOT NULL DEFAULT '',
  sid         TEXT NOT NULL,
  author_name TEXT NOT NULL,
  tier        TEXT NOT NULL DEFAULT 'high',
  request_id  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  created_ms  INTEGER NOT NULL,
  UNIQUE(sid, request_id)
);

CREATE INDEX IF NOT EXISTS idx_v2_proposals_id ON v2_proposals (id DESC);
CREATE INDEX IF NOT EXISTS idx_v2_proposals_recent ON v2_proposals (sid, created_ms DESC);

CREATE TABLE IF NOT EXISTS v2_proposal_votes (
  proposal_id INTEGER NOT NULL REFERENCES v2_proposals(id) ON DELETE CASCADE,
  sid         TEXT NOT NULL,
  value       INTEGER NOT NULL CHECK(value IN (1)),
  PRIMARY KEY (proposal_id, sid)
);
