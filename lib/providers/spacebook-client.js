'use strict';

/**
 * lib/providers/spacebook-client.js
 * SpaceBook daily TLE snapshot client.
 *
 * SpaceBook (spacebook.com) provides daily TLE sets aggregated from multiple
 * sources.  The public API endpoint does not require authentication.
 *
 * Public API:
 *   fetchAllTLEs()  → Promise<string>  (3LE/2LE text block)
 */

const fetch = require('node-fetch');
const { parseTLEBlock } = require('../spacetrack-utils');

const BASE     = 'https://spacebook.com';
const TIMEOUT  = 60_000;

async function _raw(url, timeoutMs = TIMEOUT) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal:  ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 ORBITAL-OPS/2.0', Accept: '*/*' },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch the SpaceBook bulk TLE API.
 * Returns raw TLE text that can be fed directly to parseTLEBlock().
 */
async function fetchAllTLEs() {
  // SpaceBook exposes a public JSON endpoint for bulk TLE data.
  // The response is an array of {noradId, name, line1, line2, epoch} objects.
  const res = await _raw(`${BASE}/api/entity/tle`);
  if (!res.ok) throw new Error(`SpaceBook HTTP ${res.status}`);

  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('SpaceBook: unexpected response format');

  // Convert to 3LE text for compatibility with parseTLEBlock
  const lines = [];
  for (const sat of data) {
    if (!sat.line1 || !sat.line2) continue;
    const name = (sat.name || `SAT-${sat.noradId || ''}`).trim();
    lines.push(name, sat.line1.trim(), sat.line2.trim());
  }
  return lines.join('\n');
}

module.exports = { fetchAllTLEs };
