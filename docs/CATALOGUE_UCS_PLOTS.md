# Catalogue TLE, Classification UCS & Plots Studio — Référence technique

> Dernière mise à jour : 2026-03-24
> Couvre : `backend/services/satcat.service.js`, `ucs.service.js`, `lib/orbital-utils.js`,
> `lib/spacetrack-utils.js`, `backend/routes/tles.routes.js`,
> `public/modules/18-tle-catalog.js`, `17-ucs-catalog.js`, `20-plots-studio.js`

---

## Table des matières

1. [Vue d'ensemble du pipeline d'enrichissement](#1-vue-densemble-du-pipeline-denrichissement)
2. [Sources et parsing TLE](#2-sources-et-parsing-tle)
3. [Classification des satellites (satcat.service)](#3-classification-des-satellites-satcatservice)
4. [Base de données UCS (ucs.service)](#4-base-de-données-ucs-ucsservice)
5. [Filtre isManoeuvrable](#5-filtre-ismanoeuvrable)
6. [Catalogue TLE — interface (18-tle-catalog.js)](#6-catalogue-tle--interface-18-tle-catalogjs)
7. [Catalogue UCS — interface (17-ucs-catalog.js)](#7-catalogue-ucs--interface-17-ucs-catalogjs)
8. [Plots Studio — interface (20-plots-studio.js)](#8-plots-studio--interface-20-plots-studiojs)
9. [API endpoints](#9-api-endpoints)
10. [Flux de données complet](#10-flux-de-données-complet)

---

## 1. Vue d'ensemble du pipeline d'enrichissement

```
Fichiers TLE locaux (TEMP_*.txt)
SpaceTrack API
CelesTrak API
        │
        ▼ parseTLEBlock() / parseOMMArray()
state.imagingTLEs[]          ← catalogue brut (nom + ligne1 + ligne2 + satrec)
        │
        ├──▶ satcat.service.enrichTLEs()
        │         CelesTrak SATCAT CSV
        │         → country, sensorType (regex rapide)
        │
        └──▶ ucs.service.enrichTLEsFromUCS()
                  UCS TSV (~1 500 satellites référencés)
                  → sensorType (reclassifié précisément)
                  → userClass, ucsPurpose, ucsDetailed, operator
                  │
                  ▼
         ucs.service.rebuildCatalogCaches()
                  → RCACHE['tles-catalog']   (réponse /api/tles/catalog)
                  → RCACHE['ucs-catalog']    (réponse /api/ucs/catalog)
```

Tous les enrichissements sont **additifs** : si l'UCS reclassifie un satellite, son type UCS prime sur la regex satcat. Si un satellite n'est pas dans l'UCS, la regex satcat reste.

---

## 2. Sources et parsing TLE

### Format accepté

Le parser `parseTLEBlock(text)` dans `lib/spacetrack-utils.js` accepte les deux formats :

**Format 3LE (avec nom) :**
```
STARLINK-1007
1 44713U 19074A   26083.52... .00001234 ...
2 44713  53.0521 ...
```

**Format 2LE (sans nom) — issu des fichiers TEMP_* :**
```
0                          ← placeholder (parsé comme nom vide)
1 44713U 19074A   26083.52...
2 44713  53.0521 ...
```

**Format OMM JSON (SpaceTrack API) :**
```json
{ "NORAD_CAT_ID": "44713", "OBJECT_NAME": "STARLINK-1007",
  "TLE_LINE1": "1 44713...", "TLE_LINE2": "2 44713..." }
```

### Objet satellite produit

```javascript
{
  name:    "STARLINK-1007",
  satnum:  "44713",          // chaîne, 5–7 chiffres extraits de line1[2:7]
  line1:   "1 44713U ...",
  line2:   "2 44713 ...",
  satrec:  { /* satellite.js satrec */ },
  epochMs: 1710000000000,    // null si erreur de parse
}
```

### Calcul de l'époque TLE

```javascript
// Dans satrec2epochMs(satrec) :
year = (satrec.epochyr < 57) ? 2000 + epochyr : 1900 + epochyr
epochMs = Date.UTC(year, 0, 1) + (epochdays − 1) × 86_400_000
```

### Priorité de chargement des fichiers locaux

```javascript
const PRIORITY = [
  'SpaceTrack',                    // 1er — le plus autoritaire
  'CelestrakSupplementalStable',   // 2e
  'CelestrakSupplemental',         // 3e — noms propres
  'SpaceBook', 'AIUB', 'MacCant'   // sources secondaires
];
```

Pour chaque NORAD, seule l'entrée avec l'`epochMs` **le plus récent** est conservée.

### Validation d'époque (anti-corruption)

Un TLE est **rejeté** si :
```
epochMs < (now − 365 jours)    → trop vieux (corruption probable)
epochMs > (now + 24 h)         → dans le futur (bug de calcul)
```

---

## 3. Classification des satellites (satcat.service)

### Source

`GET https://celestrak.org/pub/satcat.csv`
Cache : `data/cache/satcat.json`, durée : **7 jours**

### Colonnes CSV utilisées

| Colonne CSV | Champ interne |
|-------------|---------------|
| `NORAD_CAT_ID` | clé de la Map |
| `COUNTRY_CODE` | `country` |
| `OBJECT_TYPE` | `type` (PAYLOAD / DEBRIS / ROCKET BODY / TBA) |
| `OBJECT_NAME` | `name` (fallback si TLE a `SAT-XXXXX`) |

### Fonction `guessSensorType(name, objectType)`

Classification en 8 types via **expressions régulières sur le nom** :

| Type | Pattern principal (exemples) |
|------|------------------------------|
| `SAR` | SAR, COSMO, ICEYE, CAPELLA, UMBRA, KOMPSAT-5, TERRASAR, RADARSAT |
| `OPT` | PLANET, DOVE, WORLDVIEW, PLEIADES, SENTINEL-2/3, LANDSAT, GAOFEN |
| `RECON` | MISTY, USA-*, KH-*, HEXAGON, GAMBIT |
| `ELINT` | TRUMPET, FERRET, COSMOS-245x/246x/247x/248x/249x, YANTAR |
| `SIGINT` | MENTOR, ADVANCED ORION, RHYOLITE, VORTEX, MAGNUM |
| `NAV` | GPS, NAVSTAR, GLONASS, GALILEO, BEIDOU, IRNSS |
| `MET` | METEOSAT, GOES, NOAA, FENGYUN, METEOR, HIMAWARI |
| `COMM` | STARLINK, ONEWEB, IRIDIUM, GLOBALSTAR, INTELSAT, EUTELSAT |
| `UNK` | (défaut si aucun pattern ne correspond) |

La classification regex est **rapide mais approximative**. L'UCS la remplace pour les ~1 500 satellites qu'il référence.

### Pipeline `enrichTLEs()`

```
1. Chargement satcat.csv (cache 7j, fetch si absent ou périmé)
2. Pour chaque satellite dans state.imagingTLEs :
   a. Trouver l'entrée satcat par NORAD
   b. Si nom actuel = "SAT-XXXXX" → remplacer par le nom satcat
   c. Copier country et sensorType
3. Déclencher ucs.service.enrichTLEsFromUCS()
```

---

## 4. Base de données UCS (ucs.service)

### Source

`https://www.ucs.org/sites/default/files/2024-01/UCS-Satellite-Database%205-1-2023%20%28text%29.txt`
Cache : `data/cache/ucs_catalog_v3.json`, durée : **7 jours**, version : `CACHE_V = 3`
Validation : le fichier doit contenir **> 500 entrées** pour être accepté

### Structure d'une entrée UCS

```javascript
{
  norad:           "44713",
  name:            "STARLINK-1007",
  country:         "USA",
  operator:        "SpaceX",
  users:           "Commercial",
  purpose:         "Communications",
  detailedPurpose: "Broadband Internet",
  orbitClass:      "LEO",
  perigee:         540,            // km
  apogee:          550,            // km
  inclination:     53.0,           // °
  launchDate:      "2019-11-11",
  contractor:      "SpaceX",
  launchSite:      "Cape Canaveral",
  cospar:          "2019-074A",
  comments:        "",
  // champs calculés :
  sensorType:      "COMM",         // depuis _classifySensor()
  userClass:       "COM",          // depuis _classifyUsers()
}
```

### Algorithme `_classifySensor(entry)`

Analyse `detailedPurpose + purpose + comments` **dans cet ordre de priorité** :

```
1. "electronic intelligence"            → ELINT
2. "signals intelligence" | "sigint"    → SIGINT
3. "reconnaissance" | "surveillance"
   | "situational awareness"
   | "early warning"                    → RECON
4. "radar imaging" | "synthetic aperture"
   | "maritime surveillance"
   | "subsurface imaging"               → SAR
5. "meteorolog*" | "weather"            → MET
6. "optical" | "multispectral"
   | "hyperspectral" | "infrared"
   | "thermal" | "video" | "imaging"
   | "remote sensing" | "earth obs*"
   | "earth science" | "ais"
   | "maritime observation"             → OPT
7. "navigation" | "positioning"         → NAV
8. "communications" | "data relay"
   | "iot" | "amateur radio"            → COMM
9. (défaut)                             → UNK
```

**Pourquoi cette priorité ?** Un satellite RECON peut avoir "imaging" dans sa description détaillée, mais la surveillance prime sur l'optique. Même logique pour ELINT > SIGINT > RECON.

### Algorithme `_classifyUsers(entry)`

Analyse le champ `users` (texte libre) :

```
Si contient "military" ET "government"  → MIL_GOV
Si contient "military"                  → MIL
Si contient "government"                → GOV
Si contient "civil"                     → CIV
Si contient "commercial"                → COM
(défaut)                                → UNK
```

### Pipeline `enrichTLEsFromUCS()`

```
1. Construire Map<norad → ucsEntry>
2. Pour chaque satellite dans state.imagingTLEs :
   a. Chercher par NORAD dans la Map UCS
   b. Si trouvé :
      - sensorType   ← _classifySensor() (remplace la regex satcat)
      - userClass    ← _classifyUsers()
      - ucsPurpose   ← ucsEntry.purpose
      - ucsDetailed  ← ucsEntry.detailedPurpose
      - country      ← ucsEntry.country (si non défini)
      - operator     ← ucsEntry.operator
3. Appeler rebuildCatalogCaches()
```

### `rebuildCatalogCaches()`

Construit deux structures mises en cache dans `RCACHE` (objet en mémoire) :

**`RCACHE['tles-catalog']` :**
```javascript
{
  sats: [{
    satnum, name, sensorType, country, epochMs, ageHours,
    userClass, ucsPurpose, ucsDetailed, operator
    // line1 et line2 NON inclus dans le catalog — récupérés via /api/tles/:satnum
  }],
  meta: {
    count,
    staleCount,     // satellites avec ageHours > 48
    updatedAt,
    typeDist: { OPT: 234, SAR: 89, COMM: 14532, ... },
    quota:    { used, limit: 300, pct, nearLimit, atLimit },
    refresh:  { status, pct, source, ts }
  }
}
```

**`RCACHE['ucs-catalog']` :** tableau complet des entrées UCS (trié par nom)

---

## 5. Filtre isManoeuvrable

Défini dans `lib/orbital-utils.js`. Utilisé par SACM pour filtrer les 30 000 objets à ~7 500 candidats.

### Logique de décision (ordre de priorité)

```
1. objectType === 'DEBRIS'       → false
   objectType === 'ROCKET BODY'  → false
   objectType === 'TBA'          → true  (inclus par précaution)
   objectType === 'PAYLOAD'      → true

2. (fallback — heuristique sur le nom) :
   Contient " DEB", " R/B", " COOLANT", " SHROUD",
   " TANK", " ADAPTER", " PLATFORM", " PKG"    → false

   Préfixe rocket body :
   CZ-, SL-, H-2, H-IIA, ARIANE, DELTA,
   ATLAS, SOYUZ, PROTON                         → false

   Regex fragment : /^\d{4}-\d{3}[A-Z]{2,}$/
   (ex. "2021-001ABC")                          → false

3. ecc > 0.5  → false  (étage GTO ou débris à haute excentricité)

4. (défaut) → true
```

### Impact sur les données

| Étape | Nombre d'objets |
|-------|----------------|
| Catalogue complet | ~30 000 |
| Après `isManoeuvrable()` | ~7 500 |
| Satellites avec rolling history ≥ 3 pts | ~5 000 après 2 refreshes |

---

## 6. Catalogue TLE — interface (18-tle-catalog.js)

### Ouverture

- Raccourci clavier `T`
- Bouton "🛰 Catalogue" dans la toolbar

### État persisté (`localStorage`)

Clé : `orbital_tle_cat_filters`
```javascript
{
  types:     [],           // ex. ['OPT', 'SAR']
  q:         '',           // texte de recherche
  staleOnly: false         // filtre TLEs périmés > 48h
}
```

### Pipeline de filtrage

```
_catalog.sats   (33 000+ entrées)
        │
        ├─ si types.length > 0 : garder sensorType ∈ types
        ├─ si staleOnly      : garder ageHours > 48
        └─ si q (recherche)  : tester sur name.toLowerCase()
                                               satnum
                                               country.toLowerCase()
                                               ucsPurpose.toLowerCase()
        │
        ▼ _filtered[]
        │
        ├─ Tri sur _sortCol (name | satnum | sensorType | country | ageHours)
        │         _sortAsc (true = croissant)
        │         null/undefined → Infinity (fin de liste)
        │
        ▼
        Pages de 100 (PAGE_SIZE = 100)
        ▼
        Tableau HTML (rendu)
```

### Colonnes du tableau

| Colonne | Champ | Triable | Notes |
|---------|-------|---------|-------|
| Nom | `name` | ✓ | Tronqué avec `title` |
| NORAD | `satnum` | ✓ | 5–7 chiffres |
| Type | `sensorType` | ✓ | Badge coloré |
| Pays | `country` | ✓ | Code 2–3 lettres |
| Âge TLE | `ageHours` | ✓ | Tri par défaut croissant |
| Màj | — | — | Bouton ↻ SpaceTrack individuel |

**Tri par défaut :** `ageHours` croissant (les TLEs les plus frais en premier).

### Couleurs des types

```javascript
OPT    → #4f8ff8  (bleu)
SAR    → #c084fc  (violet)
RECON  → #fb8a30  (orange)
ELINT  → #f05353  (rouge)
SIGINT → #f0bb0e  (jaune)
NAV    → #22d464  (vert)
MET    → #7ee8fa  (cyan clair)
COMM   → #6882a4  (bleu-gris)
UNK    → #3d5070  (gris foncé)
```

### Couleurs d'âge TLE

```
ageHours ≤ 24    → `tlec-age-fresh`   (vert)
24 < h ≤ 48      → `tlec-age-ok`      (bleu)
48 < h ≤ 120     → `tlec-age-stale`   (orange)
h > 120          → `tlec-age-old`     (rouge)
null             → `tlec-age-unknown` (gris)
```

### Quota SpaceTrack

Affiché dans la barre d'outils. Seuils :
- `nearLimit` : zone d'avertissement (orange)
- `atLimit` : quota épuisé (rouge) → boutons de mise à jour désactivés
- Limite officielle : **300 req/jour**

### Panneau de détail (clic sur une ligne)

Affiche :
- Nom + NORAD + badge type
- Pays, opérateur
- Âge TLE + époque ISO
- Mission UCS (`ucsPurpose`, `ucsDetailed`)
- Classe utilisateur (`userClass`)
- Les deux lignes TLE brutes

**Boutons d'action :**
- `↻ Mettre à jour (SpaceTrack)` → `POST /api/tles/fetch-norad { satnum }`
- `📋 Copier TLE` → clipboard avec le 3LE complet
- `🌐 Voir en 3D` → ouvre `/orbital?satnum=XXXXX`
- `📈 Évolution altitude` → `ALT_PLOT.open(satnum, name)` (`19-altitude-plot.js`)
- `📊 Plots Studio` → `PLOTS_STUDIO.open(satnum, name)` (`20-plots-studio.js`)

### Mise à jour individuelle via SpaceTrack

```
1. GET /api/tles/status → vérifier quota
2. Si atLimit → afficher erreur, bloquer
3. Si nearLimit → demander confirmation
4. POST /api/tles/fetch-norad { satnum }
5. Phases de feedback : "Connexion…" → "Auth…" → "NORAD XXXXX…"
6. Résultat : afficher "✓ mis à jour" ou "✗ erreur"
```

### Barre de progression SSE

Le modal écoute `EventSource('/api/events')` sur l'événement `tleProgress` :
```javascript
{ status: 'refreshing'|'fetching'|'parsing'|'saving'|'idle', pct, source, ts, count, quota }
```
Timeout de sécurité : si le dernier `ts` date de plus de **8 minutes**, le statut est forcé à `idle` (le serveur a peut-être planté en milieu de refresh).

---

## 7. Catalogue UCS — interface (17-ucs-catalog.js)

### État persisté (`localStorage`)

Clé : `orbital_ucs_filters`
```javascript
{
  types:   [],     // sensorType actifs
  users:   [],     // userClass actifs
  orbits:  [],     // orbitClass actifs
  q:       '',     // recherche texte
  country: ''      // filtre pays
}
```

### Système de filtres combinés

```
ucs_array (tous les satellites UCS)
        │
        ├─ types.length > 0  : sensorType ∈ types
        ├─ users.length > 0  : userClass ∈ users
        ├─ orbits.length > 0 : orbitClass ∈ orbits
        ├─ country           : country.toLowerCase().includes(country)
        └─ q                 : name | country | operator | purpose | detail ← toLowerCase()
        │
        ▼ résultats filtrés
        │
        ├─ Tri par colonne (name | country | sensorType | userClass | orbitClass | launchDate)
        │
        ▼
        Pages de 100 (PAGE_SIZE = 100)
```

### Types de capteurs (TYPE_CFG)

```javascript
[
  { v: 'OPT',    label: 'IMINT OPT',  color: '#4f8ff8' },
  { v: 'SAR',    label: 'IMINT SAR',  color: '#c084fc' },
  { v: 'ELINT',  label: 'ELINT',      color: '#f05353' },
  { v: 'SIGINT', label: 'SIGINT',     color: '#f0bb0e' },
  { v: 'RECON',  label: 'RECON',      color: '#fb8a30' },
  { v: 'MET',    label: 'MET',        color: '#7ee8fa' },
  { v: 'COMM',   label: 'COMM',       color: '#6882a4' },
  { v: 'UNK',    label: 'UNK',        color: '#3d5070' },
]
```

### Classes utilisateur (USER_CFG)

```javascript
[
  { v: 'MIL',     label: 'Militaire',    color: '#f05353' },
  { v: 'MIL_GOV', label: 'Mil+Gov',      color: '#fb8a30' },
  { v: 'GOV',     label: 'Gouvernement', color: '#f0bb0e' },
  { v: 'COM',     label: 'Commercial',   color: '#4f8ff8' },
  { v: 'CIV',     label: 'Civil',        color: '#22d464' },
  { v: 'UNK',     label: '?',            color: '#3d5070' },
]
```

### Classes orbitales (ORBIT_CFG)

```
LEO | MEO | GEO | HEO | Elliptical
```

### Colonnes du tableau

| Colonne | Champ | Triable |
|---------|-------|---------|
| Nom | `name` | ✓ |
| Pays | `country` | ✓ |
| Type | `sensorType` | ✓ |
| Utilisateurs | `userClass` | ✓ |
| Orbite | `orbitClass` | ✓ |
| Mission détaillée | `detailedPurpose` | ✓ |
| Lancement | `launchDate` | ✓ |

### Statistiques de distribution

`renderStatsBar()` affiche une barre horizontale proportionnelle pour chaque type/user/orbite dans les résultats filtrés. Cliquer sur un segment ajoute ou retire le filtre correspondant.

### Top 20 pays

`renderCountryList()` affiche les 20 pays les plus représentés dans les résultats (pas dans l'ensemble global). Cliquer sur un pays le filtre.

### Panneau de détail

Sections :
- **IDENTIFICATION** : NORAD, COSPAR, Pays, Opérateur, Contractant
- **MISSION** : Objet (`purpose`), Détail (`detailedPurpose`), Utilisateurs (`users`)
- **ORBITE** : Classe, Périgée (km), Apogée (km), Inclinaison (°)
- **LANCEMENT** : Date, Site
- **COMMENTAIRES** : (si non vide)

---

## 8. Plots Studio — interface (20-plots-studio.js)

### Ouverture

- Raccourci clavier `P`
- Bouton "📊 Plots Studio" dans le panneau détail du catalogue TLE
- Bouton "📊 Plots Studio" dans le panneau détail manœuvres (SDA)

### Données chargées

```
GET /api/tle-history/{norad}
→ { history: [{epochMs, sma, ecc, inc, raan, argp, meanMotion, ...}], building: bool }

Si building = true → retry après 2 500 ms
Minimum 2 points requis pour afficher un graphique
```

### Dérivation des paramètres (`deriveParams`)

Pour chaque point de l'historique TLE :

```javascript
sma      → a (km)        // depuis meanMotion si nécessaire
mm       → rev/jour      // (meanMotion × 60 × 24) / (2π)
period   → min           // 1440 / mm
apogee   → km            // a × (1 + ecc) − R_Earth
perigee  → km            // a × (1 − ecc) − R_Earth
meanAlt  → km            // a − R_Earth
meanLon  → °             // (raan + argp + meanAnomaly) % 360
geoLon   → °             // champ direct si dispo, sinon meanLon
```

Constantes : `R_EARTH = 6378.137 km`, `MU = 398600.4418 km³/s²`

### Paramètres disponibles (PARAMS)

| ID | Label | Couleur | Calcul |
|----|-------|---------|--------|
| `apogee` | Apogee (km) | rouge | `a·(1+e)−R_E` |
| `perigee` | Perigee (km) | vert | `a·(1−e)−R_E` |
| `meanAlt` | Mean Altitude (km) | bleu | `a−R_E` |
| `sma` | Semi-major Axis | cyan | direct |
| `ecc` | Eccentricity | orange | direct |
| `inc` | Inclination (°) | violet | direct |
| `raan` | RAAN (°) | jaune | direct |
| `argp` | Arg of Perigee (°) | rose | direct |
| `mm` | Mean Motion (rev/d) | gris | `no×60×24/(2π)` |
| `period` | Period (min) | cyan | `1440/mm` |
| `geoLon` | GEO Longitude (°E) | bleu | `geoLon` OU `meanLon` |

### Presets (PRESETS)

```javascript
[
  { id: 'altitude',  name: '📈 Altitude Evolution',
    series: ['apogee','meanAlt','perigee'], fill: 'meanAlt' },

  { id: 'geo-lon',   name: '🌐 GEO Longitude Drift',
    series: ['geoLon'] },

  { id: 'inc-time',  name: '📐 Inclination vs Time',
    series: ['inc'] },

  { id: 'ecc-time',  name: '⭕ Eccentricity vs Time',
    series: ['ecc'] },

  { id: 'raan-time', name: '🧭 RAAN vs Time',
    series: ['raan'] },

  { id: 'sma-time',  name: '📏 Semi-major Axis',
    series: ['sma'] },

  { id: 'period',    name: '⏱ Orbital Period',
    series: ['period'] },
]
```

**Détection automatique GEO :** si `period > 1400 min && period < 1500 min` (≈ 23h20–25h00) → le preset `geo-lon` est sélectionné automatiquement à l'ouverture.

### Presets utilisateur (personnalisés)

- Stockés dans `localStorage` sous la clé `'orbital_plot_presets'`
- Format : `[{ id: 'user_1710000000', name, series, fill }, ...]`
- Créés via le builder de séries (checkbox de chaque paramètre)

### Rendu canvas

**Marges fixes (`getPad`) :**
```
left: 75px   (axe Y)
right: 30px
top: 52px    (titre + légende)
bottom: 52px (axe X + dates)
```

**Graduation temporelle adaptative :**
```
Paliers testés (ms) :
  1j, 2j, 7j, 14j, 30j, 60j, 90j, 180j, 365j

Format de la date par palier :
  ≥ 365j → "2024"
  ≥ 30j  → "2024-03"
  sinon  → "03-15"
```

**Remplissage (fill) :**
La série désignée comme `fill` (ex. `meanAlt` dans le preset altitude) est remplie avec un dégradé vertical semi-transparent entre la ligne et l'axe Y minimum.

**Multiséries :**
Chaque série a sa propre couleur. L'axe Y est calculé sur `min/max` de **toutes** les séries actives combinées, avec une marge de 5% de part et d'autre.

### Zoom et navigation

| Interaction | Effet |
|-------------|-------|
| Molette | Zoom X (temps) centré sur la souris |
| Ctrl+molette | Zoom Y (valeurs) |
| Shift+molette | Zoom Y (valeurs) |
| Glisser | Pan X et Y |
| Double-clic | Reset zoom (auto-fit) |

```javascript
ZOOM_FACTOR = e.deltaY > 0 ? 1.18 : 1/1.18
```

**Limites du zoom :** aucune limite imposée (le canvas est recalculé à chaque frame via `requestAnimationFrame`).

### Hover et tooltip

- Détection du point le plus proche sur l'axe X (distance euclidienne en pixels)
- Croix verticale pointillée
- Points surlignés sur toutes les séries actives
- Tooltip texte : date ISO + valeur de chaque série (avec unité)

### Sauvegarde d'un plot

```
1. Rendu dans canvas HTML (déjà affiché)
2. canvas.toBlob('image/png') → Blob
3. POST /api/plots/save?name={name}&norad={norad}&satname={satname}&preset={preset}
   Body: PNG binaire (Content-Type: application/octet-stream)
   Limite: 30 MB
4. Réponse: { ok, filename, sizeKb }
5. Stocké dans saved_plots/{name}.png
```

### Chargement des plots sauvegardés

```
GET /api/plots/saved
→ { plots: [{ filename, name, date, sizeKb, savedAt }] }

GET /api/plots/saved/{filename}
→ Image PNG (Cache-Control: public, max-age=86400)

DELETE /api/plots/saved/{filename}
→ { ok: true }
```

---

## 9. API endpoints

### Catalogue TLE

| Méthode | Route | Description | Cache |
|---------|-------|-------------|-------|
| GET | `/api/tles` | `{count, lastUpdated}` | Aucun |
| GET | `/api/tles/catalog` | Catalogue complet + meta | RCACHE (invalidé après enrichissement) |
| GET | `/api/tles/status` | Statut refresh + quota | Aucun |
| GET | `/api/tles/search?q=&limit=` | Recherche nom/NORAD | Aucun |
| GET | `/api/tles/:satnum` | TLE d'un satellite | Aucun |
| POST | `/api/tles/refresh` | Lance refresh global (async) | — |
| POST | `/api/tles/refresh-celestrak` | Force fetch CelesTrak | — |
| POST | `/api/tles/fetch-norad` | `{satnum}` → fetch SpaceTrack | — |

### Catalogue UCS

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/ucs/catalog` | Catalogue UCS complet |
| GET | `/api/ucs/:norad` | Détail d'un satellite UCS |

### TLE History (pour Plots Studio)

| Méthode | Route | Description | Cache |
|---------|-------|-------------|-------|
| GET | `/api/tle-history/:norad` | Historique rolling + compilé | `no-cache` si build en cours, sinon 60s |
| GET | `/api/tle-history/:norad/stats` | Stats SMA/inc/RAAN min/max/mean | 300s |

### Plots sauvegardés

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/plots/saved` | Liste des plots PNG |
| GET | `/api/plots/saved/:filename` | Servir une image |
| POST | `/api/plots/save` | Sauvegarder (PNG binaire) |
| DELETE | `/api/plots/saved/:filename` | Supprimer |

---

## 10. Flux de données complet

```
┌─────────────────────────────────────────────────────────────┐
│                    CHARGEMENT INITIAL (6h)                  │
│                                                             │
│  Fichiers TEMP_*.txt    SpaceTrack API    CelesTrak API      │
│       (locaux)           (incrémental)      (active)        │
│          │                   │                │             │
│          └──────────┬─────────┘                │             │
│                     │ parseTLEBlock()           │             │
│                     ▼                           │             │
│              state.imagingTLEs[]                │             │
│          (~33 000 satellites en mémoire)        │             │
│                     │                           │             │
│       ┌─────────────▼──────────────┐            │             │
│       │     satcat.service         │            │             │
│       │  CelesTrak SATCAT CSV      │            │             │
│       │  guessSensorType (regex)   │            │             │
│       │  + country                 │            │             │
│       └─────────────┬──────────────┘            │             │
│                     │                           │             │
│       ┌─────────────▼──────────────┐            │             │
│       │      ucs.service           │            │             │
│       │  UCS TSV (~1500 sats)      │            │             │
│       │  _classifySensor (précis)  │            │             │
│       │  + userClass, ucsPurpose   │            │             │
│       └─────────────┬──────────────┘            │             │
│                     │                           │             │
│             rebuildCatalogCaches()              │             │
│             RCACHE['tles-catalog']              │             │
│             RCACHE['ucs-catalog']               │             │
└─────────────────────┬───────────────────────────┘             │
                      │                                         │
┌─────────────────────▼───────────────────────────────────────┐ │
│                  INTERFACES FRONTEND                        │ │
│                                                             │ │
│  18-tle-catalog.js          17-ucs-catalog.js              │ │
│  ─────────────────          ──────────────────             │ │
│  GET /api/tles/catalog      GET /api/ucs/catalog           │ │
│  Filtres: type, stale, q    Filtres: type, user,           │ │
│  Sort: name/norad/type/     orbit, pays, q                 │ │
│        country/age          Sort: toutes colonnes          │ │
│  Pages: 100                 Pages: 100                     │ │
│  Détail: TLE + meta +       Détail: mission + orbite       │ │
│          boutons action               + identification     │ │
│               │                           │               │ │
│               │          ┌────────────────┘               │ │
│               │          │                                │ │
│   ┌───────────▼──────────▼──────────────────┐            │ │
│   │            ACTIONS SUR UN SATELLITE     │            │ │
│   │                                         │            │ │
│   │  ↻ SpaceTrack   → POST /api/tles/fetch-norad          │ │
│   │  📋 Copier TLE  → clipboard (3LE text)               │ │
│   │  🌐 Voir en 3D  → /orbital?satnum=XXXXX              │ │
│   │  📈 Altitude    → ALT_PLOT.open(satnum)              │ │
│   │  📊 Plots Studio→ PLOTS_STUDIO.open(satnum)          │ │
│   └──────────────────────────┬──────────────┘            │ │
│                              │                            │ │
│           ┌──────────────────▼──────────────────┐        │ │
│           │           20-plots-studio.js         │        │ │
│           │  GET /api/tle-history/{norad}         │        │ │
│           │  deriveParams() → apogee/perigee/    │        │ │
│           │                   inc/ecc/raan/...   │        │ │
│           │  Canvas 2D → zoom/pan/hover          │        │ │
│           │  7 presets + custom presets           │        │ │
│           │  Détection auto GEO (period ~1440m)  │        │ │
│           │  POST /api/plots/save → PNG           │        │ │
│           └─────────────────────────────────────┘        │ │
└─────────────────────────────────────────────────────────────┘
```

### Règle de priorité pour le type de capteur

```
Niveau 1 (le plus précis) : UCS _classifySensor()
  → s'applique aux ~1 500 satellites référencés dans l'UCS

Niveau 2 : satcat.service guessSensorType() (regex sur le nom)
  → s'applique aux ~28 500 satellites non référencés dans l'UCS

Niveau 3 : 'UNK'
  → aucune source n'a pu classifier
```

### Invalidation du cache catalogue

Le cache `RCACHE['tles-catalog']` est invalidé et reconstruit après chaque :
1. `satcat.service.enrichTLEs()` → déclenché après chaque chargement TLE
2. `ucs.service.enrichTLEsFromUCS()` → déclenché après satcat (en chaîne)
3. `ucs.service.loadUCS()` → si le cache UCS était périmé

Le frontend reçoit les données fraîches via le SSE event `tleProgress { status: 'idle' }` → rechargement automatique de `/api/tles/catalog`.
