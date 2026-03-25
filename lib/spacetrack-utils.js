'use strict';

/**
 * lib/spacetrack-utils.js
 * Pure utility functions for TLE parsing and HTTP cookie handling.
 * No I/O, no external dependencies beyond Node built-ins.
 */

const satellite = require('satellite.js');

// ── TLE block parser ──────────────────────────────────────────────────────────
/**
 * Parse a multi-line TLE text block (3LE or 2LE format) into an array of
 * satellite objects.  Every satellite in STATE.imagingTLEs has this shape:
 *   { name, satnum, line1, line2, satrec, epochMs }
 */
function parseTLEBlock(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const sats  = [];
  let i = 0;
  while (i < lines.length) {
    let name = '', l1 = '', l2 = '';
    // Name line (optional — not starting with "1 " or "2 ")
    if (!/^[12] /.test(lines[i])) {
      const raw = lines[i].replace(/^0 ?/, '').trim();
      name = (raw && raw !== '0') ? raw : '';
      i++;
    }
    if (i < lines.length && lines[i].startsWith('1 ')) { l1 = lines[i]; i++; }
    if (i < lines.length && lines[i].startsWith('2 ')) { l2 = lines[i]; i++; }
    if (l1.length >= 69 && l2.length >= 69) {
      const sat = parseSingleTLE(name, l1, l2);
      if (sat) sats.push(sat);
    }
  }
  return sats;
}

/**
 * Parse an OMM-JSON array (Space-Track GP endpoint, FORMAT/json) into sat objects.
 * Each OMM entry has NORAD_CAT_ID, OBJECT_NAME, TLE_LINE1, TLE_LINE2, EPOCH.
 */
function parseOMMArray(arr) {
  const sats = [];
  for (const omm of arr) {
    const l1 = omm.TLE_LINE1 || '';
    const l2 = omm.TLE_LINE2 || '';
    if (!l1 || !l2) continue;
    const name = (omm.OBJECT_NAME || '').trim();
    const sat  = parseSingleTLE(name, l1, l2);
    if (sat) sats.push(sat);
  }
  return sats;
}

/**
 * Parse a single TLE pair into a sat object.  Returns null on parse error.
 */
function parseSingleTLE(name, l1, l2) {
  if (!l1 || !l2 || l1.length < 69 || l2.length < 69) return null;
  try {
    const satrec = satellite.twoline2satrec(l1, l2);
    if (satrec.error) return null;
    const satnum = l1.substring(2, 7).trim();
    const epochMs = satrec2epochMs(satrec);
    return {
      name:    name || `SAT-${satnum}`,
      satnum,
      line1:  l1,
      line2:  l2,
      satrec,
      epochMs,
    };
  } catch (_) { return null; }
}

// ── Epoch helper ──────────────────────────────────────────────────────────────
/**
 * Convert a satellite.js satrec to a Unix ms epoch timestamp.
 * Returns null on error.
 */
function satrec2epochMs(satrec) {
  try {
    const yr = satrec.epochyr < 57 ? 2000 + satrec.epochyr : 1900 + satrec.epochyr;
    return Date.UTC(yr, 0, 1) + (satrec.epochdays - 1) * 86_400_000;
  } catch (_) { return null; }
}

/**
 * Age of a TLE in hours from now.  Returns null if epoch unknown.
 */
function tleAgeHours(sat) {
  if (!sat.epochMs) return null;
  return (Date.now() - sat.epochMs) / 3_600_000;
}

// ── Cookie utilities ──────────────────────────────────────────────────────────
/**
 * Extract the first name=value pair from a Set-Cookie header string.
 * e.g.  "sessionid=abc123; Path=/; HttpOnly" → "sessionid=abc123"
 */
function cookiePair(setCookieHeader) {
  return (setCookieHeader || '').split(';')[0].trim();
}

/**
 * Collect all relevant cookies from an array of Set-Cookie header strings.
 * Returns a single Cookie: header value string.
 */
function cookieString(setCookieHeaders) {
  if (!Array.isArray(setCookieHeaders)) {
    setCookieHeaders = setCookieHeaders ? [setCookieHeaders] : [];
  }
  return setCookieHeaders.map(cookiePair).filter(Boolean).join('; ');
}

/**
 * Merge new Set-Cookie headers into an existing cookie jar (Map<name, value>).
 * Returns updated jar Map.
 */
function mergeCookies(jar, setCookieHeaders) {
  if (!Array.isArray(setCookieHeaders)) {
    setCookieHeaders = setCookieHeaders ? [setCookieHeaders] : [];
  }
  for (const hdr of setCookieHeaders) {
    const pair = cookiePair(hdr);
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return jar;
}

/**
 * Serialise a cookie jar Map<name,value> to a Cookie: header string.
 */
function jarToHeader(jar) {
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

// ── CSRF extractor ────────────────────────────────────────────────────────────
/**
 * Extract the CSRF token from Space-Track's /auth/login HTML page.
 * Looks for: <input name="_csrf" value="TOKEN"> or JSON {"_csrf":"TOKEN"}
 */
function extractCSRF(html) {
  // Try JSON (Space-Track sometimes returns a JSON token object)
  try {
    const m = html.match(/"_csrf"\s*:\s*"([^"]+)"/);
    if (m) return m[1];
  } catch (_) {}
  // Try HTML input field
  const m2 = html.match(/name\s*=\s*["']_csrf["'][^>]*value\s*=\s*["']([^"']+)["']/i)
           || html.match(/value\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']_csrf["']/i);
  if (m2) return m2[1];
  return null;
}

// ── Scoring helper ────────────────────────────────────────────────────────────
/**
 * Compute a quality score for a TLE from a given provider.
 * score = weight * 100 + freshness_bonus
 *  freshness_bonus = max(0, 48 - ageHours) — rewards TLEs less than 2 days old
 */
function scoreTLE(sat, providerWeight) {
  const age    = tleAgeHours(sat);
  const fresh  = age !== null ? Math.max(0, 48 - age) : 0;
  return providerWeight * 100 + fresh;
}

module.exports = {
  parseTLEBlock,
  parseOMMArray,
  parseSingleTLE,
  satrec2epochMs,
  tleAgeHours,
  cookiePair,
  cookieString,
  mergeCookies,
  jarToHeader,
  extractCSRF,
  scoreTLE,
};
