// ============= STATE =============
const R_EARTH = 6378; // km
const MU = 398600.4418; // km³/s²
const SCALE = 0.0004; // km to scene units

let orbitalElements = {
  a: 6878,
  e: 0.0,
  i: 51.6,
  omega_big: 0,
  omega: 0,
  M0: 0
};

const orbitPresets = {
  LEO: { a: R_EARTH + 500, e: 0.001, i: 51.6, omega_big: 0, omega: 0, M0: 0, desc: "Low Earth Orbit — ISS-like orbit at ~500 km altitude. Short orbital period (~90 min), low latency, used for Earth observation and crewed missions." },
  MEO: { a: R_EARTH + 8000, e: 0.005, i: 55, omega_big: 45, omega: 0, M0: 0, desc: "Medium Earth Orbit — Between LEO and GEO. Used for navigation constellations like GPS and communication satellites. Orbital period ~5-12 hours." },
  GNSS: { a: R_EARTH + 20200, e: 0.002, i: 55, omega_big: 30, omega: 0, M0: 0, desc: "GNSS Orbit — Navigation satellite orbit at ~20,200 km altitude (GPS, Galileo). ~12 hour period ensures each satellite is visible for hours from any ground point." },
  GEO: { a: R_EARTH + 35786, e: 0.0, i: 0, omega_big: 0, omega: 0, M0: 0, desc: "Geostationary Orbit — 35,786 km altitude, 0° inclination. Orbital period = 24h, satellite appears stationary over one point. Used for communications and weather." },
  HEO: { a: R_EARTH + 20000, e: 0.74, i: 63.4, omega_big: 0, omega: 270, M0: 0, desc: "Highly Elliptical Orbit — Molniya-type orbit. Extreme eccentricity means the satellite lingers over high latitudes at apogee. i=63.4° freezes the argument of perigee." },
  SSO: { a: R_EARTH + 700, e: 0.001, i: 98.2, omega_big: 0, omega: 0, M0: 0, desc: "Sun-Synchronous Orbit — ~700 km altitude, ~98° inclination. The orbital plane precesses to stay aligned with the Sun, giving consistent lighting for imaging." }
};

let animating = true;
let showAxesFlag = false;
let showEquatorFlag = false;
let showLabelsFlag = true;
let highlightedElement = null;
let animTime = 0;
let currentPreset = 'LEO';

// ---- Heliocentric / Sun scale ----
let heliocentricMode = false;
let sunScaled = false;
const SUN_RADIUS_SCHEMATIC = 0.3;
const SUN_RADIUS_SCALED = 109 * R_EARTH * SCALE; // true scale ≈ 278 scene units
const SUN_DIST_SCHEMATIC = 25;
const SUN_DIST_SCALED = 800;

// ---- J2 / SSO ----
const J2 = 1.08263e-3;
const SUN_DIST = 25;
const ECLIPTIC_TILT = 23.4;
const SUN_ORBIT_RATE = 0.9856; // deg/day
let j2RaanOffset = 0.0;
let j2Enabled = false;
let showSun = false;
let sunMesh = null, sunDirLine = null;
let sunAngleDeg = 20.0;
let ssoSimActive = false;
let ssoElapsedDays = 0.0;
let frameCount = 0;

// ---- Derived values cache ----
let derivedValues = { T:0, h_p:0, h_a:0, v_p:0, v_a:0, v_current:0, energy:0 };

// ---- Eclipse ----
let inEclipse = false;
let eclipseSegmentLine = null;

// ---- Ground track ----
let groundTrackOpen = false;
let earthRotAngle = 0.0;

// ---- Second orbit (compare) ----
let orbitalElements2 = { a: R_EARTH+500, e:0.0, i:28.5, omega_big:90, omega:0, M0:0 };
let showCompare = false;
let animTime2 = 0;
let trailCount2 = 0;
let orbitLine2 = null, satelliteMesh2 = null, trailLine2 = null;
let currentPreset2 = 'CUSTOM';

// ---- Hohmann ----
let hohmannOrbitLine = null;

// ---- Tutorial ----
let tutorialActive = false;
let tutorialStep = 0;
let tutorialIndex = 0;

// ---- Hohmann animation ----
let hohmannAnimActive = false;
let hohmannAnimPhase = 0;   // 0=initial orbit, 1=burn1, 2=transfer, 3=burn2, 4=final orbit
let hohmannPhaseT = 0;      // elapsed sim-time within current phase
let hohmannAnimPlaying = true;
let hohmannAnimData = null; // precomputed transfer parameters
let hohmannTargetOrbitLine = null;
let hmVelArrow = null, hmAccArrow = null;       // transit phase arrows
let hmPreBurnArrow = null, hmPostBurnArrow = null, hmDvArrow = null; // burn phase arrows
let hmR1Line = null, hmR2Line = null;           // radius indicator lines

// ---- Bi-elliptic transfer animation ----
let animSpeedMult = 1;   // shared speed multiplier for Hohmann & bi-elliptic animations

let beAnimActive  = false;
let beAnimPhase   = 0;   // 0-6: init, burn1, ellipse1, burn2, ellipse2, burn3, final
let bePhaseT      = 0;
let beAnimPlaying = true;
let beAnimData    = null;
let beEllipse1Line = null, beEllipse2Line = null, beTargetOrbitLine = null;
let beVelArrow = null, beAccArrow = null;
let bePreBurnArrow = null, bePostBurnArrow = null, beDvArrow = null;

// ---- Orbit diagram (2D educational view) ----
let orbitDiagOpen  = false;
let orbitDiagAnim  = false;
let orbitDiagTheta = 0;      // current true anomaly (radians)
let orbitDiagA     = 6878;   // km
let orbitDiagE     = 0.0;
let orbitDiagRAF   = null;
let orbitDiagLastT = null;

// ---- Plane change animation ----
let pcAnimActive  = false;
let pcAnimPhase   = 0;   // 0=initial 1=burn 2=tilt 3=final
let pcPhaseT      = 0;
let pcAnimPlaying = true;
let pcAnimData    = null; // {i_init, i_target, raan_init, raan_target, a, e, ob, omega, dv, v_node, theta_rad, speedFactor, T}
let pcTargetOrbitLine = null;
let pcViArrow = null; // white — initial velocity
let pcVfArrow = null; // cyan  — final velocity
let pcDvArrow = null; // orange — ΔV

// ---- Animation speed ----
let userSpeedMult = 1.0; // 1.0 = real time (1 sim-second per real-second)

// ---- Realistic Earth ----
let realisticEarth   = false;
let _earthDayTex     = null;
let _earthCloudMesh  = null;
let _realisticUniforms = null;   // ShaderMaterial uniforms (day/night shader)
let _cdnEarthActive  = false;    // true when CDN shader is applied

// CDN texture base — jsDelivr mirrors the well-known webgl-earth demo assets
const _EARTH_CDN = 'https://cdn.jsdelivr.net/gh/turban/webgl-earth@master/images/';

const _EARTH_VERT = `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vUv          = uv;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vWorldPos    = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position  = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const _EARTH_FRAG = `
  uniform sampler2D dayMap;
  uniform sampler2D nightMap;
  uniform sampler2D specMap;
  uniform vec3      sunDir;       // world-space unit vector toward sun
  uniform float     nightLoaded;  // 1.0 when night texture is ready
  uniform float     specLoaded;   // 1.0 when specular map is ready
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3  N      = normalize(vWorldNormal);
    vec3  L      = normalize(sunDir);
    float cosNL  = dot(N, L);  // −1 full shadow → +1 full sun

    // Smooth terminator (~200 km wide transition)
    float dayBlend = smoothstep(-0.08, 0.15, cosNL);

    // Day: diffuse Phong + tiny ambient so land is never pitch black
    vec4  dayTex  = texture2D(dayMap, vUv);
    float diffuse = max(cosNL, 0.0);
    vec3  dayLit  = dayTex.rgb * (0.03 + diffuse * 0.97);

    // Ocean specular (only where water map is bright)
    vec3  V       = normalize(cameraPosition - vWorldPos);
    vec3  R       = reflect(-L, N);
    float spec    = pow(max(dot(V, R), 0.0), 36.0) * max(cosNL, 0.0);
    float specMsk = specLoaded > 0.5 ? texture2D(specMap, vUv).r : 0.0;
    dayLit       += vec3(spec * specMsk * 0.45);

    // Night lights: boosted so city grids are visible
    vec4  nightTex = texture2D(nightMap, vUv);
    vec3  nightLit = nightTex.rgb * 2.8 * nightLoaded;

    // Blend day/night across the terminator
    vec3 color = mix(nightLit, dayLit, dayBlend);
    if (nightLoaded < 0.5) color = dayLit;   // no night tex: plain day shading

    gl_FragColor = vec4(color, 1.0);
  }
`;

// ════ TIER 1 STATE ════════════════════════════════════════════════════════════
// UTC Clock
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0); // J2000.0 epoch in ms
let simEpochMs = Date.now(); // real UTC epoch corresponding to animTime=0
// GAST (rad) at simEpochMs — added to animTime*EARTH_ROT_RATE for correct geographic longitudes
let earthRotEpoch = 0; // initialised below after _computeGAST_rad is defined

// SGP4
let sgp4Satrec = null;       // satellite.js satrec object (set when TLE loaded)

// Ground Stations

// ---- Constellation mode ----
let _constellationSats = new Map();      // norad → sat data
let _constellationPanelOpen = false;
let _constellationPoints = null;         // THREE.Points
let _constellationGeom   = null;         // BufferGeometry
let _constellationOrbitLines = [];       // orbit line objects
let _constellationShowOrbits = false;
let _constellationHideMainOrbit = false;

// ════════════════════════════════════════════════════════════════════════════

// ---- Distance rings ----
let showDistRings = false;
let distRingsGroup = null;
let distRingInterval = 2000; // km between rings
let distRingStyle = 'rings'; // 'rings' or 'axes'

// ---- TLE state ----
let currentTLEData = null;
let tleHistory = JSON.parse(localStorage.getItem('tle-history') || '[]');
let _tleFolderHandle = null;   // FileSystemDirectoryHandle (session only)
let _tleFolderTLEs   = [];     // [{name, satNum, epochStr, rawTLE, fileName}, ...]

// ---- Ground track world map ----
let _gtMapImg = null;
let _gtMapReady = false;

// ============= THREE.JS SETUP =============
const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.0001, 10000);
camera.position.set(8, 6, 10);
camera.lookAt(0, 0, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x0a0c14, 1);
container.appendChild(renderer.domElement);

// ── Starfield ──
(function _buildStarfield() {
  const N = 2000;
  const positions = new Float32Array(N * 3);
  const colors    = new Float32Array(N * 3);
  const sizes     = new Float32Array(N);

  // Star spectral tint palette (OBAFGKM sequence approximation)
  const tints = [
    [0.7, 0.8, 1.0],  // blue-white (O/B)
    [0.85, 0.9, 1.0], // white-blue (A)
    [1.0, 1.0, 0.95], // white (F)
    [1.0, 1.0, 0.85], // yellow-white (G)
    [1.0, 0.9, 0.7],  // orange (K)
    [1.0, 0.7, 0.5],  // red-orange (M)
  ];
  const weights = [0.05, 0.10, 0.15, 0.30, 0.25, 0.15]; // realistic frequency

  for (let k = 0; k < N; k++) {
    // Uniform on sphere, radius 350-400 (well beyond camera far=1000? no, 350 is fine)
    const r     = 350 + Math.random() * 50;
    const theta = Math.random() * Math.PI * 2;
    const phi   = Math.acos(2 * Math.random() - 1);
    positions[k*3]   = r * Math.sin(phi) * Math.cos(theta);
    positions[k*3+1] = r * Math.cos(phi);
    positions[k*3+2] = r * Math.sin(phi) * Math.sin(theta);

    // Pick spectral class by weight
    let rnd = Math.random(), cum = 0, tint = tints[4];
    for (let t = 0; t < tints.length; t++) { cum += weights[t]; if (rnd < cum) { tint = tints[t]; break; } }
    // Slight random variation within class
    colors[k*3]   = Math.min(1, tint[0] * (0.9 + Math.random() * 0.2));
    colors[k*3+1] = Math.min(1, tint[1] * (0.9 + Math.random() * 0.2));
    colors[k*3+2] = Math.min(1, tint[2] * (0.9 + Math.random() * 0.2));

    // Size: most tiny, a few bright
    sizes[k] = Math.random() < 0.04 ? 2.2 + Math.random() * 1.2   // bright star
             : Math.random() < 0.20 ? 1.2 + Math.random() * 0.6   // medium
             :                        0.5 + Math.random() * 0.5;   // dim
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color',    new THREE.BufferAttribute(colors,    3));
  geo.setAttribute('size',     new THREE.BufferAttribute(sizes,     1));

  const mat = new THREE.PointsMaterial({
    vertexColors: true,
    sizeAttenuation: false,
    size: 1.4,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });

  const stars = new THREE.Points(geo, mat);
  stars.renderOrder = -1;   // draw first, behind everything
  scene.add(stars);
})();

// Ambient light
scene.add(new THREE.AmbientLight(0x334466, 0.6));

// Sun directional light (position updated dynamically when sun is shown)
const sunLight = new THREE.DirectionalLight(0xffeedd, 1.2);
sunLight.position.set(10, 5, 8);
scene.add(sunLight);
let sunPointLight = null;

// ============= EARTH GROUP (all Earth-centric objects live here) =============
const earthGroup = new THREE.Group();
scene.add(earthGroup);

// ============= EARTH =============
const earthRadius = R_EARTH * SCALE;

// Earth sphere
const earthGeo = new THREE.SphereGeometry(earthRadius, 64, 64);
const earthMat = new THREE.MeshPhongMaterial({
  color: 0x1a4a7a,
  emissive: 0x0a1a2a,
  shininess: 15,
  transparent: true,
  opacity: 0.92
});
const earthMesh = new THREE.Mesh(earthGeo, earthMat);
earthGroup.add(earthMesh);

// Earth atmosphere glow
const atmosGeo = new THREE.SphereGeometry(earthRadius * 1.03, 64, 64);
const atmosMat = new THREE.MeshBasicMaterial({
  color: 0x3c8aff,
  transparent: true,
  opacity: 0.08,
  side: THREE.BackSide
});
earthGroup.add(new THREE.Mesh(atmosGeo, atmosMat));

// Grid lines on Earth (latitude/longitude)
let earthGridGroup = null;
function createEarthGrid() {
  const gridGroup = new THREE.Group();
  const gridMat = new THREE.LineBasicMaterial({ color: 0x3c8aff, transparent: true, opacity: 0.15 });

  // Latitude lines
  for (let lat = -60; lat <= 60; lat += 30) {
    const phi = (90 - lat) * Math.PI / 180;
    const r = earthRadius * Math.sin(phi);
    const y = earthRadius * Math.cos(phi);
    const pts = [];
    for (let j = 0; j <= 64; j++) {
      const theta = (j / 64) * Math.PI * 2;
      pts.push(new THREE.Vector3(r * Math.cos(theta), y, r * Math.sin(theta)));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    gridGroup.add(new THREE.Line(geo, gridMat));
  }

  // Longitude lines
  for (let lon = 0; lon < 360; lon += 30) {
    const theta = lon * Math.PI / 180;
    const pts = [];
    for (let j = 0; j <= 64; j++) {
      const phi = (j / 64) * Math.PI;
      pts.push(new THREE.Vector3(
        earthRadius * Math.sin(phi) * Math.cos(theta),
        earthRadius * Math.cos(phi),
        earthRadius * Math.sin(phi) * Math.sin(theta)
      ));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    gridGroup.add(new THREE.Line(geo, gridMat));
  }

  // Equator highlight
  const eqMat = new THREE.LineBasicMaterial({ color: 0x00e5a0, transparent: true, opacity: 0.3 });
  const eqPts = [];
  for (let j = 0; j <= 128; j++) {
    const theta = (j / 128) * Math.PI * 2;
    eqPts.push(new THREE.Vector3(earthRadius * Math.cos(theta), 0, earthRadius * Math.sin(theta)));
  }
  gridGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(eqPts), eqMat));

  earthGroup.add(gridGroup);
  earthGridGroup = gridGroup;
}
createEarthGrid();

// ============= ORBIT VISUALIZATION =============
let orbitLine, perigeeMarker, apogeeMarker, ascendingNodeMarker, satelliteMesh;
let axesGroup, equatorPlane, annotationGroup;
let _mainOrbitHidden = false; // true when SpaceBook/TLE multi-orbits are shown

// Materials
const orbitMaterial = new THREE.LineBasicMaterial({ color: 0x3c8aff, transparent: true, opacity: 0.7 });
const highlightMaterial = new THREE.LineBasicMaterial({ color: 0x00e5a0, transparent: true, opacity: 1, linewidth: 2 });

function deg2rad(d) { return d * Math.PI / 180; }

// Solve Kepler's equation: M = E - e*sin(E)
function solveKepler(M, e, tol = 1e-8) {
  let E = M;
  for (let iter = 0; iter < 50; iter++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < tol) break;
  }
  return E;
}

// True anomaly from eccentric anomaly
function trueAnomalyFromE(E, e) {
  return 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
}

// Position in orbital plane to 3D (ECI-like)
function orbitalTo3D(r, nu, inc, omega_big, omega) {
  const cosO = Math.cos(deg2rad(omega_big));
  const sinO = Math.sin(deg2rad(omega_big));
  const cosI = Math.cos(deg2rad(inc));
  const sinI = Math.sin(deg2rad(inc));
  const cosW = Math.cos(deg2rad(omega));
  const sinW = Math.sin(deg2rad(omega));

  const cosNuW = Math.cos(nu + deg2rad(omega));
  const sinNuW = Math.sin(nu + deg2rad(omega));

  const x = r * (cosO * cosNuW - sinO * sinNuW * cosI);
  const y = r * (sinNuW * sinI);
  const z = r * (sinO * cosNuW + cosO * sinNuW * cosI);

  return new THREE.Vector3(x * SCALE, y * SCALE, -z * SCALE);
}

// ============= MATH UTILITIES (Phase 2) =============

function rad2deg(r) { return r * 180 / Math.PI; }

// RAAN effectif incluant la dérive J2 accumulée
function effectiveRaan() {
  return ((orbitalElements.omega_big + j2RaanOffset) % 360 + 360) % 360;
}

// Valeurs dérivées calculées à partir des éléments orbitaux
function computeDerived(elems) {
  const { a, e } = elems;
  const T    = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);     // secondes
  const h_p  = a * (1 - e) - R_EARTH;                             // km
  const h_a  = a * (1 + e) - R_EARTH;                             // km
  const v_p  = Math.sqrt(MU * (1 + e) / (a * (1 - e)));           // km/s
  const v_a  = (e < 1) ? Math.sqrt(MU * (1 - e) / (a * (1 + e))) : 0;
  const energy = -MU / (2 * a);                                   // km²/s²
  return { T, h_p, h_a, v_p, v_a, energy };
}

// Vitesse vis-viva à rayon r (km) sur orbite de demi-grand axe a (km)
function computeCurrentSpeed(r_km, a_km) {
  return Math.sqrt(Math.max(0, MU * (2 / r_km - 1 / a_km)));
}

// Taux de précession du RAAN par perturbation J2, en degrés/seconde (temps réel)
// dΩ/dt = -3/2 · n · J2 · (R⊕/p)² · cos(i)
function computeJ2RaanRate(elems) {
  const { a, e, i } = elems;
  const n    = Math.sqrt(MU / Math.pow(a, 3));            // rad/s
  const p    = a * (1 - e * e);                            // km
  const rate = -1.5 * n * J2 * Math.pow(R_EARTH / p, 2) * Math.cos(deg2rad(i));
  return rad2deg(rate);                                    // deg/s
}

// Direction du soleil en coordonnées scène (plan écliptique incliné 23.4°)
// Système: scène_x = ECI_X, scène_y = ECI_Z (nord), scène_z = -ECI_Y
function computeEclipticSunDir() {
  const lambda  = deg2rad(sunAngleDeg);
  const epsilon = deg2rad(ECLIPTIC_TILT);
  const eci_x = Math.cos(lambda);
  const eci_y = Math.sin(lambda) * Math.cos(epsilon);   // ECI_Y
  const eci_z = Math.sin(lambda) * Math.sin(epsilon);   // ECI_Z → scène_y
  return new THREE.Vector3(eci_x, eci_z, -eci_y).normalize();
}

// Ombre cylindrique : satellite en éclipse si côté nuit ET dans le cylindre terrestre
function isSatelliteInEclipse(satPosScene, sunDir) {
  const dot = satPosScene.dot(sunDir);
  if (dot >= 0) return false;                            // côté soleil
  const perp2 = satPosScene.lengthSq() - dot * dot;
  return Math.sqrt(perp2) < earthRadius;
}

// Greenwich Apparent Sidereal Time (rad) from a Unix timestamp (ms)
// IAU formula: GMST (deg) = 280.46061837 + 360.98564736629 * (JD − J2000)
function _computeGAST_rad(unixMs) {
  const JD = unixMs / 86400000.0 + 2440587.5;
  const D  = JD - 2451545.0;
  const gmst_deg = (280.46061837 + 360.98564736629 * D) % 360;
  return ((gmst_deg % 360) + 360) % 360 * Math.PI / 180;
}

// Conversion position scène → latitude/longitude géographique (deg)
function latLonFromECI(posScene, earthRotRad) {
  const eci_X =  posScene.x / SCALE;
  const eci_Z =  posScene.y / SCALE;    // composante nord
  const eci_Y = -posScene.z / SCALE;
  const lat     = rad2deg(Math.atan2(eci_Z, Math.sqrt(eci_X * eci_X + eci_Y * eci_Y)));
  const lon_eci = rad2deg(Math.atan2(eci_Y, eci_X));
  let lon = lon_eci - rad2deg(earthRotRad);
  lon = ((lon + 180) % 360 + 360) % 360 - 180;
  return { lat, lon };
}

// Transform a perifocal unit-vector (xp, yp) to Three.js scene coords
// Uses the same rotation as orbitalTo3D but without the r*SCALE factor.
function perifocalToScene(xp, yp, inc, raan, argp) {
  const ci = Math.cos(deg2rad(inc)), si = Math.sin(deg2rad(inc));
  const cO = Math.cos(deg2rad(raan)), sO = Math.sin(deg2rad(raan));
  const cw = Math.cos(deg2rad(argp)), sw = Math.sin(deg2rad(argp));
  const x = (cO*cw - sO*sw*ci)*xp + (-cO*sw - sO*cw*ci)*yp;
  const y = (sO*cw + cO*sw*ci)*xp + (-sO*sw + cO*cw*ci)*yp;
  const z = (sw*si)*xp + (cw*si)*yp;
  return new THREE.Vector3(x, z, -y); // same axis flip as orbitalTo3D
}

// Velocity direction (normalized) at true anomaly ν on a given orbit
function velocityDirAtNu(nu, e, i, raan, argp) {
  const vxp = -Math.sin(nu);
  const vyp = e + Math.cos(nu);
  const mag = Math.sqrt(vxp*vxp + vyp*vyp);
  return perifocalToScene(vxp/mag, vyp/mag, i, raan, argp).normalize();
}

// Vis-viva speed in km/s
function visViva(r, a) { return Math.sqrt(MU * (2/r - 1/a)); }

// Create a vector arrow as a Group (cylinder shaft + cone head) — no geometry per-frame recreation
const _arrowUp = new THREE.Vector3(0, 1, 0);
const _arrowAx = new THREE.Vector3();

function makeArrow(color) {
  const mat   = new THREE.MeshBasicMaterial({ color });
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.8, 6, 1), mat.clone());
  shaft.position.y = 0.4;
  const head  = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.22, 6, 1), mat.clone());
  head.position.y = 0.91;
  const grp = new THREE.Group();
  grp.add(shaft, head);
  scene.add(grp);   // world space — avoids earthGroup offset issues
  return grp;
}

// Orient + scale arrow group in-place — uses explicit axis-angle (avoids setFromUnitVectors silent fail)
function setArrow(grp, worldPos, dir, length) {
  if (!grp) return;
  grp.position.copy(worldPos);
  grp.scale.setScalar(Math.max(length, 0.08));
  const d = dir.clone().normalize();
  if (!isFinite(d.x) || !isFinite(d.y) || !isFinite(d.z) || d.lengthSq() < 0.5) return;
  const dot = _arrowUp.dot(d);
  _arrowAx.crossVectors(_arrowUp, d);
  if (_arrowAx.lengthSq() < 1e-10) {
    // Parallel or anti-parallel to Y axis
    grp.quaternion.set(dot > 0 ? 0 : 1, 0, 0, dot > 0 ? 1 : 0);
  } else {
    grp.quaternion.setFromAxisAngle(_arrowAx.normalize(), Math.acos(Math.max(-1, Math.min(1, dot))));
  }
}

// Remove arrow group and free GPU memory
function disposeArrow(grp) {
  if (!grp) return null;
  grp.traverse(obj => {
    if (obj.isMesh) { obj.geometry.dispose(); obj.material.dispose(); }
  });
  scene.remove(grp);
  return null;
}

// ============= REALISTIC EARTH =============
// Procedural canvas-based Earth texture — works fully offline (no network/server required).

function _makeEarthCanvasTex() {
  const W = 2048, H = 1024;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');

  // ── Ocean ──────────────────────────────────────────────────────
  const og = ctx.createLinearGradient(0, 0, 0, H);
  og.addColorStop(0,    '#0c2240');
  og.addColorStop(0.18, '#0e3568');
  og.addColorStop(0.5,  '#0f4e82');
  og.addColorStop(0.82, '#0e3568');
  og.addColorStop(1,    '#0c2240');
  ctx.fillStyle = og; ctx.fillRect(0, 0, W, H);

  // Tropical ocean highlight
  const tg = ctx.createLinearGradient(0, H*0.3, 0, H*0.7);
  tg.addColorStop(0,   'rgba(0,90,140,0)');
  tg.addColorStop(0.5, 'rgba(0,90,140,0.22)');
  tg.addColorStop(1,   'rgba(0,90,140,0)');
  ctx.fillStyle = tg; ctx.fillRect(0, H*0.3, W, H*0.4);

  function p(lat, lon) { return [(lon+180)/360*W, (90-lat)/180*H]; }
  function fill(pts, col) {
    ctx.beginPath();
    pts.forEach(([lat,lon],i) => { const [x,y]=p(lat,lon); i?ctx.lineTo(x,y):ctx.moveTo(x,y); });
    ctx.closePath(); ctx.fillStyle=col; ctx.fill();
  }

  // Color palette
  const T = '#4a8c3f';   // temperate green
  const F = '#2e7030';   // tropical/forest green
  const D = '#c8a045';   // desert sand
  const SD= '#d4b44a';   // Sahara
  const BD= '#b89038';   // dark desert
  const G = '#8a9a60';   // steppe/grassland
  const B = '#5a7848';   // boreal/taiga
  const TN= '#7a8870';   // tundra
  const M = '#8a7a58';   // mountain

  // ── NORTH AMERICA ───────────────────────────────────────────────
  fill([
    [71,-141],[70,-128],[68,-114],[64,-100],[61,-94],[59,-94],[57,-82],[55,-79],
    [52,-56],[50,-56],[47,-53],[46,-61],[44,-66],[43,-70],[41,-70],[40,-74],
    [36,-76],[34,-77],[32,-80],[28,-81],[26,-80],[25,-81],[24,-88],[22,-90],
    [20,-87],[16,-89],[15,-84],[10,-84],[8,-78],[8,-77],[10,-84],[14,-90],
    [16,-90],[18,-96],[22,-98],[25,-99],[28,-97],[30,-88],[29,-95],[25,-100],
    [22,-106],[19,-104],[16,-94],[15,-92],[18,-90],[16,-86],[20,-87],[22,-96],
    [25,-109],[30,-110],[32,-117],[34,-120],[37,-122],[40,-124],[43,-124],
    [46,-124],[48,-124],[50,-128],[54,-132],[58,-137],[59,-145],[58,-152],
    [55,-163],[55,-160],[57,-170],[61,-163],[61,-151],[60,-141],[63,-141],
    [66,-141],[68,-141],[71,-141]
  ], T);

  // Florida
  fill([[30,-88],[28,-81],[25,-80],[26,-80],[28,-83],[30,-85],[30,-88]], T);

  // Central America & Mexico detail
  fill([[22,-98],[20,-90],[15,-84],[8,-77],[8,-79],[10,-84],[14,-90],[16,-90],
        [18,-96],[22,-98]], F);

  // Baja California
  fill([[32,-117],[28,-114],[24,-111],[22,-107],[24,-110],[28,-115],[31,-116],[32,-117]], D);

  // Greenland
  fill([[76,-73],[82,-68],[84,-46],[84,-28],[80,-18],[76,-18],[72,-22],[68,-26],
        [65,-40],[64,-52],[64,-68],[68,-74],[72,-74],[76,-73]], '#c8dff0');

  // Cuba
  fill([[23,-84],[22,-80],[20,-75],[20,-74],[22,-76],[23,-82],[23,-84]], F);

  // ── SOUTH AMERICA ───────────────────────────────────────────────
  fill([
    [12,-72],[12,-63],[10,-62],[8,-60],[4,-52],[2,-50],[0,-50],
    [-2,-44],[-4,-37],[-8,-35],[-10,-37],[-16,-39],[-20,-40],[-24,-43],
    [-28,-48],[-33,-53],[-38,-58],[-42,-65],[-45,-66],[-48,-67],
    [-52,-68],[-55,-68],[-56,-67],[-55,-64],[-53,-71],[-50,-75],
    [-46,-76],[-40,-73],[-36,-72],[-30,-71],[-24,-70],[-18,-70],
    [-15,-75],[-10,-78],[-5,-80],[-2,-80],[0,-80],[5,-77],[8,-77],[10,-75],[12,-72]
  ], T);

  // Amazon jungle (dark green overlay)
  fill([
    [4,-62],[2,-52],[0,-50],[-2,-50],[-5,-53],[-8,-62],[
    -5,-72],[-2,-73],[0,-72],[2,-68],[4,-66],[6,-64],[4,-62]
  ], F);

  // Patagonia
  fill([[-38,-62],[-42,-64],[-48,-66],[-52,-68],[-44,-65],[-38,-62]], G);

  // Atacama desert
  fill([[-18,-70],[-24,-70],[-28,-70],[-24,-68],[-18,-68],[-18,-70]], D);

  // ── EUROPE ──────────────────────────────────────────────────────
  fill([
    [71,28],[70,20],[68,14],[66,12],[63,6],[60,5],[58,5],[56,8],[54,10],
    [54,8],[52,5],[50,2],[48,-2],[44,-1],[42,-8],[38,-9],[36,-6],
    [36,2],[38,2],[40,0],[42,3],[43,3],[44,8],[43,13],[42,14],[42,18],
    [40,20],[38,22],[37,22],[38,26],[40,28],[42,26],[44,29],[46,28],
    [48,22],[50,18],[52,14],[54,18],[56,22],[58,26],[60,24],
    [62,26],[64,26],[66,26],[68,28],[70,24],[71,28]
  ], T);

  // Scandinavia (boreal)
  fill([[71,28],[70,24],[68,18],[66,14],[65,14],[63,10],[60,5],[58,5],
        [57,9],[55,12],[57,10],[59,13],[61,11],[63,14],[65,18],[68,18],
        [70,22],[71,26],[71,28]], B);

  // Iberian peninsula
  fill([[44,-2],[43,0],[42,3],[40,0],[36,-6],[36,2],[38,2],[40,0],[44,-2]], T);

  // Italian peninsula
  fill([[44,8],[43,13],[41,14],[40,16],[38,16],[37,14],[38,12],[40,10],
        [42,12],[44,10],[44,8]], T);

  // Great Britain
  fill([[59,-3],[57,-5],[54,-6],[52,-5],[51,-4],[51,-2],[52,-2],[53,-1],
        [54,0],[56,0],[57,-2],[59,-3]], T);
  // Ireland
  fill([[54,-8],[54,-6],[52,-6],[51,-10],[53,-10],[54,-8]], T);

  // ── AFRICA ──────────────────────────────────────────────────────
  fill([
    [37,10],[36,10],[34,12],[32,12],[30,32],[28,34],[22,37],[18,42],
    [12,44],[10,44],[8,40],[4,44],[2,42],[0,42],[-4,40],[-8,40],
    [-12,37],[-16,36],[-20,35],[-26,33],[-30,31],[-34,26],
    [-34,18],[-30,17],[-22,14],[-16,12],[-10,13],[-4,10],[0,8],
    [4,5],[4,0],[0,-5],[-4,-14],[0,-17],[4,-8],[6,-2],[6,2],
    [4,6],[4,8],[2,10],[0,18],[0,23],[0,32],[4,36],[8,38],
    [12,44],[16,42],[20,38],[22,37],[26,36],[30,32],[34,28],[37,22],[37,10]
  ], T);

  // Sahara (large sandy overlay)
  fill([
    [38,10],[36,10],[34,12],[32,18],[30,28],[28,34],[24,38],[22,37],
    [18,38],[14,24],[10,8],[8,4],[10,0],[14,-4],[18,-16],[22,-18],
    [26,-14],[28,-10],[30,-4],[32,2],[36,6],[38,10]
  ], SD);

  // Sub-Saharan / Sahel
  fill([[16,38],[12,44],[8,40],[4,10],[8,4],[10,6],[14,12],[18,26],[16,38]], D);

  // Congo rainforest
  fill([[4,18],[0,18],[0,10],[2,10],[4,8],[6,2],[8,14],[6,24],
        [4,28],[2,22],[0,22],[4,18]], F);

  // Southern Africa savanna
  fill([[-8,26],[-8,38],[-14,38],[-20,36],[-26,34],[-30,28],
        [-26,24],[-20,20],[-10,18],[-8,26]], G);

  // Kalahari desert
  fill([[-20,22],[-20,26],[-26,26],[-28,22],[-22,20],[-20,22]], D);

  // Madagascar
  fill([[-12,49],[-14,50],[-18,49],[-22,47],[-25,45],[-23,44],
        [-18,44],[-14,48],[-12,49]], T);

  // ── ASIA ────────────────────────────────────────────────────────
  fill([
    [70,30],[68,30],[66,32],[64,40],[62,40],[60,56],[57,60],[55,60],
    [52,56],[50,58],[48,58],[46,60],[44,56],[40,52],[38,54],[36,52],
    [34,50],[32,48],[30,48],[28,50],[26,50],[24,56],[22,58],[20,56],
    [18,56],[16,52],[14,50],[12,44],[10,44],[8,40],[4,44],[2,44],
    [0,44],[0,48],[2,52],[4,54],[6,58],[8,60],[10,62],[14,68],
    [18,72],[20,72],[22,70],[24,68],[22,66],[18,62],[16,60],[18,80],
    [22,86],[24,88],[26,90],[24,92],[22,94],[20,92],[18,95],[16,98],
    [14,100],[12,100],[10,100],[8,98],[4,103],[2,104],[0,104],
    [-2,108],[-4,108],[-2,112],[2,110],[4,118],[6,116],[8,118],
    [10,120],[14,122],[18,122],[22,120],[26,122],[30,122],[34,120],
    [36,122],[38,126],[40,124],[42,130],[44,132],[46,134],[48,136],
    [50,140],[52,142],[54,142],[56,138],[58,136],[60,140],[62,142],
    [64,142],[66,142],[68,140],[70,140],[70,134],[72,128],[74,120],
    [76,108],[76,100],[74,90],[72,80],[70,68],[70,56],[70,42],[70,30]
  ], T);

  // Siberian taiga overlay
  fill([[70,60],[65,60],[60,56],[56,58],[55,62],[58,68],[60,78],
        [62,88],[62,100],[64,108],[66,112],[68,120],[70,132],
        [70,100],[70,70],[70,60]], B);

  // Arabian peninsula
  fill([[28,34],[28,37],[22,37],[18,42],[14,45],[12,44],[12,48],
        [16,52],[20,56],[22,60],[24,60],[26,56],[28,50],[30,48],
        [32,46],[30,38],[28,34]], BD);

  // Arabian desert interior
  fill([[26,36],[22,44],[18,50],[20,56],[24,58],[26,54],[28,50],[26,42],[26,36]], D);

  // Indian subcontinent
  fill([[28,72],[26,68],[24,68],[22,70],[20,72],[18,72],[16,74],
        [14,80],[12,80],[10,78],[8,78],[8,74],[10,70],[8,68],
        [10,66],[12,70],[14,76],[18,74],[22,72],[26,70],[28,74],[28,72]], F);

  // Deccan plateau (drier)
  fill([[22,76],[20,76],[18,76],[20,80],[22,80],[22,76]], G);

  // Himalaya
  fill([[34,72],[32,78],[28,84],[28,92],[32,96],[34,90],[36,78],[34,72]], M);

  // Central Asian steppe / Gobi
  fill([[50,60],[46,62],[44,60],[44,78],[46,84],[48,92],[50,98],
        [52,102],[50,96],[48,84],[46,74],[46,60],[50,60]], G);

  // Gobi desert
  fill([[44,96],[42,96],[40,100],[42,108],[44,108],[46,104],[44,100],[44,96]], D);

  // Indochina
  fill([[24,98],[22,100],[20,100],[18,100],[16,100],[14,102],[12,100],
        [10,100],[10,104],[14,104],[16,102],[18,104],[20,106],[22,104],[24,98]], F);

  // Japan (Honshu)
  fill([[44,142],[42,144],[40,141],[36,140],[34,131],[34,130],[36,136],
        [38,140],[40,140],[42,140],[44,142]], T);
  // Kyushu/Shikoku
  fill([[34,130],[32,130],[32,132],[34,132],[34,130]], T);
  // Korea
  fill([[38,126],[36,128],[34,128],[34,126],[36,124],[38,126]], T);

  // Sumatra
  fill([[6,96],[4,100],[2,104],[0,106],[-2,106],[-4,106],
        [-4,104],[-2,100],[0,102],[2,98],[4,98],[6,96]], F);
  // Java
  fill([[-6,106],[-7,106],[-7,108],[-8,112],[-8,114],[-7,108],[-6,106]], F);
  // Borneo
  fill([[7,117],[4,118],[2,116],[0,116],[0,110],[2,110],[4,116],[6,116],[7,117]], F);
  // New Guinea
  fill([[-6,132],[-4,134],[-2,138],[0,140],[-2,142],[-4,140],
        [-6,140],[-8,138],[-8,134],[-6,132]], F);
  // Philippines (simplified)
  fill([[18,122],[16,122],[14,120],[12,120],[10,124],[14,124],[16,122],[18,122]], T);

  // Sri Lanka
  fill([[10,80],[8,81],[7,80],[8,80],[9,81],[10,80]], T);

  // ── AUSTRALIA ───────────────────────────────────────────────────
  fill([
    [-14,128],[-12,132],[-12,136],[-12,140],[-12,144],[-14,146],
    [-18,148],[-22,150],[-26,154],[-32,152],[-36,150],[-38,146],
    [-38,140],[-36,136],[-32,133],[-34,128],[-32,124],[-28,120],
    [-24,114],[-22,114],[-20,118],[-18,122],[-16,126],[-14,128]
  ], G);

  // Australian desert (red centre)
  fill([[-22,120],[-20,124],[-18,128],[-18,134],[-20,138],[-24,134],
        [-28,128],[-30,122],[-28,120],[-24,118],[-22,120]], D);

  // Australian east coast (greener)
  fill([[-12,142],[-14,146],[-18,148],[-22,150],[-26,154],[-32,152],
        [-28,148],[-24,146],[-18,146],[-14,144],[-12,142]], F);

  // New Zealand
  fill([[-34,173],[-36,175],[-38,176],[-40,176],[-44,170],[-44,168],
        [-42,172],[-38,174],[-34,173]], T);
  fill([[-44,168],[-46,168],[-46,170],[-44,172],[-44,168]], T);

  // ── ICE CAPS ────────────────────────────────────────────────────
  // Antarctica
  const aY = H * 0.825;
  const agS = ctx.createLinearGradient(0, aY - H*0.06, 0, H);
  agS.addColorStop(0, 'rgba(215,235,248,0)');
  agS.addColorStop(0.18, 'rgba(215,235,248,0.92)');
  agS.addColorStop(1, '#d4ecf8');
  ctx.fillStyle = agS; ctx.fillRect(0, aY - H*0.06, W, H);

  // Arctic
  const arY = H * 0.095;
  const agN = ctx.createLinearGradient(0, 0, 0, arY + H*0.05);
  agN.addColorStop(0, '#d4ecf8');
  agN.addColorStop(0.6, 'rgba(212,236,248,0.6)');
  agN.addColorStop(1, 'rgba(212,236,248,0)');
  ctx.fillStyle = agN; ctx.fillRect(0, 0, W, arY + H*0.05);

  // ── ATMOSPHERE HAZE ─────────────────────────────────────────────
  const hz = ctx.createLinearGradient(0, 0, 0, H);
  hz.addColorStop(0,    'rgba(70,130,220,0.20)');
  hz.addColorStop(0.07, 'rgba(70,130,220,0)');
  hz.addColorStop(0.93, 'rgba(70,130,220,0)');
  hz.addColorStop(1,    'rgba(70,130,220,0.20)');
  ctx.fillStyle = hz; ctx.fillRect(0, 0, W, H);

  return new THREE.CanvasTexture(cv);
}

function _makeCloudCanvasTex() {
  const W = 1024, H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  function blob(xf, yf, rxf, ryf, a) {
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(xf*W, yf*H, rxf*W, ryf*H, 0, 0, Math.PI*2);
    ctx.fill();
    ctx.restore();
  }

  // ITCZ cloud band near equator
  for (let i = 0; i < 18; i++) {
    blob(i/18 + 0.03, 0.48 + (i%3-1)*0.03, 0.05, 0.018, 0.28);
    blob(i/18 + 0.06, 0.52 + (i%2)*0.02,   0.04, 0.015, 0.22);
  }
  // Mid-latitude storm tracks (~lat 50-60)
  for (let i = 0; i < 14; i++) {
    blob(i/14 + 0.04, 0.33 + (i%2)*0.04, 0.07, 0.025, 0.32);
    blob(i/14 + 0.07, 0.67 + (i%2)*0.04, 0.07, 0.025, 0.32);
  }
  // Scattered trade-wind clouds
  const scatter = [
    [0.05,0.38,0.06,0.022,0.25],[0.18,0.42,0.05,0.018,0.22],[0.32,0.35,0.07,0.025,0.28],
    [0.45,0.40,0.06,0.020,0.24],[0.58,0.38,0.07,0.024,0.27],[0.72,0.43,0.05,0.018,0.22],
    [0.85,0.37,0.06,0.022,0.25],[0.92,0.42,0.07,0.025,0.28],
    [0.08,0.60,0.06,0.022,0.25],[0.22,0.58,0.07,0.025,0.28],[0.36,0.62,0.05,0.018,0.22],
    [0.50,0.60,0.06,0.022,0.25],[0.64,0.58,0.07,0.025,0.28],[0.78,0.62,0.05,0.018,0.22],
  ];
  for (const [xf,yf,rxf,ryf,a] of scatter) blob(xf,yf,rxf,ryf,a);
  // Polar cloud covers
  for (let i = 0; i < 10; i++) {
    blob(i/10+0.05, 0.08+(i%2)*0.04, 0.09, 0.035, 0.45);
    blob(i/10+0.05, 0.92-(i%2)*0.04, 0.09, 0.035, 0.45);
  }

  return new THREE.CanvasTexture(canvas);
}

function toggleRealisticEarth() {
  realisticEarth = !realisticEarth;
  document.getElementById('btn-real-earth').classList.toggle('active', realisticEarth);
  if (realisticEarth) _applyEarthTexture();
  else _removeEarthTexture();
}

function _applyEarthTexture() {
  // Step 1 — always apply procedural texture immediately (works offline too)
  _earthDayTex = _makeEarthCanvasTex();
  _commitEarthMaterial();

  // Cloud layer
  const cloudTex = _makeCloudCanvasTex();
  _earthCloudMesh = new THREE.Mesh(
    new THREE.SphereGeometry(earthRadius * 1.008, 64, 64),
    new THREE.MeshPhongMaterial({ map: cloudTex, transparent: true, opacity: 0.30, depthWrite: false })
  );
  earthGroup.add(_earthCloudMesh);

  // Step 2 — if online, upgrade to real CDN textures + day/night shader
  if (navigator.onLine) {
    _earthLoadCDN();
  } else {
    _showActionToast('📡 Offline — using procedural Earth');
  }
}

function _commitEarthMaterial() {
  const mat = new THREE.MeshPhongMaterial({
    map: _earthDayTex,
    shininess: 25,
    specular: new THREE.Color(0x224466),
    transparent: false,
    opacity: 1.0,
  });
  earthMesh.material = mat;
  if (earthGridGroup) earthGridGroup.visible = false;
}

// Load CDN textures and apply the day/night shader
function _earthLoadCDN() {
  const loader = new THREE.TextureLoader();
  const tex = {};
  let pending = 2; // day + night are the critical pair

  document.getElementById('btn-real-earth').textContent = '🌍 Loading…';

  function _onCriticalLoad() {
    pending--;
    if (pending > 0) return;
    if (!tex.day) { _showActionToast('⚠ Earth day texture failed'); _syncRealEarthBtn(); return; }
    _earthApplyCDNShader(tex);
  }

  loader.load(_EARTH_CDN + '2_no_clouds_4k.jpg',
    t => { tex.day = t; _onCriticalLoad(); }, null,
    () => { _showActionToast('⚠ Earth day texture failed'); pending = -99; _syncRealEarthBtn(); });

  loader.load(_EARTH_CDN + '5_night_4k.jpg',
    t => { tex.night = t; _onCriticalLoad(); }, null,
    () => { _onCriticalLoad(); }); // night optional — continue without it

  // These load in parallel, applied when ready (non-blocking)
  loader.load(_EARTH_CDN + 'water_4k.png',
    t => { tex.spec = t; if (_realisticUniforms) { _realisticUniforms.specMap.value = t; _realisticUniforms.specLoaded.value = 1.0; } }, null, () => {});

  loader.load(_EARTH_CDN + 'fair_clouds_4k.png',
    t => { if (_earthCloudMesh) { _earthCloudMesh.material.map = t; _earthCloudMesh.material.needsUpdate = true; } }, null, () => {});
}

function _earthApplyCDNShader(tex) {
  if (!realisticEarth) return; // user may have toggled off while loading

  _realisticUniforms = {
    dayMap:      { value: tex.day },
    nightMap:    { value: tex.night || tex.day }, // fallback if night failed
    specMap:     { value: tex.spec  || tex.day },
    sunDir:      { value: computeEclipticSunDir() },
    nightLoaded: { value: tex.night ? 1.0 : 0.0 },
    specLoaded:  { value: tex.spec  ? 1.0 : 0.0 },
  };

  earthMesh.material = new THREE.ShaderMaterial({
    uniforms:       _realisticUniforms,
    vertexShader:   _EARTH_VERT,
    fragmentShader: _EARTH_FRAG,
  });

  _cdnEarthActive = true;
  _showActionToast('🌍 Realistic Earth — day/night shader active');
  _syncRealEarthBtn();
}

function _syncRealEarthBtn() {
  const btn = document.getElementById('btn-real-earth');
  if (!btn) return;
  if (!realisticEarth) { btn.textContent = '🌍 Real Earth'; return; }
  btn.textContent = _cdnEarthActive ? '🌍 Real Earth ✓' : '🌍 Real Earth';
}

function _removeEarthTexture() {
  earthMesh.material = earthMat; // restore original blue sphere
  if (earthGridGroup) earthGridGroup.visible = true;
  if (_earthCloudMesh) {
    earthGroup.remove(_earthCloudMesh);
    _earthCloudMesh.geometry.dispose();
    _earthCloudMesh.material.dispose();
    _earthCloudMesh = null;
  }
  if (_earthDayTex)    { _earthDayTex.dispose();    _earthDayTex    = null; }
  _realisticUniforms  = null;
  _cdnEarthActive     = false;
  document.getElementById('btn-real-earth').textContent = '🌍 Real Earth';
}

// ============= DISTANCE REFERENCE RINGS =============
// Rings drawn in the satellite's orbital plane at regular altitude intervals.

function _distAltColor(alt, interval) {
  if (Math.abs(alt - 35786) < interval * 0.6) return { color: 0x997700, opacity: 0.80 }; // GEO
  if (Math.abs(alt - 20200) < interval * 0.6) return { color: 0x118855, opacity: 0.75 }; // GPS
  if (Math.abs(alt -   400) < interval * 0.6) return { color: 0x336688, opacity: 0.70 }; // ISS
  return { color: 0x1e3a5a, opacity: 0.50 };
}

function _distAltLabel(alt, interval) {
  let txt = alt + ' km';
  if (Math.abs(alt -   400) < interval * 0.6) txt += '  (ISS)';
  return txt;
}

function buildDistRings() {
  disposeDistRings();
  distRingsGroup = new THREE.Group();

  const { i, omega } = orbitalElements;
  const ob = effectiveRaan();
  const interval = distRingInterval;
  const maxAlt = 40200;

  const labelContainer = document.getElementById('dist-labels');
  labelContainer.innerHTML = '';

  // Two unit vectors spanning the orbital plane (perigee direction + perpendicular)
  const xDir = perifocalToScene(1, 0, i, ob, omega).normalize();
  const yDir = perifocalToScene(0, 1, i, ob, omega).normalize();

  if (distRingStyle === 'rings') {
    // ---- Concentric circles in the orbital plane ----
    const N = 128;
    for (let alt = interval; alt <= maxAlt; alt += interval) {
      const r = (R_EARTH + alt) * SCALE;
      const pts = [];
      for (let j = 0; j <= N; j++) {
        const theta = (j / N) * Math.PI * 2;
        pts.push(xDir.clone().multiplyScalar(r * Math.cos(theta))
                     .addScaledVector(yDir, r * Math.sin(theta)));
      }
      const { color, opacity } = _distAltColor(alt, interval);
      distRingsGroup.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity })
      ));
      // Label at the +xDir tip of each ring
      const lbl = document.createElement('div');
      lbl.className = 'dist-label';
      lbl.textContent = _distAltLabel(alt, interval);
      lbl._localPt = xDir.clone().multiplyScalar(r);
      labelContainer.appendChild(lbl);
    }

  } else {
    // ---- Cross-axes in the orbital plane with distance ticks ----
    const maxR = (R_EARTH + maxAlt) * SCALE;
    const TICK = 0.055; // tick half-length in scene units

    // Draw the two full-length axes
    const dimMat = new THREE.LineBasicMaterial({ color: 0x1e3a5a, transparent: true, opacity: 0.35 });
    distRingsGroup.add(new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([xDir.clone().multiplyScalar(-maxR), xDir.clone().multiplyScalar(maxR)]),
      dimMat.clone()
    ));
    distRingsGroup.add(new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([yDir.clone().multiplyScalar(-maxR), yDir.clone().multiplyScalar(maxR)]),
      dimMat.clone()
    ));

    // Ticks at each altitude interval on both axes, both directions
    [[xDir, yDir, true], [yDir, xDir, false]].forEach(([axDir, perpDir, addLabel]) => {
      for (const sign of [-1, 1]) {
        for (let alt = interval; alt <= maxAlt; alt += interval) {
          const d = (R_EARTH + alt) * SCALE;
          const center = axDir.clone().multiplyScalar(sign * d);
          const { color, opacity } = _distAltColor(alt, interval);
          const tMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
          distRingsGroup.add(new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([
              center.clone().addScaledVector(perpDir,  TICK),
              center.clone().addScaledVector(perpDir, -TICK)
            ]),
            tMat
          ));
          // Labels only on the positive xDir arm
          if (addLabel && sign === 1) {
            const lbl = document.createElement('div');
            lbl.className = 'dist-label';
            lbl.textContent = _distAltLabel(alt, interval);
            lbl._localPt = center.clone();
            labelContainer.appendChild(lbl);
          }
        }
      }
    });
  }

  earthGroup.add(distRingsGroup);
}

function disposeDistRings() {
  if (distRingsGroup) {
    distRingsGroup.traverse(obj => {
      if (obj.isLine) { obj.geometry.dispose(); obj.material.dispose(); }
    });
    earthGroup.remove(distRingsGroup);
    distRingsGroup = null;
  }
  const lc = document.getElementById('dist-labels');
  if (lc) lc.innerHTML = '';
}

function toggleDistRings() {
  showDistRings = !showDistRings;
  document.getElementById('btn-dist-rings').classList.toggle('active', showDistRings);
  document.getElementById('dist-ring-ctrl').style.display = showDistRings ? 'flex' : 'none';
  if (showDistRings) buildDistRings(); else disposeDistRings();
}

function setDistRingInterval(val) {
  distRingInterval = Math.max(100, parseInt(val) || 2000);
  if (showDistRings) buildDistRings();
}

function setDistRingStyle(style) {
  distRingStyle = style;
  document.getElementById('drs-rings').classList.toggle('active', style === 'rings');
  document.getElementById('drs-axes').classList.toggle('active', style === 'axes');
  if (showDistRings) buildDistRings();
}

// Per-frame: project each ring's anchor point to screen and move its label
function updateDistRingLabels() {
  if (!showDistRings) return;
  const labels = document.querySelectorAll('.dist-label');
  const w = window.innerWidth, h = window.innerHeight;
  labels.forEach(lbl => {
    if (!lbl._localPt) { lbl.style.display = 'none'; return; }
    const worldPt = earthGroup.localToWorld(lbl._localPt.clone());
    const ndc = worldPt.clone().project(camera);
    if (ndc.z >= 1) { lbl.style.display = 'none'; return; }
    lbl.style.display = 'block';
    lbl.style.left = ((ndc.x + 1) / 2 * w + 6) + 'px';
    lbl.style.top  = ((-ndc.y + 1) / 2 * h)     + 'px';
  });
}

// Parseur TLE complet — retourne éléments orbitaux + métadonnées ou null
function parseTLEFull(str) {
  const lines = str.trim().split('\n').map(l => l.trim()).filter(l => l.length > 0);
  let line0 = '', line1 = null, line2 = null;
  if (lines.length >= 3)       { line0 = lines[0]; line1 = lines[1]; line2 = lines[2]; }
  else if (lines.length === 2) { line1 = lines[0]; line2 = lines[1]; }
  else return null;
  if (!line2 || line2[0] !== '2') return null;
  try {
    const inc       = parseFloat(line2.substring(8,  16));
    const raan      = parseFloat(line2.substring(17, 25));
    const ecc       = parseFloat('0.' + line2.substring(26, 33).trim());
    const argp      = parseFloat(line2.substring(34, 42));
    const ma        = parseFloat(line2.substring(43, 51));
    const n_rev_day = parseFloat(line2.substring(52, 63));
    const revNum    = parseInt(line2.substring(63, 68).trim()) || 0;
    if ([inc, raan, ecc, argp, ma, n_rev_day].some(isNaN)) return null;
    if (ecc < 0 || ecc >= 1 || inc < 0 || inc > 180) return null;
    const n_rad_s = n_rev_day * 2 * Math.PI / 86400;
    const a = Math.cbrt(MU / (n_rad_s * n_rad_s));
    // Parse Line 1 metadata
    let satNum = '', classification = '', cospar = '', epoch = '', ndot = '', nddot = '', bstar = '', elsetNum = '';
    if (line1 && line1[0] === '1') {
      satNum         = line1.substring(2,  7).trim();
      classification = line1.substring(7,  8).trim();
      cospar         = line1.substring(9,  17).trim();
      epoch          = line1.substring(18, 32).trim();
      ndot           = line1.substring(33, 43).trim();
      nddot          = line1.substring(44, 52).trim();
      bstar          = line1.substring(53, 61).trim();
      elsetNum       = line1.substring(64, 68).trim();
    }
    // Decode epoch YYDDD.DDDDDDDD → human-readable + Unix timestamp
    let epochStr = epoch, epochMs = Date.now();
    if (epoch.length >= 5) {
      const yy   = parseInt(epoch.substring(0, 2));
      const year = yy >= 57 ? 1900 + yy : 2000 + yy;
      const doy  = parseFloat(epoch.substring(2));
      epochStr   = `${year} day ${doy.toFixed(4)}`;
      epochMs    = Date.UTC(year, 0, 1) + (doy - 1) * 86400000;
    }
    const name = line0 || (satNum ? `Object ${satNum}` : 'Unknown');
    return {
      a, e: ecc, i: inc, omega_big: raan, omega: argp, M0: ma,
      name, satNum, classification, cospar,
      epoch, epochStr, epochMs, ndot, nddot, bstar,
      n_rev_day: n_rev_day.toFixed(8), revNum, elsetNum,
      line1, line2,
      rawTLE: str.trim()
    };
  } catch(err) { return null; }
}

// Parseur TLE — retourne un objet d'éléments orbitaux ou null
function getTLEFromText(str) {
  const lines = str.trim().split('\n').map(l => l.trim()).filter(l => l.length > 0);
  let line2;
  if (lines.length >= 3)      line2 = lines[2];
  else if (lines.length === 2) line2 = lines[1];
  else return null;
  if (!line2 || line2[0] !== '2') return null;
  try {
    const inc       = parseFloat(line2.substring(8,  16));
    const raan      = parseFloat(line2.substring(17, 25));
    const ecc       = parseFloat('0.' + line2.substring(26, 33).trim());
    const argp      = parseFloat(line2.substring(34, 42));
    const ma        = parseFloat(line2.substring(43, 51));
    const n_rev_day = parseFloat(line2.substring(52, 63));
    if ([inc,raan,ecc,argp,ma,n_rev_day].some(isNaN)) return null;
    if (ecc < 0 || ecc >= 1 || inc < 0 || inc > 180)  return null;
    const n_rad_s = n_rev_day * 2 * Math.PI / 86400;
    const a = Math.cbrt(MU / (n_rad_s * n_rad_s));
    return { a, e: ecc, i: inc, omega_big: raan, omega: argp, M0: ma };
  } catch(err) { return null; }
}

// Calcul du transfert de Hohmann entre deux orbites circulaires
function computeHohmann(r1_km, r2_km) {
  const a_t  = (r1_km + r2_km) / 2;
  const dv1  = Math.sqrt(MU / r1_km) * (Math.sqrt(2 * r2_km / (r1_km + r2_km)) - 1);
  const dv2  = Math.sqrt(MU / r2_km) * (1 - Math.sqrt(2 * r1_km / (r1_km + r2_km)));
  return { a_t, dv1: Math.abs(dv1), dv2: Math.abs(dv2), dv_total: Math.abs(dv1) + Math.abs(dv2) };
}

// Bi-elliptic transfer: r1 (departure) → r2int (intermediate apoapsis, r2int > r3 > r1)
// → r3 (arrival) using 3 burns via vis-viva.
// Burn 1 (prograde at r1): into ellipse 1 (perigee=r1, apogee=r2int)
// Burn 2 (prograde at r2int): into ellipse 2 (apogee=r2int, perigee=r3)
// Burn 3 (retrograde at r3): circularize at r3
function computeBiElliptic(r1, r2int, r3) {
  const a1 = (r1 + r2int) / 2;
  const a2 = (r2int + r3) / 2;
  const e1 = (r2int - r1) / (r2int + r1);
  const e2 = (r2int - r3) / (r2int + r3);
  const v_c1      = Math.sqrt(MU / r1);
  const v1_A      = visViva(r1,    a1);  // ellipse 1 at perigee r1
  const v1_B_pre  = visViva(r2int, a1);  // ellipse 1 at apogee r2int
  const v1_B_post = visViva(r2int, a2);  // ellipse 2 at apogee r2int
  const v2_C_pre  = visViva(r3,    a2);  // ellipse 2 at perigee r3
  const v_c3      = Math.sqrt(MU / r3);
  const dv1 = v1_A - v_c1;              // prograde (> 0)
  const dv2 = v1_B_post - v1_B_pre;    // prograde (> 0, a2 > a1)
  const dv3 = v_c3 - v2_C_pre;         // retrograde (< 0)
  const dv_total = Math.abs(dv1) + Math.abs(dv2) + Math.abs(dv3);
  const T1 = 2 * Math.PI * Math.sqrt(Math.pow(a1, 3) / MU);
  const T2 = 2 * Math.PI * Math.sqrt(Math.pow(a2, 3) / MU);
  const T3 = 2 * Math.PI * Math.sqrt(Math.pow(r3,  3) / MU);
  return { a1, e1, a2, e2, dv1, dv2, dv3, dv_total, T1, T2, T3,
           v_c1, v1_A, v1_B_pre, v1_B_post, v2_C_pre, v_c3 };
}

function buildOrbit() {
  const { a, e, i, omega, M0 } = orbitalElements;
  const ob = effectiveRaan(); // RAAN effectif (inclut dérive J2/SSO)

  // Nettoyage des objets précédents
  if (orbitLine) earthGroup.remove(orbitLine);
  if (perigeeMarker) earthGroup.remove(perigeeMarker);
  if (apogeeMarker) earthGroup.remove(apogeeMarker);
  if (ascendingNodeMarker) earthGroup.remove(ascendingNodeMarker);
  if (annotationGroup) earthGroup.remove(annotationGroup);
  if (eclipseSegmentLine) { earthGroup.remove(eclipseSegmentLine); eclipseSegmentLine = null; }
  if (hohmannOrbitLine)   { earthGroup.remove(hohmannOrbitLine);   hohmannOrbitLine   = null;
    document.getElementById('btn-hohmann').classList.remove('active'); }

  annotationGroup = new THREE.Group();

  // Tracé de l'orbite (256 points)
  const points = [];
  const N = 256;
  for (let j = 0; j <= N; j++) {
    const M = (j / N) * 2 * Math.PI;
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
    points.push(orbitalTo3D(r, nu, i, ob, omega));
  }

  const orbitGeo = new THREE.BufferGeometry().setFromPoints(points);
  orbitLine = new THREE.Line(orbitGeo, orbitMaterial.clone());
  earthGroup.add(orbitLine);

  // Marqueurs périgée (ν=0), apogée (ν=π), nœud ascendant
  const rPerigee = a * (1 - e);
  const perigeePos = orbitalTo3D(rPerigee, 0, i, ob, omega);
  const markerGeo = new THREE.SphereGeometry(0.06, 16, 16);

  perigeeMarker = new THREE.Mesh(markerGeo, new THREE.MeshBasicMaterial({ color: 0x00e5a0 }));
  perigeeMarker.position.copy(perigeePos);
  earthGroup.add(perigeeMarker);

  const rApogee = a * (1 + e);
  const apogeePos = orbitalTo3D(rApogee, Math.PI, i, ob, omega);
  apogeeMarker = new THREE.Mesh(markerGeo.clone(), new THREE.MeshBasicMaterial({ color: 0xff6b3c }));
  apogeeMarker.position.copy(apogeePos);
  earthGroup.add(apogeeMarker);

  const nuAN = -deg2rad(omega);
  const rAN = a * (1 - e * e) / (1 + e * Math.cos(nuAN));
  const anPos = orbitalTo3D(rAN, nuAN, i, ob, omega);
  ascendingNodeMarker = new THREE.Mesh(markerGeo.clone(), new THREE.MeshBasicMaterial({ color: 0xffdd57 }));
  ascendingNodeMarker.position.copy(anPos);
  earthGroup.add(ascendingNodeMarker);

  buildAnnotations();
  earthGroup.add(annotationGroup);

  // Calcul et affichage des valeurs dérivées
  const d = computeDerived(orbitalElements);
  Object.assign(derivedValues, d);
  updateDerivedPanel();
  updateFormulasPanel(rPerigee);
  updatePanelOrbitCard();

  // Segment d'éclipse si soleil actif
  if (showSun) buildEclipseSegment();
  if (showDistRings) buildDistRings(); // keep rings in sync with orbital plane

  // Apply current visibility state (SpaceBook/TLE multi-orbit mode hides main orbit)
  _setMainOrbitVisible(!_mainOrbitHidden);
}

function buildAnnotations() {
  if (!highlightedElement) return;

  const { a, e, i: inc, omega } = orbitalElements;
  const ob = effectiveRaan(); // toujours le RAAN effectif
  const lineMat = new THREE.LineBasicMaterial({ color: 0x00e5a0, transparent: true, opacity: 0.6 });
  const dashMat = new THREE.LineDashedMaterial({ color: 0x00e5a0, transparent: true, opacity: 0.4, dashSize: 0.1, gapSize: 0.05 });

  if (highlightedElement === 'a') {
    const rP = a * (1 - e);
    const rA = a * (1 + e);
    const p1 = orbitalTo3D(rP, 0, inc, ob, omega);
    const p2 = orbitalTo3D(rA, Math.PI, inc, ob, omega);
    const geo = new THREE.BufferGeometry().setFromPoints([p1, new THREE.Vector3(0,0,0), p2]);
    annotationGroup.add(new THREE.Line(geo, lineMat));
  }

  if (highlightedElement === 'i') {
    const arcPts = [];
    const arcN = 40;
    const arcR = Math.min(a * SCALE * 0.3, 3);
    for (let j = 0; j <= arcN; j++) {
      const angle = (j / arcN) * deg2rad(inc);
      arcPts.push(new THREE.Vector3(0, arcR * Math.sin(angle), arcR * Math.cos(angle)));
    }
    annotationGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(arcPts), lineMat));
  }

  if (highlightedElement === 'omega_big') {
    const arcPts = [];
    const arcN = 40;
    const arcR = earthRadius * 1.5;
    for (let j = 0; j <= arcN; j++) {
      const angle = (j / arcN) * deg2rad(ob);
      arcPts.push(new THREE.Vector3(arcR * Math.cos(angle), 0, -arcR * Math.sin(angle)));
    }
    annotationGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(arcPts), lineMat));
    const vDir = [new THREE.Vector3(0,0,0), new THREE.Vector3(arcR * 1.3, 0, 0)];
    const vLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(vDir), dashMat);
    vLine.computeLineDistances();
    annotationGroup.add(vLine);
  }

  if (highlightedElement === 'omega') {
    const nuAN = -deg2rad(omega);
    const arcN = 40;
    const arcR = a * (1 - e * e) / (1 + e * 0.5) * 0.4;
    const pts = [];
    for (let j = 0; j <= arcN; j++) {
      const nu = nuAN + (j / arcN) * deg2rad(omega);
      pts.push(orbitalTo3D(arcR, nu, inc, ob, omega));
    }
    annotationGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat));
  }

  if (highlightedElement === 'e') {
    const c = a * e * SCALE;
    if (c > 0.01) {
      const center = orbitalTo3D(a * e, 0, inc, ob, omega);
      annotationGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0,0,0), center]), lineMat));
    }
  }
}

// Satellite
function createSatellite() {
  const satGroup = new THREE.Group();

  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.08, 0.08),
    new THREE.MeshPhongMaterial({ color: 0xcccccc, emissive: 0x222222 })
  );
  satGroup.add(body);

  // Solar panels
  const panelGeo = new THREE.BoxGeometry(0.22, 0.01, 0.08);
  const panelMat = new THREE.MeshPhongMaterial({ color: 0x1a3a6a, emissive: 0x0a1a3a });
  const p1 = new THREE.Mesh(panelGeo, panelMat);
  p1.position.x = 0.15;
  satGroup.add(p1);
  const p2 = new THREE.Mesh(panelGeo, panelMat);
  p2.position.x = -0.15;
  satGroup.add(p2);

  // Glow
  const glowGeo = new THREE.SphereGeometry(0.12, 16, 16);
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x3c8aff, transparent: true, opacity: 0.15 });
  satGroup.add(new THREE.Mesh(glowGeo, glowMat));

  earthGroup.add(satGroup);
  return satGroup;
}

satelliteMesh = createSatellite();

// Axes helper
axesGroup = new THREE.Group();
function buildAxes() {
  while (axesGroup.children.length) axesGroup.remove(axesGroup.children[0]);
  const len = 6;
  const xMat = new THREE.LineBasicMaterial({ color: 0xff4444 });
  const yMat = new THREE.LineBasicMaterial({ color: 0x44ff44 });
  const zMat = new THREE.LineBasicMaterial({ color: 0x4444ff });

  axesGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0,0,0), new THREE.Vector3(len,0,0)]), xMat));
  axesGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0,0,0), new THREE.Vector3(0,len,0)]), yMat));
  axesGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0,0,0), new THREE.Vector3(0,0,len)]), zMat));
  axesGroup.visible = showAxesFlag;
  scene.add(axesGroup);
}
buildAxes();

// Equatorial plane
equatorPlane = new THREE.Mesh(
  new THREE.RingGeometry(earthRadius * 1.01, 40000 * SCALE, 128),
  new THREE.MeshBasicMaterial({ color: 0x3c8aff, transparent: true, opacity: 0.07, side: THREE.DoubleSide })
);
equatorPlane.rotation.x = -Math.PI / 2;
equatorPlane.visible = showEquatorFlag;
earthGroup.add(equatorPlane);

// ============= CAMERA CONTROLS (quaternion trackball — no pole lock) =============
let isDragging = false;
let prevMouse = { x: 0, y: 0 };
let spherical = { theta: 0.8, phi: 1.0, r: 18 }; // kept for zoom/slider compat
let invertDrag = false;

// Quaternion trackball state
let _camQuat = new THREE.Quaternion();
let _camDist = spherical.r;

// Initialise quaternion from current spherical angles
(function _initCamQuat() {
  const px = _camDist * Math.sin(spherical.phi) * Math.cos(spherical.theta);
  const py = _camDist * Math.cos(spherical.phi);
  const pz = _camDist * Math.sin(spherical.phi) * Math.sin(spherical.theta);
  // Build a temporary camera at that position looking at origin
  const tmp = new THREE.PerspectiveCamera();
  tmp.position.set(px, py, pz);
  tmp.up.set(0, 1, 0);
  tmp.lookAt(new THREE.Vector3(0, 0, 0));
  _camQuat.copy(tmp.quaternion);
})();

function toggleInvertDrag() {
  invertDrag = !invertDrag;
  const btn = document.getElementById('btn-invert-drag');
  if (btn) btn.classList.toggle('active', invertDrag);
}


function updateCamera() {
  // Camera lives at (0,0,_camDist) in its own local space → rotated by _camQuat
  camera.position.set(0, 0, _camDist).applyQuaternion(_camQuat);
  camera.quaternion.copy(_camQuat);
  spherical.r = _camDist; // keep compat
}
_updateCameraZoomRange(); // set _minR/_maxR before any wheel events
updateCamera();

renderer.domElement.addEventListener('pointerdown', (ev) => {
  isDragging = true;
  prevMouse = { x: ev.clientX, y: ev.clientY };
});
window.addEventListener('pointerup', () => isDragging = false);
window.addEventListener('pointermove', (ev) => {
  if (!isDragging) return;
  const dx = ev.clientX - prevMouse.x;
  const dy = ev.clientY - prevMouse.y;
  const flip = invertDrag ? -1 : 1;
  const speed = 0.005;

  // Horizontal drag → rotate around world Y (azimuth, like before)
  const qH = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0), -flip * dx * speed);

  // Vertical drag → rotate around camera's current right axis (no pole lock)
  const rightAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(_camQuat);
  const qV = new THREE.Quaternion().setFromAxisAngle(rightAxis, -flip * dy * speed);

  // Apply in world space: horizontal first, then vertical
  _camQuat.premultiply(qV).premultiply(qH);

  prevMouse = { x: ev.clientX, y: ev.clientY };
  updateCamera();
});
renderer.domElement.addEventListener('wheel', (ev) => {
  const maxR = renderer.domElement._maxR || 5000;
  const minR = renderer.domElement._minR || (R_EARTH + 1) * SCALE;
  // Scale scroll speed proportionally to current distance for smooth zoom at all levels
  const factor = heliocentricMode && sunScaled ? 2.0
               : heliocentricMode ? 0.1
               : _camDist * 0.002;  // proportional: feels natural from space down to surface
  _camDist = Math.max(minR, Math.min(maxR, _camDist + ev.deltaY * factor));
  spherical.r = _camDist;
  updateCamera();
}, { passive: true });

// ============= UI INTERACTIONS =============

// Sliders (only the main orbital element sliders — exclude compare, hohmann, gt-orbits)
document.querySelectorAll('input[type="range"]').forEach(slider => {
  if (!slider.id.startsWith('slider-') || slider.id.startsWith('slider2-')) return;
  slider.addEventListener('pointerdown', () => _pushUndo());
  slider.addEventListener('input', () => {
    const key = slider.id.replace('slider-', '');
    const val = parseFloat(slider.value);
    orbitalElements[key] = val;
    // Reset J2/SSO drift when orbit changes manually
    j2RaanOffset = 0.0;
    trailCount = 0; _trailGeo.setDrawRange(0, 0);
    // M0 slider: reset animTime so satellite is placed exactly at the chosen M0
    if (key === 'M0') animTime = 0;
    // When a changes: re-clamp e so perigee stays above Earth
    if (key === 'a') _updateEccLimit();
    updateDisplayValues();
    // Restore main orbit if SpaceBook/TLE orbits were hiding it
    if (_spbOrbitLines.size > 0 || _mainOrbitHidden) {
      _spbClearAllOrbits(); // also calls _setMainOrbitVisible(true) via clear
    }
    buildOrbit();
    // When user moves slider, switch to custom and clear TLE badge
    setActivePreset('CUSTOM');
    clearTLEBadge();
  });
});

// Compute max eccentricity so perigee stays 10 km above Earth surface
function _maxEcc(a_km) {
  return Math.max(0, (a_km - R_EARTH - 10) / a_km);
}

// Update e slider max and clamp current e if needed (both main panel and GT panel)
function _updateEccLimit() {
  const eMax = _maxEcc(orbitalElements.a);

  // Main slider
  const sl = document.getElementById('slider-e');
  const slMax = document.querySelector('.slider-row .slider-max');
  if (sl) {
    sl.max = eMax.toFixed(3);
    if (slMax) slMax.textContent = eMax.toFixed(3);
  }
  // GT panel slider
  const slGt = document.getElementById('gt-slider-e');
  if (slGt) slGt.max = eMax.toFixed(3);

  // Clamp current e if it exceeds new max
  if (orbitalElements.e > eMax) {
    orbitalElements.e = eMax;
    if (sl) sl.value = eMax;
    if (slGt) slGt.value = eMax;
  }

  // Update ELEM_LIMITS so keyboard editing is also constrained
  if (typeof ELEM_LIMITS !== 'undefined' && ELEM_LIMITS.e) {
    ELEM_LIMITS.e.max = eMax;
  }
}

function updateDisplayValues() {
  document.getElementById('val-a').textContent = Math.round(orbitalElements.a);
  const hEl = document.getElementById('val-h');
  if (hEl) hEl.textContent = Math.round(orbitalElements.a - R_EARTH);
  document.getElementById('val-e').textContent = orbitalElements.e.toFixed(3);
  document.getElementById('val-i').textContent = orbitalElements.i.toFixed(1);
  document.getElementById('val-omega_big').textContent =
    (j2Enabled || ssoSimActive) ? effectiveRaan().toFixed(1) + '°*' : orbitalElements.omega_big.toFixed(1);
  document.getElementById('val-omega').textContent = orbitalElements.omega.toFixed(1);
  // val-M0 shows the CURRENT mean anomaly (live), computed from epoch M₀ + elapsed time
  {
    const _T = 2 * Math.PI * Math.sqrt(Math.pow(orbitalElements.a, 3) / MU);
    const _M = ((deg2rad(orbitalElements.M0) + (animTime / _T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    document.getElementById('val-M0').textContent = (_M * 180 / Math.PI).toFixed(1);
  }
  // Keep GT panel in sync if it's open
  if (groundTrackOpen) _gtSyncFromMain();
}

// Inline keyboard editing for orbital element values
const ELEM_LIMITS = {
  a:         { min: 6578,  max: 48164, step: 10,    decimals: 0 },
  h:         { min: 200,   max: 41786, step: 10,    decimals: 0 },
  e:         { min: 0,     max: 0.85,  step: 0.001, decimals: 3 },
  i:         { min: 0,     max: 180,   step: 0.1,   decimals: 1 },
  omega_big: { min: 0,     max: 360,   step: 0.5,   decimals: 1 },
  omega:     { min: 0,     max: 360,   step: 0.5,   decimals: 1 },
  M0:        { min: 0,     max: 360,   step: 0.5,   decimals: 1 },
};

function startEditElem(key, containerEl) {
  // Don't open two at once
  if (containerEl.querySelector('input')) return;
  const lim = ELEM_LIMITS[key];
  const current = key === 'h' ? Math.round(orbitalElements.a - R_EARTH) : orbitalElements[key];

  // Hide text spans
  Array.from(containerEl.children).forEach(c => c.style.visibility = 'hidden');

  const inp = document.createElement('input');
  inp.type = 'number';
  inp.className = 'elem-input';
  inp.min = lim.min; inp.max = lim.max; inp.step = lim.step;
  inp.value = lim.decimals === 0 ? Math.round(current) : current.toFixed(lim.decimals);
  containerEl.appendChild(inp);
  inp.focus();
  inp.select();

  function commit() {
    let v = parseFloat(inp.value);
    if (isNaN(v)) { cancel(); return; }
    v = Math.max(lim.min, Math.min(lim.max, v));
    if (key === 'h') {
      orbitalElements.a = R_EARTH + v;
    } else {
      orbitalElements[key] = v;
    }
    cleanup();
    updateSliders();
    updateDisplayValues();
    j2RaanOffset = 0;
    clearTLEBadge();
    buildOrbit();
  }
  function cancel() { cleanup(); }
  function cleanup() {
    inp.remove();
    Array.from(containerEl.children).forEach(c => c.style.visibility = '');
  }

  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    e.stopPropagation();
  });
  inp.addEventListener('blur', commit);
  // Prevent the drag-to-change pointer handlers from firing while typing
  inp.addEventListener('pointerdown', e => e.stopPropagation());
}

function updateSliders() {
  _updateEccLimit(); // always re-apply e constraint based on current a
  document.getElementById('slider-a').value = orbitalElements.a;
  document.getElementById('slider-e').value = orbitalElements.e;
  document.getElementById('slider-i').value = orbitalElements.i;
  document.getElementById('slider-omega_big').value = orbitalElements.omega_big;
  document.getElementById('slider-omega').value = orbitalElements.omega;
  document.getElementById('slider-M0').value = orbitalElements.M0;
}

// Orbit presets
document.querySelectorAll('.orbit-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const type = btn.dataset.orbit;
    setActivePreset(type);
    clearTLEBadge();
    if (orbitPresets[type]) {
      Object.assign(orbitalElements, orbitPresets[type]);
      j2RaanOffset = 0.0;
      trailCount = 0; _trailGeo.setDrawRange(0, 0);
      updateSliders();
      updateDisplayValues();
      buildOrbit();
    }
  });
});

function setActivePreset(type) {
  currentPreset = type;
  document.querySelectorAll('.orbit-btn').forEach(b => b.classList.toggle('active', b.dataset.orbit === type));
}

// Highlight element buttons
document.querySelectorAll('.highlight-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const elem = btn.dataset.elem;
    if (highlightedElement === elem) {
      highlightedElement = null;
      btn.classList.remove('active');
    } else {
      highlightedElement = elem;
      document.querySelectorAll('.highlight-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    }
    // Highlight in panel
    document.querySelectorAll('.element-group').forEach(g => g.classList.remove('highlighted'));
    if (highlightedElement) {
      const group = document.getElementById('group-' + highlightedElement);
      if (group) group.classList.add('highlighted');
    }
    // Update orbit color
    if (orbitLine) {
      orbitLine.material.color.set(highlightedElement ? 0x00e5a0 : 0x3c8aff);
      orbitLine.material.opacity = highlightedElement ? 0.9 : 0.7;
    }
    buildOrbit();
  });
});

// Panel element group click -> highlight
document.querySelectorAll('.element-group').forEach(group => {
  group.addEventListener('click', (ev) => {
    if (ev.target.tagName === 'INPUT') return;
    const elem = group.dataset.elem;
    // Toggle same as highlight buttons
    const btn = document.querySelector(`.highlight-btn[data-elem="${elem}"]`);
    if (btn) btn.click();
  });
});

// Toggle functions
function toggleAnimate() {
  animating = !animating;
  document.getElementById('btn-animate').classList.toggle('active', animating);
  document.getElementById('btn-animate').textContent = animating ? '▶ Animate' : '❚❚ Paused';
}

function toggleAxes() {
  showAxesFlag = !showAxesFlag;
  axesGroup.visible = showAxesFlag;
  document.getElementById('btn-axes').classList.toggle('active', showAxesFlag);
}

function toggleEquator() {
  showEquatorFlag = !showEquatorFlag;
  equatorPlane.visible = showEquatorFlag;
  document.getElementById('btn-equator').classList.toggle('active', showEquatorFlag);
}

function toggleLabels() {
  showLabelsFlag = !showLabelsFlag;
  document.getElementById('btn-labels').classList.toggle('active', showLabelsFlag);
}

function togglePanel() {
  document.getElementById('sidePanel').classList.toggle('collapsed');
}

function showHelp() {
  document.getElementById('helpOverlay').classList.add('visible');
}
function hideHelp() {
  document.getElementById('helpOverlay').classList.remove('visible');
}

// ============= 2D LABEL PROJECTION =============
function projectToScreen(pos3d) {
  const v = pos3d.clone().project(camera);
  return {
    x: (v.x * 0.5 + 0.5) * window.innerWidth,
    y: (-v.y * 0.5 + 0.5) * window.innerHeight,
    behind: v.z > 1
  };
}

function updateLabels() {
  const e = orbitalElements.e;
  const isCircular = e < 0.01; // perigee/apogee labels are misleading on near-circular orbits

  const labelDefs = [
    { id: 'label-perigee',   obj: perigeeMarker,        skip: isCircular },
    { id: 'label-apogee',    obj: apogeeMarker,          skip: isCircular },
    { id: 'label-ascending', obj: ascendingNodeMarker,   skip: false      },
  ];

  const _wp = new THREE.Vector3();
  // First pass — compute raw screen positions
  const slots = labelDefs.map(({ id, obj, skip }) => {
    const el = document.getElementById(id);
    if (!obj || !showLabelsFlag || skip) { el.classList.remove('visible'); return null; }
    obj.getWorldPosition(_wp);
    const s = projectToScreen(_wp);
    if (s.behind) { el.classList.remove('visible'); return null; }
    return { id, x: s.x, y: s.y };
  });

  // Second pass — push overlapping labels apart (simple 1-iteration repulsion)
  const MIN_GAP = 68; // px
  for (let a = 0; a < slots.length; a++) {
    for (let b = a + 1; b < slots.length; b++) {
      if (!slots[a] || !slots[b]) continue;
      const dx = slots[b].x - slots[a].x;
      const dy = slots[b].y - slots[a].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < MIN_GAP) {
        if (dist < 0.5) {
          // Exactly co-located — push vertically
          slots[a].y -= MIN_GAP / 2;
          slots[b].y += MIN_GAP / 2;
        } else {
          const push = (MIN_GAP - dist) / 2;
          slots[a].x -= (dx / dist) * push;  slots[a].y -= (dy / dist) * push;
          slots[b].x += (dx / dist) * push;  slots[b].y += (dy / dist) * push;
        }
      }
    }
  }

  // Third pass — apply positions
  slots.forEach(slot => {
    if (!slot) return;
    const el = document.getElementById(slot.id);
    el.style.left = (slot.x + 10) + 'px';
    el.style.top  = (slot.y - 10) + 'px';
    el.classList.add('visible');
  });

  // Orbit B label
  const sat2Label = document.getElementById('label-sat2');
  if (showCompare && showLabelsFlag && satelliteMesh2) {
    satelliteMesh2.getWorldPosition(_wp);
    const s = projectToScreen(_wp);
    if (!s.behind) {
      sat2Label.style.left = (s.x + 10) + 'px';
      sat2Label.style.top = (s.y - 10) + 'px';
      sat2Label.classList.add('visible');
    } else sat2Label.classList.remove('visible');
  } else sat2Label.classList.remove('visible');

  // Sun label (sunMesh is in scene, not earthGroup — .position is world pos)
  const sunLabel = document.getElementById('label-sun');
  if (showSun && showLabelsFlag && sunMesh) {
    const s = projectToScreen(sunMesh.position);
    if (!s.behind) {
      sunLabel.style.left = (s.x + 10) + 'px';
      sunLabel.style.top = (s.y - 10) + 'px';
      sunLabel.classList.add('visible');
    } else sunLabel.classList.remove('visible');
  } else sunLabel.classList.remove('visible');

  // Earth label (local pos → world via earthGroup)
  const earthLabel = document.getElementById('label-earth');
  if (showLabelsFlag) {
    const localEarth = new THREE.Vector3(0, -earthRadius - 0.15, 0);
    earthGroup.localToWorld(localEarth);
    const s = projectToScreen(localEarth);
    if (!s.behind) {
      earthLabel.style.left = (s.x - 15) + 'px';
      earthLabel.style.top = (s.y + 5) + 'px';
      earthLabel.classList.add('visible');
    } else earthLabel.classList.remove('visible');
  } else earthLabel.classList.remove('visible');

}

// ============= SATELLITE TRAIL =============
const MAX_TRAIL_POINTS = 5000;
let trailCount = 0;
const _trailPos = new Float32Array(MAX_TRAIL_POINTS * 3);
const _trailGeo = new THREE.BufferGeometry();
_trailGeo.setAttribute('position', new THREE.BufferAttribute(_trailPos, 3));
_trailGeo.setDrawRange(0, 0);
const trailMat = new THREE.LineBasicMaterial({ color: 0x3c8aff, transparent: true, opacity: 0.3 });
const trailLine = new THREE.Line(_trailGeo, trailMat);
earthGroup.add(trailLine);

// ============= DERIVED VALUES + FORMULAS PANELS =============

function toggleSection(id) {
  const body = document.getElementById('section-' + id);
  const caret = document.getElementById('caret-' + id);
  const collapsed = body.classList.toggle('collapsed');
  caret.classList.toggle('collapsed', collapsed);
}

function updateOrbitRegimeBadge() {
  const el = document.getElementById('dv-regime');
  if (!el) return;
  const { e } = orbitalElements;
  const h_p = derivedValues.h_p, h_a = derivedValues.h_a;
  const h_mean = (h_p + h_a) / 2;
  let name, color;
  if (e > 0.25 || (h_p < 2000 && h_a > 10000)) {
    name = 'HEO'; color = '#c07fff';
  } else if (h_mean < 2000) {
    name = 'LEO'; color = '#3c8aff';
  } else if (h_mean < 35200) {
    name = 'MEO'; color = '#00e5a0';
  } else if (h_mean < 36400) {
    name = 'GEO'; color = '#ffdd57';
  } else {
    name = 'GEO+'; color = '#ff8800';
  }
  el.textContent = name;
  el.style.color = color;
  el.style.background = color + '22';
  el.style.border = '1px solid ' + color + '55';
}

// ── Panel orbit info card ─────────────────────────────────────────────
function updatePanelOrbitCard() {
  const el = orbitalElements;
  const hp  = (el.a * (1 - el.e) - R_EARTH).toFixed(0);
  const ha  = (el.a * (1 + el.e) - R_EARTH).toFixed(0);
  const T   = (2 * Math.PI * Math.sqrt(Math.pow(el.a, 3) / MU) / 60).toFixed(1);
  // Name: use TLE name if available, else active preset + altitude
  let name, meta;
  if (currentTLEData) {
    name = '🛰 ' + currentTLEData.name;
    const cospar = currentTLEData.cospar || '—';
    const norad  = currentTLEData.satNum || '—';
    meta = `NORAD ${norad}  ·  COSPAR ${cospar}`;
  } else {
    const preset = document.querySelector('.orbit-btn.active')?.dataset?.orbit || 'Libre';
    const hpKm = Math.round(hp), haKm = Math.round(ha);
    name = preset + (hpKm === haKm ? ` — ${hpKm} km` : ` — ${hpKm}–${haKm} km`);
    meta = 'Aucun TLE chargé';
  }
  const pocName = document.getElementById('poc-name');
  const pocMeta = document.getElementById('poc-meta');
  if (pocName) pocName.textContent = name;
  if (pocMeta) pocMeta.textContent = meta;
  const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  set('poc-T',    T + ' min');
  set('poc-i',    el.i.toFixed(2) + '°');
  set('poc-hp',   hp + ' km');
  set('poc-ha',   ha + ' km');
  set('poc-e',    el.e.toFixed(5));
  set('poc-raan', effectiveRaan().toFixed(2) + '°');
  // Enable/disable "Tous les détails" button
  const btn = document.getElementById('poc-btn');
  if (btn) btn.disabled = !currentTLEData;
}

function updateDerivedPanel() {
  const d = derivedValues;
  // Period: format as h min s if >= 3600s, else min s
  let Tstr;
  if (d.T >= 3600) {
    const h = Math.floor(d.T / 3600);
    const m = Math.floor((d.T % 3600) / 60);
    Tstr = h + 'h ' + m + 'm';
  } else {
    const m = Math.floor(d.T / 60);
    const s = Math.round(d.T % 60);
    Tstr = m + 'min ' + s + 's';
  }
  document.getElementById('dv-T').textContent = Tstr;
  document.getElementById('dv-hp').textContent = Math.round(d.h_p);
  document.getElementById('dv-ha').textContent = Math.round(d.h_a);
  document.getElementById('dv-vp').textContent = d.v_p.toFixed(3);
  document.getElementById('dv-va').textContent = d.v_a.toFixed(3);
  document.getElementById('dv-energy').textContent = d.energy.toFixed(1);
  updateOrbitRegimeBadge();
}

function updateFormulasPanel(rPerigee_km) {
  const { a, e } = orbitalElements;
  const T_s = derivedValues.T;
  const T_min = (T_s / 60).toFixed(2);

  // Kepler's 3rd law
  document.getElementById('fml-kepler-val').textContent =
    'T = 2π √(' + Math.round(a) + '³ / μ) = ' + T_min + ' min';

  // Vis-viva at perigee
  const r_p = a * (1 - e);
  const vp = computeCurrentSpeed(r_p, a);
  document.getElementById('fml-visviva-val').textContent =
    'v_p = √(μ(2/' + Math.round(r_p) + ' − 1/' + Math.round(a) + ')) = ' + vp.toFixed(3) + ' km/s';

  // Specific energy
  const eps = -MU / (2 * a);
  document.getElementById('fml-energy-val').textContent =
    'ε = −μ / (2 × ' + Math.round(a) + ') = ' + eps.toFixed(1) + ' km²/s²';
}

// ============= SUN + ECLIPSE =============

function createSunObjects() {
  // Sun sphere (radius set by current scale mode)
  const sunR = sunScaled ? SUN_RADIUS_SCALED : SUN_RADIUS_SCHEMATIC;
  const sunGeo = new THREE.SphereGeometry(sunR, 32, 32);
  const sunMat = new THREE.MeshBasicMaterial({ color: 0xffee88 });
  sunMesh = new THREE.Mesh(sunGeo, sunMat);
  scene.add(sunMesh);

  // Sun point light
  sunPointLight = new THREE.PointLight(0xfff5cc, 0.8, 100);
  scene.add(sunPointLight);

  // Dashed line from Earth to Sun
  const linePts = [new THREE.Vector3(0,0,0), new THREE.Vector3(1,0,0)]; // placeholder
  const lineGeo = new THREE.BufferGeometry().setFromPoints(linePts);
  sunDirLine = new THREE.LineSegments(lineGeo,
    new THREE.LineDashedMaterial({ color: 0xffee88, transparent: true, opacity: 0.25, dashSize: 0.4, gapSize: 0.3 })
  );
  scene.add(sunDirLine);

  updateSunPosition();
}

function destroySunObjects() {
  if (sunMesh) { scene.remove(sunMesh); sunMesh = null; }
  if (sunPointLight) { scene.remove(sunPointLight); sunPointLight = null; }
  if (sunDirLine) { scene.remove(sunDirLine); sunDirLine = null; }
  if (eclipseSegmentLine) { earthGroup.remove(eclipseSegmentLine); eclipseSegmentLine = null; }
  // Restore Earth to origin and default light
  earthGroup.position.set(0, 0, 0);
  sunLight.position.set(10, 5, 8);
}

function updateSunPosition() {
  if (!sunMesh) return;
  const dir = computeEclipticSunDir();
  const dist = currentSunDist();

  if (heliocentricMode) {
    // Sun fixed at origin; Earth orbits around it
    sunMesh.position.set(0, 0, 0);
    sunPointLight.position.set(0, 0, 0);
    sunLight.position.set(0, 0, 0);
    // Move earthGroup to opposite of sun direction
    earthGroup.position.copy(dir.clone().multiplyScalar(-dist));
    // Dashed line from Sun (origin) to Earth
    const ep = earthGroup.position;
    const pts = [new THREE.Vector3(0,0,0), ep.clone()];
    sunDirLine.geometry.setFromPoints(pts);
    sunDirLine.computeLineDistances();
  } else {
    // Geocentric: Earth at origin, Sun orbits
    earthGroup.position.set(0, 0, 0);
    const pos = dir.clone().multiplyScalar(dist);
    sunMesh.position.copy(pos);
    sunPointLight.position.copy(pos);
    sunLight.position.copy(pos);
    const pts = [new THREE.Vector3(0,0,0), pos.clone()];
    sunDirLine.geometry.setFromPoints(pts);
    sunDirLine.computeLineDistances();
  }
}

function buildEclipseSegment() {
  if (eclipseSegmentLine) { earthGroup.remove(eclipseSegmentLine); eclipseSegmentLine = null; }
  if (!showSun) return;

  const { a, e, i, omega, M0 } = orbitalElements;
  const ob = effectiveRaan();
  const sunDir = computeEclipticSunDir();
  const shadowPts = [];

  const N = 256;
  for (let j = 0; j <= N; j++) {
    const M = (j / N) * 2 * Math.PI;
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
    const pos = orbitalTo3D(r, nu, i, ob, omega);
    if (isSatelliteInEclipse(pos, sunDir)) {
      shadowPts.push(pos);
    } else {
      // Break the segment — add a sentinel gap
      if (shadowPts.length > 0) shadowPts.push(shadowPts[shadowPts.length - 1].clone());
    }
  }

  if (shadowPts.length > 1) {
    const geo = new THREE.BufferGeometry().setFromPoints(shadowPts);
    eclipseSegmentLine = new THREE.Line(geo,
      new THREE.LineBasicMaterial({ color: 0xff2244, transparent: true, opacity: 0.85, linewidth: 2 })
    );
    earthGroup.add(eclipseSegmentLine);
  }
}

function updateEclipseBadge(inShade) {
  const badge = document.getElementById('eclipse-badge');
  if (inShade) badge.classList.add('visible');
  else badge.classList.remove('visible');
}

function toggleEduBar() {
  const bar = document.getElementById('edu-bar');
  const btn = document.getElementById('btn-edu');
  if (!bar) return;
  const visible = bar.classList.toggle('visible');
  if (btn) btn.classList.toggle('active', visible);
}

function toggleSun() {
  showSun = !showSun;
  const btn = document.getElementById('btn-sun');
  if (showSun) {
    btn.classList.add('active');
    createSunObjects();
    buildEclipseSegment();
  } else {
    btn.classList.remove('active');
    // Also exit heliocentric if turning off the Sun
    if (heliocentricMode) {
      heliocentricMode = false;
      document.getElementById('btn-helio').classList.remove('active');
    }
    if (sunScaled) {
      sunScaled = false;
      document.getElementById('btn-sun-scale').classList.remove('active');
    }
    destroySunObjects();
    _updateCameraZoomRange();
    updateEclipseBadge(false);
  }
}

// ============= HELIOCENTRIC VIEW + SUN SCALE =============

function currentSunDist() {
  return sunScaled ? SUN_DIST_SCALED : SUN_DIST_SCHEMATIC;
}

function toggleSunScale() {
  sunScaled = !sunScaled;
  document.getElementById('btn-sun-scale').classList.toggle('active', sunScaled);
  // Auto-enable Sun
  if (!showSun) toggleSun();
  else rebuildSunMesh();
  // If in heliocentric, earthGroup distance changes too
  if (heliocentricMode) _applyHelioPositions();
  // Zoom camera appropriately
  _updateCameraZoomRange();
  buildEclipseSegment();
}

function rebuildSunMesh() {
  if (!sunMesh) return;
  const r = sunScaled ? SUN_RADIUS_SCALED : SUN_RADIUS_SCHEMATIC;
  sunMesh.geometry.dispose();
  sunMesh.geometry = new THREE.SphereGeometry(r, 32, 32);
  updateSunPosition();
}

function toggleHelioView() {
  heliocentricMode = !heliocentricMode;
  document.getElementById('btn-helio').classList.toggle('active', heliocentricMode);
  // Auto-enable Sun for visual context
  if (!showSun) toggleSun();
  _applyHelioPositions();
  _updateCameraZoomRange();
  // Reset camera to a good default distance
  _camDist = heliocentricMode ? (sunScaled ? 1200 : 50) : 18;
  spherical.r = _camDist;
  updateCamera();
}

function _applyHelioPositions() {
  // In heliocentric: Sun at origin, Earth orbits
  // In geocentric:   Earth at origin, Sun orbits
  if (!showSun) return;
  updateSunPosition(); // already handles both cases
}

function _updateCameraZoomRange() {
  // minR: just above Earth's surface (~1 km altitude); maxR: unlimited
  const minR = (R_EARTH + 1) * SCALE; // ≈ 2.552 scene units = 1 km altitude
  const maxR = heliocentricMode ? (sunScaled ? 50000 : 5000) : 5000;
  renderer.domElement._maxR = maxR;
  renderer.domElement._minR = minR;
}

// ============= USEFUL FORMULAS =============

// ── MiniTeX: minimal offline LaTeX-to-HTML renderer ────────────────────────
const MiniTeX = (() => {
  const G = {alpha:'α',beta:'β',gamma:'γ',delta:'δ',epsilon:'ε',varepsilon:'ε',
    zeta:'ζ',eta:'η',theta:'θ',iota:'ι',kappa:'κ',lambda:'λ',mu:'μ',nu:'ν',
    xi:'ξ',pi:'π',rho:'ρ',sigma:'σ',tau:'τ',upsilon:'υ',phi:'φ',varphi:'φ',
    chi:'χ',psi:'ψ',omega:'ω',Gamma:'Γ',Delta:'Δ',Theta:'Θ',Lambda:'Λ',
    Pi:'Π',Sigma:'Σ',Phi:'Φ',Psi:'Ψ',Omega:'Ω',odot:'☉'};
  const S = {cdot:'·',times:'×',pm:'±',mp:'∓',approx:'≈',neq:'≠',ne:'≠',
    leq:'≤',le:'≤',geq:'≥',ge:'≥',rightarrow:'→',to:'→',leftarrow:'←',
    Rightarrow:'⇒',infty:'∞',partial:'∂',propto:'∝',equiv:'≡',gg:'≫',ll:'≪',
    dots:'…',ldots:'…',cdots:'⋯',perp:'⊥',forall:'∀',exists:'∃',circ:'∘'};
  const OPS = new Set(['sin','cos','tan','arcsin','arccos','arctan','sec','csc','cot',
    'sinh','cosh','tanh','ln','log','exp','det','max','min','lim','sup','inf','mod']);
  function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  // Read one {group} or single token starting at position i
  function readArg(s, i) {
    while (i < s.length && s[i] === ' ') i++;
    if (i >= s.length) return {inner:'', end:i};
    if (s[i] === '{') {
      let d=0, j=i;
      while (j < s.length) {
        if (s[j]==='\\'){j+=2;continue;}
        if (s[j]==='{') d++;
        else if (s[j]==='}'){d--;if(d===0)return{inner:s.slice(i+1,j),end:j+1};}
        j++;
      }
      return {inner:s.slice(i+1), end:s.length};
    }
    if (s[i]==='\\'){
      let j=i+1;
      if (j<s.length && /[a-zA-Z]/.test(s[j])) while(j<s.length&&/[a-zA-Z]/.test(s[j]))j++;
      else j++;
      return {inner:s.slice(i,j), end:j};
    }
    return {inner:s[i], end:i+1};
  }

  function render(s) {
    if (!s) return '';
    let out='', i=0;
    while (i < s.length) {
      const c = s[i];
      if (c==='^') {
        i++; const a=readArg(s,i); i=a.end;
        out+=`<sup class="mtx-sup">${render(a.inner)}</sup>`;
      } else if (c==='_') {
        i++; const a=readArg(s,i); i=a.end;
        out+=`<sub class="mtx-sub">${render(a.inner)}</sub>`;
      } else if (c==='{') {
        const a=readArg(s,i); i=a.end;
        out+=render(a.inner);
      } else if (c==='}') {
        i++;
      } else if (c==='\\') {
        i++;
        let cmd='';
        if (i<s.length && /[a-zA-Z@]/.test(s[i])) {
          while(i<s.length&&/[a-zA-Z@]/.test(s[i])) cmd+=s[i++];
        } else if (i<s.length) { cmd=s[i++]; }
        if (cmd==='frac') {
          const num=readArg(s,i); i=num.end;
          const den=readArg(s,i); i=den.end;
          out+=`<span class="mtx-frac"><span class="mtx-num">${render(num.inner)}</span><span class="mtx-den">${render(den.inner)}</span></span>`;
        } else if (cmd==='sqrt') {
          let nth='';
          if (i<s.length&&s[i]==='['){let j=i+1;while(j<s.length&&s[j]!==']')j++;nth=s.slice(i+1,j);i=j+1;}
          const a=readArg(s,i); i=a.end;
          out+=nth
            ? `<span class="mtx-sqrt"><sup class="mtx-nthroot">${render(nth)}</sup><span class="mtx-sqrt-sym">√</span><span class="mtx-sqrt-body">${render(a.inner)}</span></span>`
            : `<span class="mtx-sqrt"><span class="mtx-sqrt-sym">√</span><span class="mtx-sqrt-body">${render(a.inner)}</span></span>`;
        } else if (cmd==='text'||cmd==='mathrm'||cmd==='mathbf'||cmd==='mathit') {
          const a=readArg(s,i); i=a.end;
          out+=`<span class="mtx-text">${esc(a.inner)}</span>`;
        } else if (cmd==='left') {
          const d=s[i]||''; i++;
          if(d==='(')out+='('; else if(d==='[')out+='['; else if(d==='|')out+='|';
        } else if (cmd==='right') {
          const d=s[i]||''; i++;
          if(d===')')out+=')'; else if(d===']')out+=']'; else if(d==='|')out+='|';
        } else if (cmd==='\\'||cmd==='newline') {
          out+='<br>';
        } else if (cmd==='quad')  { out+='&nbsp;&nbsp;'; }
          else if (cmd==='qquad') { out+='&nbsp;&nbsp;&nbsp;&nbsp;'; }
          else if (cmd===',')     { out+='&thinsp;'; }
          else if (cmd===';')     { out+='&ensp;'; }
          else if (cmd==='!')     { /* negative thin space */ }
          else if (cmd===' ')     { out+='&nbsp;'; }
          else if (cmd==='dot')   { const a=readArg(s,i);i=a.end; out+=render(a.inner)+'̇'; }
          else if (OPS.has(cmd))  { out+=`<span class="mtx-op">${esc(cmd)}</span>`; }
          else if (G[cmd])        { out+=G[cmd]; }
          else if (S[cmd]!==undefined) { out+=S[cmd]; }
          else                    { out+=`\\${esc(cmd)}`; }
      } else if (c==='&') { i++;
      } else if (c==='\n') { out+='<br>'; i++;
      } else if (c===' ') {
        out+=' '; while(i+1<s.length&&s[i+1]===' ')i++; i++;
      } else { out+=esc(c); i++; }
    }
    return out;
  }
  return { render };
})();
// ─────────────────────────────────────────────────────────────────────────────

const FORMULA_DATA = [
  {
    id: 'ref',
    label: 'Formulas',
    items: [
      {
        name: "Standard Gravitational Parameter",
        expr: "\\mu = GM_E = 398600.4418 \\text{ km}^3\\text{/s}^2",
        vars: [
          "G = 6.674\\times10^{-11} \\text{ m}^3 \\text{kg}^{-1}\\text{s}^{-2}",
          "M_E = 5.9722\\times10^{24} \\text{ kg}"
        ]
      },
      {
        name: "Kepler's Third Law",
        sub: "Orbital period from semi-major axis",
        expr: "T = 2\\pi\\sqrt{\\frac{a^3}{\\mu}}",
        vars: [
          "T : orbital period \\text{ (s)}",
          "a : semi-major axis \\text{ (km)}",
          "\\mu = 398600.4418 \\text{ km}^3\\text{/s}^2"
        ],
        proof: [
          { label: "Kepler's harmonic law: T^2 \\propto a^3",
            eq: "T^2 = \\frac{4\\pi^2}{\\mu}\\,a^3" },
          { label: "Solve for T",
            eq: "T = 2\\pi\\sqrt{\\frac{a^3}{\\mu}}" },
          { label: "Circular orbit speed",
            eq: "v_c = \\frac{2\\pi a}{T} = \\sqrt{\\frac{\\mu}{a}}" }
        ]
      },
      {
        name: "Specific Orbital Energy",
        sub: "Vis-viva at the orbit level — depends only on a",
        expr: "\\varepsilon = -\\frac{\\mu}{2a}",
        vars: [
          "\\varepsilon : specific mechanical energy \\text{ (km}^2\\text{/s}^2\\text{)}",
          "a : semi-major axis \\text{ (km)}",
          "\\varepsilon < 0 : bound orbit;\\quad \\varepsilon \\to 0 : escape trajectory"
        ],
        proof: [
          { label: "From vis-viva: \\frac{1}{2}v^2 - \\frac{\\mu}{r} = \\varepsilon = \\text{const}",
            eq: "\\varepsilon = \\frac{v^2}{2} - \\frac{\\mu}{r}" },
          { label: "Evaluated at any r — for a circular orbit (r=a, v=\\sqrt{\\mu/a})",
            eq: "\\varepsilon = \\frac{\\mu}{2a} - \\frac{\\mu}{a} = -\\frac{\\mu}{2a}" }
        ]
      },
      {
        name: "J\\u2082 RAAN Precession Rate",
        sub: "Secular drift of right ascension of ascending node due to Earth's oblateness",
        expr: "\\dot{\\Omega} = -\\frac{3}{2}\\frac{nJ_2 R_E^2}{p^2}\\cos i",
        vars: [
          "J_2 = 1.08263\\times10^{-3} \\text{ (zonal harmonic coefficient)}",
          "n = \\sqrt{\\mu/a^3} \\text{ : mean motion (rad/s)}",
          "p = a(1-e^2) \\text{ : semi-latus rectum (km)}",
          "R_E = 6378.137 \\text{ km}",
          "i : inclination;\\quad \\dot{\\Omega} \\approx -6.97°\\text{/day for ISS}",
          "\\text{Sun-synchronous: } \\dot{\\Omega} = +0.9856°\\text{/day} \\Rightarrow i\\approx97\\text{–}98°"
        ]
      },
      {
        name: "Velocity in an Elliptical Orbit",
        sub: "Vis-viva equation",
        expr: "v = \\sqrt{\\mu\\left(\\frac{2}{r} - \\frac{1}{a}\\right)}",
        vars: [
          "v : orbital speed at radius r \\text{ (km/s)}",
          "r : distance from Earth's centre \\text{ (km)}",
          "a : semi-major axis \\text{ (km)}",
          "\\text{Circular orbit } (r=a) :\\quad v_c = \\sqrt{\\mu/a}",
          "\\text{Escape speed } (a\\to\\infty) :\\quad v_{esc} = \\sqrt{2\\mu/r}"
        ]
      },
      {
        name: "First Hohmann Burn \\Delta V_1",
        sub: "Prograde impulse at r_1 to enter the transfer ellipse",
        expr: "\\Delta V_1 = \\sqrt{\\frac{\\mu}{r_1}}\\left(\\sqrt{\\frac{2r_2}{r_1+r_2}} - 1\\right)",
        vars: [
          "r_1 : departure orbit radius \\text{ (km)}",
          "r_2 : target orbit radius \\text{ (km)},\\quad r_2 > r_1"
        ],
        proof: [
          { label: "Initial circular speed at r_1",
            eq: "v_{c1} = \\sqrt{\\frac{\\mu}{r_1}}" },
          { label: "Transfer orbit speed at r_1 — vis-viva with a_t = (r_1+r_2)/2",
            eq: "v_{t1} = \\sqrt{\\mu\\left(\\frac{2}{r_1}-\\frac{1}{a_t}\\right)} = \\sqrt{\\frac{\\mu}{r_1}}\\cdot\\sqrt{\\frac{2r_2}{r_1+r_2}}" },
          { label: "\\Delta V_1 = v_{t1} - v_{c1}",
            eq: "\\Delta V_1 = \\sqrt{\\frac{\\mu}{r_1}}\\left(\\sqrt{\\frac{2r_2}{r_1+r_2}} - 1\\right)" }
        ]
      },
      {
        name: "Second Hohmann Burn \\Delta V_2",
        sub: "Prograde impulse at r_2 to circularise",
        expr: "\\Delta V_2 = \\sqrt{\\frac{\\mu}{r_2}}\\left(1 - \\sqrt{\\frac{2r_1}{r_1+r_2}}\\right)",
        vars: [
          "r_1 : departure orbit radius \\text{ (km)}",
          "r_2 : target orbit radius \\text{ (km)}"
        ],
        proof: [
          { label: "Target circular speed at r_2",
            eq: "v_{c2} = \\sqrt{\\frac{\\mu}{r_2}}" },
          { label: "Transfer orbit speed at r_2 — vis-viva (apogee, slower than v_{c2})",
            eq: "v_{t2} = \\sqrt{\\frac{\\mu}{r_2}}\\cdot\\sqrt{\\frac{2r_1}{r_1+r_2}}" },
          { label: "\\Delta V_2 = v_{c2} - v_{t2}",
            eq: "\\Delta V_2 = \\sqrt{\\frac{\\mu}{r_2}}\\left(1 - \\sqrt{\\frac{2r_1}{r_1+r_2}}\\right)" }
        ]
      },
      {
        name: "Orbital Plane Change",
        sub: "When v_i = v_f (same circular speed before and after)",
        expr: "\\Delta V = 2v\\sin\\frac{\\theta}{2} ->\\qquad \\theta = 2\\arcsin\\frac{\\Delta V}{2v}",
        vars: [
          "\\theta : plane change angle",
          "v = v_i = v_f : orbital speed (same magnitude, direction changes)",
          "\\Delta V : required velocity increment"
        ],
        proof: [
          { label: "Vector triangle — velocity change between two equal-speed vectors",
            text: "If \\|\\vec v_i\\| = \\|\\vec v_f\\| = v and the angle between them is \\theta, then by the law of cosines:",
            eq: "\\|\\Delta\\vec V\\|^2 = v^2 + v^2 - 2v^2\\cos\\theta = 2v^2(1-\\cos\\theta)" },
          { label: "Using the half-angle identity 1 - \\cos\\theta = 2\\sin^2(\\theta/2)",
            eq: "\\Delta V = \\sqrt{4v^2\\sin^2\\frac{\\theta}{2}} = 2v\\sin\\frac{\\theta}{2}" },
          { label: "Inverse — isolate \\theta",
            eq: "\\theta = 2\\arcsin\\frac{\\Delta V}{2v}" }
        ]
      }
    ]
  },
  {
    id: 'orbits',
    label: 'Orbit Types',
    type: 'table',
    desc: 'Classification of Earth orbits by mean altitude and orbital period. The regime badge in the Derived Values panel updates live as you change the orbit.',
    columns: ['Name', 'Abbrev.', 'Mean Altitude', 'Period', 'Typical Use'],
    rows: [
      ['Low Earth Orbit',          'LEO',  '< 2 000 km',                        '80 – 130 min',   'ISS, Earth observation, Starlink'],
      ['Medium Earth Orbit',       'MEO',  '2 000 – 35 786 km',                 '130 min – 1 day','GPS, Galileo, GLONASS'],
      ['Geostationary Earth Orbit','GEO',  '35 786 km  (circular, i = 0°)',     '1 day (24 h)',   'TV broadcast, weather, telecom'],
      ['Highly Elliptical Orbit',  'HEO',  'perigee in LEO, apogee in MEO/GEO', '~12 h',          'Molniya (comms at high lat.)'],
    ],
    colClass: ['fml-td-name', 'fml-td-abbr', '', '', 'fml-td-regime'],
  },
  {
    id: 'freqbands',
    label: 'RF Bands',
    type: 'table',
    desc: 'Radio frequency bands used in satellite communications, radar, and remote sensing. Frequency and wavelength are related by λ = c / f  (c ≈ 3×10⁸ m/s).',
    columns: ['Name', 'Band', 'Frequency', 'Wavelength', 'Typical Application'],
    rows: [
      ['High Frequency',     'HF',  '3 – 30 MHz',       '100 – 10 m',       'Shortwave, over-horizon comms'],
      ['Very High Frequency','VHF', '30 – 300 MHz',     '10 – 1 m',         'FM radio, telemetry, AIS'],
      ['Ultra High Frequency','UHF','300 MHz – 1 GHz',  '100 – 30 cm',      'Mobile phones, Iridium, ADS-B'],
      ['L band',             'L',   '1 – 2 GHz',        '30 – 15 cm',       'GPS, Galileo, SAR (NISAR)'],
      ['S band',             'S',   '2 – 4 GHz',        '15 – 7.5 cm',      'Weather radar, S-band SAR'],
      ['C band',             'C',   '4 – 8 GHz',        '7.5 – 3.8 cm',     'Sentinel-1 SAR, telecom'],
      ['X band',             'X',   '8 – 12 GHz',       '3.8 – 2.5 cm',     'TerraSAR-X, military radar'],
      ['Ku band',            'Ku',  '12 – 18 GHz',      '2.5 – 1.7 cm',     'Satellite TV (Sky, DirecTV)'],
      ['K band',             'K',   '18 – 27 GHz',      '1.7 – 1.1 cm',     'Speed radars, Ka transition'],
      ['Ka band',            'Ka',  '27 – 40 GHz',      '1.1 – 0.75 cm',    'High-throughput comms (Viasat)'],
      ['V band',             'V',   '40 – 75 GHz',      '7.5 – 4 mm',       '5G backhaul, research'],
      ['W band',             'W',   '75 – 110 GHz',     '4 – 2.7 mm',       'Cloud radar (CloudSat)'],
      ['Millimetre waves',   'mm',  '110 – 300 GHz',    '2.7 – 1 mm',       'Radio astronomy, imaging'],
    ],
    colClass: ['fml-td-name', 'fml-td-abbr', '', '', 'fml-td-regime'],
  },
  {
    id: 'spectral',
    label: 'Imaging',
    type: 'table',
    desc: 'Spectral resolution classification for Earth observation satellite sensors. More spectral bands allow better discrimination between surface materials.',
    columns: ['Name', 'Abbrev.', 'Number of Bands', 'Technique', 'Example Sensors'],
    rows: [
      ['Very Low Spectral Resolution','VLSR','1 band (panchromatic)',           'Black & white',    'WorldView-2 PAN, Spot-7 PAN'],
      ['Low Spectral Resolution',     'LSR', '3 bands (colour, e.g. RGB)',      'True/false colour', 'Landsat visible, Sentinel-2 RGB'],
      ['Medium Spectral Resolution',  'MSR', 'Typically 4 – 100 bands',        'Multispectral',     'Landsat-9 OLI (11 bands), MODIS'],
      ['High Spectral Resolution',    'HSR', 'Typically > 100 contiguous bands','Hyperspectral',    'PRISMA, EnMAP, Hyperion (242)'],
    ],
    colClass: ['fml-td-name', 'fml-td-abbr', '', '', 'fml-td-regime'],
  },
];

let _fmlActiveCategory = 'ref';

function openFormulasModal() {
  document.getElementById('formulas-modal').classList.add('visible');
  _renderFormulasTabs();
  _renderFormulasCategory(_fmlActiveCategory);
}

function closeFormulasModal() {
  document.getElementById('formulas-modal').classList.remove('visible');
}

function _renderFormulasTabs() {
  const tabsEl = document.getElementById('fml-tabs');
  tabsEl.style.display = FORMULA_DATA.length <= 1 ? 'none' : '';
  tabsEl.innerHTML = FORMULA_DATA.map(cat =>
    `<button class="fml-tab${cat.id === _fmlActiveCategory ? ' active' : ''}"
       onclick="switchFormulaCategory('${cat.id}')">${MiniTeX.render(cat.label)}</button>`
  ).join('');
}

function switchFormulaCategory(id) {
  _fmlActiveCategory = id;
  _renderFormulasTabs();
  _renderFormulasCategory(id);
}

function _renderFormulasCategory(id) {
  const cat = FORMULA_DATA.find(c => c.id === id);
  if (!cat) return;
  const listEl = document.getElementById('fml-list');

  if (cat.type === 'table') {
    const ths = cat.columns.map(c => `<th>${c}</th>`).join('');
    const trs = cat.rows.map(row =>
      '<tr>' + row.map((cell, ci) => {
        const cls = (cat.colClass && cat.colClass[ci]) ? ` class="${cat.colClass[ci]}"` : '';
        return `<td${cls}>${cell}</td>`;
      }).join('') + '</tr>'
    ).join('');
    listEl.innerHTML = `<p class="fml-ref-desc">${cat.desc}</p>
      <table class="fml-ref-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
    return;
  }

  listEl.innerHTML = cat.items.map((item, idx) => {
    const cardId = 'fml-card-' + id + '-' + idx;
    const vars = (item.vars || []).map(v =>
      `<span class="fml-var">${MiniTeX.render(v)}</span>`
    ).join('');
    const steps = (item.proof || []).map(step => {
      let html = `<div class="fml-step">`;
      if (step.label) html += `<span class="fml-step-label">${MiniTeX.render(step.label)}</span>`;
      if (step.text)  html += `<div class="fml-step-text">${MiniTeX.render(step.text)}</div>`;
      if (step.eq)    html += `<div class="fml-step-eq">${MiniTeX.render(step.eq)}</div>`;
      html += `</div>`;
      return html;
    }).join('');
    return `
<div class="fml-card" id="${cardId}">
  <div class="fml-card-head" onclick="toggleFormulaProof('${cardId}')">
    <div class="fml-card-meta">
      <div class="fml-card-name">${MiniTeX.render(item.name)}</div>
      ${item.sub ? `<div class="fml-card-sub">${MiniTeX.render(item.sub)}</div>` : ''}
    </div>
    <div class="fml-expr">${MiniTeX.render(item.expr)}</div>
    <span class="fml-proof-btn">Proof ▾</span>
  </div>
  <div class="fml-proof">
    ${vars ? `<div class="fml-vars">${vars}</div>` : ''}
    <div class="fml-steps">${steps}</div>
  </div>
</div>`;
  }).join('');
}

function toggleFormulaProof(cardId) {
  const card = document.getElementById(cardId);
  if (!card) return;
  const isOpen = card.classList.toggle('open');
  const btn = card.querySelector('.fml-proof-btn');
  if (btn) btn.textContent = isOpen ? 'Proof ▴' : 'Proof ▾';
}

// Close on backdrop click
document.getElementById('formulas-modal').addEventListener('click', function(e) {
  if (e.target === this) closeFormulasModal();
});

// ============= EXPORT =============

function exportImage() {
  // preserveDrawingBuffer:true was set on renderer init (Phase 1)
  renderer.render(scene, camera); // ensure latest frame
  const url = renderer.domElement.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = 'orbital-' + Date.now() + '.png';
  a.click();
}

// ============= TUTORIAL =============

const TUTORIALS = [
  {
    title: '1 · Orbital Elements Basics',
    desc: 'Understand the 6 Keplerian elements',
    steps: [
      { text: 'Welcome! This tool visualises the 6 classical Keplerian orbital elements that uniquely define any satellite orbit.\n\nUse the sliders in the right panel to modify each element in real time.', action: null },
      { text: '📏 Semi-major axis <b>a</b> controls the orbit\'s size. Drag the <i>a</i> slider — watch the orbit grow or shrink. Larger <i>a</i> → longer period (Kepler\'s 3rd Law).', action: () => { if(orbitPresets.LEO) { Object.assign(orbitalElements, orbitPresets.LEO); updateSliders(); updateDisplayValues(); buildOrbit(); } } },
      { text: '🥚 Eccentricity <b>e</b> controls the orbit\'s shape. e=0 is a circle; e→1 is a very elongated ellipse. Try the HEO preset to see a highly elliptical orbit.', action: () => { if(orbitPresets.HEO) { Object.assign(orbitalElements, orbitPresets.HEO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('HEO'); buildOrbit(); } } },
      { text: '🌍 Inclination <b>i</b> is the tilt of the orbital plane relative to Earth\'s equator. i=0° is equatorial; i=90° is polar; i=98° is Sun-synchronous.', action: null },
      { text: '🔁 The three angle elements (Ω, ω, M₀) orient the orbit in 3D space and set the starting position. Click each element name in the panel to highlight it in the 3D view.', action: null },
    ]
  },
  {
    title: '2 · Orbit Types',
    desc: 'LEO, MEO, GEO, HEO, SSO compared',
    steps: [
      { text: '🛰 <b>LEO (Low Earth Orbit)</b> — 200–2000 km altitude, ~90 min period. Used by ISS, Earth observation, Starlink. Short communication delays.', action: () => { Object.assign(orbitalElements, orbitPresets.LEO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('LEO'); buildOrbit(); } },
      { text: '📡 <b>MEO (Medium Earth Orbit)</b> — 2000–35 786 km, ~5–12 h period. Used by GPS, Galileo, GLONASS. Good Earth coverage.', action: () => { Object.assign(orbitalElements, orbitPresets.MEO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('MEO'); buildOrbit(); } },
      { text: '📺 <b>GEO (Geostationary)</b> — exactly 35 786 km, 24 h period, i≈0°. Satellite appears stationary over one point. Used for TV, weather, comms.', action: () => { Object.assign(orbitalElements, orbitPresets.GEO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('GEO'); buildOrbit(); } },
      { text: '☄ <b>HEO (Highly Elliptical)</b> — Molniya-type orbit with high apogee over high latitudes. Long dwell time over polar regions not served by GEO.', action: () => { Object.assign(orbitalElements, orbitPresets.HEO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('HEO'); buildOrbit(); } },
    ]
  },
  {
    title: '3 · Vis-Viva & Energy',
    desc: 'Speed, energy and Kepler\'s 3rd law',
    steps: [
      { text: 'The <b>vis-viva equation</b> gives orbital speed at any point:\n\nv = √(μ(2/r − 1/a))\n\nLook at the "Derived Values" panel — it shows perigee speed v_p and apogee speed v_a.', action: () => { Object.assign(orbitalElements, orbitPresets.HEO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('HEO'); buildOrbit(); } },
      { text: 'Notice: the satellite moves fastest at perigee and slowest at apogee (Kepler\'s 2nd law). Click ▶ Animate and observe the speed variation.', action: null },
      { text: '<b>Specific orbital energy</b> ε = −μ/(2a) is negative for bound orbits and depends only on semi-major axis. A larger orbit has less negative (higher) energy.', action: null },
      { text: '<b>Kepler\'s 3rd Law</b>: T² ∝ a³. Double the semi-major axis → period increases by a factor of 2√2 ≈ 2.83. Watch the period change in the Derived Values panel as you drag the <i>a</i> slider.', action: null },
    ]
  },
  {
    title: '4 · Hohmann Transfer',
    desc: 'Most efficient two-burn manoeuvre',
    steps: [
      { text: 'A <b>Hohmann transfer</b> moves a satellite between two circular orbits using only two engine burns — it is the most fuel-efficient 2-impulse transfer.', action: () => { Object.assign(orbitalElements, orbitPresets.LEO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('LEO'); buildOrbit(); } },
      { text: '🔥 <b>Burn 1 (ΔV₁)</b> at perigee puts the satellite onto the transfer ellipse. The transfer orbit\'s apogee reaches the target altitude.', action: null },
      { text: '🔥 <b>Burn 2 (ΔV₂)</b> at apogee circularises the orbit at the target altitude. Click the <b>Hohmann</b> button, set a target altitude, and click "Show Transfer" to see the yellow dashed ellipse.', action: () => openHohmannModal() },
      { text: 'The total ΔV determines propellant cost. Notice: transferring to GEO from LEO (~500 km) costs about 3.9 km/s total — a huge fraction of a rocket\'s ΔV budget!', action: null },
    ]
  },
  {
    title: '5 · Sun-Synchronous Orbit (SSO)',
    desc: 'J₂ precession keeps orbit aligned with Sun',
    steps: [
      { text: 'Earth is not a perfect sphere — its equatorial bulge causes the orbital plane to <b>precess</b> (rotate). This J₂ perturbation shifts the RAAN by several degrees per day.', action: () => { Object.assign(orbitalElements, orbitPresets.SSO); j2RaanOffset=0; trailCount=0; _trailGeo.setDrawRange(0,0); updateSliders(); updateDisplayValues(); setActivePreset('SSO'); buildOrbit(); } },
      { text: 'A <b>Sun-Synchronous Orbit</b> is designed so that J₂ precession rate exactly matches Earth\'s orbital rate around the Sun (~0.9856°/day). Result: the orbit always has the same local solar time at the equator crossing.', action: null },
      { text: 'Click <b>☀ Sun</b> to show the Sun in the scene. The yellow sphere represents the Sun\'s direction (ecliptic plane tilted 23.4° from equator).', action: () => { if(!showSun) toggleSun(); } },
      { text: 'Now click <b>SSO Sim</b>. Time compresses: 1 real second = 1 simulated day. Watch the RAAN drift counter — and observe how the orbital plane stays roughly aligned with the Sun direction!', action: () => { if(!ssoSimActive) toggleSSOSim(); } },
      { text: 'The SSO status bar shows elapsed days, RAAN drift, and Sun angle. After ~30 seconds (≈1 year), you\'ll see the orbit has completed one full precession cycle — perfectly tracking the Sun. Click ✕ Exit to stop.', action: null },
    ]
  },
];

function openTutorial() {
  document.getElementById('tutorial-modal').classList.add('visible');
  document.getElementById('tut-menu-screen').style.display = 'block';
  document.getElementById('tut-step-screen').style.display = 'none';
  renderTutorialMenu();
}

function closeTutorial() {
  document.getElementById('tutorial-modal').classList.remove('visible');
}

function exitTutorial() {
  tutorialActive = false;
  document.getElementById('tut-menu-screen').style.display = 'block';
  document.getElementById('tut-step-screen').style.display = 'none';
}

function renderTutorialMenu() {
  const list = document.getElementById('tut-menu-list');
  list.innerHTML = '';
  TUTORIALS.forEach((t, idx) => {
    const div = document.createElement('div');
    div.className = 'tut-menu-item';
    div.innerHTML = `<div class="tut-menu-num">${idx + 1}</div>
      <div><div class="tut-menu-label">${t.title}</div>
      <div class="tut-menu-desc">${t.desc}</div></div>`;
    div.onclick = () => startTutorial(idx);
    list.appendChild(div);
  });
}

function startTutorial(idx) {
  tutorialIndex = idx;
  tutorialStep  = 0;
  tutorialActive = true;
  document.getElementById('tut-menu-screen').style.display = 'none';
  document.getElementById('tut-step-screen').style.display = 'block';
  renderTutorialStep();
}

function renderTutorialStep() {
  const tut  = TUTORIALS[tutorialIndex];
  const step = tut.steps[tutorialStep];

  document.getElementById('tut-step-title').textContent = tut.title;
  document.getElementById('tut-step-num').textContent =
    'Step ' + (tutorialStep + 1) + ' of ' + tut.steps.length;
  document.getElementById('tut-step-text').innerHTML = step.text.replace(/\n/g, '<br>');

  // Dots
  const dots = document.getElementById('tut-dots');
  dots.innerHTML = '';
  tut.steps.forEach((_, i) => {
    const d = document.createElement('div');
    d.className = 'tut-dot' + (i === tutorialStep ? ' active' : '');
    dots.appendChild(d);
  });

  document.getElementById('tut-prev-btn').disabled = (tutorialStep === 0);
  const isLast = tutorialStep === tut.steps.length - 1;
  document.getElementById('tut-next-btn').textContent = isLast ? 'Finish ✓' : 'Next →';

  // Run step action
  if (step.action) step.action();
}

function tutNext() {
  const tut = TUTORIALS[tutorialIndex];
  if (tutorialStep < tut.steps.length - 1) {
    tutorialStep++;
    renderTutorialStep();
  } else {
    exitTutorial();
  }
}

function tutPrev() {
  if (tutorialStep > 0) { tutorialStep--; renderTutorialStep(); }
}

// ============= HOHMANN TRANSFER =============

function openHohmannModal() {
  document.getElementById('hohmann-modal').classList.add('visible');

  // Seed r1/h1 from current orbit perigee
  const { a, e } = orbitalElements;
  const r1Init = Math.round(a * (1 - e));
  document.getElementById('hm-r1-input').value = r1Init;
  document.getElementById('hm-h1-input').value = Math.round(r1Init - R_EARTH);

  // Seed r2/h2 from slider
  const slider = document.getElementById('hm-slider');
  const altTarget = parseInt(slider.value, 10);
  const r2Init = Math.round(R_EARTH + altTarget);
  document.getElementById('hm-r2-input').value = r2Init;
  document.getElementById('hm-h2-input').value = altTarget;
  document.getElementById('hm-target').textContent = altTarget + ' km';

  updateHohmannModal();

  // Helper to sync a radius↔altitude pair and update the slider if needed
  function syncFromR1() {
    const r = parseFloat(document.getElementById('hm-r1-input').value);
    if (!isNaN(r)) document.getElementById('hm-h1-input').value = Math.round(r - R_EARTH);
    updateHohmannModal();
  }
  function syncFromH1() {
    const h = parseFloat(document.getElementById('hm-h1-input').value);
    if (!isNaN(h)) document.getElementById('hm-r1-input').value = Math.round(R_EARTH + h);
    updateHohmannModal();
  }
  function syncFromR2() {
    const r = parseFloat(document.getElementById('hm-r2-input').value);
    if (!isNaN(r)) {
      const alt = Math.round(r - R_EARTH);
      document.getElementById('hm-h2-input').value = alt;
      slider.value = Math.max(200, Math.min(41786, alt));
      document.getElementById('hm-target').textContent = alt + ' km';
    }
    updateHohmannModal();
  }
  function syncFromH2() {
    const h = parseFloat(document.getElementById('hm-h2-input').value);
    if (!isNaN(h)) {
      document.getElementById('hm-r2-input').value = Math.round(R_EARTH + h);
      slider.value = Math.max(200, Math.min(41786, Math.round(h)));
      document.getElementById('hm-target').textContent = Math.round(h) + ' km';
    }
    updateHohmannModal();
  }
  function syncFromSlider() {
    const alt = parseInt(slider.value, 10);
    document.getElementById('hm-h2-input').value = alt;
    document.getElementById('hm-r2-input').value = Math.round(R_EARTH + alt);
    document.getElementById('hm-target').textContent = alt + ' km';
    updateHohmannModal();
  }

  document.getElementById('hm-r1-input').oninput = syncFromR1;
  document.getElementById('hm-h1-input').oninput = syncFromH1;
  document.getElementById('hm-r2-input').oninput = syncFromR2;
  document.getElementById('hm-h2-input').oninput = syncFromH2;
  slider.oninput = syncFromSlider;

  // Show Clear button if a transfer line already exists
  document.getElementById('hm-clear-btn').style.display = hohmannOrbitLine ? 'block' : 'none';
}

function closeHohmannModal() {
  document.getElementById('hohmann-modal').classList.remove('visible');
}

function _getHohmannR1R2() {
  const r1El = document.getElementById('hm-r1-input');
  const r2El = document.getElementById('hm-r2-input');
  const r1 = r1El ? parseFloat(r1El.value) || (orbitalElements.a * (1 - orbitalElements.e)) : orbitalElements.a * (1 - orbitalElements.e);
  const altTarget = parseInt(document.getElementById('hm-slider').value, 10);
  const r2 = r2El ? parseFloat(r2El.value) || (R_EARTH + altTarget) : (R_EARTH + altTarget);
  return { r1, r2 };
}

function updateHohmannModal() {
  const { e } = orbitalElements;
  const { r1, r2 } = _getHohmannR1R2();

  // Eccentricity warning
  const warnEl = document.getElementById('hm-warn');
  warnEl.textContent = e > 0.05
    ? '⚠ Orbit is elliptical (e=' + e.toFixed(3) + '). Hohmann assumes circular departure.'
    : '';

  const h = computeHohmann(r1, r2);
  document.getElementById('hm-at').textContent   = Math.round(h.a_t) + ' km';
  document.getElementById('hm-dv1').textContent  = h.dv1.toFixed(6) + ' km/s';
  document.getElementById('hm-dv2').textContent  = h.dv2.toFixed(6) + ' km/s';
  document.getElementById('hm-dvtot').textContent= h.dv_total.toFixed(6) + ' km/s';
}

function buildHohmannTransferLine() {
  if (hohmannOrbitLine) { earthGroup.remove(hohmannOrbitLine); hohmannOrbitLine = null; }

  const { i, omega } = orbitalElements;
  const ob = effectiveRaan();
  const { r1, r2 } = _getHohmannR1R2();
  const a_t = (r1 + r2) / 2;
  const e_t = (r2 - r1) / (r2 + r1);

  // Yellow dashed half-ellipse (transfer arc: perigee → apogee)
  const points = [];
  const N = 256;
  for (let j = 0; j <= N; j++) {
    const nu = (j / N) * Math.PI;
    const r  = a_t * (1 - e_t * e_t) / (1 + e_t * Math.cos(nu));
    points.push(orbitalTo3D(r, nu, i, ob, omega));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(points);
  hohmannOrbitLine = new THREE.Line(geo,
    new THREE.LineDashedMaterial({ color: 0xffdd57, transparent: true, opacity: 0.85, dashSize: 0.15, gapSize: 0.08 })
  );
  hohmannOrbitLine.computeLineDistances();
  earthGroup.add(hohmannOrbitLine);

  // Cyan dashed target circular orbit
  buildHohmannTargetOrbitLine(r2, i, ob, omega);
}

function applyHohmannTransfer() {
  buildHohmannTransferLine();
  closeHohmannModal();
  document.getElementById('btn-hohmann').classList.add('active');
}

function clearHohmann() {
  if (hohmannOrbitLine) { earthGroup.remove(hohmannOrbitLine); hohmannOrbitLine = null; }
  if (hohmannTargetOrbitLine) { earthGroup.remove(hohmannTargetOrbitLine); hohmannTargetOrbitLine = null; }
  document.getElementById('btn-hohmann').classList.remove('active');
  closeHohmannModal();
}

// Build dashed cyan target orbit circle
function buildHohmannTargetOrbitLine(r2, i, ob, omega) {
  if (hohmannTargetOrbitLine) { earthGroup.remove(hohmannTargetOrbitLine); hohmannTargetOrbitLine = null; }
  const pts = [];
  const N = 256;
  for (let j = 0; j <= N; j++) {
    const nu = (j / N) * 2 * Math.PI;
    pts.push(orbitalTo3D(r2, nu, i, ob, omega));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  hohmannTargetOrbitLine = new THREE.Line(geo,
    new THREE.LineDashedMaterial({ color: 0x00ccff, transparent: true, opacity: 0.7, dashSize: 0.18, gapSize: 0.10 })
  );
  hohmannTargetOrbitLine.computeLineDistances();
  earthGroup.add(hohmannTargetOrbitLine);
}

// Build dashed radius lines from Earth center to r1 (departure) and r2 (target)
function buildHohmannRadiusLines() {
  const hd = hohmannAnimData;
  if (!hd) return;
  if (hmR1Line) { earthGroup.remove(hmR1Line); hmR1Line.geometry.dispose(); hmR1Line = null; }
  if (hmR2Line) { earthGroup.remove(hmR2Line); hmR2Line.geometry.dispose(); hmR2Line = null; }

  const center = new THREE.Vector3(0, 0, 0);

  // r1: center → perigee of initial orbit (nu = 0)
  const r1End = orbitalTo3D(hd.r1, 0, hd.i, hd.ob, hd.omega);
  const r1Geo = new THREE.BufferGeometry().setFromPoints([center, r1End]);
  hmR1Line = new THREE.Line(r1Geo,
    new THREE.LineDashedMaterial({ color: 0x00ff88, dashSize: 0.06, gapSize: 0.04, transparent: true, opacity: 0.75 }));
  hmR1Line.computeLineDistances();
  earthGroup.add(hmR1Line);

  // r2: center → transfer apogee = target orbit point (nu = π, opposite side)
  const r2End = orbitalTo3D(hd.r2, Math.PI, hd.i, hd.ob, hd.omega);
  const r2Geo = new THREE.BufferGeometry().setFromPoints([center, r2End]);
  hmR2Line = new THREE.Line(r2Geo,
    new THREE.LineDashedMaterial({ color: 0x00ccff, dashSize: 0.06, gapSize: 0.04, transparent: true, opacity: 0.75 }));
  hmR2Line.computeLineDistances();
  earthGroup.add(hmR2Line);
}

// ============= HOHMANN ANIMATION =============

const PHASE_NAMES = ['① Perigee', '② Burn 1', '③ Transfer arc', '④ Burn 2', '⑤ Final orbit'];
const PHASE_STATUS = [
  'Satellite ready at departure perigee. The green arrow shows the initial velocity. Preparing first burn…',
  '🔥 <b>Burn 1</b> — Prograde ΔV₁ at perigee. The white arrow is the pre-burn velocity; the cyan arrow is the post-burn velocity; the orange arrow is ΔV₁ added on top. Press <b>Next ▶</b> to begin the transfer.',
  'Satellite climbing along the transfer ellipse. Velocity (green) decreases as altitude increases — conservation of energy.',
  '🔥 <b>Burn 2</b> — Prograde ΔV₂ at apogee circularises the orbit. The satellite is now at target altitude. Press <b>Next ▶</b> to complete.',
  '✅ <b>Transfer complete!</b> Satellite on the target circular orbit. The orbit period and speed match the target altitude.'
];

function startHohmannAnim() {
  const { a, e, i, omega } = orbitalElements;
  const ob = effectiveRaan();
  const { r1, r2 } = _getHohmannR1R2();

  if (r2 <= r1 * 1.001) {
    alert('Target altitude must be above the current departure radius.');
    return;
  }

  const a_t  = (r1 + r2) / 2;
  const e_t  = (r2 - r1) / (r2 + r1);
  const h    = computeHohmann(r1, r2);
  const T_init  = 2 * Math.PI * Math.sqrt(Math.pow(r1,  3) / MU);
  const T_trans = 2 * Math.PI * Math.sqrt(Math.pow(a_t, 3) / MU);
  const T_targ  = 2 * Math.PI * Math.sqrt(Math.pow(r2,  3) / MU);
  const speedFactor = Math.max(T_init / 10, 300);

  hohmannAnimData = {
    a_init: a, e_init: e, i, ob, omega,
    r1, r2, a_t, e_t,
    dv1: h.dv1, dv2: h.dv2, dv_total: h.dv_total,
    T_initial: T_init, T_transfer: T_trans, T_target: T_targ, speedFactor,
    v1_pre:  visViva(r1, a),    // initial orbit at perigee
    v1_post: visViva(r1, a_t),  // transfer orbit at perigee
    v2_pre:  visViva(r2, a_t),  // transfer orbit at apogee
    v2_post: visViva(r2, r2),   // target circular orbit
  };

  // --- Clean up scene for animation ---
  // Hide main orbit line, markers, and trail
  if (orbitLine)            orbitLine.visible = false;
  if (perigeeMarker)        perigeeMarker.visible = false;
  if (apogeeMarker)         apogeeMarker.visible = false;
  if (ascendingNodeMarker)  ascendingNodeMarker.visible = false;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  // trailLine is permanent in earthGroup; draw range already reset above
  if (eclipseSegmentLine) { earthGroup.remove(eclipseSegmentLine); eclipseSegmentLine = null; }
  // Hide compare mode objects
  if (orbitLine2)    orbitLine2.visible = false;
  if (satelliteMesh2) satelliteMesh2.visible = false;
  if (trailLine2) { earthGroup.remove(trailLine2); trailLine2 = null; trailCount2 = 0; _trailGeo2.setDrawRange(0, 0); }

  // Build orbit lines (buildHohmannTransferLine also builds the target orbit)
  buildHohmannTransferLine();
  buildHohmannRadiusLines();

  // Create arrows: transit velocity (green) + transit acceleration (red)
  hmVelArrow = makeArrow(0x00ff88);
  hmAccArrow = makeArrow(0xff4444);
  // Burn phase: pre (white), post (cyan), delta-v (orange)
  hmPreBurnArrow  = makeArrow(0xffffff);
  hmPostBurnArrow = makeArrow(0x00ccff);
  hmDvArrow       = makeArrow(0xff8800);
  hmPreBurnArrow.visible  = false;
  hmPostBurnArrow.visible = false;
  hmDvArrow.visible       = false;

  hohmannAnimActive  = true;
  hohmannAnimPhase   = 0;
  hohmannPhaseT      = 0;
  hohmannAnimPlaying = true;

  // Update static HUD values
  document.getElementById('hann-r1-val').textContent    = Math.round(r1) + ' km';
  document.getElementById('hann-r2-val').textContent    = Math.round(r2) + ' km';
  document.getElementById('hann-dv1-val').textContent   = h.dv1.toFixed(6) + ' km/s';
  document.getElementById('hann-dv2-val').textContent   = h.dv2.toFixed(6) + ' km/s';
  document.getElementById('hann-dvtot-val').textContent = h.dv_total.toFixed(6) + ' km/s';
  document.getElementById('hohmann-anim-hud').classList.add('visible');
  updateHohmannAnimHUD();
  closeHohmannModal();
  document.getElementById('btn-hohmann').classList.add('active');
}

function exitHohmannAnim() {
  hohmannAnimActive = false;
  hohmannAnimData   = null;
  setAnimSpeed(1);
  // Remove extra orbit lines
  if (hohmannTargetOrbitLine) { earthGroup.remove(hohmannTargetOrbitLine); hohmannTargetOrbitLine = null; }
  if (hohmannOrbitLine)       { earthGroup.remove(hohmannOrbitLine);       hohmannOrbitLine = null; }
  // Remove arrows
  hmVelArrow      = disposeArrow(hmVelArrow);
  hmAccArrow      = disposeArrow(hmAccArrow);
  hmPreBurnArrow  = disposeArrow(hmPreBurnArrow);
  hmPostBurnArrow = disposeArrow(hmPostBurnArrow);
  hmDvArrow       = disposeArrow(hmDvArrow);
  // Remove radius lines
  if (hmR1Line) { earthGroup.remove(hmR1Line); hmR1Line.geometry.dispose(); hmR1Line = null; }
  if (hmR2Line) { earthGroup.remove(hmR2Line); hmR2Line.geometry.dispose(); hmR2Line = null; }
  document.getElementById('hohmann-anim-hud').classList.remove('visible');
  document.getElementById('btn-hohmann').classList.remove('active');
  // Rebuild orbit (orbitalElements may have been updated by phase 4)
  buildOrbit();
  // Restore compare mode objects
  if (orbitLine2)     orbitLine2.visible = true;
  if (satelliteMesh2) satelliteMesh2.visible = true;
}

function updateHohmannAnimHUD() {
  const ph = hohmannAnimPhase;
  // Phase dots
  for (let k = 0; k < 5; k++) {
    const el = document.getElementById('hann-ph-' + k);
    el.className = 'hann-ph' + (k < ph ? ' done' : k === ph ? ' active' : '');
  }
  document.getElementById('hann-status-text').innerHTML = PHASE_STATUS[ph];
  // Play/pause button — hide during burn phases (no animation to pause)
  const pb = document.getElementById('hann-play-btn');
  const isBurnPh = (ph === 1 || ph === 3);
  pb.style.display = isBurnPh ? 'none' : '';
  pb.textContent = hohmannAnimPlaying ? '⏸ Pause' : '▶ Play';
  // Prev/Next enablement
  document.getElementById('hann-prev-btn').disabled = (ph === 0);
  document.getElementById('hann-next-btn').disabled = (ph === 4);
  // Update vel row label
  const velRow = document.getElementById('hann-vel-row');
  if (ph === 1 || ph === 3) {
    const hd = hohmannAnimData;
    const pre  = ph === 1 ? hd.v1_pre  : hd.v2_pre;
    const post = ph === 1 ? hd.v1_post : hd.v2_post;
    const dv   = ph === 1 ? hd.dv1     : hd.dv2;
    velRow.innerHTML =
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#ffffff"></div><span style="color:#8899bb">v_pre =</span> <span class="hann-vel-val">${pre.toFixed(3)} km/s</span></div>` +
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#00ccff"></div><span style="color:#8899bb">v_post =</span> <span class="hann-vel-val">${post.toFixed(3)} km/s</span></div>` +
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#ff8800"></div><span style="color:#8899bb">ΔV =</span> <span class="hann-vel-val">+${dv.toFixed(3)} km/s</span></div>`;
  } else {
    velRow.innerHTML = `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#00ff88"></div><span style="color:#8899bb">v =</span> <span class="hann-vel-val" id="hann-v-cur">— km/s</span></div>`;
  }
}

// Core: navigate to a phase
function hohmannGoToPhase(n) {
  if (!hohmannAnimData) return;
  const hd = hohmannAnimData;
  hohmannAnimPhase = n;
  // Default: transit phases play, burn phases pause
  hohmannAnimPlaying = (n === 0 || n === 2 || n === 4);

  if (n === 4) {
    // Start satellite at the descending node: ν_dn = π − ω (perifocal frame)
    // For a circular orbit M = ν, so offset hohmannPhaseT to place satellite there.
    const nu_dn = Math.PI - deg2rad(hd.omega);
    const nu_dn_norm = ((nu_dn % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    hohmannPhaseT = (nu_dn_norm / (2 * Math.PI)) * hd.T_target;

    // Commit target circular orbit to orbitalElements so it persists after exit
    orbitalElements.a = hd.r2;
    orbitalElements.e = 0;
    j2RaanOffset = 0;
    trailCount = 0; _trailGeo.setDrawRange(0, 0);
    updateSliders();
    updateDisplayValues();
    buildOrbit();
  } else {
    hohmannPhaseT = 0;
  }

  // Show/hide arrow sets
  const isBurn = (n === 1 || n === 3);
  if (hmVelArrow)      hmVelArrow.visible      = !isBurn;
  if (hmAccArrow)      hmAccArrow.visible      = !isBurn;
  if (hmPreBurnArrow)  hmPreBurnArrow.visible  = isBurn;
  if (hmPostBurnArrow) hmPostBurnArrow.visible = isBurn;
  if (hmDvArrow)       hmDvArrow.visible       = isBurn;

  if (isBurn) {
    const isApogee = (n === 3);
    const nu_burn  = isApogee ? Math.PI : 0;
    const e_orbit  = isApogee ? hd.e_t : hd.e_init;
    const a_orbit  = isApogee ? hd.a_t : hd.a_init;
    const r_burn   = isApogee ? hd.r2  : hd.r1;
    const v_pre    = isApogee ? hd.v2_pre  : hd.v1_pre;
    const v_post   = isApogee ? hd.v2_post : hd.v1_post;
    const dv       = isApogee ? hd.dv2     : hd.dv1;

    const satPos = orbitalTo3D(r_burn, nu_burn, hd.i, hd.ob, hd.omega);
    const velDir = velocityDirAtNu(nu_burn, e_orbit, hd.i, hd.ob, hd.omega);
    satelliteMesh.position.copy(satPos);
    // Convert earthGroup-local position to world space for arrows (which live in scene)
    const worldSatPos = earthGroup.localToWorld(satPos.clone());
    const S = 0.30; // km/s → scene units scale
    const preLen  = Math.max(v_pre  * S, 0.4);
    const postLen = Math.max(v_post * S, 0.4);
    const dvLen   = Math.max(dv     * S, 0.2);

    // pre-burn arrow at satellite world position
    setArrow(hmPreBurnArrow,  worldSatPos, velDir, preLen);
    // post-burn arrow at satellite world position
    setArrow(hmPostBurnArrow, worldSatPos, velDir, postLen);
    // ΔV arrow starts at tip of pre-burn arrow — visually shows the "added" velocity
    const dvOrigin = worldSatPos.clone().addScaledVector(velDir, preLen);
    setArrow(hmDvArrow, dvOrigin, velDir, dvLen);
  }
  updateHohmannAnimHUD();
}

function hohmannNextPhase() {
  if (hohmannAnimPhase < 4) hohmannGoToPhase(hohmannAnimPhase + 1);
}

function hohmannPrevPhase() {
  if (hohmannAnimPhase > 0) hohmannGoToPhase(hohmannAnimPhase - 1);
}

function hohmannPlayPause() {
  hohmannAnimPlaying = !hohmannAnimPlaying;
  document.getElementById('hann-play-btn').textContent = hohmannAnimPlaying ? '⏸ Pause' : '▶ Play';
}

// Update transit arrows and HUD velocity readout each frame
// satPos is earthGroup-local; we convert to world space for arrows (which are in scene)
function updateHmTransitArrows(satPos, nu, r, a, e) {
  const hd = hohmannAnimData;
  if (!hd) return;
  try {
    const v_kmS  = Math.sqrt(Math.max(0, MU * (2 / r - 1 / a)));
    const g_kmS2 = MU / (r * r);
    const velLen = Math.max(v_kmS  * 0.30, 0.3);
    const accLen = Math.max(g_kmS2 * 240,  0.3);
    const vxp = -Math.sin(nu), vyp = e + Math.cos(nu);
    const vmag = Math.sqrt(vxp * vxp + vyp * vyp);
    if (vmag < 1e-10) return;
    const velDir = perifocalToScene(vxp / vmag, vyp / vmag, hd.i, hd.ob, hd.omega).normalize();
    const worldPos = earthGroup.localToWorld(satPos.clone());
    const earthPos = new THREE.Vector3();
    earthGroup.getWorldPosition(earthPos);
    const accDir = earthPos.clone().sub(worldPos).normalize();
    setArrow(hmVelArrow, worldPos, velDir, velLen);
    setArrow(hmAccArrow, worldPos, accDir, accLen);
    // Live HUD update
    const alt_km = Math.round(r - R_EARTH);
    const vcEl = document.getElementById('hann-v-cur');
    if (vcEl) vcEl.textContent = v_kmS.toFixed(3) + ' km/s  |  h = ' + alt_km + ' km';
  } catch(err) { console.warn('HmTransit error:', err); }
}

// Called every frame when hohmannAnimActive
function updateHohmannAnim() {
  const hd = hohmannAnimData;
  if (!hd) return;

  switch (hohmannAnimPhase) {
    case 0: {
      // Phase 0: satellite at perigee, static, auto-advance after ~2.5 real seconds
      const pos = orbitalTo3D(hd.r1, 0, hd.i, hd.ob, hd.omega);
      satelliteMesh.position.copy(pos);
      updateHmTransitArrows(pos, 0, hd.r1, hd.a_init, hd.e_init);
      hohmannPhaseT++;  // count real frames (not simulated time)
      if (hohmannPhaseT > 150) hohmannGoToPhase(1); // ~2.5 s at 60 fps
      break;
    }
    case 1: break; // static at perigee with burn arrows — user presses Next
    case 2: {
      // Phase 2: animate transfer ellipse perigee→apogee
      if (hohmannAnimPlaying) hohmannPhaseT += hd.speedFactor * animSpeedMult * 0.016;
      const halfT = hd.T_transfer / 2;
      const tFrac = Math.min(hohmannPhaseT / halfT, 1.0);
      const M     = tFrac * Math.PI;
      const E     = solveKepler(M, hd.e_t);
      const nu    = trueAnomalyFromE(E, hd.e_t);
      const r     = hd.a_t * (1 - hd.e_t * hd.e_t) / (1 + hd.e_t * Math.cos(nu));
      const pos   = orbitalTo3D(r, nu, hd.i, hd.ob, hd.omega);
      satelliteMesh.position.copy(pos);
      updateHmTransitArrows(pos, nu, r, hd.a_t, hd.e_t);
      if (hohmannPhaseT >= halfT) hohmannGoToPhase(3);
      break;
    }
    case 3: break; // static at apogee with burn arrows — user presses Next
    case 4: {
      // Phase 4: animate target circular orbit — loops indefinitely
      if (hohmannAnimPlaying) hohmannPhaseT += hd.speedFactor * animSpeedMult * 0.016;
      const M   = ((hohmannPhaseT / hd.T_target) % 1) * 2 * Math.PI;
      const pos = orbitalTo3D(hd.r2, M, hd.i, hd.ob, hd.omega);
      satelliteMesh.position.copy(pos);
      updateHmTransitArrows(pos, M, hd.r2, hd.r2, 0);
      break;
    }
  }
}

// Shared speed control for Hohmann & bi-elliptic HUDs
function setAnimSpeed(mult) {
  animSpeedMult = mult;
  // Update active state in both HUDs
  [1, 2, 5, 10].forEach(m => {
    const hEl = document.getElementById('hann-spd-' + m);
    const bEl = document.getElementById('be-spd-'   + m);
    if (hEl) hEl.classList.toggle('active', m === mult);
    if (bEl) bEl.classList.toggle('active', m === mult);
  });
}

// ============= BI-ELLIPTIC TRANSFER =============

function openBiEllipticModal() {
  document.getElementById('be-modal').classList.add('visible');
  const { a, e } = orbitalElements;
  const r1Init = Math.round(a * (1 - e));
  document.getElementById('be-r1-input').value = r1Init;
  document.getElementById('be-h1-input').value = Math.round(r1Init - R_EARTH);
  // Default arrival: GEO
  const r3Default = 42164;
  document.getElementById('be-r3-input').value = r3Default;
  document.getElementById('be-h3-input').value = Math.round(r3Default - R_EARTH);
  // Default intermediate: 3× arrival or 4× departure, whichever is bigger
  const r2Default = Math.max(r3Default * 3, r1Init * 4);
  document.getElementById('be-r2-input').value = Math.round(r2Default);
  document.getElementById('be-h2-input').value = Math.round(r2Default - R_EARTH);
  updateBiEllipticModal();

  function syncFromR1() { const r=parseFloat(document.getElementById('be-r1-input').value); if(!isNaN(r)) document.getElementById('be-h1-input').value=Math.round(r-R_EARTH); updateBiEllipticModal(); }
  function syncFromH1() { const h=parseFloat(document.getElementById('be-h1-input').value); if(!isNaN(h)) document.getElementById('be-r1-input').value=Math.round(R_EARTH+h); updateBiEllipticModal(); }
  function syncFromR2() { const r=parseFloat(document.getElementById('be-r2-input').value); if(!isNaN(r)) document.getElementById('be-h2-input').value=Math.round(r-R_EARTH); updateBiEllipticModal(); }
  function syncFromH2() { const h=parseFloat(document.getElementById('be-h2-input').value); if(!isNaN(h)) document.getElementById('be-r2-input').value=Math.round(R_EARTH+h); updateBiEllipticModal(); }
  function syncFromR3() { const r=parseFloat(document.getElementById('be-r3-input').value); if(!isNaN(r)) document.getElementById('be-h3-input').value=Math.round(r-R_EARTH); updateBiEllipticModal(); }
  function syncFromH3() { const h=parseFloat(document.getElementById('be-h3-input').value); if(!isNaN(h)) document.getElementById('be-r3-input').value=Math.round(R_EARTH+h); updateBiEllipticModal(); }
  document.getElementById('be-r1-input').oninput = syncFromR1;
  document.getElementById('be-h1-input').oninput = syncFromH1;
  document.getElementById('be-r2-input').oninput = syncFromR2;
  document.getElementById('be-h2-input').oninput = syncFromH2;
  document.getElementById('be-r3-input').oninput = syncFromR3;
  document.getElementById('be-h3-input').oninput = syncFromH3;
}

function closeBiEllipticModal() {
  document.getElementById('be-modal').classList.remove('visible');
}

function _getBEParams() {
  const r1    = parseFloat(document.getElementById('be-r1-input').value) || 0;
  const r2int = parseFloat(document.getElementById('be-r2-input').value) || 0;
  const r3    = parseFloat(document.getElementById('be-r3-input').value) || 0;
  return { r1, r2int, r3 };
}

function updateBiEllipticModal() {
  const { r1, r2int, r3 } = _getBEParams();
  const warnEl = document.getElementById('be-warn');
  if (r3 <= r1) { warnEl.textContent = '⚠ r₃ must be greater than r₁.'; return; }
  if (r2int <= r3) { warnEl.textContent = '⚠ r₂ (intermediate) must be greater than r₃.'; return; }
  warnEl.textContent = '';

  const b = computeBiElliptic(r1, r2int, r3);
  document.getElementById('be-a1').textContent   = Math.round(b.a1) + ' km';
  document.getElementById('be-e1').textContent   = b.e1.toFixed(4);
  document.getElementById('be-a2').textContent   = Math.round(b.a2) + ' km';
  document.getElementById('be-e2').textContent   = b.e2.toFixed(4);
  document.getElementById('be-dv1').textContent  = b.dv1.toFixed(6) + ' km/s';
  document.getElementById('be-dv2').textContent  = b.dv2.toFixed(6) + ' km/s';
  document.getElementById('be-dv3').textContent  = Math.abs(b.dv3).toFixed(6) + ' km/s';
  document.getElementById('be-dvtot').textContent= b.dv_total.toFixed(6) + ' km/s';

  // Compare with Hohmann
  const h = computeHohmann(r1, r3);
  document.getElementById('be-hm-dvtot').textContent = h.dv_total.toFixed(6) + ' km/s';
  const ratio = r3 / r1;
  let note = '';
  const diff = b.dv_total - h.dv_total;
  if (diff < -1e-6) {
    note = `✅ Bi-elliptic saves ${Math.abs(diff).toFixed(4)} km/s vs Hohmann.`;
  } else {
    note = `⚠ Hohmann is ${Math.abs(diff).toFixed(4)} km/s cheaper (r₃/r₁ = ${ratio.toFixed(2)}).`;
  }
  if (ratio > 15.58)      note += ' r₃/r₁ > 15.58: bi-elliptic always wins.';
  else if (ratio < 11.94) note += ' r₃/r₁ < 11.94: Hohmann always wins.';
  else                     note += ` r₃/r₁ = ${ratio.toFixed(2)} ∈ [11.94, 15.58]: depends on r₂.`;
  document.getElementById('be-efficiency-note').textContent = note;
}

function _buildBeOrbitLine(a, e, i, ob, omega, color, nuStart, nuEnd, N) {
  const pts = [];
  for (let j = 0; j <= N; j++) {
    const nu = nuStart + (nuEnd - nuStart) * j / N;
    const r  = a * (1 - e * e) / (1 + e * Math.cos(nu));
    pts.push(orbitalTo3D(r, nu, i, ob, omega));
  }
  const geo  = new THREE.BufferGeometry().setFromPoints(pts);
  const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color, transparent: true, opacity: 0.88, dashSize: 0.14, gapSize: 0.07 }));
  line.computeLineDistances();
  earthGroup.add(line);
  return line;
}

function startBiEllipticAnim() {
  const { a, e, i, omega } = orbitalElements;
  const ob = effectiveRaan();
  const { r1, r2int, r3 } = _getBEParams();

  if (r3 <= r1)    { alert('r₃ must be greater than r₁.'); return; }
  if (r2int <= r3) { alert('r₂ (intermediate apogee) must be greater than r₃.'); return; }

  const b = computeBiElliptic(r1, r2int, r3);
  const T1_init = 2 * Math.PI * Math.sqrt(Math.pow(r1, 3) / MU);
  const speedFactor = Math.max(T1_init / 10, 300);

  beAnimData = {
    a_init: a, e_init: e, i, ob, omega,
    r1, r2int, r3,
    a1: b.a1, e1: b.e1,
    a2: b.a2, e2: b.e2,
    dv1: b.dv1, dv2: b.dv2, dv3: b.dv3, dv_total: b.dv_total,
    T1: b.T1, T2: b.T2, T3: b.T3, T1_init, speedFactor,
    v_c1: b.v_c1, v1_A: b.v1_A,
    v1_B_pre: b.v1_B_pre, v1_B_post: b.v1_B_post,
    v2_C_pre: b.v2_C_pre, v_c3: b.v_c3
  };

  // Hide main orbit objects
  if (orbitLine)           orbitLine.visible = false;
  if (perigeeMarker)       perigeeMarker.visible = false;
  if (apogeeMarker)        apogeeMarker.visible = false;
  if (ascendingNodeMarker) ascendingNodeMarker.visible = false;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  // trailLine is permanent in earthGroup; draw range already reset above
  if (eclipseSegmentLine){ earthGroup.remove(eclipseSegmentLine); eclipseSegmentLine = null; }
  if (orbitLine2)         orbitLine2.visible = false;
  if (satelliteMesh2)     satelliteMesh2.visible = false;
  if (trailLine2)        { earthGroup.remove(trailLine2); trailLine2 = null; trailCount2 = 0; _trailGeo2.setDrawRange(0, 0); }

  // Build transfer orbit lines
  // Ellipse 1 (yellow dashed): perigee r1 to apogee r2int (ν: 0 → π)
  beEllipse1Line = _buildBeOrbitLine(b.a1, b.e1, i, ob, omega, 0xffdd57, 0, Math.PI, 256);
  // Ellipse 2 (magenta dashed): apogee r2int to perigee r3 (ν: π → 2π)
  beEllipse2Line = _buildBeOrbitLine(b.a2, b.e2, i, ob, omega, 0xd060ff, Math.PI, 2 * Math.PI, 256);
  // Target circular orbit (cyan dashed)
  beTargetOrbitLine = _buildBeOrbitLine(r3, 0, i, ob, omega, 0x00ccff, 0, 2 * Math.PI, 256);

  // Create arrows
  beVelArrow = makeArrow(0x00ff88);
  beAccArrow = makeArrow(0xff4444);
  bePreBurnArrow  = makeArrow(0xffffff);
  bePostBurnArrow = makeArrow(0x00ccff);
  beDvArrow       = makeArrow(0xff8800);
  bePreBurnArrow.visible  = false;
  bePostBurnArrow.visible = false;
  beDvArrow.visible       = false;

  beAnimActive  = true;
  beAnimPhase   = 0;
  bePhaseT      = 0;
  beAnimPlaying = true;

  // HUD static values
  document.getElementById('be-hud-r1').textContent    = Math.round(r1) + ' km';
  document.getElementById('be-hud-r2').textContent    = Math.round(r2int) + ' km';
  document.getElementById('be-hud-r3').textContent    = Math.round(r3) + ' km';
  document.getElementById('be-hud-dv1').textContent   = b.dv1.toFixed(4) + ' km/s';
  document.getElementById('be-hud-dv2').textContent   = b.dv2.toFixed(4) + ' km/s';
  document.getElementById('be-hud-dv3').textContent   = Math.abs(b.dv3).toFixed(4) + ' km/s';
  document.getElementById('be-hud-dvtot').textContent = b.dv_total.toFixed(4) + ' km/s';
  document.getElementById('be-anim-hud').classList.add('visible');
  closeBiEllipticModal();
  document.getElementById('btn-bielliptic').classList.add('active');
  beGoToPhase(0);
}

function exitBiEllipticAnim() {
  beAnimActive = false;
  beAnimData   = null;
  setAnimSpeed(1);
  if (beEllipse1Line)    { earthGroup.remove(beEllipse1Line);    beEllipse1Line = null; }
  if (beEllipse2Line)    { earthGroup.remove(beEllipse2Line);    beEllipse2Line = null; }
  if (beTargetOrbitLine) { earthGroup.remove(beTargetOrbitLine); beTargetOrbitLine = null; }
  beVelArrow      = disposeArrow(beVelArrow);
  beAccArrow      = disposeArrow(beAccArrow);
  bePreBurnArrow  = disposeArrow(bePreBurnArrow);
  bePostBurnArrow = disposeArrow(bePostBurnArrow);
  beDvArrow       = disposeArrow(beDvArrow);
  document.getElementById('be-anim-hud').classList.remove('visible');
  document.getElementById('btn-bielliptic').classList.remove('active');
  buildOrbit();
  if (orbitLine2)     orbitLine2.visible = true;
  if (satelliteMesh2) satelliteMesh2.visible = true;
}

const BE_PHASE_NAMES = [
  '① Initial orbit', '② Burn 1', '③ Ellipse 1', '④ Burn 2', '⑤ Ellipse 2', '⑥ Burn 3', '⑦ Final orbit'
];
const BE_PHASE_STATUS = [
  'Satellite at departure orbit perigee (r₁). Ready for first burn.',
  '🔥 <b>Burn 1</b> — Prograde ΔV₁ at r₁. Accelerates into transfer ellipse 1 (perigee=r₁, apogee=r₂). Press <b>Next ▶</b> to start transfer.',
  'Climbing along transfer ellipse 1 toward intermediate apogee r₂. Velocity decreases as altitude rises.',
  '🔥 <b>Burn 2</b> — Prograde ΔV₂ at r₂. Raises the perigee from r₁ to r₃ (enters ellipse 2). Press <b>Next ▶</b> to descend.',
  'Descending along transfer ellipse 2 from r₂ toward arrival orbit r₃.',
  '🔥 <b>Burn 3</b> — Retrograde ΔV₃ at r₃. Decelerates to match circular velocity at r₃. Press <b>Next ▶</b> to complete.',
  '✅ <b>Transfer complete!</b> Satellite orbiting on target circular orbit at r₃.'
];

function updateBiEllipticAnimHUD() {
  const ph = beAnimPhase;
  for (let k = 0; k < 7; k++) {
    const el = document.getElementById('be-ph-' + k);
    if (el) el.className = 'be-ph' + (k < ph ? ' done' : k === ph ? ' active' : '');
  }
  document.getElementById('be-hud-status').innerHTML = BE_PHASE_STATUS[ph];
  const isBurn = (ph === 1 || ph === 3 || ph === 5);
  const pb = document.getElementById('be-play-btn');
  pb.style.display = isBurn ? 'none' : '';
  pb.textContent = beAnimPlaying ? '⏸ Pause' : '▶ Play';
  document.getElementById('be-prev-btn').disabled = (ph === 0);
  document.getElementById('be-next-btn').disabled = (ph === 6);

  const velRow = document.getElementById('be-vel-row');
  if (isBurn) {
    const bd = beAnimData;
    let pre, post, dv, retrograde = false;
    if (ph === 1) { pre = bd.v_c1;      post = bd.v1_A;      dv = bd.dv1; }
    if (ph === 3) { pre = bd.v1_B_pre;  post = bd.v1_B_post; dv = bd.dv2; }
    if (ph === 5) { pre = bd.v2_C_pre;  post = bd.v_c3;      dv = bd.dv3; retrograde = true; }
    const dvSign = retrograde ? '' : '+';
    velRow.innerHTML =
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#ffffff"></div><span style="color:#8899bb">v_pre =</span> <span class="hann-vel-val">${pre.toFixed(3)} km/s</span></div>` +
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#00ccff"></div><span style="color:#8899bb">v_post =</span> <span class="hann-vel-val">${post.toFixed(3)} km/s</span></div>` +
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#ff8800"></div><span style="color:#8899bb">ΔV =</span> <span class="hann-vel-val">${dvSign}${Math.abs(dv).toFixed(3)} km/s</span></div>`;
  } else {
    velRow.innerHTML = `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#00ff88"></div><span style="color:#8899bb">v =</span> <span class="hann-vel-val" id="be-v-cur">— km/s</span></div>`;
  }
}

function beGoToPhase(n) {
  if (!beAnimData) return;
  const bd = beAnimData;
  beAnimPhase = n;
  const isBurn = (n === 1 || n === 3 || n === 5);
  beAnimPlaying = !isBurn;

  if (n === 6) {
    // Start final orbit at perigee (ν=0 direction)
    bePhaseT = 0;
    orbitalElements.a = bd.r3;
    orbitalElements.e = 0;
    j2RaanOffset = 0;
    trailCount = 0; _trailGeo.setDrawRange(0, 0);
    updateSliders();
    updateDisplayValues();
    buildOrbit();
  } else {
    bePhaseT = 0;
  }

  // Arrow visibility
  if (beVelArrow)      beVelArrow.visible      = !isBurn;
  if (beAccArrow)      beAccArrow.visible      = !isBurn;
  if (bePreBurnArrow)  bePreBurnArrow.visible  = isBurn;
  if (bePostBurnArrow) bePostBurnArrow.visible = isBurn;
  if (beDvArrow)       beDvArrow.visible       = isBurn;

  if (isBurn) {
    // Determine burn position and parameters
    let nu_burn, e_orb, a_orb, v_pre, v_post, dv, retrograde = false;
    if (n === 1) { // at r1, perigee of ellipse 1
      nu_burn = 0;         e_orb = bd.e_init; a_orb = bd.a_init;
      v_pre = bd.v_c1;    v_post = bd.v1_A;    dv = bd.dv1;
    } else if (n === 3) { // at r2int, apogee of ellipse 1
      nu_burn = Math.PI;   e_orb = bd.e1;       a_orb = bd.a1;
      v_pre = bd.v1_B_pre; v_post = bd.v1_B_post; dv = bd.dv2;
    } else { // n === 5, at r3, perigee of ellipse 2
      nu_burn = 0;         e_orb = bd.e2;       a_orb = bd.a2;
      v_pre = bd.v2_C_pre; v_post = bd.v_c3;    dv = bd.dv3; retrograde = true;
    }

    const satPos   = orbitalTo3D(n === 3 ? bd.r2int : (n === 5 ? bd.r3 : bd.r1), nu_burn, bd.i, bd.ob, bd.omega);
    const velDir   = velocityDirAtNu(nu_burn, e_orb, bd.i, bd.ob, bd.omega);
    satelliteMesh.position.copy(satPos);
    const worldPos = earthGroup.localToWorld(satPos.clone());
    const S = 0.30;
    const preLen  = Math.max(v_pre  * S, 0.4);
    const postLen = Math.max(v_post * S, 0.4);
    const dvLen   = Math.max(Math.abs(dv) * S, 0.2);
    setArrow(bePreBurnArrow,  worldPos, velDir, preLen);
    setArrow(bePostBurnArrow, worldPos, velDir, postLen);
    // ΔV arrow: prograde for burns 1&2, retrograde (negated dir) for burn 3
    const dvDir = retrograde ? velDir.clone().negate() : velDir.clone();
    const dvOrigin = retrograde
      ? worldPos.clone()
      : worldPos.clone().addScaledVector(velDir, preLen);
    setArrow(beDvArrow, dvOrigin, dvDir, dvLen);
  }
  updateBiEllipticAnimHUD();
}

function beNextPhase() { if (beAnimPhase < 6) beGoToPhase(beAnimPhase + 1); }
function bePrevPhase() { if (beAnimPhase > 0) beGoToPhase(beAnimPhase - 1); }
function bePlayPause() {
  beAnimPlaying = !beAnimPlaying;
  document.getElementById('be-play-btn').textContent = beAnimPlaying ? '⏸ Pause' : '▶ Play';
}

function updateBeTransitArrows(satPos, nu, r, a, e) {
  const bd = beAnimData;
  if (!bd) return;
  try {
    const v_kmS  = Math.sqrt(Math.max(0, MU * (2 / r - 1 / a)));
    const g_kmS2 = MU / (r * r);
    const velLen = Math.max(v_kmS  * 0.30, 0.3);
    const accLen = Math.max(g_kmS2 * 240,  0.3);
    const vxp = -Math.sin(nu), vyp = e + Math.cos(nu);
    const vmag = Math.sqrt(vxp * vxp + vyp * vyp);
    if (vmag < 1e-10) return;
    const velDir = perifocalToScene(vxp / vmag, vyp / vmag, bd.i, bd.ob, bd.omega).normalize();
    const worldPos = earthGroup.localToWorld(satPos.clone());
    const earthPos = new THREE.Vector3();
    earthGroup.getWorldPosition(earthPos);
    const accDir = earthPos.clone().sub(worldPos).normalize();
    setArrow(beVelArrow, worldPos, velDir, velLen);
    setArrow(beAccArrow, worldPos, accDir, accLen);
    const vcEl = document.getElementById('be-v-cur');
    if (vcEl) vcEl.textContent = v_kmS.toFixed(3) + ' km/s  |  h = ' + Math.round(r - R_EARTH) + ' km';
  } catch(err) { console.warn('BeTransit error:', err); }
}

// Called every frame when beAnimActive
function updateBiEllipticAnim() {
  const bd = beAnimData;
  if (!bd) return;

  switch (beAnimPhase) {
    case 0: { // Static at r1 perigee, auto-advance after ~2.5s
      const pos = orbitalTo3D(bd.r1, 0, bd.i, bd.ob, bd.omega);
      satelliteMesh.position.copy(pos);
      updateBeTransitArrows(pos, 0, bd.r1, bd.a_init, bd.e_init);
      bePhaseT++;
      if (bePhaseT > 150) beGoToPhase(1);
      break;
    }
    case 1: break; // static at r1, burn arrows — user presses Next
    case 2: { // Transit on ellipse 1: r1 (ν=0) → r2int (ν=π)
      if (beAnimPlaying) bePhaseT += bd.speedFactor * animSpeedMult * 0.016;
      const halfT = bd.T1 / 2;
      const tFrac = Math.min(bePhaseT / halfT, 1.0);
      const M   = tFrac * Math.PI;
      const E   = solveKepler(M, bd.e1);
      const nu  = trueAnomalyFromE(E, bd.e1);
      const r   = bd.a1 * (1 - bd.e1 * bd.e1) / (1 + bd.e1 * Math.cos(nu));
      const pos = orbitalTo3D(r, nu, bd.i, bd.ob, bd.omega);
      satelliteMesh.position.copy(pos);
      updateBeTransitArrows(pos, nu, r, bd.a1, bd.e1);
      if (bePhaseT >= halfT) beGoToPhase(3);
      break;
    }
    case 3: break; // static at r2int, burn arrows — user presses Next
    case 4: { // Transit on ellipse 2: r2int (ν=π) → r3 (ν=2π)
      if (beAnimPlaying) bePhaseT += bd.speedFactor * animSpeedMult * 0.016;
      const halfT = bd.T2 / 2;
      const tFrac = Math.min(bePhaseT / halfT, 1.0);
      // M goes from π to 2π (apogee → perigee of ellipse 2)
      const M   = Math.PI + tFrac * Math.PI;
      const E   = solveKepler(M, bd.e2);
      const nu  = trueAnomalyFromE(E, bd.e2);
      const r   = bd.a2 * (1 - bd.e2 * bd.e2) / (1 + bd.e2 * Math.cos(nu));
      const pos = orbitalTo3D(r, nu, bd.i, bd.ob, bd.omega);
      satelliteMesh.position.copy(pos);
      updateBeTransitArrows(pos, nu, r, bd.a2, bd.e2);
      if (bePhaseT >= halfT) beGoToPhase(5);
      break;
    }
    case 5: break; // static at r3, burn arrows — user presses Next
    case 6: { // Final circular orbit at r3, loops indefinitely
      if (beAnimPlaying) bePhaseT += bd.speedFactor * animSpeedMult * 0.016;
      const M   = ((bePhaseT / bd.T3) % 1) * 2 * Math.PI;
      const pos = orbitalTo3D(bd.r3, M, bd.i, bd.ob, bd.omega);
      satelliteMesh.position.copy(pos);
      updateBeTransitArrows(pos, M, bd.r3, bd.r3, 0);
      break;
    }
  }
}

// ============= TLE IMPORT =============

function openTLEModal() {
  document.getElementById('tle-modal').classList.add('visible');
  document.getElementById('tle-error').textContent = '';
  document.getElementById('tle-parsed').textContent = '';
  document.getElementById('tle-apply-btn').disabled = false;
  // Live parse on textarea input
  const ta = document.getElementById('tle-textarea');
  ta.oninput = () => previewTLE(ta.value);
}

function closeTLEModal() {
  document.getElementById('tle-modal').classList.remove('visible');
}

function previewTLE(text) {
  const parsed = getTLEFromText(text);
  const errEl = document.getElementById('tle-error');
  const preEl = document.getElementById('tle-parsed');
  const applyBtn = document.getElementById('tle-apply-btn');
  if (!parsed) {
    errEl.textContent = 'Could not parse TLE — check format.';
    preEl.textContent = '';
    applyBtn.disabled = true;
  } else {
    errEl.textContent = '';
    const hp = (parsed.a * (1 - parsed.e) - R_EARTH).toFixed(0);
    const ha = (parsed.a * (1 + parsed.e) - R_EARTH).toFixed(0);
    preEl.textContent =
      'a = ' + Math.round(parsed.a) + ' km  |  e = ' + parsed.e.toFixed(4) +
      '  |  i = ' + parsed.i.toFixed(2) + '°\n' +
      'Ω = ' + parsed.omega_big.toFixed(2) + '°  |  ω = ' + parsed.omega.toFixed(2) + '°\n' +
      'h_p = ' + hp + ' km  |  h_a = ' + ha + ' km';
    applyBtn.disabled = false;
  }
}

function applyTLEFromModal() {
  const text = document.getElementById('tle-textarea').value;
  const parsed = parseTLEFull(text);
  if (!parsed) return;
  Object.assign(orbitalElements, { a: parsed.a, e: parsed.e, i: parsed.i, omega_big: parsed.omega_big, omega: parsed.omega, M0: parsed.M0 });
  currentTLEData = parsed;
  j2RaanOffset = 0.0;
  animTime = 0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  // Set epoch and GAST unconditionally from the parsed TLE — works even without satellite.js
  if (parsed.epochMs) {
    simEpochMs   = parsed.epochMs;
    earthRotEpoch = _computeGAST_rad(simEpochMs);
  }
  // Init SGP4 if satellite.js is available (will re-confirm simEpochMs/earthRotEpoch)
  if (parsed.line1 && parsed.line2) initSGP4(parsed.line1, parsed.line2);
  updateSliders();
  updateDisplayValues();
  setActivePreset('CUSTOM');
  buildOrbit();
  // Show name badge
  const badge = document.getElementById('tle-name-badge');
  badge.textContent = '🛰 ' + parsed.name;
  badge.classList.add('visible');
  // Save to history
  saveTLEToHistory(parsed);
  closeTLEModal();
}

// ---- TLE Badge ----
function clearTLEBadge() {
  currentTLEData = null;
  const badge = document.getElementById('tle-name-badge');
  if (badge) badge.classList.remove('visible');
}

// ---- TLE Info Modal ----
function openTLEInfo() {
  if (!currentTLEData) { _showActionToast('Aucun TLE chargé — utilisez 📚 TLE Lib'); return; }
  const d = currentTLEData;
  const hp    = (d.a * (1 - d.e) - R_EARTH).toFixed(0);
  const ha    = (d.a * (1 + d.e) - R_EARTH).toFixed(0);
  const T_min = (2 * Math.PI * Math.sqrt(Math.pow(d.a, 3) / MU) / 60).toFixed(2);
  document.getElementById('tle-info-title').textContent = '📡 ' + d.name;
  const rows = [
    ['TLE METADATA', null],
    ['Satellite No.', d.satNum || '—'],
    ['Classification', d.classification === 'U' ? 'Unclassified' : (d.classification || '—')],
    ['COSPAR ID', d.cospar || '—'],
    ['Epoch', d.epochStr || d.epoch || '—'],
    ['Mean Motion', d.n_rev_day + ' rev/day'],
    ['Revolution No.', d.revNum.toLocaleString()],
    ['BSTAR drag', d.bstar || '—'],
    ['ṅ (ndot)', d.ndot || '—'],
    ['Elem. Set No.', d.elsetNum || '—'],
    ['ORBITAL ELEMENTS', null],
    ['Semi-major axis a', Math.round(d.a) + ' km'],
    ['Eccentricity e', d.e.toFixed(6)],
    ['Inclination i', d.i.toFixed(4) + '°'],
    ['RAAN Ω', d.omega_big.toFixed(4) + '°'],
    ['Arg. of Perigee ω', d.omega.toFixed(4) + '°'],
    ['Mean Anomaly M₀', d.M0.toFixed(4) + '°'],
    ['DERIVED', null],
    ['Perigee altitude', hp + ' km'],
    ['Apogee altitude', ha + ' km'],
    ['Orbital period', T_min + ' min'],
  ];
  const container = document.getElementById('tle-info-rows');
  container.innerHTML = rows.map(([lbl, val]) =>
    val === null
      ? `<div class="tle-info-section-title">${lbl}</div>`
      : `<div class="tle-info-row"><span class="tle-info-label">${lbl}</span><span class="tle-info-value">${val}</span></div>`
  ).join('');
  document.getElementById('tle-info-modal').classList.add('visible');
}

function closeTLEInfo() {
  document.getElementById('tle-info-modal').classList.remove('visible');
}

// ---- TLE History ----
function saveTLEToHistory(data) {
  tleHistory = tleHistory.filter(h => !(h.name === data.name && h.epoch === data.epoch));
  tleHistory.unshift({ name: data.name, satNum: data.satNum, epochStr: data.epochStr, epoch: data.epoch, rawTLE: data.rawTLE });
  if (tleHistory.length > 20) tleHistory = tleHistory.slice(0, 20);
  localStorage.setItem('tle-history', JSON.stringify(tleHistory));
}

// ---- TLE Folder Access (File System Access API) ----

// Parse all TLE 3-line (or 2-line) sets found inside a text block.
function _parseTLEsFromText(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  const results = [];
  for (let i = 0; i < lines.length; i++) {
    // 3-line: name / line1 / line2
    if (i + 2 < lines.length && lines[i+1].startsWith('1 ') && lines[i+2].startsWith('2 ')) {
      const raw = `${lines[i]}\n${lines[i+1]}\n${lines[i+2]}`;
      const p = parseTLEFull(raw);
      if (p) { results.push(p); i += 2; continue; }
    }
    // 2-line: line1 / line2
    if (lines[i].startsWith('1 ') && i + 1 < lines.length && lines[i+1].startsWith('2 ')) {
      const raw = `${lines[i]}\n${lines[i+1]}`;
      const p = parseTLEFull(raw);
      if (p) { results.push(p); i += 1; continue; }
    }
  }
  return results;
}

async function openTLEFolderPicker() {
  if (!window.showDirectoryPicker) {
    _showActionToast('⚠ Votre navigateur ne supporte pas l\'accès aux dossiers locaux (utilisez Chrome/Edge)');
    return;
  }
  try {
    _tleFolderHandle = await window.showDirectoryPicker({ mode: 'read' });
    document.getElementById('tle-folder-name').textContent = _tleFolderHandle.name;
    document.getElementById('tle-folder-rescan-btn').style.display = '';
    await _tleScanFolder(_tleFolderHandle);
  } catch(e) {
    if (e.name !== 'AbortError') _showActionToast('⚠ Impossible d\'ouvrir le dossier — ' + e.message);
  }
}

async function _tleFolderRescan() {
  if (!_tleFolderHandle) return;
  _showActionToast('🔄 Actualisation du dossier…');
  await _tleScanFolder(_tleFolderHandle);
}

async function _tleScanFolder(dirHandle) {
  const found = [];
  const EXTENSIONS = ['.tle', '.txt', '.3le', '.dat'];
  try {
    for await (const [name, entry] of dirHandle.entries()) {
      if (entry.kind !== 'file') continue;
      const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
      if (!EXTENSIONS.includes(ext)) continue;
      try {
        const file = await entry.getFile();
        const text = await file.text();
        const parsed = _parseTLEsFromText(text);
        parsed.forEach(p => found.push({ ...p, fileName: name }));
      } catch(e) {
        console.warn('[TLE Folder] cannot read', name, e);
      }
    }
  } catch(e) {
    _showActionToast('⚠ Erreur de lecture du dossier — ' + e.message);
    return;
  }
  _tleFolderTLEs = found;
  renderTLEHistory();
  const n = found.length;
  _showActionToast(`📂 ${n} TLE${n !== 1 ? 's' : ''} trouvé${n !== 1 ? 's' : ''} dans "${dirHandle.name}"`);
}

function _tleFolderAddToHistory(idx) {
  const item = _tleFolderTLEs[idx];
  if (!item) return;
  saveTLEToHistory(item);
  renderTLEHistory();
  _showActionToast(`✅ "${item.name}" ajouté à l'historique`);
}

function openTLEHistory() {
  renderTLEHistory();
  document.getElementById('tle-history-modal').classList.add('visible');
}

function closeTLEHistory() {
  document.getElementById('tle-history-modal').classList.remove('visible');
}

let _histSelected = new Set();   // indices of selected history items

function renderTLEHistory() {
  const list = document.getElementById('tle-hist-list');
  _histSelected.clear();
  _histUpdateSelBtn();

  let html = '';

  // ---- Folder TLEs section ----
  if (_tleFolderTLEs.length > 0) {
    html += `<div class="tle-section-label">📂 Dossier<span class="tle-folder-count">${_tleFolderTLEs.length}</span></div>`;
    html += _tleFolderTLEs.map((h, idx) =>
      `<div class="tle-hist-item folder-item" onclick="_tleFolderLoad(${idx})">
        <div style="flex:1;min-width:0;">
          <div class="tle-hist-name">🛰 ${h.name}</div>
          <div class="tle-hist-epoch">${h.epochStr || h.satNum || ''} — <em style="color:#667">${h.fileName}</em></div>
        </div>
        <button class="tle-folder-add" onclick="event.stopPropagation();_tleFolderAddToHistory(${idx})" title="Ajouter à l'historique">＋</button>
      </div>`
    ).join('');
  }

  // ---- History section ----
  if (tleHistory.length > 0) {
    html += `<div class="tle-section-label" style="margin-top:${_tleFolderTLEs.length > 0 ? '14px' : '0'}">📋 Historique<span class="tle-folder-count" style="background:rgba(60,130,255,0.18);color:#6699ff">${tleHistory.length}</span></div>`;
    html += tleHistory.map((h, idx) =>
      `<div class="tle-hist-item" id="thist-${idx}" onclick="_histRowClick(event,${idx})">
        <input type="checkbox" class="tle-hist-cb" onclick="event.stopPropagation()" onchange="_histCheck(${idx},this.checked)">
        <div style="flex:1;min-width:0;">
          <div class="tle-hist-name">🛰 ${h.name}</div>
          <div class="tle-hist-epoch">${h.epochStr || h.satNum || ''}</div>
        </div>
        <button class="tle-hist-del" onclick="event.stopPropagation();deleteTLEFromHistory(${idx})" title="Remove">✕</button>
      </div>`
    ).join('');
  }

  if (!html) {
    html = '<div class="tle-hist-empty">Ouvrez un dossier TLE ou importez un TLE via le bouton "TLE".</div>';
  }

  list.innerHTML = html;
}

function _tleFolderLoad(idx) {
  const h = _tleFolderTLEs[idx];
  if (!h) return;
  Object.assign(orbitalElements, { a: h.a, e: h.e, i: h.i, omega_big: h.omega_big, omega: h.omega, M0: h.M0 });
  currentTLEData = h;
  j2RaanOffset = 0.0;
  animTime = 0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  if (h.epochMs) { simEpochMs = h.epochMs; earthRotEpoch = _computeGAST_rad(simEpochMs); }
  if (h.line1 && h.line2) initSGP4(h.line1, h.line2);
  updateSliders();
  updateDisplayValues();
  setActivePreset('CUSTOM');
  buildOrbit();
  const badge = document.getElementById('tle-name-badge');
  badge.textContent = '🛰 ' + h.name;
  badge.classList.add('visible');
  saveTLEToHistory(h);
  closeTLEHistory();
}

function _histRowClick(e, idx) {
  // Click on row body (not checkbox, not del): load directly
  if (e.target.classList.contains('tle-hist-cb') || e.target.classList.contains('tle-hist-del')) return;
  loadTLEFromHistory(idx);
}

function _histCheck(idx, checked) {
  if (checked) _histSelected.add(idx);
  else         _histSelected.delete(idx);
  const row = document.getElementById('thist-' + idx);
  if (row) row.classList.toggle('hist-selected', checked);
  _histUpdateSelBtn();
}

function _histUpdateSelBtn() {
  const btn = document.getElementById('tle-hist-load-sel-btn');
  if (!btn) return;
  const n = _histSelected.size;
  btn.textContent = n > 0 ? `🪐 Show ${n} orbit${n > 1 ? 's' : ''}` : '🪐 Show orbits';
  btn.disabled    = n === 0;
}

function _histLoadSelected() {
  if (_histSelected.size === 0) return;
  _spbClearAllOrbits();
  _setMainOrbitVisible(false);
  let added = 0;
  _histSelected.forEach(idx => {
    const h = tleHistory[idx];
    if (!h?.rawTLE) return;
    const p = parseTLEFull(h.rawTLE);
    if (!p) return;
    const noradId = p.satNum || ('hist_' + idx);
    const color   = SPB_COLORS[_spbColorIdx % SPB_COLORS.length];
    _spbColorIdx++;
    const s = { name: p.name, noradId, intlDesig: '', intlRaw: '', l1: p.line1, l2: p.line2 };
    _spbSelected.set(noradId, { s, color });
    _spbGetParsed(noradId, s);
    if (!_spbOrbitLines.has(noradId)) {
      const line = _spbBuildOrbitLine(s, color);
      if (line) _spbOrbitLines.set(noradId, line);
    }
    if (!_spbSatMeshes.has(noradId)) {
      _spbSatMeshes.set(noradId, _spbBuildSatMesh(color));
    }
    added++;
  });
  _spbUpdateOrbitsBadge();
  _gtUpdateLegend();
  closeTLEHistory();
  _showActionToast(`🪐 ${added} orbit${added !== 1 ? 's' : ''} shown`);
}

function loadTLEFromHistory(idx) {
  const h = tleHistory[idx];
  if (!h || !h.rawTLE) return;
  const parsed = parseTLEFull(h.rawTLE);
  if (!parsed) return;
  Object.assign(orbitalElements, { a: parsed.a, e: parsed.e, i: parsed.i, omega_big: parsed.omega_big, omega: parsed.omega, M0: parsed.M0 });
  currentTLEData = parsed;
  j2RaanOffset = 0.0;
  animTime = 0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  if (parsed.epochMs) { simEpochMs = parsed.epochMs; earthRotEpoch = _computeGAST_rad(simEpochMs); }
  if (parsed.line1 && parsed.line2) initSGP4(parsed.line1, parsed.line2);
  updateSliders();
  updateDisplayValues();
  setActivePreset('CUSTOM');
  buildOrbit();
  const badge = document.getElementById('tle-name-badge');
  badge.textContent = '🛰 ' + parsed.name;
  badge.classList.add('visible');
  closeTLEHistory();
}

function deleteTLEFromHistory(idx) {
  tleHistory.splice(idx, 1);
  localStorage.setItem('tle-history', JSON.stringify(tleHistory));
  renderTLEHistory();
}

function clearTLEHistory() {
  tleHistory = [];
  localStorage.removeItem('tle-history');
  renderTLEHistory();
}

// ============= TLE GUIDE =============
const _TLE_GUIDE_SAMPLE = `ISS (ZARYA)\n1 25544U 98067A   24001.50000000  .00002182  00000-0  40215-4 0  9993\n2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432900`;

const _TLG_FIELDS_L1 = [
  { id:'tlg-ln',   name:'Line Number',                                    cols:'0',      color:'#778899', desc:'Always "1" to identify Line 1.', example:'1' },
  { id:'tlg-sat',  name:'Satellite Number',                               cols:'2 – 6',  color:'#ffdd57', desc:'Unique catalog number assigned by NORAD/USSPACECOM. The ISS is object 25544. Numbers are assigned in order of discovery/launch.', example:'25544' },
  { id:'tlg-cls',  name:'Classification',                                 cols:'7',      color:'#ff8800', desc:'U = Unclassified · C = Classified · S = Secret. Nearly all public TLEs are U.', example:'U' },
  { id:'tlg-cos',  name:'International Designator',                       cols:'9 – 16', color:'#00e5a0', desc:'COSPAR format YYLLLPPP: YY = last 2 digits of launch year, LLL = launch number of that year, PPP = piece of that launch. "98067A" = 1998, 67th launch, piece A (the ISS module).', example:'98067A' },
  { id:'tlg-ep',   name:'Epoch Year & Julian Day Fraction',               cols:'18 – 31',color:'#3c8aff', desc:'YYDDD.DDDDDDDD — 2-digit year + fractional day of year. "24001.5" = January 1, 2024 at 12:00:00 UTC. This is the reference time for all orbital elements.', example:'24001.50000000' },
  { id:'tlg-nd',   name:'1st Derivative of Mean Motion (Ballistic Coeff)',cols:'33 – 42',color:'#c07fff', desc:'dn/dt ÷ 2 in rev/day². Measures atmospheric drag deceleration rate. Implicit leading decimal point. Used by SGP4 to model orbit decay.', example:'.00002182' },
  { id:'tlg-ndd',  name:'2nd Derivative of Mean Motion (usually blank)',  cols:'44 – 51',color:'#ff9955', desc:'d²n/dt² ÷ 6 in rev/day³. Compact notation: "00000-0" = 0.00000×10⁰. Almost always zero — SGP4 does not use this term.', example:'00000-0' },
  { id:'tlg-bs',   name:'Drag Term or Radiation Pressure Coefficient',    cols:'53 – 60',color:'#ff4466', desc:'BSTAR drag coefficient for the SGP4 model. Compact notation: "40215-4" = 0.40215×10⁻⁴. Units: R⊕⁻¹ (inverse Earth radii). Critical for predicting LEO decay.', example:'40215-4' },
  { id:'tlg-et',   name:'Ephemeris Type',                                 cols:'62',     color:'#66aacc', desc:'Type of ephemeris used. Almost always 0 (SGP/SGP4). The "0" you see just before the element set number (e.g. "0  999") is this field — not part of the element set number.', example:'0' },
  { id:'tlg-eset', name:'Element Set Number',                             cols:'64 – 67',color:'#88bbff', desc:'Counter incremented each time the orbital elements are updated for this object. Right-justified in 4 characters. Useful to know if a TLE is more recent than another.', example:'999' },
  { id:'tlg-ck',   name:'Checksum',                                       cols:'68',     color:'#445566', desc:'Modulo-10 sum of all digits plus 1 for each minus sign on the line. Used to detect data corruption or transmission errors.', example:'3' },
];

const _TLG_FIELDS_L2 = [
  { id:'tlg-ln',   name:'Line Number',                                    cols:'0',      color:'#778899', desc:'Always "2" to identify Line 2.', example:'2' },
  { id:'tlg-sat',  name:'Satellite Number',                               cols:'2 – 6',  color:'#ffdd57', desc:'Same as Line 1 — used to verify both lines belong to the same satellite.', example:'25544' },
  { id:'tlg-inc',  name:'Inclination  i',                                 cols:'8 – 15', color:'#ff4466', desc:'Angle between the orbital plane and Earth\'s equatorial plane. 0° = equatorial, 90° = polar, ~98° = Sun-synchronous (retrograde). Determines the latitude range the satellite overflies.', example:'51.6416°' },
  { id:'tlg-raan', name:'Right Ascension of the Ascending Node  Ω',      cols:'17 – 24',color:'#ff8800', desc:'Angle measured in the equatorial plane from the vernal equinox (♈) to the ascending node. Orients the orbital plane around Earth\'s polar axis. Drifts due to J₂ oblateness perturbation.', example:'247.4627°' },
  { id:'tlg-ecc',  name:'Eccentricity  e',                                cols:'26 – 32',color:'#ffdd57', desc:'7 digits with an implied leading decimal point. "0006703" → e = 0.0006703. Ranges from 0 (circle) to <1 (ellipse). Value 1 would be a parabolic escape trajectory.', example:'0.0006703' },
  { id:'tlg-argp', name:'Argument of Perigee  ω',                        cols:'34 – 41',color:'#00e5a0', desc:'Angle in the orbital plane from the ascending node to perigee. Orients the ellipse within its plane. Combines with RAAN to fix the 3D orientation of the orbit.', example:'130.5360°' },
  { id:'tlg-ma',   name:'Mean Anomaly  M₀',                              cols:'43 – 50',color:'#3c8aff', desc:'The satellite\'s angular position at epoch on a fictitious circular orbit of the same period. Starting point for solving Kepler\'s equation: M = E − e·sin E → true anomaly.', example:'325.0288°' },
  { id:'tlg-mm',   name:'Mean Motion  n',                                cols:'52 – 62',color:'#c07fff', desc:'Revolutions per day (sidereal day = 86164.1 s). Directly gives the semi-major axis via Kepler\'s 3rd law: a = ∛(μ / n²_rad). 15.5 rev/day ≈ LEO at ~400 km.', example:'15.5037 rev/day' },
  { id:'tlg-rev',  name:'Revolution Number at Epoch & Checksum',         cols:'63 – 68',color:'#88bbff', desc:'Col 63–67: orbit count at epoch, incremented each time the satellite passes the ascending node. Tracks satellite age and TLE continuity. Col 68: checksum.', example:'43290  0' },
  { id:'tlg-ck',   name:'Checksum',                                       cols:'68',     color:'#445566', desc:'Modulo-10 sum of digits and minus signs on Line 2. Validates data integrity.', example:'0' },
];

function _tlgColorizeLine(line, map) {
  const cls = new Array(line.length).fill('tlg-dim');
  for (const [s,e,c] of map) for (let i=s; i<=e && i<line.length; i++) cls[i]=c;
  let html='', i=0;
  while (i < line.length) {
    let j=i; while (j < line.length && cls[j] === cls[i]) j++;
    const fid = cls[i];
    html += `<span class="${fid}" data-field="${fid}">${line.substring(i,j).replace(/&/g,'&amp;').replace(/</g,'&lt;')}</span>`;
    i=j;
  }
  return html;
}
function _tlgColorizeL1(line) {
  return _tlgColorizeLine(line, [
    [0,0,'tlg-ln'],[2,6,'tlg-sat'],[7,7,'tlg-cls'],[9,16,'tlg-cos'],
    [18,31,'tlg-ep'],[33,42,'tlg-nd'],[44,51,'tlg-ndd'],[53,60,'tlg-bs'],
    [62,62,'tlg-et'],[64,67,'tlg-eset'],[68,68,'tlg-ck']
  ]);
}
function _tlgColorizeL2(line) {
  return _tlgColorizeLine(line, [
    [0,0,'tlg-ln'],[2,6,'tlg-sat'],[8,15,'tlg-inc'],[17,24,'tlg-raan'],
    [26,32,'tlg-ecc'],[34,41,'tlg-argp'],[43,50,'tlg-ma'],[52,62,'tlg-mm'],
    [63,67,'tlg-rev'],[68,68,'tlg-ck']
  ]);
}

let _tlgActiveField = null;

function openTLEGuide() {
  const raw = (typeof currentTLEData !== 'undefined' && currentTLEData && currentTLEData.rawTLE)
    ? currentTLEData.rawTLE : _TLE_GUIDE_SAMPLE;
  const lines = raw.trim().split('\n').map(l=>l.trim()).filter(l=>l.length>0);
  let l0='', l1='', l2='';
  if (lines.length >= 3) { l0=lines[0]; l1=lines[1]; l2=lines[2]; }
  else if (lines.length === 2) { l1=lines[0]; l2=lines[1]; }

  document.getElementById('tlg-l0').textContent = l0 || '(no name line)';
  document.getElementById('tlg-l1').innerHTML = l1 ? _tlgColorizeL1(l1) : '';
  document.getElementById('tlg-l2').innerHTML = l2 ? _tlgColorizeL2(l2) : '';

  // Column ruler
  let row1='', row2='';
  for (let i=0; i<69; i++) { row1 += i%10===0 ? String(Math.floor(i/10)) : (i%5===0?'·':' '); row2 += i%10; }
  document.getElementById('tlg-ruler-wrap').textContent = row1 + '\n' + row2;

  _tlgBuildPanel();
  _tlgActiveField = null;

  // Hover listeners on TLE spans
  document.querySelectorAll('#tlg-tle-box span[data-field]').forEach(span => {
    const fid = span.dataset.field;
    if (!fid || fid === 'tlg-dim' || fid === 'tlg-ck') return;
    span.addEventListener('mouseenter', () => {
      document.querySelectorAll(`#tlgp-fields [data-field="${fid}"]`).forEach(d => d.classList.add('tlgp-hover'));
    });
    span.addEventListener('mouseleave', () => {
      if (_tlgActiveField !== fid)
        document.querySelectorAll(`#tlgp-fields [data-field="${fid}"]`).forEach(d => d.classList.remove('tlgp-hover'));
    });
    span.addEventListener('click', () => tlgHighlight(fid, null));
  });

  document.getElementById('tle-guide-overlay').classList.add('visible');
}

function closeTLEGuide() {
  document.getElementById('tle-guide-overlay').classList.remove('visible');
  _tlgActiveField = null;
}

function _tlgBuildPanel() {
  const container = document.getElementById('tlgp-fields');
  container.innerHTML = '';

  // Line 0 entry
  const h0 = document.createElement('div'); h0.className='tlgp-section-title'; h0.textContent='Line 0 — Name of Satellite (11 characters)'; container.appendChild(h0);
  const d0 = document.createElement('div'); d0.className='tlgp-field';
  d0.innerHTML = `<div class="tlgp-swatch" style="background:#aabbcc"></div><div class="tlgp-info"><div class="tlgp-name" style="color:#aabbcc">Common Name</div><div class="tlgp-cols">optional line</div><div class="tlgp-desc">Added by databases (CelesTrak, Space-Track) for human readability. Not part of the official TLE standard and not used for orbital propagation.</div></div>`;
  container.appendChild(d0);

  const h1 = document.createElement('div'); h1.className='tlgp-section-title'; h1.textContent='Line 1 — Propagation Parameters'; container.appendChild(h1);
  for (const f of _TLG_FIELDS_L1) _tlgAddFieldRow(container, f);

  const h2 = document.createElement('div'); h2.className='tlgp-section-title'; h2.textContent='Line 2 — Keplerian Orbital Elements'; container.appendChild(h2);
  for (const f of _TLG_FIELDS_L2) _tlgAddFieldRow(container, f);
}

function _tlgAddFieldRow(container, f) {
  const div = document.createElement('div');
  div.className = 'tlgp-field';
  div.dataset.field = f.id;
  div.innerHTML = `<div class="tlgp-swatch" style="background:${f.color}"></div><div class="tlgp-info"><div class="tlgp-name" style="color:${f.color}">${f.name}</div><div class="tlgp-cols">col. ${f.cols}</div><div class="tlgp-desc">${f.desc}</div><div class="tlgp-val" style="color:${f.color}">e.g. ${f.example}</div></div>`;
  div.addEventListener('click', () => tlgHighlight(f.id, div));
  container.appendChild(div);
}

function tlgHighlight(fieldId, panelDiv) {
  // If clicking the already-active field → deselect
  if (_tlgActiveField === fieldId) {
    _tlgClearHighlight(); _tlgActiveField = null; return;
  }
  _tlgClearHighlight();
  _tlgActiveField = fieldId;
  document.querySelectorAll(`#tlg-tle-box span[data-field="${fieldId}"]`).forEach(s => s.classList.add('tlg-hl'));
  const rows = document.querySelectorAll(`#tlgp-fields [data-field="${fieldId}"]`);
  rows.forEach(d => { d.classList.add('active'); d.classList.remove('tlgp-hover'); });
  if (rows.length > 0) rows[0].scrollIntoView({ behavior:'smooth', block:'nearest' });
}

function _tlgClearHighlight() {
  document.querySelectorAll('#tlg-tle-box span.tlg-hl').forEach(s => s.classList.remove('tlg-hl'));
  document.querySelectorAll('#tlgp-fields .tlgp-field.active').forEach(d => d.classList.remove('active'));
}

// ============= GROUND TRACK =============
const EARTH_ROT_RATE = 7.2921e-5; // rad/s (sidereal)

function openGroundTrack() {
  groundTrackOpen = true;
  const overlay = document.getElementById('groundtrack-overlay');
  overlay.classList.add('visible');

  // Sync GT sliders from current orbitalElements
  _gtSyncFromMain();

  // Load world map image once (start immediately, don't wait for layout)
  if (!_gtMapImg) {
    _gtMapImg = new Image();
    _gtMapImg.crossOrigin = 'anonymous';
    _gtMapImg.onload = () => { _gtMapReady = true; drawGroundTrack(); };
    _gtMapImg.onerror = () => { _gtMapReady = false; };
    _gtMapImg.src = 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/83/Equirectangular_projection_SW.jpg/1280px-Equirectangular_projection_SW.jpg';
  }

  _gtUpdateLegend();

  // Defer canvas sizing to next frame so CSS layout has flushed
  requestAnimationFrame(() => {
    _gtResizeCanvas();
    drawGroundTrack();
  });

  document.getElementById('gt-orbits').addEventListener('input', function() {
    document.getElementById('gt-orbits-val').textContent = this.value;
    drawGroundTrack();
  });
}

function _gtResizeCanvas() {
  const canvas = document.getElementById('groundtrack-canvas');
  const mapArea = document.getElementById('gt-map-area');
  const mapW = Math.max(300, mapArea.clientWidth - 32);
  canvas.width = mapW;
  canvas.height = Math.round(mapW / 2); // 2:1 equirectangular
}

// Sync GT panel sliders + display from current orbitalElements
function _gtSyncFromMain() {
  const el = orbitalElements;
  const fields = ['a', 'e', 'i', 'omega_big', 'omega', 'M0'];
  fields.forEach(k => {
    const sl = document.getElementById('gt-slider-' + k);
    const vl = document.getElementById('gt-val-' + k);
    if (!sl || !vl) return;
    sl.value = el[k];
    if (k === 'a') vl.textContent = el[k].toFixed(0) + ' km';
    else if (k === 'e') vl.textContent = el[k].toFixed(3);
    else vl.textContent = el[k].toFixed(1) + '°';
  });
  // sync active preset badge + speed display
  _gtSyncPresetBtns();
  _gtUpdateInfoBox();
  _gtSyncSpeedDisplay();
}

// Update the derived info box in the GT panel
function _gtUpdateInfoBox() {
  const d = computeDerived(orbitalElements);
  const T_min = (d.T / 60).toFixed(1);
  const hp_km = d.h_p.toFixed(0);
  const ha_km = d.h_a.toFixed(0);
  const vp = d.v_p.toFixed(2);
  const va = d.v_a.toFixed(2);
  const iDeg = orbitalElements.i.toFixed(1);
  const set = (id, val) => { const el = document.getElementById(id); if(el) el.textContent = val; };
  set('gt-info-T', T_min + ' min');
  set('gt-info-hp', hp_km + ' km');
  set('gt-info-ha', ha_km + ' km');
  set('gt-info-vp', vp + ' km/s');
  set('gt-info-va', va + ' km/s');
  set('gt-info-i', iDeg + '°');
}

// Sync GT preset button active state with currentPreset
function _gtSyncPresetBtns() {
  document.querySelectorAll('.gt-preset-btn[data-gtpreset]').forEach(b => {
    b.classList.toggle('active', b.dataset.gtpreset === currentPreset);
  });
}

// ---- GT speed helpers ----
function _gtSetSpeed(mult) {
  userSpeedMult = mult;
  _syncSpeedSlider();
  _markSpeedPreset(mult);
  _gtSyncSpeedDisplay();
}

function _gtSetSpeedAuto() {
  setSpeedAuto();
  _gtSyncSpeedDisplay();
}

function _gtSpeedSlider(logVal) {
  setSpeedFromSlider(logVal);
  _gtSyncSpeedDisplay();
}

function _gtSyncSpeedDisplay() {
  const sl = document.getElementById('gt-speed-slider');
  if (sl) sl.value = Math.log10(Math.max(1, userSpeedMult));
  const disp = document.getElementById('gt-speed-disp');
  if (disp) {
    if (userSpeedMult >= 1000) disp.textContent = '×' + (userSpeedMult/1000).toFixed(0) + 'k';
    else disp.textContent = '×' + (userSpeedMult >= 10 ? Math.round(userSpeedMult) : userSpeedMult.toFixed(2));
  }
  // Highlight active preset button
  [1, 10, 100, 1000].forEach(m => {
    const b = document.getElementById('gt-speed-' + m);
    if (b) b.classList.toggle('active', Math.abs(userSpeedMult - m) < 0.5);
  });
}

// Called when a GT slider changes
function _gtSliderChange(key, rawVal) {
  const val = parseFloat(rawVal);
  orbitalElements[key] = val;
  // Update display value
  const vl = document.getElementById('gt-val-' + key);
  if (vl) {
    if (key === 'a') vl.textContent = val.toFixed(0) + ' km';
    else if (key === 'e') vl.textContent = val.toFixed(3);
    else vl.textContent = val.toFixed(1) + '°';
  }
  // Sync main panel sliders + labels
  const mainSlider = document.getElementById('slider-' + key);
  if (mainSlider) mainSlider.value = val;
  // When a changes: re-clamp e so perigee stays above Earth
  if (key === 'a') _updateEccLimit();
  // Reset J2 offset so orbit rebuilds cleanly
  j2RaanOffset = 0.0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  setActivePreset('CUSTOM');
  clearTLEBadge();
  _gtSyncPresetBtns();
  updateDisplayValues();
  buildOrbit();
  _gtUpdateInfoBox();
  drawGroundTrack();
}

// Apply a named preset from the GT panel
function _gtApplyPreset(name) {
  if (!orbitPresets[name]) return;
  Object.assign(orbitalElements, orbitPresets[name]);
  j2RaanOffset = 0.0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  updateSliders();
  updateDisplayValues();
  setActivePreset(name);
  buildOrbit();
  _gtSyncFromMain();
  drawGroundTrack();
}

function closeGroundTrack() {
  groundTrackOpen = false;
  document.getElementById('groundtrack-overlay').classList.remove('visible');
}

// Draw one orbit's track onto ctx. color = CSS rgba string base e.g. '60,130,255'
function _drawOrbitTrack(ctx, W, H, orbitElems, effectiveRaanDeg, nOrbits, earthRotBase, M_now, color) {
  const { a, e, i, omega } = orbitElems;
  const ob = effectiveRaanDeg;
  const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
  const stepsPerOrbit = 360;
  const dtPerStep = T / stepsPerOrbit;
  function toXY(lon, lat) {
    return { x: ((lon + 180) / 360) * W, y: ((90 - lat) / 180) * H };
  }
  let prevXY = null, prevLon = null;
  for (let step = 0; step < nOrbits * stepsPerOrbit; step++) {
    const orbit = Math.floor(step / stepsPerOrbit);
    const t = step * dtPerStep;
    const M = (M_now + (t / T) * 2 * Math.PI) % (2 * Math.PI);
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
    const posScene = orbitalTo3D(r, nu, i, ob, omega);
    // Earth rotation: base (current physical rotation) + how much it rotates in t seconds
    const earthRot = earthRotBase + t * EARTH_ROT_RATE;
    const { lat, lon } = latLonFromECI(posScene, earthRot);
    const pt = toXY(lon, lat);
    const alpha = 0.85 - orbit * (0.6 / nOrbits);
    ctx.strokeStyle = `rgba(${color},${alpha.toFixed(2)})`;
    ctx.lineWidth = 1.5;
    if (prevXY && Math.abs(lon - prevLon) < 90) {
      ctx.beginPath();
      ctx.moveTo(prevXY.x, prevXY.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    }
    prevXY = pt; prevLon = lon;
  }
}

function drawGroundTrack() {
  const canvas = document.getElementById('groundtrack-canvas');
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const nOrbits = parseInt(document.getElementById('gt-orbits').value, 10);

  // --- Background: world map or dark ocean ---
  if (_gtMapReady && _gtMapImg) {
    // Image is equirectangular -180…+180 × -90…+90, fill canvas exactly
    ctx.drawImage(_gtMapImg, 0, 0, W, H);
    ctx.fillStyle = 'rgba(4, 8, 20, 0.46)';
    ctx.fillRect(0, 0, W, H);
  } else {
    ctx.fillStyle = '#091525';
    ctx.fillRect(0, 0, W, H);
  }

  // Projection helpers
  const geoX = lon => ((lon + 180) / 360) * W;
  const geoY = lat => ((90 - lat) / 180) * H;

  // --- Graticule (30° grid) ---
  for (let lon = -180; lon <= 180; lon += 30) {
    const x = geoX(lon);
    ctx.strokeStyle = lon === 0 ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.12)';
    ctx.lineWidth   = lon === 0 ? 1.2 : 0.5;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  for (let lat = -90; lat <= 90; lat += 30) {
    const y = geoY(lat);
    ctx.strokeStyle = lat === 0 ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.12)';
    ctx.lineWidth   = lat === 0 ? 1.2 : 0.5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }

  // --- Special parallels (dashed) ---
  const specialLats = [
    { lat:  66.56, label: 'Arctic',    color: [100, 200, 255] },
    { lat: -66.56, label: 'Antarctic', color: [100, 200, 255] },
  ];
  ctx.lineWidth = 0.8;
  ctx.setLineDash([4, 5]);
  specialLats.forEach(({ lat, color }) => {
    ctx.strokeStyle = `rgba(${color},0.35)`;
    const y = geoY(lat);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  });
  ctx.setLineDash([]);

  // --- Label helper: text on a dark pill ---
  function gLabel(text, cx, cy, opts = {}) {
    const fSize = opts.size || 10;
    ctx.font = `${opts.bold ? 'bold ' : ''}${fSize}px IBM Plex Mono`;
    const tw = ctx.measureText(text).width;
    const px = opts.px !== undefined ? opts.px : 3;
    const py = opts.py !== undefined ? opts.py : 2;
    const bx = opts.right ? cx - tw - px : cx - px;
    const by = cy - fSize - py + 2;
    ctx.fillStyle = 'rgba(4,8,20,0.72)';
    ctx.beginPath();
    ctx.roundRect(bx, by, tw + px * 2, fSize + py * 2, 2);
    ctx.fill();
    ctx.fillStyle = opts.color || 'rgba(210,225,255,0.85)';
    ctx.fillText(text, bx + px, cy);
  }

  // Latitude labels — left margin, every 30°
  for (let lat = -90; lat <= 90; lat += 30) {
    const y = geoY(lat) + 4;
    let lbl;
    if      (lat ===  90) lbl = '90°N';
    else if (lat === -90) lbl = '90°S';
    else if (lat ===   0) lbl = '0° ——';
    else                  lbl = (lat > 0 ? '+' : '') + lat + '°';
    const col = lat === 0 ? 'rgba(255,255,180,0.90)' : 'rgba(200,215,255,0.80)';
    gLabel(lbl, 5, y, { px: 4, color: col });
  }

  // Longitude labels — bottom margin, every 30°
  for (let lon = -150; lon <= 180; lon += 30) {
    const x = geoX(lon);
    let lbl;
    if      (lon === 0)   lbl = '0°';
    else if (lon === 180) lbl = '180°';
    else                  lbl = (lon > 0 ? '+' : '') + lon + '°';
    ctx.font = '10px IBM Plex Mono';
    const tw = ctx.measureText(lbl).width;
    ctx.fillStyle = 'rgba(4,8,20,0.72)';
    ctx.beginPath();
    ctx.roundRect(x - tw / 2 - 3, H - 14, tw + 6, 13, 2);
    ctx.fill();
    const col = lon === 0 ? 'rgba(255,255,180,0.90)' : 'rgba(200,215,255,0.80)';
    ctx.fillStyle = col;
    ctx.fillText(lbl, x - tw / 2, H - 3);
  }

  // Special parallel labels — right margin
  specialLats.forEach(({ lat, label, color }) => {
    const y = geoY(lat) + 4;
    gLabel(label, W - 4, y, { right: true, size: 9, color: `rgba(${color},0.85)` });
  });

  // GAST at current sim time: epoch offset + elapsed rotation
  const earthRotBase = earthRotEpoch + animTime * EARTH_ROT_RATE;

  // --- Orbit A ---
  const { a } = orbitalElements;
  const T_A = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
  const M_nowA = ((deg2rad(orbitalElements.M0) + (animTime / T_A) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  _drawOrbitTrack(ctx, W, H, orbitalElements, effectiveRaan(), nOrbits, earthRotBase, M_nowA, '60,200,255');

  // --- Orbit B (compare mode) ---
  if (showCompare) {
    const { a: a2 } = orbitalElements2;
    const T_B = 2 * Math.PI * Math.sqrt(Math.pow(a2, 3) / MU);
    const M_nowB = ((deg2rad(orbitalElements2.M0 || 0) + (animTime2 / T_B) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    _drawOrbitTrack(ctx, W, H, orbitalElements2, orbitalElements2.omega_big, nOrbits, earthRotBase, M_nowB, '255,107,60');
  }

  // --- SpaceBook orbits (shown via "Show Orbits") ---
  if (_spbOrbitLines.size > 0) {
    _spbOrbitLines.forEach((_, noradId) => {
      const sel = _spbSelected.get(noradId);
      if (!sel) return;
      const p = _spbGetParsed(noradId, sel.s);
      if (!p) return;
      const T = 2 * Math.PI * Math.sqrt(Math.pow(p.a, 3) / MU);
      const M_now = ((deg2rad(p.M0) + (animTime / T) * 2 * Math.PI) % (2*Math.PI) + 2*Math.PI) % (2*Math.PI);
      _drawOrbitTrack(ctx, W, H,
        { a: p.a, e: p.e, i: p.i, omega: p.omega },
        p.omega_big, Math.min(nOrbits, 5), earthRotBase, M_now,
        _spbIntToRgb(sel.color));
    });
  }

  // --- Current satellite dots ---
  drawGroundTrackDot(ctx, W, H);
}

function drawGroundTrackDot(ctx, W, H) {
  // GAST at current sim time
  const earthRotNow = earthRotEpoch + animTime * EARTH_ROT_RATE;

  function dotAt(orbitElems, ob, animT, dotColor) {
    const { a, e, i, omega } = orbitElems;
    const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
    const M = ((deg2rad(orbitElems.M0 || 0) + (animT / T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
    const posScene = orbitalTo3D(r, nu, i, ob, omega);
    const { lat, lon } = latLonFromECI(posScene, earthRotNow);
    const x = ((lon + 180) / 360) * W;
    const y = ((90  - lat) / 180) * H;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, 2 * Math.PI);
    ctx.fillStyle = dotColor;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.stroke();
    return { lat, lon };
  }

  // Orbit A dot + readout
  const { lat, lon } = dotAt(orbitalElements, effectiveRaan(), animTime, '#00e5a0');
  document.getElementById('groundtrack-pos').textContent =
    'A: ' + lat.toFixed(2) + '°  ' + lon.toFixed(2) + '°';

  // Orbit B dot
  if (showCompare && satelliteMesh2) {
    dotAt(orbitalElements2, orbitalElements2.omega_big, animTime2, '#ff6b3c');
  }

  // SpaceBook satellite dots + labels
  if (_spbOrbitLines.size > 0) {
    _spbOrbitLines.forEach((_, noradId) => {
      const sel = _spbSelected.get(noradId);
      if (!sel) return;
      const p = _spbGetParsed(noradId, sel.s);
      if (!p) return;
      const T  = 2 * Math.PI * Math.sqrt(Math.pow(p.a, 3) / MU);
      const M  = ((deg2rad(p.M0) + (animTime / T) * 2 * Math.PI) % (2*Math.PI) + 2*Math.PI) % (2*Math.PI);
      const E  = solveKepler(M, p.e);
      const nu = trueAnomalyFromE(E, p.e);
      const r  = p.a * (1 - p.e * p.e) / (1 + p.e * Math.cos(nu));
      const posScene = orbitalTo3D(r, nu, p.i, p.omega_big, p.omega);
      const { lat, lon } = latLonFromECI(posScene, earthRotNow);
      const x = ((lon + 180) / 360) * W;
      const y = ((90  - lat) / 180) * H;
      const hexColor = '#' + sel.color.toString(16).padStart(6, '0');

      // Dot only (no canvas label — labels are in HTML overlay to avoid trails)
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, 2 * Math.PI);
      ctx.fillStyle = hexColor;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 1;
      ctx.stroke();
    });
  }

  // Update HTML label overlay (no canvas trails)
  _gtUpdateLabels(W, H);
}

function _gtUpdateLabels(W, H) {
  const overlay = document.getElementById('gt-sat-labels');
  if (!overlay) return;
  const canvas  = document.getElementById('groundtrack-canvas');
  if (!canvas) return;
  // Scale: canvas internal px vs displayed px
  const scaleX = canvas.clientWidth  / (W || canvas.width);
  const scaleY = canvas.clientHeight / (H || canvas.height);
  const earthRotNow = earthRotEpoch + animTime * EARTH_ROT_RATE;

  let html = '';

  function _labelAt(orbitElems, ob, animT, hexColor, name) {
    const { a, e, i, omega } = orbitElems;
    const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
    const M = ((deg2rad(orbitElems.M0 || 0) + (animT / T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r  = a * (1 - e * e) / (1 + e * Math.cos(nu));
    const posScene = orbitalTo3D(r, nu, i, ob, omega);
    const { lat, lon } = latLonFromECI(posScene, earthRotNow);
    const cx = ((lon + 180) / 360) * (W || canvas.width);
    const cy = ((90 - lat) / 180) * (H || canvas.height);
    const px = cx * scaleX + 8, py = cy * scaleY - 5;
    const label = name.length > 15 ? name.substring(0, 14) + '…' : name;
    html += `<span style="position:absolute;left:${px.toFixed(1)}px;top:${py.toFixed(1)}px;font-family:'IBM Plex Mono',monospace;font-size:9px;color:${hexColor};background:rgba(4,8,20,0.72);padding:1px 3px;border-radius:2px;white-space:nowrap;">${label}</span>`;
  }

  _labelAt(orbitalElements, effectiveRaan(), animTime, '#00e5a0', 'Orbit A');
  if (showCompare && satelliteMesh2) {
    _labelAt(orbitalElements2, orbitalElements2.omega_big, animTime2, '#ff6b3c', 'Orbit B');
  }
  if (_spbOrbitLines.size > 0) {
    _spbOrbitLines.forEach((_, noradId) => {
      const sel = _spbSelected.get(noradId);
      if (!sel) return;
      const p = _spbGetParsed(noradId, sel.s);
      if (!p) return;
      const hexColor = '#' + sel.color.toString(16).padStart(6, '0');
      _labelAt({ a: p.a, e: p.e, i: p.i, omega: p.omega, M0: p.M0 }, p.omega_big, animTime, hexColor, sel.s.name);
    });
  }
  overlay.innerHTML = html;
}

function _gtUpdateLegend() {
  const leg = document.getElementById('gt-legend');
  if (!leg) return;
  let html = '';
  html += `<span class="gt-legend-item"><span class="gt-legend-dot" style="background:#00e5a0;"></span>Orbit A</span>`;
  if (showCompare) {
    html += `<span class="gt-legend-item"><span class="gt-legend-dot" style="background:#ff6b3c;"></span>Orbit B</span>`;
  }
  _spbOrbitLines.forEach((_, noradId) => {
    const sel = _spbSelected.get(noradId);
    if (!sel) return;
    const hexColor = '#' + sel.color.toString(16).padStart(6, '0');
    const name = sel.s.name.length > 18 ? sel.s.name.substring(0, 17) + '…' : sel.s.name;
    html += `<span class="gt-legend-item"><span class="gt-legend-dot" style="background:${hexColor};"></span>${name}</span>`;
  });
  leg.innerHTML = html;
}

// ============= COMPARE MODE (ORBIT B) =============

const orbitMat2 = new THREE.LineBasicMaterial({ color: 0xff6b3c, transparent: true, opacity: 0.75 });
const trailMat2 = new THREE.LineBasicMaterial({ color: 0xff6b3c, transparent: true, opacity: 0.3 });
const _trailPos2 = new Float32Array(MAX_TRAIL_POINTS * 3);
const _trailGeo2 = new THREE.BufferGeometry();
_trailGeo2.setAttribute('position', new THREE.BufferAttribute(_trailPos2, 3));
_trailGeo2.setDrawRange(0, 0);

function createSatellite2() {
  const satGroup = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.08, 0.08),
    new THREE.MeshPhongMaterial({ color: 0xff6b3c, emissive: 0x331100 })
  );
  satGroup.add(body);
  const panelGeo = new THREE.BoxGeometry(0.22, 0.01, 0.08);
  const panelMat = new THREE.MeshPhongMaterial({ color: 0x6a2a00, emissive: 0x2a0a00 });
  const p1 = new THREE.Mesh(panelGeo, panelMat); p1.position.x =  0.15; satGroup.add(p1);
  const p2 = new THREE.Mesh(panelGeo, panelMat); p2.position.x = -0.15; satGroup.add(p2);
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xff6b3c, transparent: true, opacity: 0.15 });
  satGroup.add(new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 16), glowMat));
  earthGroup.add(satGroup);
  return satGroup;
}

function buildOrbit2() {
  const { a, e, i, omega_big, omega, M0 } = orbitalElements2;
  if (orbitLine2) earthGroup.remove(orbitLine2);

  const points = [];
  const N = 256;
  for (let j = 0; j <= N; j++) {
    const M = (j / N) * 2 * Math.PI;
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
    points.push(orbitalTo3D(r, nu, i, omega_big, omega));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(points);
  orbitLine2 = new THREE.Line(geo, orbitMat2.clone());
  earthGroup.add(orbitLine2);
}

function updateDisplayValues2() {
  document.getElementById('val2-a').textContent = Math.round(orbitalElements2.a);
  document.getElementById('val2-e').textContent = orbitalElements2.e.toFixed(3);
  document.getElementById('val2-i').textContent = orbitalElements2.i.toFixed(1);
  document.getElementById('val2-omega_big').textContent = orbitalElements2.omega_big.toFixed(1);
  document.getElementById('val2-omega').textContent = orbitalElements2.omega.toFixed(1);
  document.getElementById('val2-M0').textContent = orbitalElements2.M0.toFixed(1);
  // Derived values for orbit B
  const d2 = computeDerived(orbitalElements2);
  const T2 = d2.T;
  const Tstr2 = T2 >= 3600
    ? Math.floor(T2/3600) + 'h ' + Math.floor((T2%3600)/60) + 'm'
    : Math.floor(T2/60) + 'min ' + Math.round(T2%60) + 's';
  document.getElementById('dv2-T').textContent = Tstr2;
  document.getElementById('dv2-hp').textContent = Math.round(d2.h_p) + ' km';
  document.getElementById('dv2-ha').textContent = Math.round(d2.h_a) + ' km';
  document.getElementById('dv2-vp').textContent = d2.v_p.toFixed(3) + ' km/s';
  document.getElementById('dv2-va').textContent = d2.v_a.toFixed(3) + ' km/s';
}

function toggleCompare() {
  showCompare = !showCompare;
  const btn = document.getElementById('btn-compare');
  const panel = document.getElementById('compare-panel');
  btn.classList.toggle('active', showCompare);
  panel.classList.toggle('visible', showCompare);

  if (showCompare) {
    satelliteMesh2 = createSatellite2();
    trailLine2 = new THREE.Line(_trailGeo2, trailMat2);
    earthGroup.add(trailLine2);
    trailCount2 = 0; _trailGeo2.setDrawRange(0, 0);
    buildOrbit2();
    updateDisplayValues2();
    animTime2 = animTime; // start in sync with orbit A
  } else {
    if (orbitLine2)    { earthGroup.remove(orbitLine2);    orbitLine2    = null; }
    if (satelliteMesh2){ earthGroup.remove(satelliteMesh2); satelliteMesh2 = null; }
    if (trailLine2)    { earthGroup.remove(trailLine2);    trailLine2    = null; }
    trailCount2 = 0; _trailGeo2.setDrawRange(0, 0);
  }
}

// Orbit B slider handlers
document.querySelectorAll('#compare-panel input[type="range"]').forEach(slider => {
  slider.addEventListener('input', () => {
    const key = slider.id.replace('slider2-', '');
    orbitalElements2[key] = parseFloat(slider.value);
    updateDisplayValues2();
    if (showCompare) buildOrbit2();
    // mark custom
    document.querySelectorAll('.compare-preset-btn').forEach(b => b.classList.remove('active'));
  });
});

// Orbit B preset buttons
document.querySelectorAll('.compare-preset-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const type = btn.dataset.preset2;
    if (orbitPresets[type]) {
      Object.assign(orbitalElements2, orbitPresets[type]);
      // sync sliders
      ['a','e','i','omega_big','omega','M0'].forEach(k => {
        const el = document.getElementById('slider2-' + k);
        if (el) el.value = orbitalElements2[k];
      });
      updateDisplayValues2();
      if (showCompare) buildOrbit2();
      document.querySelectorAll('.compare-preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    }
  });
});

// ============= J2 PRECESSION + SSO SIMULATION =============

function toggleJ2() {
  if (ssoSimActive) toggleSSOSim(); // mutually exclusive
  j2Enabled = !j2Enabled;
  j2RaanOffset = 0.0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  const btn = document.getElementById('btn-j2');
  btn.classList.toggle('active', j2Enabled);
  buildOrbit();
  updateDisplayValues();
}

function toggleSSOSim() {
  if (j2Enabled && !ssoSimActive) toggleJ2(); // turn off plain J2 first
  ssoSimActive = !ssoSimActive;
  const btn = document.getElementById('btn-sso');
  btn.classList.toggle('active', ssoSimActive);
  const bar = document.getElementById('sso-status');
  bar.classList.toggle('visible', ssoSimActive);
  if (ssoSimActive) {
    j2RaanOffset = 0.0;
    ssoElapsedDays = 0.0;
    trailCount = 0; _trailGeo.setDrawRange(0, 0);
    // Auto-enable Sun for visual feedback
    if (!showSun) toggleSun();
    buildOrbit();
    updateDisplayValues();
  } else {
    updateEclipseBadge(false);
  }
}

function updateSSOStatusBar() {
  document.getElementById('sso-days').textContent = ssoElapsedDays.toFixed(1);
  document.getElementById('sso-raan-val').textContent = j2RaanOffset.toFixed(2);
  document.getElementById('sso-sun-angle').textContent = (sunAngleDeg % 360).toFixed(1);
}

// ============= SPEED CONTROL =============

function setSpeedPreset(mult) {
  userSpeedMult = mult;
  _syncSpeedSlider();
  _markSpeedPreset(mult);
}

function setSpeedAuto() {
  const { a } = orbitalElements;
  const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
  userSpeedMult = Math.max(T / 10, 300);
  _syncSpeedSlider();
  _markSpeedPreset(null); // custom value, no preset active
}

function setSpeedFromSlider(logVal) {
  userSpeedMult = Math.pow(10, parseFloat(logVal));
  _markSpeedPreset(null);
  // label updated by updateSpeedHUD each frame
}

function _syncSpeedSlider() {
  const logVal = Math.log10(Math.max(userSpeedMult, 1));
  document.getElementById('speed-slider').value = Math.min(logVal, 5).toFixed(3);
}

function _markSpeedPreset(mult) {
  document.querySelectorAll('.speed-preset-btn').forEach(btn => {
    btn.classList.toggle('active', parseFloat(btn.dataset.mult) === mult);
  });
}

function updateSpeedHUD(a, e) {
  // Multiplier label
  const m = userSpeedMult;
  let mLabel;
  if (m < 1.05) mLabel = '×1';
  else if (m < 1000) mLabel = '×' + Math.round(m);
  else mLabel = '×' + (m / 1000).toFixed(0) + ' 000';
  document.getElementById('speed-mult-disp').textContent = mLabel;

  // Current orbital velocity via vis-viva at mean position
  const T2 = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
  const Mv = ((animTime / T2) * 2 * Math.PI) % (2 * Math.PI);
  const Ev = solveKepler(Mv, e);
  const nuv = trueAnomalyFromE(Ev, e);
  const rv  = a * (1 - e * e) / (1 + e * Math.cos(nuv));
  const v   = Math.sqrt(Math.max(0, MU * (2 / rv - 1 / a)));
  document.getElementById('speed-realv-disp').textContent = v.toFixed(2) + ' km/s';
}

// ════════════════════════════════════════════════════════════════════
// ORBITAL PLANE CHANGE ANIMATION
// ════════════════════════════════════════════════════════════════════

const PC_PHASE_STATUS = [
  'Satellite animates on the <b>initial orbit</b>. The ascending node (equatorial crossing) is the optimal burn location.',
  '<b>Burn ΔV</b> applied at the ascending node. White arrow = v<sub>i</sub>, cyan = v<sub>f</sub>, orange = ΔV = v<sub>f</sub> − v<sub>i</sub>.',
  'The orbital plane <b>rotates</b> from i<sub>init</sub> to i<sub>target</sub>. Both planes have the same orbital radius.',
  'Satellite on the <b>new orbital plane</b>. Same semi-major axis and speed — only the inclination changed.'
];

// ---- Ascending-node true anomaly ----
// The ascending node is where ν = 2π − ω  (= −ω mod 2π), i.e. opposite of perigee's offset
function _nuAscNode(omega_deg) {
  const nu = (360 - omega_deg % 360) % 360;
  return deg2rad(nu);
}

// Speed at a given true anomaly on the current orbit (vis-viva)
function _speedAtNu(nu, a, e) {
  const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
  return visViva(r, a);
}

// ---- PC modal ----
function openPlaneChangeModal() {
  const { a, e, i, omega_big, omega } = orbitalElements;
  const nu_an = _nuAscNode(omega);
  const v = _speedAtNu(nu_an, a, e);
  document.getElementById('pc-i-cur').textContent   = i.toFixed(2) + '°';
  document.getElementById('pc-raan-cur').textContent = omega_big.toFixed(2) + '°';
  document.getElementById('pc-v-cur').textContent   = v.toFixed(3);
  document.getElementById('pc-i-target').value = i.toFixed(1);
  document.getElementById('pc-draan').value    = '0';
  document.getElementById('pc-slider').value   = '0';
  document.getElementById('pc-slider-val').textContent = '0°';
  _updatePCModalResults();
  const modal = document.getElementById('pc-modal');
  modal.style.display = 'flex';
  document.getElementById('pc-i-target').oninput = _updatePCModalResults;
  document.getElementById('pc-draan').oninput    = _updatePCModalResults;
}
function closePlaneChangeModal() {
  document.getElementById('pc-modal').style.display = 'none';
}
function pcSliderInput() {
  const v = parseFloat(document.getElementById('pc-slider').value);
  document.getElementById('pc-slider-val').textContent = v.toFixed(1) + '°';
  document.getElementById('pc-i-target').value = (orbitalElements.i + v).toFixed(1);
  _updatePCModalResults();
}
function _updatePCModalResults() {
  const { a, e, i, omega, omega_big } = orbitalElements;
  const i_t  = parseFloat(document.getElementById('pc-i-target').value) || 0;
  const draan = parseFloat(document.getElementById('pc-draan').value) || 0;
  // total plane change angle from spherical trig (cos θ = cos i₁ cos i₂ + sin i₁ sin i₂ cos ΔΩ)
  const theta = Math.acos(
    Math.max(-1, Math.min(1,
      Math.cos(deg2rad(i)) * Math.cos(deg2rad(i_t)) +
      Math.sin(deg2rad(i)) * Math.sin(deg2rad(i_t)) * Math.cos(deg2rad(draan))
    ))
  );
  const nu_an = _nuAscNode(omega);
  const v     = _speedAtNu(nu_an, a, e);
  const dv    = 2 * v * Math.sin(theta / 2);
  document.getElementById('pc-theta').textContent = (theta * 180 / Math.PI).toFixed(3) + '°';
  document.getElementById('pc-vnode').textContent = v.toFixed(4) + ' km/s';
  document.getElementById('pc-dv').textContent    = dv.toFixed(6) + ' km/s';
}

// ---- Build target orbit line (dashed, cyan) ----
function buildPCTargetOrbitLine(i_target, raan_target, a, e, omega) {
  if (pcTargetOrbitLine) { earthGroup.remove(pcTargetOrbitLine); pcTargetOrbitLine = null; }
  const pts = [];
  const steps = 256;
  for (let k = 0; k <= steps; k++) {
    const nu = (k / steps) * 2 * Math.PI;
    const r  = a * (1 - e * e) / (1 + e * Math.cos(nu));
    pts.push(orbitalTo3D(r, nu, i_target, raan_target, omega));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineDashedMaterial({ color: 0x00ccff, dashSize: 0.06, gapSize: 0.04, transparent: true, opacity: 0.6 });
  pcTargetOrbitLine = new THREE.Line(geo, mat);
  pcTargetOrbitLine.computeLineDistances();
  earthGroup.add(pcTargetOrbitLine);
}

// ---- Start animation ----
function startPlaneChangeAnim() {
  const { a, e, i, omega_big, omega } = orbitalElements;
  const ob = effectiveRaan();
  const i_t = parseFloat(document.getElementById('pc-i-target').value) || 0;
  const draan = parseFloat(document.getElementById('pc-draan').value) || 0;
  const raan_t = (ob + draan) % 360;

  const theta = Math.acos(
    Math.max(-1, Math.min(1,
      Math.cos(deg2rad(i)) * Math.cos(deg2rad(i_t)) +
      Math.sin(deg2rad(i)) * Math.sin(deg2rad(i_t)) * Math.cos(deg2rad(draan))
    ))
  );
  const nu_an  = _nuAscNode(omega);
  const v_node = _speedAtNu(nu_an, a, e);
  const dv     = 2 * v_node * Math.sin(theta / 2);
  const T      = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
  const sf     = Math.max(T / 10, 300);

  pcAnimData = { a, e, i_init: i, i_target: i_t, ob_init: ob, ob_target: raan_t,
                 omega, v_node, theta, dv, T, speedFactor: sf, nu_an };

  // Hide main orbit objects
  if (orbitLine)           orbitLine.visible = false;
  if (perigeeMarker)       perigeeMarker.visible = false;
  if (apogeeMarker)        apogeeMarker.visible = false;
  if (ascendingNodeMarker) ascendingNodeMarker.visible = false;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  // trailLine is permanent in earthGroup; draw range already reset above
  if (eclipseSegmentLine) { earthGroup.remove(eclipseSegmentLine); eclipseSegmentLine = null; }
  if (orbitLine2)     orbitLine2.visible = false;
  if (satelliteMesh2) satelliteMesh2.visible = false;
  if (trailLine2)     { earthGroup.remove(trailLine2); trailLine2 = null; trailCount2 = 0; _trailGeo2.setDrawRange(0, 0); }

  // Build orbit lines: initial (blue) + target (dashed cyan)
  buildOrbit(); // draw current orbit
  buildPCTargetOrbitLine(i_t, raan_t, a, e, omega);

  // Arrows
  pcViArrow = makeArrow(0xffffff);   // v_initial — white
  pcVfArrow = makeArrow(0x00ccff);   // v_final   — cyan
  pcDvArrow = makeArrow(0xff8800);   // ΔV        — orange
  pcViArrow.visible = false;
  pcVfArrow.visible = false;
  pcDvArrow.visible = false;

  pcAnimActive  = true;
  pcAnimPlaying = true;
  pcAnimPhase   = 0;
  pcPhaseT      = 0;

  // HUD static values
  document.getElementById('pc-hud-theta').textContent = (theta * 180 / Math.PI).toFixed(3) + '°';
  document.getElementById('pc-hud-v').textContent     = v_node.toFixed(4) + ' km/s';
  document.getElementById('pc-hud-dv').textContent    = dv.toFixed(6) + ' km/s';
  document.getElementById('pc-anim-hud').style.display = 'block';
  updatePCAnimHUD();
  closePlaneChangeModal();
  document.getElementById('btn-planechange').classList.add('active');
}

// ---- Exit animation ----
function exitPlaneChangeAnim() {
  pcAnimActive = false;
  pcAnimData   = null;
  if (pcTargetOrbitLine) { earthGroup.remove(pcTargetOrbitLine); pcTargetOrbitLine = null; }
  pcViArrow = disposeArrow(pcViArrow);
  pcVfArrow = disposeArrow(pcVfArrow);
  pcDvArrow = disposeArrow(pcDvArrow);
  document.getElementById('pc-anim-hud').style.display = 'none';
  document.getElementById('btn-planechange').classList.remove('active');
  buildOrbit();
  if (orbitLine2)     orbitLine2.visible = true;
  if (satelliteMesh2) satelliteMesh2.visible = true;
}

// ---- Update HUD ----
function updatePCAnimHUD() {
  const ph = pcAnimPhase;
  for (let k = 0; k < 4; k++) {
    const el = document.getElementById('pc-ph-' + k);
    el.className = 'hann-ph' + (k < ph ? ' done' : k === ph ? ' active' : '');
  }
  document.getElementById('pc-hud-status').innerHTML = PC_PHASE_STATUS[ph];
  const pb = document.getElementById('pc-play-btn');
  pb.textContent = pcAnimPlaying ? '⏸ Pause' : '▶ Play';
  pb.style.display = ph === 1 ? 'none' : '';
  document.getElementById('pc-prev-btn').disabled = (ph === 0);
  document.getElementById('pc-next-btn').disabled = (ph === 3);

  const leg = document.getElementById('pc-hud-arrows-legend');
  if (ph === 1) {
    leg.innerHTML =
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#ffffff"></div><span style="color:#8899bb">v<sub>i</sub> =</span> <span class="hann-vel-val">${pcAnimData ? pcAnimData.v_node.toFixed(3) : '—'} km/s</span></div>` +
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#00ccff"></div><span style="color:#8899bb">v<sub>f</sub> =</span> <span class="hann-vel-val">${pcAnimData ? pcAnimData.v_node.toFixed(3) : '—'} km/s</span></div>` +
      `<div class="hann-vel-item"><div class="hann-vel-swatch" style="background:#ff8800"></div><span style="color:#8899bb">ΔV =</span> <span class="hann-vel-val">${pcAnimData ? pcAnimData.dv.toFixed(6) : '—'} km/s</span></div>`;
  } else {
    leg.innerHTML = '';
  }
}

function pcGoToPhase(n) {
  if (!pcAnimData) return;
  pcAnimPhase   = n;
  pcPhaseT      = 0;
  pcAnimPlaying = (n !== 1);
  // Show/hide arrows
  const isBurn = (n === 1);
  if (pcViArrow) pcViArrow.visible = isBurn;
  if (pcVfArrow) pcVfArrow.visible = isBurn;
  if (pcDvArrow) pcDvArrow.visible = isBurn;
  // Phase 3: commit new orbit to orbitalElements
  if (n === 3) {
    const d = pcAnimData;
    orbitalElements.i         = d.i_target;
    orbitalElements.omega_big = d.ob_target;
    j2RaanOffset = 0;
    updateSliders(); updateDisplayValues(); buildOrbit();
    if (pcTargetOrbitLine) { earthGroup.remove(pcTargetOrbitLine); pcTargetOrbitLine = null; }
  }
  updatePCAnimHUD();
}
function pcPlayPause() { pcAnimPlaying = !pcAnimPlaying; updatePCAnimHUD(); }
function pcPrevPhase() { if (pcAnimPhase > 0) pcGoToPhase(pcAnimPhase - 1); }
function pcNextPhase() { if (pcAnimPhase < 3) pcGoToPhase(pcAnimPhase + 1); }

// ---- Per-frame update ----
function updatePlaneChangeAnim() {
  const d = pcAnimData;
  if (!d) return;

  switch (pcAnimPhase) {
    case 0: {
      // Animate satellite on initial orbit, auto-advance after ~3 s
      if (pcAnimPlaying) pcPhaseT += d.speedFactor * 0.016;
      const M   = ((pcPhaseT / d.T) % 1) * 2 * Math.PI;
      const E   = solveKepler(M, d.e);
      const nu  = trueAnomalyFromE(E, d.e);
      const r   = d.a * (1 - d.e * d.e) / (1 + d.e * Math.cos(nu));
      const pos = orbitalTo3D(r, nu, d.i_init, d.ob_init, d.omega);
      satelliteMesh.position.copy(pos);
      if (pcPhaseT >= d.T) pcGoToPhase(1); // after one full orbit, go to burn
      break;
    }
    case 1: {
      // Static at ascending node with arrows
      const r_an  = d.a * (1 - d.e * d.e) / (1 + d.e * Math.cos(d.nu_an));
      const pos   = orbitalTo3D(r_an, d.nu_an, d.i_init, d.ob_init, d.omega);
      satelliteMesh.position.copy(pos);
      const worldPos = pos.clone().add(earthGroup.position);

      // v_i direction
      const vi_dir = velocityDirAtNu(d.nu_an, d.e, d.i_init, d.ob_init, d.omega);
      // v_f direction (same speed, new orbital plane)
      const vf_dir = velocityDirAtNu(d.nu_an, d.e, d.i_target, d.ob_target, d.omega);
      // ΔV direction
      const dv_dir = vf_dir.clone().sub(vi_dir).normalize();

      const arrowLen = 0.7;
      if (pcViArrow) setArrow(pcViArrow, worldPos, vi_dir, arrowLen);
      if (pcVfArrow) setArrow(pcVfArrow, worldPos, vf_dir, arrowLen);
      if (pcDvArrow) setArrow(pcDvArrow, worldPos, dv_dir, d.dv / d.v_node * arrowLen * 1.5);
      break;
    }
    case 2: {
      // Animate plane tilt: interpolate i and RAAN from init to target
      if (pcAnimPlaying) pcPhaseT += 0.016; // real seconds
      const TILT_DUR = 3.0; // 3 real seconds for the tilt
      const frac = Math.min(pcPhaseT / TILT_DUR, 1.0);
      // Smooth ease in-out
      const t_ease = frac < 0.5 ? 2 * frac * frac : 1 - Math.pow(-2 * frac + 2, 2) / 2;
      const i_cur   = d.i_init  + (d.i_target  - d.i_init)  * t_ease;
      const ob_cur  = d.ob_init + (d.ob_target - d.ob_init) * t_ease;

      // Rebuild orbit geometry mid-tilt  (every other frame to save CPU)
      if (Math.round(pcPhaseT * 60) % 2 === 0) {
        // Temporarily set orbitalElements to tilt values for buildOrbit
        const i_save = orbitalElements.i;
        const ob_save = orbitalElements.omega_big;
        orbitalElements.i = i_cur;
        orbitalElements.omega_big = ob_cur;
        buildOrbit();
        orbitalElements.i = i_save;
        orbitalElements.omega_big = ob_save;
      }

      // Move satellite along orbit at current tilt
      const M   = ((pcPhaseT * d.speedFactor / d.T) % 1) * 2 * Math.PI;
      const E   = solveKepler(M, d.e);
      const nu  = trueAnomalyFromE(E, d.e);
      const r   = d.a * (1 - d.e * d.e) / (1 + d.e * Math.cos(nu));
      const pos = orbitalTo3D(r, nu, i_cur, ob_cur, d.omega);
      satelliteMesh.position.copy(pos);

      if (frac >= 1.0) pcGoToPhase(3);
      break;
    }
    case 3: {
      // Animate on final orbit — loops indefinitely
      if (pcAnimPlaying) pcPhaseT += d.speedFactor * 0.016;
      const M   = ((pcPhaseT / d.T) % 1) * 2 * Math.PI;
      const E   = solveKepler(M, d.e);
      const nu  = trueAnomalyFromE(E, d.e);
      const r   = d.a * (1 - d.e * d.e) / (1 + d.e * Math.cos(nu));
      const pos = orbitalTo3D(r, nu, d.i_target, d.ob_target, d.omega);
      satelliteMesh.position.copy(pos);
      break;
    }
  }
}

// ════════════════════════════════════════════════════════════════════
// 2D ORBIT DIAGRAM
// ════════════════════════════════════════════════════════════════════

function openOrbitDiagram() {
  orbitDiagOpen = true;
  orbitDiagA    = orbitalElements.a;
  orbitDiagE    = orbitalElements.e;
  orbitDiagTheta = 0;

  // Seed sliders + inputs
  _odSetInputs(orbitDiagA, orbitDiagE, 0);

  document.getElementById('orbit-diag-overlay').classList.add('visible');
  document.getElementById('btn-orbit-diag').classList.add('active');

  // Size canvas to its container
  requestAnimationFrame(() => {
    const wrap = document.getElementById('orbit-diag-canvas-wrap');
    const cv   = document.getElementById('orbit-diag-canvas');
    cv.width  = wrap.clientWidth;
    cv.height = wrap.clientHeight;
    orbitDiagLastT = null;
    if (orbitDiagRAF) cancelAnimationFrame(orbitDiagRAF);
    orbitDiagRAF = requestAnimationFrame(_odLoop);
  });
}

function closeOrbitDiagram() {
  orbitDiagOpen = false;
  orbitDiagAnim = false;
  if (orbitDiagRAF) { cancelAnimationFrame(orbitDiagRAF); orbitDiagRAF = null; }
  document.getElementById('orbit-diag-overlay').classList.remove('visible');
  document.getElementById('btn-orbit-diag').classList.remove('active');
  const btn = document.getElementById('od-anim-btn');
  btn.textContent = '▶ Play satellite';
  btn.classList.remove('playing');
}

function odToggleAnim() {
  orbitDiagAnim = !orbitDiagAnim;
  const btn = document.getElementById('od-anim-btn');
  btn.textContent = orbitDiagAnim ? '⏸ Pause' : '▶ Play satellite';
  btn.classList.toggle('playing', orbitDiagAnim);
  const row = document.getElementById('od-theta-row');
  document.getElementById('od-theta').disabled = orbitDiagAnim;
  document.getElementById('od-theta-num').disabled = orbitDiagAnim;
  row.style.opacity = orbitDiagAnim ? '0.4' : '1';
  orbitDiagLastT = null;
}

// Sync sliders ↔ number inputs
function odParamChange() {
  orbitDiagA = parseFloat(document.getElementById('od-a').value);
  orbitDiagE = parseFloat(document.getElementById('od-e').value);
  document.getElementById('od-a-num').value = Math.round(orbitDiagA);
  document.getElementById('od-e-num').value = orbitDiagE.toFixed(3);
  _odResizeCanvas();
}
function odNumChange(param) {
  if (param === 'a') {
    const v = Math.max(6578, Math.min(48164, parseFloat(document.getElementById('od-a-num').value) || orbitDiagA));
    orbitDiagA = v;
    document.getElementById('od-a').value = v;
    document.getElementById('od-a-num').value = Math.round(v);
  } else {
    const v = Math.max(0, Math.min(0.97, parseFloat(document.getElementById('od-e-num').value) || orbitDiagE));
    orbitDiagE = v;
    document.getElementById('od-e').value = v;
    document.getElementById('od-e-num').value = v.toFixed(3);
  }
  _odResizeCanvas();
}
function odThetaChange() {
  if (orbitDiagAnim) return;
  orbitDiagTheta = parseFloat(document.getElementById('od-theta').value) * Math.PI / 180;
  document.getElementById('od-theta-num').value = parseFloat(document.getElementById('od-theta').value).toFixed(1);
}
function odNumChangeDeg() {
  if (orbitDiagAnim) return;
  let v = parseFloat(document.getElementById('od-theta-num').value) || 0;
  v = ((v % 360) + 360) % 360;
  orbitDiagTheta = v * Math.PI / 180;
  document.getElementById('od-theta').value = v;
  document.getElementById('od-theta-num').value = v.toFixed(1);
}
function _odSetInputs(a, e, theta_deg) {
  document.getElementById('od-a').value     = Math.round(a);
  document.getElementById('od-a-num').value = Math.round(a);
  document.getElementById('od-e').value     = e.toFixed(3);
  document.getElementById('od-e-num').value = e.toFixed(3);
  document.getElementById('od-theta').value     = theta_deg.toFixed(1);
  document.getElementById('od-theta-num').value = theta_deg.toFixed(1);
}
function _odResizeCanvas() {
  const wrap = document.getElementById('orbit-diag-canvas-wrap');
  const cv   = document.getElementById('orbit-diag-canvas');
  if (cv.width !== wrap.clientWidth || cv.height !== wrap.clientHeight) {
    cv.width = wrap.clientWidth; cv.height = wrap.clientHeight;
  }
}

// ---- Animation loop ----
function _odLoop(ts) {
  if (!orbitDiagOpen) return;

  if (orbitDiagAnim && orbitDiagLastT !== null) {
    const dt  = Math.min((ts - orbitDiagLastT) / 1000, 0.05);
    const spd = parseFloat(document.getElementById('od-speed').value) || 50;
    const n   = Math.sqrt(MU / Math.pow(orbitDiagA, 3));  // mean motion rad/s
    const dM  = n * dt * spd;
    // θ → E → M → advance M → E → θ
    const e = orbitDiagE;
    const th = orbitDiagTheta;
    const tanHalf = Math.tan(th / 2) * Math.sqrt((1 - e) / (1 + e));
    let E0 = 2 * Math.atan(tanHalf);
    if (E0 < 0) E0 += 2 * Math.PI;
    const M0   = E0 - e * Math.sin(E0);
    const M1   = (M0 + dM) % (2 * Math.PI);
    const E1   = solveKepler(M1, e);
    orbitDiagTheta = trueAnomalyFromE(E1, e);
    // Sync theta slider + input (throttled to avoid layout thrash)
    if (Math.floor(ts / 33) !== Math.floor((orbitDiagLastT || 0) / 33)) { // ~30fps sync
      const deg = orbitDiagTheta * 180 / Math.PI;
      document.getElementById('od-theta').value     = deg;
      document.getElementById('od-theta-num').value = deg.toFixed(1);
    }
  }
  orbitDiagLastT = ts;
  _odDraw();
  orbitDiagRAF = requestAnimationFrame(_odLoop);
}

// ---- Main drawing ----
function _odDraw() {
  const cv  = document.getElementById('orbit-diag-canvas');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  if (W < 10 || H < 10) return;

  const a = orbitDiagA, e = orbitDiagE;
  const b   = a * Math.sqrt(Math.max(0, 1 - e * e));
  const c_km = a * e;
  const r_p  = a * (1 - e);
  const r_a  = a * (1 + e);
  const p    = a * (1 - e * e);
  const theta = orbitDiagTheta;
  const r    = p / (1 + e * Math.cos(theta));
  const v    = visViva(r, a);
  const v_p  = visViva(r_p, a);
  const v_a  = e < 0.9999 ? visViva(r_a, a) : 0;
  const T    = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);

  // Scale to fit ellipse in canvas with 13% margin
  const mx  = 0.13;
  const sc  = Math.min(W * (1 - 2 * mx) / (2 * a), H * (1 - 2 * mx) / (2 * b));
  const a_px = a * sc, b_px = b * sc, c_px = c_km * sc;

  // Ellipse center + right focus (Earth)
  const cx = W / 2, cy = H / 2;
  const fx = cx + c_px, fy = cy;

  // Satellite screen position (y flipped: +y_math → −y_screen)
  const sx = fx + r * Math.cos(theta) * sc;
  const sy = fy - r * Math.sin(theta) * sc;

  // ── Local helpers ──────────────────────────────────────────────────
  function arrowHead(tx, ty, ux, uy, hw, hl) {
    const nx = -uy, ny = ux;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - ux*hl + nx*hw, ty - uy*hl + ny*hw);
    ctx.lineTo(tx - ux*hl - nx*hw, ty - uy*hl - ny*hw);
    ctx.closePath(); ctx.fill();
  }
  function dblArrow(x1, y1, x2, y2, color, lbl, ldx, ldy) {
    const dx = x2-x1, dy = y2-y1, len = Math.sqrt(dx*dx+dy*dy);
    if (len < 6) return;
    const ux = dx/len, uy = dy/len;
    const hl = Math.min(9, len*0.3), hw = 5;
    ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.lineWidth = 1.7; ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x1 + ux*hl, y1 + uy*hl);
    ctx.lineTo(x2 - ux*hl, y2 - uy*hl);
    ctx.stroke();
    arrowHead(x2, y2,  ux,  uy, hw, hl);
    arrowHead(x1, y1, -ux, -uy, hw, hl);
    if (lbl) {
      ctx.font = 'bold 12px IBM Plex Mono'; ctx.textAlign = 'center';
      ctx.fillStyle = color;
      ctx.fillText(lbl, (x1+x2)/2 + ldx, (y1+y2)/2 + ldy);
    }
  }
  function tick(x1, y1, x2, y2, color) {
    ctx.save();
    ctx.strokeStyle = color || 'rgba(200,210,240,0.2)';
    ctx.lineWidth = 0.8; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.restore();
  }

  // ── Background ─────────────────────────────────────────────────────
  ctx.fillStyle = '#070918';
  ctx.fillRect(0, 0, W, H);

  // Subtle grid
  ctx.strokeStyle = 'rgba(40,70,140,0.12)'; ctx.lineWidth = 0.5; ctx.setLineDash([]);
  for (let gx = 0; gx < W; gx += W/14) { ctx.beginPath(); ctx.moveTo(gx,0); ctx.lineTo(gx,H); ctx.stroke(); }
  for (let gy = 0; gy < H; gy += H/9)  { ctx.beginPath(); ctx.moveTo(0,gy); ctx.lineTo(W,gy); ctx.stroke(); }

  // ── Line of Apsides ────────────────────────────────────────────────
  ctx.strokeStyle = 'rgba(200,210,240,0.12)'; ctx.lineWidth = 1; ctx.setLineDash([6, 4]);
  ctx.beginPath(); ctx.moveTo(cx - a_px - 28, cy); ctx.lineTo(cx + a_px + 28, cy); ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = '10px IBM Plex Mono'; ctx.fillStyle = 'rgba(180,195,220,0.3)';
  ctx.textAlign = 'center';
  ctx.fillText('Line of Apsides', cx - c_px * 0.2, cy + Math.min(b_px * 0.28, 28));

  // ── Ellipse orbit ──────────────────────────────────────────────────
  ctx.strokeStyle = 'rgba(100,170,255,0.80)'; ctx.lineWidth = 1.8; ctx.setLineDash([]);
  ctx.beginPath(); ctx.ellipse(cx, cy, a_px, b_px, 0, 0, 2*Math.PI); ctx.stroke();

  // ── Annotation lines (with connector ticks) ────────────────────────
  // Annotation y positions (relative to major axis)
  const ya = cy - Math.max(b_px * 0.08, 16);   // a  — slightly above
  const yb_x = cx - Math.max(a_px * 0.06, 16); // b  — slightly left (x offset)
  const yc  = cy + 22;                          // c  — below axis
  const yra = cy + 42;                          // r_a
  const yrp = cy + 62;                          // r_p

  // a: ellipse center → periapsis
  tick(cx,       cy, cx,       ya,  'rgba(60,130,255,0.35)');
  tick(cx+a_px,  cy, cx+a_px,  ya,  'rgba(60,130,255,0.35)');
  dblArrow(cx, ya, cx+a_px, ya, '#3c8aff', 'a', 0, -13);

  // b: center → top of ellipse (vertical, offset left)
  tick(cx, cy, yb_x, cy,         'rgba(0,220,160,0.3)');
  tick(cx, cy-b_px, yb_x, cy-b_px, 'rgba(0,220,160,0.3)');
  dblArrow(yb_x, cy, yb_x, cy-b_px, '#00e5a0', 'b', -16, 0);

  // c: center → focus (only if meaningful)
  if (c_px > 5) {
    tick(cx, cy, cx, yc,  'rgba(255,136,0,0.3)');
    tick(fx, cy, fx, yc,  'rgba(255,136,0,0.3)');
    dblArrow(cx, yc, fx, yc, '#ff8800', 'c = ae', 0, 13);
  }

  // r_a: focus → apoapsis
  tick(cx-a_px, cy, cx-a_px, yra, 'rgba(255,68,102,0.3)');
  tick(fx,      cy, fx,      yra, 'rgba(255,68,102,0.25)');
  dblArrow(fx, yra, cx-a_px, yra, '#ff4466', 'rₐ', 0, 13);

  // r_p: focus → periapsis
  tick(cx+a_px, cy, cx+a_px, yrp, 'rgba(192,127,255,0.3)');
  tick(fx,      cy, fx,      yrp, 'rgba(192,127,255,0.25)');
  dblArrow(fx, yrp, cx+a_px, yrp, '#c07fff', 'r_p', 0, 13);

  // ── r (current distance) ─────────────────────────────────────────
  ctx.strokeStyle = 'rgba(230,240,255,0.35)'; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]);
  ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(sx, sy); ctx.stroke();
  ctx.setLineDash([]);
  const rm = Math.sqrt((sx-fx)*(sx-fx)+(sy-fy)*(sy-fy));
  if (rm > 20) {
    const mx_ = (fx+sx)/2, my_ = (fy+sy)/2;
    const nx_ = -(sy-fy)/rm, ny_ = (sx-fx)/rm;
    ctx.font = 'italic 12px serif'; ctx.fillStyle = 'rgba(210,220,240,0.55)';
    ctx.textAlign = 'center';
    ctx.fillText('r', mx_ + nx_*10, my_ + ny_*10);
  }

  // ── True anomaly arc ──────────────────────────────────────────────
  const arcR = Math.min(a_px * 0.2, Math.min(W, H) * 0.12, 70);
  ctx.strokeStyle = '#ffe45e'; ctx.lineWidth = 1.8; ctx.setLineDash([]);
  if (Math.abs(theta) > 0.03 && Math.abs(theta) < 2*Math.PI - 0.03) {
    ctx.beginPath();
    ctx.arc(fx, fy, arcR, 0, -theta, theta > 0);
    ctx.stroke();
  }
  // θ label
  if (Math.abs(theta) > 0.06) {
    const la = -theta / 2;
    const lr = arcR + 15;
    ctx.font = 'italic bold 15px serif'; ctx.fillStyle = '#ffe45e'; ctx.textAlign = 'center';
    ctx.fillText('θ', fx + lr * Math.cos(la), fy + lr * Math.sin(la));
  }
  // Periapsis direction tick (angle = 0 reference)
  ctx.strokeStyle = 'rgba(255,220,80,0.25)'; ctx.lineWidth = 1; ctx.setLineDash([3,3]);
  ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx + arcR * 1.3, fy); ctx.stroke();
  ctx.setLineDash([]);

  // ── Velocity vector ───────────────────────────────────────────────
  const vxp = -Math.sin(theta), vyp = e + Math.cos(theta);
  const vmg  = Math.sqrt(vxp*vxp + vyp*vyp);
  const vux  =  vxp / vmg;   // screen x (same)
  const vuy  = -vyp / vmg;   // screen y (flip)
  const V_LEN = Math.min(90, a_px * 0.28);
  const vScale = 0.35 + 0.65 * (v / v_p);
  const arrowL = V_LEN * vScale;
  ctx.strokeStyle = '#00ff88'; ctx.fillStyle = '#00ff88'; ctx.lineWidth = 2.2; ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + vux*arrowL, sy + vuy*arrowL); ctx.stroke();
  arrowHead(sx + vux*arrowL, sy + vuy*arrowL, vux, vuy, 7, 10);
  ctx.font = 'bold 12px IBM Plex Mono'; ctx.fillStyle = '#00ff88'; ctx.textAlign = 'left';
  ctx.fillText('V', sx + vux*(arrowL+14), sy + vuy*(arrowL+14));

  // ── Earth / Focus ─────────────────────────────────────────────────
  const eR = Math.max(10, Math.min(R_EARTH * sc, 24));
  // Glow
  const grd = ctx.createRadialGradient(fx, fy, 0, fx, fy, eR * 3);
  grd.addColorStop(0, 'rgba(50,120,255,0.25)'); grd.addColorStop(1, 'rgba(50,120,255,0)');
  ctx.fillStyle = grd; ctx.beginPath(); ctx.arc(fx, fy, eR*3, 0, 2*Math.PI); ctx.fill();
  // Body
  ctx.fillStyle = '#142050'; ctx.beginPath(); ctx.arc(fx, fy, eR, 0, 2*Math.PI); ctx.fill();
  ctx.strokeStyle = 'rgba(80,150,255,0.7)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(fx, fy, eR, 0, 2*Math.PI); ctx.stroke();
  // Label
  ctx.font = '10px IBM Plex Mono'; ctx.fillStyle = 'rgba(140,180,255,0.55)';
  ctx.textAlign = 'center'; ctx.fillText('Focus', fx, fy + eR + 13);

  // ── Apoapsis / Periapsis markers ──────────────────────────────────
  ctx.font = '10px IBM Plex Mono'; ctx.fillStyle = 'rgba(190,205,230,0.55)'; ctx.textAlign = 'center';
  ctx.fillText('Periapsis', cx + a_px, cy - 12);
  ctx.fillText('Apoapsis',  cx - a_px, cy - 12);
  // Dots
  ctx.fillStyle = 'rgba(190,205,230,0.35)';
  ctx.beginPath(); ctx.arc(cx + a_px, cy, 3, 0, 2*Math.PI); ctx.fill();
  ctx.beginPath(); ctx.arc(cx - a_px, cy, 3, 0, 2*Math.PI); ctx.fill();

  // ── Satellite ────────────────────────────────────────────────────
  const sgrd = ctx.createRadialGradient(sx, sy, 0, sx, sy, 14);
  sgrd.addColorStop(0, 'rgba(0,255,136,0.35)'); sgrd.addColorStop(1, 'rgba(0,255,136,0)');
  ctx.fillStyle = sgrd; ctx.beginPath(); ctx.arc(sx, sy, 14, 0, 2*Math.PI); ctx.fill();
  ctx.fillStyle = '#00ff88'; ctx.beginPath(); ctx.arc(sx, sy, 4.5, 0, 2*Math.PI); ctx.fill();
  ctx.strokeStyle = 'white'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(sx, sy, 4.5, 0, 2*Math.PI); ctx.stroke();

  // ── Update readouts ───────────────────────────────────────────────
  const fkm = v => v >= 1e6 ? v.toExponential(3)+' km' : v.toFixed(1)+' km';
  const fs  = s => s >= 86400 ? (s/86400).toFixed(3)+' d' : s >= 3600 ? (s/3600).toFixed(3)+' h' : s.toFixed(1)+' s';
  document.getElementById('od-T').textContent    = fs(T);
  document.getElementById('od-b').textContent    = fkm(b);
  document.getElementById('od-c').textContent    = fkm(c_km);
  document.getElementById('od-p').textContent    = fkm(p);
  document.getElementById('od-r').textContent    = fkm(r);
  document.getElementById('od-ra').textContent   = fkm(r_a);
  document.getElementById('od-rp').textContent   = fkm(r_p);
  document.getElementById('od-ha').textContent   = fkm(r_a - R_EARTH);
  document.getElementById('od-hp').textContent   = fkm(r_p - R_EARTH);
  document.getElementById('od-vp').textContent   = v_p.toFixed(4)+' km/s';
  document.getElementById('od-va').textContent   = v_a.toFixed(4)+' km/s';
  document.getElementById('od-vnow').textContent = v.toFixed(4)+' km/s';
}

// ════════════════════════════════════════════════════════════════════
// TIER 1 — UTC CLOCK, SGP4, GROUND STATIONS, CELESTRAK
// ════════════════════════════════════════════════════════════════════

// ---- UTC Clock ----
function getSimDate() {
  return new Date(simEpochMs + animTime * 1000);
}
function _dateToJD(d) {
  return 2440587.5 + d.getTime() / 86400000;
}
function updateClockDisplay() {
  const d = getSimDate();
  const utcStr =
    d.getUTCFullYear() + '-' +
    String(d.getUTCMonth()+1).padStart(2,'0') + '-' +
    String(d.getUTCDate()).padStart(2,'0') + ' ' +
    String(d.getUTCHours()).padStart(2,'0') + ':' +
    String(d.getUTCMinutes()).padStart(2,'0') + ':' +
    String(d.getUTCSeconds()).padStart(2,'0');
  const jd = _dateToJD(d).toFixed(3);
  const utcEl = document.getElementById('utc-display');
  const jdEl  = document.getElementById('jd-display');
  if (utcEl) utcEl.textContent = utcStr;
  if (jdEl)  jdEl.textContent  = jd;
}

// ---- SGP4 init ----
function initSGP4(line1, line2) {
  const badge = document.getElementById('sgp4-mode-badge');
  if (!window.satellite) {
    sgp4Satrec = null;
    if (badge) { badge.textContent = 'KEPLER'; badge.className = 'kepler'; }
    return;
  }
  try {
    sgp4Satrec = satellite.twoline2satrec(line1.trim(), line2.trim());
    // Set simEpochMs from TLE epoch stored in satrec
    const yr2 = sgp4Satrec.epochyr;
    const yr4 = yr2 < 57 ? 2000 + yr2 : 1900 + yr2;
    simEpochMs = Date.UTC(yr4, 0, 1) + (sgp4Satrec.epochdays - 1) * 86400000;
    // Update GAST offset so geographic positions are correct at animTime=0
    earthRotEpoch = _computeGAST_rad(simEpochMs);
    if (badge) { badge.textContent = 'SGP4'; badge.className = 'sgp4'; }
    console.log('[ORBITAL] SGP4 init OK, epoch:', new Date(simEpochMs).toISOString(), 'GAST:', (earthRotEpoch*180/Math.PI).toFixed(2)+'°');
  } catch(err) {
    sgp4Satrec = null;
    if (badge) { badge.textContent = 'KEPLER'; badge.className = 'kepler'; }
    console.warn('[ORBITAL] SGP4 init failed:', err);
  }
}

// ---- Satellite ECI position (km) ----
// Returns {x,y,z} in km in ECI frame (X=vernal equinox, Z=north pole)
function getSatECI(t_offset_sec) {
  if (sgp4Satrec && window.satellite) {
    const ms = simEpochMs + (animTime + t_offset_sec) * 1000;
    const result = satellite.propagate(sgp4Satrec, new Date(ms));
    if (result && result.position) return result.position;
  }
  // Keplerian fallback
  const { a, e, i, omega, M0 } = orbitalElements;
  const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
  const t_eff = animTime + t_offset_sec;
  const M = ((deg2rad(M0) + (t_eff / T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  const E = solveKepler(M, e);
  const nu = trueAnomalyFromE(E, e);
  const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
  const sp = orbitalTo3D(r, nu, i, effectiveRaan(), omega);
  // scene→ECI: scene_x=ECI_X, scene_y=ECI_Z, scene_z=-ECI_Y
  return { x: sp.x / SCALE, y: -sp.z / SCALE, z: sp.y / SCALE };
}

// ============= KEPLER 3D VISUALIZER =============

let kepler3dOpen = false;
let k3dRenderer = null, k3dScene = null, k3dCamera = null;
let k3dRaf = null;
let k3dSph = { theta: 0.6, phi: 1.05, r: 13 };
let k3dDragging = false, k3dPrevMouse = { x: 0, y: 0 };
let k3dSynced = true;
let k3dE = { a: 6878, e: 0.0, i: 51.6, O: 0.0, w: 0.0, nu: 45.0 };
let k3dObjs = {}, k3dLbls = {};

const K3D_C = {
  orbit: 0x3c8aff, ref: 0x4488ff, node: 0x00cc66,
  raan: 0x00cc66, inc: 0x44dd88, argp: 0x9966ff,
  nu: 0xff4444, sat: 0x00eeff, earth: 0x2255aa, peri: 0xff8800
};

function openKepler3D() {
  if (k3dSynced) _k3dFromMain();
  kepler3dOpen = true;
  document.getElementById('kepler3d-overlay').classList.add('visible');
  document.getElementById('btn-kepler3d').classList.add('active');
  _k3dInit();
  _k3dRebuild();
  _k3dSyncSliders();
  _k3dLoop();
}

function closeKepler3D() {
  kepler3dOpen = false;
  document.getElementById('kepler3d-overlay').classList.remove('visible');
  document.getElementById('btn-kepler3d').classList.remove('active');
  if (k3dRaf) { cancelAnimationFrame(k3dRaf); k3dRaf = null; }
}

function k3dToggleSync() {
  k3dSynced = !k3dSynced;
  const btn = document.getElementById('k3d-sync-btn');
  btn.textContent = k3dSynced ? '⟳ Synced with main view' : '✎ Independent mode';
  btn.classList.toggle('synced', k3dSynced);
  if (k3dSynced) { _k3dFromMain(); _k3dRebuild(); _k3dSyncSliders(); }
}

function _k3dFromMain() {
  k3dE.a  = orbitalElements.a;
  k3dE.e  = orbitalElements.e;
  k3dE.i  = orbitalElements.i;
  k3dE.O  = orbitalElements.omega_big;
  k3dE.w  = orbitalElements.omega;
  k3dE.nu = 45.0;
}

function k3dSlider(key, val) {
  k3dSynced = false;
  document.getElementById('k3d-sync-btn').textContent = '✎ Independent mode';
  document.getElementById('k3d-sync-btn').classList.remove('synced');
  k3dE[key] = parseFloat(val);
  const vEl = document.getElementById('k3d-' + key + '-val');
  if (vEl) {
    if (key === 'a') vEl.textContent = Math.round(k3dE.a) + ' km';
    else if (key === 'e') vEl.textContent = k3dE.e.toFixed(3);
    else vEl.textContent = k3dE[key].toFixed(1) + '°';
  }
  _k3dRebuild();
}

function _k3dSyncSliders() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('k3d-a', k3dE.a);  set('k3d-e', k3dE.e);
  set('k3d-i', k3dE.i);  set('k3d-O', k3dE.O);
  set('k3d-w', k3dE.w);  set('k3d-nu', k3dE.nu);
  document.getElementById('k3d-a-val').textContent  = Math.round(k3dE.a)  + ' km';
  document.getElementById('k3d-e-val').textContent  = k3dE.e.toFixed(3);
  document.getElementById('k3d-i-val').textContent  = k3dE.i.toFixed(1)   + '°';
  document.getElementById('k3d-O-val').textContent  = k3dE.O.toFixed(1)   + '°';
  document.getElementById('k3d-w-val').textContent  = k3dE.w.toFixed(1)   + '°';
  document.getElementById('k3d-nu-val').textContent = k3dE.nu.toFixed(1)  + '°';
}

function _k3dInit() {
  const canvas = document.getElementById('kepler3d-canvas');
  const wrap   = document.getElementById('kepler3d-canvas-wrap');
  const W = wrap.clientWidth, H = wrap.clientHeight;

  if (!k3dRenderer) {
    k3dRenderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    k3dRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    k3dRenderer.setClearColor(0x07091a, 1);

    canvas.addEventListener('pointerdown', e => {
      k3dDragging = true; k3dPrevMouse = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', e => {
      if (!k3dDragging) return;
      k3dSph.theta -= (e.clientX - k3dPrevMouse.x) * 0.006;
      k3dSph.phi = Math.max(0.08, Math.min(Math.PI - 0.08, k3dSph.phi + (e.clientY - k3dPrevMouse.y) * 0.006));
      k3dPrevMouse = { x: e.clientX, y: e.clientY };
      _k3dCam();
    });
    canvas.addEventListener('pointerup', () => k3dDragging = false);
    canvas.addEventListener('wheel', e => {
      k3dSph.r = Math.max(5, Math.min(35, k3dSph.r * (1 + e.deltaY * 0.001)));
      _k3dCam(); e.preventDefault();
    }, { passive: false });
  }
  k3dRenderer.setSize(W, H);

  if (!k3dScene) {
    k3dScene  = new THREE.Scene();
    k3dCamera = new THREE.PerspectiveCamera(42, W / H, 0.01, 500);
    k3dScene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const dl = new THREE.DirectionalLight(0xffffff, 0.7);
    dl.position.set(6, 9, 5); k3dScene.add(dl);
  } else {
    k3dCamera.aspect = W / H;
    k3dCamera.updateProjectionMatrix();
  }
  _k3dCam();
}

function _k3dCam() {
  const { theta, phi, r } = k3dSph;
  k3dCamera.position.set(
    r * Math.sin(phi) * Math.cos(theta),
    r * Math.cos(phi),
    r * Math.sin(phi) * Math.sin(theta)
  );
  k3dCamera.lookAt(0, 0, 0);
}

function _k3dClear() {
  for (const k in k3dObjs) {
    const o = k3dObjs[k]; if (!o) continue;
    k3dScene.remove(o);
    if (o.geometry) o.geometry.dispose();
    if (o.material) { if (Array.isArray(o.material)) o.material.forEach(m=>m.dispose()); else o.material.dispose(); }
  }
  k3dObjs = {};
  const lw = document.getElementById('k3d-labels'); if (lw) lw.innerHTML = '';
  k3dLbls = {};
}

function _k3dLine(pts, color, opacity=1) {
  const obj = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color, transparent: opacity<1, opacity })
  );
  k3dScene.add(obj); return obj;
}

function _k3dDashed(pts, color, dash=0.25, gap=0.1, opacity=0.65) {
  const obj = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineDashedMaterial({ color, dashSize: dash, gapSize: gap, transparent: true, opacity })
  );
  obj.computeLineDistances(); k3dScene.add(obj); return obj;
}

function _k3dSphere(r, color, emissive=0x000000) {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(r, 16, 16),
    new THREE.MeshPhongMaterial({ color, emissive })
  );
  k3dScene.add(m); return m;
}

function _k3dArc(startDir, axis, angleDeg, N=80) {
  const angle = angleDeg * Math.PI / 180;
  const pts = [];
  for (let k = 0; k <= N; k++) {
    pts.push(startDir.clone().applyAxisAngle(axis, (k / N) * angle));
  }
  return pts;
}

function _k3dLabel(key, txt, pos, color, small=false) {
  const lw = document.getElementById('k3d-labels');
  const div = document.createElement('div');
  div.className = 'k3d-label' + (small ? ' k3d-label-sm' : '');
  div.textContent = txt; div.style.color = color;
  lw.appendChild(div);
  k3dLbls[key] = { el: div, pos: pos.clone() };
}

function _k3dRebuild() {
  if (!k3dScene) return;
  _k3dClear();

  const { a: a_km, e, i: i_deg, O: O_deg, w: w_deg, nu: nu_deg } = k3dE;
  const i  = i_deg  * Math.PI / 180;
  const O  = O_deg  * Math.PI / 180;
  const w  = w_deg  * Math.PI / 180;
  const nu = nu_deg * Math.PI / 180;

  // Normalize: a = 5 scene units
  const a = 5;
  const sc = a / a_km;
  const b  = a * Math.sqrt(Math.max(0, 1 - e * e));
  const c  = a * e; // focus offset

  // ── Key unit vectors ──────────────────────────────────────────────
  // Ascending node (in equatorial XZ plane at angle O from +X)
  const nv = new THREE.Vector3(Math.cos(O), 0, Math.sin(O));
  // Orbital angular momentum (tilt north by i around ascending node)
  const hv = new THREE.Vector3(
    -Math.sin(O) * Math.sin(i),
     Math.cos(i),
     Math.cos(O) * Math.sin(i)
  );
  // Periapsis direction: rotate nv by w around hv
  const pv = nv.clone().applyAxisAngle(hv, w);
  // Q direction (90° from pv in orbital plane)
  const qv = new THREE.Vector3().crossVectors(hv, pv).normalize();

  // ── Reference plane (equatorial, XZ plane) ────────────────────────
  const refPl = new THREE.Mesh(
    new THREE.CircleGeometry(7, 80),
    new THREE.MeshBasicMaterial({ color: 0x1e3a5a, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
  );
  refPl.renderOrder = 0;
  refPl.rotation.x = Math.PI / 2; k3dScene.add(refPl); k3dObjs.refPl = refPl;
  // Grid circles on reference plane
  for (const r of [2.5, 5, 7]) {
    const pts = []; for (let k=0;k<=96;k++) { const t=(k/96)*Math.PI*2; pts.push(new THREE.Vector3(r*Math.cos(t),0,r*Math.sin(t))); }
    const gc = _k3dLine(pts, 0x223344, 0.35); gc.renderOrder = 1;
    k3dObjs['refC'+r] = gc;
  }

  // ── Reference direction ♈ ─────────────────────────────────────────
  const refArr = new THREE.ArrowHelper(new THREE.Vector3(1,0,0), new THREE.Vector3(0,0,0), 7.2, K3D_C.ref, 0.35, 0.18);
  k3dScene.add(refArr); k3dObjs.refArr = refArr;
  _k3dLabel('vernal', '♈', new THREE.Vector3(7.6, 0.1, 0), '#5599ff', true);

  // ── Orbital ellipse ───────────────────────────────────────────────
  const ellipseCenter = pv.clone().multiplyScalar(-c);
  const ePts = [];
  for (let k = 0; k <= 256; k++) {
    const t = (k / 256) * Math.PI * 2;
    ePts.push(ellipseCenter.clone().addScaledVector(pv, a * Math.cos(t)).addScaledVector(qv, b * Math.sin(t)));
  }
  k3dObjs.orbit = _k3dLine(ePts, K3D_C.orbit, 0.92);
  k3dObjs.orbit.renderOrder = 2;

  // ── Satellite & periapsis ─────────────────────────────────────────
  const r_nu = a * (1 - e * e) / (1 + e * Math.cos(nu));
  const satPos = pv.clone().multiplyScalar(r_nu * Math.cos(nu)).addScaledVector(qv, r_nu * Math.sin(nu));
  const satMesh = _k3dSphere(0.13, K3D_C.sat, 0x003344);
  satMesh.position.copy(satPos); satMesh.renderOrder = 3; k3dObjs.sat = satMesh;

  // Periapsis point
  const periPos = pv.clone().multiplyScalar(a * (1 - e));
  const periMesh = _k3dSphere(0.09, K3D_C.peri);
  periMesh.position.copy(periPos); periMesh.renderOrder = 3; k3dObjs.peri = periMesh;

  // Earth
  const earthMesh = _k3dSphere(0.14, K3D_C.earth, 0x112244);
  earthMesh.renderOrder = 3; k3dObjs.earthM = earthMesh;

  // Radius vector (dashed)
  k3dObjs.radL = _k3dDashed([new THREE.Vector3(0,0,0), satPos.clone()], 0x5577aa, 0.18, 0.08, 0.45);
  k3dObjs.radL.renderOrder = 2;

  // ── Ascending node line ───────────────────────────────────────────
  k3dObjs.nodeL = _k3dDashed([nv.clone().multiplyScalar(-7.2), nv.clone().multiplyScalar(7.2)], K3D_C.node, 0.3, 0.1, 0.7);
  k3dObjs.nodeL.renderOrder = 2;
  _k3dLabel('node', 'Ascending node  ☊', nv.clone().multiplyScalar(5.8), '#00cc66', true);

  // ── Angular momentum direction (h, dashed thin) ───────────────────
  k3dObjs.hL = _k3dDashed([new THREE.Vector3(0,0,0), hv.clone().multiplyScalar(5.5)], 0x335577, 0.15, 0.06, 0.4);
  k3dObjs.hL.renderOrder = 2;
  _k3dLabel('h', 'h', hv.clone().multiplyScalar(5.9), '#335577', true);

  // ── RAAN arc (Ω) ─────────────────────────────────────────────────
  const rR = 3.8;
  if (Math.abs(O_deg) > 1) {
    const raanPts = _k3dArc(new THREE.Vector3(rR, 0, 0), new THREE.Vector3(0, -1, 0), O_deg);
    k3dObjs.raanArc = _k3dLine(raanPts, K3D_C.raan, 0.9);
    k3dObjs.raanArc.renderOrder = 2;
    const midO = O / 2;
    _k3dLabel('raan', 'Ω', new THREE.Vector3(rR*1.15*Math.cos(midO), 0.1, rR*1.15*Math.sin(midO)), '#00cc66');
  }

  // ── Inclination arc (i) ───────────────────────────────────────────
  // ev = direction perpendicular to ascending node in the equatorial plane
  // (direction of orbital motion at node when i=0 — orbit "lifts" from here)
  const ev = new THREE.Vector3(Math.sin(O), 0, -Math.cos(O));
  const iR = 3.0;
  if (Math.abs(i_deg) > 1) {
    const incPts = _k3dArc(ev.clone().multiplyScalar(iR), nv.clone(), i_deg);
    k3dObjs.incArc = _k3dLine(incPts, K3D_C.inc, 0.9);
    k3dObjs.incArc.renderOrder = 2;
    const incMid = ev.clone().multiplyScalar(iR).applyAxisAngle(nv.clone(), i / 2);
    _k3dLabel('inc', 'i', incMid.clone().multiplyScalar(1.22), '#44dd88');
  }

  // ── Argument of perigee arc (ω) ───────────────────────────────────
  const wR = 2.2;
  if (Math.abs(w_deg) > 1) {
    const wPts = _k3dArc(nv.clone().multiplyScalar(wR), hv.clone(), w_deg);
    k3dObjs.argpArc = _k3dLine(wPts, K3D_C.argp, 0.9);
    k3dObjs.argpArc.renderOrder = 2;
    const wMid = nv.clone().multiplyScalar(wR).applyAxisAngle(hv.clone(), w / 2);
    _k3dLabel('argp', 'ω', wMid.clone().multiplyScalar(1.22), '#9966ff');
  }

  // ── True anomaly arc (ν) ──────────────────────────────────────────
  const nuR = 1.6;
  if (Math.abs(nu_deg) > 1) {
    const nuPts = _k3dArc(pv.clone().multiplyScalar(nuR), hv.clone(), nu_deg);
    k3dObjs.nuArc = _k3dLine(nuPts, K3D_C.nu, 0.9);
    k3dObjs.nuArc.renderOrder = 2;
    const nuMid = pv.clone().multiplyScalar(nuR).applyAxisAngle(hv.clone(), nu / 2);
    _k3dLabel('nu', 'ν', nuMid.clone().multiplyScalar(1.28), '#ff4444');
  }

  // ── Periapsis direction tick ──────────────────────────────────────
  k3dObjs.periL = _k3dDashed([new THREE.Vector3(0,0,0), pv.clone().multiplyScalar(a*(1-e)+0.5)], K3D_C.peri, 0.2, 0.08, 0.5);
  k3dObjs.periL.renderOrder = 2;
  _k3dLabel('peri', 'Periapsis', periPos.clone().addScaledVector(pv, 0.5), '#ff8800', true);

  // Satellite label
  _k3dLabel('sat', '●', satPos.clone().addScaledVector(satPos.clone().normalize(), 0.4), '#00eeff', true);
}

function _k3dUpdateLabels() {
  const canvas = document.getElementById('kepler3d-canvas');
  if (!canvas || !k3dCamera) return;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const proj = new THREE.Matrix4().multiplyMatrices(k3dCamera.projectionMatrix, k3dCamera.matrixWorldInverse);
  for (const key in k3dLbls) {
    const { el, pos } = k3dLbls[key];
    const ndc = pos.clone().applyMatrix4(proj);
    if (ndc.z > 1) { el.style.display = 'none'; continue; }
    el.style.display = '';
    el.style.left = ((ndc.x * 0.5 + 0.5) * W).toFixed(1) + 'px';
    el.style.top  = ((-ndc.y * 0.5 + 0.5) * H).toFixed(1) + 'px';
  }
}

function _k3dLoop() {
  if (!kepler3dOpen) return;
  k3dRaf = requestAnimationFrame(_k3dLoop);
  const wrap = document.getElementById('kepler3d-canvas-wrap');
  const W = wrap.clientWidth, H = wrap.clientHeight;
  const dpr = Math.min(window.devicePixelRatio, 2);
  if (k3dRenderer.domElement.width !== Math.round(W * dpr) || k3dRenderer.domElement.height !== Math.round(H * dpr)) {
    k3dRenderer.setSize(W, H);
    k3dCamera.aspect = W / H;
    k3dCamera.updateProjectionMatrix();
  }
  k3dRenderer.render(k3dScene, k3dCamera);
  _k3dUpdateLabels();
}

// ════════════════════════════════════════════════════════════════════
// ============= ANIMATION LOOP =============
function animate() {
  requestAnimationFrame(animate);

  if (animating) {
    const { a, e, i, omega_big, omega } = orbitalElements;

    // Orbital period
    const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU); // seconds
    // speedFactor is now fully user-controlled (userSpeedMult).
    // 1× = real time; Auto = T/10 (one orbit in ~10s)
    const speedFactor = userSpeedMult;
    animTime += 0.016 * speedFactor;


    // --- SSO Simulation: 1 real second = 1 simulated day ---
    if (ssoSimActive) {
      const deltaDays = 0.016; // 16ms real → 1 day simulated
      ssoElapsedDays += deltaDays;
      sunAngleDeg += SUN_ORBIT_RATE * deltaDays;          // sun moves ~0.9856°/day
      j2RaanOffset += computeJ2RaanRate(orbitalElements) * deltaDays * 86400; // deg/s → deg/day
      frameCount++;
      if (frameCount % 10 === 0) {
        buildOrbit();
        updateDisplayValues();
      }
      updateSSOStatusBar();
    }
    // --- Plain J2: accumulate drift at display speed ---
    else if (j2Enabled) {
      j2RaanOffset += computeJ2RaanRate(orbitalElements) * speedFactor * 0.016;
      frameCount++;
      if (frameCount % 10 === 0) {
        buildOrbit();
        updateDisplayValues();
      }
    }

    if (hohmannAnimActive) {
      // --- Hohmann animation controls satellite position ---
      updateHohmannAnim();
    } else if (beAnimActive) {
      // --- Bi-elliptic animation controls satellite position ---
      updateBiEllipticAnim();
    } else if (pcAnimActive) {
      // --- Plane change animation controls satellite position ---
      updatePlaneChangeAnim();
    } else {
      // --- Normal satellite animation ---
      // M = M₀ (epoch offset) + elapsed fraction of orbit
      const M  = ((deg2rad(orbitalElements.M0) + (animTime / T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const M_deg = (M * 180 / Math.PI);
      const m0El = document.getElementById('val-M0');
      if (m0El) m0El.textContent = M_deg.toFixed(1);
      const gtM0Val = document.getElementById('gt-val-M0');
      if (gtM0Val) gtM0Val.textContent = M_deg.toFixed(1) + '°';

      if (!_mainOrbitHidden) {
        // Only update satellite position + trail when main orbit is visible
        const E  = solveKepler(M, e);
        const nu = trueAnomalyFromE(E, e);
        const r  = a * (1 - e * e) / (1 + e * Math.cos(nu));
        const pos = orbitalTo3D(r, nu, i, effectiveRaan(), omega);
        satelliteMesh.position.copy(pos);

        // Trail (ring buffer — no per-frame allocation)
        if (trailCount < MAX_TRAIL_POINTS) {
          _trailPos[trailCount * 3]     = pos.x;
          _trailPos[trailCount * 3 + 1] = pos.y;
          _trailPos[trailCount * 3 + 2] = pos.z;
          trailCount++;
        } else {
          _trailPos.copyWithin(0, 3);
          const _last = (MAX_TRAIL_POINTS - 1) * 3;
          _trailPos[_last] = pos.x; _trailPos[_last + 1] = pos.y; _trailPos[_last + 2] = pos.z;
        }
        _trailGeo.attributes.position.needsUpdate = true;
        _trailGeo.setDrawRange(0, trailCount);
      } else {
        // Clear any leftover trail when orbit hidden
        if (trailCount > 0) { trailCount = 0; _trailGeo.setDrawRange(0, 0); }
      }
    }
  }

  // Orbit B animation
  if (showCompare && satelliteMesh2) {
    const { a: a2, e: e2, i: i2, omega_big: ob2, omega: om2 } = orbitalElements2;
    const T2 = 2 * Math.PI * Math.sqrt(Math.pow(a2, 3) / MU);
    const sf2 = Math.max(T2 / 10, 300);
    animTime2 += 0.016 * sf2;
    const M2 = ((deg2rad(orbitalElements2.M0 || 0) + (animTime2 / T2) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const E2 = solveKepler(M2, e2);
    const nu2 = trueAnomalyFromE(E2, e2);
    const r2 = a2 * (1 - e2 * e2) / (1 + e2 * Math.cos(nu2));
    const pos2 = orbitalTo3D(r2, nu2, i2, ob2, om2);
    satelliteMesh2.position.copy(pos2);

    // Trail2 (ring buffer)
    if (trailCount2 < MAX_TRAIL_POINTS) {
      _trailPos2[trailCount2 * 3]     = pos2.x;
      _trailPos2[trailCount2 * 3 + 1] = pos2.y;
      _trailPos2[trailCount2 * 3 + 2] = pos2.z;
      trailCount2++;
    } else {
      _trailPos2.copyWithin(0, 3);
      const _last2 = (MAX_TRAIL_POINTS - 1) * 3;
      _trailPos2[_last2] = pos2.x; _trailPos2[_last2 + 1] = pos2.y; _trailPos2[_last2 + 2] = pos2.z;
    }
    _trailGeo2.attributes.position.needsUpdate = true;
    _trailGeo2.setDrawRange(0, trailCount2);
  }

  // Rotate Earth — realistic mode uses the true sidereal rate scaled by simulation speedFactor
  let earthRotDelta;
  if (realisticEarth) {
    // Physically correct: Earth sidereal rate × same time compression as the satellite
    earthRotDelta = EARTH_ROT_RATE * userSpeedMult * 0.016;
  } else {
    earthRotDelta = 0.0005; // arbitrary slow spin for visual appeal
  }
  earthMesh.rotation.y += earthRotDelta;
  earthRotAngle        += earthRotDelta;
  // Clouds rotate slightly faster than Earth (they drift)
  if (_earthCloudMesh) _earthCloudMesh.rotation.y += earthRotDelta * 1.02;

  // Ground track: full redraw at low speed (≤×10), dot-only at high speed
  if (groundTrackOpen) {
    const gtCanvas = document.getElementById('groundtrack-canvas');
    if (gtCanvas && gtCanvas.width > 0) {
      frameCount++;
      // At real-time or slow speeds: full redraw every frame (or every 4 frames)
      // At high speeds (>×10): full redraw every ~1s, dot-only otherwise
      const slowMode = userSpeedMult <= 10;
      if (slowMode) {
        if (frameCount % 4 === 0) drawGroundTrack();
        else {
          const ctx = gtCanvas.getContext('2d');
          drawGroundTrackDot(ctx, gtCanvas.width, gtCanvas.height);
        }
      } else {
        if (frameCount % 60 === 0) {
          drawGroundTrack();
        } else {
          const ctx = gtCanvas.getContext('2d');
          drawGroundTrackDot(ctx, gtCanvas.width, gtCanvas.height);
        }
      }
    }
  }

  // Realistic Earth CDN shader: keep sunDir uniform in sync every frame
  if (_cdnEarthActive && _realisticUniforms) {
    _realisticUniforms.sunDir.value.copy(computeEclipticSunDir());
  }

  // Sun: update position + eclipse check each frame
  if (showSun) {
    updateSunPosition();
    if (satelliteMesh) {
      const inShade = isSatelliteInEclipse(satelliteMesh.position, computeEclipticSunDir());
      if (inShade !== inEclipse) {
        inEclipse = inShade;
        updateEclipseBadge(inEclipse);
      }
    }
  }

  // SpaceBook: update each satellite mesh position
  if (_spbSatMeshes.size > 0) {
    _spbSatMeshes.forEach((mesh, noradId) => {
      const sel = _spbSelected.get(noradId);
      if (!sel) return;
      const p = _spbGetParsed(noradId, sel.s);
      if (!p) return;
      const T_spb = 2 * Math.PI * Math.sqrt(Math.pow(p.a, 3) / MU);
      const M_spb = ((deg2rad(p.M0) + (animTime / T_spb) * 2 * Math.PI) % (2*Math.PI) + 2*Math.PI) % (2*Math.PI);
      const E_spb = solveKepler(M_spb, p.e);
      const nu_spb = trueAnomalyFromE(E_spb, p.e);
      const r_spb  = p.a * (1 - p.e * p.e) / (1 + p.e * Math.cos(nu_spb));
      const pos_spb = orbitalTo3D(r_spb, nu_spb, p.i, p.omega_big, p.omega);
      mesh.position.copy(pos_spb);
    });
  }

  updateLabels();
  updateDistRingLabels();
  updateSpeedHUD(orbitalElements.a, orbitalElements.e);
  updateClockDisplay();
  if (_constellationSats.size > 0) _constellationUpdatePositions();
  renderer.render(scene, camera);
}

// ============= INDEXEDDB HELPERS =============
function _idbOpen() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('orbital_db', 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore('kv');
    req.onsuccess = e => res(e.target.result);
    req.onerror   = () => rej(req.error);
  });
}
async function _idbGet(key) {
  const db = await _idbOpen();
  return new Promise((res, rej) => {
    const r = db.transaction('kv','readonly').objectStore('kv').get(key);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function _idbSet(key, val) {
  const db = await _idbOpen();
  return new Promise((res, rej) => {
    const r = db.transaction('kv','readwrite').objectStore('kv').put(val, key);
    r.onsuccess = () => res(); r.onerror = () => rej(r.error);
  });
}

// ============= FILE SYSTEM ACCESS (TLE.txt) =============
let _fsHandle       = null;  // FileSystemDirectoryHandle (permission granted)
let _fsHandleStored = null;  // Raw handle from IDB (permission may be 'prompt')

async function _fsInit() {
  if (!window.showDirectoryPicker) return false;
  try {
    const h = await _idbGet('fs_dir_handle');
    if (!h) return false;
    _fsHandleStored = h; // always cache so we can retry with user gesture later
    const perm = await h.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') { _fsHandle = h; _fsSyncFolderBtn(); return true; }
  } catch (_) {}
  return false;
}

// Call from a user-gesture context (button click) to re-request permission
// on the stored handle without showing the full folder picker again.
async function _fsReactivate() {
  if (_fsHandle) return true;   // already active
  if (!_fsHandleStored) return false;
  try {
    const perm = await _fsHandleStored.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') { _fsHandle = _fsHandleStored; _fsSyncFolderBtn(); return true; }
  } catch(_) {}
  return false;
}

async function _fsPickFolder() {
  if (!window.showDirectoryPicker) {
    _showActionToast('⚠ File System API requires Chrome/Edge'); return false;
  }
  try {
    const h = await window.showDirectoryPicker({ id: 'orbital', mode: 'readwrite', startIn: 'documents' });
    _fsHandle = h;
    _fsHandleStored = h;
    await _idbSet('fs_dir_handle', h);
    _fsSyncFolderBtn();
    _showActionToast('📁 Folder set: ' + h.name);
    return true;
  } catch (e) {
    if (e.name !== 'AbortError') _showActionToast('⚠ ' + e.message);
    return false;
  }
}

function _fsSyncFolderBtn() {
  for (const id of ['spb-folder-btn', 'tlf-folder-btn', 'tlelib-folder-btn']) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    if (_fsHandle) { btn.textContent = '📁 ' + _fsHandle.name; btn.classList.add('active'); }
    else           { btn.textContent = '📁 Dossier';            btn.classList.remove('active'); }
  }
}

async function _fsGetTLEFileHandle(create = false) {
  if (!_fsHandle) return null;
  try {
    const dir = await _fsHandle.getDirectoryHandle('TLE', { create });
    return await dir.getFileHandle('TLE.txt', { create });
  } catch (_) { return null; }
}

async function _fsReadTLEFile() {
  const fh = await _fsGetTLEFileHandle(false);
  if (!fh) return null;
  return (await fh.getFile()).text();
}

async function _fsAppendTLEBatch(rawText, satCount) {
  const fh = await _fsGetTLEFileHandle(true);
  if (!fh) return false;
  try {
    let existing = '';
    try { existing = await (await fh.getFile()).text(); } catch (_) {}
    const ts     = new Date().toISOString();
    const header = `\n# FETCH_START ${ts} ${satCount}\n`;
    const footer = '\n# FETCH_END\n';
    const content = (existing || '# ORBITAL TLE History\n') + header + rawText + footer;
    const wr = await fh.createWritable();
    await wr.write(content); await wr.close();
    return true;
  } catch (e) { console.warn('[FS] Write failed:', e); return false; }
}

// ============= SPACEBOOK SEARCH =============
const SPB_RAW_URL  = 'https://spacebook.com/api/entity/tle';
const SPB_PROXIES  = [
  { url: 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(SPB_RAW_URL), json: false },
  { url: 'https://corsproxy.io/?url='               + encodeURIComponent(SPB_RAW_URL), json: false },
  { url: 'https://api.allorigins.win/get?url='      + encodeURIComponent(SPB_RAW_URL), json: true  },
];
const SPB_TIMEOUT_MS  = 20000;
const SPB_MAX_ROWS    = 400;
const SPB_CACHE_KEY   = 'spb_catalog_v2';
const SPB_TS_KEY      = 'spb_catalog_ts';
const SPB_CACHE_TTL   = 24 * 3600 * 1000;   // 24 h

// Orbit display colors (up to 12 simultaneous)
const SPB_COLORS = [
  0xff6644, 0x44ff88, 0xffdd44, 0xff44cc, 0x44ccff,
  0xcc88ff, 0x88ff44, 0xff8844, 0x44ffcc, 0xff4488,
  0xaaffee, 0xffbb44,
];

// Constellation filter definitions (prefix matching on name)
const SPB_CONSTS = {
  'All':       null,
  'Starlink':  ['STARLINK'],
  'OneWeb':    ['ONEWEB'],
  'GPS':       ['GPS', 'NAVSTAR'],
  'Galileo':   ['GALILEO'],
  'GLONASS':   ['GLONASS'],
  'Iridium':   ['IRIDIUM'],
  'ISS':       ['ISS', 'ZARYA', 'PROGRESS', 'SOYUZ', 'NAUKA'],
  'NOAA':      ['NOAA'],
  'Landsat':   ['LANDSAT'],
  'Sentinel':  ['SENTINEL'],
  'Hubble':    ['HST'],
};

let _spbCatalog    = null;    // latest-per-satellite array
let _spbVersionMap = new Map(); // noradId → [{...sat, fetchDate}, ...] newest first
let _spbFiltered   = [];
let _spbAbort      = null;
let _spbConstKey   = 'All';
let _spbSelected   = new Map();  // noradId → {s, color}
let _spbOrbitLines = new Map();  // noradId → THREE.Line
let _spbSatMeshes  = new Map();  // noradId → THREE.Mesh (small satellite sphere)
let _spbParsedCache= new Map();  // noradId → parseTLEFull result (cached)
let _spbColorIdx   = 0;

// Convert THREE.js integer color (e.g. 0xff6644) to CSS rgb string '255,102,68'
function _spbIntToRgb(hex) {
  return `${(hex>>16)&255},${(hex>>8)&255},${hex&255}`;
}

// Return cached parseTLEFull result for a satellite
function _spbGetParsed(noradId, s) {
  if (!_spbParsedCache.has(noradId)) {
    const p = parseTLEFull(s.name + '\n' + s.l1 + '\n' + s.l2);
    if (p) _spbParsedCache.set(noradId, p);
  }
  return _spbParsedCache.get(noradId) || null;
}

// ── Open / Close ──────────────────────────────────────────────
function openSpbModal() {
  document.getElementById('spb-modal').classList.add('visible');
  _spbBuildConstBar();
  _fsInit().then(ok => { if (ok) _spbTryLoadFromFile(); else _spbLoadCache(); });
  document.getElementById('spb-input').focus();
}

async function _spbTryLoadFromFile() {
  try {
    const text = await _fsReadTLEFile();
    if (text && text.includes('# FETCH_START')) {
      _spbCatalog = _spbParseBatchedTLEFile(text);
      const count = _spbVersionMap.size;
      const batches = (text.match(/# FETCH_START/g) || []).length;
      _spbSetCacheBar(`📁 TLE.txt loaded — ${count} satellites · ${batches} fetch batch${batches!==1?'es':''}`);
      _spbFilter();
      return;
    }
  } catch (_) {}
  _spbLoadCache();
}

function closeSpbModal() {
  if (_spbAbort) { _spbAbort.abort(); _spbAbort = null; }
  document.getElementById('spb-modal').classList.remove('visible');
}

// ── Constellation filter bar ──────────────────────────────────
function _spbBuildConstBar() {
  const bar = document.getElementById('spb-const-bar');
  if (bar.children.length) return;   // already built
  for (const key of Object.keys(SPB_CONSTS)) {
    const btn = document.createElement('button');
    btn.className = 'spb-const-btn' + (key === 'All' ? ' active' : '');
    btn.textContent = key;
    btn.onclick = () => _spbSetConst(key);
    btn.dataset.key = key;
    bar.appendChild(btn);
  }
}

function _spbSetConst(key) {
  _spbConstKey = key;
  document.querySelectorAll('.spb-const-btn').forEach(b => b.classList.toggle('active', b.dataset.key === key));
  _spbFilter();
}

// ── localStorage cache ────────────────────────────────────────
function _spbLoadCache() {
  try {
    const ts = parseInt(localStorage.getItem(SPB_TS_KEY) || '0');
    const age = Date.now() - ts;
    if (age < SPB_CACHE_TTL) {
      const raw = localStorage.getItem(SPB_CACHE_KEY);
      if (raw) {
        _spbCatalog = JSON.parse(raw);
        const mins = Math.round(age / 60000);
        _spbSetCacheBar(`Catalog cached ${mins < 60 ? mins + ' min' : Math.round(mins/60) + ' h'} ago — ${_spbCatalog.length} satellites`);
        _spbFilter();
        return;
      }
    }
  } catch (_) {}
  _spbSetCacheBar('No data cached — click "Fetch All TLEs"');
}

function _spbSaveCache() {
  try {
    localStorage.setItem(SPB_CACHE_KEY, JSON.stringify(_spbCatalog));
    localStorage.setItem(SPB_TS_KEY, String(Date.now()));
  } catch (_) { /* storage full, skip */ }
}

// ── Fetch ─────────────────────────────────────────────────────
async function _spbFetch() {
  const btn = document.getElementById('spb-fetch-btn');
  btn.disabled = true;
  document.getElementById('spb-offline-warn').style.display = 'none';
  _spbSetStatus('⏳ Connecting to SpaceBook…');
  const errors = [];

  for (const proxy of SPB_PROXIES) {
    const host = new URL(proxy.url).hostname;
    _spbSetStatus(`⏳ ${host} — downloading catalog (~4 MB)…`);
    _spbAbort = new AbortController();
    const timer = setTimeout(() => _spbAbort.abort(), SPB_TIMEOUT_MS);
    try {
      const resp = await fetch(proxy.url, { signal: _spbAbort.signal });
      clearTimeout(timer);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      let text;
      if (proxy.json) { const d = await resp.json(); text = d.contents; }
      else            { text = await resp.text(); }
      if (!text || text.length < 200) throw new Error('Empty response');
      _spbCatalog = _spbParseTLEText(text);
      _spbAbort = null;
      _spbSaveCache();
      // Save to TLE.txt (appends — keeps history)
      if (_fsHandle) {
        _fsAppendTLEBatch(text, _spbCatalog.length).then(ok => {
          if (ok) _showActionToast('💾 Saved to TLE/TLE.txt');
          // Reload from file to rebuild version map
          _spbTryLoadFromFile();
        });
      }
      _spbSetCacheBar(`Fetched just now — ${_spbCatalog.length} satellites`);
      _spbSetStatus('');
      _spbFilter();
      btn.disabled = false;
      return;
    } catch (e) {
      clearTimeout(timer);
      errors.push(host + ': ' + (e.name === 'AbortError' ? 'timeout (20 s)' : e.message));
    }
  }

  _spbAbort = null;
  btn.disabled = false;
  if (location.protocol === 'file:') document.getElementById('spb-offline-warn').style.display = 'block';
  _spbSetStatus('⚠ All proxies failed — ' + errors.join(' | '));
}

// ── Parse raw TLE text ────────────────────────────────────────
function _spbFmtDesig(d) {
  // "58002B" → "1958-002B"   "98067A" → "1998-067A"
  if (!d || d.length < 5) return d || '—';
  const yy = parseInt(d.substring(0, 2));
  const yr = yy >= 57 ? 1900 + yy : 2000 + yy;
  const rest = d.substring(2).trim();
  return yr + '-' + rest;
}

function _spbOrbitClass(h) {
  if (h < 0)     return '?';
  if (h < 2000)  return 'LEO';
  if (h < 35000) return 'MEO';
  if (h < 36500) return 'GEO';
  return 'HEO';
}

function _spbParseTLEText(text) {
  const lines = text.split('\n').map(l => l.trimEnd()).filter(l => l.length > 0);
  const sats = [];
  let i = 0;
  while (i < lines.length) {
    let name = '', l1 = '', l2 = '';
    // Try to grab a name line (doesn't start with "1 " or "2 ")
    if (lines[i] && !/^[12] /.test(lines[i])) { name = lines[i].trim(); i++; }
    if (i < lines.length && lines[i].startsWith('1 ')) { l1 = lines[i]; i++; }
    if (i < lines.length && lines[i].startsWith('2 ')) { l2 = lines[i]; i++; }
    if (l1.length < 50 || l2.length < 50) { i++; continue; }
    try {
      const noradId   = l1.substring(2, 7).trim();
      const intlRaw   = l1.substring(9, 17).trim();
      const intlDesig = _spbFmtDesig(intlRaw);
      const inc       = parseFloat(l2.substring(8, 16));
      const ecc       = parseFloat('0.' + l2.substring(26, 33).trim());
      const mm        = parseFloat(l2.substring(52, 63));
      const n_rad     = mm * 2 * Math.PI / 86400;
      const a         = Math.pow(398600.4418 / (n_rad * n_rad), 1 / 3);
      const h         = Math.round(a - 6378);
      const period    = (1440 / mm).toFixed(1);
      // Use name if present, else fall back to formatted international designator
      const dispName  = name || intlDesig;
      sats.push({ name: dispName, noradId, intlDesig, intlRaw,
                  inc: inc.toFixed(2), ecc: ecc.toFixed(6),
                  h, period, orbit: _spbOrbitClass(h), l1, l2 });
    } catch (_) {}
  }
  return sats;
}

// ── Multi-batch TLE.txt parser ────────────────────────────────
function _spbParseBatchedTLEFile(text) {
  const sections = text.split(/^# FETCH_START /m).slice(1);  // skip header
  const batches  = [];
  for (const sec of sections) {
    const nl   = sec.indexOf('\n');
    if (nl < 0) continue;
    const meta = sec.substring(0, nl).trim();         // "2026-03-12T10:30:00.000Z 1247"
    const date = new Date(meta.split(' ')[0]);
    if (isNaN(date.getTime())) continue;
    const body = sec.substring(nl + 1).split('# FETCH_END')[0];
    batches.push({ date, body });
  }
  batches.sort((a, b) => b.date - a.date);    // newest first

  // Build version map: noradId → [{...sat, fetchDate}, ...] newest first
  const vmap = new Map();
  for (const { date, body } of batches) {
    for (const s of _spbParseTLEText(body)) {
      if (!vmap.has(s.noradId)) vmap.set(s.noradId, []);
      const list  = vmap.get(s.noradId);
      const isDup = list.some(e => e.l1 === s.l1);    // same epoch already present
      if (!isDup) list.push({ ...s, fetchDate: date });
    }
  }
  _spbVersionMap = vmap;

  // Catalog = latest entry per satellite
  const catalog = [];
  vmap.forEach(versions => catalog.push(versions[0]));
  return catalog;
}

// ── Epoch selector popup ──────────────────────────────────────
let _spbEpochPopup = null;

function _spbShowEpochs(noradId, rowIdx, btnEl) {
  if (_spbEpochPopup) { _spbEpochPopup.remove(); _spbEpochPopup = null; }
  const versions = _spbVersionMap.get(noradId);
  if (!versions || versions.length <= 1) return;

  const rect  = btnEl.getBoundingClientRect();
  const popup = document.createElement('div');
  popup.id = 'spb-epoch-popup';
  popup.style.top  = (rect.bottom + 4) + 'px';
  popup.style.left = rect.left + 'px';

  versions.forEach((v, i) => {
    const d    = v.fetchDate;
    const lbl  = d ? d.toLocaleDateString('en-CA') + ' ' + d.toTimeString().substring(0, 5) : '—';
    const item = document.createElement('div');
    item.className = 'spb-epoch-item' + (i === 0 ? ' latest' : '');
    item.textContent = (i === 0 ? '✓ ' : '  ') + lbl;
    item.onclick = () => {
      _spbFiltered[rowIdx] = { ...v };
      _spbParsedCache.delete(noradId);
      if (_spbSelected.has(noradId)) _spbSelected.get(noradId).s = v;
      _spbRenderRows();
      _showActionToast('📅 Epoch: ' + lbl);
      popup.remove(); _spbEpochPopup = null;
    };
    popup.appendChild(item);
  });

  document.body.appendChild(popup);
  _spbEpochPopup = popup;
  setTimeout(() => {
    document.addEventListener('click', function _cls(e) {
      if (!popup.contains(e.target)) {
        popup.remove(); _spbEpochPopup = null;
        document.removeEventListener('click', _cls);
      }
    });
  }, 0);
}

// ── Filter + render ───────────────────────────────────────────
function _spbFilter() {
  if (!_spbCatalog) { _spbSetStatus('No catalog loaded.'); return; }
  const q    = (document.getElementById('spb-input').value || '').trim().toLowerCase();
  const cPfx = SPB_CONSTS[_spbConstKey];
  let list   = _spbCatalog;

  // Constellation filter
  if (cPfx) {
    list = list.filter(s => cPfx.some(p => s.name.toUpperCase().startsWith(p)));
  }
  // Text search
  if (q) {
    list = list.filter(s =>
      s.name.toLowerCase().includes(q) ||
      s.noradId.includes(q) ||
      s.intlDesig.toLowerCase().includes(q) ||
      s.intlRaw.toLowerCase().includes(q)
    );
  }
  _spbFiltered = list;
  _spbRenderRows();
}

function _spbRenderRows() {
  const tbody = document.getElementById('spb-tbody');
  const total = _spbFiltered.length;
  const shown = Math.min(total, SPB_MAX_ROWS);
  tbody.innerHTML = '';

  for (let k = 0; k < shown; k++) {
    const s   = _spbFiltered[k];
    const sel = _spbSelected.has(s.noradId);
    const col = sel ? _spbSelected.get(s.noradId).color : null;
    const tr  = document.createElement('tr');
    if (sel) tr.classList.add('spb-selected');
    const vCount  = _spbVersionMap.get(s.noradId)?.length || 0;
    const epochBtn = vCount > 1
      ? `<button class="spb-epoch-btn" onclick="event.stopPropagation();_spbShowEpochs('${s.noradId}',${k},this)" title="${vCount} epochs available">📅 ${vCount}</button>`
      : '';
    tr.innerHTML =
      `<td class="spb-cb-cell"><input type="checkbox" class="spb-cb" ${sel ? 'checked' : ''} onchange="_spbToggle('${s.noradId}',${k},this.checked)"></td>` +
      `<td class="spb-color-dot"><span class="spb-dot" style="background:${col ? '#' + col.toString(16).padStart(6,'0') : 'transparent'}"></span></td>` +
      `<td class="spb-name" title="${s.name}\n${s.intlDesig}">${s.name} ${epochBtn}</td>` +
      `<td>${s.noradId}</td>` +
      `<td class="spb-inc">${s.inc}°</td>` +
      `<td class="spb-alt">${s.h > 0 ? s.h.toLocaleString() : '—'} km</td>` +
      `<td class="spb-per">${s.period} min</td>` +
      `<td>${s.ecc}</td>` +
      `<td class="spb-orb">${s.orbit}</td>` +
      `<td><button class="spb-load-btn" onclick="_spbLoad(${k})">Load</button></td>`;
    tbody.appendChild(tr);
  }

  const extra = total > SPB_MAX_ROWS ? ` (showing first ${SPB_MAX_ROWS})` : '';
  _spbSetStatus(`${total.toLocaleString()} satellite${total !== 1 ? 's' : ''}${extra}`);
  _spbUpdateSelBar();
}

// ── Multi-select ──────────────────────────────────────────────
function _spbToggle(noradId, rowIdx, checked) {
  const s = _spbFiltered[rowIdx];
  if (checked) {
    const color = SPB_COLORS[_spbColorIdx % SPB_COLORS.length];
    _spbColorIdx++;
    _spbSelected.set(noradId, { s, color });
  } else {
    _spbSelected.delete(noradId);
    // remove orbit line if visible
    if (_spbOrbitLines.has(noradId)) {
      scene.remove(_spbOrbitLines.get(noradId));
      _spbOrbitLines.delete(noradId);
    }
    // remove 3D satellite mesh
    if (_spbSatMeshes.has(noradId)) {
      scene.remove(_spbSatMeshes.get(noradId));
      _spbSatMeshes.delete(noradId);
    }
    _spbUpdateOrbitsBadge();
    _gtUpdateLegend();
  }
  _spbUpdateSelBar();
  // refresh dot in row
  const tr = document.getElementById('spb-tbody').rows[rowIdx];
  if (tr) {
    tr.classList.toggle('spb-selected', checked);
    const dot = tr.querySelector('.spb-dot');
    if (dot) {
      const col = checked ? _spbSelected.get(noradId)?.color : null;
      dot.style.background = col ? '#' + col.toString(16).padStart(6, '0') : 'transparent';
    }
  }
}

function _spbToggleAll(checked) {
  _spbFiltered.slice(0, SPB_MAX_ROWS).forEach((s, k) => {
    if (checked && !_spbSelected.has(s.noradId)) {
      const color = SPB_COLORS[_spbColorIdx % SPB_COLORS.length];
      _spbColorIdx++;
      _spbSelected.set(s.noradId, { s, color });
    } else if (!checked) {
      _spbSelected.delete(s.noradId);
      if (_spbOrbitLines.has(s.noradId)) { scene.remove(_spbOrbitLines.get(s.noradId)); _spbOrbitLines.delete(s.noradId); }
      if (_spbSatMeshes.has(s.noradId)) { scene.remove(_spbSatMeshes.get(s.noradId)); _spbSatMeshes.delete(s.noradId); }
    }
  });
  _spbUpdateSelBar();
  _spbUpdateOrbitsBadge();
  _gtUpdateLegend();
  _spbRenderRows();
}

function _spbClearSel() {
  _spbSelected.clear();
  _spbUpdateSelBar();
  _spbRenderRows();
}

function _spbUpdateSelBar() {
  const n   = _spbSelected.size;
  const bar = document.getElementById('spb-sel-bar');
  bar.classList.toggle('visible', n > 0);
  document.getElementById('spb-sel-count').textContent = `${n} satellite${n !== 1 ? 's' : ''} selected`;
}

// ── Orbit line display ────────────────────────────────────────
function _spbBuildOrbitLine(s, colorHex) {
  const tleText = s.name + '\n' + s.l1 + '\n' + s.l2;
  const p = parseTLEFull(tleText);
  if (!p) return null;

  const iR  = p.i           * Math.PI / 180;
  const OmR = p.omega_big   * Math.PI / 180;
  const omR = p.omega       * Math.PI / 180;
  const e   = p.e, a = p.a;

  const cosO = Math.cos(OmR), sinO = Math.sin(OmR);
  const cosi = Math.cos(iR),  sini = Math.sin(iR);
  const coso = Math.cos(omR), sino = Math.sin(omR);

  const pts = [];
  for (let k = 0; k <= 256; k++) {
    const nu = (k / 256) * Math.PI * 2;
    const r  = a * (1 - e * e) / (1 + e * Math.cos(nu));
    const xp = r * Math.cos(nu), yp = r * Math.sin(nu);
    const X  = (cosO*coso - sinO*sino*cosi)*xp + (-cosO*sino - sinO*coso*cosi)*yp;
    const Y  = (sinO*coso + cosO*sino*cosi)*xp + (-sinO*sino + cosO*coso*cosi)*yp;
    const Z  = sini*sino*xp + sini*coso*yp;
    pts.push(new THREE.Vector3(X * SCALE, Z * SCALE, -Y * SCALE));
  }
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.65 })
  );
  scene.add(line);
  return line;
}

function _spbBuildSatMesh(colorHex) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.06, 0.06),
    new THREE.MeshPhongMaterial({ color: colorHex, emissive: colorHex, emissiveIntensity: 0.3 })
  );
  group.add(body);
  // Solar panels
  const panelGeo = new THREE.BoxGeometry(0.16, 0.008, 0.05);
  const panelMat = new THREE.MeshPhongMaterial({ color: colorHex, transparent: true, opacity: 0.8 });
  const p1 = new THREE.Mesh(panelGeo, panelMat); p1.position.x =  0.11; group.add(p1);
  const p2 = new THREE.Mesh(panelGeo, panelMat); p2.position.x = -0.11; group.add(p2);
  scene.add(group);
  return group;
}

function _spbShowOrbits() {
  _spbClearAllOrbits();
  _setMainOrbitVisible(false);
  _spbSelected.forEach(({ s, color }, noradId) => {
    const line = _spbBuildOrbitLine(s, color);
    if (line) _spbOrbitLines.set(noradId, line);
    _spbGetParsed(noradId, s);   // warm cache for ground track
    // 3D satellite mesh
    if (!_spbSatMeshes.has(noradId)) {
      const mesh = _spbBuildSatMesh(color);
      _spbSatMeshes.set(noradId, mesh);
    }
  });
  _spbUpdateOrbitsBadge();
  _gtUpdateLegend();
  _showActionToast(`🪐 ${_spbOrbitLines.size} orbit${_spbOrbitLines.size !== 1 ? 's' : ''} drawn`);
}

function _spbClearAllOrbits() {
  _spbOrbitLines.forEach(line => scene.remove(line));
  _spbOrbitLines.clear();
  _spbSatMeshes.forEach(mesh => scene.remove(mesh));
  _spbSatMeshes.clear();
  _spbUpdateOrbitsBadge();
  _gtUpdateLegend();
  _setMainOrbitVisible(true);
}

// Show/hide the main blue orbit line + its markers + trail + satellite mesh
function _setMainOrbitVisible(visible) {
  _mainOrbitHidden = !visible;
  if (orbitLine)             orbitLine.visible             = visible;
  if (perigeeMarker)         perigeeMarker.visible         = visible;
  if (apogeeMarker)          apogeeMarker.visible          = visible;
  if (ascendingNodeMarker)   ascendingNodeMarker.visible   = visible;
  if (satelliteMesh)         satelliteMesh.visible         = visible;
  if (trailLine)             trailLine.visible             = visible;
  if (annotationGroup)       annotationGroup.visible       = visible;
}

function _spbUpdateOrbitsBadge() {
  const n     = _spbOrbitLines.size;
  const badge = document.getElementById('spb-orbits-badge');
  badge.style.display = n > 0 ? 'block' : 'none';
  document.getElementById('spb-orbits-badge-count').textContent = n;

  // Rebuild legend list
  const list = document.getElementById('spb-orbits-badge-list');
  if (!list) return;
  let html = '';
  _spbOrbitLines.forEach((_, noradId) => {
    const sel = _spbSelected.get(noradId);
    if (!sel) return;
    const hex   = '#' + sel.color.toString(16).padStart(6, '0');
    const name  = sel.s.name.length > 22 ? sel.s.name.substring(0, 21) + '…' : sel.s.name;
    html += `<div class="spb-legend-row">
      <span class="spb-legend-swatch" style="background:${hex};"></span>
      <span style="color:${hex};flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${name}</span>
    </div>`;
  });
  list.innerHTML = html;
}

// ── Load into main view ───────────────────────────────────────
function _spbLoad(rowIdx) {
  const s = _spbFiltered[rowIdx];
  _spbApplySat(s);
}

function _spbLoadFirst() {
  if (_spbSelected.size === 0) return;
  const { s } = _spbSelected.values().next().value;
  _spbApplySat(s);
}

function _spbApplySat(s) {
  const tleText = s.name + '\n' + s.l1 + '\n' + s.l2;
  const parsed  = parseTLEFull(tleText);
  if (!parsed) { _showActionToast('⚠ TLE parse error'); return; }
  _pushUndo();
  Object.assign(orbitalElements, { a: parsed.a, e: parsed.e, i: parsed.i, omega_big: parsed.omega_big, omega: parsed.omega, M0: parsed.M0 });
  currentTLEData = parsed;
  j2RaanOffset = 0; animTime = 0; trailCount = 0; _trailGeo.setDrawRange(0, 0);
  if (parsed.epochMs) { simEpochMs = parsed.epochMs; earthRotEpoch = _computeGAST_rad(simEpochMs); }
  if (parsed.line1 && parsed.line2) initSGP4(parsed.line1, parsed.line2);
  updateSliders(); updateDisplayValues(); setActivePreset('CUSTOM'); buildOrbit();
  const badge = document.getElementById('tle-name-badge');
  badge.textContent = '🛰 ' + parsed.name; badge.classList.add('visible');
  saveTLEToHistory(parsed);
  closeSpbModal();
  _showActionToast('🛰 ' + parsed.name + ' loaded');
}

// ── Helpers ───────────────────────────────────────────────────
function _spbSetStatus(msg)   { document.getElementById('spb-status').textContent   = msg; }
function _spbSetCacheBar(msg) { document.getElementById('spb-cache-bar').textContent = msg; }

document.getElementById('spb-modal').addEventListener('click', e => {
  if (e.target.id === 'spb-modal') closeSpbModal();
});

// ============= UNDO / REDO =============
const _undoStack = [];
const _redoStack = [];
const _UNDO_MAX  = 60;

function _snapshotElems() {
  return { ...orbitalElements };
}

function _pushUndo() {
  _undoStack.push(_snapshotElems());
  if (_undoStack.length > _UNDO_MAX) _undoStack.shift();
  _redoStack.length = 0;      // any new action clears redo history
}

function _applySnapshot(snap) {
  Object.assign(orbitalElements, snap);
  j2RaanOffset = 0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  animTime     = 0;
  _updateEccLimit();
  updateSliders();
  updateDisplayValues();
  buildOrbit();
  setActivePreset('CUSTOM');
  clearTLEBadge();
}

function undoElems() {
  if (_undoStack.length === 0) { _showActionToast('↩ Nothing to undo'); return; }
  _redoStack.push(_snapshotElems());
  _applySnapshot(_undoStack.pop());
  _showActionToast('↩ Undo');
}

function redoElems() {
  if (_redoStack.length === 0) { _showActionToast('↪ Nothing to redo'); return; }
  _undoStack.push(_snapshotElems());
  _applySnapshot(_redoStack.pop());
  _showActionToast('↪ Redo');
}

function _showActionToast(msg) {
  let t = document.getElementById('undo-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'undo-toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('visible');
  clearTimeout(t._tmr);
  t._tmr = setTimeout(() => t.classList.remove('visible'), 1400);
}

// Global keyboard shortcuts (skip when a text input is focused)
document.addEventListener('keydown', e => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undoElems(); }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); redoElems(); }
});

// ============= URL SHARING =============
function _buildShareURL() {
  const el = orbitalElements;
  const h  = [
    'a='  + el.a.toFixed(1),
    'e='  + el.e.toFixed(6),
    'i='  + el.i.toFixed(4),
    'O='  + el.omega_big.toFixed(4),
    'w='  + el.omega.toFixed(4),
    'M0=' + el.M0.toFixed(4),
  ].join('&');
  return location.href.split('#')[0] + '#' + h;
}

function _parseShareURL() {
  const hash = location.hash.slice(1);
  if (!hash || !hash.includes('a=')) return;
  const p = Object.fromEntries(hash.split('&').map(s => s.split('=')));
  const a = parseFloat(p.a), e = parseFloat(p.e);
  if (isNaN(a) || isNaN(e) || a < 6378 || e < 0 || e >= 1) return;
  orbitalElements.a         = a;
  orbitalElements.e         = e;
  orbitalElements.i         = isNaN(parseFloat(p.i))  ? 0 : parseFloat(p.i);
  orbitalElements.omega_big = isNaN(parseFloat(p.O))  ? 0 : parseFloat(p.O);
  orbitalElements.omega     = isNaN(parseFloat(p.w))  ? 0 : parseFloat(p.w);
  orbitalElements.M0        = isNaN(parseFloat(p.M0)) ? 0 : parseFloat(p.M0);
}

function shareOrbit() {
  const url = _buildShareURL();
  history.replaceState(null, '', url);   // update browser URL bar too
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).then(() => _showActionToast('🔗 URL copied!'));
  } else {
    const inp = document.createElement('input');
    inp.value = url;
    document.body.appendChild(inp);
    inp.select();
    document.execCommand('copy');
    document.body.removeChild(inp);
    _showActionToast('🔗 URL copied!');
  }
}

// ============= PHASE 1 — CREDENTIALS MANAGER =============
// sessionStorage : données sensibles (user/pass, secrets) — effacées à la fermeture du tab
// localStorage   : clés API non-sensibles (MapTiler, LL2) — persistantes

function _credsGet(service) {
  switch (service) {
    case 'spacetrack':
      { const u = sessionStorage.getItem('_st_user'), p = sessionStorage.getItem('_st_pass');
        return (u && p) ? { user: u, pass: p } : null; }
    case 'spacetrack_proxy':
      return localStorage.getItem('_st_proxy') || 'http://localhost:5001';
    case 'maptiler':
      return localStorage.getItem('_mt_key') || null;
    case 'autorouter':
      { const id = sessionStorage.getItem('_ar_id'), s = sessionStorage.getItem('_ar_secret');
        return (id && s) ? { client_id: id, client_secret: s } : null; }
    case 'll2':
      return localStorage.getItem('_ll2_key') || null;
    default: return null;
  }
}

function openCredentials() {
  document.getElementById('creds-st-user').value  = sessionStorage.getItem('_st_user') || '';
  document.getElementById('creds-st-pass').value  = sessionStorage.getItem('_st_pass') ? '••••••••' : '';
  document.getElementById('creds-st-proxy').value = localStorage.getItem('_st_proxy') || 'http://localhost:5001';
  document.getElementById('creds-mt-key').value   = localStorage.getItem('_mt_key') || '';
  document.getElementById('creds-ar-id').value    = sessionStorage.getItem('_ar_id') || '';
  document.getElementById('creds-ar-secret').value= sessionStorage.getItem('_ar_secret') ? '••••••••' : '';
  document.getElementById('creds-ll2-key').value  = localStorage.getItem('_ll2_key') || '';
  _credsUpdateDots();
  _credsCheckProxy();
  document.getElementById('creds-panel').classList.add('visible');
}

function closeCredentials() {
  document.getElementById('creds-panel').classList.remove('visible');
}

function _credsToggleEye(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (inp.type === 'password') { inp.type = 'text';     btn.textContent = '🙈'; }
  else                         { inp.type = 'password'; btn.textContent = '👁';  }
}

function _credsSaveST() {
  const u = document.getElementById('creds-st-user').value.trim();
  const pEl = document.getElementById('creds-st-pass');
  const p = pEl.value;
  if (!u)                  { _showActionToast('⚠ Email requis'); return; }
  if (!p || p === '••••••••') { _showActionToast('⚠ Password requis'); return; }
  sessionStorage.setItem('_st_user', u);
  sessionStorage.setItem('_st_pass', p);
  pEl.value = '••••••••'; pEl.type = 'password';
  _credsSetDot('creds-st-status', 'ok');
  _showActionToast('✅ Space-Track credentials sauvegardés (session)');
}

function _credsSaveSTProxy() {
  const v = document.getElementById('creds-st-proxy').value.trim() || 'http://localhost:5001';
  localStorage.setItem('_st_proxy', v);
  _showActionToast('✅ Proxy URL sauvegardée');
  _credsCheckProxy();
}

function _credsSaveMT() {
  const k = document.getElementById('creds-mt-key').value.trim();
  if (!k) { _showActionToast('⚠ Clé MapTiler requise'); return; }
  localStorage.setItem('_mt_key', k);
  _credsSetDot('creds-mt-status', 'ok');
  _showActionToast('✅ MapTiler key sauvegardée');
}

function _credsSaveAR() {
  const id = document.getElementById('creds-ar-id').value.trim();
  const sEl = document.getElementById('creds-ar-secret');
  const s   = sEl.value;
  if (!id)                 { _showActionToast('⚠ Client ID requis'); return; }
  if (!s || s === '••••••••') { _showActionToast('⚠ Client Secret requis'); return; }
  sessionStorage.setItem('_ar_id', id);
  sessionStorage.setItem('_ar_secret', s);
  sEl.value = '••••••••'; sEl.type = 'password';
  _credsSetDot('creds-ar-status', 'ok');
  _showActionToast('✅ Autorouter credentials sauvegardés (session)');
}

function _credsSaveLL2() {
  const k = document.getElementById('creds-ll2-key').value.trim();
  if (k) { localStorage.setItem('_ll2_key', k); _credsSetDot('creds-ll2-status', 'ok'); _showActionToast('✅ LL2 key sauvegardée'); }
  else   { localStorage.removeItem('_ll2_key'); _credsSetDot('creds-ll2-status', ''); _showActionToast('ℹ LL2 mode public (15 req/h)'); }
}

function _credsClearAll() {
  if (!confirm('Effacer tous les credentials API ?')) return;
  ['_st_user','_st_pass','_ar_id','_ar_secret'].forEach(k => sessionStorage.removeItem(k));
  ['_mt_key','_ll2_key'].forEach(k => localStorage.removeItem(k));
  ['creds-st-user','creds-st-pass','creds-mt-key','creds-ar-id','creds-ar-secret','creds-ll2-key']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  ['creds-st-status','creds-mt-status','creds-ar-status','creds-ll2-status'].forEach(id => _credsSetDot(id, ''));
  _showActionToast('🗑 Credentials effacés');
}

function _credsSetDot(id, state) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = 'creds-status' + (state ? ' ' + state : '');
}

function _credsUpdateDots() {
  _credsSetDot('creds-st-status', sessionStorage.getItem('_st_user')  ? 'ok' : '');
  _credsSetDot('creds-mt-status', localStorage.getItem('_mt_key')     ? 'ok' : '');
  _credsSetDot('creds-ar-status', sessionStorage.getItem('_ar_id')    ? 'ok' : '');
  _credsSetDot('creds-ll2-status', localStorage.getItem('_ll2_key')   ? 'ok' : '');
}

async function _credsCheckProxy() {
  const base = _credsGet('spacetrack_proxy');
  const dot  = document.getElementById('creds-proxy-dot');
  const txt  = document.getElementById('creds-proxy-text');
  if (!dot || !txt) return false;
  txt.textContent = `Space-Track proxy (${base}) : vérification…`;
  dot.style.background = '#ffaa00'; dot.style.boxShadow = '0 0 5px #ffaa0066';
  try {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 3000);
    const r = await fetch(`${base}/ping`, { signal: ctrl.signal });
    if (r.ok) {
      dot.style.background = '#44ee88'; dot.style.boxShadow = '0 0 6px #44ee8866';
      txt.textContent = `✅ Proxy actif sur ${base} — Space-Track opérationnel`;
      _credsProxyBadge(true); return true;
    }
    throw new Error('not ok');
  } catch (_) {
    dot.style.background = '#ff6644'; dot.style.boxShadow = '0 0 5px #ff664466';
    txt.textContent = `⚠ Proxy introuvable sur ${base} — lancez : python3 proxy_st.py`;
    _credsProxyBadge(false); return false;
  }
}

function _credsProxyBadge(active) {
  let b = document.getElementById('utc-proxy-badge');
  if (!b) {
    b = document.createElement('span');
    b.id = 'utc-proxy-badge';
    b.style.cssText = 'margin-left:8px;padding:1px 7px;border-radius:10px;font-size:9px;cursor:pointer;font-family:IBM Plex Mono,monospace;';
    b.title = 'Cliquer pour ouvrir les credentials';
    b.onclick = openCredentials;
    const bar = document.getElementById('utc-bar');
    if (bar) bar.appendChild(b);
  }
  if (active) {
    b.textContent = 'ST PROXY ✓';
    b.style.cssText += 'background:rgba(60,220,100,0.15);color:#44ee88;border:1px solid rgba(60,220,100,0.3);';
  } else {
    b.textContent = 'ST PROXY ✗';
    b.style.cssText += 'background:rgba(255,80,50,0.12);color:#ff7755;border:1px solid rgba(255,80,50,0.25);';
  }
}

function _credsShowLaunchHelp() {
  const base = localStorage.getItem('_st_proxy') || 'http://localhost:5001';
  const port = base.replace(/.*:/, '') || '5001';
  const html = `
    <div style="position:fixed;inset:0;z-index:1100;background:rgba(4,6,18,0.92);display:flex;align-items:center;justify-content:center;" id="_proxy-help-bg" onclick="if(event.target.id==='_proxy-help-bg')this.remove()">
      <div style="background:#0a0e1e;border:1px solid rgba(255,170,0,0.3);border-radius:12px;padding:24px 28px;width:min(560px,94vw);font-family:'IBM Plex Mono',monospace;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
          <span style="color:#ffcc44;font-size:14px;font-weight:600;">🛰 Lancer le proxy Space-Track</span>
          <button onclick="document.getElementById('_proxy-help-bg').remove()" style="background:none;border:none;color:#6688aa;font-size:18px;cursor:pointer;">✕</button>
        </div>
        <p style="color:#8899aa;font-size:11px;margin:0 0 14px;">Le proxy doit tourner en local pour que l'app puisse accéder à Space-Track (CORS).</p>

        <div style="color:#55cc88;font-size:10px;margin-bottom:6px;letter-spacing:.08em;">OPTION 1 — Terminal rapide</div>
        <div style="background:#060a18;border:1px solid rgba(60,130,255,0.2);border-radius:6px;padding:10px 14px;display:flex;align-items:center;gap:10px;margin-bottom:16px;">
          <code style="color:#aaddff;font-size:12px;flex:1;">python3 proxy_st.py</code>
          <button onclick="navigator.clipboard.writeText('python3 proxy_st.py').then(()=>this.textContent='✓ Copié').catch(()=>{})" style="background:rgba(60,130,255,0.12);border:1px solid rgba(60,130,255,0.25);color:#88aaff;border-radius:5px;padding:3px 10px;font-size:11px;cursor:pointer;">Copier</button>
        </div>

        <div style="color:#55cc88;font-size:10px;margin-bottom:6px;letter-spacing:.08em;">OPTION 2 — VS Code (auto-démarrage)</div>
        <p style="color:#6688aa;font-size:11px;margin:0 0 14px;">Le fichier <code style="color:#aaddff;">.vscode/tasks.json</code> est déjà créé dans ton dossier ORBITAL.<br>VS Code demandera "Allow automatic tasks?" → clique <strong style="color:#ffcc44;">Allow</strong>.<br>Le proxy se lancera automatiquement à chaque ouverture du projet.</p>

        <div style="color:#55cc88;font-size:10px;margin-bottom:6px;letter-spacing:.08em;">OPTION 3 — Script shell</div>
        <div style="background:#060a18;border:1px solid rgba(60,130,255,0.2);border-radius:6px;padding:10px 14px;display:flex;align-items:center;gap:10px;margin-bottom:20px;">
          <code style="color:#aaddff;font-size:12px;flex:1;">./start_orbital.sh</code>
          <button onclick="navigator.clipboard.writeText('./start_orbital.sh').then(()=>this.textContent='✓ Copié').catch(()=>{})" style="background:rgba(60,130,255,0.12);border:1px solid rgba(60,130,255,0.25);color:#88aaff;border-radius:5px;padding:3px 10px;font-size:11px;cursor:pointer;">Copier</button>
        </div>

        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button onclick="_credsCheckProxy();document.getElementById('_proxy-help-bg').remove()" style="background:rgba(60,200,100,0.12);border:1px solid rgba(60,200,100,0.3);color:#55ee88;border-radius:6px;padding:7px 16px;font-size:12px;cursor:pointer;font-family:'IBM Plex Mono',monospace;">↺ Vérifier maintenant</button>
          <button onclick="document.getElementById('_proxy-help-bg').remove()" style="background:rgba(60,130,255,0.1);border:1px solid rgba(60,130,255,0.25);color:#88aaff;border-radius:6px;padding:7px 16px;font-size:12px;cursor:pointer;font-family:'IBM Plex Mono',monospace;">Fermer</button>
        </div>
      </div>
    </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
}

// Fermer sur clic fond
document.getElementById('creds-panel').addEventListener('click', e => {
  if (e.target.id === 'creds-panel') closeCredentials();
});

// Vérification proxy au chargement (silencieuse)
(async function _credsInitCheck() {
  const base = _credsGet('spacetrack_proxy');
  try {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch(`${base}/ping`, { signal: ctrl.signal });
    _credsProxyBadge(r.ok);
  } catch (_) { _credsProxyBadge(false); }
})();

// ============= PHASE 4 — WORLD MAP (Leaflet + MapTiler + GPSJAM) =============

let _wmapLeaflet    = null;   // Leaflet map instance
let _wmapTileLayer  = null;   // current base tile layer
let _wmapLabelLayer = null;   // optional label overlay (used for hybrid style)
let _wmapOpen      = false;
let _wmapRAF       = null;   // requestAnimationFrame loop
let _wmapLayers    = { tracks: true, dots: true, gs: true, jam: false };

// All-sats canvas overlay
let _wmapAllSats      = false;
let _wmapAllSatsCache = [];  // [{name, a, e, i, raan, argp, M0, T, epochMs}, ...]
let _wmapAllSatsCanvas = null;
let _wmapAllSatsCtx    = null;

// Leaflet layer groups
let _wmapTrackGroup = null;
let _wmapDotGroup   = null;
let _wmapGsGroup    = null;
let _wmapJamGroup   = null;

// GPSJAM state
let _gpsjamData    = null;   // {date, hexes: [{id, count}]}
let _gpsjamH3Lib   = null;   // H3-js library reference

// Live dot markers: noradId → Leaflet CircleMarker
let _wmapDotMarkers = new Map();
// Track polylines: noradId → [Leaflet Polyline]
let _wmapTrackLines = new Map();
// Ground station markers: id → Leaflet Marker
let _wmapGsMarkers  = new Map();

// ── Script loader ─────────────────────────────────────────────
function _loadScript(url) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${url}"]`)) { res(); return; }
    const s = document.createElement('script');
    s.src = url; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
}
function _loadLink(url) {
  if (document.querySelector(`link[href="${url}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = url;
  document.head.appendChild(l);
}

// ── Open / Close ──────────────────────────────────────────────
async function openWorldMap() {
  document.getElementById('worldmap-overlay').classList.add('visible');
  _wmapOpen = true;
  // Re-request file permission if we have a stored handle but lost access
  // (must be done here while still in user-gesture context, before any await)
  await _fsReactivate();
  _wmapSetStatus('Chargement de Leaflet…');

  // Set GPSJAM date input to today by default
  const d = new Date(); const pad = n => String(n).padStart(2,'0');
  const today = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  const dateEl = document.getElementById('wmap-gpsjam-date');
  if (!dateEl.value) dateEl.value = today;

  // Load Leaflet CSS + JS
  _loadLink('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css');
  try {
    await _loadScript('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
  } catch(e) {
    _wmapSetStatus('⚠ Impossible de charger Leaflet (vérifier la connexion)');
    return;
  }

  // Init map (only once)
  if (!_wmapLeaflet) await _mapInit();

  _wmapUpdateLegend();
  _wmapUpdateGsPanel();
  _wmapRedrawAll();
  _wmapStartLoop();
  // Scan local cache + fetch manifest in parallel
  _gpsjamScanCache();
  _gpsjamFetchManifest();
}

function closeWorldMap() {
  document.getElementById('worldmap-overlay').classList.remove('visible');
  _wmapOpen = false;
  if (_wmapRAF) { cancelAnimationFrame(_wmapRAF); _wmapRAF = null; }
}

// ── Tile provider catalogue (no API key required) ─────────────
const _WMAP_TILES = {
  dark: {
    url:  'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attr: '© <a href="https://carto.com">CARTO</a> © <a href="https://openstreetmap.org">OpenStreetMap</a>',
    maxNativeZoom: 19, maxZoom: 22,
  },
  satellite: {
    // Esri World Imagery — free, global, street-level detail
    url:  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: '© <a href="https://www.esri.com">Esri</a>, Maxar, Earthstar Geographics, USGS',
    maxNativeZoom: 19, maxZoom: 22,
  },
  hybrid: {
    // Esri satellite base + CartoDB labels overlay
    url:    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    labels: 'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png',
    attr:   '© Esri, Maxar © <a href="https://carto.com">CARTO</a> © OpenStreetMap',
    maxNativeZoom: 19, maxZoom: 22,
  },
  osm: {
    url:  'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxNativeZoom: 19, maxZoom: 22,
  },
  terrain: {
    // Esri World Topo Map — detailed terrain + streets
    url:  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attr: '© <a href="https://www.esri.com">Esri</a>, HERE, DeLorme © OpenStreetMap',
    maxNativeZoom: 19, maxZoom: 22,
  },
};

// ── Map initialisation ────────────────────────────────────────
async function _mapInit() {
  const L = window.L;
  if (!L) return;

  _wmapLeaflet = L.map('wmap-container', {
    center: [20, 0], zoom: 2,
    minZoom: 1, maxZoom: 22,
    zoomControl: true,
    attributionControl: true,
    preferCanvas: true,  // draw polygons on <canvas> instead of SVG — prevents OOM crash with 10k+ hexes
  });

  _wmapTileLayer = _wmapMakeTileLayer('dark');
  _wmapTileLayer.addTo(_wmapLeaflet);

  // Create layer groups
  _wmapTrackGroup = L.layerGroup().addTo(_wmapLeaflet);
  _wmapDotGroup   = L.layerGroup().addTo(_wmapLeaflet);
  _wmapGsGroup    = L.layerGroup().addTo(_wmapLeaflet);
  _wmapJamGroup   = L.layerGroup(); // not added yet (layer off by default)

  _wmapSetStatus('Carte chargée — zoomez jusqu\'au niveau rue (niveau 19+)');
}

function _wmapMakeTileLayer(style) {
  const L = window.L;
  const cfg = _WMAP_TILES[style] || _WMAP_TILES.dark;
  return L.tileLayer(cfg.url, {
    attribution: cfg.attr,
    maxNativeZoom: cfg.maxNativeZoom,
    maxZoom: cfg.maxZoom,
    tileSize: 256,
  });
}

function _wmapChangeStyle(style) {
  if (!_wmapLeaflet) return;

  // Remove existing base + label layers
  if (_wmapTileLayer)  { _wmapLeaflet.removeLayer(_wmapTileLayer);  _wmapTileLayer  = null; }
  if (_wmapLabelLayer) { _wmapLeaflet.removeLayer(_wmapLabelLayer); _wmapLabelLayer = null; }

  const L = window.L;
  const cfg = _WMAP_TILES[style] || _WMAP_TILES.dark;

  _wmapTileLayer = _wmapMakeTileLayer(style);
  _wmapTileLayer.addTo(_wmapLeaflet);
  _wmapTileLayer.bringToBack();

  // Hybrid: add a transparent label overlay on top of the satellite imagery
  if (cfg.labels) {
    _wmapLabelLayer = L.tileLayer(cfg.labels, {
      attribution: '', maxNativeZoom: 19, maxZoom: 22, tileSize: 256, opacity: 0.9,
    });
    _wmapLabelLayer.addTo(_wmapLeaflet);
  }
}

// ── Layer toggles ─────────────────────────────────────────────
function _wmapToggleLayer(name) {
  _wmapLayers[name] = !_wmapLayers[name];
  const btn = document.getElementById(`wmap-btn-${name}`);
  if (btn) btn.classList.toggle('active', _wmapLayers[name]);
  const L = window.L; if (!L || !_wmapLeaflet) return;
  const group = { tracks: _wmapTrackGroup, dots: _wmapDotGroup, gs: _wmapGsGroup, jam: _wmapJamGroup }[name];
  if (!group) return;
  if (_wmapLayers[name]) { _wmapLeaflet.addLayer(group); if (name === 'tracks') _wmapRedrawTracks(); }
  else                   { _wmapLeaflet.removeLayer(group); }
}

// ── Animation loop ────────────────────────────────────────────
function _wmapStartLoop() {
  let lastT = 0;
  function tick(t) {
    if (!_wmapOpen) return;
    if (t - lastT > 1000) { // update dots every 1 second
      _wmapUpdateDots();
      if (_wmapAllSats) _wmapAllSatsDraw();
      lastT = t;
    }
    _wmapRAF = requestAnimationFrame(tick);
  }
  if (_wmapRAF) cancelAnimationFrame(_wmapRAF);
  _wmapRAF = requestAnimationFrame(tick);
}

// ── All-satellites canvas overlay ─────────────────────────────
function _wmapToggleAllSats() {
  _wmapAllSats = !_wmapAllSats;
  const btn    = document.getElementById('wmap-btn-allsats');
  const canvas = document.getElementById('wmap-allsat-canvas');
  const countEl = document.getElementById('wmap-allsats-count');
  if (!canvas) return;

  if (_wmapAllSats) {
    btn && btn.classList.add('active');
    canvas.style.display = 'block';
    if (countEl) countEl.style.display = 'block';
    _wmapAllSatsCanvas = canvas;
    _wmapAllSatsCtx    = canvas.getContext('2d');
    // Build cache from TLE library (entries with l1/l2)
    _wmapAllSatsBuild();
    _wmapAllSatsDraw();
    // Redraw when map pans or zooms
    if (_wmapLeaflet) _wmapLeaflet.on('moveend zoomend', _wmapAllSatsDraw);
  } else {
    btn && btn.classList.remove('active');
    canvas.style.display = 'none';
    if (countEl) countEl.style.display = 'none';
    if (_wmapLeaflet) _wmapLeaflet.off('moveend zoomend', _wmapAllSatsDraw);
    // Clear canvas
    if (_wmapAllSatsCtx && canvas.width && canvas.height)
      _wmapAllSatsCtx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

// Build the Keplerian cache from _tlelibIndex entries that carry TLE lines
function _wmapAllSatsBuild() {
  _wmapAllSatsCache = [];
  if (typeof _tlelibIndex === 'undefined') return;
  _tlelibIndex.forEach((sat, norad) => {
    for (const srcKey in sat.entries) {
      const e = sat.entries[srcKey];
      if (!e || !e.l1 || !e.l2) continue;
      const kep = _wmapParseTLEToKep(e.l1, e.l2, sat.name || norad);
      if (kep) _wmapAllSatsCache.push(kep);
      break; // use the first available source
    }
  });
  const countEl = document.getElementById('wmap-allsats-count');
  if (countEl) countEl.textContent = '🛰 ' + _wmapAllSatsCache.length.toLocaleString() + ' satellites';
}

// Parse TLE line1 + line2 into Keplerian elements object
function _wmapParseTLEToKep(l1, l2, name) {
  try {
    const e_str  = l2.substring(26, 33).trim();
    const e      = parseFloat('0.' + e_str);
    const i_deg  = parseFloat(l2.substring(8, 16).trim());
    const raan   = parseFloat(l2.substring(17, 25).trim());
    const argp   = parseFloat(l2.substring(34, 42).trim());
    const M0_deg = parseFloat(l2.substring(43, 51).trim());
    const n_rev  = parseFloat(l2.substring(52, 63).trim());
    if (isNaN(e) || isNaN(i_deg) || isNaN(n_rev) || n_rev <= 0 || e >= 1 || e < 0) return null;
    const n_rad  = n_rev * 2 * Math.PI / 86400;
    const a      = Math.cbrt(MU / (n_rad * n_rad));
    if (a < 6200 || a > 800000) return null; // reject obviously bad elements
    // Epoch from line 1
    const epochYY   = parseInt(l1.substring(18, 20).trim());
    const epochDays = parseFloat(l1.substring(20, 32).trim());
    const yr4       = epochYY < 57 ? 2000 + epochYY : 1900 + epochYY;
    const epochMs   = Date.UTC(yr4, 0, 1) + (epochDays - 1) * 86400000;
    const T         = 2 * Math.PI / n_rad;  // orbital period in seconds
    return { name, a, e, i: i_deg, raan, argp, M0: deg2rad(M0_deg), T, epochMs };
  } catch(_) { return null; }
}

// Draw all cached satellites onto the canvas overlay
function _wmapAllSatsDraw() {
  if (!_wmapAllSats || !_wmapAllSatsCanvas || !_wmapLeaflet) return;
  const map     = _wmapLeaflet;
  const canvas  = _wmapAllSatsCanvas;
  const ctx     = _wmapAllSatsCtx;
  const container = document.getElementById('wmap-container');
  if (!container || !ctx) return;

  // Keep canvas size in sync with container
  const W = container.clientWidth, H = container.clientHeight;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  ctx.clearRect(0, 0, W, H);

  const nowMs  = simEpochMs + animTime * 1000;
  const gmstRad = _computeGAST_rad(nowMs);
  const gmstDeg = gmstRad * 180 / Math.PI;

  // Dot style — small green dots for all satellites
  ctx.fillStyle = 'rgba(100, 220, 100, 0.75)';

  for (const sat of _wmapAllSatsCache) {
    // Propagate mean anomaly from TLE epoch
    const dt = (nowMs - sat.epochMs) / 1000;  // seconds since TLE epoch
    const M  = ((sat.M0 + (dt / sat.T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const E  = solveKepler(M, sat.e);
    const nu = trueAnomalyFromE(E, sat.e);
    const r  = sat.a * (1 - sat.e * sat.e) / (1 + sat.e * Math.cos(nu));

    // ECI position (km) via orbitalTo3D + scene→ECI conversion
    const p3  = orbitalTo3D(r, nu, sat.i, sat.raan, sat.argp);
    const eX  =  p3.x / SCALE;   // ECI-X (vernal equinox)
    const eZ  =  p3.y / SCALE;   // ECI-Z (north pole)
    const eY  = -p3.z / SCALE;   // ECI-Y

    // Geocentric lat/lon (spherical approximation)
    const lat = rad2deg(Math.atan2(eZ, Math.sqrt(eX * eX + eY * eY)));
    let   lon = rad2deg(Math.atan2(eY, eX)) - gmstDeg;
    lon = ((lon + 180) % 360 + 360) % 360 - 180;

    // Pixel position via Leaflet projection
    const pt = map.latLngToContainerPoint([lat, lon]);
    // Skip dots outside canvas bounds (happens near poles at low zoom)
    if (pt.x < -2 || pt.x > W + 2 || pt.y < -2 || pt.y > H + 2) continue;
    ctx.fillRect(pt.x - 1, pt.y - 1, 2, 2);
  }
}

// ── Redraw everything ─────────────────────────────────────────
function _wmapRedrawAll() {
  _wmapRedrawTracks();
  _wmapUpdateDots();
  _wmapRedrawGsMarkers();
}

// ── Satellite tracks (ground track polylines) ─────────────────
function _wmapRedrawTracks() {
  const L = window.L; if (!L || !_wmapTrackGroup) return;
  _wmapTrackGroup.clearLayers();
  _wmapTrackLines.clear();

  // Main satellite (blue)
  const mainColor = '#3399ff';
  const mainLines = _wmapComputeTrack(orbitalElements, effectiveRaan(), 3, mainColor);
  mainLines.forEach(pl => { pl.addTo(_wmapTrackGroup); });
  _wmapTrackLines.set('main', mainLines);

  // SpaceBook selected satellites
  _spbSelected.forEach((sel, noradId) => {
    const p = _spbGetParsed(noradId, sel.s);
    if (!p) return;
    const hex = '#' + sel.color.toString(16).padStart(6, '0');
    const lines = _wmapComputeTrack(p, p.omega_big, 3, hex);
    lines.forEach(pl => { pl.addTo(_wmapTrackGroup); });
    _wmapTrackLines.set(noradId, lines);
  });
}

// Compute N-orbit ground track as array of Leaflet Polylines (handles antimeridian splits)
function _wmapComputeTrack(elems, raan_deg, nOrbits, color) {
  const L = window.L;
  const a = elems.a, e = elems.e;
  const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);   // seconds
  const nPts = 180 * nOrbits;
  const dt = (T * nOrbits) / nPts;

  const M0 = deg2rad(elems.M0 !== undefined ? elems.M0 : 0);

  const segments = [];
  let seg = [];
  let prevLon = null;

  for (let k = 0; k <= nPts; k++) {
    const t = k * dt;
    const M = ((M0 + (t / T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
    const pos3d = orbitalTo3D(r, nu, elems.i, raan_deg, elems.omega);
    // ECI → lat/lon accounting for Earth rotation during propagation
    const rotAngle = (earthRotAngle + (t / 86164.1) * 2 * Math.PI) % (2 * Math.PI);
    const eciX = pos3d.x / SCALE, eciZ = -pos3d.z / SCALE, eciY = pos3d.y / SCALE;
    const ll = latLonFromECI(eciX, eciY, eciZ, rotAngle * (180 / Math.PI));
    const lat = ll.lat, lon = ll.lon;

    // Split at antimeridian
    if (prevLon !== null && Math.abs(lon - prevLon) > 180) {
      if (seg.length > 1) segments.push(seg);
      seg = [];
    }
    seg.push([lat, lon]);
    prevLon = lon;
  }
  if (seg.length > 1) segments.push(seg);

  return segments.map(pts =>
    L.polyline(pts, { color, weight: 1.5, opacity: 0.75, smoothFactor: 1 })
  );
}

// ── Live dots ─────────────────────────────────────────────────
function _wmapUpdateDots() {
  const L = window.L; if (!L || !_wmapDotGroup) return;

  // Helper: upsert a CircleMarker
  function upsertDot(key, lat, lon, color, labelText) {
    if (_wmapDotMarkers.has(key)) {
      _wmapDotMarkers.get(key).setLatLng([lat, lon]);
    } else {
      const m = L.circleMarker([lat, lon], {
        radius: 5, color: '#fff', weight: 1,
        fillColor: color, fillOpacity: 1,
      }).bindTooltip(labelText, { permanent: false, direction: 'top', className: 'wmap-tooltip' })
        .addTo(_wmapDotGroup);
      _wmapDotMarkers.set(key, m);
    }
  }

  // Main satellite
  const pos = getSatECI(0);
  const rot = earthRotAngle * (180 / Math.PI);
  const ll = latLonFromECI(pos.x, pos.y, pos.z, rot);
  upsertDot('main', ll.lat, ll.lon, '#3399ff',
    currentTLEData ? (currentTLEData.name || 'Orbit A') : 'Orbit A');

  // SpaceBook satellites
  _spbSelected.forEach((sel, noradId) => {
    const p = _spbGetParsed(noradId, sel.s);
    if (!p) return;
    const a = p.a, e = p.e;
    const T = 2 * Math.PI * Math.sqrt(Math.pow(a, 3) / MU);
    const M = ((deg2rad(p.M0) + (animTime / T) * 2 * Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const E = solveKepler(M, e);
    const nu = trueAnomalyFromE(E, e);
    const r = a * (1 - e * e) / (1 + e * Math.cos(nu));
    const pos3d = orbitalTo3D(r, nu, p.i, p.omega_big, p.omega);
    const ex = pos3d.x / SCALE, ey = pos3d.y / SCALE, ez = -pos3d.z / SCALE;
    const ll2 = latLonFromECI(ex, ey, ez, rot);
    const hex = '#' + sel.color.toString(16).padStart(6, '0');
    upsertDot(noradId, ll2.lat, ll2.lon, hex, p.name || noradId);
  });

  // Remove stale dots
  _wmapDotMarkers.forEach((m, key) => {
    if (key === 'main') return;
    if (!_spbSelected.has(key)) {
      _wmapDotGroup.removeLayer(m);
      _wmapDotMarkers.delete(key);
    }
  });
}

// ── Ground Station markers ────────────────────────────────────
function _wmapRedrawGsMarkers() {
  const L = window.L; if (!L || !_wmapGsGroup) return;
  _wmapGsGroup.clearLayers();
  _wmapGsMarkers.clear();
  _wmapUpdateGsPanel();

  groundStations.forEach(gs => {
    const icon = L.divIcon({
      html: `<div style="width:10px;height:10px;border-radius:50%;background:${gs.color||'#ffcc44'};border:1.5px solid #fff;box-shadow:0 0 6px ${gs.color||'#ffcc44'}"></div>`,
      className: '', iconSize: [10, 10], iconAnchor: [5, 5],
    });
    const m = L.marker([gs.lat, gs.lon], { icon })
      .bindTooltip(`📡 ${gs.name}<br>Min elev: ${gs.minElev}°`, { direction: 'top' })
      .addTo(_wmapGsGroup);
    _wmapGsMarkers.set(gs.id, m);
  });
}

function _wmapUpdateGsPanel() {
  const el = document.getElementById('wmap-gs-list');
  if (!el) return;
  if (groundStations.length === 0) {
    el.innerHTML = '<span style="color:#446688;font-size:10px;">Aucune station configurée</span>';
    return;
  }
  el.innerHTML = groundStations.map(gs =>
    `<div class="wmap-gs-row">
      <div class="wmap-gs-dot" style="background:${gs.color||'#ffcc44'}"></div>
      <span>${gs.name} (${gs.lat.toFixed(1)}°, ${gs.lon.toFixed(1)}°)</span>
    </div>`
  ).join('');
}

// ── Legend ────────────────────────────────────────────────────
function _wmapUpdateLegend() {
  const el = document.getElementById('wmap-legend-list'); if (!el) return;
  const items = [];

  // Main orbit
  const mainName = currentTLEData ? (currentTLEData.name || 'Orbit A') : 'Orbit A';
  items.push({ color: '#3399ff', name: mainName });

  // SpaceBook selected
  _spbSelected.forEach((sel, noradId) => {
    const p = _spbGetParsed(noradId, sel.s);
    const name = (p && p.name) ? p.name : noradId;
    const hex = '#' + sel.color.toString(16).padStart(6, '0');
    items.push({ color: hex, name });
  });

  el.innerHTML = items.map(it =>
    `<li><div class="wmap-leg-dot" style="background:${it.color};box-shadow:0 0 4px ${it.color}"></div>
     <span class="wmap-leg-name" title="${it.name}">${it.name}</span></li>`
  ).join('') || '<li style="color:#446688;font-size:10px;">Aucun satellite</li>';
}

// ── GPSJAM File Cache ─────────────────────────────────────────

let _gpsjamActiveDate = null;   // currently displayed date (for highlight)

// Get or create ORBITAL/GPSJAM/ directory handle
async function _gpsjamGetDir(create = false) {
  if (!_fsHandle) return null;
  // If the user selected the GPSJAM subfolder directly (instead of the ORBITAL root),
  // use it as-is to avoid creating a nested GPSJAM/GPSJAM/ folder.
  if (_fsHandle.name === 'GPSJAM') return _fsHandle;
  try { return await _fsHandle.getDirectoryHandle('GPSJAM', { create }); }
  catch (_) { return null; }
}

// Save parsed data to ORBITAL/GPSJAM/{date}.json
async function _gpsjamSaveToFile(date, data) {
  // Validate before touching the filesystem
  if (!_fsHandle)                            { console.warn('GPSJAM save: no folder set'); return false; }
  if (!data || !data.hexes || !data.hexes.length) { console.warn('GPSJAM save: no data'); return false; }

  const dir = await _gpsjamGetDir(true);
  if (!dir) return false;

  try {
    const json = JSON.stringify({ date: data.date, maxProb: data.maxProb, hexes: data.hexes });
    const fh = await dir.getFileHandle(`${date}.json`, { create: true });
    const wr = await fh.createWritable();
    await wr.write(json);
    await wr.close();
    const written = (await fh.getFile()).size;
    if (written < 20) throw new Error(`File too small after write: ${written} bytes`);
    return true;
  } catch (err) {
    console.error('GPSJAM save error:', err);
    return false;
  }
}

// Read ORBITAL/GPSJAM/{date}.json → parsed data object (or null)
async function _gpsjamReadFromFile(date) {
  // Re-init handle from IndexedDB if lost (e.g. page reload)
  if (!_fsHandle) await _fsInit();
  if (!_fsHandle) return null;

  // Re-request permission if needed (passive — no dialog, just checks)
  try {
    const perm = await _fsHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      const req = await _fsHandle.requestPermission({ mode: 'readwrite' });
      if (req !== 'granted') return null;
    }
  } catch (_) { return null; }

  const dir = await _gpsjamGetDir(false);
  if (!dir) return null;
  try {
    const fh  = await dir.getFileHandle(`${date}.json`, { create: false });
    const txt = await (await fh.getFile()).text();
    if (!txt || txt.trim().length < 20) return null;
    const obj = JSON.parse(txt);
    if (!obj || !Array.isArray(obj.hexes) || !obj.hexes.length) return null;
    return obj; // { date, maxProb, hexes }
  } catch (_) { return null; }
}

// Delete ORBITAL/GPSJAM/{date}.json (also attempts .csv for old files)
async function _gpsjamDeleteFile(date) {
  const dir = await _gpsjamGetDir(false);
  if (!dir) return;
  try { await dir.removeEntry(`${date}.json`); } catch (_) {}
  try { await dir.removeEntry(`${date}.csv`);  } catch (_) {} // cleanup legacy
  _gpsjamScanCache();
}

// List all cached dates and render the panel
async function _gpsjamScanCache() {
  const listEl    = document.getElementById('wmap-jam-date-list');
  const noFolderEl = document.getElementById('wmap-jam-no-folder');
  if (!listEl) return;

  if (!_fsHandle) {
    if (noFolderEl) noFolderEl.style.display = 'flex';
    listEl.innerHTML = '';
    return;
  }
  if (noFolderEl) noFolderEl.style.display = 'none';

  const dir = await _gpsjamGetDir(false);
  if (!dir) {
    listEl.innerHTML = '<span style="color:#445566;font-size:10px;">Aucun cache GPSJAM — téléchargez ci-dessous</span>';
    return;
  }

  // Enumerate files
  const entries = [];
  for await (const [name, fh] of dir.entries()) {
    if (!name.endsWith('.json') && !name.endsWith('.csv')) continue;
    const date = name.replace(/\.(json|csv)$/, '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    let size = 0;
    try { size = (await fh.getFile()).size; } catch (_) {}
    entries.push({ date, size });
  }
  entries.sort((a, b) => b.date.localeCompare(a.date)); // newest first

  if (entries.length === 0) {
    listEl.innerHTML = '<span style="color:#445566;font-size:10px;">Aucun fichier en cache — téléchargez ci-dessous</span>';
    return;
  }

  listEl.innerHTML = entries.map(({ date, size }) => {
    const kb      = (size / 1024).toFixed(0);
    const isActive = date === _gpsjamActiveDate;
    return `<div class="wmap-cache-row${isActive ? ' active' : ''}" onclick="_gpsjamLoadFromCache('${date}')">
      <span class="wmap-cache-date">${date}</span>
      <span class="wmap-cache-size">${kb} KB</span>
      <button class="wmap-cache-del" onclick="event.stopPropagation();_gpsjamDeleteFile('${date}')" title="Supprimer">✕</button>
    </div>`;
  }).join('');
}

// Load data from local file
async function _gpsjamLoadFromCache(date) {
  _wmapSetGpsjamStatus(`⏳ Lecture de ${date}.json…`);
  const data = await _gpsjamReadFromFile(date);
  if (!data) {
    if (!_fsHandle) {
      _wmapSetGpsjamStatus('⚠ Dossier ORBITAL non configuré — cliquer 📁 ci-dessus');
    } else {
      _wmapSetGpsjamStatus(`⚠ ${date}.json introuvable ou invalide — télécharger ci-dessous`);
    }
    return;
  }

  // H3-js needed
  if (!_gpsjamH3Lib) {
    _wmapSetGpsjamStatus('⏳ Chargement H3-js…');
    const cdns = ['https://unpkg.com/h3-js@4.1.0/dist/h3-js.umd.js','https://cdn.jsdelivr.net/npm/h3-js@4.1.0/dist/h3-js.umd.js'];
    for (const cdn of cdns) {
      try { await _loadScript(cdn); if (window.h3) { _gpsjamH3Lib = window.h3; break; } } catch(_) {}
    }
    if (!_gpsjamH3Lib) { _wmapSetGpsjamStatus('⚠ H3-js non disponible'); return; }
  }

  _gpsjamData = data; // already parsed { date, maxProb, hexes }
  _gpsjamActiveDate = date;
  // Sync date picker
  const dateEl = document.getElementById('wmap-gpsjam-date');
  if (dateEl) dateEl.value = date;

  _wmapSetGpsjamStatus(`✓ ${_gpsjamData.hexes.length.toLocaleString()} cellules — ${date} (cache local)`);

  const ctrl = document.getElementById('wmap-gpsjam-controls');
  if (ctrl) ctrl.classList.add('visible');
  // Keep the overlay open during the async render
  document.getElementById('worldmap-overlay').classList.add('visible');
  _wmapOpen = true;
  setTimeout(() => { _gpsjamDrawGradient(); _gpsjamUpdateThreshOverlay(); }, 50);
  if (!_wmapLayers.jam) _wmapToggleLayer('jam');
  try {
    await _gpsjamRenderLayer();
  } catch(err) {
    console.error('[GPSJAM] Render error:', err);
    _wmapSetGpsjamStatus('⚠ Erreur de rendu — ' + (err?.message || String(err)));
  }
  // Re-assert overlay visibility — stays open regardless of render success/failure
  document.getElementById('worldmap-overlay').classList.add('visible');
  _wmapOpen = true;
  if (_wmapLeaflet) { try { _wmapLeaflet.invalidateSize(); } catch(_) {} }
  _gpsjamScanCache(); // refresh highlight
}

// ── GPSJAM ────────────────────────────────────────────────────
// Fetch GPSJAM manifest and auto-set the latest available date in the picker
async function _gpsjamFetchManifest() {
  _wmapSetGpsjamStatus('⏳ Récupération des dates disponibles…');
  const manifestUrl = 'https://gpsjam.org/data/manifest.csv';
  const proxies = [
    manifestUrl,
    `https://corsproxy.io/?url=${encodeURIComponent(manifestUrl)}`,
    `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(manifestUrl)}`,
    `https://api.allorigins.win/get?url=${encodeURIComponent(manifestUrl)}`,
  ];
  for (const p of proxies) {
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 10000);
      const r = await fetch(p, { signal: ctrl.signal });
      if (!r.ok) continue;
      let text = await r.text();
      if (p.includes('allorigins')) { try { text = JSON.parse(text).contents; } catch(_){} }
      // manifest.csv: one date per line (YYYY-MM-DD)
      const dates = text.trim().split('\n').map(l => l.trim()).filter(l => /^\d{4}-\d{2}-\d{2}$/.test(l));
      if (dates.length > 0) {
        dates.sort(); // ascending
        const latest = dates[dates.length - 1];
        const el = document.getElementById('wmap-gpsjam-date');
        if (el) el.value = latest;
        _wmapSetGpsjamStatus(`Dernière date disponible : ${latest}`);
        return latest;
      }
    } catch(_) {}
  }
  // Fallback: use yesterday (data always has ≥1 day lag)
  const yest = new Date(Date.now() - 2 * 86400000);
  const pad = n => String(n).padStart(2,'0');
  const fallback = `${yest.getFullYear()}-${pad(yest.getMonth()+1)}-${pad(yest.getDate())}`;
  const el = document.getElementById('wmap-gpsjam-date');
  if (el && !el.value) el.value = fallback;
  _wmapSetGpsjamStatus('Date estimée (manifest indisponible) — essayez "Charger"');
  return fallback;
}

async function _gpsjamLoad() {
  // Load H3-js first
  _wmapSetGpsjamStatus('⏳ Chargement H3-js…');
  if (!_gpsjamH3Lib) {
    const h3cdns = [
      'https://unpkg.com/h3-js@4.1.0/dist/h3-js.umd.js',
      'https://cdn.jsdelivr.net/npm/h3-js@4.1.0/dist/h3-js.umd.js',
    ];
    for (const cdn of h3cdns) {
      try { await _loadScript(cdn); if (window.h3) { _gpsjamH3Lib = window.h3; break; } } catch(_) {}
    }
    if (!_gpsjamH3Lib) { _wmapSetGpsjamStatus('⚠ H3-js impossible à charger (connexion ?)'); return; }
  }

  let dateVal = document.getElementById('wmap-gpsjam-date')?.value;
  // If no date or today selected, fetch manifest to get real latest
  const todayStr = (() => { const d = new Date(); const p = n => String(n).padStart(2,'0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`; })();
  if (!dateVal || dateVal === todayStr) {
    dateVal = await _gpsjamFetchManifest();
  }
  if (!dateVal) { _wmapSetGpsjamStatus('⚠ Date invalide'); return; }

  const url = `https://gpsjam.org/data/${dateVal}-h3_4.csv`;
  _wmapSetGpsjamStatus(`⏳ Chargement des données du ${dateVal}…`);

  // Proxy list — local proxy first (no size limit), then public fallbacks
  const stProxy = _credsGet('spacetrack_proxy') || 'http://localhost:5001';
  const proxyList = [
    { label: 'proxy local',  url: `${stProxy}/gpsjam/${dateVal}` },        // ← aucune limite de taille
    { label: 'direct',       url: url },                                     // ← peut marcher selon CORS
    { label: 'codetabs',     url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}` },
    { label: 'corsproxy',    url: `https://corsproxy.io/?url=${encodeURIComponent(url)}` },
    { label: 'allorigins',   url: `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`, json: true },
  ];

  let csv = null;
  let usedProxy = '';
  for (const proxy of proxyList) {
    _wmapSetGpsjamStatus(`⏳ Connexion via ${proxy.label}…`);
    try {
      const ctrl = new AbortController();
      // Local proxy gets more time; public proxies timeout faster
      const timeoutMs = proxy.label === 'proxy local' ? 60000 : 25000;
      setTimeout(() => ctrl.abort(), timeoutMs);
      const resp = await fetch(proxy.url, { signal: ctrl.signal });
      if (!resp.ok) continue;
      let text = await resp.text();
      if (proxy.json) { try { text = JSON.parse(text).contents; } catch(_) {} }
      // Validate: must contain H3 IDs (15 hex chars) and commas
      if (text && text.length > 200 && text.includes(',') && /8[0-9a-f]{14}/i.test(text)) {
        csv = text; usedProxy = proxy.label; break;
      }
    } catch(err) { /* next proxy */ }
  }

  if (!csv) {
    _wmapSetGpsjamStatus(`⚠ Données introuvables (${dateVal}) — vérifier que le proxy local tourne`);
    return;
  }

  _wmapSetGpsjamStatus(`⏳ Parsing (source: ${usedProxy})…`);
  _gpsjamData = _gpsjamParseCSV(csv, dateVal);
  if (_gpsjamData.hexes.length === 0) {
    _wmapSetGpsjamStatus('⚠ Fichier chargé mais aucune cellule avec jamming détectée');
    return;
  }

  _gpsjamActiveDate = dateVal;

  // Save parsed data to local file as JSON (silent, much faster to reload)
  _gpsjamSaveToFile(dateVal, _gpsjamData).then(saved => {
    if (saved) _gpsjamScanCache();
  }).catch(() => {}); // never block the render on save errors
  _wmapSetGpsjamStatus(`✓ ${_gpsjamData.hexes.length.toLocaleString()} cellules chargées — ${dateVal}`);

  const ctrl = document.getElementById('wmap-gpsjam-controls');
  if (ctrl) ctrl.classList.add('visible');

  // Keep the overlay open (defensive — must stay visible during the async render)
  document.getElementById('worldmap-overlay').classList.add('visible');
  _wmapOpen = true;

  setTimeout(() => { _gpsjamDrawGradient(); _gpsjamUpdateThreshOverlay(); }, 50);
  if (!_wmapLayers.jam) _wmapToggleLayer('jam');
  try {
    await _gpsjamRenderLayer();
  } catch(err) {
    console.error('[GPSJAM] Render error:', err);
    _wmapSetGpsjamStatus('⚠ Erreur de rendu — ' + (err?.message || String(err)));
  }

  // Re-assert overlay visibility — stays open regardless of render success/failure
  document.getElementById('worldmap-overlay').classList.add('visible');
  _wmapOpen = true;
  if (_wmapLeaflet) { try { _wmapLeaflet.invalidateSize(); } catch(_) {} }
  // Refresh cache list (ensures newly-saved file appears, even if save finished before render)
  _gpsjamScanCache();
}

function _gpsjamParseCSV(csv, date) {
  const lines = csv.trim().split('\n');

  // Find header row (contains 'hex' or 'h3')
  const headerIdx = lines.findIndex(l => /hex|h3/i.test(l));
  if (headerIdx < 0) return { date, hexes: [], maxProb: 0 };

  const headers = lines[headerIdx].split(',').map(h => h.trim().toLowerCase().replace(/"/g, ''));
  const dataLines = lines.slice(headerIdx + 1);

  // Identify columns by name — GPSJAM format: hex,count_good_aircraft,count_bad_aircraft
  const idxH3    = headers.findIndex(h => h === 'hex' || h === 'h3');
  const idxGood  = headers.findIndex(h => h.includes('good'));
  const idxBad   = headers.findIndex(h => h.includes('bad') || h.includes('jam'));
  // Fallback: direct probability column (p, prob, pct)
  const idxProb  = headers.findIndex(h => /^p$|^prob|^pct|^frac/i.test(h));

  const colId   = idxH3   >= 0 ? idxH3   : 0;
  const colGood = idxGood >= 0 ? idxGood : -1;
  const colBad  = idxBad  >= 0 ? idxBad  : -1;
  const colProb = idxProb >= 0 ? idxProb : -1;

  const hexes = [];
  let maxProb = 0;

  dataLines.forEach(line => {
    if (!line.trim()) return;
    const parts = line.split(',').map(p => p.trim().replace(/"/g, ''));
    if (parts.length < 2) return;

    const id = parts[colId];
    if (!id || id.length < 10) return; // basic H3 ID sanity check

    let prob = 0;
    if (colProb >= 0) {
      // Direct probability column
      prob = parseFloat(parts[colProb]) || 0;
    } else if (colGood >= 0 && colBad >= 0) {
      // count_good_aircraft, count_bad_aircraft  →  bad / (good + bad)
      const good = parseInt(parts[colGood]) || 0;
      const bad  = parseInt(parts[colBad])  || 0;
      const total = good + bad;
      prob = total > 0 ? bad / total : 0;
    } else if (colBad >= 0) {
      // only bad count available — treat as raw, normalize later
      prob = parseInt(parts[colBad]) || 0;
    } else {
      // last resort: second column as raw count, normalize later
      prob = parseInt(parts[1]) || 0;
    }

    if (prob > 0) {
      hexes.push({ id, prob });
      if (prob > maxProb) maxProb = prob;
    }
  });

  // If we got raw counts (not probability), normalize to [0,1]
  if (colProb < 0 && !(colGood >= 0 && colBad >= 0)) {
    hexes.forEach(h => { h.prob = h.prob / maxProb; });
    maxProb = 1;
  }

  return { date, hexes, maxProb };
}

// ── GPSJAM settings state ─────────────────────────────────────
const _gpsjamSettings = {
  palette:    'gpsjam_official',
  minThresh:  0.05,  // 0–1 fraction of maxCount below which cells are hidden (5% default filters noise)
  maxThresh:  1,     // 0–1 fraction above which cells are clamped to max color
  opacity:    0.70,  // global fill opacity multiplier
  decimation: 2,     // show every Nth source cell (1=all)
  resolution: 4,     // H3 resolution (4=raw, 5=fine 7×, 6=ultrafine 49×)
};

// Color palettes: array of [r,g,b] stops at equal intervals
// Standard continuous palettes (norm 0-1)
const _gpsjamPalettes = {
  thermal:  [[0,160,0],[120,210,0],[255,220,0],[255,100,0],[200,0,0]],
  military: [[10,50,10],[60,90,10],[140,130,0],[210,70,0],[160,0,0]],
  radar:    [[0,10,0],[0,80,20],[0,190,0],[140,240,60],[255,255,255]],
  alert:    [[0,30,180],[0,170,210],[255,200,0],[255,80,0],[180,0,0]],
  plasma:   [[68,1,84],[59,82,139],[33,145,140],[94,201,98],[253,231,37]],
};

// GPSJAM official scale: absolute probability breakpoints → ColorBrewer YlOrRd
// Breakpoints: 0%=invisible, 2%=low, 10%=medium, 30%=high, 60%=critical
const _gpsjamOfficialBreaks = [0, 0.02, 0.10, 0.30, 0.60, 1.0];
const _gpsjamOfficialColors = [
  [255,255,200],   // 0 %  — très pâle (quasi invisible)
  [254,204,92],    // 2 %  — jaune (LOW)
  [253,141,60],    // 10 % — orange (MEDIUM)
  [227,26,28],     // 30 % — rouge vif (HIGH)
  [165,0,38],      // 60 % — rouge foncé (CRITICAL)
  [100,0,20],      // 100% — bordeaux
];

// Map absolute probability → GPSJAM official color (no min/max remapping)
function _gpsjamOfficialColor(prob) {
  const breaks = _gpsjamOfficialBreaks;
  const colors = _gpsjamOfficialColors;
  if (prob <= 0) return colors[0];
  for (let i = 1; i < breaks.length; i++) {
    if (prob <= breaks[i]) {
      const t = (prob - breaks[i-1]) / (breaks[i] - breaks[i-1]);
      const a = colors[i-1], b = colors[i];
      return [
        Math.round(a[0] + (b[0]-a[0])*t),
        Math.round(a[1] + (b[1]-a[1])*t),
        Math.round(a[2] + (b[2]-a[2])*t),
      ];
    }
  }
  return colors[colors.length - 1];
}

function _gpsjamColorAt(norm, palette) {
  const stops = _gpsjamPalettes[palette] || _gpsjamPalettes.thermal;
  const n = stops.length - 1;
  const idx = Math.max(0, Math.min(1, norm)) * n;
  const lo = Math.floor(idx), hi = Math.min(lo + 1, n);
  const t = idx - lo;
  const a = stops[lo], b = stops[hi];
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

// Called when any control changes
function _gpsjamSettingChange() {
  const minEl   = document.getElementById('wmap-jam-min');
  const maxEl   = document.getElementById('wmap-jam-max');
  const opEl    = document.getElementById('wmap-jam-opacity');
  const palEl   = document.getElementById('wmap-jam-palette');
  const decimEl = document.getElementById('wmap-jam-decim');
  const resEl   = document.getElementById('wmap-jam-res');

  const minV = parseInt(minEl?.value ?? 0);
  const maxV = parseInt(maxEl?.value ?? 100);
  if (minV >= maxV) {
    if (document.activeElement === minEl) maxEl.value = Math.min(100, minV + 5);
    else minEl.value = Math.max(0, maxV - 5);
  }

  _gpsjamSettings.minThresh  = parseInt(minEl?.value ?? 0) / 100;
  _gpsjamSettings.maxThresh  = parseInt(maxEl?.value ?? 100) / 100;
  _gpsjamSettings.opacity    = parseInt(opEl?.value ?? 70) / 100;
  _gpsjamSettings.palette    = palEl?.value ?? 'thermal';
  _gpsjamSettings.decimation = parseInt(decimEl?.value ?? 2);
  _gpsjamSettings.resolution = parseInt(resEl?.value ?? 4);

  // Update label readouts
  if (document.getElementById('wmap-jam-min-val'))
    document.getElementById('wmap-jam-min-val').textContent = `${Math.round(_gpsjamSettings.minThresh * 100)} %`;
  if (document.getElementById('wmap-jam-max-val'))
    document.getElementById('wmap-jam-max-val').textContent = `${Math.round(_gpsjamSettings.maxThresh * 100)} %`;
  if (document.getElementById('wmap-jam-opacity-val'))
    document.getElementById('wmap-jam-opacity-val').textContent = `${Math.round(_gpsjamSettings.opacity * 100)} %`;

  // Resolution info label
  const resInfo = { 4: '~6° / hex', 5: '~2° / hex (7×)', 6: '~0.7° / hex (49×)' };
  const resInfoEl = document.getElementById('wmap-jam-res-info');
  if (resInfoEl) resInfoEl.textContent = resInfo[_gpsjamSettings.resolution] ?? '';

  _gpsjamDrawGradient();
  _gpsjamUpdateThreshOverlay();
  if (_gpsjamData) _gpsjamRenderLayer(); // fire-and-forget (async, cancellable)
}

// Draw color gradient on canvas
function _gpsjamDrawGradient() {
  const canvas = document.getElementById('wmap-jam-gradient-canvas');
  if (!canvas) return;
  const W = canvas.offsetWidth || 190;
  canvas.width = W;
  const ctx = canvas.getContext('2d');
  for (let x = 0; x < W; x++) {
    const norm = x / (W - 1);
    const [r, g, b] = _gpsjamColorAt(norm, _gpsjamSettings.palette);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(x, 0, 1, 22);
  }
  // Tick marks at 0, 25, 50, 75, 100%
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach(p => {
    const x = Math.round(p * W);
    ctx.beginPath(); ctx.moveTo(x, 14); ctx.lineTo(x, 22); ctx.stroke();
  });
}

// Overlay the inactive (masked) portions of the gradient
function _gpsjamUpdateThreshOverlay() {
  const canvas = document.getElementById('wmap-jam-gradient-canvas');
  if (!canvas) return;
  const W = canvas.offsetWidth || 190;
  const loEl = document.getElementById('wmap-jam-thresh-lo');
  const hiEl = document.getElementById('wmap-jam-thresh-hi');
  if (loEl) loEl.style.width = `${_gpsjamSettings.minThresh * 100}%`;
  if (hiEl) hiEl.style.width = `${(1 - _gpsjamSettings.maxThresh) * 100}%`;
}

// Render generation counter — incremented on each new render call to cancel stale renders
let _gpsjamRenderGen = 0;

async function _gpsjamRenderLayer() {
  const L = window.L; const h3 = _gpsjamH3Lib;
  if (!L || !h3 || !_gpsjamData || !_wmapJamGroup) return;

  // Grab a generation ID — if it changes during our async loop, we abort
  const gen = ++_gpsjamRenderGen;
  const dateSnapshot = _gpsjamData.date;

  _wmapJamGroup.clearLayers();

  // Ensure the jam layer is on the map so polygons appear progressively
  if (_wmapLayers.jam && _wmapLeaflet && !_wmapLeaflet.hasLayer(_wmapJamGroup)) {
    _wmapLeaflet.addLayer(_wmapJamGroup);
  }

  const { hexes } = _gpsjamData;
  const { palette, minThresh, maxThresh, opacity, decimation, resolution } = _gpsjamSettings;

  let displayed = 0;
  const total = hexes.length;
  const BATCH = 200; // polygons per batch before yielding to the browser
  const MAX_POLYGONS = 8000; // hard cap — prevents tab OOM crash with huge datasets

  for (let start = 0; start < total; start += BATCH) {
    // Abort if a newer render was requested
    if (gen !== _gpsjamRenderGen) return;
    if (!_gpsjamData || _gpsjamData.date !== dateSnapshot) return;
    // Hard cap: stop adding polygons once we've drawn enough
    if (displayed >= MAX_POLYGONS) break;

    const end = Math.min(start + BATCH, total);

    for (let idx = start; idx < end; idx++) {
      const { id, prob } = hexes[idx];
      if (idx % decimation !== 0) continue;
      // prob is already 0–1 (bad_aircraft / total_aircraft)
      if (prob < minThresh) continue;

      // Remap [minThresh, maxThresh] → [0, 1] for color scaling
      const range = Math.max(0.001, maxThresh - minThresh);
      const norm  = Math.min((prob - minThresh) / range, 1);

      // Official GPSJAM palette uses absolute prob (not remapped norm)
      const rgb = palette === 'gpsjam_official'
        ? _gpsjamOfficialColor(prob)
        : _gpsjamColorAt(norm, palette);
      const [r, g, b]  = rgb;
      const fillColor   = `rgb(${r},${g},${b})`;
      // Official opacity: proportional to prob with floor so low cells still visible
      const fillOpacity = palette === 'gpsjam_official'
        ? opacity * Math.min(0.12 + prob * 1.5, 1.0)
        : opacity * (0.2 + 0.8 * norm);
      // Labels based on GPSJAM official thresholds
      const levelLabel = prob < 0.02 ? 'Négligeable' : prob < 0.10 ? 'Faible' : prob < 0.30 ? 'Modéré' : prob < 0.60 ? 'Fort' : 'Critique';
      const levelColor = prob < 0.02 ? '#88cc88' : prob < 0.10 ? '#ffdd44' : prob < 0.30 ? '#ff8800' : prob < 0.60 ? '#ff3300' : '#cc0022';
      const pct         = (prob * 100).toFixed(1);

      // Subdivide into children if resolution > 4
      let cellIds = [id];
      if (resolution > 4) {
        try { cellIds = h3.cellToChildren(id, resolution); } catch(_) { cellIds = [id]; }
      }

      cellIds.forEach(cellId => {
        try {
          const boundary = h3.cellToBoundary(cellId);
          const poly = L.polygon(boundary, {
            color: 'none', fillColor, fillOpacity, weight: 0, interactive: true,
          });

          // Popup on double-click only
          const popupContent =
            `<div style="font-family:'IBM Plex Mono',monospace;min-width:170px;">` +
            `<div style="font-size:13px;font-weight:700;color:${levelColor};margin-bottom:6px;">` +
            `⚡ ${levelLabel.toUpperCase()}</div>` +
            `<table style="font-size:11px;border-collapse:collapse;width:100%;">` +
            `<tr><td style="color:#6688aa;padding:2px 0;">Probabilité jamming</td>` +
            `<td style="color:#c0d8ff;text-align:right;font-weight:700;padding:2px 0;">${pct} %</td></tr>` +
            `<tr><td style="color:#6688aa;padding:2px 0;">Résolution H3</td>` +
            `<td style="color:#c0d8ff;text-align:right;padding:2px 0;">R${resolution}</td></tr>` +
            `<tr><td style="color:#6688aa;padding:2px 0;">Cellule</td>` +
            `<td style="color:#445566;text-align:right;font-size:9px;padding:2px 0;">${id.slice(0,12)}…</td></tr>` +
            `</table></div>`;

          poly.bindPopup(popupContent, { className: 'wmap-popup', maxWidth: 200 });
          poly.on('dblclick', function(e) {
            L.DomEvent.stopPropagation(e);
            this.openPopup(e.latlng);
          });

          poly.addTo(_wmapJamGroup);
          displayed++;
        } catch(_) {}
      });
    }

    // Yield to browser after each batch — keeps the UI responsive
    const pct = Math.round(end / total * 100);
    _wmapSetGpsjamStatus(`⏳ Rendu ${pct}% — ${displayed.toLocaleString()} cellules…`);
    await new Promise(r => setTimeout(r, 0));
  }

  // Final status (only if this render is still current)
  if (gen !== _gpsjamRenderGen) return;

  const countEl    = document.getElementById('wmap-jam-count');
  const maxcountEl = document.getElementById('wmap-jam-maxcount');
  if (countEl)    countEl.textContent    = displayed.toLocaleString();
  if (maxcountEl) maxcountEl.textContent = (_gpsjamData.maxProb * 100).toFixed(1) + ' %';

  const cappedMsg = displayed >= MAX_POLYGONS ? ` (limité à ${MAX_POLYGONS.toLocaleString()} — augmenter le seuil min pour voir plus)` : '';
  _wmapSetGpsjamStatus(`✓ ${displayed.toLocaleString()} cellules affichées — ${dateSnapshot}${cappedMsg}`);
}

// ── Helpers ───────────────────────────────────────────────────
function _wmapSetStatus(msg) {
  const el = document.getElementById('wmap-statusbar');
  if (el) el.textContent = msg;
}
function _wmapSetGpsjamStatus(msg) {
  const el = document.getElementById('wmap-gpsjam-status');
  if (el) el.textContent = msg;
}

// Tooltip CSS (injected once)
(function _injectWmapTooltipCSS() {
  const s = document.createElement('style');
  s.textContent = [
    '.wmap-tooltip { background:rgba(4,6,18,0.85); border:1px solid rgba(60,130,255,0.3); color:#c0d8ff; font-family:"IBM Plex Mono",monospace; font-size:11px; padding:4px 8px; border-radius:6px; box-shadow:none; }',
    '.wmap-popup .leaflet-popup-content-wrapper { background:rgba(6,10,24,0.97); border:1px solid rgba(60,130,255,0.3); border-radius:8px; box-shadow:0 4px 24px rgba(0,0,0,0.7); color:#c0d8ff; padding:0; }',
    '.wmap-popup .leaflet-popup-content { margin:12px 14px; }',
    '.wmap-popup .leaflet-popup-tip { background:rgba(6,10,24,0.97); }',
    '.wmap-popup .leaflet-popup-close-button { color:#6688aa; font-size:16px; padding:4px 6px; }',
    '.wmap-popup .leaflet-popup-close-button:hover { color:#fff; }',
  ].join(' ');
  document.head.appendChild(s);
})();

// ============= TLE FETCH MODAL =============

// ── Category definitions ──────────────────────────────────────
const TLF_CT_CATS = [
  { id: 'stations',  label: '🚀 Space Stations', group: 'stations'  },
  { id: 'visual',    label: '👁 Visible (LEO)',   group: 'visual'    },
  { id: 'weather',   label: '🌤 Météo',           group: 'weather'   },
  { id: 'gps',       label: '🛰 GPS',             group: 'gps-ops'   },
  { id: 'galileo',   label: '🇪🇺 Galileo',        group: 'galileo'   },
  { id: 'glonass',   label: '🇷🇺 GLONASS',        group: 'glo-ops'   },
  { id: 'iridium',   label: '📡 Iridium',         group: 'iridium'   },
  { id: 'starlink',  label: '✦ Starlink',         group: 'starlink'  },
  { id: 'oneweb',    label: '◇ OneWeb',           group: 'oneweb'    },
  { id: 'active',    label: '📋 All Active ⚠',    group: 'active'    },
];
const TLF_ST_CATS = [
  { id: 'iss',        label: '🚀 ISS',            query: 'CATNR/25544/format/tle' },
  { id: 'stations',   label: '🚀 Stations',       query: 'CATNR/25544,48274/format/tle' },
  { id: 'starlink',   label: '✦ Starlink',        query: 'OBJECT_NAME/STARLINK~~/orderby/NORAD_CAT_ID asc/limit/300/format/tle' },
  { id: 'oneweb',     label: '◇ OneWeb',          query: 'OBJECT_NAME/ONEWEB~~/orderby/NORAD_CAT_ID asc/limit/300/format/tle' },
  { id: 'gps',        label: '🛰 GPS',            query: 'OBJECT_NAME/GPS BLK~~/format/tle' },
  { id: 'galileo',    label: '🇪🇺 Galileo',       query: 'OBJECT_NAME/GALILEO~~/format/tle' },
  { id: 'glonass',    label: '🇷🇺 GLONASS',       query: 'OBJECT_NAME/GLONASS~~/format/tle' },
  { id: 'iridium',    label: '📡 Iridium',        query: 'OBJECT_NAME/IRIDIUM~~/format/tle' },
  { id: 'active-leo', label: '🔵 LEO actifs',     query: 'DECAY_DATE/null-val/MEAN_MOTION/%3E11.25/orderby/NORAD_CAT_ID asc/limit/500/format/tle' },
  { id: 'active-geo', label: '🟠 GEO actifs',     query: 'DECAY_DATE/null-val/PERIOD/%3E1380/orderby/NORAD_CAT_ID asc/limit/200/format/tle' },
  { id: 'debris',     label: '💥 Débris',         query: 'OBJECT_TYPE/DEBRIS/DECAY_DATE/null-val/orderby/NORAD_CAT_ID asc/limit/500/format/tle' },
];

// ── State ─────────────────────────────────────────────────────
let _tlfSource   = 'ct';   // 'ct' | 'st' | 'spb'
let _tlfCatId    = '';
let _tlfCatalog  = [];     // [{name, line1, line2, norad, inc, alt, cls}]
let _tlfSelected = new Set();

// ── Open / Close ──────────────────────────────────────────────
async function openTLEFetchModal() {
  document.getElementById('tlf-modal').classList.add('visible');
  await _fsReactivate();
  _tlfSetSource(_tlfSource);
  _tlfSyncFolderBtn();
  _tlfScanCache();
}

function closeTLEFetchModal() {
  document.getElementById('tlf-modal').classList.remove('visible');
}

function _tlfSyncFolderBtn() {
  const btn = document.getElementById('tlf-folder-btn');
  if (!btn) return;
  if (_fsHandle) { btn.textContent = '📁 ' + _fsHandle.name; btn.classList.add('active'); }
  else           { btn.textContent = '📁 Set Folder';         btn.classList.remove('active'); }
}

// ── Source tab switch ─────────────────────────────────────────
function _tlfSetSource(src) {
  if (src === 'spb') {
    // SpaceBook est un modal séparé — on l'ouvre sans changer _tlfSource
    // pour que le prochain clic sur "Fetch TLE" revienne sur CT/ST
    openSpbModal();
    return;
  }

  _tlfSource = src;
  ['ct','st','spb'].forEach(s => {
    document.getElementById(`tlf-tab-${s}`)?.classList.toggle('active', s === src);
  });

  const cats = src === 'ct' ? TLF_CT_CATS : TLF_ST_CATS;
  const grid = document.getElementById('tlf-cat-grid');
  grid.innerHTML = cats.map(c =>
    `<button class="tlf-cat-btn${_tlfCatId === c.id && _tlfSource === src ? ' active' : ''}"
      onclick="_tlfSelectCat('${c.id}',this)">${c.label}</button>`
  ).join('');

  const hint = src === 'st'
    ? '⚠ Nécessite proxy local + credentials Space-Track'
    : 'Sélectionnez une catégorie';
  document.getElementById('tlf-status').textContent = hint;
}

function _tlfSelectCat(id, btn) {
  _tlfCatId = id;
  document.querySelectorAll('.tlf-cat-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const cats = _tlfSource === 'ct' ? TLF_CT_CATS : TLF_ST_CATS;
  const cat  = cats.find(c => c.id === id);
  if (cat) document.getElementById('tlf-status').textContent = `Catégorie : ${cat.label}`;
}

// ── Fetch ─────────────────────────────────────────────────────
async function _tlfFetch() {
  if (!_tlfCatId) {
    document.getElementById('tlf-status').textContent = '⚠ Sélectionnez une catégorie';
    return;
  }
  const btn = document.getElementById('tlf-fetch-btn');
  btn.disabled = true;
  try {
    let raw = _tlfSource === 'ct' ? await _tlfFetchCT(_tlfCatId)
            : _tlfSource === 'st' ? await _tlfFetchST(_tlfCatId)
            : '';
    if (!raw) { document.getElementById('tlf-status').textContent = '⚠ Aucune donnée reçue'; return; }

    _tlfCatalog = _tlfParseTLE(raw);
    _tlfSelected.clear();
    document.getElementById('tlf-chk-all').checked = false;
    document.getElementById('tlf-status').textContent = `✓ ${_tlfCatalog.length} satellites`;
    _tlfRenderTable();

    // Auto-save (silent)
    if (_fsHandle) {
      _tlfSaveToFS(raw, _tlfCatId, _tlfSource).then(saved => {
        if (saved) { _showActionToast('💾 TLEs sauvegardés'); _tlfScanCache(); }
      }).catch(() => {});
    }
  } catch(e) {
    document.getElementById('tlf-status').textContent = `⚠ ${e.message}`;
  } finally { btn.disabled = false; }
}

// ── CelesTrak fetch ───────────────────────────────────────────
async function _tlfFetchCT(catId) {
  const cat   = TLF_CT_CATS.find(c => c.id === catId);
  if (!cat) return '';
  const proxy = _credsGet('spacetrack_proxy') || 'http://localhost:5001';
  const base  = `https://celestrak.org/satcat/tle.php?GROUP=${cat.group}&FORMAT=TLE`;

  const sources = [
    { label: 'CelesTrak direct',  url: base },
    { label: 'proxy local CT',    url: `${proxy}/ct/${cat.group}` },
    { label: 'corsproxy.io',      url: `https://corsproxy.io/?url=${encodeURIComponent(base)}` },
    { label: 'codetabs',          url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(base)}` },
  ];

  for (const src of sources) {
    document.getElementById('tlf-status').textContent = `⏳ ${src.label}…`;
    try {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 30000);
      const r = await fetch(src.url, { signal: ctrl.signal });
      if (!r.ok) continue;
      const text = await r.text();
      if (text && text.length > 50 && /^1 \d{5}/m.test(text)) return text;
    } catch(_) {}
  }
  return '';
}

// ── Space-Track fetch ─────────────────────────────────────────
async function _tlfFetchST(catId) {
  const cat   = TLF_ST_CATS.find(c => c.id === catId);
  if (!cat) return '';
  const proxy = _credsGet('spacetrack_proxy') || 'http://localhost:5001';
  const creds = _credsGet('spacetrack');

  if (!creds?.user || !creds?.pass) {
    document.getElementById('tlf-status').textContent = '⚠ Credentials Space-Track manquants → 🔑 API Keys';
    return '';
  }

  // 1) Login
  document.getElementById('tlf-status').textContent = '⏳ Authentification Space-Track…';
  const loginR = await fetch(`${proxy}/ajaxauth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `identity=${encodeURIComponent(creds.user)}&password=${encodeURIComponent(creds.pass)}`,
  });
  if (!loginR.ok) {
    document.getElementById('tlf-status').textContent = `⚠ Login échoué (${loginR.status})`;
    return '';
  }
  const loginBody = await loginR.text();
  if (loginBody.includes('"Login":""') || loginBody.includes('"error"')) {
    document.getElementById('tlf-status').textContent = '⚠ Credentials invalides';
    return '';
  }

  // 2) Fetch TLEs
  document.getElementById('tlf-status').textContent = `⏳ Chargement depuis Space-Track…`;
  const dataR = await fetch(`${proxy}/basicspacedata/query/class/gp/${cat.query}`);
  if (!dataR.ok) {
    document.getElementById('tlf-status').textContent = `⚠ Erreur ${dataR.status}`;
    return '';
  }
  const text = await dataR.text();
  if (!text || text.length < 50) {
    document.getElementById('tlf-status').textContent = '⚠ Réponse vide';
    return '';
  }
  return text;
}

// ── TLE Parser ────────────────────────────────────────────────
function _tlfParseTLE(raw) {
  const lines = raw.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const results = [];
  let i = 0;
  while (i < lines.length) {
    const a = lines[i], b = lines[i+1], c = lines[i+2];
    let name, l1, l2;
    if (b && c && b.startsWith('1 ') && c.startsWith('2 ') && !a.startsWith('1 ')) {
      // 3-line: name + L1 + L2
      name = a; l1 = b; l2 = c; i += 3;
    } else if (a && b && a.startsWith('1 ') && b.startsWith('2 ')) {
      // 2-line: L1 + L2 only
      name = `NORAD ${a.substring(2,7).trim()}`; l1 = a; l2 = b; i += 2;
    } else { i++; continue; }

    try {
      const norad = parseInt(l2.substring(2, 7));
      const inc   = parseFloat(l2.substring(8, 16));
      const n     = parseFloat(l2.substring(52, 63));
      const T     = 86400 / n;
      const a_km  = Math.cbrt(398600.4418 * Math.pow(T / (2 * Math.PI), 2));
      const alt   = Math.round(a_km - 6378);
      const cls   = alt < 2000 ? 'LEO' : alt < 20000 ? 'MEO' : alt < 42164 ? 'GEO' : 'HEO';
      results.push({ name, line1: l1, line2: l2, norad, inc: inc.toFixed(1), alt, cls });
    } catch(_) { /* skip malformed */ }
  }
  return results;
}

// ── Table rendering ───────────────────────────────────────────
function _tlfRenderTable() {
  const tbody = document.getElementById('tlf-tbody');
  const MAX_DISPLAY = 3000;
  tbody.innerHTML = _tlfCatalog.slice(0, MAX_DISPLAY).map(s => {
    const sel  = _tlfSelected.has(s.norad);
    const clsC = { LEO: '#44ddaa', MEO: '#4488ff', GEO: '#ffaa44', HEO: '#ff6688' }[s.cls] || '#888';
    return `<tr class="${sel ? 'tlf-sel' : ''}" onclick="_tlfToggleRow(${s.norad},this)">
      <td><input type="checkbox" ${sel ? 'checked' : ''} onclick="event.stopPropagation();_tlfToggleRow(${s.norad},this.closest('tr'))"></td>
      <td class="tlf-name">${s.name}</td>
      <td style="color:#7799bb">${s.norad}</td>
      <td style="color:#ff8899">${s.inc}°</td>
      <td style="color:#44ddaa">${s.alt} km</td>
      <td style="color:${clsC}">${s.cls}</td>
    </tr>`;
  }).join('');
  _tlfUpdateSelCount();
}

function _tlfToggleRow(norad, row) {
  if (_tlfSelected.has(norad)) {
    _tlfSelected.delete(norad); row.classList.remove('tlf-sel');
    const c = row.querySelector('input'); if (c) c.checked = false;
  } else {
    _tlfSelected.add(norad); row.classList.add('tlf-sel');
    const c = row.querySelector('input'); if (c) c.checked = true;
  }
  _tlfUpdateSelCount();
}

function _tlfToggleAll(checked) {
  _tlfSelected.clear();
  if (checked) _tlfCatalog.forEach(s => _tlfSelected.add(s.norad));
  _tlfRenderTable();
}
function _tlfSelectAll()   { document.getElementById('tlf-chk-all').checked = true;  _tlfToggleAll(true); }
function _tlfDeselectAll() { document.getElementById('tlf-chk-all').checked = false; _tlfToggleAll(false); }
function _tlfUpdateSelCount() {
  document.getElementById('tlf-sel-count').textContent =
    `${_tlfSelected.size} / ${_tlfCatalog.length} sélectionné(s)`;
}

// ── Load into 3D view ─────────────────────────────────────────
function _tlfLoadSelected() {
  const norads = [..._tlfSelected];
  if (!norads.length) { _showActionToast('⚠ Aucun satellite sélectionné'); return; }
  const sat = _tlfCatalog.find(s => s.norad === norads[0]);
  if (!sat) return;
  const ta = document.getElementById('tle-textarea') || document.getElementById('tle-input');
  if (!ta) return;
  ta.value = `${sat.name}\n${sat.line1}\n${sat.line2}`;
  applyTLEFromModal();
  closeTLEFetchModal();
  _showActionToast(`🛰 ${sat.name} chargé`);
}

// ── Save to TLE/{DD-MM-YYYY}/{catId}.tle ──────────────────────
async function _tlfSaveToFS(rawTLE, catId, source) {
  if (!_fsHandle) return false;
  try {
    const tleRootDir = await _fsHandle.getDirectoryHandle('TLE', { create: true });
    const d   = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateStr = `${pad(d.getDate())}-${pad(d.getMonth()+1)}-${d.getFullYear()}`;
    const dateDir = await tleRootDir.getDirectoryHandle(dateStr, { create: true });

    const fh = await dateDir.getFileHandle(`${catId}.tle`, { create: true });
    const wr = await fh.createWritable();
    const header = `# ORBITAL TLE Export\n# Date     : ${dateStr}\n# Catégorie: ${catId}\n# Source   : ${source === 'ct' ? 'CelesTrak' : source === 'st' ? 'Space-Track' : 'SpaceBook'}\n# Heure    : ${new Date().toISOString()}\n# Satellites: ${_tlfCatalog.length}\n#\n`;
    await wr.write(header + rawTLE);
    await wr.close();
    return true;
  } catch(e) { console.warn('[TLF] Save failed:', e); return false; }
}

// Manual save button (saves selected or all)
async function _tlfSave() {
  if (!_fsHandle) {
    _showActionToast('⚠ Sélectionnez un dossier ORBITAL via 📁');
    return;
  }
  if (!_tlfCatalog.length) { _showActionToast('⚠ Téléchargez des TLEs d\'abord'); return; }

  const toSave = _tlfSelected.size > 0
    ? _tlfCatalog.filter(s => _tlfSelected.has(s.norad))
    : _tlfCatalog;

  const raw   = toSave.map(s => `${s.name}\n${s.line1}\n${s.line2}`).join('\n') + '\n';
  const saved = await _tlfSaveToFS(raw, _tlfCatId || 'selection', _tlfSource);
  if (saved) { _showActionToast(`💾 ${toSave.length} TLEs sauvegardés`); _tlfScanCache(); }
  else       { _showActionToast('⚠ Erreur de sauvegarde'); }
}

// ── Scan & display cache ──────────────────────────────────────
async function _tlfScanCache() {
  _tlfSyncFolderBtn();
  const listEl = document.getElementById('tlf-cache-list');
  if (!listEl) return;

  if (!_fsHandle) {
    listEl.innerHTML = '<span style="color:#334455;font-size:10px;">📁 Dossier non configuré</span>';
    return;
  }

  try {
    const tleRoot = await _fsHandle.getDirectoryHandle('TLE', { create: false });
    const entries = [];
    for await (const [dname, dh] of tleRoot.entries()) {
      if (dh.kind !== 'directory' || !/^\d{2}-\d{2}-\d{4}$/.test(dname)) continue;
      const files = [];
      for await (const [fname] of dh.entries()) {
        if (fname.endsWith('.tle')) files.push(fname.replace('.tle',''));
      }
      if (files.length) entries.push({ date: dname, files: files.sort() });
    }
    // Sort newest first (DD-MM-YYYY)
    entries.sort((a,b) => {
      const [ad,am,ay] = a.date.split('-'); const [bd,bm,by] = b.date.split('-');
      return `${by}${bm}${bd}`.localeCompare(`${ay}${am}${ad}`);
    });

    if (!entries.length) {
      listEl.innerHTML = '<span style="color:#334455;font-size:10px;">Aucun TLE sauvegardé</span>';
      return;
    }

    listEl.innerHTML = entries.map(e =>
      `<div class="tlf-cache-entry">
        <div class="tlf-cache-date">📅 ${e.date}</div>
        <div class="tlf-cache-files">${e.files.map(f =>
          `<button class="tlf-cache-file-btn" onclick="_tlfLoadFromCache('${e.date}','${f}')" title="${f}.tle du ${e.date}">${f}</button>`
        ).join('')}</div>
      </div>`
    ).join('');
  } catch(_) {
    listEl.innerHTML = '<span style="color:#334455;font-size:10px;">Dossier TLE introuvable</span>';
  }
}

async function _tlfLoadFromCache(date, catId) {
  if (!_fsHandle) return;
  try {
    const tleRoot = await _fsHandle.getDirectoryHandle('TLE',  { create: false });
    const dateDir = await tleRoot.getDirectoryHandle(date,     { create: false });
    const fh      = await dateDir.getFileHandle(`${catId}.tle`, { create: false });
    const raw     = await (await fh.getFile()).text();

    _tlfCatalog  = _tlfParseTLE(raw);
    _tlfSelected.clear();
    _tlfCatId    = catId;
    document.getElementById('tlf-chk-all').checked = false;
    document.getElementById('tlf-status').textContent = `✓ ${_tlfCatalog.length} satellites — ${catId} (${date})`;
    _tlfRenderTable();
    _showActionToast(`📁 ${catId}.tle chargé (${date})`);
  } catch(e) {
    _showActionToast(`⚠ Lecture impossible: ${e.message}`);
  }
}

// ============= INIT =============
_parseShareURL();                        // apply URL params if present
_fsInit().then(() => _fsSyncFolderBtn()); // restore FS handle if previously granted
earthRotEpoch = _computeGAST_rad(simEpochMs); // GAST at simulation start
buildOrbit();
updateDisplayValues();
updateSliders();
animate();

// Online/offline: upgrade or notify when connectivity changes
window.addEventListener('online', () => {
  if (realisticEarth && !_cdnEarthActive) {
    _showActionToast('🌐 Back online — loading real Earth textures…');
    _earthLoadCDN();
  } else {
    _showActionToast('🌐 Online');
  }
});
window.addEventListener('offline', () => {
  _showActionToast('📡 Offline — Earth textures preserved');
});


// Resize
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ══════════════════════════════════════════════════════════════════════
// TLE LIBRARY — browse all local TLE sources, search, load into 3D view
// ══════════════════════════════════════════════════════════════════════

const TLELIB_SOURCES = [
  { key: 'ST',   label: 'SpaceTrack',         file: 'TEMP_SpaceTrack_latest_TLE_for_all.txt',                   color: '#4da6ff', folder: 'SpaceTrack' },
  { key: 'CT',   label: 'CelesTrak Supp.',    file: 'TEMP_CelestrakSupplemental_latest_TLE_for_all.txt',        color: '#66ff88', folder: 'CelestrakSupplemental' },
  { key: 'CTS',  label: 'CelesTrak Stable',   file: 'TEMP_CelestrakSupplementalStable_latest_TLE_for_all.txt',  color: '#aaffcc', folder: 'CelestrakSupplementalStable' },
  { key: 'AIUB', label: 'AIUB',               file: 'TEMP_AIUB_latest_TLE_for_all.txt',                         color: '#ffdd55', folder: 'AIUB' },
  { key: 'SPB',  label: 'SpaceBook',          file: 'TEMP_SpaceBook_latest_TLE_for_all.txt',                    color: '#ff9944', folder: 'SpaceBook' },
  { key: 'MC',   label: 'MacCant',            file: 'TEMP_MacCant_latest_TLE_for_all.txt',                      color: '#ff6677', folder: 'MacCant' },
  { key: 'HS',   label: 'HamSat',             file: 'TEMP_HamSat_latest_TLE_for_all.txt',                       color: '#cc88ff', folder: 'HamSat' },
  { key: 'TEMP', label: 'Temp',               file: 'TEMP_Temp_latest_TLE_for_all.txt',                         color: '#88ccff', folder: 'Temp' },
];

let _tlelibOpen = false;
let _tlelibIndex = new Map();       // norad_str → { name, norad, sources: Set, entries: {srcKey:{l0,l1,l2,epoch}} }
let _tlelibSrcStatus = {};          // srcKey → 'idle'|'loading'|'loaded'|'error'
let _tlelibEnabledSrc = new Set(TLELIB_SOURCES.map(s => s.key));
let _tlelibResults = [];            // filtered entries for display
let _tlelibQuery = '';
let _tlelibSelectedNorad = null;
let _tlelibSelectedSrc = null;      // which source is shown in detail panel
let _tlelibSelectedHistEntry = null;
let _tlelibScrollTop = 0;
const _TLELIB_ROW_H = 42;
let _tlelibSearchTimer = null;

TLELIB_SOURCES.forEach(s => { _tlelibSrcStatus[s.key] = 'idle'; });

// ── Open / Close ──────────────────────────────────────────────────────
async function openTLELibrary() {
  document.getElementById('tlelib-overlay').classList.add('visible');
  _tlelibOpen = true;
  // Re-request file permission using current user gesture before any async work
  await _fsReactivate();
  _tlelibBuildSrcBar();
  if (_fsHandle) {
    _tlelibLoadCatalog().then(() => _tlelibLoadAllSources());
  } else {
    // Show inline access button — do NOT auto-trigger folder picker (requires user gesture)
    const sb = document.getElementById('tlelib-status-bar');
    if (sb) sb.innerHTML =
      '📁 Accès au dossier requis — '
      + '<button onclick="_tlelibGrantAccess()" style="'
      + 'background:rgba(255,200,50,0.18);border:1px solid rgba(255,200,50,0.4);'
      + 'color:#ddbb44;border-radius:5px;padding:3px 10px;cursor:pointer;font-size:11px;font-weight:600;margin-left:4px;'
      + '">📂 Sélectionner le dossier ORBITAL</button>';
  }
}

function _tlelibGrantAccess() {
  _fsPickFolder()
    .then(ok => { if (ok || _fsHandle) _tlelibLoadCatalog().then(() => _tlelibLoadAllSources()); })
    .catch(() => {});
}

function closeTLELibrary() {
  document.getElementById('tlelib-overlay').classList.remove('visible');
  _tlelibOpen = false;
}

// ── Source toggle bar ─────────────────────────────────────────────────
function _tlelibBuildSrcBar() {
  const bar = document.getElementById('tlelib-src-bar');
  if (!bar) return;
  bar.innerHTML = TLELIB_SOURCES.map(s => {
    const en = _tlelibEnabledSrc.has(s.key);
    const st = _tlelibSrcStatus[s.key];
    const badge = st === 'loaded'
      ? ` <small style="opacity:0.65">(${[..._tlelibIndex.values()].filter(e=>e.sources.has(s.key)).length.toLocaleString()})</small>`
      : st === 'loading' ? ' <small>⏳</small>'
      : st === 'error' ? ' <small style="color:#ff6677">✗</small>' : '';
    const col = s.color;
    const style = en ? `background:${col}20;border-color:${col}55;color:${col};` : '';
    return `<button class="tlelib-src-toggle${en?' active':''}" style="${style}" onclick="_tlelibToggleSrc('${s.key}')" id="tlelib-srcbtn-${s.key}">${s.label}${badge}</button>`;
  }).join('');
}

function _tlelibToggleSrc(key) {
  if (_tlelibEnabledSrc.has(key)) {
    _tlelibEnabledSrc.delete(key);
  } else {
    _tlelibEnabledSrc.add(key);
    if (_tlelibSrcStatus[key] === 'idle') _tlelibLoadSource(key);
  }
  _tlelibBuildSrcBar();
  _tlelibSearch();
}

// ── File loading ──────────────────────────────────────────────────────
function _tlelibLoadAllSources() {
  for (const s of TLELIB_SOURCES) {
    if (_tlelibSrcStatus[s.key] === 'idle' && _tlelibEnabledSrc.has(s.key)) {
      _tlelibLoadSource(s.key);
    }
  }
  // Also scan for any TLE files not in the hardcoded source list
  _tlelibScanFolderFiles();
}

async function _tlelibScanFolderFiles() {
  if (!_fsHandle) return;
  const tleDir = await _getTLEDir();
  if (!tleDir) return;

  const TLE_EXTS   = ['.tle', '.txt', '.3le', '.dat'];
  const SCAN_COLORS = ['#aaaaff','#ffaa66','#66ffaa','#ff88bb','#66ccff','#ffee55','#bb88ff','#55ffdd','#ffbb88','#88ffaa'];
  // Map known directory names to existing source keys (for TLE history compatibility)
  const DIR_TO_KEY = {};
  for (const s of TLELIB_SOURCES) { if (s.folder) DIR_TO_KEY[s.folder.toLowerCase()] = s.key; }
  let colorIdx = TLELIB_SOURCES.filter(s => s._dynamic).length;
  let totalStubs = 0;

  // ── 1. Root extra files: load by content (small per-sat TEMP files) ──
  const knownFiles = new Set(TLELIB_SOURCES.filter(s => !s._dynamic && s.file).map(s => s.file.toLowerCase()));
  const rootFiles = [];
  for await (const [fname, entry] of tleDir.entries()) {
    if (entry.kind !== 'file') continue;
    const low = fname.toLowerCase();
    if (TLE_EXTS.some(e => low.endsWith(e)) && !knownFiles.has(low))
      rootFiles.push({ fname, entry });
  }
  if (rootFiles.length) {
    const key = 'SCAN_ROOT';
    if (!TLELIB_SOURCES.find(s => s.key === key)) {
      TLELIB_SOURCES.push({ key, label: '📄 Autres fichiers', file: '', color: SCAN_COLORS[colorIdx++ % SCAN_COLORS.length], folder: '', _dynamic: true });
      _tlelibEnabledSrc.add(key);
    }
    _tlelibSrcStatus[key] = 'loading';
    _tlelibBuildSrcBar();
    for (const { fname, entry } of rootFiles) {
      try { await _tlelibParseText(key, await (await entry.getFile()).text()); } catch(_) {}
      await new Promise(r => setTimeout(r, 0));
    }
    _tlelibSrcStatus[key] = 'loaded';
    _tlelibBuildSrcBar();
    _tlelibSearch();
    _tlelibSetStatus(`📄 ${rootFiles.length} fichier(s) racine indexé(s)…`);
  }

  // ── 2. Subdirectories: fast filename-only indexing (no file reads) ──
  // Each file is named NNNNN_<Source>_TLE_COMPILED.txt etc.
  // We index NORAD → source without reading the file. Content loaded on demand.
  const subDirs = [];
  for await (const [dname, dentry] of tleDir.entries()) {
    if (dentry.kind === 'directory') subDirs.push({ dname, dentry });
  }

  // Register all subdir sources as 'loading' upfront → one bar rebuild
  for (const { dname } of subDirs) {
    const existKey = DIR_TO_KEY[dname.toLowerCase()];
    const key = existKey || ('SCAN_' + dname.toUpperCase().replace(/[^A-Z0-9]/g, '_'));
    if (!TLELIB_SOURCES.find(s => s.key === key)) {
      TLELIB_SOURCES.push({ key, label: dname, file: '', color: SCAN_COLORS[colorIdx++ % SCAN_COLORS.length], folder: dname, _dynamic: true });
      _tlelibEnabledSrc.add(key);
    }
    if (_tlelibSrcStatus[key] !== 'loaded') _tlelibSrcStatus[key] = 'loading';
  }
  _tlelibBuildSrcBar();

  // Scan filenames recursively, creating stub index entries
  const scanDir = async (dirH, srcKey) => {
    for await (const [fname, fentry] of dirH.entries()) {
      if (fentry.kind === 'directory') { await scanDir(fentry, srcKey); continue; }
      const low = fname.toLowerCase();
      if (!TLE_EXTS.some(e => low.endsWith(e))) continue;
      // NORAD is the leading digit sequence in the filename (zero-padded 5 chars)
      const m = fname.match(/^(\d+)/);
      if (!m) continue;
      const noradRaw  = m[1];
      const noradTrim = noradRaw.replace(/^0+/, '') || noradRaw; // stripped for catalog lookup
      const noradKey  = noradRaw; // keep zero-padded for _tlelibIndex key consistency
      // Resolve name from catalog (already loaded)
      const catName = _tlelibLookupName(noradTrim, '') || _tlelibLookupName(noradRaw, '');
      const name    = catName || `Object ${noradRaw}`;
      if (!_tlelibIndex.has(noradKey)) {
        _tlelibIndex.set(noradKey, { name, norad: noradKey, cospar: '', sources: new Set(), entries: {} });
      }
      const sat = _tlelibIndex.get(noradKey);
      if (catName && (!sat.name || sat.name.startsWith('Object '))) sat.name = catName;
      sat.sources.add(srcKey);
      // entries[srcKey] stays empty → loaded on demand by _tlelibLoadHistory()
      totalStubs++;
    }
  };

  let done = 0;
  for (const { dname, dentry } of subDirs) {
    const existKey = DIR_TO_KEY[dname.toLowerCase()];
    const key = existKey || ('SCAN_' + dname.toUpperCase().replace(/[^A-Z0-9]/g, '_'));
    if (_tlelibSrcStatus[key] === 'loaded') { done++; continue; }
    _tlelibSetStatus(`⏳ Indexation ${dname} (${done + 1}/${subDirs.length})…`);
    await scanDir(dentry, key);
    _tlelibSrcStatus[key] = 'loaded';
    done++;
    _tlelibBuildSrcBar();
    _tlelibSearch();
    await new Promise(r => setTimeout(r, 0));
  }

  const total = _tlelibIndex.size;
  const srcs  = TLELIB_SOURCES.filter(s => _tlelibSrcStatus[s.key] === 'loaded').length;
  _tlelibSetStatus(`${total.toLocaleString()} satellites indexés — ${srcs} sources`);
}

// Returns the TLE root directory handle, works whether user selected
// the ORBITAL root (contains TLE/ subfolder) or TLE/ directly.
async function _getTLEDir() {
  if (!_fsHandle) return null;
  try { return await _fsHandle.getDirectoryHandle('TLE', { create: false }); }
  catch(_) { return _fsHandle; }
}

async function _tlelibLoadSource(key) {
  if (!_fsHandle) return;
  if (_tlelibSrcStatus[key] === 'loading' || _tlelibSrcStatus[key] === 'loaded') return;
  _tlelibSrcStatus[key] = 'loading';
  _tlelibBuildSrcBar();
  try {
    const tleDir = await _getTLEDir();
    const srcCfg = TLELIB_SOURCES.find(s => s.key === key);
    const fh = await tleDir.getFileHandle(srcCfg.file, { create: false });
    const text = await (await fh.getFile()).text();
    await _tlelibParseText(key, text);
    _tlelibSrcStatus[key] = 'loaded';
  } catch(e) {
    _tlelibSrcStatus[key] = 'error';
    console.warn(`TLE Library: failed to load source ${key}:`, e.message || e);
  }
  _tlelibBuildSrcBar();
  _tlelibSearch();
}

async function _tlelibParseText(key, text) {
  const lines = text.split('\n');
  let i = 0, parsed = 0;
  while (i < lines.length - 1) {
    const l0 = lines[i].trim();
    const l1 = lines[i+1]?.trim() || '';
    const l2 = lines[i+2]?.trim() || '';
    if (l1.startsWith('1 ') && l2.startsWith('2 ')) {
      const norad      = l1.substring(2, 7).trim();
      const cosparRaw  = l1.substring(9, 17).trim();   // e.g. "24043AQ" or "65032A "
      const cospar     = _tlelibCosparFull(cosparRaw);  // e.g. "2024-043AQ"
      const epoch      = _tlelibParseEpoch(l1);
      // Resolve name: catalog → cospar → fallback OBJECT/TBA check
      const catalogName = _tlelibLookupName(norad, cospar);
      let name;
      if (catalogName) {
        name = catalogName;
      } else {
        const raw = l0.startsWith('0 ') ? l0.substring(2).trim() : l0.trim();
        // Use raw name only if it's meaningful (not blank/OBJECT/TBA)
        name = (raw && !raw.startsWith('OBJECT') && !raw.startsWith('TBA') && raw !== '') ? raw : (cospar || norad);
      }
      const key_norad = norad || cospar;
      if (!_tlelibIndex.has(key_norad)) {
        _tlelibIndex.set(key_norad, { name, norad: key_norad, cospar, sources: new Set(), entries: {} });
      }
      const sat = _tlelibIndex.get(key_norad);
      // Update name if catalog gives a better one
      if (catalogName && (!sat.name || sat.name === sat.norad || sat.name === sat.cospar ||
          sat.name.startsWith('OBJECT') || sat.name.startsWith('TBA'))) {
        sat.name = catalogName;
      }
      // Store cospar if not set
      if (!sat.cospar && cospar) sat.cospar = cospar;
      sat.sources.add(key);
      sat.entries[key] = { l0: name, l1, l2, epoch, cospar };
      parsed++;
      i += 3;
    } else {
      i++;
    }
    if (parsed % 3000 === 0 && parsed > 0) {
      _tlelibSetStatus(`Chargement ${key}… ${parsed.toLocaleString()} TLE`);
      await new Promise(r => setTimeout(r, 0));
    }
  }
}

function _tlelibParseEpoch(l1) {
  try {
    const ys  = l1.substring(18, 20).trim();
    const doy = parseFloat(l1.substring(20, 32));
    const yr  = parseInt(ys) >= 57 ? 1900 + parseInt(ys) : 2000 + parseInt(ys);
    const d   = new Date(yr, 0, 1);
    d.setDate(d.getDate() + Math.floor(doy) - 1);
    const frac = doy - Math.floor(doy);
    d.setMilliseconds(frac * 86400000);
    return d.toISOString().substring(0, 10);
  } catch(_) { return '—'; }
}

function _tlelibSetStatus(msg, warn=false) {
  const el = document.getElementById('tlelib-status-bar');
  if (el) { el.textContent = msg; el.style.color = warn ? '#ff8844' : '#4466aa'; }
}

// ── Search + filter ───────────────────────────────────────────────────
function _tlelibSearchInput(val) {
  _tlelibQuery = val;
  clearTimeout(_tlelibSearchTimer);
  _tlelibSearchTimer = setTimeout(_tlelibSearch, 130);
}

function _tlelibSearch() {
  const q = _tlelibQuery.trim().toUpperCase();
  _tlelibResults = [];
  for (const sat of _tlelibIndex.values()) {
    let hasEnabled = false;
    for (const src of sat.sources) { if (_tlelibEnabledSrc.has(src)) { hasEnabled = true; break; } }
    if (!hasEnabled) continue;
    if (q && !sat.name.toUpperCase().includes(q) && !sat.norad.includes(q) &&
        !(sat.cospar && sat.cospar.toUpperCase().includes(q))) continue;
    _tlelibResults.push(sat);
  }
  _tlelibResults.sort((a, b) => {
    const aN = /^\d+$/.test(a.norad), bN = /^\d+$/.test(b.norad);
    if (aN !== bN) return aN ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
  const cnt = document.getElementById('tlelib-result-count');
  if (cnt) cnt.textContent = `${_tlelibResults.length.toLocaleString()} résultats`;
  _tlelibScrollTop = 0;
  const wrap = document.getElementById('tlelib-list-wrap');
  if (wrap) wrap.scrollTop = 0;
  _tlelibRenderList();
  const loadedN = TLELIB_SOURCES.filter(s => _tlelibSrcStatus[s.key] === 'loaded').length;
  const loadingN = TLELIB_SOURCES.filter(s => _tlelibSrcStatus[s.key] === 'loading').length;
  if (loadingN > 0) {
    _tlelibSetStatus(`Chargement en cours… ${_tlelibIndex.size.toLocaleString()} satellites indexés`);
  } else if (loadedN > 0) {
    _tlelibSetStatus(`${_tlelibIndex.size.toLocaleString()} satellites indexés (${loadedN}/${TLELIB_SOURCES.length} sources)`);
  }
}

// ── Virtual-scroll list ───────────────────────────────────────────────
function _tlelibOnScroll() {
  const wrap = document.getElementById('tlelib-list-wrap');
  if (wrap) { _tlelibScrollTop = wrap.scrollTop; _tlelibRenderList(); }
}

function _tlelibRenderList() {
  const wrap   = document.getElementById('tlelib-list-wrap');
  const spacer = document.getElementById('tlelib-list-spacer');
  const inner  = document.getElementById('tlelib-list-inner');
  if (!wrap || !spacer || !inner) return;
  const total  = _tlelibResults.length;
  spacer.style.height = (total * _TLELIB_ROW_H) + 'px';
  const viewH  = wrap.clientHeight || 600;
  const first  = Math.max(0, Math.floor(_tlelibScrollTop / _TLELIB_ROW_H) - 3);
  const last   = Math.min(total - 1, Math.ceil((_tlelibScrollTop + viewH) / _TLELIB_ROW_H) + 3);
  inner.style.top = (first * _TLELIB_ROW_H) + 'px';
  let html = '';
  for (let i = first; i <= last; i++) {
    const sat = _tlelibResults[i];
    const sel = sat.norad === _tlelibSelectedNorad ? ' selected' : '';
    const noradEsc = sat.norad.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
    const dots = [...sat.sources]
      .filter(k => _tlelibEnabledSrc.has(k))
      .map(k => { const s = TLELIB_SOURCES.find(x=>x.key===k); return `<div class="tlelib-src-dot" style="background:${s?.color||'#888'}" title="${s?.label||k}"></div>`; })
      .join('');
    const cosparDisp = sat.cospar || '—';
    html += `<div class="tlelib-row${sel}" onclick="_tlelibSelectSat('${noradEsc}')">` +
      `<span class="tlelib-row-norad">${sat.norad}</span>` +
      `<span class="tlelib-row-info"><span class="tlelib-row-name">${sat.name}</span><span class="tlelib-row-cospar">${cosparDisp}</span></span>` +
      `<span class="tlelib-row-srcs">${dots}</span>` +
      `</div>`;
  }
  inner.innerHTML = html;
}

// ── Satellite detail panel ────────────────────────────────────────────
async function _tlelibSelectSat(norad) {
  _tlelibSelectedNorad = norad;
  _tlelibSelectedHistEntry = null;
  _tlelibRenderList();
  const sat = _tlelibIndex.get(norad);
  if (!sat) return;
  document.getElementById('tlelib-detail-empty').style.display = 'none';
  document.getElementById('tlelib-detail-panel').style.display = 'block';
  document.getElementById('tlelib-det-name').textContent = sat.name;
  const cosparStr = sat.cospar || '—';
  document.getElementById('tlelib-det-norad').textContent = `NORAD: ${norad}   |   COSPAR: ${cosparStr}`;
  document.getElementById('tlelib-apply-status').textContent = '';
  // Pick default source (prefer ST, then CT, then first available)
  const preferOrder = ['ST','CT','CTS','AIUB','SPB','MC','HS','TEMP'];
  if (!_tlelibSelectedSrc || !sat.sources.has(_tlelibSelectedSrc)) {
    _tlelibSelectedSrc = preferOrder.find(k => sat.sources.has(k)) || [...sat.sources][0];
  }
  // Render source buttons
  document.getElementById('tlelib-det-src-btns').innerHTML = TLELIB_SOURCES
    .filter(s => sat.sources.has(s.key))
    .map(s => {
      const a = s.key === _tlelibSelectedSrc ? ' active' : '';
      const col = s.color;
      const style = a ? `border-color:${col};color:${col};background:${col}18;` : '';
      return `<button class="tlelib-src-btn${a}" style="${style}" onclick="_tlelibSetDetSrc('${norad.replace(/'/g,"\\'")}','${s.key}')">${s.label}</button>`;
    }).join('');
  // Show current TLE preview
  _tlelibShowTLEPreview(sat, _tlelibSelectedSrc);
  // Load history asynchronously
  await _tlelibLoadHistory(norad, _tlelibSelectedSrc);
}

function _tlelibSetDetSrc(norad, srcKey) {
  _tlelibSelectedSrc = srcKey;
  _tlelibSelectedHistEntry = null;
  _tlelibSelectSat(norad);
}

function _tlelibShowTLEPreview(sat, srcKey) {
  const e = sat.entries[srcKey];
  const el = document.getElementById('tlelib-tle-preview');
  if (!e) { el.textContent = '— Non disponible pour cette source —'; _tlelibShowDerived(null); return; }
  el.textContent = `0 ${e.l0}\n${e.l1}\n${e.l2}`;
  _tlelibShowDerived(e);
}

function _tlelibShowDerived(entry) {
  const cont = document.getElementById('tlelib-det-derived');
  if (!cont) return;
  if (!entry) { cont.innerHTML = ''; return; }
  try {
    // Parse orbital elements from L1/L2
    const l1 = entry.l1, l2 = entry.l2;
    const n_revday = parseFloat(l1.substring(52, 63));
    const n_rads   = n_revday * 2 * Math.PI / 86400;
    const a        = Math.cbrt(MU / (n_rads * n_rads));
    const e        = parseFloat('0.' + l2.substring(26, 33).trim());
    const inc      = parseFloat(l2.substring(8, 16));
    const raan     = parseFloat(l2.substring(17, 25));
    const omega    = parseFloat(l2.substring(34, 42));
    const T_min    = (2 * Math.PI * Math.sqrt(Math.pow(a,3) / MU) / 60).toFixed(1);
    const h_p      = (a * (1 - e) - R_EARTH).toFixed(0);
    const h_a      = (a * (1 + e) - R_EARTH).toFixed(0);
    const v_p      = Math.sqrt(MU * (1+e) / (a*(1-e))).toFixed(3);
    const v_a      = Math.sqrt(MU * (1-e) / (a*(1+e))).toFixed(3);
    const items = [
      ['Période T',         `${T_min} min`],
      ['Inclinaison i',     `${inc.toFixed(4)}°`],
      ['Alt. périgée h_p',  `${h_p} km`],
      ['RAAN Ω',            `${raan.toFixed(4)}°`],
      ['Alt. apogée h_a',   `${h_a} km`],
      ['Arg. périgée ω',    `${omega.toFixed(4)}°`],
      ['v périgée',         `${v_p} km/s`],
      ['Excentricité e',    e.toFixed(6)],
      ['v apogée',          `${v_a} km/s`],
      ['Semi-maj. a',       `${Math.round(a)} km`],
      ['Moy. mouvement',    `${n_revday.toFixed(8)} rev/j`],
      ['Époque',            entry.epoch],
    ];
    cont.innerHTML = items.map(([k,v]) =>
      `<div class="tlelib-det-kv"><span class="tlelib-det-k">${k}</span><span class="tlelib-det-v">${v}</span></div>`
    ).join('');
  } catch(_) { cont.innerHTML = '<span style="color:#4466aa;font-size:11px;">— erreur de calcul —</span>'; }
}

async function _tlelibLoadHistory(norad, srcKey) {
  const listEl = document.getElementById('tlelib-history-list');
  listEl.innerHTML = '<div class="tlelib-hist-empty">Chargement…</div>';
  listEl._entries = null;
  if (!_fsHandle) {
    listEl.innerHTML = '<div class="tlelib-hist-empty">— dossier non sélectionné —</div>';
    return;
  }
  const src = TLELIB_SOURCES.find(s => s.key === srcKey);
  if (!src || !src.folder) { listEl.innerHTML = '<div class="tlelib-hist-empty">—</div>'; return; }
  try {
    const tleDir  = await _getTLEDir();
    const srcDir  = await tleDir.getDirectoryHandle(src.folder, { create: false });
    const compDir = await srcDir.getDirectoryHandle('TLE_COMPILED', { create: false });
    // Filename uses zero-padded 5-digit NORAD
    const noradPad = norad.padStart(5, '0');
    const fname   = `${noradPad}_${src.folder}_TLE_COMPILED.txt`;
    const fh      = await compDir.getFileHandle(fname, { create: false });
    const text    = await (await fh.getFile()).text();
    const entries = _tlelibParseHistFile(text);
    // Auto-populate sat.entries with most recent TLE if currently empty (stub entry)
    const sat = _tlelibIndex.get(norad);
    if (sat && entries.length > 0 && !sat.entries[srcKey]) {
      sat.entries[srcKey] = entries[0]; // most recent first
      if (_tlelibSelectedNorad === norad && _tlelibSelectedSrc === srcKey)
        _tlelibShowTLEPreview(sat, srcKey);
    }
    _tlelibRenderHistory(entries);
  } catch(e) {
    listEl.innerHTML = '<div class="tlelib-hist-empty">— Aucun historique local —</div>';
  }
}

function _tlelibParseHistFile(text) {
  const lines   = text.split('\n');
  const entries = [];
  let i = 0;
  while (i < lines.length - 1) {
    const l0 = lines[i].trim(), l1 = lines[i+1]?.trim()||'', l2 = lines[i+2]?.trim()||'';
    if (l1.startsWith('1 ') && l2.startsWith('2 ')) {
      const norad     = l1.substring(2, 7).trim();
      const cosparRaw = l1.substring(9, 17).trim();
      const cospar    = _tlelibCosparFull(cosparRaw);
      const catalogN  = _tlelibLookupName(norad, cospar);
      const rawName   = l0.startsWith('0 ') ? l0.substring(2).trim() : l0.trim();
      const name      = catalogN || (rawName && !rawName.startsWith('OBJECT') && !rawName.startsWith('TBA') ? rawName : cospar || norad);
      entries.push({ l0: name, l1, l2, epoch: _tlelibParseEpoch(l1), cospar });
      i += 3;
    } else { i++; }
  }
  entries.sort((a, b) => b.epoch.localeCompare(a.epoch));
  return entries;
}

function _tlelibRenderHistory(entries) {
  const listEl = document.getElementById('tlelib-history-list');
  if (!entries.length) {
    listEl.innerHTML = '<div class="tlelib-hist-empty">— Aucune entrée —</div>';
    listEl._entries = null;
    return;
  }
  listEl._entries = entries;
  listEl.innerHTML = entries.map((e, idx) => {
    const epochRaw = e.l1.substring(18, 32).trim();
    return `<div class="tlelib-hist-row" onclick="_tlelibPickHistEntry(${idx})">
      <span class="tlelib-hist-date">${e.epoch}</span>
      <span class="tlelib-hist-epoch">${epochRaw}</span>
    </div>`;
  }).join('');
}

function _tlelibPickHistEntry(idx) {
  const listEl  = document.getElementById('tlelib-history-list');
  const entries = listEl._entries;
  if (!entries || !entries[idx]) return;
  _tlelibSelectedHistEntry = entries[idx];
  [...listEl.querySelectorAll('.tlelib-hist-row')].forEach((r, i) => r.classList.toggle('active', i === idx));
  const e = entries[idx];
  document.getElementById('tlelib-tle-preview').textContent = `${e.l0}\n${e.l1}\n${e.l2}\n\nÉpoque: ${e.epoch}`;
}

// ── Apply TLE to 3D view ──────────────────────────────────────────────
function _tlelibApplySat() {
  const norad = _tlelibSelectedNorad;
  if (!norad) return;
  let entry = _tlelibSelectedHistEntry;
  if (!entry) {
    const sat = _tlelibIndex.get(norad);
    entry = sat?.entries[_tlelibSelectedSrc];
  }
  if (!entry) { document.getElementById('tlelib-apply-status').textContent = '✗ Aucun TLE disponible.'; return; }
  _tlelibApplyEntry(entry);
}

function _tlelibApplyEntry(entry) {
  const tleStr = `0 ${entry.l0}\n${entry.l1}\n${entry.l2}`;
  const parsed = parseTLEFull(tleStr);
  if (!parsed) { document.getElementById('tlelib-apply-status').textContent = '✗ TLE invalide.'; return; }
  // Inject cospar from entry if parseTLEFull didn't get it
  if (!parsed.cospar && entry.cospar) parsed.cospar = entry.cospar;
  Object.assign(orbitalElements, { a: parsed.a, e: parsed.e, i: parsed.i, omega_big: parsed.omega_big, omega: parsed.omega, M0: parsed.M0 });
  currentTLEData = parsed;
  j2RaanOffset = 0;
  animTime = 0;
  trailCount = 0; _trailGeo.setDrawRange(0, 0);
  if (parsed.epochMs) {
    simEpochMs = parsed.epochMs;
    earthRotEpoch = _computeGAST_rad(simEpochMs);
  }
  if (parsed.line1 && parsed.line2) initSGP4(parsed.line1, parsed.line2);
  updateSliders();
  updateDisplayValues();
  setActivePreset('CUSTOM');
  buildOrbit();
  // Clear badge first (resets currentTLEData), then re-assign
  clearTLEBadge();
  currentTLEData = parsed;
  const badge = document.getElementById('tle-name-badge');
  if (badge) { badge.textContent = '🛰 ' + parsed.name; badge.classList.add('visible'); }
  saveTLEToHistory(parsed);
  updatePanelOrbitCard();
  document.getElementById('tlelib-apply-status').textContent = `✓ Chargé dans la vue 3D`;
  _showActionToast(`✓ ${parsed.name} chargé`);
  closeTLELibrary();
}

// ── Update All TLE (fetch from ST + CT, overwrite TEMP_ files) ────────
async function _tlelibUpdateAll() {
  const btn = document.getElementById('tlelib-update-btn');
  btn.disabled = true; btn.textContent = '⏳ Mise à jour…';
  _tlelibSetStatus('Mise à jour depuis SpaceTrack + CelesTrak…');
  let ok = 0, fail = 0;

  // ── SpaceTrack ──
  try {
    _tlelibSetStatus('SpaceTrack: connexion…');
    let stText = '';
    try {
      const r = await fetch('/basicspacedata/query/class/gp/orderby/EPOCH%20desc/limit/5000/format/tle', { credentials: 'include' });
      if (r.ok) stText = await r.text();
    } catch(_) {}
    if (stText.trim().length > 100) {
      await _tlelibWriteTemp('SpaceTrack', stText);
      // Reload source
      _tlelibSrcStatus['ST'] = 'idle';
      for (const sat of _tlelibIndex.values()) { sat.sources.delete('ST'); delete sat.entries['ST']; }
      await _tlelibLoadSource('ST');
      ok++;
      _tlelibSetStatus(`SpaceTrack ✓ — ${stText.split('\n').filter(l=>l.trim().startsWith('1 ')).length} TLE`);
    } else { fail++; _tlelibSetStatus('SpaceTrack ✗ (non connecté ?)'); }
  } catch(e) { fail++; console.warn('TLE update ST:', e); }

  // ── CelesTrak ──
  const CT_GROUPS = ['stations','visual','weather','gps-ops','galileo','glo-ops','iridium','starlink','oneweb'];
  let combined = '';
  _tlelibSetStatus('CelesTrak: téléchargement des groupes…');
  for (const grp of CT_GROUPS) {
    try {
      let txt = '';
      try { const r = await fetch(`/ct/${grp}`); if (r.ok) txt = await r.text(); } catch(_) {}
      if (!txt.trim()) {
        try {
          const r = await fetch(`https://celestrak.org/satcat/tle.php?GROUP=${grp}&FORMAT=TLE`);
          if (r.ok) txt = await r.text();
        } catch(_) {}
      }
      if (txt.trim().length > 30) combined += txt + '\n';
    } catch(_) {}
    await new Promise(r => setTimeout(r, 0));
  }
  if (combined.length > 100) {
    await _tlelibWriteTemp('CelestrakSupplemental', combined);
    _tlelibSrcStatus['CT'] = 'idle';
    for (const sat of _tlelibIndex.values()) { sat.sources.delete('CT'); delete sat.entries['CT']; }
    await _tlelibLoadSource('CT');
    ok++;
  } else { fail++; }

  btn.disabled = false; btn.textContent = '⬇ Update All TLE';
  _tlelibSetStatus(`Mise à jour terminée — ${ok} source(s) OK${fail ? `, ${fail} échec(s)` : ''}.`);
  _tlelibBuildSrcBar();
}

async function _tlelibWriteTemp(sourceName, text) {
  if (!_fsHandle) return;
  try {
    const tleDir = await _fsHandle.getDirectoryHandle('TLE', { create: true });
    const fname  = `TEMP_${sourceName}_latest_TLE_for_all.txt`;
    const fh     = await tleDir.getFileHandle(fname, { create: true });
    const wr     = await fh.createWritable();
    await wr.write(text);
    await wr.close();
  } catch(e) { console.warn('TLE write failed:', e); }
}

// ── Name catalog (Sats_of_interest.txt) ─────────────────────────────
let _tlelibNoradToName = new Map();   // norad_str → {name, cospar}
let _tlelibCosparToName = new Map();  // cospar_full → {name, norad}
let _tlelibCatalogLoaded = false;

async function _tlelibLoadCatalog() {
  if (_tlelibCatalogLoaded || !_fsHandle) return;
  try {
    const tleDir = await _getTLEDir();
    const stDir  = await tleDir.getDirectoryHandle('SpaceTrack', { create: false });
    const fh     = await stDir.getFileHandle('Sats_of_interest.txt', { create: false });
    const text   = await (await fh.getFile()).text();
    let count = 0;
    for (const rawLine of text.split('\n')) {
      const line = rawLine.replace(/\r/g, '').trim();
      if (!line || line.startsWith('"') || /^\d{2}\.\d{3}/.test(line) || line.startsWith('Identification')) continue;
      const cols = line.split('\t');
      if (cols.length < 3) continue;
      const cospar = cols[0].trim().replace(/^"|"$/g, '');
      const norad  = cols[1].trim().replace(/^"|"$/g, '').replace(/^0+/, '') || cols[1].trim();
      const name   = cols[2].trim().replace(/^"|"$/g, '');
      if (!name || !norad) continue;
      _tlelibNoradToName.set(norad, { name, cospar });
      if (cospar) _tlelibCosparToName.set(cospar.toUpperCase(), { name, norad });
      count++;
    }
    _tlelibCatalogLoaded = true;
    console.log(`TLE catalog loaded: ${count} entries`);
  } catch(e) {
    console.warn('TLE catalog load failed:', e.message || e);
  }
}

// Convert TLE compact COSPAR (e.g. "24043AQ") to full format ("2024-043AQ")
function _tlelibCosparFull(raw) {
  if (!raw || raw.trim() === '') return '';
  raw = raw.trim();
  // Already full format (contains dash)
  if (raw.includes('-')) return raw.toUpperCase();
  // Compact: YYLAUNCH_PIECE where YY = 2-digit year, LAUNCH = 3-digit, PIECE = letters
  const m = raw.match(/^(\d{2})(\d{3})([A-Z0-9]+)$/i);
  if (!m) return raw.toUpperCase();
  const yy = parseInt(m[1]);
  const yr = yy >= 57 ? 1900 + yy : 2000 + yy;
  return `${yr}-${m[2]}${m[3].toUpperCase()}`;
}

// Look up name from catalog by norad or cospar
function _tlelibLookupName(norad, cosparFull) {
  const byNorad = _tlelibNoradToName.get(norad);
  if (byNorad) return byNorad.name;
  const byCospar = cosparFull ? _tlelibCosparToName.get(cosparFull.toUpperCase()) : null;
  if (byCospar) return byCospar.name;
  return null;
}

// ══════════════════════════════════════════════════════════════════════
// CONSTELLATION MODE — plot multiple TLEs as colored dots
// ══════════════════════════════════════════════════════════════════════

const CONSTELLATION_REGIMES = [
  { key: 'SSO',  label: 'SSO',       color: 0x00ffee, hex: '#00ffee' },
  { key: 'LEO',  label: 'LEO',       color: 0x00dd66, hex: '#00dd66' },
  { key: 'MEO',  label: 'MEO',       color: 0xffdd00, hex: '#ffdd00' },
  { key: 'GEO',  label: 'GEO',       color: 0x4499ff, hex: '#4499ff' },
  { key: 'HEO',  label: 'HEO',       color: 0xff8800, hex: '#ff8800' },
  { key: 'DEEP', label: 'Deep Space',color: 0xaa66ff, hex: '#aa66ff' },
  { key: 'OTHER',label: 'Autre',     color: 0x778899, hex: '#778899' },
];

function _constellationGetRegime(a, e, i) {
  const h_p = a * (1 - e) - R_EARTH;
  const h_a = a * (1 + e) - R_EARTH;
  if (h_a < 2000 && i > 95 && i < 102) return CONSTELLATION_REGIMES[0]; // SSO
  if (h_a < 2000)                       return CONSTELLATION_REGIMES[1]; // LEO
  if (h_p >= 2000 && h_a < 34000)       return CONSTELLATION_REGIMES[2]; // MEO
  if (Math.abs(h_a - 35786) < 1000 && e < 0.02) return CONSTELLATION_REGIMES[3]; // GEO
  if (e > 0.1 && h_a > 5000)            return CONSTELLATION_REGIMES[4]; // HEO
  if (h_a > 34000)                      return CONSTELLATION_REGIMES[5]; // Deep
  return CONSTELLATION_REGIMES[6]; // Other
}

// ── Panel open/close/toggle ───────────────────────────────────────────
function openConstellationPanel() {
  document.getElementById('constellation-panel').classList.add('visible');
  document.getElementById('btn-constellation')?.classList.add('active');
  _constellationPanelOpen = true;
  _constellationBuildLegend();
  _constellationBuildSourceButtons();
  _constellationUpdateStatus();
  // Ensure TLE index is available
  if (_tlelibIndex.size === 0 && _fsHandle) {
    _tlelibLoadCatalog().then(() => _tlelibLoadAllSources()).then(() => _constellationBuildSourceButtons());
  }
}

function closeConstellationPanel() {
  document.getElementById('constellation-panel').classList.remove('visible');
  document.getElementById('btn-constellation')?.classList.remove('active');
  _constellationPanelOpen = false;
}

function toggleConstellationPanel() {
  _constellationPanelOpen ? closeConstellationPanel() : openConstellationPanel();
}

// ── Legend ────────────────────────────────────────────────────────────
function _constellationBuildLegend() {
  const el = document.getElementById('cp-legend');
  if (!el) return;
  el.innerHTML = CONSTELLATION_REGIMES.map(r => {
    const cnt = [..._constellationSats.values()].filter(s => s.regime.key === r.key).length;
    return `<div class="cp-regime-pill">
      <div class="cp-regime-dot" style="background:${r.hex}"></div>
      <span class="cp-regime-label">${r.label}</span>
      ${cnt > 0 ? `<span class="cp-regime-count">${cnt.toLocaleString()}</span>` : ''}
    </div>`;
  }).join('');
}

// ── Source buttons ────────────────────────────────────────────────────
function _constellationBuildSourceButtons() {
  const el = document.getElementById('cp-sources');
  if (!el) return;
  el.innerHTML = TLELIB_SOURCES.map(s => {
    const st = _tlelibSrcStatus[s.key];
    const cnt = st === 'loaded' ? [..._tlelibIndex.values()].filter(e => e.sources.has(s.key)).length : 0;
    const stLabel = st === 'loaded' ? `${cnt.toLocaleString()}` : st === 'loading' ? '⏳' : st === 'error' ? '✗' : '—';
    const alreadyAdded = [..._constellationSats.values()].filter(sat => {
      const libSat = _tlelibIndex.get(sat.norad);
      return libSat && libSat.sources.has(s.key);
    }).length;
    return `<div class="cp-src-row">
      <button class="cp-src-btn" style="border-left: 3px solid ${s.color}" onclick="_constellationAddSource('${s.key}')">
        + ${s.label}${alreadyAdded > 0 ? ` <small style="color:#4a6a8a">(${alreadyAdded.toLocaleString()} déjà)</small>` : ''}
      </button>
      <span class="cp-src-status" style="color:${s.color}">${stLabel}</span>
    </div>`;
  }).join('');
}

// ── Add satellites from source ────────────────────────────────────────
async function _constellationAddSource(srcKey) {
  // Load source if not yet loaded
  if (_tlelibSrcStatus[srcKey] !== 'loaded') {
    _constellationSetStatus(`Chargement ${srcKey}…`);
    await _tlelibLoadSource(srcKey);
  }
  const sats = [..._tlelibIndex.values()].filter(s => s.sources.has(srcKey));
  let added = 0;
  const BATCH = 1000;
  for (let i = 0; i < sats.length; i += BATCH) {
    const batch = sats.slice(i, i + BATCH);
    for (const sat of batch) {
      const entry = sat.entries[srcKey];
      if (!entry) continue;
      if (_constellationSats.has(sat.norad)) continue;
      _constellationAddEntry(sat.norad, sat.name, entry);
      added++;
    }
    _constellationSetStatus(`Ajout… ${(_constellationSats.size).toLocaleString()} satellites`);
    await new Promise(r => setTimeout(r, 0));
  }
  _constellationRebuildPoints();
  _constellationUpdateStatus();
  _constellationBuildLegend();
  _constellationBuildSourceButtons();
}

function _constellationAddEntry(norad, name, entry) {
  try {
    const l1 = entry.l1, l2 = entry.l2;
    const n_revday = parseFloat(l1.substring(52, 63));
    if (!isFinite(n_revday) || n_revday <= 0) return;
    const n_rad_s = n_revday * 2 * Math.PI / 86400;
    const a = Math.cbrt(MU / (n_rad_s * n_rad_s));
    const e_str = l2.substring(26, 33).trim();
    const e = parseFloat('0.' + e_str);
    const inc   = parseFloat(l2.substring(8, 16));
    const raan  = parseFloat(l2.substring(17, 25));
    const omega = parseFloat(l2.substring(34, 42));
    const M0_deg = parseFloat(l2.substring(43, 51));
    if (!isFinite(a) || !isFinite(e) || !isFinite(inc) || a < 6000 || a > 500000) return;
    if (e < 0 || e >= 1) return;
    const regime = _constellationGetRegime(a, e, inc);
    // Adjust M0 so it's correct for animTime reference (t=0)
    const n_rad_s_val = n_rad_s;
    const M0_adjusted = M0_deg * Math.PI / 180 - n_rad_s_val * animTime;
    // Pre-compute trig for orbital plane angles (don't change per frame)
    const ir = inc   * Math.PI / 180;
    const Or = raan  * Math.PI / 180;
    const wr = omega * Math.PI / 180;
    _constellationSats.set(norad, {
      norad, name,
      a, e, n: n_rad_s_val, M0: M0_adjusted,
      regime,
      color: regime.color,
      // Pre-computed trig
      ci: Math.cos(ir), si: Math.sin(ir),
      co: Math.cos(Or), so: Math.sin(Or),
      cw: Math.cos(wr), sw: Math.sin(wr),
      // For orbit line building
      i: inc, raan, omega,
    });
  } catch(_) {}
}

// ── Remove / Clear ────────────────────────────────────────────────────
function _constellationClearAll() {
  _constellationSats.clear();
  _constellationDestroyPoints();
  _constellationDestroyOrbitLines();
  _constellationUpdateStatus();
  _constellationBuildLegend();
  _constellationBuildSourceButtons();
  // Restore main orbit visibility
  if (_constellationHideMainOrbit) {
    document.getElementById('cp-hide-main').checked = false;
    _constellationHideMain(false);
  }
}

function _constellationDestroyPoints() {
  if (_constellationPoints) {
    earthGroup.remove(_constellationPoints);
    _constellationGeom?.dispose();
    _constellationPoints.material?.dispose();
    _constellationPoints = null;
    _constellationGeom = null;
  }
}

function _constellationDestroyOrbitLines() {
  for (const line of _constellationOrbitLines) {
    earthGroup.remove(line);
    line.geometry?.dispose();
    line.material?.dispose();
  }
  _constellationOrbitLines = [];
}

// ── Build / Rebuild THREE.Points ──────────────────────────────────────
function _constellationRebuildPoints() {
  _constellationDestroyPoints();
  _constellationDestroyOrbitLines();
  const N = _constellationSats.size;
  if (N === 0) return;

  const positions = new Float32Array(N * 3);
  const colors    = new Float32Array(N * 3);
  let idx = 0;

  for (const sat of _constellationSats.values()) {
    // Initial position
    const M = ((sat.M0 + sat.n * animTime) % (2*Math.PI) + 2*Math.PI) % (2*Math.PI);
    const E = solveKepler(M, sat.e);
    const nu = trueAnomalyFromE(E, sat.e);
    const r = sat.a * (1 - sat.e * Math.cos(E));
    // Inline ECI → scene transform (no allocation)
    const cos_u = sat.cw * Math.cos(nu) - sat.sw * Math.sin(nu);
    const sin_u = sat.sw * Math.cos(nu) + sat.cw * Math.sin(nu);
    const rS = r * SCALE;
    positions[idx*3]   = rS * (sat.co * cos_u - sat.so * sin_u * sat.ci);  // scene x = ECI x
    positions[idx*3+1] = rS * sin_u * sat.si;                               // scene y = ECI z (north)
    positions[idx*3+2] = -rS * (sat.so * cos_u + sat.co * sin_u * sat.ci); // scene z = -ECI y
    const c = new THREE.Color(sat.color);
    colors[idx*3] = c.r; colors[idx*3+1] = c.g; colors[idx*3+2] = c.b;
    idx++;
  }

  _constellationGeom = new THREE.BufferGeometry();
  _constellationGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  _constellationGeom.setAttribute('color',    new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 3, sizeAttenuation: false, vertexColors: true,
    transparent: true, opacity: 0.85,
  });
  _constellationPoints = new THREE.Points(_constellationGeom, mat);
  earthGroup.add(_constellationPoints);

  // Build orbit lines if enabled and count is manageable
  if (_constellationShowOrbits && N <= 100) {
    _constellationBuildOrbitLines();
  }
}

// ── Build orbit lines (only for small constellations) ─────────────────
function _constellationBuildOrbitLines() {
  _constellationDestroyOrbitLines();
  const SEG = 128;
  for (const sat of _constellationSats.values()) {
    const pts = [];
    for (let k = 0; k <= SEG; k++) {
      const nu = (k / SEG) * 2 * Math.PI;
      const r = sat.a * (1 - sat.e * sat.e) / (1 + sat.e * Math.cos(nu));
      // Use same transform as points
      const cos_u = sat.cw * Math.cos(nu) - sat.sw * Math.sin(nu);
      const sin_u = sat.sw * Math.cos(nu) + sat.cw * Math.sin(nu);
      const rS = r * SCALE;
      pts.push(new THREE.Vector3(
        rS * (sat.co * cos_u - sat.so * sin_u * sat.ci),
        rS * sin_u * sat.si,
       -rS * (sat.so * cos_u + sat.co * sin_u * sat.ci)
      ));
    }
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const c = new THREE.Color(sat.color);
    const line = new THREE.Line(geom, new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.35 }));
    earthGroup.add(line);
    _constellationOrbitLines.push(line);
  }
}

// ── Per-frame position update (called from animate loop) ──────────────
function _constellationUpdatePositions() {
  if (!_constellationPoints || !_constellationGeom) return;
  const arr = _constellationGeom.attributes.position.array;
  let idx = 0;
  for (const sat of _constellationSats.values()) {
    const M = ((sat.M0 + sat.n * animTime) % (2*Math.PI) + 2*Math.PI) % (2*Math.PI);
    const E = solveKepler(M, sat.e);
    const nu = trueAnomalyFromE(E, sat.e);
    const cosE = Math.cos(E);
    const r = sat.a * (1 - sat.e * cosE);
    const cosNu = Math.cos(nu), sinNu = Math.sin(nu);
    const cos_u = sat.cw * cosNu - sat.sw * sinNu;
    const sin_u = sat.sw * cosNu + sat.cw * sinNu;
    const rS = r * SCALE;
    arr[idx++] = rS * (sat.co * cos_u - sat.so * sin_u * sat.ci);
    arr[idx++] = rS * sin_u * sat.si;
    arr[idx++] = -rS * (sat.so * cos_u + sat.co * sin_u * sat.ci);
  }
  _constellationGeom.attributes.position.needsUpdate = true;
}

// ── Orbit lines toggle ────────────────────────────────────────────────
function _constellationSetShowOrbits(show) {
  _constellationShowOrbits = show;
  const N = _constellationSats.size;
  if (show && N > 100) {
    _constellationSetStatus(`⚠ Orbites limitées aux 100 premiers satellites (${N.toLocaleString()} chargés)`);
    // Only keep first 100
    _constellationDestroyOrbitLines();
    const subset = { sats: [..._constellationSats.values()].slice(0, 100) };
    const origSats = _constellationSats;
    _constellationSats = new Map(subset.sats.map(s => [s.norad, s]));
    _constellationBuildOrbitLines();
    _constellationSats = origSats;
  } else if (show) {
    _constellationBuildOrbitLines();
  } else {
    _constellationDestroyOrbitLines();
  }
}

// ── Hide main orbit toggle ────────────────────────────────────────────
function _constellationHideMain(hide) {
  _constellationHideMainOrbit = hide;
  _setMainOrbitVisible(!hide);
}

// ── Status / summary UI ───────────────────────────────────────────────
function _constellationSetStatus(msg) {
  const el = document.getElementById('cp-status');
  if (el) el.textContent = msg;
}

function _constellationUpdateStatus() {
  const N = _constellationSats.size;
  // Count header
  const cnt = document.getElementById('cp-count');
  if (cnt) cnt.textContent = `${N.toLocaleString()} satellite${N !== 1 ? 's' : ''}`;
  // Status line
  if (N === 0) {
    _constellationSetStatus('Aucun satellite. Utilisez les boutons de source ci-dessous.');
    document.getElementById('cp-summary-title').style.display = 'none';
    document.getElementById('cp-summary').innerHTML = '';
    return;
  }
  _constellationSetStatus(`${N.toLocaleString()} satellites affichés.`);
  // Summary by regime
  document.getElementById('cp-summary-title').style.display = '';
  const regimeCounts = {};
  CONSTELLATION_REGIMES.forEach(r => { regimeCounts[r.key] = 0; });
  for (const sat of _constellationSats.values()) {
    regimeCounts[sat.regime.key] = (regimeCounts[sat.regime.key] || 0) + 1;
  }
  document.getElementById('cp-summary').innerHTML = CONSTELLATION_REGIMES
    .filter(r => regimeCounts[r.key] > 0)
    .map(r => `<div class="cp-summary-row">
      <span class="cp-summary-regime"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${r.hex};margin-right:6px;vertical-align:middle"></span>${r.label}</span>
      <span class="cp-summary-count">${regimeCounts[r.key].toLocaleString()}</span>
    </div>`).join('');
}

