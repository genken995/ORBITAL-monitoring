'use strict';

/**
 * backend/13-tleapi.js
 * TLE search/lookup API routes for the Orbital Mechanics Explorer.
 * Routes: GET /api/tles, GET /api/tles/search?q=&limit=, GET /api/tles/:satnum
 */
module.exports = function initTLEApi(app) {

  // GET /api/tles — summary stats
  app.get('/api/tles', (req, res) => {
    const tles = STATE.imagingTLEs || [];
    res.json({
      count: tles.length,
      lastUpdated: STATE.providers?.celestrak?.lastSuccess || null,
    });
  });

  // GET /api/tles/search?q=&limit= — fuzzy search by name or satnum
  app.get('/api/tles/search', (req, res) => {
    const q     = String(req.query.q || '').trim().toLowerCase();
    const limit = Math.min(parseInt(req.query.limit || '20', 10), 200);
    const tles  = STATE.imagingTLEs || [];

    if (!q) return res.json([]);

    const results = [];
    for (const sat of tles) {
      if (results.length >= limit) break;
      if (
        sat.name.toLowerCase().includes(q) ||
        sat.satnum.includes(q)
      ) {
        results.push({
          name:   sat.name,
          satnum: sat.satnum,
          line1:  sat.line1,
          line2:  sat.line2,
        });
      }
    }
    res.json(results);
  });

  // GET /api/tles/:satnum — lookup single satellite by NORAD ID
  app.get('/api/tles/:satnum', (req, res) => {
    const satnum = String(req.params.satnum).trim();
    const tles   = STATE.imagingTLEs || [];
    const sat    = tles.find(s => s.satnum === satnum);
    if (!sat) return res.status(404).json({ error: 'Not found' });
    res.json({
      name:   sat.name,
      satnum: sat.satnum,
      line1:  sat.line1,
      line2:  sat.line2,
    });
  });

  console.log('[13-tleapi] TLE API routes registered');
};
