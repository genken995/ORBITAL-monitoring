'use strict';
/**
 * backend/db/migrate-json-to-sqlite.js
 * One-shot migration: JSON files → SQLite (data/orbital.db).
 * Run once: node backend/db/migrate-json-to-sqlite.js
 *
 * Migrates:
 *   data/cache/imaging_tles.json      → satellites table
 *   data/tle-history/*.json            → tle_history table
 *   data/state/maneuvers.json          → maneuvers table
 *   data/state/watchlist.json          → watchlists + watchlist_members tables
 */
const path = require('path');
const fs   = require('fs');

const { OrbitalDB } = require('./database');

const DATA_DIR    = path.join(__dirname, '../../data');
const CACHE_DIR   = path.join(DATA_DIR, 'cache');
const STATE_DIR   = path.join(DATA_DIR, 'state');
const HIST_DIR    = path.join(DATA_DIR, 'tle-history');

const satellite = require('satellite.js');

function log(msg) { console.log(`[migrate] ${msg}`); }

async function migrate() {
  const t0 = Date.now();
  const db = new OrbitalDB();

  // ── 1. Satellites from imaging_tles.json ──────────────────────────────────
  const tleCache = path.join(CACHE_DIR, 'imaging_tles.json');
  if (fs.existsSync(tleCache)) {
    log('Reading imaging_tles.json…');
    const raw  = JSON.parse(fs.readFileSync(tleCache, 'utf8'));
    const sats = (raw.sats || []).filter(s => s && s.satnum && s.line1 && s.line2);
    log(`  ${sats.length} satellites found — rebuilding satrecs + upserting…`);

    // Rebuild satrec for each sat so _satToRow can extract orbital elements
    let rebuilt = 0;
    for (const s of sats) {
      if (!s.satrec) {
        try { s.satrec = satellite.twoline2satrec(s.line1, s.line2); rebuilt++; }
        catch (_) {}
      }
    }
    log(`  Rebuilt ${rebuilt} satrecs`);

    const BATCH = 1000;
    for (let i = 0; i < sats.length; i += BATCH) {
      db.upsertSatellites(sats.slice(i, i + BATCH));
      if ((i / BATCH) % 10 === 0) log(`  Satellites: ${Math.min(i + BATCH, sats.length)}/${sats.length}`);
    }
    log(`✓ Satellites done: ${sats.length}`);
  } else {
    log('imaging_tles.json not found — skipping satellites migration');
  }

  // ── 2. TLE history from data/tle-history/*.json ───────────────────────────
  log('Scanning tle-history/ directory…');
  const histFiles = fs.readdirSync(HIST_DIR)
    .filter(f => f.endsWith('.json') && !f.includes('_compiled'));
  log(`  Found ${histFiles.length} rolling history files`);

  const HIST_BATCH = 500;
  let totalHist = 0;
  let batch = [];

  const cutoff90 = Date.now() - 90 * 86_400_000;

  for (let fi = 0; fi < histFiles.length; fi++) {
    const norad = histFiles[fi].replace('.json', '');
    try {
      const entries = JSON.parse(fs.readFileSync(path.join(HIST_DIR, histFiles[fi]), 'utf8'));
      if (!Array.isArray(entries)) continue;
      for (const e of entries) {
        // Only migrate entries within 90-day window
        const epochMs = e.epochMs || e.epoch_ms || 0;
        if (epochMs < cutoff90) continue;
        batch.push({ satnum: norad, entry: e });
        if (batch.length >= HIST_BATCH) {
          db.bulkInsertHistory(batch);
          totalHist += batch.length;
          batch = [];
        }
      }
    } catch (_) {}
    if (fi % 2000 === 0 && fi > 0) log(`  History files: ${fi}/${histFiles.length} (${totalHist} rows inserted)`);
  }
  if (batch.length > 0) {
    db.bulkInsertHistory(batch);
    totalHist += batch.length;
  }
  log(`✓ TLE history done: ${totalHist} rows from ${histFiles.length} files`);

  // ── 3. Maneuvers from data/state/maneuvers.json ───────────────────────────
  const manFile = path.join(STATE_DIR, 'maneuvers.json');
  if (fs.existsSync(manFile)) {
    log('Reading maneuvers.json…');
    const raw  = JSON.parse(fs.readFileSync(manFile, 'utf8'));
    const mans = Array.isArray(raw.maneuvers) ? raw.maneuvers : [];
    log(`  ${mans.length} maneuvers found`);
    let inserted = 0;
    for (const m of mans) {
      try { db.insertManeuver(m); inserted++; } catch (_) {}
    }
    log(`✓ Maneuvers done: ${inserted}/${mans.length}`);
  } else {
    log('maneuvers.json not found — skipping');
  }

  // ── 4. Watchlists from data/state/watchlist.json ──────────────────────────
  const wlFile = path.join(STATE_DIR, 'watchlist.json');
  if (fs.existsSync(wlFile)) {
    log('Reading watchlist.json…');
    const raw = JSON.parse(fs.readFileSync(wlFile, 'utf8'));
    const wls = Array.isArray(raw.watchlists) ? raw.watchlists : (Array.isArray(raw) ? raw : []);
    log(`  ${wls.length} watchlists found`);
    if (wls.length > 0) db.saveWatchlists(wls);
    log(`✓ Watchlists done: ${wls.length}`);
  } else {
    log('watchlist.json not found — skipping');
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  const stats = db.getStats();
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  log(`\nMigration complete in ${elapsed}s`);
  log(`DB stats: satellites=${stats.satellites}, historyRows=${stats.historyRows}, maneuvers=${stats.maneuvers}, dbSizeMB=${stats.dbSizeMB}`);

  db.close();
}

migrate().catch(e => { console.error('[migrate] Fatal:', e); process.exit(1); });
