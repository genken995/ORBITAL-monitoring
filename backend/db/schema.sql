PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA cache_size = -64000;

-- ── Satellites (replaces imaging_tles.json) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS satellites (
  satnum       TEXT PRIMARY KEY,
  name         TEXT DEFAULT '',
  line1        TEXT,
  line2        TEXT,
  epoch_ms     INTEGER,
  sma          REAL,
  ecc          REAL,
  inc          REAL,
  raan         REAL,
  argp         REAL,
  mean_motion  REAL,
  mean_anomaly REAL,
  bstar        REAL,
  object_type  TEXT,
  country      TEXT,
  sensor_type  TEXT,
  user_class   TEXT,
  ucs_purpose  TEXT,
  ucs_detailed TEXT,
  operator     TEXT,
  is_manoeuvrable INTEGER DEFAULT 1,
  threat_cap   INTEGER,
  threat_org   INTEGER,
  resolution_m REAL,
  source       TEXT,
  updated_at   TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sat_name    ON satellites(name);
CREATE INDEX IF NOT EXISTS idx_sat_country ON satellites(country);
CREATE INDEX IF NOT EXISTS idx_sat_type    ON satellites(sensor_type);
CREATE INDEX IF NOT EXISTS idx_sat_epoch   ON satellites(epoch_ms);
CREATE INDEX IF NOT EXISTS idx_sat_manoeuvrable ON satellites(is_manoeuvrable);

-- ── TLE History (replaces data/tle-history/*.json) ────────────────────────────
CREATE TABLE IF NOT EXISTS tle_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  satnum       TEXT    NOT NULL,
  epoch_ms     INTEGER NOT NULL,
  sma          REAL,
  ecc          REAL,
  inc          REAL,
  raan         REAL,
  argp         REAL,
  mean_motion  REAL,
  mean_anomaly REAL,
  line1        TEXT,
  line2        TEXT,
  created_at   TEXT DEFAULT (datetime('now')),
  UNIQUE(satnum, epoch_ms)
);
CREATE INDEX IF NOT EXISTS idx_hist_satnum_epoch ON tle_history(satnum, epoch_ms);

-- ── Maneuvers (replaces data/state/maneuvers.json) ────────────────────────────
CREATE TABLE IF NOT EXISTS maneuvers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  satnum       TEXT    NOT NULL,
  name         TEXT,
  ts           INTEGER NOT NULL,
  type         TEXT,
  delta_a_km   REAL,
  delta_i_deg  REAL,
  delta_raan_deg REAL,
  z_score      REAL,
  dv_est_ms    REAL,
  severity     TEXT,
  detected_at  TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_man_satnum   ON maneuvers(satnum);
CREATE INDEX IF NOT EXISTS idx_man_ts       ON maneuvers(ts);
CREATE INDEX IF NOT EXISTS idx_man_severity ON maneuvers(severity);

-- ── Watchlists (replaces data/state/watchlist.json) ───────────────────────────
CREATE TABLE IF NOT EXISTS watchlists (
  name       TEXT PRIMARY KEY,
  data_json  TEXT NOT NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS watchlist_members (
  watchlist_name TEXT NOT NULL,
  satnum         TEXT NOT NULL,
  PRIMARY KEY (watchlist_name, satnum),
  FOREIGN KEY (watchlist_name) REFERENCES watchlists(name) ON DELETE CASCADE
);

-- ── Sitreps (replaces data/state/sitrep_latest.json + history/) ───────────────
CREATE TABLE IF NOT EXISTS sitreps (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  generated_at TEXT    NOT NULL,
  threat_level TEXT,
  data_json    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sitrep_ts ON sitreps(generated_at);

-- ── Ops log (replaces data/history/ops_history.json) ──────────────────────────
CREATE TABLE IF NOT EXISTS ops_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT,
  message    TEXT,
  meta_json  TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ops_created ON ops_log(created_at);
