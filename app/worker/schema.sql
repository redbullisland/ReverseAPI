CREATE TABLE IF NOT EXISTS lookups (
  provider     TEXT NOT NULL,
  number_e164  TEXT NOT NULL,
  mode         TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT '',
  ok           INTEGER NOT NULL,
  status       INTEGER NOT NULL,
  result_json  TEXT NOT NULL,
  raw          TEXT,
  key_id       TEXT,
  fetched_at   INTEGER NOT NULL,
  PRIMARY KEY (provider, number_e164, mode, country_code)
);
CREATE INDEX IF NOT EXISTS idx_lookups_fetched ON lookups(fetched_at);
