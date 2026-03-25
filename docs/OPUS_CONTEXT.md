# ORBITAL — Contexte complet pour Claude Opus
> Document de briefing : architecture, implémentation, fonctionnalités, GUI et axes d'amélioration.
> Généré le 2026-03-25. Serveur live sur `http://localhost:8080`.

---

## 0. Vue d'ensemble rapide

**ORBITAL** est un tableau de bord d'opérations spatiales en temps réel conçu pour un opérateur suisse unique. Il combine :

- **753 satellites** visibles actuellement depuis Berne (sur 30 374 dans le catalogue)
- Matrice de menace à 5 niveaux (CRITICAL / HIGH / ELEVATED / LOW / ROUTINE) — calibrée contexte CHE
- Météo spatiale NOAA (Kp, R, S, G), lancements imminents, conjonctions orbitales
- Détection de manœuvres orbitales (100 détections dans le buffer, 30 374 satellites en historique)
- Visualiseur orbital 3D éducatif (Three.js, accessible sur `/orbital`)

**Stack** : Node.js 20+ / Express 5.1 / Vanilla JS (aucun framework frontend) / Leaflet 1.9.4 / satellite.js v5

**Screenshot principal :** `[INSÉRER screenshot de http://localhost:8080]`

---

## 1. Architecture globale

```
ORBITAL/
├── server.js                 ← Point d'entrée Express 5 (port 8080)
├── context.js                ← Injection de dépendances (DI container)
├── config.json               ← Config observateur/timings/threat
├── lib/
│   ├── threat-matrix.js      ← Scoring multi-facteur 0–100 (pur JS, require())
│   ├── orbital-utils.js      ← SGP4 helpers, TLE parsing
│   ├── response-cache.js     ← Cache réponses API
│   ├── runtime-credentials.js← Gestion credentials (SpaceTrack, etc.)
│   └── providers/
│       ├── spacetrack-client.js  ← API SpaceTrack.org
│       ├── celestrak-client.js   ← API CelesTrak
│       ├── mccants-client.js     ← Catalogue amateur McCants
│       └── spacebook-client.js   ← Spacebook
├── backend/
│   ├── workers/
│   │   └── sgp4.worker.js    ← Thread Worker SGP4 (propagation 1 Hz)
│   ├── services/             ← 20 services métier
│   └── routes/               ← 13 modules de routes Express
├── public/
│   ├── index.html            ← Dashboard principal (1610 lignes)
│   ├── css/                  ← 8 fichiers CSS modulaires
│   ├── modules/              ← 22 modules JS frontend
│   └── orbital/              ← Visualiseur 3D (Three.js r128)
├── TLE/                      ← Fichiers TLE locaux (TEMP_*_latest_TLE_for_all.txt)
└── data/
    ├── cache/                ← Cache réponses providers
    ├── history/              ← ops_history.json, sitreps/
    └── tle-history/          ← Historique TLE par satellite (~983 MB)
```

### Flux de données principal

```
CelesTrak / SpaceTrack / McCants
        │  (6h / 8h / refresh manuel)
        ▼
tles.service.js
  ├── _mergeIntoMap()       additive merge, conserve métadonnées
  ├── _rebuildMissingSatrecs()  satrec lazily rebuilds
  └── _precomputeThreatStatics() _threatCap + _threatOrg précalculés
        │
        ▼ (1 Hz tick via scheduler.js)
overflight.service.js
  ├── build maneuverSummary dict
  └── worker.postMessage({ tles, observer, visibility, maneuverSummary })
        │
        ▼ (Worker Thread isolé)
sgp4.worker.js
  ├── SGP4 propagation (satellite.js)
  ├── Elevation / azimuth filter
  └── computeThreatScore(sat, maneuverSummary) → score 0–100
        │
        ▼
state.overhead.sats[] → /api/overhead → SSE → frontend modules
```

---

## 2. Services backend (20 services)

| Service | Fichier | Rôle | Taille |
|---------|---------|------|--------|
| **tles** | tles.service.js | TLE catalog, merge, cache, CelesTrak/SpaceTrack | 638 L |
| **tleHistory** | tle-history.service.js | Historique TLE par satellite | 444 L |
| **maneuver** | maneuver.service.js | Détection manœuvres orbitales (z-score) | 429 L |
| **sitrep** | sitrep.service.js | Rapports SITREP quotidiens | 381 L |
| **screening** | local-screening.service.js | Screening orbital local | 370 L |
| **fragmentation** | fragmentation.service.js | Modélisation débris | 319 L |
| **export** | export.service.js | Génération rapports PNG/PDF | 278 L |
| **webhook** | webhook.service.js | Webhooks C2 + SSE broadcast | 274 L |
| **rpo** | rpo.service.js | Relative Position Object (proximité) | 263 L |
| **ucs** | ucs.service.js | Catalogue UCS (Union of Concerned Scientists) | 325 L |
| **overflight** | overflight.service.js | Passages satellite + threat pipeline | 151 L |
| **weather** | weather.service.js | NOAA Kp, R, S, G indices | — |
| **launches** | launches.service.js | Launch Library 2 | — |
| **conjunction** | conjunction.service.js | CDM / SOCRATES | — |
| **confidence** | confidence.service.js | Score confiance opérationnelle | — |
| **satcat** | satcat.service.js | Catalogue satellite (SATCAT) | — |
| **gpsjam** | gpsjam.service.js | GPS Jamming/Spoofing (gpsjam.org) | — |
| **watchlist** | watchlist.service.js | Listes de surveillance utilisateur | — |
| **constellation** | constellation.service.js | Santé constellations (Starlink, etc.) | — |
| **vulnerability** | vulnerability.service.js | Risques fragmentation | — |

---

## 3. Matrice de menace (système central)

### Formule

```
THREAT_SCORE = 0.35 × S_capability
             + 0.30 × S_origin
             + 0.20 × S_geometry
             + 0.15 × S_behavior
```

| Score | Niveau | Couleur CSS |
|-------|--------|-------------|
| ≥ 80 | CRITICAL | `#f05353` rouge + pulse |
| 60–79 | HIGH | `#fb6b3c` orange-rouge |
| 40–59 | ELEVATED | `#fb8a30` orange |
| 20–39 | LOW | `#eab308` jaune |
| < 20 | ROUTINE | `#64748b` gris |

### Données live actuelles (2026-03-25 09:14 UTC)

```
COSMOS 2541    (Russia · RECON)  → HIGH      71/100  Elev  74.3°  Alt 28294 km
YAOGAN-31 01B  (China  · ELINT)  → HIGH      66/100  Elev  50.7°  Alt   945 km
YAOGAN-36 05A  (UNK    · RECON)  → HIGH      66/100  Elev   5.9°  Alt   497 km
YAOGAN-31 01A  (China  · ELINT)  → HIGH      64/100  Elev  45.4°  Alt   956 km
COSMOS 2528    (Russia · ELINT)  → HIGH      63/100  Elev  27.3°  Alt   918 km
LKW-1          (China  · OPT )   → HIGH      62/100  Elev   7.4°  Alt   499 km
```

**753 satellites** visibles — tous ELEVATED+ dans l'exemple ci-dessus.

### Implémentation — `lib/threat-matrix.js`

```javascript
// Scores pays (contexte CHE — Suisse neutre hors OTAN)
RUS: 90, PRC/CHN: 85, PRK: 70, IRN: 55, ISR: 45
IND: 30, USA: 25, PAK: 20, TUR: 25
UK/FRA: 10, DEU/ITA: 5, CHE: 0, Inconnu: 20

// Surcharges nominales
LUCH/OLYMP: 98, COSMOS 25xx-29xx/PERSONA/BARS-M: 95
YAOGAN: 90, GAOFEN: 80, JILIN: 75, SJ-/SHIYAN: 70
GSSAP: 60, NROL/EROS: 55, OFEK: 65, USA NNN: max(pays, 50)

// Rabais commercial uniquement si resolution >= 1m (pas de rabais pour imageurs sub-métriques)
```

### Optimisations P0/P1 implémentées

- **P0** : `maneuverSummary` dict `{[norad]: {severity, ts, type}}` passé du main thread au SGP4 Worker chaque tick → S_behavior n'est plus systématiquement 0
- **P1** : `_precomputeThreatStatics()` précalcule `_threatCap` + `_threatOrg` à chaque merge TLE → évite regex + lookup à 1 Hz sur 30 000 satellites
- **P1** : Invalidation `_threatCap:null` / `_threatOrg:null` dans `_mergeIntoMap()` quand TLE est mis à jour

---

## 4. Interface graphique — Layout complet

### Vue principale (`/`)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ STATUSBAR (24px)                                                            │
│  ⬡ ORBITAL  [UTC]  [SSE●]  │  MÉTÉO SPA. [Kp] [R0] [S0] [G0]  [CONST]  │  │
│  OPS —  [ST][CT][WX][LL2][CJ]  [⬡SITREP] [3D][UCS][TLE][SDA][📊Plots][⚙] │
├─────────────────────────────────────────────────────────────────────────────┤
│                          MAIN AREA                                          │
│  ┌──────────────────────────────┐  ┌──────────────────────────────────────┐│
│  │     MAP (#threat-map)        │  │   DETAIL PANEL (#sat-detail)         ││
│  │     Leaflet 1.9.4            │  │   ┌─ Header: badge + NORAD + pays ─┐ ││
│  │     Markers colorés par      │  │   │ ⬡ SITREP  🔍 Identification    │ ││
│  │     niveau de menace         │  │   │ ⚠ Éval. menace (score + bars)  │ ││
│  │     Rings élévation 10/30/60°│  │   │ 📍 Position actuelle           │ ││
│  │     Ground tracks (traces)   │  │   │ 🔭 Depuis l'observateur        │ ││
│  │     GPS Jamming overlay      │  │   │ 🕐 Prochains passages          │ ││
│  │     Launch corridors         │  │   │ 🔀 Manœuvres récentes          │ ││
│  │                              │  │   │ ⚡ Actions rapides             │ ││
│  │  [CONTRÔLES]                 │  │   │ 🌐 Voir 3D / 📊 Plots Studio   │ ││
│  │  Sats|Élév|Corridors|GPSJAM  │  │   └───────────────────────────────┘ ││
│  │  Traces|Refresh: 3s          │  │                                      ││
│  │  Tout|≥ELEV|≥HIGH|CRIT       │  │   [Fermer ✕]                        ││
│  │  Dark|Satellite|Hybride|OSM  │  │                                      ││
│  │                              │  │                                      ││
│  │  [LÉGENDE] [STATUSBAR]       │  │                                      ││
│  └──────────────────────────────┘  └──────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────────────────────┘
```

**Screenshot carte principale :** `[INSÉRER screenshot carte avec satellites colorés]`

---

### Panel de détail satellite (`#sat-detail`)

Ouvert par clic sur un marqueur carte ou `UI.openDetail(sat)`. 7 sections :

1. **Header** : badge CRITICAL/HIGH/ELEVATED/LOW/ROUTINE + type capteur + NORAD + pays
2. **🔍 Identification** : capteur, source TLE, âge TLE, pays
3. **⚠ Évaluation de menace** : score 0–100 + barres Cap/Org/Geo/Beh
4. **📍 Position actuelle** : lat/lon/altitude
5. **🔭 Depuis l'observateur** : élévation, azimut, distance sol, distance slant
6. **🕐 Prochains passages** (24h) : heure lever/coucher, élévation max, durée
7. **🔀 Manœuvres récentes** : fetch async `/api/maneuvers/:norad` (severity + type + ΔV)
8. **⚡ Actions rapides** : 3D | Plots Studio | Copier NORAD + shortcuts `[G]` `[P]` `[Esc]`

**Screenshot panel détail :** `[INSÉRER screenshot panel détail avec CRITICAL satellite ouvert]`

---

### Menu contextuel clic-droit sur marqueur carte

```
┌────────────────────┐
│ COSMOS 2528        │  ← nom coloré
├────────────────────┤
│ 🔍 Détails         │
│ 🌐 3D Orbital      │
│ 📊 Plots Studio    │
│ 📋 Copier NORAD    │
├────────────────────┤
│ 🔀 Manœuvres       │
└────────────────────┘
```

---

## 5. Modules frontend (22 fichiers)

### Modules ES6 (nouveaux, migration en cours)

| Module | Lignes | Rôle |
|--------|--------|------|
| `01-dom.js` | 339 | Core DOM : `UI.*`, panel toggles, sidebar, keyboard nav |
| `02-map.js` | 655 | Leaflet map : markers, tracks, overlays, context menu, threat filter |

### Modules legacy IIFE (numérotés 03–20)

| Module | Lignes | Rôle |
|--------|--------|------|
| `03-overhead.js` | — | Panel passages satellites |
| `04-weather.js` | — | Badges météo spatiale Kp/R/S/G |
| `05-launches.js` | — | Ticker lancements à venir |
| `06-conjunctions.js` | — | Panel conjonctions orbitales |
| `07-statusbar.js` | — | Mise à jour barre de statut |
| `08-startup.js` | 275 | Fetch initial `/api/status`, SSE, timers |
| `09-detail.js` | 372 | Panel détail satellite (7 sections) |
| `10-settings.js` | — | Modal paramètres / credentials |
| `11-confidence.js` | — | Modal score confiance OPS |
| `12-ticker.js` | — | Système d'alertes ticker |
| `13-opslog.js` | — | Journal opérationnel |
| `14-gpsjam.js` | — | Panel GPS Jamming |
| `15-sda.js` | **1208** | **SDA Command Center** (le + grand) |
| `17-ucs-catalog.js` | 738 | Catalogue UCS avec filtres |
| `18-tle-catalog.js` | 925 | Catalogue TLE, recherche, historique |
| `19-altitude-plot.js` | 634 | Plots altitude (ancien) |
| `20-plots-studio.js` | **1543** | **Plots Studio** (le + grand) |

---

## 6. Module SDA (`15-sda.js`) — 1208 lignes

Overlay fullscreen construit dynamiquement (0 dépendance HTML statique). 5 onglets :

### Onglet Watchlists
- CRUD listes de surveillance utilisateur
- Vue détail par watchlist avec satellites, alertes, notes

### Onglet Manœuvres
- 100 manœuvres détectées (buffer courant)
- Exemple de données live :
  ```
  HYDROGNSS-1    (66762) MEDIUM | altitude raise  ΔA=+2.57 km  dV=1.4 m/s
  CMS-03 GSAT-7R (66311) MEDIUM | RAAN drift       ΔRAAN=-31.9°
  SDA_1665       (65975) LOW    | altitude lower   ΔA=-1.53 km  dV=0.8 m/s
  ```
- Filtres : severity (ALL/CRITICAL/HIGH/MEDIUM/LOW) + type (in-plane/out-of-plane) + watchlist only
- Vue cards / vue table
- Bouton "▶ Analyser" → POST `/api/maneuvers/run` → SACM (Space Activity Change Monitor)

### Onglet Constellations
- Santé par constellation (Starlink, OneWeb, Iridium, GPS, Galileo, Glonass, Beidou)
- Indicateurs : nominal / degraded / critical

### Onglet Screening
- Screening orbital local (algorithmes `local-screening.service.js`)
- Détection RPO (Relative Position Objects)

### Onglet SITREP
- Rapport de situation quotidien généré par `sitrep.service.js`
- Export PDF/ZIP

**Screenshot SDA :** `[INSÉRER screenshot SDA — onglet Manœuvres]`

---

## 7. Module Plots Studio (`20-plots-studio.js`) — 1543 lignes

Overlay fullscreen. Ouvre automatiquement le bon preset selon le type de satellite.

### Presets disponibles

| ID | Nom | Séries |
|----|-----|--------|
| `altitude` | 📈 Altitude Evolution | apogee, meanAlt, perigee |
| `geo-lon` | 🌐 GEO Longitude Drift | geoLon (subsatellite longitude) |
| `inc-time` | 📐 Inclination vs Time | inc |
| `ecc-time` | ⭕ Eccentricity vs Time | ecc |
| `raan-time` | 🧭 RAAN vs Time | raan |
| `sma-time` | 📏 Semi-major Axis | sma |
| `period` | ⏱ Orbital Period | period |
| **`threat`** | **⚠ Threat Score vs Time** | **threatScore** ← nouveau |

### GEO Longitude Drift (preset spécial)
- Vue X = longitude (-180° à +180°), Y = temps (plus récent en haut)
- Fond = carte du monde équirectangulaire (polygones continents embarqués)
- Subsatellite longitude : `geoLon = (RAAN + argp + M - GMST) mod 360`
- Zoom/pan : scroll = zoom longitude, Ctrl+scroll = zoom temps

### Threat Score vs Time
- Compute client-side : cap+org depuis `/api/tles/:norad`, geo depuis altitude historique
- Annotations horizontales : CRITICAL/HIGH/ELEVATED/LOW en tirets colorés
- Utile pour visualiser l'impact d'un changement d'altitude sur le score

### Builder custom
- Checkboxes sur tous les PARAMS disponibles
- Sauvegarde presets personnalisés (localStorage)
- Export PNG (canvas → blob → `/api/plots/save`)

**Screenshot Plots Studio :** `[INSÉRER screenshot Plots Studio — preset altitude + GEO lon]`

---

## 8. Visualiseur orbital 3D (`/orbital`)

Application Three.js standalone dans `/public/orbital/index.html`.

### Fonctionnalités implémentées (~7000 lignes, fichier unique)

| Catégorie | Fonctionnalités |
|-----------|-----------------|
| **Orbite** | 6 sliders éléments orbitaux (a, e, i, Ω, ω, M₀), rebuild temps-réel |
| **Presets** | LEO ISS, SSO, MEO GPS, GTO, GEO, Molniya + CUSTOM |
| **SGP4** | Import TLE → `satellite.js` sgp4, badge vert "SGP4" |
| **CelesTrak** | Modal → catégories (stations/météo/GPS/Iridium/Starlink/actif) → liste TLE |
| **Compare** | Orbite B (orange) avec sliders indépendants |
| **Soleil** | Sphère à l'échelle (109×R_T), PointLight dynamique, éclipse (arc rouge) |
| **J₂** | Précession RAAN en temps réel |
| **SSO** | Simulation (1s réel = 1j sim), synchronisation Sun↔RAAN |
| **Ground Track** | Canvas 2D équirectangulaire, N orbites, rotation Terre |
| **Hohmann** | Transfer demi-ellipse en tirets jaunes, ΔV live, animation 5 phases |
| **Plane Change** | Animation 4 phases, trigonométrie sphérique, flèches vecteurs |
| **2D Diagram** | Canvas indépendant, sliders a/e/θ, 12 métriques, vis-viva |
| **Vecteurs** | Vitesse (cyan) + accélération (rouge) ArrowHelper |
| **Tutorial** | 5 tutoriels × 4-5 étapes, auto-actions |
| **Export** | PNG download (preserveDrawingBuffer) |
| **Stations sol** | ECI elevation, fenêtres AOS/LOS, sphères sur Terre |
| **UTC Clock** | Barre top : UTC + Julian Date + badge SGP4/KEPLER |
| **Derived Values** | Période T, h_p, h_a, v_p, v_a, v_current, énergie (panneau collapsible) |
| **Live Formulas** | Kepler 3, Vis-viva, Énergie orbitale avec valeurs injectées |
| **Mobile** | flex-wrap, @media max-width:900px |
| **Accessibilité** | aria-label sur tous les boutons |

**Screenshot 3D :** `[INSÉRER screenshot visualiseur 3D avec Hohmann + Soleil]`

---

## 9. API REST — Routes principales

```
GET  /api/status          → état complet (overhead + météo + providers + services)
GET  /api/overhead        → satellites visibles (753 actuellement, threatScore inclus)
GET  /api/health          → santé services (degraded = gpsjam error)
GET  /api/tles            → catalogue TLE (30 374 TLEs)
GET  /api/tles/status     → refresh status + quota SpaceTrack
GET  /api/tles/search?q=  → recherche satellite
GET  /api/tles/:satnum    → métadonnées satellite (country, sensorType, etc.)
GET  /api/tle-history/:n  → historique TLE par NORAD
GET  /api/maneuvers       → buffer manœuvres détectées (100 entrées)
GET  /api/maneuvers/:norad→ manœuvres pour un satellite
GET  /api/passes/:satnum  → prochains passages (24h)
GET  /api/groundtracks    → POST {satnums[]} → batch ground tracks
GET  /api/conjunctions    → conjonctions orbitales (CDM)
GET  /api/weather         → NOAA indices + forecast
GET  /api/launches        → lancements à venir (LL2)
GET  /api/config          → config observateur
GET  /api/events          → SSE stream (Server-Sent Events)
POST /api/maneuvers/run   → lancer SACM (Space Activity Change Monitor)
POST /api/tles/refresh    → refresh TLE manuel
POST /api/plots/save      → sauvegarder PNG plot
```

---

## 10. Configuration actuelle (`config.json`)

```json
{
  "observer": { "lat": 46.9480, "lon": 7.4474, "alt_m": 540, "name": "Berne" },
  "visibility": { "minElevationDeg": 5, "maxGroundDistKm": 2000, "observerRadiusDeg": 70 },
  "server": { "port": 8080, "host": "0.0.0.0" },
  "timings": {
    "overheadRefreshMs": 1000,
    "imagingTleRefreshMs": 21600000,
    "conjunctionRefreshMs": 28800000,
    "launchesRefreshMs": 900000,
    "spaceWeatherRefreshMs": 600000,
    "gpsJamRefreshMs": 21600000
  },
  "threat": {
    "weights": { "capability": 0.35, "origin": 0.30, "geometry": 0.20, "behavior": 0.15 },
    "thresholds": { "critical": 80, "high": 60, "elevated": 40, "low": 20 },
    "context": "CHE"
  }
}
```

---

## 11. État des providers (2026-03-25 09:14 UTC)

| Provider | Status | Rôle |
|----------|--------|------|
| SpaceTrack | unknown | TLEs complets + CDM (requiert credentials) |
| CelesTrak | unknown | Miroir TLE gratuit |
| NOAA | ✅ ok | Météo spatiale Kp/R/S/G |
| Launch Library 2 | ✅ ok | Lancements à venir |
| SOCRATES | ✅ ok | Conjonctions CDM |
| GPS Jam | ❌ error | gpsjam.org (données GPS jamming) |
| SpaceBook | unknown | Catalogue orbital |
| McCants | unknown | Catalogue amateur |

**Quota SpaceTrack** : 0/300 requêtes (pas encore authentifié)
**TLEs** : 30 374 (depuis cache local, âge 0.8h)

---

## 12. CSS — Architecture

```
public/css/
├── variables.css    ← Tokens CSS (--color-*, --font-*, --size-*)
├── base.css         ← Reset, typographie IBM Plex
├── layout.css       ← Grid, flexbox, zones principales
├── statusbar.css    ← Barre de statut, badges provider
├── panels.css       ← 787 L — panneau détail, sat-rows, threat colors, pulse animation
├── map.css          ← Leaflet overrides, markers, rings, labels
├── widgets.css      ← Boutons, inputs, spinners
└── modals.css       ← 1526 L — tous les modals (SDA, TLE, UCS, plots, settings)
```

**Classes clés threat matrix** :
```css
.satd-band.critical   { color: #f05353 }
.satd-band.high       { color: #fb6b3c }
.satd-band.elevated   { color: #fb8a30 }
.satd-band.low        { color: #eab308 }
.satd-band.routine    { color: #94a3b8 }

@keyframes pulse-critical { 0%,100% { opacity:0.95 } 50% { opacity:0.35 } }
.leaflet-interactive.pulse-critical { animation: pulse-critical 1.2s ease-in-out infinite }
```

---

## 13. Fichiers CSS hérités à surveiller

- `public/style.css` (108 Ko) — CSS monolithique legacy, conservé pour compatibilité
- Certains modules plus anciens (`dom.js`, `map.js`) sont des versions pré-migration

---

## 14. Problèmes connus et limitations actuelles

### Backend

1. **SpaceTrack non configuré** : Les credentials ne sont pas encore fournis → `status: unknown` pour ST, Spacebook, McCants. Le catalogue TLE est 100% local (TEMP_*.txt).

2. **GPSJam error** : Le provider gpsjam.org retourne des erreurs → la couche GPS Jamming est inactive.

3. **Conjonctions vides** : 0 conjonction détectée — soit SOCRATES ne retourne rien, soit les CDM ne sont pas encore chargées (nécessite SpaceTrack pour les CDM).

4. **maneuver.service detected30d=0** : Le SACM n'a pas tourné (`detected30d: 0`) — à lancer manuellement via SDA → "▶ Analyser".

5. **S_behavior = 0 pour la plupart des satellites** : Le maneuverSummary est maintenant passé au worker, mais la liste est vide si SACM n'a pas tourné. Le 15% behavior sera actif une fois SACM lancé.

6. **tleAgeHours: null** : Le champ n'est pas calculé dans le worker (toujours null dans les réponses overhead).

7. **`_threatOrg` non invalidé sur merge avec changement de nom** : Si un satellite change de nom lors d'un merge TLE (cas rare), `_threatOrg` n'est pas recalculé car `_threatOrg: null` est seulement appliqué dans `_mergeIntoMap()` lors de la mise à jour epoch.

### Frontend

8. **Module split incomplet** : `01-dom.js` et `02-map.js` sont en ES modules mais 20 autres modules sont des IIFEs. La migration ES6 est en cours, ce qui crée deux patterns de code coexistants.

9. **`dom.js` et `map.js` dupliqués** : Les fichiers `public/modules/dom.js` et `public/modules/map.js` (ancienne génération) coexistent avec `01-dom.js` et `02-map.js`. Risque de confusion.

10. **`public/style.css` 108 Ko** : CSS monolithique legacy en parallèle des 8 fichiers modulaires → risque de conflits de priorité.

11. **Threat filter buttons** : Les boutons `≥ELEV / ≥HIGH / CRIT` sur la carte filtrent l'affichage map mais n'affectent pas le panel de statut bottom-of-map (qui continue d'afficher tous les satellites).

12. **Tooltip compact** : Simplifié à 2 lignes, mais la décomposition `Cap XX · Org XX · Geo XX · Beh XX` est affichée sur la même ligne que le score — peut être difficile à lire en petit.

13. **Panel détail — `sectionActions` dans skeleton** : Les boutons "Actions rapides" apparaissent pendant le chargement des passes (skeleton), mais Plots Studio nécessite `_satname` qui n'est pas disponible dans le skeleton (car le nom est dans `sat`).

14. **`_computeHistoricalThreat` : pas de S_behavior** : Le preset "Threat Score vs Time" n'inclut pas la composante comportement (toujours 0) car l'historique des manœuvres par date n'est pas stocké côté frontend.

15. **SDA module** : Le plus gros module (1208 lignes IIFE) contient tout le SDA. Devrait être splitté en sous-modules par onglet.

### Performance

16. **30 374 TLEs passés au worker** : Chaque tick (1 Hz), le main thread sérialise jusqu'à 30 374 objets satellites et les envoie au worker. Seuls ~750 sont visibles. Pré-filtrer côté main thread avant postMessage réduirait drastiquement la taille du message.

17. **Worker reparse tous les TLEs** : `satellite.twoline2satrec()` est appelé à chaque tick pour chaque satellite (ligne 48 : `const satrec = s._satrec || satellite.twoline2satrec(s.line1, s.line2)`). Les `_satrec` ne survivent pas la sérialisation postMessage → pas de cache possible sans SharedArrayBuffer.

18. **SSE clients actifs : 2** : La connexion SSE est maintenue par 2 clients. Pas de problème actuellement, mais à monitorer si le nombre augmente.

---

## 15. Axes d'amélioration prioritaires pour Opus

### Architecture

**A1 — Pré-filtrage TLE avant postMessage**
```javascript
// overflight.service.js — avant postMessage
// Filtrer par bounding box grossière basée sur observerRadiusDeg avant d'envoyer
// ~750 sats → ~2000 sats candidats max au lieu de 30 374
```

**A2 — Finir la migration ES6 modules**
- Convertir `03-overhead.js` à `14-gpsjam.js` en modules ES6
- Supprimer `public/modules/dom.js` et `map.js` (ancienne génération)
- Structurer en `import/export` propres au lieu de `window.UI.*`

**A3 — Splitter `15-sda.js` en 5 modules**
```
15a-sda-watchlists.js
15b-sda-maneuvers.js
15c-sda-constellations.js
15d-sda-screening.js
15e-sda-sitrep.js
```

**A4 — Supprimer `public/style.css`**
- Identifier quelles règles sont encore utilisées uniquement par ce fichier
- Les migrer dans les fichiers CSS modulaires correspondants
- Éviter les conflits de spécificité

### Fonctionnalités

**F1 — tleAgeHours dans le worker**
```javascript
// sgp4.worker.js : calculer tleAgeHours depuis epochMs
const epochMs = /* parser depuis TLE line 1 */;
const tleAgeHours = epochMs ? +(((Date.now() - epochMs) / 3600000).toFixed(1)) : null;
```

**F2 — Alerte webhook CRITICAL**
```javascript
// webhook.service.js : POST si level === 'CRITICAL' et nouveau satellite
// Éviter le spam : tracker les satnums déjà alertés dans un Set + TTL 1h
```

**F3 — Tri SDA par threatScore**
```javascript
// 15-sda.js : trier les manœuvres détectées par score décroissant
// Ajouter colonne threatScore dans la vue table
```

**F4 — Threat filter → statusbar**
```javascript
// 02-map.js : MAP_API.update() — quand filtre actif, mettre à jour le statut
// "12 sats visibles / 753 total · 1 HIGH · 0 CRITICAL (filtre ≥HIGH actif)"
```

**F5 — S_behavior avec historique complet**
- Passer les manœuvres des 7 derniers jours (et pas seulement les 200 dernières) dans `maneuverSummary`
- Ou mieux : stocker `lastManeuver` par satellite dans `tles.service.js` pendant l'enrichissement

**F6 — Inspector flag automatique**
```javascript
// overflight.service.js : dans maneuverSummary, calculer isInspector
// en se basant sur config.maneuvers.surveillancePatterns
const isInspector = config.maneuvers.surveillancePatterns.some(p => sat.name.includes(p));
maneuverSummary[norad].isInspector = isInspector;
```

**F7 — Enrichissement résolution optique**
- Récupérer `resolution_m` depuis la base UCS ou SpaceTrack
- Permet au bonus `+10 si ≤0.3m` de s'appliquer aux imageurs commerciaux sub-métriques
- Actuellement `resolution_m` est toujours `null`

### GUI

**G1 — Panel Liste Satellites**
- Actuellement absent ! Aucune liste de tous les satellites visibles dans le panel gauche
- À ajouter : liste scrollable triée par threatScore, avec filtre textuel

**G2 — Mode sombre/clair**
- Toute l'app est en dark mode seulement (tokens CSS `--color-*` hardcodés dark)
- Ajouter un `data-theme="light"` avec variables CSS alternatives

**G3 — Responsive mobile**
- La carte et le panel détail sont côte à côte en `flex-row`
- Sur mobile (<768px) : empiler verticalement, panel détail en bottom sheet

**G4 — Toast notifications**
- Remplacer le `alert-ticker` par un système de toasts (bottom-right, auto-dismiss 4s)
- Priorités : CRITICAL → toast rouge permanent jusqu'au clic

**G5 — Heatmap threat sur la carte**
- Au lieu de seulement colorer les marqueurs, ajouter une option "heatmap" qui affiche une densité de menace en overlay Leaflet

**G6 — Mini-graph inline dans le panel détail**
- Afficher un sparkline altitude (7 jours) directement dans le panel détail
- Utilise les données de `/api/tle-history/:norad` déjà fetchées

**G7 — Légende carte complète**
- La légende actuelle (#map-legend) montre CRITICAL/WATCH/ROUTINE (ancien système 3 bandes)
- À mettre à jour pour le nouveau système 5 niveaux (CRITICAL/HIGH/ELEVATED/LOW/ROUTINE)

---

## 16. Sécurité — Points d'attention

1. **`esc()` dans le HTML templating** : Toutes les valeurs satellite sont échappées avec `esc()` dans `09-detail.js`. ✅
2. **Injection via nom satellite** : `sat.name` peut contenir des caractères spéciaux — à vérifier que tous les endroits qui utilisent `sat.name` l'échappent.
3. **CORS** : Pas de middleware CORS explicite — `/api/events` (SSE) est exposé sans restriction.
4. **Rate limiting** : Pas de rate limiting sur les routes API → risque de DoS local.
5. **Credentials en mémoire** : Les credentials SpaceTrack sont stockés en mémoire dans `runtime-credentials.js` et sur disque (fichier local). Pas de chiffrement.

---

## 17. Qualité du code — Observations

### Points forts
- Architecture DI claire (context.js)
- Merge TLE additive (jamais remplacement) — évite les pertes de métadonnées
- Pre-compute threat statics — optimisation proactive
- Worker thread isolé pour SGP4 — ne bloque pas la boucle principale
- Modules CSS modulaires (8 fichiers)
- `esc()` systématique dans les templates HTML

### Points à améliorer
- **Deux générations de modules** coexistent (IIFE + ES6) sans cohérence
- **`public/style.css` 108 Ko** non répertorié dans l'index CSS
- **`15-sda.js` monolithique** (1208 lignes) — difficile à maintenir
- **`20-plots-studio.js`** (1543 lignes) — bonne candidate pour split (draw + events + data)
- **Pas de tests** — 0 fichier `*.test.js` ou `*.spec.js` détecté
- **Pas de JSDoc** sur les fonctions publiques des services
- **`maneuver.detected30d=0`** — le SACM ne tourne pas automatiquement, seulement manuellement

---

## 18. Instructions pour Claude Opus

Voici ce que j'attends de toi :

### Priorité 1 — Corrections critiques
1. **Corriger la légende carte** (G7) : `#map-legend` affiche encore l'ancien système 3 bandes
2. **Corriger `tleAgeHours`** (F1) : Toujours `null` dans le worker — calculer depuis TLE line1
3. **Corriger `isInspector`** (F6) : Passer `isInspector` dans `maneuverSummary`

### Priorité 2 — Améliorations GUI importantes
4. **Ajouter la liste satellites** (G1) : Panel latéral gauche avec liste scrollable des satellites visibles, triée par threatScore
5. **Toast notifications** (G4) : Remplacer le ticker par des toasts
6. **Threat filter → statusbar** (F4) : Indiquer le filtre actif dans la barre d'état carte

### Priorité 3 — Architecture
7. **Pré-filtrage TLE** (A1) : Réduire les données envoyées au worker de 30 374 → ~2 000 candidats
8. **`15-sda.js` split** (A3) : Découper en 5 sous-modules
9. **Mettre à jour MEMORY.md** après tes modifications

### Note importante sur les screenshots
Les screenshots que tu recevras avec ce document montrent l'état actuel de l'interface. Utilise-les comme référence pour améliorer la GUI sans casser l'existant.

---

## Annexe A — Commandes utiles

```bash
# Démarrer le serveur
cd /home/benjamin/Documents/ORBITAL && node server.js

# Vérifier la syntaxe
node --check lib/threat-matrix.js
node --check backend/workers/sgp4.worker.js

# Données live
curl http://localhost:8080/api/overhead | python3 -m json.tool | head -50
curl http://localhost:8080/api/maneuvers | python3 -m json.tool | head -30
curl http://localhost:8080/api/health | python3 -m json.tool
curl http://localhost:8080/api/tles/status | python3 -m json.tool

# Catalogue
curl "http://localhost:8080/api/tles/search?q=cosmos" | python3 -m json.tool | head -20
curl "http://localhost:8080/api/tle-history/43657" | python3 -m json.tool | head -20
```

---

## Annexe B — Fichiers critiques à lire en priorité

```
lib/threat-matrix.js                   ← Scoring (195 lignes, pur)
backend/workers/sgp4.worker.js         ← Pipeline SGP4 + threat (99 lignes)
backend/services/overflight.service.js ← Orchestrateur (151 lignes)
backend/services/tles.service.js       ← TLE catalog (638 lignes)
public/modules/02-map.js               ← Carte Leaflet (655 lignes)
public/modules/09-detail.js            ← Panel détail (372 lignes)
public/modules/15-sda.js               ← SDA Command (1208 lignes)
public/modules/20-plots-studio.js      ← Plots (1543 lignes)
public/index.html                      ← Dashboard HTML (1610 lignes)
config.json                            ← Configuration complète
```

---

*Document généré automatiquement par Claude Sonnet 4.6 le 2026-03-25.*
*Serveur ORBITAL live sur `http://localhost:8080` — node 20+, Express 5.1.0*
