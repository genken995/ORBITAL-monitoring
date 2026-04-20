'use strict';
/**
 * backend/db/database.js
 * OrbitalDB — SQLite access layer via better-sqlite3.
 * Single file: data/orbital.db (WAL mode, indexed queries <1ms).
 */
const path    = require('path');
const fs      = require('fs');
const Database = require('better-sqlite3');

const DB_PATH     = path.join(__dirname, '../../data/orbital.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

class OrbitalDB {
  constructor() {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    this.db = new Database(DB_PATH);
    this._applySchema();
    this._prepare();
    console.log('[db] SQLite opened:', DB_PATH);
  }

  _applySchema() {
    const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
    this.db.exec(sql);
  }

  // ── Pre-compiled statements ───────────────────────────────────────────────────
  _prepare() {
    const d = this.db;

    // Satellites
    this._stmts = {
      upsertSat: d.prepare(`
        INSERT INTO satellites
          (satnum, name, line1, line2, epoch_ms, sma, ecc, inc, raan, argp,
           mean_motion, mean_anomaly, bstar, object_type, country, sensor_type,
           user_class, ucs_purpose, ucs_detailed, operator, is_manoeuvrable,
           threat_cap, threat_org, resolution_m, source, updated_at)
        VALUES
          (@satnum, @name, @line1, @line2, @epoch_ms, @sma, @ecc, @inc, @raan, @argp,
           @mean_motion, @mean_anomaly, @bstar, @object_type, @country, @sensor_type,
           @user_class, @ucs_purpose, @ucs_detailed, @operator, @is_manoeuvrable,
           @threat_cap, @threat_org, @resolution_m, @source, @updated_at)
        ON CONFLICT(satnum) DO UPDATE SET
          name         = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.name         ELSE satellites.name         END,
          line1        = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.line1        ELSE satellites.line1        END,
          line2        = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.line2        ELSE satellites.line2        END,
          epoch_ms     = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.epoch_ms     ELSE satellites.epoch_ms     END,
          sma          = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.sma          ELSE satellites.sma          END,
          ecc          = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.ecc          ELSE satellites.ecc          END,
          inc          = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.inc          ELSE satellites.inc          END,
          raan         = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.raan         ELSE satellites.raan         END,
          argp         = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.argp         ELSE satellites.argp         END,
          mean_motion  = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.mean_motion  ELSE satellites.mean_motion  END,
          mean_anomaly = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.mean_anomaly ELSE satellites.mean_anomaly END,
          bstar        = CASE WHEN excluded.epoch_ms > satellites.epoch_ms THEN excluded.bstar        ELSE satellites.bstar        END,
          object_type  = COALESCE(excluded.object_type,  satellites.object_type),
          country      = COALESCE(excluded.country,      satellites.country),
          sensor_type  = COALESCE(excluded.sensor_type,  satellites.sensor_type),
          user_class   = COALESCE(excluded.user_class,   satellites.user_class),
          ucs_purpose  = COALESCE(excluded.ucs_purpose,  satellites.ucs_purpose),
          ucs_detailed = COALESCE(excluded.ucs_detailed, satellites.ucs_detailed),
          operator     = COALESCE(excluded.operator,     satellites.operator),
          is_manoeuvrable = excluded.is_manoeuvrable,
          threat_cap   = COALESCE(excluded.threat_cap,   satellites.threat_cap),
          threat_org   = COALESCE(excluded.threat_org,   satellites.threat_org),
          resolution_m = COALESCE(excluded.resolution_m, satellites.resolution_m),
          source       = COALESCE(excluded.source,       satellites.source),
          updated_at   = excluded.updated_at
      `),

      getAllSats: d.prepare(`SELECT * FROM satellites ORDER BY satnum`),

      searchSatsPrefix: d.prepare(`
        SELECT satnum, name FROM satellites
        WHERE name LIKE ? ESCAPE '\\'
        ORDER BY
          CASE WHEN name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
          name
        LIMIT ?
      `),

      searchSatsByNorad: d.prepare(`SELECT satnum, name FROM satellites WHERE satnum = ?`),

      // TLE History
      insertHistory: d.prepare(`
        INSERT OR IGNORE INTO tle_history
          (satnum, epoch_ms, sma, ecc, inc, raan, argp, mean_motion, mean_anomaly, line1, line2)
        VALUES
          (@satnum, @epoch_ms, @sma, @ecc, @inc, @raan, @argp, @mean_motion, @mean_anomaly, @line1, @line2)
      `),

      getRollingHistory: d.prepare(`
        SELECT epoch_ms, sma, ecc, inc, raan, argp, mean_motion, mean_anomaly, line1, line2
        FROM tle_history
        WHERE satnum = ? AND epoch_ms > ?
        ORDER BY epoch_ms ASC
      `),

      hasRollingData: d.prepare(`
        SELECT 1 FROM tle_history WHERE satnum = ? AND epoch_ms > ? LIMIT 1
      `),

      pruneHistory: d.prepare(`DELETE FROM tle_history WHERE epoch_ms < ?`),

      // Maneuvers
      insertManeuver: d.prepare(`
        INSERT INTO maneuvers
          (satnum, name, ts, type, delta_a_km, delta_i_deg, delta_raan_deg, z_score, dv_est_ms, severity)
        VALUES
          (@satnum, @name, @ts, @type, @delta_a_km, @delta_i_deg, @delta_raan_deg, @z_score, @dv_est_ms, @severity)
      `),

      checkDupManeuver: d.prepare(`
        SELECT 1 FROM maneuvers WHERE satnum = ? AND ABS(ts - ?) < ? LIMIT 1
      `),

      getManeuvers: d.prepare(`
        SELECT * FROM maneuvers ORDER BY ts DESC LIMIT ?
      `),

      getManeuversForNorad: d.prepare(`
        SELECT * FROM maneuvers WHERE satnum = ? ORDER BY ts DESC
      `),

      getManeuverStats: d.prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN ts > ? THEN 1 ELSE 0 END) AS last24h,
          SUM(CASE WHEN ts > ? THEN 1 ELSE 0 END) AS last7d,
          SUM(CASE WHEN severity = 'HIGH'   THEN 1 ELSE 0 END) AS high,
          SUM(CASE WHEN severity = 'MEDIUM' THEN 1 ELSE 0 END) AS medium,
          SUM(CASE WHEN severity = 'LOW'    THEN 1 ELSE 0 END) AS low
        FROM maneuvers
      `),

      pruneManeuvers: d.prepare(`DELETE FROM maneuvers WHERE ts < ?`),

      // Watchlists
      upsertWatchlist: d.prepare(`
        INSERT OR REPLACE INTO watchlists (name, data_json, updated_at)
        VALUES (@name, @data_json, @updated_at)
      `),

      deleteWatchlist: d.prepare(`DELETE FROM watchlists WHERE name = ?`),

      getWatchlists: d.prepare(`SELECT name, data_json FROM watchlists ORDER BY name`),

      clearWatchlistMembers: d.prepare(`DELETE FROM watchlist_members WHERE watchlist_name = ?`),

      insertWatchlistMember: d.prepare(`
        INSERT OR IGNORE INTO watchlist_members (watchlist_name, satnum) VALUES (?, ?)
      `),

      // Sitreps
      insertSitrep: d.prepare(`
        INSERT INTO sitreps (generated_at, threat_level, data_json) VALUES (@generated_at, @threat_level, @data_json)
      `),

      getLatestSitrep: d.prepare(`SELECT data_json FROM sitreps ORDER BY generated_at DESC LIMIT 1`),

      getSitrepArchive: d.prepare(`
        SELECT id, generated_at, threat_level FROM sitreps ORDER BY generated_at DESC LIMIT 30
      `),

      getSitrepById: d.prepare(`SELECT data_json FROM sitreps WHERE id = ?`),

      pruneSitreps: d.prepare(`
        DELETE FROM sitreps WHERE id NOT IN (SELECT id FROM sitreps ORDER BY generated_at DESC LIMIT 30)
      `),

      // Ops log
      insertOps: d.prepare(`
        INSERT INTO ops_log (type, message, meta_json, created_at) VALUES (@type, @message, @meta_json, @created_at)
      `),

      getOpsLog: d.prepare(`SELECT id, type, message, meta_json, created_at FROM ops_log ORDER BY created_at DESC LIMIT ?`),

      pruneOpsLog: d.prepare(`
        DELETE FROM ops_log WHERE id NOT IN (SELECT id FROM ops_log ORDER BY created_at DESC LIMIT 2000)
      `),
    };

    // Bulk transaction wrappers
    this._bulkUpsertSats   = this.db.transaction((sats) => { for (const s of sats) this._stmts.upsertSat.run(s); });
    this._bulkInsertHist   = this.db.transaction((rows) => { for (const r of rows) this._stmts.insertHistory.run(r); });
    this._txSaveWatchlists = this.db.transaction((wls) => {
      for (const wl of wls) {
        this._stmts.upsertWatchlist.run({ name: wl.name, data_json: JSON.stringify(wl), updated_at: new Date().toISOString() });
        this._stmts.clearWatchlistMembers.run(wl.name);
        for (const sn of wl.satellites || []) this._stmts.insertWatchlistMember.run(wl.name, String(sn));
      }
    });
  }

  // ── Satellites ────────────────────────────────────────────────────────────────

  /** Map a service sat object to DB row (strips non-column fields) */
  _satToRow(s) {
    const sr = s.satrec;
    const MU = 398600.4418;
    let sma = null, ecc = null, inc = null, raan = null, argp = null, mean_motion = null, mean_anomaly = null, bstar = null;
    if (sr) {
      mean_motion  = sr.no       != null ? +sr.no.toFixed(8)                      : null;
      ecc          = sr.ecco     != null ? +sr.ecco.toFixed(7)                     : null;
      inc          = sr.inclo    != null ? +(sr.inclo    * 180 / Math.PI).toFixed(4) : null;
      raan         = sr.nodeo    != null ? +(sr.nodeo    * 180 / Math.PI).toFixed(4) : null;
      argp         = sr.argpo    != null ? +(sr.argpo    * 180 / Math.PI).toFixed(4) : null;
      mean_anomaly = sr.mo       != null ? +(sr.mo       * 180 / Math.PI).toFixed(4) : null;
      bstar        = sr.bstar    != null ? sr.bstar                                  : null;
      if (mean_motion && mean_motion > 0) {
        const n = mean_motion / 60;  // rad/s
        sma = +Math.cbrt(MU / (n * n)).toFixed(3);
      }
    }
    return {
      satnum:       String(s.satnum || ''),
      name:         s.name         || '',
      line1:        s.line1        || null,
      line2:        s.line2        || null,
      epoch_ms:     s.epochMs      || null,
      sma,   ecc,   inc,   raan,   argp,
      mean_motion,  mean_anomaly,  bstar,
      object_type:  s.objectType   || null,
      country:      s.country      || null,
      sensor_type:  s.sensorType   || null,
      user_class:   s.userClass    || null,
      ucs_purpose:  s.ucsPurpose   || null,
      ucs_detailed: s.ucsDetailed  || null,
      operator:     s.operator     || null,
      is_manoeuvrable: s.isManoeuvrable != null ? (s.isManoeuvrable ? 1 : 0) : 1,
      threat_cap:   s._threatCap   != null ? s._threatCap : null,
      threat_org:   s._threatOrg   != null ? s._threatOrg : null,
      resolution_m: s.resolution_m != null ? s.resolution_m : null,
      source:       s.source       || null,
      updated_at:   new Date().toISOString(),
    };
  }

  /** Bulk upsert satellites — keeps newer epoch wins */
  upsertSatellites(sats) {
    if (!sats || sats.length === 0) return;
    const rows = sats.map(s => this._satToRow(s));
    this._bulkUpsertSats(rows);
  }

  /** Load all satellites as plain objects (satrec rebuilt by service) */
  getAllSatellites() {
    return this._stmts.getAllSats.all().map(row => ({
      satnum:       row.satnum,
      name:         row.name,
      line1:        row.line1,
      line2:        row.line2,
      epochMs:      row.epoch_ms,
      objectType:   row.object_type,
      country:      row.country,
      sensorType:   row.sensor_type,
      userClass:    row.user_class,
      ucsPurpose:   row.ucs_purpose,
      ucsDetailed:  row.ucs_detailed,
      operator:     row.operator,
      isManoeuvrable: row.is_manoeuvrable === 1,
      _threatCap:   row.threat_cap,
      _threatOrg:   row.threat_org,
      resolution_m: row.resolution_m,
      source:       row.source,
      satrec:       null,  // rebuilt lazily by tles.service
    }));
  }

  /**
   * Search satellites by NORAD or name.
   * Returns [{ satnum, name }, ...] — at most `limit` results.
   * Priority: NORAD exact → name prefix → name contains.
   */
  searchSatellites(q, limit = 20) {
    const query = (q || '').trim();
    if (!query) return [];
    const out = [];
    const seen = new Set();
    // 1. NORAD exact
    if (/^\d+$/.test(query)) {
      const row = this._stmts.searchSatsByNorad.get(query);
      if (row) { out.push(row); seen.add(row.satnum); }
    }
    // 2. Name prefix + contains via one LIKE query with ORDER BY prefix-first
    const likeContains = `%${query.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
    const likePrefix   = `${query.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
    const rows = this._stmts.searchSatsPrefix.all(likeContains, likePrefix, limit + 10);
    for (const r of rows) {
      if (!seen.has(r.satnum)) { out.push(r); seen.add(r.satnum); if (out.length >= limit) break; }
    }
    return out.slice(0, limit);
  }

  // ── TLE History ───────────────────────────────────────────────────────────────

  /** Convert service entry (camelCase) to DB row */
  _histToRow(satnum, entry) {
    return {
      satnum:       String(satnum),
      epoch_ms:     entry.epochMs      || entry.epoch_ms || 0,
      sma:          entry.sma          != null ? entry.sma          : null,
      ecc:          entry.ecc          != null ? entry.ecc          : null,
      inc:          entry.inc          != null ? entry.inc          : null,
      raan:         entry.raan         != null ? entry.raan         : null,
      argp:         entry.argp         != null ? entry.argp         : null,
      mean_motion:  entry.meanMotion   != null ? entry.meanMotion   : (entry.mean_motion  != null ? entry.mean_motion  : null),
      mean_anomaly: entry.meanAnomaly  != null ? entry.meanAnomaly  : (entry.mean_anomaly != null ? entry.mean_anomaly : null),
      line1:        entry.line1        || null,
      line2:        entry.line2        || null,
    };
  }

  /** Convert DB row back to service entry (camelCase) */
  _rowToHistEntry(row) {
    return {
      epochMs:    row.epoch_ms,
      sma:        row.sma,
      ecc:        row.ecc,
      inc:        row.inc,
      raan:       row.raan,
      argp:       row.argp,
      meanMotion: row.mean_motion,
      meanAnomaly: row.mean_anomaly,
      line1:      row.line1,
      line2:      row.line2,
    };
  }

  /**
   * Bulk insert history entries — used by tle-history pushBatch().
   * `items` is array of { satnum, entry } where entry is the camelCase format.
   */
  bulkInsertHistory(items) {
    if (!items || items.length === 0) return;
    const rows = items.map(({ satnum, entry }) => this._histToRow(satnum, entry));
    this._bulkInsertHist(rows);
  }

  /**
   * Returns rolling history for one satellite within `days` days.
   * Returns array of camelCase entries sorted by epochMs ASC.
   */
  getRollingHistory(satnum, days = 90) {
    const cutoffMs = Date.now() - days * 86_400_000;
    const rows = this._stmts.getRollingHistory.all(String(satnum), cutoffMs);
    return rows.map(r => this._rowToHistEntry(r));
  }

  /** Returns true if there is at least one rolling-window entry for the satellite */
  hasRollingData(satnum) {
    const cutoffMs = Date.now() - 90 * 86_400_000;
    return !!this._stmts.hasRollingData.get(String(satnum), cutoffMs);
  }

  // ── Maneuvers ─────────────────────────────────────────────────────────────────

  /** Returns true if a maneuver for satnum within `windowMs` of `ts` already exists */
  isDuplicateManeuver(satnum, tsMs, windowMs = 3_600_000) {
    return !!this._stmts.checkDupManeuver.get(String(satnum), tsMs, windowMs);
  }

  /**
   * Persist one maneuver. Maps service object fields to DB columns.
   * Returns the inserted row's id.
   */
  insertManeuver(m) {
    const ts = m.ts ? new Date(m.ts).getTime() : Date.now();
    const info = this._stmts.insertManeuver.run({
      satnum:        String(m.norad || m.satnum || ''),
      name:          m.name        || null,
      ts,
      type:          m.type        || null,
      delta_a_km:    m.deltaA_km   != null ? m.deltaA_km   : null,
      delta_i_deg:   m.deltaI_deg  != null ? m.deltaI_deg  : null,
      delta_raan_deg: m.deltaRaan_deg != null ? m.deltaRaan_deg : null,
      z_score:       m.zScore      != null ? m.zScore      : null,
      dv_est_ms:     m.dvEst_ms    != null ? m.dvEst_ms    : null,
      severity:      m.severity    || null,
    });
    return info.lastInsertRowid;
  }

  /** Returns recent maneuvers as service objects (camelCase), newest first */
  getManeuvers(limit = 200) {
    return this._stmts.getManeuvers.all(limit).map(r => this._rowToManeuver(r));
  }

  getManeuversForNorad(satnum) {
    return this._stmts.getManeuversForNorad.all(String(satnum)).map(r => this._rowToManeuver(r));
  }

  getManeuverStats() {
    const now = Date.now();
    const row = this._stmts.getManeuverStats.get(now - 86_400_000, now - 7 * 86_400_000);
    return {
      total:  row.total || 0,
      last24h: row.last24h || 0,
      last7d:  row.last7d  || 0,
      bySeverity: { HIGH: row.high || 0, MEDIUM: row.medium || 0, LOW: row.low || 0 },
    };
  }

  _rowToManeuver(r) {
    return {
      norad:        r.satnum,
      name:         r.name,
      ts:           new Date(r.ts).toISOString(),
      type:         r.type,
      deltaA_km:    r.delta_a_km,
      deltaI_deg:   r.delta_i_deg,
      deltaRaan_deg: r.delta_raan_deg,
      zScore:       r.z_score,
      dvEst_ms:     r.dv_est_ms,
      severity:     r.severity,
      detectedAt:   r.detected_at,
      _id:          r.id,
    };
  }

  // ── Watchlists ────────────────────────────────────────────────────────────────

  /** Returns all watchlists as parsed JS objects */
  getWatchlists() {
    return this._stmts.getWatchlists.all().map(r => JSON.parse(r.data_json));
  }

  /** Bulk-replace all watchlists (transactional) */
  saveWatchlists(watchlists) {
    this._txSaveWatchlists(watchlists);
  }

  // ── Sitreps ──────────────────────────────────────────────────────────────────

  saveSitrep(sitrep) {
    this._stmts.insertSitrep.run({
      generated_at: sitrep.generatedAt || new Date().toISOString(),
      threat_level: sitrep.threatLevel || null,
      data_json:    JSON.stringify(sitrep),
    });
    // Prune old entries (keep 30 most recent)
    this._stmts.pruneSitreps.run();
  }

  getLatestSitrep() {
    const row = this._stmts.getLatestSitrep.get();
    return row ? JSON.parse(row.data_json) : null;
  }

  getSitrepArchive() {
    return this._stmts.getSitrepArchive.all();
  }

  getSitrepById(id) {
    const row = this._stmts.getSitrepById.get(id);
    return row ? JSON.parse(row.data_json) : null;
  }

  // ── Ops log ───────────────────────────────────────────────────────────────────

  logOps(type, message, meta = {}) {
    this._stmts.insertOps.run({
      type,
      message,
      meta_json:  Object.keys(meta).length ? JSON.stringify(meta) : null,
      created_at: new Date().toISOString(),
    });
    // Trim log (run rarely — only when needed)
    if (Math.random() < 0.01) this._stmts.pruneOpsLog.run();
  }

  getOpsLog(limit = 200) {
    return this._stmts.getOpsLog.all(limit).map(r => ({
      id:        r.id,
      type:      r.type,
      message:   r.message,
      ts:        r.created_at,
      ...(r.meta_json ? JSON.parse(r.meta_json) : {}),
    }));
  }

  // ── Stats ──────────────────────────────────────────────────────────────────────

  getStats() {
    const satCount  = this.db.prepare('SELECT COUNT(*) AS n FROM satellites').get().n;
    const histCount = this.db.prepare('SELECT COUNT(*) AS n FROM tle_history').get().n;
    const manCount  = this.db.prepare('SELECT COUNT(*) AS n FROM maneuvers').get().n;
    const opsCount  = this.db.prepare('SELECT COUNT(*) AS n FROM ops_log').get().n;
    const sitrepCount = this.db.prepare('SELECT COUNT(*) AS n FROM sitreps').get().n;
    let sizeMB = null;
    try {
      const stat = require('fs').statSync(DB_PATH);
      sizeMB = +(stat.size / (1024 * 1024)).toFixed(1);
    } catch (_) {}
    return { satellites: satCount, historyRows: histCount, maneuvers: manCount, opsLogEntries: opsCount, sitreps: sitrepCount, dbSizeMB: sizeMB };
  }

  // ── Maintenance ───────────────────────────────────────────────────────────────

  pruneHistory(days = 90) {
    const cutoff = Date.now() - days * 86_400_000;
    const info = this._stmts.pruneHistory.run(cutoff);
    if (info.changes > 0) console.log(`[db] Pruned ${info.changes} history rows older than ${days} days`);
  }

  pruneManeuvers(days = 30) {
    const cutoff = Date.now() - days * 86_400_000;
    const info = this._stmts.pruneManeuvers.run(cutoff);
    if (info.changes > 0) console.log(`[db] Pruned ${info.changes} maneuvers older than ${days} days`);
  }

  vacuum() {
    this.db.exec('VACUUM');
    console.log('[db] VACUUM complete');
  }

  close() {
    this.db.close();
  }
}

module.exports = { OrbitalDB };
