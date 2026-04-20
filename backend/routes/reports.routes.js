'use strict';

const express = require('express');
const fs      = require('fs');
const path    = require('path');

module.exports = function reportsRoutes(ctx) {
  const router = express.Router();

  function svc() { return ctx.services.report; }

  // ── Catalog ────────────────────────────────────────────────────────────────
  router.get('/api/reports/catalog', (req, res) => {
    res.json(svc().catalog().map(({ id, name, description }) => ({ id, name, description })));
  });

  // ── Job list ───────────────────────────────────────────────────────────────
  router.get('/api/reports/jobs', (req, res) => {
    res.json(svc().listJobs().map(_safeJob));
  });

  // ── Single job status ──────────────────────────────────────────────────────
  router.get('/api/reports/jobs/:id', (req, res) => {
    const job = svc().getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json(_safeJob(job));
  });

  // ── Trigger generation ─────────────────────────────────────────────────────
  router.post('/api/reports/generate', (req, res) => {
    const { reportId, params } = req.body;
    if (!reportId) return res.status(400).json({ error: 'reportId required' });
    try {
      const job = svc().generate(reportId, params || {});
      res.status(202).json(_safeJob(job));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // ── Save JSON results ──────────────────────────────────────────────────────
  router.post('/api/reports/save-json', (req, res) => {
    const { folder, filename, data } = req.body;
    if (!folder || !filename || !data) return res.status(400).json({ error: 'Paramètres manquants' });
    const projectRoot = path.resolve(path.join(__dirname, '../../'));
    const outFolder   = path.resolve(projectRoot, folder);
    if (!outFolder.startsWith(projectRoot)) return res.status(400).json({ error: 'Dossier invalide' });
    const safeName = path.basename(filename).replace(/[^a-zA-Z0-9_\-.]/g, '_');
    if (!safeName.endsWith('.json')) return res.status(400).json({ error: 'Fichier doit être .json' });
    try {
      fs.mkdirSync(outFolder, { recursive: true });
      fs.writeFileSync(path.join(outFolder, safeName), JSON.stringify(data, null, 2));
      res.json({ ok: true, saved: path.join(folder, safeName) });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Download PDF ───────────────────────────────────────────────────────────
  router.get('/api/reports/jobs/:id/pdf', (req, res) => {
    const pdf = svc().pdfPath(req.params.id);
    if (!pdf) return res.status(404).json({ error: 'PDF not available' });
    const name = path.basename(pdf);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    fs.createReadStream(pdf).pipe(res);
  });

  return router;
};

function _safeJob(job) {
  return {
    id:         job.id,
    reportId:   job.reportId,
    name:       job.name,
    label:      job.label || null,
    status:     job.status,
    startedAt:  job.startedAt,
    finishedAt: job.finishedAt,
    error:      job.error || null,
    hasPdf:     job.status === 'done' && !!job.pdfFile,
  };
}
