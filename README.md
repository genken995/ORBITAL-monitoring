# ORBITAL — Space Ops Dashboard

Real-time space operations dashboard aggregating TLE catalogs, maneuver detection, conjunction alerts, space weather, and launch data under a unified operator interface.

---

## Features

- **TLE catalog** — SpaceTrack + CelesTrak + local files, manual refresh, per-satellite 90-day rolling history
- **SACM** (Semi-Automated Catalog Monitoring) — z-score maneuver detection on Δ semi-major axis
- **Watchlists** — named satellite groups with CRITICAL/HIGH/MEDIUM/LOW priority
- **Conjunctions** — SOCRATES + SpaceTrack CDM alerts, RIC frame detail
- **RPO tracking** — Rendezvous/Proximity Operations suspect flagging
- **Constellation health** — RAAN spacing CV, stale TLE%, per-constellation status
- **SITREP** — daily situation report aggregating all SDA data
- **SSE stream** — real-time push of maneuvers, alerts, constellation updates, fragmentation
- **3D viewer** — Three.js r128 orbital mechanics visualizer (from `orbital-elements.html`)
- **Leaflet map** — satellite ground tracks, overhead passes, GPS jamming overlay
- **Space weather** — NOAA SWPC Kp index, R/S/G scales
- **Launches** — Launch Library 2 upcoming launches
- **GPS jamming** — gpsjam.org H3 grid overlay
- **UCS catalog** — UCS satellite database integration
- **Plots Studio** — orbital parameter plots (SMA, eccentricity, inclination, RAAN over time)
- **Export** — KML, OEM, CDM
- **No database, no build step**

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                          server.js                              │
│  Creates ctx = { services.*, state, broadcastSSE() }           │
│  Mounts all route factories with ctx                            │
└──────────┬──────────────────────────────────────────────────────┘
           │ ctx
    ┌──────┴────────────────────────────────────┐
    │           backend/routes/                 │
    │  sda  tle  sse  overhead  conjunctions    │
    │  launches  weather  export  config        │
    │  credentials                              │
    └──────┬────────────────────────────────────┘
           │ calls
    ┌──────┴────────────────────────────────────┐
    │         backend/services/                 │
    │  tles  tle-history  maneuver  watchlist   │
    │  constellation  sitrep  conjunctions  rpo │
    │  screening  local-screening  satcat       │
    │  weather  launches  gpsjam  ucs  export   │
    │  vulnerability  fragmentation  confidence │
    │  webhook  overflight                      │
    └──────┬────────────────────────────────────┘
           │
    ┌──────┴──────────────────────────────────────────────────────┐
    │                    Data layer (JSON files)                  │
    │  data/state/       data/tle-history/    data/cache/         │
    │  data/snapshots/   data/history/        TLE/                │
    └─────────────────────────────────────────────────────────────┘

    Browser ←──── SSE /api/events ────── broadcastSSE()
    Browser ←──── REST /api/*    ─────── routes/
    Browser ──── public/modules/ ──────► 01-dom … 20-plots-studio
```

---

## Backend Services (`backend/services/`)

| Fichier | Rôle |
|---|---|
| `tles.service.js` | Catalog TLE (SpaceTrack, CelesTrak, fichiers locaux). Pousse l'historique vers TleHistoryService, déclenche la détection de manœuvres après refresh. |
| `tle-history.service.js` | Historique par satellite (rolling JSON 90 jours dans `data/tle-history/{norad}.json`). `getRollingHistory()` pour SACM. `getHistory()` pour Plots Studio (charge TLE_COMPILED). Cap 200 datasets compilés en mémoire (~60 MB). |
| `maneuver.service.js` | Algorithme SACM. Détection par z-score sur Δ demi-grand axe. Filtre `isManoeuvrable()`. Profils comportementaux (routine/surveillance). Batched seed 200 sats/batch. Suppression SSO. Noise floor adaptatif. |
| `watchlist.service.js` | Listes de surveillance nommées avec priorité (CRITICAL/HIGH/MEDIUM/LOW). |
| `constellation.service.js` | Santé des constellations (CV espacement RAAN, % TLE périmés). |
| `sitrep.service.js` | Rapport de situation quotidien agrégeant toutes les données SDA. |
| `overflight.service.js` | Calcul de passages SGP4 pour une position observateur. |
| `conjunctions.service.js` | Alertes de conjonction orbitale (SOCRATES + SpaceTrack CDM). |
| `rpo.service.js` | Suivi des suspects RPO (Rendezvous/Proximity Operations). |
| `screening.service.js` / `local-screening.service.js` | Screening de conjonctions. |
| `satcat.service.js` | Enrichissement SATCAT CelesTrak. |
| `weather.service.js` | Météo spatiale NOAA SWPC (Kp, échelles R/S/G). |
| `launches.service.js` | Lancements à venir via Launch Library 2. |
| `gpsjam.service.js` | Données de brouillage GPS (grille H3). |
| `ucs.service.js` | Base de données satellites UCS. |
| `export.service.js` | Export KML, OEM, CDM. |
| `vulnerability.service.js` | Analyse des gaps de couverture. |
| `fragmentation.service.js` | Détection de nuages de débris. |
| `confidence.service.js` | Score OPS confidence (0–100). |
| `webhook.service.js` | Webhooks sortants. |

---

## Frontend Modules (`public/modules/`)

| Module | Rôle |
|---|---|
| `01-dom.js` | Références DOM, raccourcis clavier, modal info/documentation. |
| `02-map.js` | Carte Leaflet, marqueurs satellites, contrôles de couches. |
| `03-overhead.js` | Liste des satellites au-dessus de l'horizon. |
| `04-weather.js` | Panneau météo spatiale. |
| `05-launches.js` | Panneau lancements. |
| `06-conjunctions.js` | Panneau conjonctions. |
| `07-statusbar.js` | Barre de statut (horloge UTC, badges provider, boutons d'action). |
| `08-startup.js` | Connexion SSE, routage des événements (maneuver, maneuver_alert, constellation, sitrep, fragmentation, screening_alert), chargement initial. |
| `09-detail.js` | Panneau de détail satellite. |
| `10-settings.js` | Modal paramètres. |
| `11-confidence.js` | Modal OPS confidence. |
| `12-ticker.js` | Ticker d'alertes. |
| `13-opslog.js` | Journal OPS. |
| `14-gpsjam.js` | Couche brouillage GPS. |
| `15-sda.js` | Overlay SDA Command (5 onglets : Watchlists, Maneuvers, Constellations, Screening, SITREP). |
| `17-ucs-catalog.js` | Modal catalogue UCS. |
| `18-tle-catalog.js` | Modal catalogue TLE. |
| `19-altitude-plot.js` | Graphe altitude sur le temps (canvas). |
| `20-plots-studio.js` | Plots Studio : SMA, excentricité, inclinaison, RAAN depuis l'historique TLE. |

---

## Key Data Flows

### TLE Refresh

```
User clicks "Refresh" (catalog modal)
  → POST /api/tles/refresh
  → tles.service: fetch SpaceTrack / CelesTrak / local files
  → For each updated satellite:
      → tle-history.service.pushTLE(norad, tle)
          → appends to data/tle-history/{norad}.json (rolling 90 days)
  → maneuver.service.run({ only: updatedNorads })   ← targeted, ~200–500 sats
      → for each sat: getRollingHistory() (rolling JSON, NOT compiled cache)
      → SACM delta array → z-score test → detection if z≥3 AND |Δa|≥noise_floor
      → emits 'maneuver' SSE for all detections
      → emits 'maneuver_alert' SSE for watchlist CRITICAL/HIGH sats (severity ≠ LOW)
  → broadcastSSE('tleProgress', ...) updates progress bar in browser
```

### Maneuver Detection Startup Sequence

```
server.js starts
  → services initialized (all services constructed with ctx)
  → tles.service: loads catalog from TLE/ local files (no SpaceTrack call at startup)
  → maneuver.service._seedHistoryFromCatalog()
      → iterates catalog in batches of 200
      → setImmediate yield between batches (prevents event loop stall)
      → for each sat with existing data/tle-history/{norad}.json: loads rolling history
  → After ~12h of TLE refreshes: ≥3 history points available → first SACM detections
  → Plots Studio: calls getHistory() → loads {norad}_compiled.json (decimated, up to 300KB/sat)
      → compiled cache capped at 200 datasets in memory (~60 MB)
```

---

## Configuration (`config.json`)

```jsonc
{
  "observer": {
    "lat": 46.948,        // Latitude observateur (degrés)
    "lon": 7.4474,        // Longitude observateur (degrés)
    "alt_m": 540,         // Altitude (mètres)
    "name": "Berne"       // Nom affiché
  },
  "visibility": {
    "minElevationDeg": 5,         // Élévation minimale pour un passage visible
    "maxGroundDistKm": 2000,      // Distance sol max pour les satellites overhead
    "observerRadiusDeg": 70       // Rayon de recherche autour de l'observateur
  },
  "server": {
    "port": 8080,
    "host": "0.0.0.0"
  },
  "timings": {
    "imagingTleRefreshMs": 21600000   // 6h — intervalle refresh TLE imagerie (ms)
    // ... autres timings
  },
  "maneuvers": {
    "routinePatterns": ["STARLINK", "ONEWEB", "IRIDIUM"],
    // → détections loguées seulement, pas d'alerte escalade
    "surveillancePatterns": ["COSMOS 2", "LUCH", "GSSAP", "USA ", "SJ-"]
    // → escalade même sur LOW severity
  }
}
```

---

## Running the Project

```bash
# Install dependencies
npm install

# Start server
node server.js

# Start with auto-reload (Node.js >=18)
node --watch server.js

# Default port: 8080
# Open: http://localhost:8080
```

**Prerequisites:**
- Node.js >= 20
- SpaceTrack credentials (stored in `data/cache/.credentials.json` via Settings modal)
- No database, no build step required

---

## Data Directories

| Répertoire | Contenu |
|---|---|
| `data/cache/` | `imaging_tles.json`, `ucs.json`, `satcat.json`, `.credentials.json`, `gpsjam/` (par date) |
| `data/state/` | `maneuvers.json` (fenêtre 30 jours), `watchlists.json`, `constellations.json` |
| `data/snapshots/` | Snapshots de statut (auto-purgé à 48 fichiers) |
| `data/history/` | `ops_history.json` (ring buffer 800 entrées) |
| `data/tle-history/` | `{norad}.json` rolling 90 jours, `{norad}_compiled.json` cache décimé |
| `saved_plots/` | Plots Studio sauvegardés (PNG + métadonnées JSON) |
| `TLE/` | Fichiers TLE locaux (SpaceTrack, CelestrakSupplemental, SpaceBook, AIUB) + sous-dossiers `TLE_COMPILED/` |

---

## SSE Events (`/api/events`)

| Événement | Déclencheur | Payload |
|---|---|---|
| `connected` | Connexion SSE établie | `{ message }` |
| `overhead` | Mise à jour satellites au-dessus de l'horizon | Array de passages |
| `status` | Snapshot de statut système | Objet statut |
| `tleProgress` | Progression du refresh TLE | `{ progress, total }` |
| `maneuver` | Toute détection SACM | Objet détection (norad, severity, Δa, ΔV, ...) |
| `maneuver_alert` | Détection sur satellite watchlist CRITICAL/HIGH, severity ≠ LOW | Même format que `maneuver` |
| `constellation` | Mise à jour santé constellation | Objet santé |
| `sitrep` | Nouveau rapport SITREP quotidien | Objet sitrep |
| `fragmentation` | Détection nuage de débris | Objet fragmentation |
| `screening_alert` | Alerte de conjonction (screening) | Objet paire + RIC frame |

**Connexion (frontend):**
```js
const es = new EventSource('/api/events');
es.addEventListener('maneuver_alert', e => { ... });
// Voir 08-startup.js pour le routage complet
```

---

## SDA Command & SACM Algorithm

### SDA Command UI (`15-sda.js`)

Overlay plein écran avec 5 onglets :

| Onglet | Contenu |
|---|---|
| **Watchlists** | Groupes satellites avec priorité, gantt de passages, gaps de vulnérabilité |
| **Maneuvers** | Détections SACM — barre de filtres (ALL/HIGH/MEDIUM/LOW, type, watchlist-only), stats bar, cartes cliquables → panneau détail |
| **Constellations** | Table de santé (CV RAAN, % TLE périmés, badge santé) |
| **Screening** | Paires de conjonction avec détail cadre RIC |
| **SITREP** | Grille de cartes du rapport de situation quotidien |

### SACM Algorithm (Semi-Automated Catalog Monitoring)

```
Pour chaque satellite éligible (isManoeuvrable = true) :

1. Construire le tableau delta depuis les paires TLE consécutives
   → Ignorer les gaps < 0.5h ou > 720h

2. Correction RAAN J2 :
   dΩ/dt = -1.5 × n × J2 × (R_E/a)² × cos(i)
   → Suppression SSO : forcer deltaRaan = 0 si i∈[96°,100°] et alt∈[300,1000 km]

3. Baseline glissante sur les 3 derniers Δa :
   μ = moyenne, σ_eff = max(σ, 0.05 km)

4. z-score = |Δa_latest - μ| / σ_eff

5. Détection si :
   z ≥ 3.0  ET  |Δa| ≥ noise_floor(régime)

   noise_floor : LEO 0.3 km | MEO 0.1 km | GEO 0.05 km

6. Sévérité :
   HIGH   → z > 6
   MEDIUM → z > 4
   LOW    → z ≥ 3

7. Profils comportementaux :
   routine     (STARLINK/ONEWEB/IRIDIUM) → log only, pas d'escalade
   surveillance (COSMOS 2/LUCH/GSSAP/USA /SJ-) → escalade même sur LOW

8. Estimation ΔV vis-viva (coplanaire Hohmann approximatif)
```

**Filtre `isManoeuvrable()` (`lib/orbital-utils.js`)** : élimine ~85% du catalogue (débris, corps de fusée), réduisant le pool de ~30 000 à ~7 500 satellites actifs.

---

## Technical Notes

### OOM Prevention

| Problème | Solution |
|---|---|
| Historique compilé trop lourd si chargé pour tout le catalogue | `getRollingHistory()` (rolling JSON, quelques KB/sat) UNIQUEMENT pour SACM. `getHistory()` (cache compilé, jusqu'à 300 KB/sat) UNIQUEMENT depuis Plots Studio. |
| Cache compilé illimité | Cap 200 datasets en mémoire (~60 MB max). Eviction LRU implicite. |
| Event loop stall au démarrage | `_seedHistoryFromCatalog()` traite 200 sats/batch avec `setImmediate` yield. |
| Analyse SACM sur tout le catalogue à chaque refresh | `run({ only: updatedNorads })` — analyse uniquement les ~200–500 satellites mis à jour dans le refresh courant. |

### Memory Architecture Summary

```
Rolling history  (data/tle-history/{norad}.json)
  → ~few KB/sat, used by SACM, loaded on demand, never cached globally

Compiled cache   (data/tle-history/{norad}_compiled.json)
  → up to ~300 KB/sat, used by Plots Studio only
  → in-memory Map, capped at 200 entries (~60 MB)
  → NOT used by SACM — using it would cause OOM on full catalog analysis

Response cache   (heavy endpoints)
  → pre-serialized JSON, pre-gzipped (level 4)
  → ETag/304 support — zero CPU on repeat requests
```

### Route Architecture

`server.js` crée un objet `ctx` contenant `ctx.services.*`, `ctx.state`, et `ctx.broadcastSSE()`. Toutes les routes reçoivent `ctx` via des factory functions. **`backend/08-routes.js` n'est PAS chargé** — conservé uniquement comme référence legacy.

### SpaceTrack Quota

Le refresh SpaceTrack est **manuel** (bouton dans le catalogue TLE). Quota officiel : **300 requêtes/jour**. Un refresh complet (bulk + quelques batchs stale) coûte 2–4 requêtes — soit ~75 refreshs/jour disponibles. Contrainte réelle : **rate limiting** (pas le quota) — SpaceTrack bloque les sessions faisant plus d'une requête toutes les ~2 secondes. Le client sérialise les requêtes. Backoff : 12h sur échec d'auth, 10 min sur 3 erreurs consécutives. Les fichiers TLE locaux dans `TLE/` servent de fallback.

### SACM Cold Start

SACM nécessite ≥ 3 points d'historique TLE par satellite.

- **Première installation** (pas de `data/tle-history/`) : ~12h avant les premières détections — le seed crée 1 point par satellite, il faut 2 refreshs TLE supplémentaires pour avoir ≥ 3 points.
- **Redémarrage avec historique existant** : opérationnel immédiatement — le seed charge les historiques `data/tle-history/*.json` existants et SACM est prêt dès le premier refresh TLE.

### Screening Services

Un seul service actif : `backend/services/local-screening.service.js` — screening N² local sur demande (SGP4 + approximation Chan pour Pc). Utilise une pré-filtration par bande d'altitude (±50 km) et inclinaison (|Δi| ≤ 5°) pour réduire les paires, puis propagation à 120 s sur la fenêtre demandée. Les conjonctions externes (SOCRATES, CDM SpaceTrack) sont gérées par `conjunctions.service.js`, pas par un service "screening" séparé.

---

## Déploiement production

### Process manager (pm2)

```bash
npm install -g pm2
pm2 start server.js --name orbital --max-memory-restart 512M
pm2 save
pm2 startup   # installe le démarrage automatique au boot
```

### Reverse proxy nginx (SSE obligatoire)

La config SSE est critique : sans `proxy_buffering off`, le flux SSE est bufferisé et les events n'arrivent pas en temps réel.

```nginx
server {
    listen 443 ssl;
    server_name orbital.example.com;

    # Pages et API normales
    location / {
        proxy_pass         http://127.0.0.1:8080;
        proxy_set_header   Host $host;
        proxy_set_header   X-Real-IP $remote_addr;
    }

    # SSE — désactiver le buffering nginx
    location /api/events {
        proxy_pass                  http://127.0.0.1:8080;
        proxy_set_header            Connection '';
        proxy_http_version          1.1;
        chunked_transfer_encoding   off;
        proxy_buffering             off;
        proxy_cache                 off;
        proxy_read_timeout          86400s;
    }
}
```

### Variables d'environnement

```bash
NODE_ENV=production node server.js
# PORT et HOST sont lus depuis config.json (server.port / server.host)
# Les credentials SpaceTrack sont dans data/cache/.credentials.json (chiffrés)
```

### Backup

Tout l'état de l'application est dans `data/`. Sauvegarder quotidiennement :

```bash
rsync -a /path/to/orbital/data/ /backup/orbital/data-$(date +%Y%m%d)/
# Optionnel : sauvegarder aussi les fichiers TLE compilés
rsync -a /path/to/orbital/TLE/ /backup/orbital/TLE/
```

### Rotation des logs (pm2)

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 50M
pm2 set pm2-logrotate:retain 7
```

### Health check

```bash
curl http://localhost:8080/api/health
# Retourne : statut des providers, stats TLE, manœuvres, SSE clients, uptime
```
