-- 画面が読む API の応答。path は並べ替えたクエリを含む
CREATE TABLE snapshots (
  path TEXT PRIMARY KEY,
  body TEXT NOT NULL
) WITHOUT ROWID;

-- 購入記録。id は手元の DB の client_uid と同じ値
CREATE TABLE bets (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  race_id TEXT NOT NULL,
  race_class TEXT,
  bet_type TEXT NOT NULL,
  combo TEXT NOT NULL,
  stake INTEGER NOT NULL,
  source TEXT NOT NULL,
  notes TEXT,
  settled_at TEXT,
  payout INTEGER,
  profit INTEGER,
  -- この画面で変わり、手元の DB へまだ渡していない記録
  dirty INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ix_bets_race ON bets (race_id);
CREATE INDEX ix_bets_dirty ON bets (id) WHERE dirty = 1;

CREATE TABLE login_failures (
  client TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
