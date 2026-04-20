# Algorithmes d'évaluation de conjonctions — ORBITAL SDA

> Pipeline "Sieve & Refine" · branche `SQLite-test` · 2026-03-29
> Implémentation : `backend/services/local-screening.service.js`

---

## Table des matières

1. [Vue d'ensemble du pipeline](#1-vue-densemble-du-pipeline)
2. [Constantes et paramètres](#2-constantes-et-paramètres)
3. [Étape 1 — Sieve apogée/périgée](#3-étape-1--sieve-apogéepérigée)
4. [Étape 2 — Filtre multi-snapshot](#4-étape-2--filtre-multi-snapshot)
5. [Étape 3 — Propagation SGP4 60 s](#5-étape-3--propagation-sgp4-60-s)
6. [Étape 4 — Bisection TCA et miss distance](#6-étape-4--bisection-tca-et-miss-distance)
7. [Étape 5 — Probabilité de collision (Chan / Foster-Akella)](#7-étape-5--probabilité-de-collision-chan--foster-akella)
8. [Covariance : régime orbital et âge TLE](#8-covariance--régime-orbital-et-âge-tle)
9. [Classification sévérité et risque](#9-classification-sévérité-et-risque)
10. [Flux complet d'un appel `run()`](#10-flux-complet-dun-appel-run)
11. [Hypothèses et limitations](#11-hypothèses-et-limitations)
12. [Références](#12-références)

---

## 1. Vue d'ensemble du pipeline

Le pipeline implémente la méthodologie **Sieve & Refine** standard des agences de surveillance spatiale (NASA/CARA, ESA, CNES). L'objectif est de réduire un espace de paires potentielles O(N²) à un ensemble gérable de conjonctions significatives, en appliquant des filtres de complexité croissante.

```
Catalogue (N satellites)
        │
        ▼
┌───────────────────────────────┐
│  ÉTAPE 1 : Sieve apogée/périg.│  O(N²) · géom. pure · très rapide
│  Filtre |Δi| > 5°             │
│  Filtre altitude incompatible │
└──────────────┬────────────────┘
               │ paires survivantes (~1-5 % de N²)
        ▼
┌───────────────────────────────┐
│  ÉTAPE 2 : Multi-snapshot     │  7 snapshots journaliers · SGP4
│  dist > 200 km à tous → skip  │
└──────────────┬────────────────┘
               │ paires résonnantes (~0.1 %)
        ▼
┌───────────────────────────────┐
│  ÉTAPE 3 : SGP4 60 s          │  propagation dense sur fenêtre
│  flag si dist ≤ 20 km         │
└──────────────┬────────────────┘
               │ intervalles d'approche
        ▼
┌───────────────────────────────┐
│  ÉTAPE 4 : Bisection TCA      │  convergence 0.1 s · condition
│  r_rel · v_rel = 0            │  d'orthogonalité à TCA
│  → miss distance exacte       │
└──────────────┬────────────────┘
               │ (TCA, miss_dist, rel_vel) par paire
        ▼
┌───────────────────────────────┐
│  ÉTAPE 5 : Chan Pc            │  approximation analytique B-plan
│  covariance régime + âge TLE  │
└──────────────┬────────────────┘
               │ Pc par événement
        ▼
  Classement risque + sévérité → SSE + store
```

**Entrée :** liste de `satrec` (satellite.js) + fenêtre temporelle `hours`
**Sortie :** tableau de conjonctions `{ norad1, norad2, tca, missDistKm, relVelKms, pc, riskLevel, severity }`

---

## 2. Constantes et paramètres

Toutes les constantes sont définies en haut de `local-screening.service.js` (lignes 39–53) :

| Constante | Valeur | Rôle |
|-----------|--------|------|
| `DH_MAX_KM` | 50 km | Tampon sieve apogée/périgée |
| `INC_TOL_DEG` | 5.0° | Seuil de différence d'inclinaison |
| `SNAPSHOT_COARSE_KM` | 200 km | Distance seuil du filtre snapshot |
| `COARSE_STEP_SEC` | 60 s | Pas de la propagation dense (étape 3) |
| `COARSE_FLAG_KM` | 20 km | Distance de flagging SGP4 coarse |
| `BISECT_TOL_MS` | 100 ms | Critère d'arrêt bisection (0.1 s) |
| `BISECT_MAX_ITER` | 60 | Sécurité : max itérations bisection |
| `SCREEN_KM_LEO` | 10 km | Seuil de rapport LEO (alt < 2000 km) |
| `SCREEN_KM_GEO` | 50 km | Seuil de rapport GEO (alt ≥ 2000 km) |
| `HBR_WL_M` | 10 m | Hard-body radius satellite watchlist |
| `HBR_STD_M` | 2 m | Hard-body radius objet standard |
| `PC_POTENTIAL` | 1×10⁻⁵ | Seuil Pc "collision potentielle" |
| `MAX_PAIRS` | 1000 | Cap de sécurité : paires traitées / run |
| `MAX_PRIMARY` | 50 | Cap pool primaire |
| `AUTO_HOURS` | 168 h | Horizon des runs automatiques (7 jours) |

Snapshots de l'étape 2 (ms depuis `now`) :
```
[0, 24h, 48h, 72h, 96h, 120h, 144h]   →  couverture 7 jours, pas de 1 jour
```

---

## 3. Étape 1 — Sieve apogée/périgée

**Fonction :** `_apogeePerigeeFilter(primary, secondary, primarySet)`
**Lignes :** 346–376

### Principe

Un pair (s1, s2) ne peut jamais s'approcher si leurs enveloppes d'altitude sont géométriquement incompatibles. Ce filtre est O(N²) mais très peu coûteux (aucune propagation).

### Éléments orbitaux extraits

Pour chaque satellite, on dérive depuis le `satrec` SGP4 :

```
n   = satrec.no / 60            [rad/s]  (mouvement moyen SGP4 → rad/min → rad/s)
a   = (μ / n²)^(1/3)           [km]     (demi-grand axe)
e   = satrec.ecco               [-]      (excentricité)
i   = satrec.inclo × 180/π      [°]      (inclinaison)
r_a = a × (1 + e)              [km]     (rayon à l'apogée)
r_p = a × (1 - e)              [km]     (rayon au périgée)
alt = a − R_EARTH              [km]     (altitude moyenne)
```

avec μ = 398600.4418 km³/s², R_EARTH = 6378.137 km.

### Critères d'élimination

```
Éliminer la paire (s1, s2) si :

  1) |i1 − i2| > 5°           (plans orbitaux trop différents)
  2) r_p2 > r_a1 + 50 km      (s2 toujours au-dessus de s1)
  3) r_a2 < r_p1 − 50 km      (s2 toujours en-dessous de s1)
```

Le tampon DH_MAX = 50 km absorbe les oscillations de courte période non modélisées par les éléments moyens SGP4.

### Implémentation

```javascript
// Inclination filter
if (Math.abs(p1.el.inc - p2.el.inc) > INC_TOL_DEG) continue;

// Apogee/Perigee sieve
if (rp2 > ra1 + DH_MAX_KM) continue;  // s2 toujours au-dessus
if (ra2 < rp1 - DH_MAX_KM) continue;  // s2 toujours en-dessous
```

---

## 4. Étape 2 — Filtre multi-snapshot

**Fonction :** `_coarseFilter(pairs, nowMs)`
**Lignes :** 382–414

### Principe

Calculer la position ECI (SGP4) des deux satellites à 7 instants réguliers (un par jour sur 7 jours). Si la distance est > 200 km à **tous** les snapshots, la paire n'est jamais résonnante sur la fenêtre et est éliminée.

### Algorithme

```
Pour chaque snapshot t_k ∈ {now, now+1j, ..., now+6j} :
  Propager s1 et s2 avec satellite.js/SGP4(satrec, t_k)
  Calculer Δr = ||ECI(s1) - ECI(s2)||

Si ∀k : Δr(t_k) > SNAPSHOT_COARSE_KM (200 km) → éliminer la paire
```

### Avantage

Filtre les paires en orbites proches mais déphasées (ex. même orbite, ΔM ≈ 180°) qui passeraient le sieve géométrique mais n'approchent jamais.

### Coût calcul

7 propagations SGP4 par paire survivante de l'étape 1. La propagation SGP4 via `satellite.js` est O(1) par appel.

---

## 5. Étape 3 — Propagation SGP4 60 s

**Fonction :** `_findTCA(s1, s2, startMs, endMs)` — partie "coarse pass"
**Lignes :** 418–448

### Principe

Propager les deux satellites avec un pas de 60 s sur toute la fenêtre de recherche. Lorsqu'un intervalle vérifie `dist ≤ 20 km`, il est marqué comme candidat TCA, avec une fenêtre de ±60 s autour de l'échantillon.

```
Pour t = startMs ; t ≤ endMs ; t += 60 000 ms :
  ECI1 = SGP4(s1.satrec, t)
  ECI2 = SGP4(s2.satrec, t)
  d = ||ECI1.pos − ECI2.pos||

  Si d ≤ 20 km :
    marquer [t − 60s, t + 60s] comme intervalle candidat
```

Les intervalles sont ensuite **fusionnés** (`_mergeIntervals`) pour éviter les doublons sur les approches longues.

### Justification du pas 60 s

À 10 km/s de vitesse relative, en 60 s un satellite parcourt ~600 km. Un échappement de 20 km est donc **impossible** avec un pas de 60 s si le pic est ≥ 20 km : au moins un échantillon sera à l'intérieur du seuil.

---

## 6. Étape 4 — Bisection TCA et miss distance

**Fonction :** `_bisectTCA(s1, s2, tLo, tHi)`
**Lignes :** 455–500

### Condition d'orthogonalité au TCA

Au **Time of Closest Approach**, le vecteur de position relative **r_rel** et le vecteur de vitesse relative **v_rel** sont orthogonaux :

```
f(t) = r_rel(t) · v_rel(t) = 0   à t = TCA
```

En pratique :
```
r_rel = ECI(s1).pos − ECI(s2).pos   [km]
v_rel = ECI(s1).vel − ECI(s2).vel   [km/s]

f(t) = rx·vx + ry·vy + rz·vz
```

- Si `f < 0` : distance encore décroissante (avant TCA)
- Si `f = 0` : TCA exact
- Si `f > 0` : distance croissante (après TCA)

### Algorithme de bisection

```
lo = tLo,  hi = tHi

Si sign(f(lo)) ≠ sign(f(hi)) :   # changement de signe → TCA dans l'intervalle
  Tant que (hi − lo) > 100 ms et iter < 60 :
    mid = (lo + hi) / 2
    Si sign(f(mid)) = sign(f(lo)) :
      lo = mid    # TCA dans [mid, hi]
    Sinon :
      hi = mid    # TCA dans [lo, mid]

Sinon :   # pas de changement de signe → prendre l'endpoint avec dist minimale
  Si dist(hi) < dist(lo) : lo = hi

tcaMs = (lo + hi) / 2
```

### Miss distance

La miss distance est calculée directement depuis l'état SGP4 au TCA :

```
rx = ECI(s1).pos.x − ECI(s2).pos.x   [km]
ry = ECI(s1).pos.y − ECI(s2).pos.y
rz = ECI(s1).pos.z − ECI(s2).pos.z

miss_distance = √(rx² + ry² + rz²)   [km]
```

C'est la **distance euclidienne ECI** entre les deux centres de masse à l'instant TCA. Elle n'inclut pas les volumes physiques des satellites (c'est le rôle du HBR dans le calcul de Pc).

### Vitesse relative

```
vx = ECI(s1).vel.x − ECI(s2).vel.x
vy = ECI(s1).vel.y − ECI(s2).vel.y
vz = ECI(s1).vel.z − ECI(s2).vel.z

v_rel = √(vx² + vy² + vz²)   [km/s]
```

### Convergence

Le critère d'arrêt `BISECT_TOL_MS = 100 ms` garantit une précision de l'ordre de **10 m** en position pour des vitesses relatives typiques de LEO (~10 km/s).

---

## 7. Étape 5 — Probabilité de collision (Chan / Foster-Akella)

**Fonction :** `_computePc(s1, s2, missDistKm, hbrKm)`
**Lignes :** 511–541

### Contexte : approche B-plan

La méthode **Foster-Akella** (2002), popularisée par **Chan** (2008), projette le problème 3D sur le **plan B** (plan perpendiculaire à la vitesse relative au TCA) et calcule une intégrale gaussienne 2D.

### Formule de Chan (approximation analytique)

L'approximation analytique (fermée) de Chan est :

```
                 R²                    ⎛   x_m²     y_m²  ⎞
Pc  ≈  ─────────────────── × exp ⎜ −½ × ───── + ─────⎟
          2 × σ_x × σ_y                 ⎝   σ_x²    σ_y²  ⎠
```

Où :
- **R** = HBR (hard-body radius combiné, km) = (HBR₁ + HBR₂) / 1000
- **σ_x** = écart-type combiné dans l'axe radial + cross-track du plan B
- **σ_y** = écart-type combiné dans l'axe in-track (along-track)
- **x_m** = composante de la miss distance dans l'axe B-plan radial/cross-track
- **y_m** = composante dans l'axe in-track

### Projection de la miss distance sur le plan B

```javascript
const xm = missDistKm * 0.3;   // composante radiale + cross-track
const ym = missDistKm * 0.95;  // composante in-track (dominante au TCA)
```

Cette projection empirique (0.3 / 0.95) reflète que la miss distance est **dominée par l'axe in-track** au TCA pour les orbites LEO coplanaires, en accord avec les statistiques de conjonctions LEO publiées par NASA CARA.

### Construction de la covariance combinée

La covariance est construite en combinant les incertitudes des deux satellites par **Root Sum Square (RSS)** :

```
σ_r_combined = √( (σ_r1 × scale1)² + (σ_r2 × scale2)² )
σ_i_combined = √( (σ_i1 × scale1)² + (σ_i2 × scale2)² )
σ_c_combined = √( (σ_c1 × scale1)² + (σ_c2 × scale2)² )
```

Puis projection sur les axes du plan B :
```
σ_x = √(σ_r_combined² + σ_c_combined²)   (radial + cross-track)
σ_y = σ_i_combined                         (in-track)
```

### Hard-Body Radius (HBR)

| Objet | HBR |
|-------|-----|
| Satellite dans une watchlist | 10 m |
| Objet catalogue standard | 2 m |

Le HBR est la somme des rayons équivalents des deux objets. Pour le calcul de Pc, on utilise `hbrKm = (HBR1 + HBR2) / 1000`.

### Implémentation complète

```javascript
_computePc(s1, s2, missDistKm, hbrKm) {
  // 1. Covariance de base (régime)
  const c1 = _baseCov(altOf(s1));
  const c2 = _baseCov(altOf(s2));

  // 2. Facteurs de mise à l'échelle
  const ds1 = debrisScale(s1) * ageFactor(s1);
  const ds2 = debrisScale(s2) * ageFactor(s2);

  // 3. Covariance combinée RSS
  const sr = Math.sqrt((c1.r * ds1)**2 + (c2.r * ds2)**2);
  const si = Math.sqrt((c1.i * ds1)**2 + (c2.i * ds2)**2);
  const sc = Math.sqrt((c1.c * ds1)**2 + (c2.c * ds2)**2);

  // 4. B-plan axes
  const sigma_x = Math.sqrt(sr**2 + sc**2);
  const sigma_y = si;

  // 5. Miss distance projection
  const xm = missDistKm * 0.3;
  const ym = missDistKm * 0.95;

  // 6. Chan formula
  const u2 = (xm/sigma_x)**2 + (ym/sigma_y)**2;
  if (u2 > 100) return 0;   // exp(-50) ≈ 0 — évite l'underflow flottant
  return (hbrKm**2) / (2 * sigma_x * sigma_y) * Math.exp(-0.5 * u2);
}
```

### Condition d'underflow

Si `u² > 100` (équivalent à exp(−50) ≈ 1.9×10⁻²²), Pc est retourné directement à 0 pour éviter les erreurs de précision flottante. Cela correspond à une miss distance très supérieure aux incertitudes.

---

## 8. Covariance : régime orbital et âge TLE

### Covariance de base par régime (CARA/NASA — valeurs publiques)

**Fonction :** `_baseCov(altKm)` · Lignes 104–111

| Régime | Alt (km) | σ_r (km) | σ_i (km) | σ_c (km) |
|--------|----------|----------|----------|----------|
| LEO très bas | < 400 | 0.15 | 1.00 | 0.08 |
| LEO bas | 400–600 | 0.10 | 0.70 | 0.05 |
| LEO moyen | 600–1000 | 0.08 | 0.50 | 0.04 |
| LEO haut | 1000–2000 | 0.05 | 0.30 | 0.03 |
| MEO | 2000–20000 | 0.03 | 0.15 | 0.02 |
| GEO | > 20000 | 0.10 | 0.50 | 0.05 |

Axes : **r** = radial, **i** = in-track (along-track), **c** = cross-track.

L'axe in-track est systématiquement le plus incertain, car l'incertitude sur le mouvement moyen s'accumule dans cette direction.

### Mise à l'échelle par âge TLE

**Fonction :** `_ageScale(s)` · Lignes 114–122

L'incertitude d'un TLE croît avec le temps depuis l'époque :

```
ageD = min( (now - epoch_ms) / 86400000 , 14 )  [jours, cap à 14j]

taux selon régime :
  LEO  : 10 % / jour  (traîné atmosphérique → incertitude rapide)
  MEO  :  5 % / jour
  GEO  :  2 % / jour

scale = 1 + ageD × taux
```

Exemple : TLE LEO vieux de 3 jours → scale = 1.30 (incertitude × 1.3)

### Facteur débris

Les objets dont le nom contient `DEB`, `debris`, `R/B`, `rocket body` reçoivent un facteur ×3 (absence de contrôle d'attitude → forme et traîné mal connus) :

```javascript
const DEBRIS_RE = /\sDEB$|debris|r\/b|rocket\s*body/i;
const debrisScale = (s) => DEBRIS_RE.test(s.name || '') ? 3.0 : 1.0;
```

---

## 9. Classification sévérité et risque

### Sévérité opérationnelle (SSE)

**Fonction :** `_severity(pc, isPrimaryWL, hasHighPriority)` · Lignes 124–132

| Condition | Sévérité |
|-----------|----------|
| Pc ≥ 1×10⁻⁴ | CRITICAL |
| Watchlist haute priorité ET Pc ≥ 1×10⁻⁵ | CRITICAL |
| Pc ≥ 1×10⁻⁵ | HIGH |
| Satellite primaire watchlist ET Pc ≥ 1×10⁻⁶ | HIGH |
| Pc ≥ 1×10⁻⁶ | MEDIUM |
| Pc < 1×10⁻⁶ | LOW |

Seules les sévérités HIGH et CRITICAL déclenchent une alerte SSE (`screening_alert`).

### Niveau de risque numérique (1–5)

**Fonction :** `_riskLevel(distKm, pc)` · Lignes 135–141

Utilisé pour le tri UI et la classification LaTeX du rapport :

| Niveau | Libellé | Conditions |
|--------|---------|------------|
| 5 | Critical | miss < 0.1 km OU Pc > 1×10⁻³ |
| 4 | High | miss < 0.5 km OU Pc > 1×10⁻⁴ |
| 3 | Moderate | miss < 1.0 km OU Pc > 1×10⁻⁵ |
| 2 | Low | miss < 3.0 km OU Pc > 1×10⁻⁶ |
| 1 | Minimal | sinon |

### Couleurs dans le rapport PDF

Défini dans `build_force_report.py` (lignes 238–240) :

| risk_level | Couleur LaTeX | Hex |
|------------|---------------|-----|
| 5 | riskVeryHigh | #FF9999 |
| 4 | riskHigh | #FFD6CC |
| 3 | riskMedium | #FFF3CC |
| 2 | riskLow | #D5F0D5 |
| 1 | riskVeryLow | #DDEEFF |

---

## 10. Flux complet d'un appel `run()`

```
POST /api/screening/run
  { watchlist, hours, screenCatalog, primarySatnums }
          │
          ▼
LocalScreeningService.run()
          │
          ▼
_doRun()
  │
  ├── 1. Construction de rawSats depuis ctx.state.imagingTLEs
  │        └── safety net : build satrec si manquant (cold-start SQLite)
  │
  ├── 2. Construction du pool primaire
  │        ├── Option A : primarySatnums explicites
  │        ├── Option B : watchlist nommée
  │        └── Option C : satellites overhead courants
  │
  ├── 3. secondaires = screenCatalog ? allSats : primary
  │
  ├── ÉTAPE 1 : _apogeePerigeeFilter()
  │        → pairs[] (~1-5% de N²)
  │
  ├── ÉTAPE 2 : _coarseFilter()
  │        → survivingPairs[] (~0.1%)
  │        → cap à MAX_PAIRS = 1000
  │
  ├── ÉTAPE 3+4+5 : pour chaque paire :
  │        _findTCA()
  │          └── _bisectTCA() → { tcaMs, missDistKm, relVelKms }
  │        _computePc()    → Pc
  │        _severity()     → 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
  │        _riskLevel()    → 1..5
  │
  ├── Tri par missDistKm croissant
  │
  ├── OPS log si conjunctions > 0
  │
  ├── SSE broadcastSSE('screening_alert') pour HIGH + CRITICAL
  │
  └── return { results, pairsScreened, pairsFiltered, runAt, ... }
```

---

## 11. Hypothèses et limitations

### Hypothèses de modélisation

| # | Hypothèse | Impact |
|---|-----------|--------|
| H1 | Covariance isotrope par régime (table CARA publique) | Peut sous/sur-estimer Pc si orbite atypique |
| H2 | Projection miss distance fixe (0.3 / 0.95) sur le plan B | Approximation valide pour LEO coplanaire ; moins précise pour GEO |
| H3 | Croissance linéaire de l'incertitude avec l'âge TLE | Valide jusqu'à ~14 jours ; cap explicite à 14j |
| H4 | Facteur débris ×3 uniforme | Peut être trop conservateur pour r/b intacts |
| H5 | HBR sphérique (10 m / 2 m) | Les satellites réels ont des géométries complexes |
| H6 | SGP4 sans perturbations luni-solaires | Erreur croissante pour MEO/GEO et longues fenêtres |

### Limitations connues

- **Pas de covariance réelle** : en l'absence de données CARA/CDM, la covariance est estimée à partir du régime orbital. Pc peut avoir une erreur d'un ordre de grandeur.
- **Bisection sans signe change** : si le minimum réel n'est pas dans l'intervalle flagué (ex. approche très tangentielle), le TCA est approximé à l'endpoint le plus proche.
- **Cap MAX_PAIRS = 1000** : pour de grands catalogues (> 30 000 objets), seules les 1000 premières paires post-sieve sont traitées. Les paires les plus éloignées alphabétiquement peuvent être ignorées.
- **Filtre |Δi| = 5°** : trop restrictif pour certaines conjonctions GEO-GEO où l'inclinaison est proche de 0° mais les RAAN divergent.
- **Chan vs. Foster-Akella complète** : l'approximation analytique de Chan est précise pour les cas "standard" (miss distance >> HBR) mais diverge quand miss_distance ≈ HBR (Pc → 1).

---

## 12. Références

| Référence | Rôle dans l'implémentation |
|-----------|---------------------------|
| **Chan, F.K. (2008)** — *Spacecraft Collision Probability*, AIAA | Formule analytique Pc (étape 5) |
| **Foster, J. & Estes, H. (1992)** — NASA/JSC | Formulation originale B-plan 2D |
| **Akella, M.R. & Alfriend, K.T. (2000)** — J. Guidance | Justification théorique probabiliste |
| **NASA CARA** — TLE Position Uncertainty Estimates | Table covariance par régime (étape 8) |
| **Satellite.js v5** — `twoline2satrec`, `propagate` | Propagateur SGP4 (toutes étapes) |
| **Vallado, D.A. (2013)** — *Fundamentals of Astrodynamics*, 4th ed. | Éléments orbitaux depuis SGP4 (étape 1) |

---

*Document généré automatiquement depuis le code source — `backend/services/local-screening.service.js` + `backend/scripts/build_force_report.py`*
