'use strict';

/**
 * backend/11-confidence.js
 * Operational confidence score engine — grades A-F based on
 * data freshness, provider health, and satellite coverage quality.
 */
module.exports = function initConfidence(app) {

  function ageMs(name) {
    const p = STATE.providers?.[name];
    if (!p?.lastSuccess) return null;
    return Date.now() - new Date(p.lastSuccess).getTime();
  }

  // Weights for each block (must sum to 1.0)
  const W = {
    overflight:   0.32,
    launches:     0.25,
    conjunctions: 0.23,
    providers:    0.20,
  };

  // ─── Block scorers (0–100) ────────────────────────────────────────────────

  function scoreOverflight() {
    let s = 0;
    const sats = STATE.overhead?.sats?.length || 0;
    const age  = ageMs('celestrak');

    // Coverage quality: how many sats overhead
    if (sats > 200)     s += 40;
    else if (sats > 50) s += 30;
    else if (sats > 10) s += 20;
    else if (sats > 0)  s += 10;

    // Data freshness
    if (age != null) {
      if (age < 2 * 60_000)        s += 60;
      else if (age < 30 * 60_000)  s += 45;
      else if (age < 4 * 3600_000) s += 25;
      else if (age < 24 * 3600_000)s += 10;
    }
    return Math.min(100, s);
  }

  function scoreLaunches() {
    let s = 0;
    const launches = STATE.launches || {};
    const upcoming = launches.upcoming?.length || 0;
    const prov = STATE.providers?.ll2 || {};
    const age  = ageMs('ll2');

    if (prov.status === 'ok')        s += 30;
    else if (prov.status === 'warn') s += 15;

    // Data freshness
    if (age != null) {
      if (age < 30 * 60_000)        s += 40;
      else if (age < 3 * 3600_000)  s += 25;
      else if (age < 24 * 3600_000) s += 10;
    }

    // Launch count
    if (upcoming > 5)      s += 30;
    else if (upcoming > 1) s += 20;
    else if (upcoming > 0) s += 10;

    return Math.min(100, s);
  }

  function scoreConjunctions() {
    let s = 0;
    const conj = STATE.conjunctions || {};
    const prov = STATE.providers?.spacetrack || {};
    const age  = ageMs('spacetrack');

    if (prov.status === 'ok')        s += 35;
    else if (prov.status === 'warn') s += 15;

    // Data freshness
    if (age != null) {
      if (age < 3_600_000)           s += 40;
      else if (age < 12 * 3600_000)  s += 25;
      else if (age < 48 * 3600_000)  s += 10;
    }

    // CDM events present
    const evts = conj.alerts?.length || 0;
    if (evts > 0) s += 25;
    else if (conj.error) s -= 10;

    return Math.min(100, Math.max(0, s));
  }

  function scoreProviders() {
    let s = 0;
    const keys = ['celestrak', 'noaa', 'll2', 'spacetrack'];
    let maxPts = 25 * keys.length;
    for (const k of keys) {
      const p = STATE.providers?.[k] || {};
      if      (p.status === 'ok')   s += 25;
      else if (p.status === 'warn') s += 12;
      // error = 0
    }
    return Math.min(100, Math.round(s / maxPts * 100));
  }

  // ─── Overall score ────────────────────────────────────────────────────────

  function computeConfidence() {
    const blocks = {
      overflight:   scoreOverflight(),
      launches:     scoreLaunches(),
      conjunctions: scoreConjunctions(),
      providers:    scoreProviders(),
    };

    const weighted = Object.entries(blocks).reduce((sum, [k, v]) => sum + v * W[k], 0);
    const score = Math.round(weighted);

    let grade;
    if (score >= 85) grade = 'A';
    else if (score >= 70) grade = 'B';
    else if (score >= 55) grade = 'C';
    else if (score >= 40) grade = 'D';
    else grade = 'F';

    return { score, grade, blocks, weights: W, timestamp: new Date().toISOString() };
  }

  // ─── Route ───────────────────────────────────────────────────────────────
  app.get('/api/confidence', (req, res) => {
    res.json(computeConfidence());
  });

  global.getConfidence = computeConfidence;

  console.log('[confidence] Confidence scoring engine ready');
};
