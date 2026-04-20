# ORBITAL — Space Ops Dashboard

Tableau de bord d'opérations spatiales en temps réel : catalogue TLE, détection de manœuvres (SACM), alertes de conjonction, météo spatiale et données de lancement sous une interface opérateur unifiée.

---

## Fonctionnalités

- **Catalogue TLE** — SpaceTrack + CelesTrak + fichiers locaux, refresh manuel, historique glissant 90 jours/satellite
- **SACM** (Semi-Automated Catalog Monitoring) — détection de manœuvres par z-score sur Δ demi-grand axe
- **Watchlists** — groupes de satellites nommés avec priorité CRITICAL/HIGH/MEDIUM/LOW
- **Conjonctions** — alertes SOCRATES + CDM SpaceTrack, détail cadre RIC
- **Screening local** — pipeline N² headless : sieve altitudinale → propagation SGP4 → bisection TCA → plan-B → Pc Chan
- **RPO** — suivi des suspects de Rendezvous/Proximity Operations
- **Santé des constellations** — CV espacement RAAN, % TLE périmés, statut par constellation
- **SITREP** — rapport de situation quotidien (06:00 UTC) agrégeant toutes les données SDA
- **Fragmentation** — clustering de débris par altitude/inclinaison/RAAN
- **Flux SSE** — push temps-réel : manœuvres, alertes, conjonctions, SITREP, fragmentation
- **Carte Leaflet** — traces au sol, passages overhead, superposition brouillage GPS
- **Plots Studio** — évolution SMA, excentricité, inclinaison, RAAN sur 90–300 jours
- **Export** — OEM (CCSDS v2), CDM (CCSDS v1), KML
- **Rapports PDF** — génération via pipeline Python (`build_force_report.py`)
- **Météo spatiale** — NOAA SWPC indice Kp, échelles R/S/G
- **Lancements** — Launch Library 2, prochains événements
- **Brouillage GPS** — grille H3 gpsjam.org
- **Catalogue UCS** — base de données satellites UCS enrichie
- **Webhooks sortants** — HMAC-SHA256, log de livraison
- **Base SQLite** — persistance WAL via `better-sqlite3`, requêtes pré-compilées

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                          server.js                              │
│  Crée ctx = { db, services.*, state, broadcastSSE() }           │
│  Monte toutes les routes avec ctx                               │
└──────────┬──────────────────────────────────────────────────────┘
           │ ctx
    ┌──────┴────────────────────────────────────┐
    │           backend/routes/                 │
    │  sda  tle  sse  overhead  conjunctions    │
    │  launches  weather  export  config        │
    │  credentials  reports  misc  webhook      │
    └──────┬────────────────────────────────────┘
           │ appelle
    ┌──────┴────────────────────────────────────┐
    │         backend/services/                 │
    │  tles  tle-history  maneuver  watchlist   │
    │  constellation  sitrep  conjunctions  rpo │
    │  local-screening  satcat  weather         │
    │  launches  gpsjam  ucs  export  report    │
    │  vulnerability  fragmentation  confidence │
    │  webhook  overflight                      │
    └──────┬────────────────────────────────────┘
           │
    ┌──────┴──────────────────────────────────────────────────────┐
    │                   backend/db/database.js                    │
    │               OrbitalDB (better-sqlite3)                    │
    │       WAL · requêtes pré-compilées · pruning auto           │
    ├─────────────────────────────────────────────────────────────┤
    │  data/orbital.db  (SQLite — persistance principale)         │
    │  data/tle-history/{norad}.json  (rolling 90j — SACM)        │
    │  data/cache/  data/state/  data/snapshots/  TLE/            │
    └─────────────────────────────────────────────────────────────┘

    Browser ←──── SSE /api/events ────── broadcastSSE()
    Browser ←──── REST /api/*    ─────── routes/
    Browser ──── public/modules/ ──────► 01-dom … 21-reports
```

---

## Base de données SQLite (`backend/db/`)

| Fichier | Rôle |
|---|---|
| `schema.sql` | Définition des tables, index, PRAGMAs |
| `database.js` | Classe `OrbitalDB` : ouverture, migration, statements pré-compilés |
| `migrate-json-to-sqlite.js` | Script one-shot : importe les JSON legacy (`maneuvers.json`, `watchlists.json`, etc.) vers SQLite |

### Tables

| Table | Remplace | Rétention |
|---|---|---|
| `satellites` | `data/cache/imaging_tles.json` | Toujours (1 ligne/satellite, upsert par epoch) |
| `tle_history` | `data/tle-history/{norad}.json` (SQLite side-car) | 90 jours glissants |
| `maneuvers` | `data/state/maneuvers.json` | 30 jours glissants |
| `watchlists` + `watchlist_members` | `data/state/watchlist.json` | Permanent |
| `sitreps` | `data/history/sitreps/` | 30 derniers |
| `ops_log` | `data/history/ops_history.json` | 2 000 dernières entrées |

### PRAGMAs

```sql
PRAGMA journal_mode = WAL;       -- lectures concurrentes pendant écriture
PRAGMA synchronous  = NORMAL;    -- équilibre vitesse/sécurité
PRAGMA foreign_keys = ON;
PRAGMA cache_size   = -64000;    -- 64 MB cache en mémoire
```

### Statements pré-compilés clés

- `upsertSat` — insère ou met à jour le satellite (epoch plus récente gagne)
- `insertHistory` / `getRollingHistory(norad, days)` — historique SACM
- `insertManeuver` / `checkDupManeuver` — détection + déduplication
- `getWatchlist` / `upsertWatchlist` / `addMember` / `removeMember`
- Transactions batch pour insertions groupées

### Migration depuis JSON legacy

```bash
# Migration one-shot (uniquement si vous avez d'anciens fichiers data/state/)
node backend/db/migrate-json-to-sqlite.js
```

---

## Services backend (`backend/services/`)

| Fichier | Rôle |
|---|---|
| `tles.service.js` | Catalogue TLE (SpaceTrack, CelesTrak, fichiers locaux). Garde-fou anti-rétrécissement (−20 %). Empreinte mtime pour éviter les re-lectures. Déclenche SACM après refresh. |
| `tle-history.service.js` | Historique par satellite : rolling JSON (`data/tle-history/{norad}.json`) pour SACM ; cache compilé décimé (`{norad}_compiled.json`, cap 200 datasets en mémoire ~60 MB) pour Plots Studio uniquement. |
| `maneuver.service.js` | Algorithme SACM. Z-score sur Δ demi-grand axe. Filtres : `isManoeuvrable()`, correction J2, suppression SSO. Noise floor adaptatif par régime. Profils comportementaux routine/surveillance. Batched seed 200 sats/batch avec `setImmediate`. Estimation ΔV vis-viva. Persistance SQLite (`maneuvers`). |
| `watchlist.service.js` | Groupes de surveillance nommés, priorité CRITICAL/HIGH/MEDIUM/LOW. Persistance SQLite (`watchlists` + `watchlist_members`). |
| `constellation.service.js` | Santé des constellations (Starlink, OneWeb, Guowang, Kuiper) : CV espacement RAAN, % TLE périmés, badge NOMINAL/DEGRADED/CRITICAL. |
| `sitrep.service.js` | Rapport de situation à 06:00 UTC. Sections : threatLevel, catalogue TLE, manœuvres 24h HIGH, RPO, constellations, météo, lancements. Persistance SQLite (`sitreps`). |
| `local-screening.service.js` | Pipeline CA N² local : sieve apogée/périgée → 7 snapshots coarse → propagation SGP4 60 s → bisection TCA → plan-B → durée conjonction. Max 1 000 paires, 50 primaires. |
| `conjunctions.service.js` | Alertes de conjonction externes (SOCRATES + CDM SpaceTrack). Refresh toutes les 8 h. |
| `rpo.service.js` | Suspects RPO. Indicateurs : changements d'orbite rapprochés, manœuvres corrélées. |
| `fragmentation.service.js` | Clustering de débris par altitude (±50 km), inclinaison (±1°), RAAN (±10°). Dédup 1 jour. Rétention 180 jours. |
| `vulnerability.service.js` | Analyse des gaps de couverture watchlist (altitude, durée, membres offline). |
| `overflight.service.js` | Calcul de passages SGP4 pour la position observateur. Fenêtres AOS/LOS par station sol. |
| `satcat.service.js` | Enrichissement SATCAT CelesTrak (source, type d'objet, pays). |
| `ucs.service.js` | Base de données satellites UCS (mission, opérateur, type de capteur). |
| `weather.service.js` | Météo spatiale NOAA SWPC (Kp, échelles R/S/G). Refresh toutes les 10 min. |
| `launches.service.js` | Lancements à venir via Launch Library 2 (quota : 15 req/h). Refresh toutes les 15 min. |
| `gpsjam.service.js` | Données de brouillage GPS (grille H3 gpsjam.org). Cache par date. |
| `confidence.service.js` | Score OPS confidence 0–100 (santé providers + fraîcheur TLE). |
| `export.service.js` | Exports : OEM (trajectoire SGP4 24–72 h), CDM (paire ou batch screening), KML (trace au sol). |
| `report.service.js` | Génération de rapports PDF via `backend/scripts/build_force_report.py`. Suivi par job ID. |
| `webhook.service.js` | Webhooks sortants HMAC-SHA256. Log de livraison. |

---

## Modules frontend (`public/modules/`)

| Module | Rôle |
|---|---|
| `01-dom.js` | Références DOM, raccourcis clavier, modal info/documentation. |
| `02-map.js` | Carte Leaflet, marqueurs satellites, traces au sol, contrôles de couches. |
| `03-overhead.js` | Liste des satellites au-dessus de l'horizon. |
| `04-weather.js` | Panneau météo spatiale (Kp, R/S/G). |
| `05-launches.js` | Panneau lancements à venir. |
| `06-conjunctions.js` | Panneau alertes de conjonction (miss distance, Pc, RIC). |
| `07-statusbar.js` | Barre de statut : horloge UTC, indicateur SSE, badges provider, boutons d'action. |
| `08-startup.js` | Connexion SSE, routage des événements (`maneuver`, `maneuver_alert`, `constellation`, `sitrep`, `fragmentation`, `screening_alert`, `tleProgress`), chargement initial `/api/status`. |
| `09-detail.js` | Panneau détail satellite : éléments orbitaux, TLE brut, passages, historique manœuvres. |
| `10-settings.js` | Modal paramètres (observateur, credentials SpaceTrack). |
| `11-confidence.js` | Modal score OPS confidence. |
| `12-ticker.js` | Ticker d'alertes (manœuvres HIGH, screening, fragmentation). |
| `13-opslog.js` | Journal OPS (ops_log SQLite via `/api/history`). |
| `14-gpsjam.js` | Superposition brouillage GPS sur la carte Leaflet. |
| `15-sda.js` | **SDA Command** (overlay plein écran, 5 onglets — cf. section dédiée). |
| `17-ucs-catalog.js` | Modal catalogue UCS : recherche, filtres par pays/type/opérateur. |
| `18-tle-catalog.js` | Modal catalogue TLE : liste paginée, recherche, refresh manuel, lookup NORAD. |
| `19-altitude-plot.js` | Graphe canvas altitude vs. temps pour le satellite sélectionné. |
| `20-plots-studio.js` | **Plots Studio** : évolution SMA, excentricité, inclinaison, RAAN sur 90–300 jours. Export PNG. |
| `21-reports.js` | UI génération de rapports PDF : sélection template, paramètres, suivi job, téléchargement. |

---

## Flux de données clés

### Refresh TLE

```
Clic "Refresh" (modal catalogue)
  → POST /api/tles/refresh
  → tles.service : fetch SpaceTrack / CelesTrak / fichiers locaux
      → upsertSat() × N  (SQLite, satellite courant)
      → tle-history.service.pushBatch(items)
          → INSERT INTO tle_history …     (SQLite)
          → écrit data/tle-history/{norad}.json  (rolling JSON, SACM)
  → maneuver.service.run({ only: updatedNorads })   ← ciblé, ~200–500 sats
      → getRollingHistory() sur rolling JSON (jamais sur le cache compilé)
      → delta array → z-score → détection si z ≥ 3 ET |Δa| ≥ noise_floor
      → INSERT INTO maneuvers (SQLite)
      → broadcastSSE('maneuver', …)      ← toutes les détections
      → broadcastSSE('maneuver_alert', …) ← watchlist CRITICAL/HIGH, severity ≠ LOW
  → broadcastSSE('tleProgress', …)  → barre de progression navigateur
```

### Séquence de démarrage (SACM cold start)

```
server.js démarre
  → db = new OrbitalDB()  (ouvre data/orbital.db, applique schema.sql)
  → services initialisés avec ctx (injection de dépendances)
  → tles.service : charge catalogue depuis fichiers TLE/ locaux (pas SpaceTrack au boot)
      → satellites chargés en mémoire + upsert SQLite
  → maneuver.service._seedHistoryFromCatalog()
      → itère catalogue par batches de 200 sats
      → setImmediate() entre chaque batch (évite le stall de l'event loop)
      → pour chaque sat : charge data/tle-history/{norad}.json existant si présent
  → T+0 : seed terminé, SACM attend le prochain refresh TLE
  → T+~12h (2 refreshs TLE) : ≥ 3 points d'historique → premières détections SACM

Redémarrage avec historique existant :
  → seed charge les JSON existants → SACM opérationnel dès le premier refresh
```

### Génération de rapport PDF

```
POST /api/reports/generate/:reportId
  → report.service.generate(reportId, params)
      → crée un job (id, status: pending)
      → spawn backend/scripts/build_force_report.py (Python subprocess)
      → lit la sortie → status: running → success/error
      → PDF stocké dans data/reports/{jobId}/report.pdf
GET /api/reports/jobs/:jobId         → poll statut
GET /api/reports/jobs/:jobId/download → télécharge le PDF
```

---

## API Endpoints

### Statut & santé
```
GET  /api/ping                          → version, uptime, config observateur
GET  /api/status                        → snapshot système complet (mis en cache)
GET  /api/health                        → santé providers, stats services, alertes
GET  /api/history?limit=200&format=json|csv → export ops_log
GET  /api/events                        → flux SSE (text/event-stream)
GET  /api/db/stats                      → statistiques base SQLite
GET  /api/confidence                    → score OPS confidence 0–100
```

### TLE
```
GET  /api/tles                          → résumé (count, lastUpdated)
GET  /api/tles/status                   → âge catalogue, quota SpaceTrack
GET  /api/tles/catalog                  → tous les satellites + métadonnées
GET  /api/tles/search?q=&limit=         → recherche (nom ou NORAD)
GET  /api/tles/:satnum                  → lignes TLE d'un satellite
POST /api/tles/refresh                  → refresh complet (fire-and-forget)
POST /api/tles/refresh-celestrak        → fetch CelesTrak manuel
POST /api/tles/fetch-norad              → lookup satellite unique SpaceTrack
```

### SDA — Watchlists
```
GET    /api/watchlists                  → toutes les watchlists + nb membres
POST   /api/watchlists                  → créer une watchlist
GET    /api/watchlists/:name            → détail + satellites résolus
PUT    /api/watchlists/:name            → mettre à jour
DELETE /api/watchlists/:name            → supprimer
POST   /api/watchlists/:name/satellites → ajouter un satellite
DELETE /api/watchlists/:name/satellites/:norad → retirer un satellite
```

### SDA — Manœuvres (SACM)
```
GET  /api/maneuvers?limit=&since=&severity=HIGH → détections récentes
GET  /api/maneuvers/stats               → comptages par sévérité/fenêtre
GET  /api/maneuvers/:norad              → historique manœuvres d'un satellite
POST /api/maneuvers/run                 → déclencher SACM manuellement
```

### SDA — Historique TLE
```
GET  /api/tle-history/:norad            → historique glissant 90 jours
GET  /api/tle-history/:norad/stats      → plage SMA, dérive inclinaison, etc.
```

### SDA — Constellations
```
GET  /api/constellations                → toutes les constellations + santé
GET  /api/constellations/stats          → comptages agrégés
GET  /api/constellations/:name          → détail constellation
POST /api/constellations/scan           → forcer un re-scan immédiat
```

### SDA — Screening & Conjonctions
```
POST /api/screening/run?watchlist=&hours= → screening N² sur watchlist
GET  /api/screening/results             → derniers résultats
GET  /api/screening/stats               → résumé comptages
GET  /api/conjunctions                  → alertes conjonction externes
```

### SDA — Fragmentation
```
GET  /api/fragmentations                → événements détectés
GET  /api/fragmentations/stats          → résumé
POST /api/fragmentations/scan           → forcer un re-scan
GET  /api/new-objects?days=14           → nouveaux objets catalogue
```

### SDA — SITREP
```
GET  /api/sitrep                        → dernier SITREP
GET  /api/sitrep/archive                → liste des 30 SITREPs archivés
GET  /api/sitrep/archive/:id            → SITREP archivé par id
POST /api/sitrep/generate               → génération immédiate
```

### Observation & données
```
GET  /api/overhead?lat=&lon=&alt_m=     → satellites au-dessus de l'horizon
GET  /api/passes?watchlist=&hours=&maxPasses= → Gantt multi-satellite
GET  /api/weather                       → indice Kp, échelles NOAA
GET  /api/launches                      → lancements prochains 48 h
GET  /api/gpsjam                        → résumé brouillage GPS
GET  /api/gpsjam/list                   → dates disponibles
GET  /api/gpsjam/data/:date             → grille H3 par date
POST /api/gpsjam/fetch?date=            → fetch/cache une date
GET  /api/ucs/status                    → état base UCS
GET  /api/ucs/catalog                   → tous les satellites UCS
GET  /api/ucs/:norad                    → entrée UCS unique
POST /api/ucs/refresh                   → forcer refresh UCS
GET  /api/rpo                           → suspects RPO + alertes
```

### Export
```
GET  /api/export/oem/:norad?hours=24&stepSec=60 → fichier OEM CCSDS
GET  /api/export/cdm/screening          → CDM batch (tous résultats screening)
GET  /api/export/cdm/:norad1/:norad2    → CDM paire unique
GET  /api/export/kml?watchlist=&hours=  → KML traces au sol watchlist
GET  /api/export/kml/:norad?hours=      → KML satellite unique
```

### Rapports PDF
```
GET  /api/reports/catalog               → templates disponibles
POST /api/reports/generate/:reportId    → démarrer une génération PDF
GET  /api/reports/jobs                  → historique des jobs
GET  /api/reports/jobs/:jobId           → statut d'un job
GET  /api/reports/jobs/:jobId/download  → télécharger le PDF généré
```

### Webhooks
```
GET    /api/webhooks                    → liste des webhooks
POST   /api/webhooks                    → créer un webhook
GET    /api/webhooks/:id                → détail
PUT    /api/webhooks/:id                → mettre à jour
DELETE /api/webhooks/:id                → supprimer
POST   /api/webhooks/:id/test           → envoyer un ping de test
GET    /api/webhooks/:id/log            → log de livraison
```

**Événements webhook supportés :** `maneuver`, `maneuver_alert`, `fragmentation`, `sitrep`, `screening_alert`, `constellation_health`, `conjunction_alert`, `rpo_scan`, `provider_error`, `*` (tous)

### Configuration & credentials
```
GET  /api/config                        → position observateur, paramètres visibilité
POST /api/credentials/set               → stocker credentials SpaceTrack
GET  /api/credentials/status            → vérifier l'authentification
```

---

## Événements SSE (`/api/events`)

| Événement | Déclencheur | Payload |
|---|---|---|
| `connected` | Connexion établie | `{ message }` |
| `overhead` | Mise à jour positions satellites | Array passages (1 s) |
| `status` | Snapshot système | Objet statut (5 s) |
| `tleProgress` | Progression refresh TLE | `{ progress, total }` |
| `maneuver` | Toute détection SACM | `{ norad, name, severity, deltaA_km, dvEst_ms, zScore, … }` |
| `maneuver_alert` | Watchlist CRITICAL/HIGH + severity ≠ LOW | Même format |
| `constellation` | Mise à jour santé constellation | Objet santé |
| `sitrep` | Nouveau SITREP quotidien | Objet sitrep |
| `fragmentation` | Nuage de débris détecté | Objet fragmentation |
| `screening_alert` | Résultat screening conjonction | Paire + cadre RIC + Pc |

```js
const es = new EventSource('/api/events');
es.addEventListener('maneuver_alert', e => {
  const alert = JSON.parse(e.data);
  // norad, name, severity, deltaA_km, dvEst_ms, ts, watchlistMatch
});
// → voir public/modules/08-startup.js pour le routage complet
```

---

## SDA Command & algorithme SACM

### SDA Command (`15-sda.js`)

Overlay plein écran avec 5 onglets :

| Onglet | Contenu |
|---|---|
| **Watchlists** | Groupes satellites avec priorité, Gantt de passages, gaps de vulnérabilité |
| **Maneuvers** | Détections SACM — barre de filtres (sévérité, type, watchlist-only), stats bar, cartes cliquables → panneau détail |
| **Constellations** | Table de santé (CV RAAN, % TLE périmés, badge NOMINAL/DEGRADED/CRITICAL) |
| **Screening** | Paires de conjonction avec TCA, miss distance, Pc, détail cadre RIC |
| **SITREP** | Grille de cartes du rapport de situation quotidien |

### Algorithme SACM

```
Pour chaque satellite éligible (isManoeuvrable = true, ~7 500 sur ~30 000) :

1. Construire le tableau delta depuis les paires TLE consécutives
   → Ignorer les gaps < 0.5 h ou > 720 h

2. Correction régression nodale J2 :
   dΩ/dt = -1.5 × n × J2 × (R_E/a)² × cos(i)
   → Suppression SSO : forcer deltaRaan = 0 si i∈[96°,100°] et alt∈[300,1000 km]

3. Baseline glissante sur les 3 derniers Δa :
   μ = moyenne, σ_eff = max(σ, 0.05 km)  ← plancher anti-division-par-zéro

4. z_score = |Δa_latest − μ| / σ_eff

5. Détection si z ≥ 3.0  ET  |Δa| ≥ noise_floor(régime)
   noise_floor : LEO 0.3 km | MEO 0.1 km | GEO 0.05 km

6. Sévérité :
   HIGH   → z > 6
   MEDIUM → z > 4
   LOW    → z ≥ 3

7. Profils comportementaux :
   routine      (STARLINK / ONEWEB / IRIDIUM)         → log only, pas d'escalade
   surveillance (COSMOS 2 / LUCH / GSSAP / USA / SJ-) → escalade même sur LOW

8. Estimation ΔV (Hohmann coplanaire vis-viva approximatif)

9. INSERT INTO maneuvers (SQLite) + broadcastSSE
```

**Filtre `isManoeuvrable()`** (`lib/orbital-utils.js`) : élimine ~85 % du catalogue (débris, corps de fusée), réduisant le pool de ~30 000 à ~7 500 satellites actifs.

---

## Notes techniques

### Architecture mémoire

```
Rolling history  (data/tle-history/{norad}.json)
  → quelques KB/sat | utilisé par SACM uniquement | chargé à la demande
  → jamais mis en cache globalement → empreinte mémoire constante

Compiled cache   (data/tle-history/{norad}_compiled.json)
  → jusqu'à 300 KB/sat | Plots Studio uniquement
  → Map en mémoire, cap 200 entrées (~60 MB max)
  → NE JAMAIS utiliser pour SACM → OOM sur analyse catalogue complet

SQLite (data/orbital.db)
  → persistance principale, requêtes < 1 ms (indexes)
  → mode WAL : lectures concurrentes non bloquantes
  → pruning auto : tle_history 90j, maneuvers 30j, sitreps 30, ops_log 2 000

Response cache   (endpoints lourds)
  → JSON pré-sérialisé, gzip niveau 4
  → ETag/304 → CPU nul sur requêtes répétées
```

### Prévention OOM

| Problème | Solution |
|---|---|
| Historique compilé chargé pour tout le catalogue | `getRollingHistory()` (rolling JSON, quelques KB) UNIQUEMENT pour SACM |
| Cache compilé illimité | Cap 200 datasets en mémoire. Éviction LRU implicite |
| Stall event loop au démarrage | `_seedHistoryFromCatalog()` : 200 sats/batch avec `setImmediate` |
| SACM sur 30 000 satellites à chaque refresh | `run({ only: updatedNorads })` → ~200–500 sats ciblés seulement |
| Heap > 512 MB | Abort manœuvre SACM + log `warn` |

### Quota SpaceTrack

Le refresh SpaceTrack est **manuel** (bouton dans le catalogue TLE). Quota officiel : **300 requêtes/jour**. Un refresh complet coûte 2–4 requêtes (~75 refreshs/jour disponibles). Contrainte réelle : **rate limiting** — SpaceTrack bloque les sessions faisant > 1 req/~2 s. Backoff intégré : 12 h sur échec d'auth, 10 min sur 3 erreurs consécutives. Les fichiers `TLE/` servent de fallback.

### Tâches planifiées (`backend/scheduler.js`)

| Tâche | Intervalle |
|---|---|
| SGP4 + overhead | 1 seconde |
| Broadcast SSE status | 5 secondes |
| Snapshot statut auto | 5 minutes |
| Événement ops overhead | 5 minutes |
| Météo NOAA | 10 minutes |
| Lancements Library 2 | 15 minutes |
| Refresh TLE | 6 heures |
| Conjonctions externes | 8 heures |
| Scan fragmentation | 1 heure |
| Génération SITREP | quotidien 06:00 UTC |
| Maintenance DB (pruning + vacuum) | quotidien 05:00 UTC |

---

## Configuration (`config.json`)

```jsonc
{
  "observer": {
    "lat": 46.948,        // Latitude observateur (degrés décimaux)
    "lon": 7.4474,        // Longitude observateur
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
    "imagingTleRefreshMs": 21600000,    // Refresh TLE imagerie : 6 h
    "spaceWeatherRefreshMs": 600000,    // Météo spatiale : 10 min
    "launchesRefreshMs": 900000,        // Lancements : 15 min
    "conjunctionRefreshMs": 28800000,   // Conjonctions : 8 h
    "sgp4IntervalMs": 1000,             // Overhead : 1 s
    "sseStatusIntervalMs": 5000,        // Status SSE : 5 s
    "snapshotIntervalMs": 300000        // Snapshots : 5 min
  },
  "maneuvers": {
    "routinePatterns": ["STARLINK", "ONEWEB", "IRIDIUM"],
    "surveillancePatterns": ["COSMOS 2", "LUCH", "GSSAP", "USA ", "SJ-"]
  }
}
```

### Variables d'environnement (`.env`)

```bash
PORT=8080
SPACETRACK_USER=your_username
SPACETRACK_PASS=your_password

# Feature flags
DISABLE_TLE_PROVIDER_REQUESTS=false
TLE_PROVIDER_WARMUP_ON_START=false

# Cadences providers (ms)
CELESTRAK_TLE_REFRESH_MS=7200000
CONJUNCTION_REFRESH_MS=28800000
GPS_JAM_REFRESH_MS=21600000

# Rate limiting
LL2_API_MAX_REQUESTS_PER_HOUR=15
```

---

## Lancement

```bash
# Prérequis : Node.js >= 20
npm install

# Démarrage
node server.js

# Avec rechargement automatique (Node.js >= 18)
node --watch server.js

# Port par défaut : 8080
# Accès : http://localhost:8080
```

**Prérequis :**
- Node.js >= 20
- `config.json` (requis — copier depuis `.example` si présent)
- Credentials SpaceTrack (optionnels, stockés via le modal Paramètres → `data/cache/.credentials.json`)
- Aucun build step requis

**Première installation :**

```bash
npm install
# Copier et adapter la configuration
cp config.json.example config.json
# Lancer
node server.js
# Le schéma SQLite est appliqué automatiquement au démarrage
# SACM devient opérationnel après ~12 h (2 refreshs TLE)
```

**Migration depuis une installation sans SQLite :**

```bash
# Si vous avez d'anciens fichiers data/state/maneuvers.json, watchlist.json, etc.
node backend/db/migrate-json-to-sqlite.js
```

---

## Répertoires de données

| Répertoire / Fichier | Contenu |
|---|---|
| `data/orbital.db` | **Base SQLite** (satellites, tle_history, maneuvers, watchlists, sitreps, ops_log) |
| `data/cache/` | `imaging_tles.json` (cache JSON legacy), `ucs.json`, `satcat.json`, `.credentials.json`, `gpsjam/` (par date) |
| `data/state/` | Fichiers JSON legacy (watchlists, constellations, fragmentation — utilisés en fallback si SQLite vide) |
| `data/snapshots/` | Snapshots de statut auto-purgés à 48 fichiers (intervalle 5 min) |
| `data/history/` | `ops_history.json` legacy, `sitreps/` archive (30 fichiers max) |
| `data/tle-history/` | `{norad}.json` rolling 90 jours (SACM), `{norad}_compiled.json` cache Plots Studio |
| `data/reports/` | PDFs générés par job (`{jobId}/report.pdf`) |
| `saved_plots/` | Exports Plots Studio (PNG + métadonnées JSON) |
| `TLE/` | Fichiers TLE locaux (SpaceTrack, CelesTrakSupplemental, SpaceBook, AIUB) + `TLE_COMPILED/` |

---

## Déploiement production

### Process manager (pm2)

```bash
npm install -g pm2
pm2 start server.js --name orbital --max-memory-restart 512M
pm2 save
pm2 startup   # démarrage automatique au boot
```

### Reverse proxy nginx (SSE critique)

`proxy_buffering off` est obligatoire sur `/api/events` — sans cela le flux SSE est bufferisé et les événements n'arrivent pas en temps réel.

```nginx
server {
    listen 443 ssl;
    server_name orbital.example.com;

    location / {
        proxy_pass         http://127.0.0.1:8080;
        proxy_set_header   Host $host;
        proxy_set_header   X-Real-IP $remote_addr;
    }

    # SSE — buffering désactivé obligatoirement
    location /api/events {
        proxy_pass                http://127.0.0.1:8080;
        proxy_set_header          Connection '';
        proxy_http_version        1.1;
        chunked_transfer_encoding off;
        proxy_buffering           off;
        proxy_cache               off;
        proxy_read_timeout        86400s;
    }
}
```

### Backup

```bash
# Backup quotidien de la DB et des caches
rsync -a /path/to/orbital/data/    /backup/orbital/data-$(date +%Y%m%d)/
rsync -a /path/to/orbital/TLE/     /backup/orbital/TLE/
# La base SQLite est en mode WAL — backup online sûr avec :
sqlite3 data/orbital.db ".backup /backup/orbital/orbital-$(date +%Y%m%d).db"
```

### Log rotation (pm2)

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 50M
pm2 set pm2-logrotate:retain 7
```

### Health check

```bash
curl http://localhost:8080/api/health
# → statut providers, count TLE, manœuvres 24h, clients SSE, uptime

curl http://localhost:8080/api/db/stats
# → taille tables SQLite, dernière écriture, indexes
```

---

## Dépendances principales

| Package | Version | Usage |
|---|---|---|
| `express` | 5.1.0 | Serveur HTTP |
| `better-sqlite3` | 12.8.0 | SQLite WAL, statements pré-compilés |
| `satellite.js` | 5.0.0 | Propagation SGP4/SDP4 |
| `zod` | 4.3.6 | Validation des entrées API |
| `node-fetch` | 2.7.0 | Appels HTTP sortants |
| `adm-zip` | 0.5.16 | Décompression archives TLE |
| `h3-js` | 4.1.0 | Grille H3 (brouillage GPS) |

---

## Raccourcis clavier

| Touche | Action |
|---|---|
| `S` | Ouvrir SDA Command |
| `1`–`5` | Onglets SDA (Watchlists / Maneuvers / Constellations / Screening / SITREP) |
| `P` | Plots Studio |
| `T` | Catalogue TLE |
| `R` | Forcer refresh TLE |
| `C` | Afficher/masquer contrôles carte |
| `G` | Explorateur mécanique orbitale 3D (panneau détail ouvert) |
| `Esc` | Fermer panneau/overlay actif |
| `?` | Aide clavier |
