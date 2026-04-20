# Force Protection Report — Architecture & Implémentation

> ORBITAL · branche `SQLite-test` · mis à jour le 2026-03-28

---

## Table des matières

1. [Vue d'ensemble](#1-vue-densemble)
2. [Architecture des fichiers](#2-architecture-des-fichiers)
3. [Le Wizard 6 étapes (frontend)](#3-le-wizard-6-étapes-frontend)
4. [Pipeline de Screening (local-screening.service.js)](#4-pipeline-de-screening)
5. [Service de rapports (report.service.js)](#5-service-de-rapports)
6. [Script Python (build_force_report.py)](#6-script-python)
7. [Routes API](#7-routes-api)
8. [Utilisation de SQLite](#8-utilisation-de-sqlite)
9. [Algorithmes de Conjunction Assessment](#9-algorithmes-de-conjunction-assessment)
10. [Flux de données complet](#10-flux-de-données-complet)
11. [Bugs connus et correctifs appliqués](#11-bugs-connus-et-correctifs-appliqués)
12. [Limitations actuelles](#12-limitations-actuelles)

---

## 1. Vue d'ensemble

Le **Force Protection Report** est un rapport PDF opérationnel de Space Situational Awareness (SSA). Il permet à un opérateur de :

1. Sélectionner des **satellites primaires** à protéger (ex. YAOGAN-3, satellites ISR)
2. Configurer un **screening** : contre quels objets du catalogue les comparer
3. Lancer le **Conjunction Assessment (CA)** local en 5 étapes (Sieve & Refine)
4. Sélectionner manuellement les **événements d'intérêt** (conjonctions / risques de collision)
5. Prévisualiser les **chapitres du rapport** (S1–S6)
6. Générer un **PDF LuaLaTeX** compilé sur le serveur, téléchargeable

Le tout est intégré dans un wizard vanilla JS de 6 étapes, sans dépendance framework.

---

## 2. Architecture des fichiers

```
ORBITAL/
├── public/modules/
│   └── 21-reports.js              # Wizard frontend (IIFE, ~1600 lignes)
│
├── backend/
│   ├── routes/
│   │   ├── reports.routes.js      # API REST du module rapports
│   │   └── sda.routes.js          # API screening (/api/screening/run)
│   │
│   ├── services/
│   │   ├── report.service.js      # Orchestration jobs PDF (Node.js)
│   │   ├── local-screening.service.js  # CA pipeline (Sieve & Refine)
│   │   └── tles.service.js        # Catalogue TLE + cache SQLite
│   │
│   ├── scripts/
│   │   └── build_force_report.py  # Générateur PDF (Python + LuaLaTeX)
│   │
│   └── db/
│       ├── database.js            # OrbitalDB — couche SQLite (better-sqlite3)
│       └── schema.sql             # DDL : satellites, tle_history, maneuvers…
│
└── data/
    ├── orbital.db                 # Base SQLite principale (WAL mode)
    └── reports/                   # Jobs PDF générés (créé à l'init)
        └── <jobId>/
            ├── params.json
            ├── report.tex
            ├── plots/
            │   └── <satnum>_orbit.png
            └── <satname>_<YYYYMMDD>.pdf
```

---

## 3. Le Wizard 6 étapes (frontend)

**Fichier :** `public/modules/21-reports.js`
**Pattern :** IIFE + machine d'état `WSTATE`

### 3.1 État global `WSTATE`

```js
const WSTATE = {
  step:          1,                 // étape courante (1–6)
  primarySats:   [],                // [{satnum, name, country, type, alt, inc, ...}]
  timeRange:     { start, end, days: 7 },
  screenConfig:  {
    mode:        'all',             // 'all' | 'watchlist' | 'pattern' | 'manual'
    watchlist:   '',
    pattern:     '',
    manualIds:   '',
    includePayloads, includeDebris, includeRocketBodies,
    manoeuvrableOnly: false,
    minDistKm:   10,
    method:      'foster-akella',
  },
  results:       [],                // conjonctions brutes du screening
  selectedIds:   new Set(),         // clés des événements sélectionnés par l'opérateur
  sortCol:       'riskLevel',
  sortDir:       -1,
  filterText:    '',
  activeChapter: 'S1',
  reportOptions: {
    executive, riskRef, threats, plots, rawData,
  },
  currentJobId:  null,              // job PDF en cours
  generating:    false,
  computing:     false,
};
```

### 3.2 Les 6 étapes

| # | ID | Titre | Rôle |
|---|-----|-------|------|
| 1 | `setup` | Mission Setup | Recherche et sélection de satellites primaires via `/api/tles/search` ; saisie de la fenêtre temporelle |
| 2 | `config` | Screening Config | Mode de screening (catalogue complet / watchlist / pattern / IDs manuels) ; filtres (payloads, débris, corps fusées, manoeuvrables seulement) |
| 3 | `compute` | Conjunction Detection | Appel `POST /api/screening/run` + progress bar SSE + auto-sauvegarde JSON dans `collisions/` |
| 4 | `review` | Results Review | Table triable et filtrable des conjonctions ; sélection manuelle des événements à inclure dans le rapport ; mini-timeline SVG |
| 5 | `chapters` | Report Chapters | Sidebar S1–S6 avec prévisualisation live (pas de génération PDF ici) |
| 6 | `generate` | Generate PDF | Options (chapitres à inclure) → `POST /api/reports/generate` → polling `/api/reports/jobs/:id` → download PDF |

### 3.3 Clé d'événement `_eventKey`

```js
function _eventKey(e) {
  return `${e.norad1}_${e.norad2}_${e.tcaMs}`;
}
```

Utilisée comme identifiant stable dans `WSTATE.selectedIds` (Set).

### 3.4 Auto-save JSON (étape 3)

Après chaque screening réussi, le résultat brut est sauvegardé :

```
POST /api/reports/save-json
{ folder: 'collisions', filename: 'conjunctions_<ISO>.json', data: { generatedAt, elapsed, results } }
```

Destination : `ORBITAL/collisions/conjunctions_YYYY-MM-DDTHH-mm-ss.json`

---

## 4. Pipeline de Screening

**Fichier :** `backend/services/local-screening.service.js`
**Algorithme :** Sieve & Refine (5 étapes)

### 4.1 Paramètres de l'algorithme

| Constante | Valeur | Rôle |
|-----------|--------|------|
| `DH_MAX_KM` | 50 km | Tampon apogée/périgée (Step 1) |
| `INC_TOL_DEG` | 5° | Filtre d'inclinaison max \|Δi\| (Step 1) |
| `SNAPSHOT_COARSE_KM` | 200 km | Seuil filtre instantané multi-snapshot (Step 2) |
| `COARSE_STEP_SEC` | 60 s | Pas de la propagation SGP4 grossière (Step 3) |
| `COARSE_FLAG_KM` | 20 km | Seuil de flaggage (Step 3) |
| `BISECT_TOL_MS` | 100 ms | Précision bisection TCA (Step 4) |
| `BISECT_MAX_ITER` | 60 | Cap itérations bisection |
| `SCREEN_KM_LEO` | 10 km | Seuil rapport final (LEO < 2000 km) |
| `SCREEN_KM_GEO` | 50 km | Seuil rapport final (GEO ≥ 2000 km) |
| `HBR_WL_M` | 10 m | Hard-Body Radius — asset watchlist |
| `HBR_STD_M` | 2 m | Hard-Body Radius — objet catalogue standard |
| `PC_POTENTIAL` | 1×10⁻⁵ | Seuil Pc "collision potentielle" |
| `MAX_PAIRS` | 1000 | Cap de paires traitées par run |
| `MAX_PRIMARY` | 50 | Cap pool primaire |
| `AUTO_HOURS` | 168 h | Fenêtre lookahead auto (7 jours) |

### 4.2 Construction du pool primaire

Priorité décroissante :
1. **`primarySatnums`** passé explicitement par le wizard (Force Protection)
2. **Watchlist nommée** (SDA watchlists)
3. **Fallback** : satellites actuellement en survol (`ctx.state.overhead`)

### 4.3 Les 5 étapes du pipeline

#### Step 1 — Apogee/Perigee Sieve

Filtre géométrique d'impossibilité : une paire est rejetée si :
- `r_p2 > r_a1 + DH_MAX_KM` (s2 toujours au-dessus de s1)
- `r_a2 < r_p1 - DH_MAX_KM` (s2 toujours en-dessous)
- `|Δi| > INC_TOL_DEG` (inclinaisons trop différentes)

Les paramètres orbitaux (`sma`, `ecc`, `inc`, `ra`, `rp`) sont calculés depuis `satrec.no` (mean motion) et `satrec.ecco` (excentricité).

#### Step 2 — Multi-snapshot Coarse Distance Filter

7 snapshots temporels à intervalles de 24h sur la fenêtre de 7 jours :

```
SNAPSHOT_OFFSETS_MS = [0h, 24h, 48h, 72h, 96h, 120h, 144h]
```

Pour chaque snapshot : propagation SGP4 via `satellite.propagate()`. La paire est conservée si la distance ECI est ≤ 200 km à **au moins un snapshot**.

#### Step 3 — Coarse SGP4 Propagation (60 s)

Pour les paires survivantes : propagation à pas de 60 s sur toute la fenêtre. Si `d ≤ 20 km`, l'intervalle `[t-60s, t+60s]` est marqué comme "flagged". Les intervalles overlapping sont fusionnés (`_mergeIntervals`).

#### Step 4 — Bisection TCA

Pour chaque intervalle flagué : bisection sur `f(t) = r_rel(t) · v_rel(t) = 0` (condition d'orthogonalité au TCA). Converge à 100 ms de précision. Calcule la distance de miss à t=TCA et la vitesse relative.

#### Step 5 — Chan's Pc Approximation

Probabilité de collision selon l'approximation de Chan, avec covariance basée sur le régime orbital (LEO/MEO/GEO) et l'âge du TLE :

```
σ(âge) = σ_base × (1 + âge_jours × taux)
taux = 10%/j (LEO) | 5%/j (MEO) | 2%/j (GEO)
```

#### Classification de sévérité

| Sévérité | Conditions |
|----------|-----------|
| `CRITICAL` | Pc ≥ 1×10⁻⁴, ou watchlist haute priorité + Pc ≥ 1×10⁻⁵ |
| `HIGH` | Pc ≥ 1×10⁻⁵, ou watchlist + Pc ≥ 1×10⁻⁶ |
| `MEDIUM` | Pc ≥ 1×10⁻⁶ |
| `LOW` | Tout le reste |

### 4.4 Déclencheurs

- **Manuel** : `POST /api/screening/run` (wizard, étape 3)
- **Automatique** : événement `tles_refreshed` → debounce 10 s → auto-screen pour toutes les watchlists

---

## 5. Service de rapports

**Fichier :** `backend/services/report.service.js`

### 5.1 Catalogue de rapports

```js
const CATALOG = [{
  id:      'force-protection',
  name:    'Force Protection Report',
  script:  'backend/scripts/build_force_report.py',
  pdfName: 'report.pdf',
}];
```

### 5.2 Cycle de vie d'un job

```
generate(reportId, params)
  → crée <jobId> = "<timestamp>_<seq>"
  → mkdir data/reports/<jobId>/
  → écrit params.json  (primarySatnums, primaryNames, selectedEvents, windowDays, dbPath…)
  → job.status = 'running'
  → spawn python3 build_force_report.py --output-dir <jobDir> --params params.json
  → (async) proc.on('close')
      code 0 → cherche report.pdf → rename → <satname>_<YYYYMMDD>.pdf
              → job.status = 'done', job.pdfFile = chemin absolu
      code ≠ 0 → job.status = 'error', job.error = dernières 200 chars stderr
  → _saveMeta(job, jobDir)  → écrit meta.json
```

### 5.3 Paramètres transmis au script Python (`params.json`)

```json
{
  "primarySatnums":    ["32289"],
  "primaryNames":      ["YAOGAN-3"],
  "screenDescription": "full catalogue (30161 satellites)",
  "windowDays":        7,
  "observerName":      "N/A",
  "observerLat":       0,
  "observerLon":       0,
  "generatedAt":       "2026-03-28T...",
  "dbPath":            "/home/.../data/orbital.db",
  "selectedEvents":    [ ...jusqu'à 100 événements sélectionnés par l'opérateur... ]
}
```

### 5.4 Persistance des jobs

À l'init, `_loadHistory()` relit tous les `meta.json` dans `data/reports/*/` pour reconstruire la map des jobs en mémoire (permet de retrouver les anciens PDF après restart).

### 5.5 Nom du fichier PDF

Le renommage se fait côté Node.js (pas Python) :

```
<primaryNames[0]_sanitized>_<YYYYMMDD>.pdf
ex: "YAOGAN-3" → YAOGAN_3_20260328.pdf
```

Caractères non alphanumériques remplacés par `_`, doublons `_` supprimés, `_` en début/fin supprimés.

---

## 6. Script Python

**Fichier :** `backend/scripts/build_force_report.py`
**Dépendances :** `sqlite3` (stdlib), `matplotlib` (optionnel), `lualatex` (système)

### 6.1 Flux principal

```
main()
  1. load_primary(db, params)        → liste de satellites primaires depuis SQLite
  2. compute_events(db, params, ..)  → collisions / conjonctions / manœuvres
  3. generate_plots(db, primary, .)  → PNG matplotlib (altitude vs. temps)
  4. build_latex(params, …)          → string LaTeX complet
  5. lualatex × 2 passes             → report.pdf (2 passes = références + TOC)
```

### 6.2 `load_primary` — Requête SQLite

```sql
SELECT s.*,
       h.sma, h.ecc, h.inc, h.line1, h.line2
FROM satellites s
LEFT JOIN (
    SELECT satnum, sma, ecc, inc, line1, line2,
           ROW_NUMBER() OVER (PARTITION BY satnum ORDER BY epoch_ms DESC) AS rn
    FROM tle_history
) h ON h.satnum = s.satnum AND h.rn = 1
WHERE s.satnum IN (?, ?, ...)
```

Récupère les métadonnées enrichies (pays, type, opérateur, classe UCS) + la dernière entrée TLE de l'historique (SMA la plus récente → altitude).

### 6.3 `compute_events` — Deux chemins

**Chemin principal (`selectedEvents` présent dans params.json) :**

L'opérateur a sélectionné des événements dans le wizard. Le script les normalise via `_normalize_js_event()`, puis les classifie :
- **Collision** : `Pc ≥ 1×10⁻⁵` ou `riskLevel ≥ 4`
- **Conjonction** : tout le reste

Les manœuvres récentes sont récupérées depuis `maneuvers` SQLite (`LIMIT 5`).

**Fallback (pas d'events sélectionnés) :**

Requête directe sur la table `conjunctions` SQLite (si elle existe — non créée par le schéma actuel).

### 6.4 `_normalize_js_event` — Normalisation JS → Python

Gère le type mismatch JS↔Python :

```python
def _normalize_js_event(e):
    tca_ms = e.get('tcaMs')
    if tca_ms is None and e.get('tca'):     # fallback ISO string
        iso = e['tca'].rstrip('Z').replace('+00:00', '')
        tca_ms = int(datetime.fromisoformat(iso)
                     .replace(tzinfo=timezone.utc).timestamp() * 1000)
    return {
        'tca':         tca_ms,
        'miss_km':     e.get('missDistKm'),
        'pc':          e.get('pc'),
        'risk_level':  e.get('riskLevel', 1),
        'name2':       e.get('name2') or str(e.get('norad2', 'UNK')),
        'country':     e.get('country'),
        'sensor_type': e.get('sensor_type') or e.get('type'),
        'object_type': e.get('object_type') or e.get('type'),
    }
```

La comparaison satnum utilise `str()` des deux côtés pour absorber le mismatch int/string SQLite vs. JS.

### 6.5 Génération des plots matplotlib

Pour chaque satellite primaire : récupère `tle_history` (epoch_ms, sma) → altitude vs. temps → PNG 8×3 pouces, 150 dpi, fond blanc, sauvegardé dans `<jobDir>/plots/<satnum>_orbit.png`.

Inclus dans §1 du PDF via `\IfFileExists` LaTeX (silencieux si absent).

### 6.6 Document LaTeX généré

Format : **A4 paysage**, 10pt, marges 1.5–1.8cm
Compilateur : **LuaLaTeX** (2 passes pour les références croisées et longtables)
Packages : `geometry`, `longtable`, `tabularx`, `xcolor`, `graphicx`, `titlesec`, `fancyhdr`, `hyperref`

| Section | Contenu |
|---------|---------|
| Page de garde | Titre, fenêtre temporelle, satellites, observateur, date de génération |
| Executive Summary | Tableau de synthèse : n_col, n_conj, n_man, fenêtre, screened against |
| §1 Force Protection Assessment | Table des satellites (NORAD, pays, type, classe, altitude, opérateur) + plots altitude |
| §2 Potential Collisions | Table par satellite : Risk (coloré), Object, Country, Type, Obj Type, TCA, Miss (km), Pc |
| §3 Potential Conjunctions | Table par satellite : idem sans Pc |
| §4 Recent Maneuvers | Table Δa (km), ΔV (m/s), Severity depuis `maneuvers` SQLite |
| §5 Risk Categorisation | Tableau de référence Risk 1–5 avec couleurs et critères |

**Couleurs de risque :**

| Niveau | Couleur | Hex | Critères |
|--------|---------|-----|---------|
| 1 Very Low | `riskVeryLow` | `#DDEEFF` | miss > 10 km, Pc < 1e-7 |
| 2 Low | `riskLow` | `#D5F0D5` | miss 5–10 km, Pc 1e-7 à 1e-5 |
| 3 Medium | `riskMedium` | `#FFF3CC` | miss 1–5 km, Pc 1e-5 à 1e-4 |
| 4 High | `riskHigh` | `#FFD6CC` | miss 0.5–1 km, Pc 1e-4 à 1e-3 |
| 5 Very High | `riskVeryHigh` | `#FF9999` | miss < 0.5 km, Pc > 1e-3 |

---

## 7. Routes API

**Fichier :** `backend/routes/reports.routes.js`

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| `GET` | `/api/reports/catalog` | Liste les types de rapports disponibles |
| `GET` | `/api/reports/jobs` | Historique de tous les jobs PDF |
| `GET` | `/api/reports/jobs/:id` | Statut d'un job (status, error, hasPdf) |
| `POST` | `/api/reports/generate` | Lance un nouveau job `{ reportId, params }` |
| `GET` | `/api/reports/jobs/:id/pdf` | Télécharge le PDF (stream) |
| `POST` | `/api/reports/save-json` | Sauvegarde un JSON de résultats `{ folder, filename, data }` |

**Screening :** `backend/routes/sda.routes.js`

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| `POST` | `/api/screening/run` | Lance le CA `{ primarySatnums, watchlist, hours ≤ 168, screenCatalog }` |
| `GET` | `/api/screening/results` | Derniers résultats en cache |
| `GET` | `/api/screening/stats` | Comptages par sévérité |

**Sécurité `save-json` :**
- Path traversal : `outFolder.startsWith(projectRoot)` obligatoire
- Sanitisation nom : `/[^a-zA-Z0-9_\-.]/g → '_'`
- Extension forcée : `.json` uniquement

---

## 8. Utilisation de SQLite

**Fichier DB :** `data/orbital.db`
**Mode :** WAL (Write-Ahead Logging), `synchronous = NORMAL`, `cache_size = -64000` (64 MB)
**Bibliothèque Node.js :** `better-sqlite3` (API synchrone, très haute performance)
**Accès Python :** `sqlite3` stdlib, mode `ro` (read-only via URI)

### 8.1 Tables utilisées par le module Force Protection

#### `satellites` (table principale)

```sql
satnum       TEXT PRIMARY KEY    -- NORAD ID (stocké comme TEXT)
name         TEXT
line1, line2 TEXT                -- TLE bruts pour reconstruction SGP4
epoch_ms     INTEGER             -- epoch Unix ms (indexé)
sma, ecc, inc, raan, argp,
mean_motion, mean_anomaly, bstar REAL   -- éléments orbitaux dérivés
object_type, country, sensor_type,
user_class, ucs_purpose, ucs_detailed,
operator                         TEXT   -- enrichissement UCS/SATCAT
is_manoeuvrable  INTEGER DEFAULT 1
threat_cap, threat_org  INTEGER          -- scores menace calculés
resolution_m    REAL
source, updated_at  TEXT
```

**Upsert Node.js :** `INSERT OR CONFLICT(satnum) → UPDATE` conditionnel sur `epoch_ms > ancien` — ne régresse jamais un TLE vers une époque plus vieille. Les champs métadonnées utilisent `COALESCE(excluded, existing)` pour ne pas écraser les données enrichies.

**Usage Python :** lecture par `load_primary()` pour obtenir les métadonnées enrichies.

#### `tle_history`

```sql
id           INTEGER PRIMARY KEY AUTOINCREMENT
satnum       TEXT    NOT NULL
epoch_ms     INTEGER NOT NULL
sma, ecc, inc, raan, argp, mean_motion, mean_anomaly  REAL
line1, line2 TEXT
UNIQUE(satnum, epoch_ms)
```

**Usage :** `generate_plots()` récupère l'historique d'altitude (`epoch_ms`, `sma`) pour le graphe matplotlib. `load_primary()` joint sur le dernier TLE via `ROW_NUMBER() OVER (PARTITION BY satnum ORDER BY epoch_ms DESC)`.

#### `maneuvers`

```sql
id           INTEGER PRIMARY KEY AUTOINCREMENT
satnum       TEXT    NOT NULL
ts           INTEGER NOT NULL   -- timestamp ms de la manœuvre détectée
type         TEXT               -- 'altitude_raise' | 'altitude_lower' | 'plane_change'...
delta_a_km   REAL               -- variation SMA (km)
delta_i_deg  REAL               -- variation inclinaison
delta_raan_deg REAL
z_score      REAL               -- anomalie statistique
dv_est_ms    REAL               -- ΔV estimé (m/s)
severity     TEXT               -- 'LOW' | 'MEDIUM' | 'HIGH'
```

**Usage :** `compute_events()` récupère les 5 dernières manœuvres par satellite primaire pour §4 du PDF.

#### Tables non utilisées directement par le rapport

| Table | Rôle |
|-------|------|
| `watchlists` / `watchlist_members` | Pool primaire par nom via `WatchlistService` |
| `sitreps` | SITREP automatique (indépendant du rapport PDF) |
| `ops_log` | Audit opérationnel |

### 8.2 Accès Node.js → Python (handoff)

Le script Python accède à SQLite en **read-only** via l'URI SQLite :

```python
db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
db.row_factory = sqlite3.Row   # accès par nom de colonne
```

Le chemin absolu de `orbital.db` est transmis dans `params.json` (`dbPath`), calculé côté Node.js :

```js
_getDbPath() {
  return path.resolve(path.join(this.ctx.DATA_PATHS.state, '..', 'orbital.db'));
}
```

### 8.3 Satrecs et SQLite — le problème de sérialisation

Les objets `satrec` de `satellite.js` sont des structures JS complexes (Float64Array, fonctions internes) — **non sérialisables en JSON ni en SQLite**.

**Ce que SQLite stocke :** `line1` + `line2` (chaînes TLE brutes).
**Ce que SQLite ne stocke pas :** le `satrec` (objet JS en mémoire).

**Reconstruction à chaque démarrage :**

1. `tles.service._readCache()` lit les satellites depuis SQLite (sans satrec)
2. `_rebuildMissingSatrecs()` boucle sur `imagingTLEs` et appelle `satellite.twoline2satrec(line1, line2)` pour chaque satellite
3. `local-screening.service._doRun()` reconstruit en urgence les satrecs encore manquants (filet de sécurité)

**Bug corrigé (2026-03-28) :** Le chemin "fresh SQLite cache" de `refresh()` retournait avant d'appeler `_rebuildMissingSatrecs()` → 30k satellites sans satrec → pipeline CA retournait 0 paires.

---

## 9. Algorithmes de Conjunction Assessment

### 9.1 Éléments orbitaux depuis satrec

```
n   = satrec.no / 60          rad/s   (satrec.no est en rad/min dans satellite.js)
sma = (μ / n²)^(1/3)          km      demi-grand axe
ecc = satrec.ecco                      excentricité
inc = satrec.inclo × 180/π    degrés
ra  = sma × (1 + ecc)          km      rayon apogée
rp  = sma × (1 - ecc)          km      rayon périgée
alt = sma - R_EARTH            km      altitude moyenne (R_EARTH = 6378.137 km)
μ   = 398600.4418              km³/s²
```

### 9.2 Filtre Apogée/Périgée (Step 1)

Complexité : O(N_primaire × N_secondaire) — 1 satellite primaire × 30k catalogue → 30k comparaisons en quelques ms.

```
Rejeter si :
  r_p2 > r_a1 + 50 km   →  s2 toujours au-dessus de s1
  r_a2 < r_p1 - 50 km   →  s2 toujours en-dessous
  |inc1 - inc2| > 5°     →  plans trop différents (fermeture géométrique impossible)
```

Pour YAOGAN-3 (i ≈ 97.83°, alt ≈ 594 km) : ~1983 paires passent ce filtre sur 30k.

### 9.3 Propagation SGP4

Via `satellite.js` (port JS du modèle SGP4-SDP4 AFSPC) :

```js
satellite.propagate(satrec, date)
// → { position: {x,y,z}, velocity: {x,y,z} }   km, km/s en ECI J2000
```

Utilisé aux Steps 2, 3, 4.

### 9.4 Bisection TCA (Step 4)

Cherche t* tel que **f(t*) = r_rel(t*) · v_rel(t*) = 0** (vecteurs relatifs position/vitesse orthogonaux).

```
f(t) = Σᵢ (p1ᵢ - p2ᵢ)(v1ᵢ - v2ᵢ)   pour i ∈ {x, y, z}
```

Algorithme : bisection standard [tLo, tHi] → converge quand |tHi - tLo| ≤ 100 ms. Cap à 60 itérations. Précision finale : position recalculée à t* → distance de miss réelle.

### 9.5 Probabilité de collision — Approximation de Chan

Approximation analytique dans le plan de rencontre (2D gaussienne). La covariance combinée est estimée par régime orbital :

| Régime | σ_r | σ_i | σ_c |
|--------|-----|-----|-----|
| LEO < 400 km | 0.15 km | 1.00 km | 0.08 km |
| LEO 400–600 km | 0.10 km | 0.70 km | 0.05 km |
| LEO 600–1000 km | 0.08 km | 0.50 km | 0.04 km |
| LEO 1–2 Mm | 0.05 km | 0.30 km | 0.03 km |
| MEO | 0.03 km | 0.15 km | 0.02 km |
| GEO | 0.10 km | 0.50 km | 0.05 km |

Scaling par âge du TLE :

```
σ_âge = σ_base × (1 + âge_j × taux)
taux = 10%/j (LEO) | 5%/j (MEO) | 2%/j (GEO)
âge_j = min(max((now - epochMs) / 86400000, 0), 14)  [jours, plafonné à 14]
```

HBR (Hard-Body Radius) :

```
HBR_total_km = (HBR_primaire + HBR_secondaire) / 1000
HBR_primaire  = 10 m   (asset watchlist)
HBR_secondaire = 2 m   (objet catalogue standard)
```

### 9.6 Niveaux de risque

| Niveau | Conditions distance | Conditions Pc |
|--------|---------------------|---------------|
| 5 Very High | miss < 0.1 km | Pc > 1×10⁻³ |
| 4 High | miss < 0.5 km | Pc > 1×10⁻⁴ |
| 3 Medium | miss < 1.0 km | Pc > 1×10⁻⁵ |
| 2 Low | miss < 3.0 km | Pc > 1×10⁻⁶ |
| 1 Very Low | sinon | sinon |

---

## 10. Flux de données complet

```
Opérateur
   │
   ▼ ÉTAPE 1 : sélection satellite
   GET /api/tles/search?q=yaogan        → TLEService.search() → index mémoire (SQLite en arrière)
   GET /api/ucs/:satnum                 → enrichissement pays, opérateur, type
   │
   ▼ ÉTAPE 2 : configuration screening
   (client-side uniquement, dans WSTATE.screenConfig)
   │
   ▼ ÉTAPE 3 : calcul CA
   POST /api/screening/run
     { primarySatnums: ["32289"], hours: 168, screenCatalog: true }
      │
      ▼ sda.routes.js → LocalScreeningService._doRun()
         1. rawSats  = ctx.state.imagingTLEs  (30k sats chargés depuis SQLite)
         2. rebuild  satrecs manquants (satellite.twoline2satrec)
         3. allSats  = rawSats.filter(s => s.satrec)
         4. primary  = allSats.filter(satnum ∈ primarySatnums)
         5. secondary = allSats (screenCatalog=true)
         6. Step 1   Sieve → ~1983 paires (YAOGAN-3 exemple)
         7. Step 2   CoarseFilter 7 snapshots → ~7 paires
         8. Steps 3+4 TCA 60s + bisection
         9. Step 5   Chan Pc
         10. SSE screening_alert pour HIGH/CRITICAL
      │
      ▼ { results: [...], pairsScreened: N, pairsFiltered: M }

   POST /api/reports/save-json
     → collisions/conjunctions_<ts>.json

   ▼ ÉTAPE 4 : review + sélection
   (client-side : tri, filtre, WSTATE.selectedIds)

   ▼ ÉTAPE 5 : prévisualisation chapitres
   (client-side uniquement)

   ▼ ÉTAPE 6 : génération PDF
   POST /api/reports/generate
     { reportId: 'force-protection', params: { primarySatnums, selectedEvents[≤100], windowDays, dbPath, ... } }
      │
      ▼ ReportService.generate()
         mkdir data/reports/<jobId>/
         write params.json
         spawn python3 build_force_report.py --output-dir <jobDir> --params params.json
            │
            ▼ Python (lecture SQLite read-only)
               load_primary()      → SELECT satellites JOIN tle_history (ROW_NUMBER)
               compute_events()    → normalize selectedEvents JS → classify collision/conj
                                   + SELECT maneuvers WHERE satnum = ? LIMIT 5
               generate_plots()    → SELECT tle_history → matplotlib → PNG
               build_latex()       → f-string LaTeX complet
               lualatex × 2       → report.pdf
            │
         Node.js proc.on('close')
            rename report.pdf → <name>_<YYYYMMDD>.pdf
            job.status = 'done'
            write meta.json

   GET /api/reports/jobs/:id            → polling status (toutes les 2s, max 60 essais)
   GET /api/reports/jobs/:id/pdf        → stream PDF download
```

---

## 11. Bugs connus et correctifs appliqués

### 11.1 `h()` helper — nombres comme enfants DOM

**Problème :** `el.appendChild(42)` → TypeError car `appendChild` n'accepte que des Node.
**Fix :** Conversion via `String(c)` avant `createTextNode` pour `number` et `boolean`.

### 11.2 Bouton "Générer le PDF" toujours désactivé

**Problème :** `el.setAttribute('disabled', false)` → attribut HTML présent = disabled (présence suffit).
**Fix :** Spread conditionnel : `...(WSTATE.generating ? { disabled: true } : {})`.

### 11.3 Événements non transmis au PDF

**Problème :** `report.service.generate()` n'écrivait pas `selectedEvents` dans `params.json`.
**Fix :** `jobParams.selectedEvents = params.selectedEvents || []`.

### 11.4 Type mismatch satnum JS↔Python

**Problème :** SQLite stocke satnum INTEGER, JS envoie des strings → `"32289" == 32289` est `False` en Python → tous les événements filtrés.
**Fix :** `str(e.get('norad1', '')) == satnum_s` avec `satnum_s = str(satnum)` des deux côtés.

### 11.5 "Script exited 0 but PDF not found"

**Problème :** Python renommait `report.pdf` → `YAOGAN_20260328.pdf`. Node.js (code en mémoire avant restart) cherchait `report.pdf`.
**Fix :** Python génère toujours `report.pdf`, le renommage se fait côté Node.js (exécuté depuis le code rechargé après restart).

### 11.6 "0 paires analysées" — satrecs non reconstruits au démarrage

**Problème :** `tles.service._readCache()` via SQLite retourne des satellites sans `satrec`. Le chemin "fresh cache" de `refresh()` retournait tôt sans appeler `_rebuildMissingSatrecs()`. → `allSats.filter(s => s.satrec)` retournait [].

**Fix (2026-03-28) :**
1. `tles.service.js` : ajout de `this._rebuildMissingSatrecs()` avant le `return` anticipé du chemin SQLite fresh-cache
2. `local-screening.service._doRun()` : filet de sécurité — reconstruit les satrecs manquants avant le pipeline

### 11.7 Screening ignorait les satellites primaires du wizard

**Problème :** Le wizard n'envoyait pas `primarySatnums` à `/api/screening/run` ; le service utilisait les satellites en survol (souvent vides après restart) comme fallback.
**Fix :** Ajout de `primarySatnums` dans la requête fetch (étape 3), le route handler `sda.routes.js`, et la logique de pool primaire dans `_doRun`.

### 11.8 Avertissement "0 résultats" disparaissait immédiatement

**Problème :** Un appel spurieux à `renderWizard()` dans la branche 0-résultats écrasait l'affichage du message d'avertissement jaune.
**Fix :** Suppression de l'appel `renderWizard()` dans cette branche.

---

## 12. Limitations actuelles

| Limitation | Impact | Contournement potentiel |
|-----------|--------|------------------------|
| `INC_TOL_DEG = 5°` | Paires avec Δi > 5° ignorées même si géométriquement possibles (orbites très elliptiques) | Augmenter pour les cas GEO/MEO ou orbites très excentriques |
| `MAX_PAIRS = 1000` | Paires au-delà du cap ignorées | Log d'avertissement visible ; augmenter si nécessaire |
| Covariance estimée | Chan's Pc utilise une covariance modèle (pas de données OD/CARA réelles) | Acceptable usage éducatif/opérationnel premier niveau |
| LuaLaTeX requis | Si absent du système, génération PDF échoue | `sudo apt install texlive-full` ou `texlive-luatex` |
| `selectedEvents ≤ 100` | Maximum 100 événements envoyés au script Python | Limite hardcodée : `selected.slice(0, 100)` dans `_doGenerate` |
| Table `conjunctions` absente | Le fallback Python la cherche dynamiquement — elle n'existe pas dans le schéma actuel | Voie principale (`selectedEvents`) ne dépend pas de cette table |
| Screening synchrone (Node.js) | Le pipeline CA bloque l'event loop pour des catalogues de 30k satellites | Acceptable pour usage non-concurrent ; candidat à un Worker Thread |
| Rapport non authentifié | Aucune signature ni vérification d'identité de l'opérateur sur le PDF | Usage interne uniquement |
