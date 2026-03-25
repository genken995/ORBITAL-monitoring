'use strict';
/**
 * lib/orbital-utils.js
 * Shared orbital mechanics utilities used across backend services.
 */

// ── Manoeuvrable satellite filter ─────────────────────────────────────────────
// Returns true if a satellite is capable of maneuvering (active payload or
// unknown). Returns false for debris, rocket bodies, and inactive objects.
//
// ~85% of the SpaceTrack catalog consists of debris / rocket bodies that cannot
// fire thrusters. Filtering them out:
//   • cuts the SACM candidate pool from ~30 000 to ~7 500 objects
//   • eliminates false-positive maneuver detections caused by atmospheric drag
//     on debris (drag changes SMA just like a burn does)
//   • reduces data/tle-history/ from ~30 000 to ~7 500 files
//
// Priority: objectType (satcat enrichment) > name heuristics > eccentricity
function isManoeuvrable(sat) {
  if (!sat) return false;

  // 1. Explicit object type set by satcat enrichment (most reliable)
  const ot = (sat.objectType || '').toUpperCase().trim();
  if (ot === 'DEBRIS')       return false;
  if (ot === 'ROCKET BODY')  return false;
  if (ot === 'TBA')          return true;   // unknown → include by caution
  if (ot === 'PAYLOAD')      return true;   // explicit payload → include

  // 2. Name-based heuristics (when objectType is not yet available)
  const name = (sat.name || '').toUpperCase().trim();

  // Debris fragment keywords
  if (name.includes(' DEB')      ||
      name.includes(' R/B')      ||
      name.includes(' COOLANT')  ||
      name.includes(' SHROUD')   ||
      name.includes(' TANK')     ||
      name.includes(' ADAPTER')  ||
      name.includes(' PLATFORM') ||
      name.includes(' PKG')      ) return false;

  // Rocket body name prefixes
  if (name.startsWith('CZ-')     ||
      name.startsWith('SL-')     ||
      name.startsWith('H-2')     ||
      name.startsWith('H-IIA')   ||
      name.startsWith('ARIANE')  ||
      name.startsWith('DELTA ')  ||
      name.startsWith('ATLAS ')  ||
      name.startsWith('SOYUZ ')  ||
      name.startsWith('PROTON ')  ) return false;

  // Fragment designators: e.g. "2021-001ABC" (year-NNN + ≥2 uppercase letters)
  if (/^\d{4}-\d{3}[A-Z]{2,}$/.test(name)) return false;

  // 3. Very high eccentricity → likely debris or GTO rocket stage
  const ecc = sat.ecc ?? sat.satrec?.ecco ?? 0;
  if (ecc > 0.5) return false;

  // 4. Default: include (prefer false negatives over false positives for
  //    a space command application — missing a real maneuver is worse than
  //    analyzing an extra payload)
  return true;
}

module.exports = { isManoeuvrable };
