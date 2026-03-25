'use strict';
/**
 * threat-matrix.js — Matrice de classification de menace satellite
 * Score multi-facteur 0–100 calibré pour la Suisse (contexte CHE).
 *
 * Composantes :
 *   S_capability × 0.35  — type de capteur
 *   S_origin     × 0.30  — pays / opérateur
 *   S_geometry   × 0.20  — géométrie du passage
 *   S_behavior   × 0.15  — comportement orbital récent
 *
 * Niveaux : CRITICAL (≥80) · HIGH (≥60) · ELEVATED (≥40) · LOW (≥20) · ROUTINE (<20)
 */

const WEIGHTS = { capability: 0.35, origin: 0.30, geometry: 0.20, behavior: 0.15 };

// ── Composante 1 : Capacité du capteur ──────────────────────────────────────
const CAP_BASE = {
  // Imagerie optique
  'IMINT': 95, 'EO-HR': 90, 'OPT': 75, 'RECON': 95,
  // SAR / Radar
  'SAR': 85, 'RADAR': 80,
  // Écoute électronique
  'SIGINT': 90, 'ELINT': 85, 'COMINT': 80, 'FERRET': 80,
  // Multi/hyper-spectral
  'MSI': 50, 'SWIR': 55, 'TIR': 60, 'HSI': 45,
  // Surveillance non-ISR
  'AIS': 30, 'ADS-B': 25, 'GNSS-RO': 15,
  // Navigation / communication
  'NAV': 10, 'COM': 15, 'RELAY': 10,
  // Science / météo
  'METEO': 5, 'SCIENCE': 5, 'TECH': 10,
  // Inconnu
  'UNKNOWN': 30, 'UNK': 30,
};

function scoreCapability(sat) {
  const type    = (sat.sensorType || '').toUpperCase();
  const mission = (sat.ucsPurpose || sat.mission || '').toUpperCase();

  let score = CAP_BASE[type] ?? CAP_BASE['UNK'];

  if (mission.includes('MILITARY') || mission.includes('RECONNAISSANCE')) score = Math.min(score + 10, 100);
  if (mission.includes('SURVEILLANCE')) score = Math.min(score + 5, 100);

  if (sat.resolution_m != null) {
    if (sat.resolution_m <= 0.3) score = Math.min(score + 10, 100);
    else if (sat.resolution_m <= 1.0) score = Math.min(score + 5, 100);
  }
  if (sat.agile === true) score = Math.min(score + 5, 100);

  return score;
}

// ── Composante 2 : Origine / Opérateur ──────────────────────────────────────
const COUNTRY_SCORE = {
  // Adversaires stratégiques
  'RUS': 90, 'CIS': 90, 'CIS/RUS': 90,
  'PRC': 85, 'CHN': 85, 'CHINA': 85,
  'PRK': 70, 'NKOR': 70,
  // Puissances ISR indépendantes
  'USA': 25, 'US': 25,
  'ISR': 45, 'IND': 30, 'JPN': 15, 'KOR': 15,
  'IRN': 55, 'IRI': 55,   // Iran
  'PAK': 20,              // Pakistan
  // Europe / alliés
  'FR': 10, 'FRA': 10, 'GER': 5, 'DEU': 5,
  'UK': 10, 'GBR': 10, 'ITA': 5, 'ESP': 5, 'TUR': 25,
  // Neutres / faible capacité
  'CHE': 0, 'BRA': 10, 'CAN': 5, 'AUS': 5,
  // Organisations
  'ESA': 5, 'EU': 5, 'NATO': 5,
};

function scoreOrigin(sat) {
  const country  = (sat.country || '').toUpperCase();
  const operator = (sat.operator || sat.userClass || '').toUpperCase();
  const name     = (sat.name || '').toUpperCase();

  let score = COUNTRY_SCORE[country] ?? 20; // inconnu = prudence

  // Multiplicateur par classe d'opérateur
  if (operator.includes('MIL') || operator.includes('MILITARY')) score = Math.min(score * 1.2, 100);
  else if (operator.includes('GOV') || operator.includes('GOVERNMENT')) score = Math.min(score * 1.1, 100);
  else if (operator.includes('CIV') || operator.includes('COMMERCIAL')) {
    // Pas de rabais pour les imageurs commerciaux sub-métriques (capacité réelle ISR)
    if (sat.resolution_m == null || sat.resolution_m >= 1.0) score = score * 0.7;
  }

  // Surcharges par nom de spacecraft
  if (/^COSMOS 2[5-9]\d{2}/.test(name))            score = 95;
  if (/^PERSONA/.test(name))                         score = 95;
  if (/^BARS-M/.test(name))                          score = 95;
  if (/^LIANA/.test(name) || /^LOTOS/.test(name))   score = 95;
  if (/^LUCH/.test(name) || /^OLYMP/.test(name))    score = 98;
  if (/^YAOGAN/.test(name))                          score = 90;
  if (/^GAOFEN/.test(name))                          score = 80;
  if (/^JILIN/.test(name))                           score = 75;
  if (/^SHIYAN/.test(name) || /^SJ-/.test(name))    score = 70;
  if (/^GSSAP/.test(name))                           score = 60;
  if (/^USA \d+/.test(name))                         score = Math.max(score, 50);
  if (/^NROL/.test(name))                            score = 55;
  if (/^OFEK/.test(name))                            score = 65;
  if (/^EROS/.test(name))                            score = 55;
  if (/^CSO/.test(name))                             score = 40;
  if (/^CERES/.test(name))                           score = 45;

  return Math.round(Math.min(score, 100));
}

// ── Composante 3 : Géométrie de passage ─────────────────────────────────────
function scoreGeometry(sat) {
  const elev     = sat.elevationDeg ?? sat.elevation ?? 0;
  const alt      = sat.altKm ?? sat.altitude ?? 999;
  const duration = sat.passDuration ?? sat.durationMin ?? 0;

  let score = 0;

  // Élévation
  if      (elev >= 70) score += 40;
  else if (elev >= 50) score += 35;
  else if (elev >= 30) score += 25;
  else if (elev >= 15) score += 15;
  else if (elev >= 5)  score += 5;

  // Altitude
  if      (alt <= 300)  score += 30;
  else if (alt <= 500)  score += 25;
  else if (alt <= 700)  score += 20;
  else if (alt <= 1000) score += 10;
  else                  score += 5;

  // Durée du passage
  if      (duration >= 8) score += 20;
  else if (duration >= 5) score += 15;
  else if (duration >= 3) score += 10;
  else if (duration >  0) score += 5;

  if (sat.illuminated === true) score += 10;

  return Math.min(score, 100);
}

// ── Composante 4 : Comportement orbital récent ───────────────────────────────
// maneuverSummary: dict { [norad]: { severity, ts, type, isInspector } }
// Built by overflight.service.js from the last 200 maneuvers and passed to the
// SGP4 worker each tick to activate this previously-dead 15% weight component.
function scoreBehavior(sat, maneuverSummary) {
  let score = 0;

  const entry = maneuverSummary && maneuverSummary[String(sat.satnum)];
  if (entry) {
    const ageMs = Date.now() - new Date(entry.ts).getTime();
    if (ageMs < 86_400_000) {
      score += 40;
      if (entry.severity === 'HIGH') score += 20;
    } else if (ageMs < 7 * 86_400_000) {
      score += 20;
    }
    if (entry.type && entry.type.includes('out-of-plane')) score += 15;
    if (entry.isInspector) score += 25;
  }

  if (sat.rpoActive)   score += 30;
  if (sat.isInspector) score += 25;

  return Math.min(score, 100);
}

// ── Score final ──────────────────────────────────────────────────────────────
// maneuverSummary: dict { [norad]: { severity, ts, type, isInspector } }
// _threatCap / _threatOrg: pre-computed static components (from tles.service.js)
function computeThreatScore(sat, maneuverSummary) {
  const sCap = sat._threatCap != null ? sat._threatCap : scoreCapability(sat);
  const sOrg = sat._threatOrg != null ? sat._threatOrg : scoreOrigin(sat);
  const sGeo = scoreGeometry(sat);
  const sBeh = scoreBehavior(sat, maneuverSummary || null);

  const raw   = WEIGHTS.capability * sCap
              + WEIGHTS.origin     * sOrg
              + WEIGHTS.geometry   * sGeo
              + WEIGHTS.behavior   * sBeh;
  const score = Math.round(raw);

  const level =
    score >= 80 ? 'CRITICAL' :
    score >= 60 ? 'HIGH'     :
    score >= 40 ? 'ELEVATED' :
    score >= 20 ? 'LOW'      : 'ROUTINE';

  return {
    score,
    level,
    breakdown: {
      capability: { score: sCap, weight: WEIGHTS.capability, weighted: Math.round(WEIGHTS.capability * sCap) },
      origin:     { score: sOrg, weight: WEIGHTS.origin,     weighted: Math.round(WEIGHTS.origin     * sOrg) },
      geometry:   { score: sGeo, weight: WEIGHTS.geometry,   weighted: Math.round(WEIGHTS.geometry   * sGeo) },
      behavior:   { score: sBeh, weight: WEIGHTS.behavior,   weighted: Math.round(WEIGHTS.behavior   * sBeh) },
    },
  };
}

module.exports = { scoreCapability, scoreOrigin, scoreGeometry, scoreBehavior, computeThreatScore };
