# TLE & Détection de Manœuvres — Référence technique

> Dernière mise à jour : 2026-03-24
> Concerne : `orbital-desktop/` (Python) **et** la version web Node.js.
> Les algorithmes sont identiques dans les deux versions.

---

## Table des matières

1. [Pipeline TLE — vue d'ensemble](#1-pipeline-tle--vue-densemble)
2. [Sources de données](#2-sources-de-données)
3. [TLE Service — chargement du catalogue](#3-tle-service--chargement-du-catalogue)
4. [TLE History Service — historique rolling 90 jours](#4-tle-history-service--historique-rolling-90-jours)
5. [Cache compilé — historique long terme](#5-cache-compilé--historique-long-terme)
6. [Algorithme SACM — détection de manœuvres](#6-algorithme-sacm--détection-de-manœuvres)
7. [Profils comportementaux](#7-profils-comportementaux)
8. [Page Manœuvres — interface SDA](#8-page-manœuvres--interface-sda)
9. [Flux de données complet](#9-flux-de-données-complet)
10. [Formules de référence](#10-formules-de-référence)
11. [Fichiers et chemins clés](#11-fichiers-et-chemins-clés)

---

## 1. Pipeline TLE — vue d'ensemble

```
SpaceTrack API ──┐
CelesTrak       ──┼──► TLE Service ──► Catalogue en mémoire (33k+ sats)
Fichiers locaux ──┘         │
                            │ push(norad, TLE)
                            ▼
                   TLE History Service
                   ┌───────────────────────────────────┐
                   │ Rolling 90 jours  (un fichier/sat) │  ← utilisé par SACM
                   │ data/tle-history/{norad}.json       │
                   │                                    │
                   │ Cache compilé   (on demand)        │  ← utilisé par Plots Studio
                   │ data/tle-history/{norad}_compiled  │
                   └───────────────────────────────────┘
                            │
                            │ getRollingHistory(norad)
                            ▼
                   Maneuver Service (SACM)
                   data/state/maneuvers.json
                            │
                            ├── SSE event "maneuver"
                            ├── OPS journal
                            └── Frontend /api/maneuvers
```

**Règle critique :** le SACM appelle **toujours** `getRollingHistory()` (jamais `getHistory()`). Cela évite de déclencher des builds de cache compilé qui peuvent dépasser 60 MB pour 200 satellites en simultané (OOM).

---

## 2. Sources de données

| Source | Type | Fréquence de rafraîchissement | Fichiers locaux |
|--------|------|-------------------------------|-----------------|
| SpaceTrack | Catalogue principal (TLE 2 lignes) | Toutes les 6 h | `TLE/SpaceTrack/` |
| CelesTrak Supplemental | TLE objets actifs avec noms | Toutes les 6 h | `TLE/CelestrakSupplemental/` |
| CelesTrak Stable | TLE objets stables (débris, RB) | Toutes les 6 h | `TLE/CelestrakSupplementalStable/` |
| AIUB / HamSat / MacCant | Sources secondaires | Selon dispo | `TLE/AIUB/`, etc. |
| `TLE_COMPILED/` | Historique SpaceTrack par satellite | Build on demand | `TLE/{source}/TLE_COMPILED/` |

Le quota SpaceTrack est de **300 requêtes/jour** (limite officielle). En pratique, chaque refresh incrémental consomme 2–4 requêtes.

---

## 3. TLE Service — chargement du catalogue

### Démarrage

Au démarrage, le service charge **tous les fichiers TLE locaux** depuis `TLE/`. Chaque fichier est parsé en format 3LE :

```
STARLINK-1007          ← ligne 0 : nom
1 44713U ...           ← ligne 1 : paramètres orbitaux
2 44713 ...            ← ligne 2 : éléments kepleriens
```

Le résultat est un `Map<norad → {name, satnum, line1, line2, epochMs}>` de ~33 000 satellites.

### Refresh (toutes les 6 h)

1. Connexion à SpaceTrack (`/basicspacedata/query/class/gp/...`)
2. Téléchargement des TLE mis à jour depuis le dernier refresh
3. Pour chaque satellite mis à jour :
   - Mise à jour du catalogue en mémoire
   - Appel `tleHistorySvc.push(norad, sat)` → enregistrement dans l'historique rolling
4. Lancement du SACM sur les satellites mis à jour : `maneuverSvc.run({ only: updatedNorads })`

### Endpoints API

| Route | Description |
|-------|-------------|
| `GET /api/tles` | Nombre de TLE + date de dernière mise à jour |
| `GET /api/tles/catalog` | Catalogue complet avec métadonnées (mis en cache 24 h) |
| `GET /api/tles/status` | Statut en temps réel (progression, quota, âge) |
| `POST /api/tles/refresh` | Déclenche un refresh manuel |
| `GET /api/tles/:satnum` | TLE d'un satellite par NORAD |
| `GET /api/tles/search?q=` | Recherche par nom ou NORAD |

---

## 4. TLE History Service — historique rolling 90 jours

### Structure d'une entrée

```json
{
  "epochMs":    1710000000000,
  "line1":      "1 44713U ...",
  "line2":      "2 44713 ...",
  "sma":        6928.14,
  "ecc":        0.0001234,
  "inc":        53.0531,
  "raan":       245.1234,
  "argp":       89.3456,
  "meanMotion": 0.00113456
}
```

`sma` est calculé à partir de `meanMotion` :

```
a (km) = ∛( μ / n² )
où n = meanMotion (rad/s), μ = 398 600.4418 km³/s²
```

### Fenêtre glissante 90 jours

À chaque `push()` :
1. **Déduplication** par `epochMs` (pas de doublon)
2. **Élagage** : on supprime les entrées plus vieilles que `Date.now() - 90 × 86 400 000 ms`
3. **Écriture asynchrone** via `setImmediate()` → ne bloque pas le thread HTTP

Un satellite actif en LEO (Starlink) accumule typiquement **3 à 6 entrées par semaine**, soit ~200 entrées sur 90 jours.

### Deux fonctions de lecture distinctes

| Fonction | Retourne | Utilisé par |
|----------|----------|-------------|
| `getRollingHistory(norad)` | Données rolling 90 j uniquement | **SACM** (sécurisé, pas d'OOM) |
| `getHistory(norad)` | Rolling + compilé fusionnés (années) | Plots Studio, export |

---

## 5. Cache compilé — historique long terme

Quand `getHistory()` est appelé et que `TLE_COMPILED/{norad}_SpaceTrack_TLE_COMPILED.txt` existe, le service construit un cache compilé :

### Process de build

```
TLE/SpaceTrack/TLE_COMPILED/44713_SpaceTrack_TLE_COMPILED.txt
        │
        │  Parse triplettes 3LE
        │  Validation sgp4 (error=0 requis)
        │  Décimation : 1 entrée/jour calendaire (garde la plus récente)
        │  Tri chronologique
        ▼
data/tle-history/44713_compiled.json  (~300 KB)
```

La décimation "1 entrée/jour" réduit typiquement 5 000 TLE bruts à ~900 entrées (sur 3 ans), ce qui représente le ratio qualité/taille optimal pour les plots d'analyse.

### Éviction du cache

- **Max 200 datasets** en mémoire simultanément (~60 MB total)
- Quand le plafond est dépassé, les datasets les plus anciens sont évincés
- Le build d'un cache compilé est tracé via un `Set<building>` pour éviter les builds concurrents

---

## 6. Algorithme SACM — détection de manœuvres

> **SACM = Semi-major Axis Change Method**
> Référence : Kelecy et al. (2007), *Satellite Maneuver Detection Using Two-Line Element (TLE) Data*

### Principe

Chaque fois qu'un satellite est en orbite libre (sans propulsion), son demi-grand axe `a` varie lentement et de façon prévisible (traînée atmosphérique, J2). Une manœuvre orbitale crée une **discontinuité statistiquement significative** dans la série temporelle de `a`.

SACM quantifie cette discontinuité via un **z-score** : si le dernier Δa est à plus de 3σ de la ligne de base, on conclut à une manœuvre.

### Paramètres de l'algorithme

| Constante | Valeur | Rôle |
|-----------|--------|------|
| `MIN_POINTS` | 3 | Minimum d'entrées TLE pour lancer l'analyse |
| `WINDOW_SIZE` | 3 | Taille de la fenêtre de base (calcul μ et σ) |
| `SIGMA_THRESH` | 3.0 σ | Seuil de détection (confiance 99.7%) |
| `SIGMA_FLOOR` | 0.05 km | σ minimum (anti-division par zéro) |
| `MAX_GAP_H` | 720 h | Écart max acceptable entre deux TLE (couvre MEO/GEO) |
| `MIN_GAP_H` | 0.5 h | Écart min (filtre les TLE quasi-identiques) |
| `MAX_RETAIN_DAYS` | 30 j | Durée de conservation des manœuvres détectées |
| `SEED_BATCH` | 200 | Satellites par lot lors du seed initial |

### Plancher de bruit par régime orbital

```
Période (min)  Régime   Plancher σ
< 130          LEO      0.30 km  (traînée atmosphérique significative)
< 720          MEO      0.10 km  (très stable)
≥ 720          GEO      0.05 km  (station-keeping millimétrique)
```

### Étapes de l'analyse (par satellite)

**Étape 1 — Chargement et tri**
```
hist = getRollingHistory(norad)   ← jamais getHistory()
Requiert: len(hist) ≥ 3
Tri par epochMs croissant
```

**Étape 2 — Calcul des deltas**

Pour chaque paire consécutive `(prev, curr)` avec `0.5 h < dt < 720 h` :

```
Δa      = curr.sma - prev.sma                    (km)
ΔI      = curr.inc - prev.inc                    (°)
ΔΩ_brut = curr.raan - prev.raan                  (°)

Correction J2 (précession naturelle du nœud ascendant) :
  dΩ/dt = -1.5 × n × J2 × (R_E / a)² × cos(i)
  ΔΩ_J2 = dΩ/dt × dt

Si orbite SSO (96° < i < 100°, 300 < alt < 1000 km) → ΔΩ_corr = 0
Sinon → ΔΩ_corr = ΔΩ_brut - ΔΩ_J2
```

**Étape 3 — Fenêtre de base (3 derniers Δa)**

```
μ = moyenne(Δa[-3:])
σ = écart-type(Δa[-3:])
σ_eff = max(σ, SIGMA_FLOOR)
```

**Étape 4 — Test z-score**

```
z = |Δa_dernier - μ| / σ_eff

Manœuvre détectée si :
  z ≥ 3.0  ET  |Δa| ≥ plancher_bruit(régime)
```

**Étape 5 — Déduplication temporelle**

Si une manœuvre a déjà été enregistrée pour ce satellite dans les **6 heures** précédentes, on la saute (évite les doublons lors de TLE successifs couvrant la même manœuvre).

**Étape 6 — Classification du type de manœuvre**

```
Si |Δa| > 0.1 km  ET  domine ΔI et ΔΩ :
  → "in-plane (altitude raise)"   si Δa > 0
  → "in-plane (altitude lower)"   si Δa < 0

Si |ΔI| > 0.1°  OU  |ΔΩ_corr| > 0.5° :
  → "out-of-plane (inclination)"  si |ΔI| ≥ |ΔΩ_corr|
  → "out-of-plane (RAAN)"         si |ΔΩ_corr| > |ΔI|
```

**Étape 7 — Sévérité**

```
z > 6.0  → HIGH
z > 4.0  → MEDIUM
z ≥ 3.0  → LOW
```

**Étape 8 — Estimation du ΔV (Hohmann)**

```
a_t = (a1 + a2) / 2              (demi-grand axe de transfert)

v1   = √(μ / a1)                 (vitesse orbite initiale)
v_t1 = √(μ × (2/a1 - 1/a_t))    (vitesse au périgée du transfert)
v_t2 = √(μ × (2/a2 - 1/a_t))    (vitesse à l'apogée du transfert)
v2   = √(μ / a2)                 (vitesse orbite finale)

ΔV = (|v_t1 - v1| + |v2 - v_t2|) × 1000  [m/s]
```

Note : il s'agit d'une **estimation inférieure** (Hohmann suppose 2 impulsions coplanaires). La valeur réelle peut être supérieure pour des manœuvres hors-plan ou multi-burn.

### Format d'un enregistrement de manœuvre

```json
{
  "norad":       "44713",
  "name":        "STARLINK-1007",
  "ts":          "2026-03-20T14:32:00.000Z",
  "type":        "in-plane (altitude raise)",
  "deltaA_km":   +2.34,
  "deltaI_deg":  +0.0012,
  "deltaRaan_deg": -0.003,
  "zScore":      4.7,
  "dvEst_ms":    3.2,
  "severity":    "MEDIUM",
  "detectedAt":  "2026-03-20T14:35:12.000Z",
  "watchlists":  ["SURVEILLANCE GEO"]
}
```

---

## 7. Profils comportementaux

Le comportement post-détection dépend du nom du satellite (correspondance de sous-chaîne, insensible à la casse).

### Routines (log uniquement)

```json
"routinePatterns": ["STARLINK", "ONEWEB", "IRIDIUM"]
```

Pour ces constellations :
- L'événement est **sauvegardé** dans `maneuvers.json`
- **Pas** de journal OPS
- **Pas** d'événement SSE
- **Pas** d'alerte sonore/notification

**Rationnel :** Starlink fait des manœuvres d'évitement plusieurs fois par semaine. Traiter chaque manœuvre Starlink comme une alerte saturerait complètement l'interface opérateur.

### Surveillance (escalade systématique)

```json
"surveillancePatterns": ["COSMOS 2", "LUCH", "GSSAP", "USA ", "SJ-"]
```

Pour ces satellites :
- **Toujours** enregistré dans le journal OPS, même pour LOW
- SSE event `maneuver_alert` en plus de `maneuver`
- Si présent dans une watchlist CRITICAL/HIGH → alerte sonore + notification système
- Message OPS : `ALERTE — {name} (watchlist: {noms}): manœuvre {type}`

**Ces satellites** sont soit des assets militaires (GSSAP, USA), soit des objets à comportement suspect (LUCH, COSMOS 2 — co-localisation GEO), soit des programmes chinois de RPO (SJ-).

### Satellites normaux (aucun pattern)

- Journal OPS : `⚠ MANŒUVRE` (HIGH) ou `↕ manœuvre` (autre)
- SSE event `maneuver`
- Escalade watchlist si priorité CRITICAL/HIGH

---

## 8. Page Manœuvres — interface SDA

### Accès

Bouton **SDA** → onglet **Manœuvres** (raccourci clavier : `S` puis `2`)

### Barre de filtres

| Contrôle | Options | Action |
|----------|---------|--------|
| Sévérité | ALL / HIGH / MEDIUM / LOW | Filtre par z-score |
| Type | ALL / IN_PLANE / OUT_OF_PLANE / COMBINED | Filtre par type de manœuvre |
| Watchlists only | ☐ checkbox | Affiche uniquement les sats en watchlist |
| Vue | ▤ Cartes / ☰ Tableau | Bascule entre les deux modes |
| ⟳ | — | Force un rechargement depuis `/api/maneuvers` |

### Vue Cartes (défaut)

Chaque carte affiche :
- Badge sévérité (pulsant en rouge si HIGH)
- Nom + NORAD
- Type de manœuvre
- Δa (km), ΔV estimé (m/s), z-score
- Âge de détection
- Badges watchlists (si applicable)

Clic sur une carte → panneau de détail.

### Vue Tableau (compact)

Colonnes : `NORAD | Nom | Type | Δa | ΔV | z | Sév | Age`
Format compact 11px, adapté aux écrans avec de nombreuses manœuvres simultanées.

### Panneau de détail

Affiché à droite après clic sur une manœuvre :

**En-tête :**
- Nom du satellite + NORAD + badge sévérité
- Badges de toutes les watchlists contenant ce satellite

**Paramètres de manœuvre :**
| Champ | Description |
|-------|-------------|
| Type | Classification (in-plane/out-of-plane + direction) |
| Δa | Variation du demi-grand axe (km) |
| ΔV estimé | Estimation Hohmann (m/s) |
| z-score | Significativité statistique |
| ΔI | Variation d'inclinaison (°) |
| ΔRAAN | Variation du nœud ascendant corrigé J2 (°) |
| Epoch TLE | Date de l'observation TLE |
| Détecté le | Horodatage de la détection par le SACM |

**Contexte orbital :**
- Demi-grand axe (km)
- Altitude (km)
- Inclinaison (°)

**Actions :**
- `📊 Plots Studio` → ouvre le module de plots pour ce satellite
- `📈 TLE History` → ouvre l'historique TLE complet

### API endpoints manœuvres

| Route | Paramètres | Description |
|-------|-----------|-------------|
| `GET /api/maneuvers` | `?limit=200&since=ISO&severity=HIGH` | Liste filtrée (max 500) |
| `GET /api/maneuvers/stats` | — | `{total, last24h, last7d, bySeverity}` |
| `GET /api/maneuvers/:norad` | — | Manœuvres d'un satellite spécifique |
| `POST /api/maneuvers/run` | — | Lancer SACM manuellement |

---

## 9. Flux de données complet

```
[Toutes les 6h]
SpaceTrack/CelesTrak
        │
        ▼ HTTP fetch
tles.service.refreshAll()
        │
        │ Pour chaque TLE mis à jour :
        ▼
tleHistory.push(norad, sat)
        │  ✎ data/tle-history/{norad}.json
        │
        ▼
maneuver.service.run({ only: updatedSet })
        │
        │ Pour chaque sat manœuvrable :
        ▼
getRollingHistory(norad)
        │
        ▼
_analyzeSat() — SACM
        │
   z ≥ 3σ ?
        │
   NON ─┘   OUI
             │
             ├── Sauvegarder manœuvre
             │   ✎ data/state/maneuvers.json
             │
             ├── [si pas routine] OPS journal
             │
             └── [si pas routine] SSE broadcast
                     │
                     ▼
              Frontend SDA
              renderManeuvers()
              GET /api/maneuvers?limit=200
```

### Démarrage à froid

Au démarrage (services chargés, historique vide) :
1. Les TLE locaux sont chargés en mémoire (immédiat)
2. `_seedHistoryFromCatalog()` tourne 20 secondes après init : pousse 1 TLE dans le rolling pour chaque satellite manœuvrable (~7 500 satellites)
3. Après le **premier refresh** (6h) : 2 points par satellite → pas encore de SACM
4. Après le **deuxième refresh** (12h) : ≥3 points → SACM opérationnel

---

## 10. Formules de référence

### Demi-grand axe depuis la motion moyenne

```
a = ∛(μ / n²)

μ = 398 600.4418 km³/s²
n = motion moyenne en rad/s
```

### Précession J2 du nœud ascendant

```
dΩ/dt = -1.5 × n × J2 × (R_E / a)² × cos(i)

J2    = 1.08263 × 10⁻³
R_E   = 6378.137 km
```

*L'orbite SSO exploite exactement cette précession pour maintenir un angle solaire constant : dΩ/dt ≃ +0.9856 °/jour (sens prograde).*

### Z-score SACM

```
z = |Δa - μ_baseline| / σ_eff
σ_eff = max(σ_baseline, 0.05 km)
```

### Estimation ΔV (Hohmann)

```
a_t  = (a1 + a2) / 2
ΔV   = |√(μ(2/a1 - 1/a_t)) - √(μ/a1)|
     + |√(μ/a2) - √(μ(2/a2 - 1/a_t))|
```

---

## 11. Fichiers et chemins clés

```
ORBITAL/
├── config.json
│     └── "maneuvers" → routinePatterns, surveillancePatterns
│         "timings"   → imagingTleRefreshMs (6h)
│
├── TLE/
│   ├── SpaceTrack/           ← TLE catalogue principal
│   ├── CelestrakSupplemental/← TLE avec noms propres
│   └── SpaceTrack/TLE_COMPILED/
│         └── {norad}_SpaceTrack_TLE_COMPILED.txt  ← historique brut/sat
│
├── data/
│   ├── tle-history/
│   │     ├── {norad}.json           ← rolling 90 jours  (SACM)
│   │     └── {norad}_compiled.json  ← cache décimé 1/jour (Plots)
│   └── state/
│         └── maneuvers.json         ← manœuvres détectées (30 jours)
│
├── backend/services/
│   ├── tle.service.js           ← chargement + refresh catalogue
│   ├── tle-history.service.js   ← rolling window + cache compilé
│   └── maneuver.service.js      ← SACM complet
│
└── public/modules/
      └── 15-sda.js              ← interface manœuvres (onglet SDA)
```

---

*Pour la version desktop (orbital-desktop/), les mêmes algorithmes sont implémentés dans `core/services/maneuver_service.py` et `core/orbital/sacm.py`. Les fichiers `data/` et `config.json` sont partagés entre les deux versions.*
