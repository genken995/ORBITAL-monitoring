'use strict';

// ─── Environment ──────────────────────────────────────────────────────────────
require('dotenv').config();

const path = require('path');
const fs   = require('fs');

// ─── Config ───────────────────────────────────────────────────────────────────
const configPath = path.join(__dirname, 'config.json');
if (!fs.existsSync(configPath)) {
  console.error('[ORBITAL] config.json not found. Copy config.json.example first.');
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const PORT = process.env.PORT || config.server?.port || 8080;
const HOST = config.server?.host || '0.0.0.0';

// ─── Pre-load credentials synchronously (before any module needs them) ────────
require('./lib/runtime-credentials').loadIntoEnvSync();

// ─── Create DI context ────────────────────────────────────────────────────────
const { createContext } = require('./context');
const ctx = createContext(config);

// ─── Express ──────────────────────────────────────────────────────────────────
const express = require('express');
const app = express();
app.use(express.json());

// ─── Gzip middleware ──────────────────────────────────────────────────────────
const { gzipMiddleware } = require('./backend/middleware/gzip');
app.use(gzipMiddleware);

// ─── Instantiate all services ─────────────────────────────────────────────────
const { initProviders }       = require('./backend/services/providers.service');
const { TLEService }          = require('./backend/services/tles.service');
const { SatcatService }       = require('./backend/services/satcat.service');
const { UCSService }          = require('./backend/services/ucs.service');
const { OverflightService }   = require('./backend/services/overflight.service');
const { WeatherService }      = require('./backend/services/weather.service');
const { LaunchesService }     = require('./backend/services/launches.service');
const { ConjunctionsService } = require('./backend/services/conjunctions.service');
const { ConfidenceService }   = require('./backend/services/confidence.service');
const { RPOService }          = require('./backend/services/rpo.service');
const { GPSJamService }       = require('./backend/services/gpsjam.service');
const { TLEHistoryService }      = require('./backend/services/tle-history.service');
const { WatchlistService }       = require('./backend/services/watchlist.service');
const { ManeuverService }        = require('./backend/services/maneuver.service');
// SDA Phase 2
const { ConstellationService }   = require('./backend/services/constellation.service');
const { VulnerabilityService }   = require('./backend/services/vulnerability.service');
const { SitrepService }          = require('./backend/services/sitrep.service');
// SDA Phase 3
const { LocalScreeningService }  = require('./backend/services/local-screening.service');
const { FragmentationService }   = require('./backend/services/fragmentation.service');
// Phase 4 — Export + C2 webhooks
const { ExportService }          = require('./backend/services/export.service');
const { WebhookService }         = require('./backend/services/webhook.service');
// Reports
const { ReportService }          = require('./backend/services/report.service');

// Init providers first (others depend on them)
initProviders(ctx);

// Instantiate services in dependency order
ctx.services.tles         = new TLEService(ctx);
ctx.services.satcat       = new SatcatService(ctx);
ctx.services.ucs          = new UCSService(ctx);
ctx.services.overflight   = new OverflightService(ctx);
ctx.services.weather      = new WeatherService(ctx);
ctx.services.launches     = new LaunchesService(ctx);
ctx.services.conjunctions = new ConjunctionsService(ctx);
ctx.services.confidence   = new ConfidenceService(ctx);
ctx.services.rpo          = new RPOService(ctx);
ctx.services.gpsjam       = new GPSJamService(ctx);
// SDA services (Space Domain Awareness — Phase 1)
ctx.services.tleHistory   = new TLEHistoryService(ctx);
ctx.services.watchlist    = new WatchlistService(ctx);
ctx.services.maneuver     = new ManeuverService(ctx);
// SDA Phase 2
ctx.services.constellation = new ConstellationService(ctx);
ctx.services.vulnerability = new VulnerabilityService(ctx);
ctx.services.sitrep        = new SitrepService(ctx);
// SDA Phase 3
ctx.services.screening     = new LocalScreeningService(ctx);
ctx.services.fragmentation = new FragmentationService(ctx);
// Phase 4
ctx.services.export        = new ExportService(ctx);
ctx.services.webhook       = new WebhookService(ctx);
ctx.services.report        = new ReportService(ctx);

// ─── Static: serve public/ and legacy orbital-elements.html ──────────────────
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) {
      res.set('Cache-Control', 'no-cache');
    } else if (/\.(js|css|woff2?|ttf|eot|ico|png|jpg|svg)$/.test(filePath)) {
      res.set('Cache-Control', 'public, max-age=3600');
    }
  },
}));

// Orbital Mechanics Explorer
app.get('/orbital', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'orbital', 'index.html'));
});

// Root → Space-Ops-Wall dashboard
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ─── Mount route modules ──────────────────────────────────────────────────────
const sseRoutes          = require('./backend/routes/sse.routes');
const statusRoutes       = require('./backend/routes/status.routes');
const overheadRoutes     = require('./backend/routes/overhead.routes');
const tleRoutes          = require('./backend/routes/tle.routes');
const weatherRoutes      = require('./backend/routes/weather.routes');
const launchesRoutes     = require('./backend/routes/launches.routes');
const conjunctionsRoutes = require('./backend/routes/conjunctions.routes');
const configRoutes       = require('./backend/routes/config.routes');
const credentialsRoutes  = require('./backend/routes/credentials.routes');
const miscRoutes         = require('./backend/routes/misc.routes');
const sdaRoutes          = require('./backend/routes/sda.routes');
const exportRoutes       = require('./backend/routes/export.routes');
const webhookRoutes      = require('./backend/routes/webhook.routes');
const reportsRoutes      = require('./backend/routes/reports.routes');

app.use(sseRoutes(ctx));
app.use(statusRoutes(ctx));
app.use(overheadRoutes(ctx));
app.use(tleRoutes(ctx));
app.use(weatherRoutes(ctx));
app.use(launchesRoutes(ctx));
app.use(conjunctionsRoutes(ctx));
app.use(configRoutes(ctx));
app.use(credentialsRoutes(ctx));
app.use(miscRoutes(ctx));
app.use(sdaRoutes(ctx));
app.use(exportRoutes(ctx));
app.use(webhookRoutes(ctx));
app.use(reportsRoutes(ctx));

// ─── Error handler ────────────────────────────────────────────────────────────
const { errorHandler } = require('./backend/middleware/error');
app.use(errorHandler);

// ─── 404 fallback ─────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: 'Not found', path: req.path });
});

// ─── Initialize services (starts background tasks, loads caches) ──────────────
const credStore = require('./lib/runtime-credentials');
credStore.loadIntoEnv().catch(e => console.warn('[credentials] Startup load:', e.message));

ctx.services.tles.init();
ctx.services.satcat.init();
ctx.services.ucs.init();
ctx.services.weather.init();
ctx.services.launches.init();
ctx.services.conjunctions.init();
ctx.services.rpo.init();
ctx.services.gpsjam.init();
ctx.services.tleHistory.init();
ctx.services.watchlist.init();
ctx.services.maneuver.init();
ctx.services.constellation.init();
ctx.services.vulnerability.init();
ctx.services.sitrep.init();
ctx.services.screening.init();
ctx.services.fragmentation.init();
ctx.services.export.init();
ctx.services.report.init();
ctx.services.webhook.init();   // must be last — wraps ctx.broadcastSSE

// ─── Start scheduler (periodic tasks) ────────────────────────────────────────
const initScheduler = require('./backend/scheduler');
initScheduler(ctx);

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, HOST, () => {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║          ORBITAL — Space Operations Dashboard            ║');
  console.log('╠══════════════════════════════════════════════════════════╣');
  console.log(`║  App      →  http://localhost:${PORT}                       ║`);
  console.log(`║  Legacy   →  http://localhost:${PORT}/orbital               ║`);
  console.log(`║  API      →  http://localhost:${PORT}/api/ping              ║`);
  console.log(`║  Observer →  ${config.observer.name} (${config.observer.lat}°, ${config.observer.lon}°)`.padEnd(62) + '║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log('');
  console.log('[ORBITAL] DI context active — no global.* in use');
  console.log('[ORBITAL] Services: tles, satcat, ucs, overflight, weather, launches, conjunctions, confidence, rpo, gpsjam');
});

module.exports = app;
