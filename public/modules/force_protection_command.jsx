/**
 * force_protection_command.jsx
 * Force Protection Report Wizard — Space Command Interface (React)
 *
 * 6 étapes :
 *   0  Mission    — satellites primaires + cible de screening
 *   1  Paramètres — fenêtre temporelle, observateur
 *   2  Calcul     — lancer le screening (manuel), SSE temps réel
 *   3  Résultats  — tableau des conjonctions (sauté en mode rapide)
 *   4  Sélection  — choisir les événements pour le rapport
 *   5  Rapport    — générer le PDF, télécharger
 *
 * API :
 *   GET  /api/tles/search?q=&limit=15
 *   GET  /api/watchlists
 *   POST /api/screening/run      { watchlist, hours, screenCatalog, primarySatnums }
 *   GET  /api/events             (SSE — screening_alert)
 *   POST /api/reports/generate   { reportId, params }
 *   GET  /api/reports/jobs/:id
 *   GET  /api/reports/jobs/:id/pdf
 */

import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useReducer,
  useRef,
} from "react";

// ── Palette ─────────────────────────────────────────────────────────────────────
const C = {
  bg:      '#0a0e1a',
  surface: '#0f1629',
  s2:      '#151d33',
  border:  'rgba(255,255,255,0.06)',
  border2: 'rgba(255,255,255,0.10)',
  text:    '#e2e8f0',
  text2:   '#94a3b8',
  dim:     '#475569',
  blue:    '#4f8ff8',
  green:   '#22d464',
  orange:  '#fb8a30',
  red:     '#f05353',
  yellow:  '#eab308',
  purple:  '#a78bfa',
};

const RISK_COLOR = ['', C.dim, C.text2, C.yellow, C.orange, C.red];
const SEV_COLOR  = { LOW: C.dim, MEDIUM: C.blue, HIGH: C.orange, CRITICAL: C.red };

// ── Helpers ──────────────────────────────────────────────────────────────────────
async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    ...options,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); msg = j.error || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

function fmtDist(km) {
  if (km == null) return '—';
  return km < 1 ? `${(km * 1000).toFixed(0)} m` : `${km.toFixed(2)} km`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('fr-FR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
  }) + ' UTC';
}

function fmtPc(pc) {
  if (pc == null) return '—';
  if (pc < 1e-10) return '< 1e-10';
  return pc.toExponential(2);
}

function fmtElapsed(ms) {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

// ── Presets ──────────────────────────────────────────────────────────────────────
const PRESETS = [
  { label: 'ISS',          satnums: ['25544'] },
  { label: 'Hubble',       satnums: ['20580'] },
  { label: 'Sentinel-1A',  satnums: ['39634'] },
  { label: 'Sentinel-1B',  satnums: ['41456'] },
  { label: 'YAOGAN-3',     satnums: ['29506'] },
  { label: 'GPS IIR-1',    satnums: ['24876'] },
];

// ── Reducer ──────────────────────────────────────────────────────────────────────
const INIT = {
  step:             0,
  quickMode:        false,
  // Mission
  primaryMode:      'search',   // 'search' | 'watchlist' | 'preset'
  primarySats:      [],         // [{ satnum, name }]
  primaryWatchlist: null,
  screenAgainst:    'all',      // 'all' | 'watchlist'
  screenWatchlist:  null,
  // Params
  hours:            72,
  observerName:     '',
  observerLat:      0,
  observerLon:      0,
  // Compute
  computing:        false,
  computeErr:       null,
  computeElapsed:   0,
  pairsScreened:    0,
  pairsFiltered:    0,
  // Results
  results:          [],
  selectedEvents:   [],
  // Generate
  generating:       false,
  genJobId:         null,
  genErr:           null,
  reportReady:      false,
};

function reducer(state, action) {
  switch (action.type) {
    case 'SET_STEP':
      return { ...state, step: action.step };

    case 'SET_QUICK_MODE':
      return { ...state, quickMode: action.value };

    case 'SET_PRIMARY_MODE':
      return { ...state, primaryMode: action.mode, primarySats: [], primaryWatchlist: null };

    case 'ADD_PRIMARY_SAT': {
      if (state.primarySats.find(s => s.satnum === action.sat.satnum)) return state;
      return { ...state, primarySats: [...state.primarySats, action.sat] };
    }

    case 'REMOVE_PRIMARY_SAT':
      return { ...state, primarySats: state.primarySats.filter(s => s.satnum !== action.satnum) };

    case 'SET_PRIMARY_WATCHLIST':
      return { ...state, primaryWatchlist: action.value };

    case 'SET_SCREEN_AGAINST':
      return { ...state, screenAgainst: action.value, screenWatchlist: null };

    case 'SET_SCREEN_WATCHLIST':
      return { ...state, screenWatchlist: action.value };

    case 'SET_PARAM':
      return { ...state, [action.key]: action.value };

    case 'START_COMPUTE':
      return { ...state, computing: true, computeErr: null, computeElapsed: 0, results: [] };

    case 'SET_RESULTS': {
      const sorted = [...action.results].sort((a, b) => (b.riskLevel || 0) - (a.riskLevel || 0));
      const autoSelected = state.quickMode ? sorted.filter(r => (r.riskLevel || 0) >= 4) : [];
      return {
        ...state,
        computing:      false,
        results:        sorted,
        pairsScreened:  action.pairsScreened || 0,
        pairsFiltered:  action.pairsFiltered || 0,
        selectedEvents: autoSelected,
        step:           state.quickMode ? 4 : 3,
      };
    }

    case 'COMPUTE_ERR':
      return { ...state, computing: false, computeErr: action.error };

    case 'SET_ELAPSED':
      return { ...state, computeElapsed: action.value };

    case 'TOGGLE_EVENT': {
      const key = e => `${e.norad1}:${e.norad2}:${e.tcaMs}`;
      const k = key(action.event);
      const exists = state.selectedEvents.some(e => key(e) === k);
      return {
        ...state,
        selectedEvents: exists
          ? state.selectedEvents.filter(e => key(e) !== k)
          : [...state.selectedEvents, action.event],
      };
    }

    case 'SELECT_HIGH_RISK':
      return { ...state, selectedEvents: state.results.filter(r => (r.riskLevel || 0) >= 4) };

    case 'SELECT_ALL':
      return { ...state, selectedEvents: [...state.results] };

    case 'CLEAR_SELECTION':
      return { ...state, selectedEvents: [] };

    case 'START_GENERATE':
      return { ...state, generating: true, genJobId: null, genErr: null, reportReady: false };

    case 'SET_GEN_JOB':
      return { ...state, genJobId: action.jobId };

    case 'REPORT_READY':
      return { ...state, generating: false, reportReady: true };

    case 'GEN_ERR':
      return { ...state, generating: false, genErr: action.error };

    case 'RESET':
      return { ...INIT };

    default:
      return state;
  }
}

// ── Main component ───────────────────────────────────────────────────────────────
export default function ForceProtectionCommand() {
  const [state, dispatch] = useReducer(reducer, INIT);
  const [watchlists, setWatchlists]   = useState([]);

  // Load watchlists once on mount
  useEffect(() => {
    apiFetch('/api/watchlists')
      .then(data => setWatchlists(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, []);

  const STEP_LABELS = [
    { num: 1, title: 'Mission' },
    { num: 2, title: 'Paramètres' },
    { num: 3, title: 'Calcul' },
    { num: 4, title: 'Résultats' },
    { num: 5, title: 'Sélection' },
    { num: 6, title: 'Rapport' },
  ];

  function goTo(i) {
    if (state.computing && i !== 2) return;
    if (i > state.step) return; // forward nav only via "Suivant"
    dispatch({ type: 'SET_STEP', step: i });
  }

  function canAdvance() {
    switch (state.step) {
      case 0: return state.primarySats.length > 0 || !!state.primaryWatchlist;
      case 1: return state.hours >= 1 && state.hours <= 168;
      case 2: return !state.computing && state.results.length >= 0;
      case 3: return state.results.length > 0;
      case 4: return state.selectedEvents.length > 0;
      case 5: return false;
      default: return false;
    }
  }

  const steps = [
    <StepMission   key="s0" state={state} dispatch={dispatch} watchlists={watchlists} />,
    <StepParams    key="s1" state={state} dispatch={dispatch} />,
    <StepCompute   key="s2" state={state} dispatch={dispatch} />,
    <StepResults   key="s3" state={state} dispatch={dispatch} />,
    <StepSelect    key="s4" state={state} dispatch={dispatch} />,
    <StepDeliver   key="s5" state={state} dispatch={dispatch} />,
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%',
                  background: C.bg, color: C.text, fontFamily: "'IBM Plex Mono', monospace",
                  fontSize: '12px' }}>

      {/* ── Header ── */}
      <div style={{ padding: '12px 16px', borderBottom: `1px solid ${C.border2}`,
                    display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
        <span style={{ color: C.orange, fontWeight: 700, fontSize: 13 }}>
          ⚡ FORCE PROTECTION
        </span>
        <span style={{ color: C.text2, fontSize: 11 }}>Rapport de conjonction</span>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer',
                          color: state.quickMode ? C.orange : C.text2, fontSize: 11 }}>
            <input
              type="checkbox"
              checked={state.quickMode}
              onChange={e => dispatch({ type: 'SET_QUICK_MODE', value: e.target.checked })}
              style={{ cursor: 'pointer' }}
            />
            Mode rapide (risque ≥ 4 auto-sélectionné)
          </label>
          <Btn variant="ghost" small onClick={() => dispatch({ type: 'RESET' })}>
            ↺ Réinitialiser
          </Btn>
        </div>
      </div>

      {/* ── Step bar ── */}
      <div style={{ display: 'flex', borderBottom: `1px solid ${C.border}`,
                    flexShrink: 0, overflowX: 'auto' }}>
        {STEP_LABELS.map((s, i) => {
          const active  = state.step === i;
          const done    = state.step > i;
          const locked  = state.computing && i !== 2;
          return (
            <button
              key={i}
              onClick={() => goTo(i)}
              disabled={locked || (!done && !active)}
              style={{
                flex: '1 1 0', padding: '8px 4px', border: 'none', cursor: done ? 'pointer' : 'default',
                background: active ? C.s2 : 'transparent',
                color: active ? C.text : done ? C.blue : C.dim,
                borderBottom: active ? `2px solid ${C.blue}` : '2px solid transparent',
                fontSize: 11, fontFamily: 'inherit',
                transition: 'all 0.15s',
              }}
            >
              <span style={{ color: active ? C.blue : done ? C.green : C.dim,
                             fontWeight: 700, marginRight: 6 }}>
                {done ? '✓' : s.num}
              </span>
              {s.title}
            </button>
          );
        })}
      </div>

      {/* ── Step content ── */}
      <div style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
        {steps[state.step]}
      </div>

      {/* ── Navigation ── */}
      <div style={{ padding: '10px 16px', borderTop: `1px solid ${C.border}`,
                    display: 'flex', justifyContent: 'flex-end', gap: 8, flexShrink: 0 }}>
        {state.step > 0 && state.step < 5 && (
          <Btn variant="ghost" onClick={() => dispatch({ type: 'SET_STEP', step: state.step - 1 })}
               disabled={state.computing}>
            ← Précédent
          </Btn>
        )}
        {state.step < 5 && (
          <Btn onClick={() => dispatch({ type: 'SET_STEP', step: state.step + 1 })}
               disabled={!canAdvance() || state.computing}>
            Suivant →
          </Btn>
        )}
      </div>
    </div>
  );
}

// ── Step 0 : Mission ─────────────────────────────────────────────────────────────
function StepMission({ state, dispatch, watchlists }) {
  const [query, setQuery]     = useState('');
  const [suggestions, setSug] = useState([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef(null);

  // Debounced TLE search
  useEffect(() => {
    clearTimeout(debounceRef.current);
    if (!query.trim()) { setSug([]); return; }
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await apiFetch(`/api/tles/search?q=${encodeURIComponent(query)}&limit=15`);
        setSug(Array.isArray(res) ? res : []);
      } catch (_) {
        setSug([]);
      } finally {
        setLoading(false);
      }
    }, 280);
  }, [query]);

  async function loadPreset(preset) {
    for (const satnum of preset.satnums) {
      if (state.primarySats.find(s => s.satnum === satnum)) continue;
      try {
        const sat = await apiFetch(`/api/tles/${satnum}`);
        dispatch({ type: 'ADD_PRIMARY_SAT', sat: { satnum: sat.satnum, name: sat.name } });
      } catch (_) {}
    }
  }

  return (
    <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>

      {/* Left: primary satellite selection */}
      <div style={{ flex: '1 1 280px' }}>
        <SectionTitle>Satellites primaires</SectionTitle>

        {/* Mode tabs */}
        <div style={{ display: 'flex', gap: 4, marginBottom: 12 }}>
          {['search', 'watchlist', 'preset'].map(m => (
            <TabBtn key={m} active={state.primaryMode === m}
                    onClick={() => dispatch({ type: 'SET_PRIMARY_MODE', mode: m })}>
              {{ search: '🔍 Recherche', watchlist: '📋 Watchlist', preset: '⭐ Preset' }[m]}
            </TabBtn>
          ))}
        </div>

        {state.primaryMode === 'search' && (
          <div>
            <input
              type="text"
              placeholder="Nom ou NORAD ID…"
              value={query}
              onChange={e => setQuery(e.target.value)}
              style={inpStyle({ width: '100%' })}
            />
            {loading && <div style={{ color: C.text2, fontSize: 10, marginTop: 4 }}>Recherche…</div>}
            {suggestions.length > 0 && (
              <div style={{ background: C.surface, border: `1px solid ${C.border2}`,
                            borderRadius: 4, marginTop: 4, maxHeight: 180, overflow: 'auto' }}>
                {suggestions.map(s => (
                  <div key={s.satnum}
                       onClick={() => { dispatch({ type: 'ADD_PRIMARY_SAT', sat: { satnum: s.satnum, name: s.name } }); setQuery(''); setSug([]); }}
                       style={{ padding: '5px 10px', cursor: 'pointer', display: 'flex',
                                justifyContent: 'space-between', fontSize: 11,
                                borderBottom: `1px solid ${C.border}` }}
                       onMouseEnter={e => e.currentTarget.style.background = C.s2}
                       onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                    <span>{s.name}</span>
                    <span style={{ color: C.text2 }}>{s.satnum}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {state.primaryMode === 'watchlist' && (
          <select
            value={state.primaryWatchlist || ''}
            onChange={e => dispatch({ type: 'SET_PRIMARY_WATCHLIST', value: e.target.value || null })}
            style={inpStyle({ width: '100%' })}>
            <option value="">— Sélectionner une watchlist —</option>
            {watchlists.map(w => (
              <option key={w.name} value={w.name}>{w.name} ({w.satCount || 0} sats)</option>
            ))}
          </select>
        )}

        {state.primaryMode === 'preset' && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PRESETS.map(p => (
              <Btn key={p.label} small variant="ghost" onClick={() => loadPreset(p)}>
                + {p.label}
              </Btn>
            ))}
          </div>
        )}

        {/* Selected satellites */}
        {state.primarySats.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <FieldLabel>Sélectionnés ({state.primarySats.length})</FieldLabel>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {state.primarySats.map(s => (
                <SatChip key={s.satnum} sat={s}
                         onRemove={() => dispatch({ type: 'REMOVE_PRIMARY_SAT', satnum: s.satnum })} />
              ))}
            </div>
          </div>
        )}

        {state.primaryWatchlist && (
          <div style={{ marginTop: 8 }}>
            <Chip color={C.blue}>{state.primaryWatchlist}</Chip>
          </div>
        )}

        {state.primarySats.length === 0 && !state.primaryWatchlist && (
          <div style={{ color: C.orange, fontSize: 10, marginTop: 8 }}>
            ⚠ Sélectionner au moins un satellite ou une watchlist
          </div>
        )}
      </div>

      {/* Right: screen against */}
      <div style={{ flex: '1 1 220px' }}>
        <SectionTitle>Cible de screening</SectionTitle>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {[
            { value: 'all',       label: 'Catalogue complet' },
            { value: 'watchlist', label: 'Watchlist spécifique' },
          ].map(opt => (
            <label key={opt.value}
                   style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer',
                            padding: '7px 10px', borderRadius: 4,
                            background: state.screenAgainst === opt.value ? C.s2 : 'transparent',
                            border: `1px solid ${state.screenAgainst === opt.value ? C.border2 : 'transparent'}` }}>
              <input type="radio" name="screenAgainst" value={opt.value}
                     checked={state.screenAgainst === opt.value}
                     onChange={() => dispatch({ type: 'SET_SCREEN_AGAINST', value: opt.value })}
                     style={{ accentColor: C.blue }} />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>

        {state.screenAgainst === 'watchlist' && (
          <div style={{ marginTop: 10 }}>
            <FieldLabel>Watchlist cible</FieldLabel>
            <select
              value={state.screenWatchlist || ''}
              onChange={e => dispatch({ type: 'SET_SCREEN_WATCHLIST', value: e.target.value || null })}
              style={inpStyle({ width: '100%' })}>
              <option value="">— Sélectionner —</option>
              {watchlists.map(w => (
                <option key={w.name} value={w.name}>{w.name}</option>
              ))}
            </select>
          </div>
        )}

        <div style={{ marginTop: 16, padding: '10px', background: C.s2,
                      borderRadius: 4, fontSize: 10, color: C.text2, lineHeight: 1.6 }}>
          <strong style={{ color: C.text }}>Pipeline :</strong><br />
          1. Sieve apogée/périgée (ΔH &lt; 50 km)<br />
          2. Filtre multi-snapshot (200 km)<br />
          3. SGP4 60 s / 20 km flag<br />
          4. Bisection TCA (± 0.1 s)<br />
          5. Chan Pc approximation
        </div>
      </div>
    </div>
  );
}

// ── Step 1 : Paramètres ──────────────────────────────────────────────────────────
function StepParams({ state, dispatch }) {
  const set = (key, value) => dispatch({ type: 'SET_PARAM', key, value });

  return (
    <div style={{ maxWidth: 480 }}>
      <SectionTitle>Fenêtre temporelle</SectionTitle>

      <FieldLabel>Horizon de screening (heures)</FieldLabel>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <input
          type="range" min={1} max={168} step={1}
          value={state.hours}
          onChange={e => set('hours', parseInt(e.target.value))}
          style={{ flex: 1, accentColor: C.blue }}
        />
        <input
          type="number" min={1} max={168}
          value={state.hours}
          onChange={e => set('hours', Math.min(168, Math.max(1, parseInt(e.target.value) || 1)))}
          style={inpStyle({ width: 60, textAlign: 'right' })}
        />
        <span style={{ color: C.text2, fontSize: 11, width: 30 }}>h</span>
      </div>
      <div style={{ color: C.text2, fontSize: 10, marginTop: 4 }}>
        = {(state.hours / 24).toFixed(1)} jours · {state.hours} orbites LEO ≈ {Math.round(state.hours * 60 / 92)} rev ISS
      </div>

      <div style={{ marginTop: 20 }}>
        <SectionTitle>Observateur (optionnel)</SectionTitle>
        <FieldLabel>Nom / Unité</FieldLabel>
        <input
          type="text"
          placeholder="ex. CRC TAVERNY"
          value={state.observerName}
          onChange={e => set('observerName', e.target.value)}
          style={inpStyle({ width: '100%' })}
        />
        <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
          <div style={{ flex: 1 }}>
            <FieldLabel>Latitude (°N)</FieldLabel>
            <input
              type="number" min={-90} max={90} step={0.01}
              value={state.observerLat}
              onChange={e => set('observerLat', parseFloat(e.target.value) || 0)}
              style={inpStyle({ width: '100%' })}
            />
          </div>
          <div style={{ flex: 1 }}>
            <FieldLabel>Longitude (°E)</FieldLabel>
            <input
              type="number" min={-180} max={180} step={0.01}
              value={state.observerLon}
              onChange={e => set('observerLon', parseFloat(e.target.value) || 0)}
              style={inpStyle({ width: '100%' })}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Step 2 : Calcul ──────────────────────────────────────────────────────────────
function StepCompute({ state, dispatch }) {
  const startedAt  = useRef(null);
  const sseRef     = useRef(null);
  const tickRef    = useRef(null);
  const [alerts, setAlerts] = useState([]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      sseRef.current?.close();
      clearInterval(tickRef.current);
    };
  }, []);

  async function runScreening() {
    if (state.computing) return;
    dispatch({ type: 'START_COMPUTE' });
    setAlerts([]);
    startedAt.current = Date.now();

    // Elapsed timer
    tickRef.current = setInterval(() => {
      dispatch({ type: 'SET_ELAPSED', value: Date.now() - startedAt.current });
    }, 200);

    // SSE subscription
    sseRef.current?.close();
    try {
      const evtSrc = new EventSource('/api/events');
      sseRef.current = evtSrc;
      evtSrc.addEventListener('screening_alert', ev => {
        try { setAlerts(prev => [JSON.parse(ev.data), ...prev].slice(0, 20)); } catch (_) {}
      });
    } catch (_) {}

    // Build request body
    const body = {
      hours:          state.hours,
      screenCatalog:  state.screenAgainst === 'all',
    };
    if (state.primarySats.length > 0)
      body.primarySatnums = state.primarySats.map(s => s.satnum);
    if (state.primaryWatchlist)
      body.watchlist = state.primaryWatchlist;
    if (state.screenAgainst === 'watchlist' && state.screenWatchlist)
      body.screenWatchlist = state.screenWatchlist;

    try {
      const data = await apiFetch('/api/screening/run', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      clearInterval(tickRef.current);
      sseRef.current?.close();
      dispatch({
        type:          'SET_RESULTS',
        results:       data.results       || [],
        pairsScreened: data.pairsScreened || 0,
        pairsFiltered: data.pairsFiltered || 0,
      });
    } catch (err) {
      clearInterval(tickRef.current);
      sseRef.current?.close();
      dispatch({ type: 'COMPUTE_ERR', error: err.message });
    }
  }

  const primary = state.primarySats.length > 0
    ? state.primarySats.map(s => s.name).join(', ')
    : state.primaryWatchlist
    ? `Watchlist : ${state.primaryWatchlist}`
    : '—';

  return (
    <div style={{ maxWidth: 520 }}>
      <SectionTitle>Lancer le screening</SectionTitle>

      {/* Summary */}
      <div style={{ background: C.s2, borderRadius: 6, padding: '12px 14px',
                    marginBottom: 16, fontSize: 11, lineHeight: 2 }}>
        <Row label="Primaires" value={primary} />
        <Row label="Cible"
             value={state.screenAgainst === 'all'
               ? 'Catalogue complet'
               : state.screenWatchlist || '—'} />
        <Row label="Fenêtre" value={`${state.hours} h`} />
        {state.observerName && <Row label="Observateur" value={state.observerName} />}
      </div>

      {/* Start button */}
      {!state.computing && !state.results.length && !state.computeErr && (
        <Btn onClick={runScreening} style={{ fontSize: 13, padding: '10px 24px' }}>
          ▶ Lancer le screening
        </Btn>
      )}

      {/* Progress */}
      {state.computing && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <Spinner />
            <span style={{ color: C.blue }}>Calcul en cours…</span>
            <span style={{ color: C.text2, marginLeft: 'auto' }}>
              {fmtElapsed(state.computeElapsed)}
            </span>
          </div>
          <div style={{ fontSize: 10, color: C.text2, marginBottom: 8 }}>
            Pipeline : sieve → snapshot → SGP4 → bisection → Chan Pc
          </div>
          <ProgressBar />
        </div>
      )}

      {/* Error */}
      {state.computeErr && (
        <div>
          <div style={{ color: C.red, background: 'rgba(240,83,83,0.1)',
                        borderRadius: 4, padding: '10px 14px', marginBottom: 12, fontSize: 11 }}>
            ⚠ {state.computeErr}
          </div>
          <Btn onClick={runScreening}>↺ Réessayer</Btn>
        </div>
      )}

      {/* Done summary */}
      {!state.computing && state.results.length > 0 && (
        <div style={{ background: 'rgba(34,212,100,0.08)', border: `1px solid ${C.green}`,
                      borderRadius: 6, padding: '12px 14px', marginBottom: 12, fontSize: 11 }}>
          <div style={{ color: C.green, fontWeight: 700, marginBottom: 6 }}>
            ✓ Screening terminé
          </div>
          <Row label="Paires analysées" value={state.pairsScreened.toLocaleString()} />
          <Row label="Conjonctions détectées" value={state.results.length} />
          <Row label="Durée" value={fmtElapsed(state.computeElapsed)} />
          {state.quickMode && (
            <div style={{ color: C.orange, marginTop: 6, fontSize: 10 }}>
              ⚡ Mode rapide : {state.selectedEvents?.length || 0} événement(s) risque ≥ 4 auto-sélectionné(s)
            </div>
          )}
        </div>
      )}

      {/* Realtime alerts */}
      {alerts.length > 0 && (
        <div>
          <FieldLabel>Alertes SSE temps réel</FieldLabel>
          <div style={{ maxHeight: 160, overflow: 'auto', fontSize: 10 }}>
            {alerts.map((a, i) => (
              <div key={i} style={{ padding: '3px 8px', borderLeft: `2px solid ${SEV_COLOR[a.severity] || C.dim}`,
                                    marginBottom: 3, background: C.s2, borderRadius: '0 3px 3px 0' }}>
                <span style={{ color: SEV_COLOR[a.severity] || C.text }}>{a.severity}</span>
                {' · '}{a.primary} × {a.secondary}
                {' · '}{(a.missDistanceMeters / 1000).toFixed(1)} km
                {' · '}Pc {fmtPc(a.probabilityOfCollision)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Step 3 : Résultats ───────────────────────────────────────────────────────────
function StepResults({ state, dispatch }) {
  const [filter, setFilter]     = useState('');
  const [sortCol, setSortCol]   = useState('riskLevel');
  const [sortDir, setSortDir]   = useState(-1);
  const [sevFilter, setSevFilter] = useState('ALL');

  const filtered = useMemo(() => {
    let rows = state.results;
    if (sevFilter !== 'ALL') rows = rows.filter(r => r.severity === sevFilter);
    if (filter.trim()) {
      const q = filter.toLowerCase();
      rows = rows.filter(r =>
        r.name1?.toLowerCase().includes(q) ||
        r.name2?.toLowerCase().includes(q) ||
        String(r.norad1).includes(q) ||
        String(r.norad2).includes(q)
      );
    }
    return [...rows].sort((a, b) => {
      const va = a[sortCol] ?? 0;
      const vb = b[sortCol] ?? 0;
      return sortDir * (va < vb ? -1 : va > vb ? 1 : 0);
    });
  }, [state.results, filter, sortCol, sortDir, sevFilter]);

  function toggleSort(col) {
    if (col === sortCol) setSortDir(d => -d);
    else { setSortCol(col); setSortDir(-1); }
  }

  const TH = ({ col, children }) => (
    <th onClick={() => toggleSort(col)}
        style={{ padding: '5px 8px', cursor: 'pointer', userSelect: 'none',
                 color: sortCol === col ? C.blue : C.text2, fontWeight: 600,
                 fontSize: 10, textAlign: 'left', whiteSpace: 'nowrap' }}>
      {children}{sortCol === col ? (sortDir === -1 ? ' ↓' : ' ↑') : ''}
    </th>
  );

  const counts = useMemo(() => ({
    CRITICAL: state.results.filter(r => r.severity === 'CRITICAL').length,
    HIGH:     state.results.filter(r => r.severity === 'HIGH').length,
    MEDIUM:   state.results.filter(r => r.severity === 'MEDIUM').length,
    LOW:      state.results.filter(r => r.severity === 'LOW').length,
  }), [state.results]);

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <SectionTitle style={{ margin: 0 }}>
          {state.results.length} conjonctions · {state.pairsScreened.toLocaleString()} paires
        </SectionTitle>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map(s => (
            <TabBtn key={s} active={sevFilter === s} onClick={() => setSevFilter(s)}
                    color={s !== 'ALL' ? SEV_COLOR[s] : undefined}>
              {s === 'ALL' ? `Tous (${state.results.length})` : `${s} (${counts[s] || 0})`}
            </TabBtn>
          ))}
          <input
            type="text" placeholder="Filtrer…" value={filter}
            onChange={e => setFilter(e.target.value)}
            style={inpStyle({ width: 140 })}
          />
        </div>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
          <thead>
            <tr style={{ borderBottom: `1px solid ${C.border2}` }}>
              <TH col="riskLevel">Risque</TH>
              <TH col="severity">Sévérité</TH>
              <TH col="name1">Primaire</TH>
              <TH col="name2">Secondaire</TH>
              <TH col="tca">TCA</TH>
              <TH col="missDistKm">Distance</TH>
              <TH col="relVelKms">Vitesse rel.</TH>
              <TH col="pc">Pc</TH>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r, i) => (
              <tr key={i}
                  style={{ borderBottom: `1px solid ${C.border}`,
                           background: i % 2 === 0 ? 'transparent' : C.s2 }}>
                <td style={{ padding: '5px 8px' }}>
                  <span style={{ color: RISK_COLOR[r.riskLevel] || C.text2, fontWeight: 700 }}>
                    {'█'.repeat(r.riskLevel || 0)}{'░'.repeat(5 - (r.riskLevel || 0))}
                  </span>
                </td>
                <td style={{ padding: '5px 8px' }}>
                  <span style={{ color: SEV_COLOR[r.severity] || C.text2, fontWeight: 700,
                                 fontSize: 10 }}>
                    {r.severity}
                  </span>
                </td>
                <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>
                  <div style={{ color: C.text }}>{r.name1}</div>
                  <div style={{ color: C.text2, fontSize: 10 }}>{r.norad1}</div>
                </td>
                <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>
                  <div style={{ color: C.text }}>{r.name2}</div>
                  <div style={{ color: C.text2, fontSize: 10 }}>{r.norad2}</div>
                </td>
                <td style={{ padding: '5px 8px', color: C.text2, whiteSpace: 'nowrap', fontSize: 10 }}>
                  {fmtDate(r.tca)}
                </td>
                <td style={{ padding: '5px 8px', color: r.missDistKm < 1 ? C.red : C.text,
                             fontWeight: r.missDistKm < 1 ? 700 : 400 }}>
                  {fmtDist(r.missDistKm)}
                </td>
                <td style={{ padding: '5px 8px', color: C.text2 }}>
                  {r.relVelKms != null ? `${r.relVelKms.toFixed(2)} km/s` : '—'}
                </td>
                <td style={{ padding: '5px 8px', color: C.text2, fontSize: 10 }}>
                  {fmtPc(r.pc)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div style={{ textAlign: 'center', padding: 24, color: C.text2 }}>
            Aucun résultat
          </div>
        )}
      </div>
    </div>
  );
}

// ── Step 4 : Sélection ───────────────────────────────────────────────────────────
function StepSelect({ state, dispatch }) {
  const evtKey = e => `${e.norad1}:${e.norad2}:${e.tcaMs}`;
  const selectedKeys = useMemo(() => new Set(state.selectedEvents.map(evtKey)), [state.selectedEvents]);

  const critCount = state.results.filter(r => r.severity === 'CRITICAL').length;
  const highCount = state.results.filter(r => r.severity === 'HIGH').length;

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <SectionTitle style={{ margin: 0 }}>
          {state.selectedEvents.length} / {state.results.length} sélectionnés
        </SectionTitle>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <Btn small variant="ghost" onClick={() => dispatch({ type: 'SELECT_HIGH_RISK' })}>
            ⚡ Risque ≥ 4 ({state.results.filter(r => (r.riskLevel || 0) >= 4).length})
          </Btn>
          <Btn small variant="ghost" onClick={() => dispatch({ type: 'SELECT_ALL' })}>
            Tout sélectionner
          </Btn>
          <Btn small variant="ghost" onClick={() => dispatch({ type: 'CLEAR_SELECTION' })}>
            Effacer
          </Btn>
        </div>
      </div>

      {(critCount > 0 || highCount > 0) && (
        <div style={{ color: C.orange, fontSize: 11, marginBottom: 10,
                      padding: '6px 10px', background: 'rgba(251,138,48,0.08)',
                      borderRadius: 4, borderLeft: `3px solid ${C.orange}` }}>
          ⚠ {critCount > 0 && `${critCount} CRITICAL`}
          {critCount > 0 && highCount > 0 && ' · '}
          {highCount > 0 && `${highCount} HIGH`}
          {' '}— recommandé pour le rapport
        </div>
      )}

      <div style={{ maxHeight: 400, overflow: 'auto' }}>
        {state.results.map((r, i) => {
          const key = evtKey(r);
          const sel = selectedKeys.has(key);
          return (
            <label key={i}
                   style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer',
                            padding: '8px 10px', borderRadius: 4, marginBottom: 4,
                            background: sel ? `${C.s2}` : 'transparent',
                            border: `1px solid ${sel ? C.border2 : 'transparent'}` }}>
              <input
                type="checkbox" checked={sel}
                onChange={() => dispatch({ type: 'TOGGLE_EVENT', event: r })}
                style={{ marginTop: 2, accentColor: C.blue, flexShrink: 0 }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ color: SEV_COLOR[r.severity] || C.text, fontWeight: 700,
                                 fontSize: 10 }}>
                    {r.severity}
                  </span>
                  <span style={{ color: C.text, fontSize: 11 }}>
                    {r.name1} × {r.name2}
                  </span>
                  <span style={{ color: C.text2, fontSize: 10 }}>
                    {r.norad1} · {r.norad2}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 16, marginTop: 3, fontSize: 10, color: C.text2 }}>
                  <span>TCA : {fmtDate(r.tca)}</span>
                  <span>Δr : {fmtDist(r.missDistKm)}</span>
                  <span>Pc : {fmtPc(r.pc)}</span>
                </div>
              </div>
              <span style={{ color: RISK_COLOR[r.riskLevel] || C.dim, fontSize: 12,
                             fontWeight: 700, flexShrink: 0 }}>
                R{r.riskLevel || 0}
              </span>
            </label>
          );
        })}
      </div>

      {state.selectedEvents.length === 0 && (
        <div style={{ color: C.orange, fontSize: 10, marginTop: 8 }}>
          ⚠ Sélectionner au moins un événement pour générer le rapport
        </div>
      )}
    </div>
  );
}

// ── Step 5 : Rapport ─────────────────────────────────────────────────────────────
function StepDeliver({ state, dispatch }) {
  const pollRef = useRef(null);

  // Cleanup
  useEffect(() => {
    return () => clearInterval(pollRef.current);
  }, []);

  async function generateReport() {
    if (state.generating) return;
    dispatch({ type: 'START_GENERATE' });

    const params = {
      primarySatnums:    state.primarySats.map(s => s.satnum),
      primaryWatchlist:  state.primaryWatchlist || undefined,
      screenAgainst:     state.screenAgainst,
      screenWatchlist:   state.screenWatchlist  || undefined,
      windowDays:        Math.ceil(state.hours / 24),
      observerName:      state.observerName     || undefined,
      observerLat:       state.observerLat,
      observerLon:       state.observerLon,
      selectedEvents:    state.selectedEvents,
    };

    try {
      const job = await apiFetch('/api/reports/generate', {
        method: 'POST',
        body:   JSON.stringify({ reportId: 'force-protection', params }),
      });
      dispatch({ type: 'SET_GEN_JOB', jobId: job.id });
      // Poll until done
      pollRef.current = setInterval(async () => {
        try {
          const j = await apiFetch(`/api/reports/jobs/${job.id}`);
          if (j.status === 'done') {
            clearInterval(pollRef.current);
            dispatch({ type: 'REPORT_READY' });
          } else if (j.status === 'error') {
            clearInterval(pollRef.current);
            dispatch({ type: 'GEN_ERR', error: j.error || 'Erreur lors de la génération' });
          }
        } catch (err) {
          clearInterval(pollRef.current);
          dispatch({ type: 'GEN_ERR', error: err.message });
        }
      }, 2000);
    } catch (err) {
      dispatch({ type: 'GEN_ERR', error: err.message });
    }
  }

  const primary = state.primarySats.length > 0
    ? state.primarySats.map(s => s.name).join(', ')
    : state.primaryWatchlist || '—';

  return (
    <div style={{ maxWidth: 480 }}>
      <SectionTitle>Générer le rapport</SectionTitle>

      {/* Summary */}
      <div style={{ background: C.s2, borderRadius: 6, padding: '12px 14px',
                    marginBottom: 16, fontSize: 11, lineHeight: 2 }}>
        <Row label="Primaires"     value={primary} />
        <Row label="Événements"    value={`${state.selectedEvents.length} sélectionné(s)`} />
        <Row label="Fenêtre"       value={`${state.hours} h`} />
        <Row label="Méthode"       value="Foster-Akella (Chan Pc)" />
        {state.observerName && <Row label="Observateur" value={state.observerName} />}
      </div>

      {!state.generating && !state.reportReady && !state.genErr && (
        <Btn onClick={generateReport}
             disabled={state.selectedEvents.length === 0}
             style={{ fontSize: 13, padding: '10px 24px' }}>
          ▶ Générer le PDF
        </Btn>
      )}

      {state.generating && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <Spinner />
            <span style={{ color: C.blue }}>Compilation LuaLaTeX en cours…</span>
          </div>
          <div style={{ fontSize: 10, color: C.text2 }}>
            Job ID : {state.genJobId || '…'} · Vérification toutes les 2 s
          </div>
          <ProgressBar />
        </div>
      )}

      {state.genErr && (
        <div>
          <div style={{ color: C.red, background: 'rgba(240,83,83,0.1)',
                        borderRadius: 4, padding: '10px 14px', marginBottom: 12, fontSize: 11 }}>
            ⚠ {state.genErr}
          </div>
          <Btn onClick={generateReport}>↺ Réessayer</Btn>
        </div>
      )}

      {state.reportReady && state.genJobId && (
        <div>
          <div style={{ color: C.green, background: 'rgba(34,212,100,0.08)',
                        border: `1px solid ${C.green}`, borderRadius: 6,
                        padding: '12px 14px', marginBottom: 16, fontSize: 11 }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>✓ Rapport prêt</div>
            <div style={{ color: C.text2, fontSize: 10 }}>Job ID : {state.genJobId}</div>
          </div>
          <a
            href={`/api/reports/jobs/${state.genJobId}/pdf`}
            download
            style={{
              display: 'inline-block', padding: '10px 24px',
              background: C.green, color: '#000', borderRadius: 4,
              fontWeight: 700, fontSize: 13, textDecoration: 'none',
              fontFamily: "'IBM Plex Mono', monospace",
            }}>
            ⬇ Télécharger le PDF
          </a>
          <div style={{ marginTop: 16 }}>
            <Btn variant="ghost" onClick={generateReport}>
              ↺ Regénérer
            </Btn>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Shared sub-components ─────────────────────────────────────────────────────────

function Btn({ children, onClick, disabled, variant, small, style }) {
  const base = {
    padding:     small ? '4px 10px' : '7px 16px',
    borderRadius: 4,
    border:      variant === 'ghost' ? `1px solid ${C.border2}` : 'none',
    background:  variant === 'ghost' ? 'transparent' : disabled ? C.dim : C.blue,
    color:       disabled ? C.text2 : variant === 'ghost' ? C.text : '#fff',
    cursor:      disabled ? 'not-allowed' : 'pointer',
    fontSize:    small ? 10 : 12,
    fontFamily:  "'IBM Plex Mono', monospace",
    fontWeight:  600,
    opacity:     disabled ? 0.5 : 1,
    transition:  'background 0.15s',
    ...style,
  };
  return <button onClick={disabled ? undefined : onClick} style={base}>{children}</button>;
}

function TabBtn({ children, active, onClick, color }) {
  return (
    <button onClick={onClick} style={{
      padding: '3px 10px', borderRadius: 3, border: 'none', cursor: 'pointer',
      background: active ? (color || C.blue) : C.s2,
      color: active ? '#fff' : C.text2,
      fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", fontWeight: active ? 700 : 400,
      transition: 'all 0.12s',
    }}>
      {children}
    </button>
  );
}

function SatChip({ sat, onRemove }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5,
                   padding: '3px 8px', borderRadius: 3, background: C.s2,
                   border: `1px solid ${C.border2}`, fontSize: 10 }}>
      <span style={{ color: C.text }}>{sat.name}</span>
      <span style={{ color: C.text2 }}>{sat.satnum}</span>
      <span onClick={onRemove} style={{ color: C.red, cursor: 'pointer', fontWeight: 700,
                                        marginLeft: 2 }}>×</span>
    </span>
  );
}

function Chip({ children, color }) {
  return (
    <span style={{ display: 'inline-block', padding: '3px 10px', borderRadius: 3,
                   background: `${color}22`, color: color, border: `1px solid ${color}44`,
                   fontSize: 10, fontWeight: 700 }}>
      {children}
    </span>
  );
}

function SectionTitle({ children, style }) {
  return (
    <div style={{ fontWeight: 700, fontSize: 11, color: C.text2, letterSpacing: '0.08em',
                  textTransform: 'uppercase', marginBottom: 10, ...style }}>
      {children}
    </div>
  );
}

function FieldLabel({ children }) {
  return (
    <div style={{ color: C.text2, fontSize: 10, fontWeight: 600,
                  marginBottom: 4, marginTop: 10 }}>
      {children}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div style={{ display: 'flex', gap: 10 }}>
      <span style={{ color: C.text2, minWidth: 120 }}>{label}</span>
      <span style={{ color: C.text }}>{value}</span>
    </div>
  );
}

function Spinner() {
  return (
    <div style={{
      width: 14, height: 14, borderRadius: '50%', flexShrink: 0,
      border: `2px solid ${C.border2}`, borderTopColor: C.blue,
      animation: 'fpSpin 0.7s linear infinite',
    }} />
  );
}

function ProgressBar() {
  return (
    <div style={{ height: 3, background: C.border2, borderRadius: 2, overflow: 'hidden',
                  marginTop: 8 }}>
      <div style={{
        height: '100%', background: C.blue, borderRadius: 2,
        animation: 'fpSlide 1.4s ease-in-out infinite',
      }} />
    </div>
  );
}

function inpStyle(extra = {}) {
  return {
    background: C.s2, border: `1px solid ${C.border2}`, borderRadius: 4,
    color: C.text, fontFamily: "'IBM Plex Mono', monospace", fontSize: 11,
    padding: '5px 8px', outline: 'none', boxSizing: 'border-box', ...extra,
  };
}

// ── CSS animations (inject once) ─────────────────────────────────────────────────
if (typeof document !== 'undefined' && !document.getElementById('fp-cmd-styles')) {
  const s = document.createElement('style');
  s.id = 'fp-cmd-styles';
  s.textContent = `
    @keyframes fpSpin  { to { transform: rotate(360deg); } }
    @keyframes fpSlide { 0%{width:0;margin-left:0} 50%{width:60%;margin-left:20%} 100%{width:0;margin-left:100%} }
  `;
  document.head.appendChild(s);
}
