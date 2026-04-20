'use strict';

const { spawn } = require('child_process');
const path      = require('path');
const fs        = require('fs');

// ── Report catalog ────────────────────────────────────────────────────────────
const CATALOG = [
  {
    id:          'force-protection',
    name:        'Force Protection Report',
    description: 'Conjunction risks and SSA report — choix dynamique des satellites primaires et de la cible de screening',
    script:      path.join(__dirname, '../scripts/build_force_report.py'),
    pdfName:     'report.pdf',
  },
];

// ── ReportService ─────────────────────────────────────────────────────────────
class ReportService {
  constructor(ctx) {
    this.ctx    = ctx;
    this._dir   = null;
    this._jobs  = new Map();
    this._seq   = 0;
  }

  init() {
    this._dir = path.join(this.ctx.DATA_PATHS.state, '..', 'reports');
    fs.mkdirSync(this._dir, { recursive: true });
    this._loadHistory();
    console.log('[reports] ready, output:', this._dir);
  }

  catalog() { return CATALOG; }

  listJobs() {
    return [...this._jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  getJob(id) { return this._jobs.get(id) || null; }

  generate(reportId, params = {}) {
    const entry = CATALOG.find(e => e.id === reportId);
    if (!entry) throw new Error(`Unknown report id: ${reportId}`);

    const id     = `${Date.now()}_${++this._seq}`;
    const jobDir = path.join(this._dir, id);
    fs.mkdirSync(jobDir, { recursive: true });

    // Resolve satellites from params
    const primarySats  = this._resolveSatellites(params, 'primary');
    const screenDesc   = this._screenDescription(params);

    const jobParams = {
      primarySatnums:    primarySats.map(s => s.satnum),
      primaryNames:      primarySats.map(s => s.name),
      screenDescription: screenDesc,
      windowDays:        params.windowDays || 7,
      observerName:      params.observerName  || 'N/A',
      observerLat:       params.observerLat   || 0,
      observerLon:       params.observerLon   || 0,
      generatedAt:       new Date().toISOString(),
      dbPath:            this._getDbPath(),
      selectedEvents:    params.selectedEvents || [],
    };

    const paramsPath = path.join(jobDir, 'params.json');
    fs.writeFileSync(paramsPath, JSON.stringify(jobParams, null, 2));

    const job = {
      id, reportId,
      name:       entry.name,
      label:      this._jobLabel(params, primarySats),
      status:     'running',
      startedAt:  new Date().toISOString(),
      finishedAt: null,
      pdfFile:    null,
      error:      null,
    };
    this._jobs.set(id, job);
    this._saveMeta(job, jobDir);
    this._run(job, entry, jobDir, paramsPath);
    return job;
  }

  pdfPath(id) {
    const job = this._jobs.get(id);
    if (!job || job.status !== 'done' || !job.pdfFile) return null;
    return job.pdfFile;
  }

  // ── satellite resolution ──────────────────────────────────────────────────

  _resolveSatellites(params, field) {
    const satnums   = params[`${field}Satnums`];
    const watchlist = params[`${field}Watchlist`];
    const pattern   = params[`${field}Pattern`];
    const db        = this.ctx.db;
    if (!db) return [];

    try {
      if (satnums && satnums.length > 0) {
        const ph = satnums.map(() => '?').join(',');
        return db.db.prepare(
          `SELECT satnum, name FROM satellites WHERE satnum IN (${ph})`
        ).all(...satnums);
      }

      if (watchlist) {
        return db.db.prepare(`
          SELECT s.satnum, s.name FROM satellites s
          JOIN watchlist_members wm ON wm.satnum = s.satnum
          WHERE wm.watchlist_name = ?
        `).all(watchlist);
      }

      if (pattern) {
        return db.db.prepare(
          `SELECT satnum, name FROM satellites WHERE name LIKE ?`
        ).all(`%${pattern}%`);
      }
    } catch (e) {
      console.warn('[reports] _resolveSatellites error:', e.message);
    }
    return [];
  }

  _screenDescription(params) {
    if (params.screenAgainst === 'all' || (!params.screenWatchlist && !params.screenPattern && !params.screenSatnums)) {
      const db = this.ctx.db;
      let count = '?';
      try { count = db.db.prepare('SELECT COUNT(*) AS n FROM satellites').get().n; } catch (_) {}
      return `full catalogue (${count} satellites)`;
    }
    if (params.screenWatchlist) return `watchlist "${params.screenWatchlist}"`;
    if (params.screenPattern)   return `pattern "${params.screenPattern}"`;
    if (params.screenSatnums)   return `${params.screenSatnums.length} selected satellites`;
    return 'full catalogue';
  }

  _jobLabel(params, primarySats) {
    const primary = params.primaryWatchlist || params.primaryPattern ||
                    (primarySats.length ? `${primarySats.length} sats` : '?');
    const screen  = params.screenWatchlist || params.screenPattern ||
                    (params.screenAgainst === 'all' ? 'all' : 'custom');
    return `${primary} vs ${screen}`;
  }

  _getDbPath() {
    return path.resolve(path.join(this.ctx.DATA_PATHS.state, '..', 'orbital.db'));
  }

  // ── internal ─────────────────────────────────────────────────────────────

  _run(job, entry, jobDir, paramsPath) {
    const proc = spawn('python3', [
      entry.script,
      '--output-dir', jobDir,
      '--params', paramsPath,
    ], { cwd: jobDir });

    const log = [];
    proc.stdout.on('data', d => log.push(d.toString()));
    proc.stderr.on('data', d => log.push(d.toString()));

    proc.on('close', code => {
      job.finishedAt = new Date().toISOString();
      if (code === 0) {
        const rawPdf = path.join(jobDir, 'report.pdf');
        if (fs.existsSync(rawPdf)) {
          // Rename to <satellite>_<YYYYMMDD>.pdf
          let satLabel = 'report';
          try {
            const p = JSON.parse(fs.readFileSync(paramsPath, 'utf8'));
            if (p.primaryNames && p.primaryNames.length > 0) {
              satLabel = p.primaryNames[0]
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .replace(/_+/g, '_')
                .replace(/^_+|_+$/g, '') || 'report';
            }
          } catch (_) {}
          const dateLabel = new Date().toISOString().slice(0, 10).replace(/-/g, '');
          const finalName = `${satLabel}_${dateLabel}.pdf`;
          const finalPdf  = path.join(jobDir, finalName);
          fs.renameSync(rawPdf, finalPdf);
          job.status  = 'done';
          job.pdfFile = finalPdf;
        } else {
          job.status = 'error';
          job.error  = 'Script exited 0 but PDF not found';
        }
      } else {
        job.status = 'error';
        job.error  = `Exit code ${code}: ${log.slice(-5).join('').trim().slice(0, 200)}`;
      }
      this._saveMeta(job, jobDir);
    });

    proc.on('error', err => {
      job.finishedAt = new Date().toISOString();
      job.status = 'error';
      job.error  = err.message;
      this._saveMeta(job, jobDir);
    });
  }

  _saveMeta(job, jobDir) {
    try {
      fs.writeFileSync(
        path.join(jobDir, 'meta.json'),
        JSON.stringify({ ...job, pdfFile: job.pdfFile ? path.basename(job.pdfFile) : null }, null, 2)
      );
    } catch (_) {}
  }

  _loadHistory() {
    try {
      const entries = fs.readdirSync(this._dir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort();

      for (const name of entries) {
        const metaPath = path.join(this._dir, name, 'meta.json');
        if (!fs.existsSync(metaPath)) continue;
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          if (meta.pdfFile) meta.pdfFile = path.join(this._dir, name, meta.pdfFile);
          this._jobs.set(meta.id, meta);
          const n = parseInt(meta.id.split('_')[1]) || 0;
          if (n > this._seq) this._seq = n;
        } catch (_) {}
      }
    } catch (_) {}
  }
}

module.exports = { ReportService, CATALOG };
