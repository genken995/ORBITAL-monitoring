# ORBITAL — Matrice de classification de menace satellite

> Système de scoring multi-facteur 0–100 calibré pour la Suisse (contexte CHE).
> Remplace l'ancien système additif 0–14 à 3 bandes (CRITICAL/WATCH/ROUTINE).

---

## 1. Architecture

```
lib/threat-matrix.js                  ← Logique pure, réutilisable
        │
        └── require() ←── backend/workers/sgp4.worker.js
                                │
                                ├── threatScore   : 0–100
                                ├── threatBand    : CRITICAL|HIGH|ELEVATED|LOW|ROUTINE
                                ├── threatLevel   : alias de threatBand
                                └── threatBreakdown : { capability, origin, geometry, behavior }
                                            │
                              ┌─────────────┴─────────────┐
                              ▼                           ▼
              public/modules/02-map.js        public/modules/09-detail.js
              (marqueurs Leaflet,              (panneau droit,
               couleur + pulse)                score + décomposition)
```

### Fichiers modifiés

| Fichier | Rôle |
|---------|------|
| `lib/threat-matrix.js` | Fonctions de scoring (nouveau) |
| `backend/workers/sgp4.worker.js` | Calcul du score à chaque cycle SGP4 |
| `public/modules/02-map.js` | Couleur des marqueurs + tooltip |
| `public/modules/09-detail.js` | Section "Évaluation de menace" dans le panneau |
| `public/css/panels.css` | Animation pulse, accents lat., couleurs élévation |
| `public/css/modals.css` | Classes `.satd-band` pour les 5 niveaux |
| `public/style.css` | Classes `.satd-threat-badge` pour les 5 niveaux |
| `config.json` | Poids, seuils, contexte pays |

---

## 2. Formule du score

```
THREAT_SCORE = 0.35 × S_capability
             + 0.30 × S_origin
             + 0.20 × S_geometry
             + 0.15 × S_behavior
```

Score normalisé **0–100**. Seuils de classification :

| Score | Niveau | Couleur | Marqueur |
|-------|--------|---------|----------|
| ≥ 80 | **CRITICAL** | `#f05353` rouge | Pulse continu |
| 60–79 | **HIGH** | `#fb6b3c` orange-rouge | Fixe |
| 40–59 | **ELEVATED** | `#fb8a30` orange | Fixe |
| 20–39 | **LOW** | `#eab308` jaune | Fixe |
| < 20 | **ROUTINE** | `#64748b` gris | Dim |

---

## 3. Composantes du score

### 3.1 `S_capability` — Capacité du capteur (poids 0.35)

Évalue **ce que** le satellite peut collecter.

| Type | Score | Commentaire |
|------|-------|-------------|
| IMINT / RECON | 95 | Imagerie militaire dédiée |
| EO-HR | 90 | Optique haute résolution (<1 m GSD) |
| SIGINT | 90 | Interception signaux |
| ELINT | 85 | Écoute radar |
| SAR | 85 | Tout temps, jour/nuit |
| OPT | 75 | Optique générique |
| TIR | 60 | Infrarouge thermique |
| SWIR | 55 | Détection camouflage |
| MSI | 50 | Multi-spectral |
| COM / NAV / METEO | 5–15 | Non-ISR |
| Inconnu | 30 | Prudence par défaut |

Bonus : +10 si mission militaire explicite, +5 si surveillance, +10 si résolution ≤ 0.3 m, +5 si résolution ≤ 1 m.

### 3.2 `S_origin` — Origine / Opérateur (poids 0.30)

Évalue **l'intention probable** selon le pays opérateur.

| Pays / Bloc | Score de base |
|-------------|---------------|
| Russie (RUS/CIS) | 90 |
| Chine (PRC/CHN) | 85 |
| Corée du Nord | 70 |
| Turquie | 35 |
| Israël | 40 |
| USA | 25 |
| France | 10 |
| Allemagne, Italie | 5 |
| Suisse (CHE) | 0 |
| Inconnu | 20 |

Multiplicateur classe opérateur : ×1.2 militaire, ×1.1 gouvernemental, ×0.7 commercial.

**Surcharges par nom** (prennent le dessus sur le score pays) :

| Regex | Score imposé |
|-------|-------------|
| `LUCH / OLYMP` | 98 — Inspecteur GEO russe |
| `COSMOS 25xx–29xx`, `PERSONA`, `BARS-M`, `LIANA`, `LOTOS` | 95 |
| `YAOGAN` | 90 |
| `GAOFEN` | 80 |
| `JILIN` | 75 |
| `SJ- / SHIYAN` | 70 |
| `OFEK` | 65 |
| `GSSAP` | 60 — Inspecteur GEO américain |
| `NROL` | 55 |
| `EROS` | 55 |
| `USA NNN` | max(score pays, 50) |
| `CSO` | 40 |

### 3.3 `S_geometry` — Géométrie du passage (poids 0.20)

Évalue la **qualité de la collecte** pour ce passage précis.

| Paramètre | Condition | Points |
|-----------|-----------|--------|
| Élévation | ≥ 70° (quasi-nadir) | +40 |
| | ≥ 50° | +35 |
| | ≥ 30° | +25 |
| | ≥ 15° | +15 |
| | ≥ 5° | +5 |
| Altitude | ≤ 300 km | +30 |
| | ≤ 500 km | +25 |
| | ≤ 700 km | +20 |
| | ≤ 1 000 km | +10 |
| | > 1 000 km (MEO/GEO) | +5 |
| Durée passage | ≥ 8 min | +20 |
| | ≥ 5 min | +15 |
| | ≥ 3 min | +10 |
| Illumination | Satellite éclairé | +10 |

### 3.4 `S_behavior` — Comportement orbital récent (poids 0.15)

Évalue si le satellite **manœuvre activement**.

| Condition | Points |
|-----------|--------|
| Manœuvre dans les 24 h | +40 |
| → dont sévérité HIGH | +20 supplémentaires |
| Manœuvre dans les 7 jours | +20 |
| RPO actif (rapprochement) | +30 |
| Satellite classé inspecteur | +25 |
| Changement d'inclinaison (7j) | +15 |

> En l'absence d'historique de manœuvres (cas normal du worker SGP4), `S_behavior = 0`.
> La composante devient active si `maneuverHistory` est fourni (futur : intégration SACM).

---

## 4. Implémentation — `lib/threat-matrix.js`

```javascript
const { computeThreatScore } = require('./lib/threat-matrix');

const threat = computeThreatScore(sat, maneuverHistory);
// Retourne :
{
  score: 84,           // 0–100
  level: 'CRITICAL',  // CRITICAL|HIGH|ELEVATED|LOW|ROUTINE
  breakdown: {
    capability: { score: 95, weight: 0.35, weighted: 33 },
    origin:     { score: 90, weight: 0.30, weighted: 27 },
    geometry:   { score: 75, weight: 0.20, weighted: 15 },
    behavior:   { score: 40, weight: 0.15, weighted:  6 },
  }
}
```

Le worker SGP4 attache ces valeurs à chaque objet satellite avant de les renvoyer au thread principal :

```javascript
// backend/workers/sgp4.worker.js
results.push({
  ...positionData,
  threatScore:     threat.score,
  threatBand:      threat.level,   // utilisé par le CSS (classe .satd-band)
  threatLevel:     threat.level,   // alias
  threatBreakdown: threat.breakdown,
});
```

---

## 5. Affichage — Carte Leaflet (`02-map.js`)

### Couleur des marqueurs

La couleur du marqueur est désormais pilotée par le **niveau de menace** (plus par le type de capteur). L'icône badge (🔭 📡 🕵 📻 📶) conserve l'information du type de capteur.

```javascript
const THREAT_STYLE = {
  CRITICAL: { color: '#f05353', baseR: 6 },  // rouge, grand
  HIGH:     { color: '#fb6b3c', baseR: 5 },  // orange-rouge
  ELEVATED: { color: '#fb8a30', baseR: 5 },  // orange
  LOW:      { color: '#eab308', baseR: 4 },  // jaune
  ROUTINE:  { color: '#64748b', baseR: 3 },  // gris, petit
};
```

### Animation pulse (CRITICAL uniquement)

Les marqueurs CRITICAL reçoivent la classe CSS `pulse-critical` :

```css
@keyframes pulse-critical {
  0%, 100% { opacity: 0.95; }
  50%       { opacity: 0.35; }
}
.leaflet-interactive.pulse-critical {
  animation: pulse-critical 1.2s ease-in-out infinite;
}
```

L'animation est mise à jour dynamiquement si le niveau de menace change entre deux cycles.

### Tooltip

```
🕵 COSMOS 2574
Élév: 72°  Az: 215°
Alt: 378 km  Dist: 320 km
NORAD: 57946  Type: RECON · MIL_GOV
MENACE CRITICAL  Score: 84/100
Cap 33 · Org 27 · Geo 15 · Beh 6     ← décomposition compacte
```

### Barre de statut (bas de carte)

```
24 sats · 1 CRITICAL · 3 HIGH · 2 OPT · 1 SAR · 1 ELINT
```

---

## 6. Affichage — Panneau de détail (`09-detail.js`)

La section **"Évaluation de menace"** apparaît dans le panneau droit après le bloc Identification.

### Structure visuelle

```
⚠ ÉVALUATION DE MENACE
┌─────────────────────────────────────────┐
│  CRITICAL          84/100               │
│                                         │
│  📡 Capteur   ████████████░░  95×0.35=33│
│  🌍 Origine   ███████████░░░  90×0.30=27│
│  📐 Géomét.   ████████░░░░░░  75×0.20=15│
│  ⚡ Comport.  ████░░░░░░░░░░  40×0.15= 6│
└─────────────────────────────────────────┘
```

- Le badge de niveau (`CRITICAL`, `HIGH`, etc.) utilise les classes `.satd-band.critical/high/elevated/low/routine`
- Le score est affiché en gros (20 px) avec la couleur du niveau
- Chaque barre représente le score brut de la composante (0–100), la valeur pondérée est affichée à droite
- Le fond de la section reprend la couleur du niveau à faible opacité

### Couleurs CSS

| Niveau | Badge class | Couleur texte |
|--------|------------|---------------|
| CRITICAL | `.satd-band.critical` | `#f05353` |
| HIGH | `.satd-band.high` | `#fb6b3c` |
| ELEVATED | `.satd-band.elevated` | `#fb8a30` |
| LOW | `.satd-band.low` | `#eab308` |
| ROUTINE | `.satd-band.routine` | `#94a3b8` |

---

## 7. Exemples de scores

| Satellite | Cap | Org | Geo (70°) | Beh | **Score** | **Niveau** |
|-----------|-----|-----|-----------|-----|-----------|------------|
| COSMOS 2574 (Persona) | 95 | 95 | 75 | 40 (mnœuvre 24h) | **84** | **CRITICAL** |
| YAOGAN-35C (SAR+ELINT) | 85 | 85 | 65 | 0 | **67** | **HIGH** |
| LUCH (inspecteur GEO) | 90 | 98 | 30 | 60 (RPO) | **74** | **HIGH** |
| USA 314 (KH-11) | 95 | 50 | 75 | 0 | **60** | **HIGH** |
| CSO-2 (France IMINT) | 90 | 40 | 70 | 0 | **54** | **ELEVATED** |
| Sentinel-2A (ESA) | 50 | 5 | 65 | 0 | **32** | **LOW** |
| Starlink-4521 (COM) | 15 | 25 | 55 | 0 | **24** | **LOW** |
| NOAA-20 (météo) | 5 | 5 | 50 | 0 | **14** | **ROUTINE** |

---

## 8. Configuration (`config.json`)

```json
"threat": {
  "weights": {
    "capability": 0.35,
    "origin":     0.30,
    "geometry":   0.20,
    "behavior":   0.15
  },
  "thresholds": {
    "critical": 80,
    "high":     60,
    "elevated": 40,
    "low":      20
  },
  "context": "CHE"
}
```

> Le champ `context` documente le pays de référence. Les scores d'origine sont calibrés pour `CHE` (Suisse neutre, hors OTAN, corridors de transit stratégiques). Changer le contexte nécessite d'ajuster `COUNTRY_SCORE` dans `lib/threat-matrix.js`.

---

## 9. Extension future

| Amélioration | Fichier cible | Description |
|--------------|--------------|-------------|
| Manœuvres temps réel | `sgp4.worker.js` | Passer `recentManeuvers` depuis `overflight.service.js` → active `S_behavior` |
| Résolution optique | `tles.service.js` | Enrichir les TLE avec `resolution_m` depuis UCS/SpaceTrack |
| Contexte configurable | `lib/threat-matrix.js` | Charger `COUNTRY_SCORE` depuis `config.json → threat.context` |
| Tri SDA par score | `public/modules/15-sda.js` | Trier les manœuvres par `threatScore` décroissant |
| Alerte push | `backend/services/webhook.service.js` | Déclencher webhook si `level === 'CRITICAL'` |
