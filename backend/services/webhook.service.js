'use strict';
/**
 * backend/services/webhook.service.js
 *
 * C2 Webhook delivery — push ORBITAL events to external HTTP endpoints.
 *
 * Each configured webhook specifies:
 *   url      — HTTP/HTTPS endpoint
 *   events   — array of event types to deliver, or ['*'] for all
 *   secret   — optional HMAC-SHA256 signing secret
 *   enabled  — pause without deleting
 *
 * Supported event types (matches SSE event names):
 *   maneuver           maneuver_alert        fragmentation
 *   sitrep             screening_alert       constellation_health
 *   conjunction_alert  rpo_scan              provider_error
 *
 * Delivery mechanism:
 *   POST  application/json  { event, timestamp, data }
 *   Header X-ORBITAL-Signature: sha256=<hex>   (when secret set)
 *   Header X-ORBITAL-Event: <eventType>
 *   Timeout: 10 s — 3 retries with 2 s, 4 s, 8 s back-off
 *
 * Integration: init() subscribes to ctx.eventBus (EventEmitter) so every
 * broadcastSSE call is evaluated for webhook delivery.  Webhooks are passive
 * observers — they cannot block or corrupt the SSE stream.
 *
 * Persisted to data/state/webhooks.json.
 *
 * API (mounted by webhook.routes.js):
 *   GET    /api/webhooks
 *   POST   /api/webhooks
 *   PUT    /api/webhooks/:id
 *   DELETE /api/webhooks/:id
 *   POST   /api/webhooks/:id/test     → send a test ping
 *   GET    /api/webhooks/:id/log      → last N delivery results
 */

const path    = require('path');
const fs      = require('fs');
const https   = require('https');
const http    = require('http');
const { createHmac } = require('crypto');

const DELIVERY_TIMEOUT_MS = 10_000;
const MAX_RETRIES         = 3;
const RETRY_BASE_MS       = 2_000;    // 2 s, 4 s, 8 s
const MAX_LOG_PER_WH      = 50;       // keep last 50 delivery results per webhook

// Events automatically delivered when broadcast via ctx.broadcastSSE
const AUTO_DELIVER_EVENTS = new Set([
  'maneuver', 'maneuver_alert', 'fragmentation', 'sitrep',
  'screening_alert', 'constellation_health', 'conjunction_alert',
]);

class WebhookService {
  constructor(ctx) {
    this.ctx      = ctx;
    this.FILE     = path.join(ctx.DATA_PATHS.state, 'webhooks.json');
    this.webhooks = [];
    this._queue   = [];       // { wh, eventType, data, attempts, nextAttemptMs }
    this._timer   = null;
    this._logs    = new Map();  // wh.id → DeliveryResult[]
  }

  // ── Init — subscribe to ctx.eventBus as a passive observer ──────────────────
  // Uses the EventEmitter bus injected by context.js so that webhook delivery
  // cannot block or corrupt SSE broadcasts.  broadcastSSE is left untouched.
  init() {
    this._load();

    for (const event of AUTO_DELIVER_EVENTS) {
      this.ctx.eventBus.on(event, (data) => {
        this.trigger(event, data);
      });
    }

    console.log(`[webhook] C2 webhook service ready (${this.webhooks.length} configured)`);
  }

  // ── CRUD ──────────────────────────────────────────────────────────────────────
  getAll() { return this.webhooks; }

  get(id) {
    return this.webhooks.find(w => w.id === id) || null;
  }

  create(data) {
    const url = String(data?.url || '').trim();
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      throw new Error('url must start with http:// or https://');
    }
    const events = Array.isArray(data.events) && data.events.length > 0
      ? data.events
      : ['maneuver', 'fragmentation', 'sitrep'];

    const wh = {
      id:             `wh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      url,
      events,
      secret:         data.secret || null,
      enabled:        data.enabled !== false,
      description:    data.description || '',
      createdAt:      new Date().toISOString(),
      lastDeliveryAt: null,
      lastStatus:     null,
    };
    this.webhooks.push(wh);
    this._save();
    this.ctx.pushOpsEvent('webhook', `Webhook créé : ${url} [${events.join(',')}]`);
    return wh;
  }

  update(id, data) {
    const wh = this.get(id);
    if (!wh) throw new Error(`Webhook "${id}" not found`);
    if (data.url        !== undefined) wh.url         = data.url;
    if (data.events     !== undefined) wh.events      = data.events;
    if (data.secret     !== undefined) wh.secret      = data.secret || null;
    if (data.enabled    !== undefined) wh.enabled     = !!data.enabled;
    if (data.description!== undefined) wh.description = data.description || '';
    this._save();
    return wh;
  }

  delete(id) {
    const before = this.webhooks.length;
    this.webhooks = this.webhooks.filter(w => w.id !== id);
    if (this.webhooks.length === before) throw new Error(`Webhook "${id}" not found`);
    this._logs.delete(id);
    this._save();
  }

  // ── Delivery ──────────────────────────────────────────────────────────────────
  // Called manually or automatically via the broadcastSSE wrapper.
  trigger(eventType, data) {
    for (const wh of this.webhooks) {
      if (!wh.enabled) continue;
      if (!wh.events.includes('*') && !wh.events.includes(eventType)) continue;
      this._enqueue(wh, eventType, data);
    }
    this._scheduleFlush();
  }

  // Test ping (sends a synthetic test event to a specific webhook)
  async test(id) {
    const wh = this.get(id);
    if (!wh) throw new Error(`Webhook "${id}" not found`);
    return this._deliver(wh, 'test', {
      message: 'ORBITAL test ping',
      timestamp: new Date().toISOString(),
    });
  }

  // Delivery log for a specific webhook
  getLog(id) {
    return this._logs.get(id) || [];
  }

  // ── Internal queue management ─────────────────────────────────────────────────
  _enqueue(wh, eventType, data) {
    // Prevent backlog: drop if > 20 pending for same webhook
    const pending = this._queue.filter(q => q.wh.id === wh.id).length;
    if (pending >= 20) return;
    this._queue.push({ wh, eventType, data, attempts: 0, nextAttemptMs: Date.now() });
  }

  _scheduleFlush() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this._flush();
    }, 200);
  }

  async _flush() {
    if (this._flushing) return;
    this._flushing = true;
    try {
      const now   = Date.now();
      const ready = this._queue.filter(item => item.nextAttemptMs <= now);
      this._queue = this._queue.filter(item => item.nextAttemptMs > now);

      for (const item of ready) {
        const ok = await this._deliver(item.wh, item.eventType, item.data);
        if (!ok && item.attempts < MAX_RETRIES) {
          item.attempts++;
          item.nextAttemptMs = Date.now() + RETRY_BASE_MS * (2 ** (item.attempts - 1));
          this._queue.push(item);
        }
      }
    } finally {
      this._flushing = false;
      if (this._queue.some(item => item.nextAttemptMs <= Date.now() + 500)) {
        this._scheduleFlush();
      }
    }
  }

  async _deliver(wh, eventType, data) {
    const payload = JSON.stringify({
      event:     eventType,
      timestamp: new Date().toISOString(),
      source:    'ORBITAL',
      data,
    });

    const headers = {
      'Content-Type':   'application/json',
      'Content-Length': Buffer.byteLength(payload),
      'X-ORBITAL-Event': eventType,
      'User-Agent':     'ORBITAL-Dashboard/2.0',
    };
    if (wh.secret) {
      const sig = createHmac('sha256', wh.secret).update(payload).digest('hex');
      headers['X-ORBITAL-Signature'] = `sha256=${sig}`;
    }

    const result = await new Promise(resolve => {
      try {
        const url  = new URL(wh.url);
        const mod  = url.protocol === 'https:' ? https : http;
        const opts = {
          method:   'POST',
          hostname: url.hostname,
          port:     url.port || (url.protocol === 'https:' ? 443 : 80),
          path:     url.pathname + url.search,
          headers,
          timeout:  DELIVERY_TIMEOUT_MS,
        };
        const req = mod.request(opts, res => {
          res.resume();
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
        });
        req.on('error', err => resolve({ ok: false, status: 0, error: err.message }));
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, error: 'timeout' }); });
        req.write(payload);
        req.end();
      } catch (err) {
        resolve({ ok: false, status: 0, error: err.message });
      }
    });

    // Update webhook state
    wh.lastDeliveryAt = new Date().toISOString();
    wh.lastStatus     = result.status;

    // Append to delivery log
    if (!this._logs.has(wh.id)) this._logs.set(wh.id, []);
    const log = this._logs.get(wh.id);
    log.unshift({ ts: wh.lastDeliveryAt, event: eventType, status: result.status, ok: result.ok, error: result.error || null });
    if (log.length > MAX_LOG_PER_WH) log.length = MAX_LOG_PER_WH;

    return result.ok;
  }

  // ── Persistence ───────────────────────────────────────────────────────────────
  _load() {
    try {
      if (fs.existsSync(this.FILE)) {
        const raw = JSON.parse(fs.readFileSync(this.FILE, 'utf8'));
        this.webhooks = Array.isArray(raw) ? raw : [];
      }
    } catch (_) { this.webhooks = []; }
  }

  _save() {
    try {
      fs.writeFileSync(this.FILE, JSON.stringify(this.webhooks, null, 2));
    } catch (e) { console.warn('[webhook] Save failed:', e.message); }
  }
}

module.exports = { WebhookService };
