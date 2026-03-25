# ORBITAL — Intégration SDA Command : Architecture & GUI
*Document de référence — Phase 4 corrigée + Interface Space Domain Awareness*
*Généré le 2026-03-21*

---

## 1. Vue d'ensemble des changements

Cette session couvre deux axes distincts :

**Axe 1 — Corrections architecturales (backend)**
Cinq erreurs structurelles identifiées dans la critique ont été corrigées dans les services et le scheduler existants, sans ajout de fonctionnalités.

**Axe 2 — Interface SDA Command (frontend)**
Un panneau de commande Space Domain Awareness complet a été construit et intégré dans l'application existante, en utilisant le .jsx fourni comme maquette de référence (structure, couleurs, composants) — le code est en vanilla JS pur, sans framework.

---

## 2. Corrections architecturales backend

### 2.1 EventEmitter dans le contexte DI (`context.js`)

**Problème** : `webhook.service.js` wrappait `ctx.broadcastSSE` à l'initialisation pour intercepter les événements. Ce pattern est fragile : une exception dans la couche webhook interromprait la diffusion SSE, et l'empilement de wrappers successifs (si d'autres services faisaient de même) rendrait le comportement imprévisible.

**Correction** : Un `EventEmitter` Node.js standard est ajouté directement dans le contexte DI.

```
context.js
  const eventBus = new EventEmitter()
  eventBus.setMaxListeners(50)

  broadcastSSE(event, data) {
    broadcastSSERaw(...)        // ← SSE clients, chemin critique inchangé
    eventBus.emit(event, data)  // ← observateurs passifs, ne peuvent pas bloquer SSE
  }

  return { ..., eventBus, ... }
```

`broadcastSSE` reste identique pour tous les services existants. L'EventEmitter est une couche d'observation **après** la diffusion SSE, jamais avant.

---

### 2.2 Webhook en observateur passif (`webhook.service.js`)

**Problème** : L'ancien `init()` remplaçait `ctx.broadcastSSE` par une closure, créant un couplage fort et un risque d'interruption SSE.

**Correction** : `init()` s'abonne au bus d'événements. Le webhook est maintenant un observateur qui ne peut ni bloquer ni corrompre le flux SSE.

```
// Avant — wrapping de fonction
const orig = ctx.broadcastSSE.bind(ctx);
ctx.broadcastSSE = (event, data) => {
  orig(event, data);
  if (AUTO_DELIVER_EVENTS.has(event)) this.trigger(event, data); // ← bloquant si exception
};

// Après — abonnement EventEmitter
for (const event of AUTO_DELIVER_EVENTS) {
  ctx.eventBus.on(event, (data) => {
    this.trigger(event, data);  // ← exception ici n'affecte pas SSE
  });
}
```

Les événements déclenchant une livraison webhook restent identiques : `maneuver`, `maneuver_alert`, `fragmentation`, `sitrep`, `screening_alert`, `constellation_health`, `conjunction_alert`.

---

### 2.3 Scheduler corrigé (`scheduler.js`)

Quatre corrections indépendantes.

#### a) Suppression du doublon SACM

**Problème** : La détection SACM (`maneuver.run()`) était déclenchée deux fois à chaque cycle de 6h — une fois par `setImmediate` après le refresh TLE, et une fois par un `setInterval` indépendant dont le timing pouvait coïncider.

**Correction** : Le `setInterval` SACM est supprimé. Le `setImmediate` post-refresh est le seul déclencheur, garanti d'avoir les données les plus fraîches.

#### b) Constellation scan déplacé dans la chaîne post-TLE

**Problème** : Un `setInterval(30 min)` indépendant rescannait les constellations toutes les 30 minutes, produisant 11 scans redondants sur 12 (les paramètres orbitaux définissant un cluster changent sur des semaines, pas des minutes).

**Correction** : Le scan est déclenché dans la même chaîne `setImmediate` que SACM, après chaque refresh TLE.

```javascript
// scheduler.js — TLE refresh every 6h
setInterval(() => {
  ctx.services.tles?.refresh()
    .then(() => {
      setImmediate(() => {
        ctx.services.maneuver?.run();       // SACM
        ctx.services.constellation?.scan(); // cluster update
      });
    });
}, TLE_INTERVAL_MS);
```

#### c) Fragmentation : 6h → 1h avec scan incrémental

**Problème** : Une fragmentation est un événement critique. Avec un scan toutes les 6h, un événement détecté à 01:00 UTC pouvait ne pas apparaître avant 06:00 UTC — 5h de latence inacceptable.

**Correction** : `setInterval` passé à 1h. Le service lui-même a été rendu incrémental (voir §2.4) pour que ce scan fréquent reste performant.

#### d) SITREP : `setTimeout → setInterval` remplacé par `setTimeout` récursif

**Problème** : Le pattern `setTimeout(delay) → setInterval(86400000)` accumule une dérive avec le temps (Node.js n'est pas une horloge temps-réel précise). Après plusieurs semaines, le SITREP peut se décaler de plusieurs minutes.

**Correction** : `setTimeout` récursif qui recalcule le prochain 06:00 UTC à chaque exécution. La dérive est nulle car le délai est recalculé depuis l'heure système réelle.

```javascript
function scheduleNextSitrep() {
  const now  = new Date();
  const next = new Date(Date.UTC(..., SITREP_HOUR_UTC, 0, 0, 0));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  setTimeout(() => {
    ctx.services.sitrep?.generate();
    scheduleNextSitrep(); // ← re-arm pour demain, delay recalculé
  }, next - now);
}
```

**Scheduler résultant :**

| Tâche | Fréquence | Notes |
|-------|-----------|-------|
| SGP4 + overhead | 1s | Inchangé |
| SSE status | 5s | Inchangé |
| TLE refresh | 6h | + chaîne post-refresh : manœuvres + constellations |
| Météo | 10min | Inchangé |
| Lancements | 15min | Inchangé |
| Conjonctions | 8h | Inchangé |
| Snapshots | 5min | Inchangé |
| Fragmentation | **1h** | Incrémental — nouveaux NORAD IDs seulement |
| SITREP | 06:00 UTC | `setTimeout` récursif — 0 dérive |
| ~~SACM 6h~~ | ~~supprimé~~ | Remplacé par chaîne post-TLE |
| ~~Constellation 30min~~ | ~~supprimé~~ | Remplacé par chaîne post-TLE |

---

### 2.4 Scan fragmentation incrémental (`fragmentation.service.js`)

**Problème** : Chaque scan parcourait l'intégralité des ~30 000 TLEs pour trouver les objets récents. Avec un scan toutes les heures, c'est du CPU inutile pour recalculer des clusters déjà connus.

**Correction** : Un `Set<string>` (`_knownNorads`) est maintenu en mémoire. Seuls les NORAD IDs absents du set lors du dernier scan sont traités. Le set est mis à jour après chaque scan avec l'ensemble du catalogue.

```javascript
constructor(ctx) {
  ...
  this._knownNorads = new Set(); // NORAD IDs déjà analysés
}

scan() {
  // Seuls les nouveaux objets — absent de _knownNorads
  const newObjects = allSats.filter(s =>
    s.epochMs >= cutoffMs && !this._knownNorads.has(s.satnum)
  );

  // Mise à jour du set avec le catalogue complet
  for (const s of allSats) this._knownNorads.add(s.satnum);

  if (newObjects.length === 0) return this.events; // ← sortie rapide typique
  // ... clustering uniquement sur newObjects
}
```

En fonctionnement nominal (aucun nouvel objet dans l'heure), le scan se termine en quelques millisecondes.

---

### 2.5 Plafond watchlist screening (`local-screening.service.js`)

**Problème** : L'algorithme N² de screening compare chaque satellite de la watchlist contre le catalogue entier. Avec une watchlist de 140 sats × 30 000 catalogue = 4,2M paires pré-filtrées, la boucle pouvait bloquer l'event loop 30-120s.

**Correction** : La watchlist primaire est plafonnée à `MAX_PRIMARY = 50` satellites avant tout traitement. Un avertissement console est émis, et le résultat inclut un flag `truncated: true`.

```javascript
if (primary.length > MAX_PRIMARY) {
  console.warn(`[screening] Watchlist trop grande: ${primary.length} → cap ${MAX_PRIMARY}`);
  primary = primary.slice(0, MAX_PRIMARY);
}
return { results, ..., truncated: true };
```

---

## 3. Interface SDA Command

### 3.1 Architecture d'intégration frontend

L'interface SDA suit le même pattern que les autres modules existants :

```
public/
  app.js                    ← ajout de '/modules/15-sda.js' dans loadLegacyModules()
  modules/
    15-sda.js               ← nouveau module complet (IIFE, window.UI.*)
    07-statusbar.js         ← ajout de renderConstellationBadge() + renderSitrepBadge()
    08-startup.js           ← ajout des 5 listeners SSE SDA
  css/
    panels.css              ← ~250 lignes SDA ajoutées en fin de fichier
    statusbar.css           ← styles sb-const, sb-sitrep-btn, sb-sda-btn ajoutés
  index.html                ← badge CONST, boutons SITREP/SDA, overlay #sda-overlay
```

**Chargement** : `15-sda.js` est chargé en Phase 1 (parallèle avec les autres modules UI) dans `app.js`. Il s'auto-initialise via IIFE et expose ses fonctions sur `window.UI.*`.

**Pas de dépendance entre modules** : `15-sda.js` lit l'API backend directement (fetch), sans dépendance sur `STORE` ni sur les autres modules. Les callbacks SSE (`UI.sdaOnManeuverAlert`, etc.) sont appelés depuis `08-startup.js` seulement si la fonction existe (`typeof UI.sdaOn* === 'function'`), ce qui évite tout crash si le module ne charge pas.

---

### 3.2 Barre de statut — nouvelles zones

Trois éléments ont été ajoutés à la barre de statut existante.

#### Badge CONST (zone centre)

```html
<span class="sb-badge sb-const" id="sb-const">CONST —</span>
```

Mis à jour par `UI.renderConstellationBadge(constellations[])` appelé :
- Lors d'un événement SSE `constellation_health`
- Après chargement de l'onglet Constellations dans le panneau SDA

Format : `CONST ✓22 △2` où `✓` = nominales, `△` = dégradées, `✕` = critiques.

| État | Style |
|------|-------|
| Tout nominal | Bordure verte, texte vert |
| ≥1 dégradée | Bordure orange, texte orange |
| ≥1 critique | Bordure rouge pulsante, texte rouge |

#### Bouton SITREP (zone droite)

```html
<button class="sb-action-btn sb-sitrep-btn" id="sb-sitrep-btn"
        onclick="UI.openSDA('sitrep')">⬡ SITREP</button>
```

Coloré dynamiquement par `UI.renderSitrepBadge(threatLevel)` :

| `threatLevel` | Classe CSS | Apparence |
|--------------|------------|-----------|
| `NOMINAL` | `.sb-sitrep-nominal` | Bordure verte |
| `ELEVATED` | `.sb-sitrep-elevated` | Bordure orange |
| `HIGH` | `.sb-sitrep-high` | Bordure rouge pulsante (animation) |

Clique directement sur l'onglet SITREP du panneau SDA.

#### Bouton SDA (zone droite)

```html
<button class="sb-action-btn sb-sda-btn" onclick="UI.openSDA()">SDA</button>
```

Ouvre le panneau sur le dernier onglet actif.

---

### 3.3 Overlay SDA Command

Structure HTML complète dans `#sda-overlay` :

```
#sda-overlay  (fixed, inset:0, z-index:950, backdrop-filter)
  .sda-panel  (max-width:1400px, flex column)
    .sda-header     ← logo + threat badge + UTC + bouton fermer
    .sda-ticker     ← ticker défilant temps réel
    .sda-body       ← flex row
      .sda-tabs     ← nav verticale 5 onglets (160px)
      .sda-content  ← contenu principal (flex:1, scrollable)
      .sda-detail   ← panneau de détail (360px, slide-in)
```

**Ouverture** : `UI.openSDA(tab?)` — `document.body.overflow = 'hidden'` pour bloquer le scroll de fond.
**Fermeture** : clic sur le fond semi-transparent ou bouton `✕`.

---

### 3.4 Onglet Watchlists

**Chargement** : `GET /api/watchlists` au premier affichage (lazy), résultat mis en cache dans `STATE.watchlists`.

**Liste** : chaque watchlist affiche son nom, badge de priorité coloré, comptage satellites, nombre d'alertes actives (manœuvres détectées associées), date de dernière modification.

**Panneau de détail** (clic sur une watchlist) :

Deux requêtes parallèles :
```javascript
Promise.all([
  fetch('/api/passes?watchlist=NAME&hours=24'),
  fetch('/api/vulnerabilities?watchlist=NAME&hours=24'),
])
```

**Gantt des passages** : div-based, positionnement CSS `left` / `width` en pourcentage sur 24h. Couleur par élévation maximale : vert ≥50°, orange ≥25°, gris <25°.

**Fenêtres de vulnérabilité** : barre de progression coverage %, liste des gaps avec durée et niveau de criticité.

**Export** : liens directs `GET /api/export/kml?watchlist=NAME` et `GET /api/export/cdm/screening` avec attribut `download`.

---

### 3.5 Onglet Manœuvres

**Chargement** : `GET /api/maneuvers?limit=50`.

**Mise à jour temps réel** : événement SSE `maneuver_alert` → `UI.sdaOnManeuverAlert(m)` → prepend dans `STATE.maneuvers[]` + re-render si onglet actif + push dans le ticker.

**Affichage par ligne** : nom/NORAD, badge sévérité, Δa en km (coloré vert si positif, rouge si négatif), ΔV estimé, type de manœuvre, âge, watchlists associées (tags).

---

### 3.6 Onglet Constellations

**Chargement** : `GET /api/constellations`.

**Table** : Nom · Sats · Alt · Inc · Santé (badge coloré) · RAAN CV (coefficient de variation, rouge si ≥0.25) · TLE périmés % (orange si >5%).

La colonne RAAN CV est la métrique clé de santé d'une constellation : un CV faible indique que les plans orbitaux restent uniformément espacés ; un CV ≥ 0.25 signale une désintégration du plan orbital.

**Mise à jour** : événement SSE `constellation_health` → `UI.sdaOnConstellationUpdate` → mise à jour du badge `sb-const` + re-render si onglet actif.

---

### 3.7 Onglet Screening

**Contrôles** :
- Sélecteur de watchlist (peuplé depuis `STATE.watchlists`)
- Checkbox "Catalogue complet" (screening contre les 30 000 objets)
- Bouton "▶ Lancer" → `POST /api/screening/run`

Le bouton est désactivé pendant l'exécution. Le résultat remplace le contenu de la liste sans re-render complet.

**Résultats** : triés par miss distance croissante. Chaque ligne : paire de satellites, badge RISQUE N (couleur par niveau 0-5), miss distance en km, TCA en UTC, Pc en notation scientifique.

**Panneau de détail** (clic sur une paire) :
- Paramètres de conjonction : miss distance, TCA, Pc, vitesse relative
- Référentiel RIC (si disponible) : grille 3 colonnes R/I/C avec composante position (km) et vitesse (m/s), badge APPROCHE si `vr < -0.5`
- Lien export CDM individuel `GET /api/export/cdm/:norad1/:norad2`

**Mise à jour temps réel** : SSE `screening_alert` → prepend dans les résultats + ticker.

---

### 3.8 Onglet SITREP

**Chargement** : `GET /api/sitrep` — pré-chargé au démarrage du module (pas seulement à l'ouverture de l'onglet) pour que le badge de la barre de statut soit correct dès le lancement.

**Affichage** : grille `auto-fill` de cartes, une par section (7 au total). Les sections avec alertes actives (`highSeverity > 0`, `inspectorAlerts > 0`, etc.) ont une bordure rouge.

| Section | Données affichées |
|---------|-------------------|
| CATALOGUE TLE | Total objets, fraîcheur <7j, heure dernier refresh |
| MANŒUVRES 24H | Total, nombre HIGH, top 3 événements |
| RPO | Suspects CDM, inspecteurs, proximité critique |
| CONSTELLATIONS | Total, nominales, dégradées + noms |
| MÉTÉO SPATIALE | Kp actuel, alerte booléenne, échelles G/S/R |
| FRAGMENTATIONS 7J | Nombre d'événements, top 2 avec parent |
| LANCEMENTS 48H | Nombre, top 2 avec heure de fenêtre |

**Actions** :
- `⟳ Forcer` → `POST /api/sitrep/generate` → actualise le SITREP immédiatement
- `↓ JSON` → télécharge `GET /api/sitrep`
- `📁 Archives (30j)` → fetch `GET /api/sitrep/archive` → liste dans le panneau de détail avec liens de téléchargement individuels

**Mise à jour temps réel** : SSE `sitrep` → `UI.sdaOnSitrep` → mise à jour du badge SITREP dans la barre de statut + mise à jour du threat badge dans l'overlay + push dans le ticker.

---

### 3.9 Ticker temps réel

Le ticker SDA (`.sda-ticker`) est distinct du ticker principal de l'application. Il accumule les événements SDA récents (20 max) dans `STATE.tickerItems[]`. Animation CSS infinie pausée au hover.

Les événements qui y sont poussés :
- `⚡ MANŒUVRE — NomSat · Δa=+4.2 km [HIGH]`
- `📡 SCREENING — Sat1 / Sat2 · Miss 0.42 km · Risque 5`
- `💥 FRAGMENTATION — parent NomSat, 47 débris, alt ~550 km`
- `⬡ SITREP — menace: ELEVATED · manœuvres 24h: 4`

---

## 4. Flux de données complet

```
Backend                                SSE                    Frontend

tles.refresh() (6h)
  └─ setImmediate
       ├─ maneuver.run()
       │    └─ broadcastSSE('maneuver_alert', m)
       │         ├─ SSE clients ──────────────────→ 08-startup.js
       │         │                                    └─ UI.sdaOnManeuverAlert(m)
       │         │                                         ├─ STATE.maneuvers.unshift(m)
       │         │                                         ├─ ticker push
       │         │                                         └─ re-render si onglet actif
       │         └─ eventBus.emit('maneuver_alert', m)
       │              └─ webhook.trigger() ──────────────→ POST https://endpoint
       │
       └─ constellation.scan()
            └─ broadcastSSE('constellation_health', d)
                 └─ SSE clients ──────────────────→ 08-startup.js
                                                     ├─ UI.renderConstellationBadge()
                                                     └─ UI.sdaOnConstellationUpdate()

fragmentation.scan() (1h, incrémental)
  └─ broadcastSSE('fragmentation', evt)
       └─ SSE clients ──────────────────────────→ UI.sdaOnFragmentation() → ticker

scheduleNextSitrep() (06:00 UTC)
  └─ sitrep.generate()
       └─ broadcastSSE('sitrep', sitrep)
            ├─ SSE clients ──────────────────────→ UI.sdaOnSitrep()
            │                                        ├─ sb-sitrep-btn color update
            │                                        ├─ sda-threat-badge update
            │                                        └─ ticker push
            └─ eventBus → webhook.trigger()
```

---

## 5. Fichiers modifiés / créés

### Backend — modifiés

| Fichier | Nature |
|---------|--------|
| `context.js` | + EventEmitter, `ctx.eventBus`, `broadcastSSE` émet sur le bus |
| `backend/services/webhook.service.js` | `init()` → EventEmitter au lieu de wrapper |
| `backend/scheduler.js` | Suppression doublon SACM et 30min constellation ; fragmentation 1h ; SITREP récursif |
| `backend/services/fragmentation.service.js` | `_knownNorads` Set, scan incrémental |
| `backend/services/local-screening.service.js` | `MAX_PRIMARY = 50`, flag `truncated` dans le résultat |

### Frontend — modifiés

| Fichier | Nature |
|---------|--------|
| `public/index.html` | Badge `#sb-const`, bouton `#sb-sitrep-btn`, bouton `.sb-sda-btn`, overlay `#sda-overlay` complet |
| `public/app.js` | Ajout de `15-sda.js` dans la Phase 1 de chargement |
| `public/modules/07-statusbar.js` | `UI.renderConstellationBadge()`, `UI.renderSitrepBadge()` |
| `public/modules/08-startup.js` | 5 listeners SSE SDA (maneuver_alert, constellation_health, fragmentation, screening_alert, sitrep) |
| `public/css/statusbar.css` | Styles `.sb-const`, `.sb-sitrep-btn`, `.sb-sda-btn` |
| `public/css/panels.css` | ~250 lignes — overlay SDA complet (layout, tabs, rows, table, gantt, vuln, RIC, SITREP) |

### Frontend — créés

| Fichier | Contenu |
|---------|---------|
| `public/modules/15-sda.js` | Module complet — state, tab router, 5 renderers, callbacks SSE, fetch async |

---

## 6. Parcours utilisateur

### Scénario : détection de manœuvre d'inspecteur

1. Le scheduler déclenche `maneuver.run()` après un refresh TLE.
2. SACM détecte Δa = +4.2 km sur COSMOS 2576 avec severity HIGH.
3. `broadcastSSE('maneuver_alert', m)` → SSE + EventBus.
4. **Barre de statut** : aucun changement visible (la barre reflète le SITREP, pas les manœuvres).
5. Si le panneau SDA est ouvert sur l'onglet Manœuvres → la ligne apparaît en tête de liste.
6. Le ticker SDA affiche : `⚡ MANŒUVRE — COSMOS 2576 · Δa=+4.2 km [HIGH]`.
7. Le webhook C2 configuré reçoit le payload JSON signé HMAC-SHA256.
8. Lors du SITREP quotidien à 06:00 UTC, `threatLevel` passe à HIGH.
9. **Barre de statut** : le bouton SITREP devient rouge pulsant.
10. L'opérateur clique sur SITREP → panneau ouvert directement sur l'onglet SITREP avec la section MANŒUVRES en surbrillance rouge.

### Scénario : screening de conjonction critique

1. L'opérateur ouvre SDA → onglet Screening.
2. Sélectionne "PRIORITY TARGETS", laisse le catalogue complet décoché.
3. Clique "▶ Lancer" → `POST /api/screening/run { watchlist: "PRIORITY TARGETS", hours: 24 }`.
4. Résultat : 3 conjonctions. La première : COSMOS 2576 / ISS, miss 0.42 km, Pc 4.2e-05, RISQUE 5.
5. Clic sur la ligne → panneau de détail avec RIC : R=-0.12 km, vr=-18 m/s → badge APPROCHE.
6. Clic "↓ Exporter CDM" → téléchargement `cdm_37849_25544.txt` au format CCSDS CDM v1.0.

### Scénario : surveil d'une constellation dégradée

1. Le scan constellation post-TLE détecte que GPS III a 3 TLEs périmés (>7j).
2. `broadcastSSE('constellation_health', { constellations: [...] })`.
3. **Barre de statut** : badge CONST passe de `CONST ✓22` à `CONST ✓21 △1`, couleur orange.
4. L'opérateur clique SDA → onglet Constellations → table avec GPS III en `.sda-badge` orange DEGRADED et stalePct en orange.

---

## 7. Variables CSS ajoutées

Les nouvelles variables suivent le système de tokens existant (`variables.css`) sans le modifier :

```css
/* statusbar.css — ajouts SDA */
.sb-const-nominal  → bordure/texte var(--ok)  #22d464
.sb-const-degraded → bordure/texte var(--watch) #fb8a30
.sb-const-critical → bordure/texte var(--critical) #f05353 + animation pulse

.sb-sitrep-nominal  → idem ok
.sb-sitrep-elevated → idem watch
.sb-sitrep-high     → idem critical + pulse

/* panels.css — couleurs SDA (constantes locales dans 15-sda.js) */
PRIORITY_COLOR: CRITICAL #f05353, HIGH #fb8a30, MEDIUM #4f8ff8, LOW #6b7280
HEALTH_COLOR:   NOMINAL #34d399, DEGRADED #fb8a30, CRITICAL #f05353
THREAT_COLOR:   idem HEALTH
RISK_COLOR[0-5]: #334155 → #475569 → #6b7280 → #eab308 → #fb8a30 → #f05353
```

Ces valeurs sont intentionnellement cohérentes avec les variables `--critical`, `--watch`, `--ok` déjà définies dans `variables.css`.
