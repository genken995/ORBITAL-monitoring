'use strict';
/**
 * backend/services/confidence.service.js
 * Operational confidence score engine — grades A-F based on
 * data freshness, provider health, and satellite coverage quality.
 */

// Weights for each block (must sum to 1.0)
const W = {
  overflight:   0.32,
  launches:     0.25,
  conjunctions: 0.23,
  providers:    0.20,
};

class ConfidenceService {
  constructor(ctx) {
    this.ctx = ctx;
  }

  _ageMs(name) {
    const p = this.ctx.state.providers?.[name];
    if (!p?.lastSuccess) return null;
    return Date.now() - new Date(p.lastSuccess).getTime();
  }

  _scoreOverflight() {
    let s = 0;
    const sats = this.ctx.state.overhead?.sats?.length || 0;
    const age  = this._ageMs('celestrak');

    if (sats > 200)     s += 40;
    else if (sats > 50) s += 30;
    else if (sats > 10) s += 20;
    else if (sats > 0)  s += 10;

    if (age != null) {
      if (age < 2 * 60_000)        s += 60;
      else if (age < 30 * 60_000)  s += 45;
      else if (age < 4 * 3600_000) s += 25;
      else if (age < 24 * 3600_000)s += 10;
    }
    return Math.min(100, s);
  }

  _scoreLaunches() {
    let s = 0;
    const launches = this.ctx.state.launches || {};
    const upcoming = launches.upcoming?.length || 0;
    const prov = this.ctx.state.providers?.ll2 || {};
    const age  = this._ageMs('ll2');

    if (prov.status === 'ok')        s += 30;
    else if (prov.status === 'warn') s += 15;

    if (age != null) {
      if (age < 30 * 60_000)        s += 40;
      else if (age < 3 * 3600_000)  s += 25;
      else if (age < 24 * 3600_000) s += 10;
    }

    if (upcoming > 5)      s += 30;
    else if (upcoming > 1) s += 20;
    else if (upcoming > 0) s += 10;

    return Math.min(100, s);
  }

  _scoreConjunctions() {
    let s = 0;
    const conj = this.ctx.state.conjunctions || {};
    const prov = this.ctx.state.providers?.spacetrack || {};
    const age  = this._ageMs('spacetrack');

    if (prov.status === 'ok')        s += 35;
    else if (prov.status === 'warn') s += 15;

    if (age != null) {
      if (age < 3_600_000)           s += 40;
      else if (age < 12 * 3600_000)  s += 25;
      else if (age < 48 * 3600_000)  s += 10;
    }

    const evts = conj.alerts?.length || 0;
    if (evts > 0) s += 25;
    else if (conj.error) s -= 10;

    return Math.min(100, Math.max(0, s));
  }

  _scoreProviders() {
    let s = 0;
    const keys = ['celestrak', 'noaa', 'll2', 'spacetrack'];
    const maxPts = 25 * keys.length;
    for (const k of keys) {
      const p = this.ctx.state.providers?.[k] || {};
      if      (p.status === 'ok')   s += 25;
      else if (p.status === 'warn') s += 12;
    }
    return Math.min(100, Math.round(s / maxPts * 100));
  }

  computeConfidence() {
    const blocks = {
      overflight:   this._scoreOverflight(),
      launches:     this._scoreLaunches(),
      conjunctions: this._scoreConjunctions(),
      providers:    this._scoreProviders(),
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
}

module.exports = { ConfidenceService };
