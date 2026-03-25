'use strict';

/**
 * lib/providers/mccants-client.js
 * Mike McCants' classified / unidentified TLE archive (inttles.zip).
 *
 * Provides TLEs for classified DoD payloads and unidentified objects that are
 * not published by Space-Track under their standard public catalogue.
 *
 * Source: https://www.prismnet.com/~mmccants/tles/inttles.zip
 *         (or backup mirror: https://celestrak.org/SOCRATES/data/inttles.zip)
 *
 * Public API:
 *   fetchAndParse()  → Promise<string>  (TLE text block from all .tle files in zip)
 */

const fetch  = require('node-fetch');
const AdmZip = require('adm-zip');

const URLS = [
  'https://www.prismnet.com/~mmccants/tles/inttles.zip',
  'https://celestrak.org/SOCRATES/data/inttles.zip',  // backup
];
const TIMEOUT = 60_000;

async function _fetchZip(url) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, {
      signal:  ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 ORBITAL-OPS/2.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.buffer();
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Download inttles.zip, extract all .tle files, concatenate their contents.
 * Returns a single TLE text block suitable for parseTLEBlock().
 */
async function fetchAndParse() {
  let zipBuf = null;
  let lastErr = null;

  for (const url of URLS) {
    try {
      zipBuf = await _fetchZip(url);
      break;
    } catch (e) {
      lastErr = e;
      console.warn(`[mccants] Failed from ${url}: ${e.message}`);
    }
  }

  if (!zipBuf) throw new Error(`McCants: all sources failed — ${lastErr?.message}`);

  const zip    = new AdmZip(zipBuf);
  const parts  = [];

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.toLowerCase();
    // Include .tle, .txt, and files without extension (some TLE archives use these)
    if (!name.endsWith('.tle') && !name.endsWith('.txt') && name.includes('.')) continue;
    try {
      const content = entry.getData().toString('utf8');
      if (content.trim()) parts.push(content);
    } catch (_) {}
  }

  if (!parts.length) throw new Error('McCants: no usable TLE entries found in zip');

  const combined = parts.join('\n');
  console.log(`[mccants] Extracted TLE text from ${parts.length} files in zip`);
  return combined;
}

module.exports = { fetchAndParse };
