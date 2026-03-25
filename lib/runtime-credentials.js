'use strict';

/**
 * lib/runtime-credentials.js
 * Encrypted credential store using AES-256-GCM + scrypt KDF.
 *
 * The encryption key is derived from machine-specific identifiers
 * (hostname, platform, arch, homedir, username).  This means:
 *  - credentials are protected at rest on the same machine
 *  - sharing the file to another machine will not expose the plaintext
 *  - NO passphrase is required — the machine itself is the "password"
 *
 * File location: ~/.config/orbital/credentials.enc
 *
 * Public API (all async via callbacks OR Promises):
 *   store(plainObj)  → Promise<void>
 *   load()           → Promise<Object|null>
 *   clear()          → void (sync)
 *   hasFile()        → bool (sync)
 *   filePath         → string
 */

const crypto = require('crypto');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const CRED_DIR  = path.join(os.homedir(), '.config', 'orbital');
const CRED_FILE = path.join(CRED_DIR, 'credentials.enc');
const SALT      = 'orbital-ops-v1-cred-salt';   // static salt — machine id is the secret
const KEY_LEN   = 32;   // AES-256
const IV_LEN    = 12;   // GCM nonce
const TAG_LEN   = 16;   // GCM tag

// ── Machine-derived key ───────────────────────────────────────────────────────
function _machineSecret() {
  try {
    const u = os.userInfo();
    return [os.hostname(), process.platform, os.arch(), os.homedir(), u.username].join('|');
  } catch (_) {
    return os.hostname() + '|orbital-fallback';
  }
}

function _deriveKey() {
  // scrypt: N=16384, r=8, p=1 — fast enough for startup, hard to brute-force
  return new Promise((resolve, reject) => {
    crypto.scrypt(_machineSecret(), SALT, KEY_LEN, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) reject(err); else resolve(key);
    });
  });
}

// ── Encrypt ───────────────────────────────────────────────────────────────────
async function store(plainObj) {
  const key  = await _deriveKey();
  const iv   = crypto.randomBytes(IV_LEN);
  const ciph = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(plainObj), 'utf8');
  const enc   = Buffer.concat([ciph.update(plain), ciph.final()]);
  const tag   = ciph.getAuthTag();

  // Layout: [IV(12)] [TAG(16)] [CIPHERTEXT(n)]
  const out = Buffer.concat([iv, tag, enc]);
  try {
    fs.mkdirSync(CRED_DIR, { recursive: true });
    fs.writeFileSync(CRED_FILE, out, { mode: 0o600 });
  } catch (e) {
    console.warn('[credentials] Could not write encrypted file:', e.message);
  }
}

// ── Decrypt ───────────────────────────────────────────────────────────────────
async function load() {
  try {
    if (!fs.existsSync(CRED_FILE)) return null;
    const buf  = fs.readFileSync(CRED_FILE);
    if (buf.length < IV_LEN + TAG_LEN + 1) return null;

    const key  = await _deriveKey();
    const iv   = buf.slice(0, IV_LEN);
    const tag  = buf.slice(IV_LEN, IV_LEN + TAG_LEN);
    const enc  = buf.slice(IV_LEN + TAG_LEN);

    const deciph = crypto.createDecipheriv('aes-256-gcm', key, iv);
    deciph.setAuthTag(tag);
    const plain = Buffer.concat([deciph.update(enc), deciph.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch (e) {
    console.warn('[credentials] Could not decrypt credentials:', e.message);
    // Wipe corrupted file so it doesn't block startup every time
    try { fs.unlinkSync(CRED_FILE); } catch (_) {}
    return null;
  }
}

// ── Clear ─────────────────────────────────────────────────────────────────────
function clear() {
  try { fs.unlinkSync(CRED_FILE); } catch (_) {}
}

function hasFile() {
  return fs.existsSync(CRED_FILE);
}

// ── Inject into process.env on startup ───────────────────────────────────────

/**
 * Synchronous credential loader — called early in server.js before any async
 * module is loaded.  Supports two sources (tried in order):
 *  1. Legacy plain-JSON file: ~/.config/orbital/credentials.json
 *     (from the previous implementation — provides backward compatibility)
 *  2. New encrypted file: ~/.config/orbital/credentials.enc
 *     (async — queued here, result applied via loadIntoEnv())
 */
function loadIntoEnvSync() {
  // Legacy plain-JSON support (backward compat)
  const LEGACY_FILE = path.join(CRED_DIR, 'credentials.json');
  try {
    if (fs.existsSync(LEGACY_FILE)) {
      const raw = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'));
      if (raw.SPACETRACK_USER) process.env.SPACETRACK_USER = raw.SPACETRACK_USER;
      if (raw.SPACETRACK_PASS) process.env.SPACETRACK_PASS = raw.SPACETRACK_PASS;
      console.log('[credentials] Loaded from legacy file:', LEGACY_FILE);
      // Migrate to encrypted format and remove legacy file
      if (raw.SPACETRACK_USER && raw.SPACETRACK_PASS) {
        store({ SPACETRACK_USER: raw.SPACETRACK_USER, SPACETRACK_PASS: raw.SPACETRACK_PASS })
          .then(() => {
            try { fs.unlinkSync(LEGACY_FILE); } catch (_) {}
            console.log('[credentials] Migrated to encrypted format');
          })
          .catch(() => {});
      }
      return;
    }
  } catch (_) {}

  // Try encrypted file (async — will apply in background if not already set)
  if (fs.existsSync(CRED_FILE)) {
    loadIntoEnv().catch(() => {});
  }
}

async function loadIntoEnv() {
  try {
    const data = await load();
    if (!data) return;
    if (data.SPACETRACK_USER) process.env.SPACETRACK_USER = data.SPACETRACK_USER;
    if (data.SPACETRACK_PASS) process.env.SPACETRACK_PASS = data.SPACETRACK_PASS;
    console.log('[credentials] SpaceTrack credentials loaded from', CRED_FILE);
  } catch (e) {
    console.warn('[credentials] Could not load credentials:', e.message);
  }
}

module.exports = { store, load, clear, hasFile, loadIntoEnv, loadIntoEnvSync, filePath: CRED_FILE };
