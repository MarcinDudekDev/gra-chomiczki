/* Chomiczki — Three.js rewrite: real perspective chase-cam runner.
   Road lies on the XZ plane (y=0), player near the camera, track toward -Z.
   Mechanics ported 1:1 from the Phaser PoC (game.js). */

import * as THREE from 'three';
import { t } from './i18n.js';
import { carrotSheet, CARROT_FRAMES, RUN_FRAMES, LOOK_FRAME, CARROT_ASPECT } from './carrot.js';

const params = new URLSearchParams(location.search);
const TEST = params.get('test') === '1';

/* ---------- track geometry (world units) ---------- */
const LANE_W = 2.2;
const ROAD_HALF = LANE_W * 1.5;                        // 3.3
const laneCenterX = i => (i - 1) * LANE_W;             // lanes 0..2 → -2.2, 0, 2.2
const laneBoundaryX = i => (i - 1.5) * LANE_W;         // boundaries 0..3 → -3.3..3.3

/* ---------- mechanics constants (from the PoC spec) ---------- */
const SCROLL = 0.46;            // normalized depth per second
const PLAYER_D = 0.88;          // player plane in normalized depth
const K = 70;                   // world units per unit of normalized depth
const zOfD = d => (d - PLAYER_D) * K;                  // d=0.88 → z=0 (player plane)
const LEN = parseFloat(params.get('len') || '');
const FINISH_T = TEST ? 4 : (Number.isFinite(LEN) ? Math.min(120, Math.max(5, LEN)) : 26);
const LANE_S = 0.18, DEBOUNCE = 150;
const SPAWN0 = 620, SPAWN_MIN = 360, SPAWN_STEP = 7;
const KILL_D = 1.06, FAR_D = 0.22;
// Chase: the carrot starts GAP0 world units ahead and is caught at CATCH_GAP.
// The gap closes with race progress, so seeds/stars (boost) bring the catch
// sooner and bumps (stumble) delay it, but it always comes: nobody loses.
const GAP0 = 36, CATCH_GAP = 2.9, CARROT_H = 2.3;
// Śladem marchewki: run in the carrot's lane and the hamster gets turbo.
// On after TURBO_ON s in its lane; kept TURBO_GRACE s after leaving it, so a
// carrot hop never makes it flicker and the child has time to follow.
const TURBO_ON = 0.25, TURBO_GRACE = 0.8, TURBO_K = 1.35;
// "TURBO!" is announced only after this long without turbo, never on every re-catch.
const TURBO_ANNOUNCE_GAP = 2;
// A trip never brings the carrot nearer than this (z), so it stays in front of the wheel.
const TRIP_NEAREST = -4;
// Before a voluntary lane hop the carrot peeks back for WARN_S seconds.
const WARN_S = 0.55, TRIP_S = 1.2, TRIP_GAP = 6;

const C = {
  cream: 0xfff3df, road: 0xf3e0c2, road2: 0xe7cda3, wall: 0xd7b488,
  wall2: 0xc59c6f, ink: 0x5b4636, gold: 0xffc94d, wool: 0xb9a48c,
  woolLine: 0x7c6a55, star: 0xffd76b, berry: 0xff7a9c, mint: 0x8fd9b6,
  wood: 0xcf945f, woodDark: 0xa9713f, blue: 0xa9c6e8, edge: 0xdcbd96, line: 0xe6cba0,
};

/* ---------- DOM + i18n FIRST — before anything that can throw ---------- */
const $ = id => document.getElementById(id);
const menuEl = $('menu'), hudEl = $('hud'), resultEl = $('result'), finishEl = $('finishbanner');
const fatalEl = $('fatal'), muteEl = $('mute');
const scoreEl = $('score'), barfillEl = $('barfill'), popupsEl = $('popups');
const startBtn = $('start'), againBtn = $('again');
const starEls = [...document.querySelectorAll('#stars .st')];

function applyStrings() {
  document.title = t('doc_title');
  $('mtitle').textContent = t('title');
  $('msub').textContent = t('subtitle');
  startBtn.textContent = t('start');
  startBtn.setAttribute('aria-label', t('aria_start'));
  $('rtitle').textContent = t('bravo');
  againBtn.textContent = t('again');
  againBtn.setAttribute('aria-label', t('aria_again'));
  $('scorewrap').setAttribute('aria-label', t('aria_score'));
  finishEl.textContent = t('finish');
  $('fatal-title').textContent = t('err_title');
  $('fatal-msg').textContent = t('err_webgl');
}
applyStrings();

function showFatal() {
  menuEl.classList.add('hidden');
  hudEl.classList.add('hidden');
  resultEl.classList.add('hidden');
  finishEl.classList.add('hidden');
  muteEl.classList.add('hidden');      // no audio exists without WebGL
  fatalEl.classList.remove('hidden');
}

/* ---------- renderer — WebGL may be unavailable (old devices) ---------- */
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  document.body.prepend(renderer.domElement);
  renderer.domElement.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    showFatal();
  });
} catch (err) {
  renderer = null;
  showFatal();
}

if (renderer) boot();

function boot() {

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(C.cream);
  scene.fog = new THREE.Fog(C.cream, 30, 115);

  const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 400);

  scene.add(new THREE.HemisphereLight(0xfff8ec, 0xe2c49c, 1.35));
  scene.add(new THREE.AmbientLight(0xfff3df, 0.3));
  const sun = new THREE.DirectionalLight(0xffe9c9, 1.0);
  sun.position.set(4, 9, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -8; sun.shadow.camera.right = 8;
  sun.shadow.camera.top = 10; sun.shadow.camera.bottom = -10;
  sun.shadow.camera.far = 60;
  sun.shadow.bias = -0.003;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  sun.target.position.set(0, 0, -6);

  /* ---------- curved world ----------
     Every material gets a vertex-shader offset: ahead of the player (dz>0)
     positions shift by (curveX*dz^2, curveY*dz^2) in world space. Gameplay
     stays straight — only the rendered world bends, so lane logic, item
     positions and collision math are untouched. */
  const bendU = { value: new THREE.Vector2(0, 0) };    // (curveX, curveY)
  const bendNow = { x: 0, y: 0 };
  const bendAt = dz => {                             // exact offset the shader applies
    const d = Math.max(0, dz);
    return { x: bendNow.x * d * d, y: bendNow.y * d * d };
  };

  const BEND_PROJECT = `vec4 bendWorld = modelMatrix * vec4( transformed, 1.0 );
float bendDz = max( 0.0, - bendWorld.z );
bendWorld.x += uBend.x * bendDz * bendDz;
bendWorld.y += uBend.y * bendDz * bendDz;
vec4 mvPosition = viewMatrix * bendWorld;
gl_Position = projectionMatrix * mvPosition;`;
  const BEND_WORLDPOS = `#include <worldpos_vertex>
#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
	float bendDzW = max( 0.0, - worldPosition.z );
	worldPosition.x += uBend.x * bendDzW * bendDzW;
	worldPosition.y += uBend.y * bendDzW * bendDzW;
#endif`;

  const bendPatched = new Set();
  function bendifyMat(m) {
    if (!m || bendPatched.has(m)) return m;
    bendPatched.add(m);
    const prev = m.onBeforeCompile;
    m.onBeforeCompile = shader => {
      if (prev) prev.call(m, shader);
      shader.uniforms.uBend = bendU;
      shader.vertexShader = 'uniform vec2 uBend;\n' + shader.vertexShader
        .replace('#include <project_vertex>', BEND_PROJECT)
        .replace('#include <worldpos_vertex>', BEND_WORLDPOS);
    };
    return m;
  }

  // Casters share one depth material with the same bend, and receivers look
  // the map up at bent world positions — shadows stay glued to objects.
  const bentDepth = bendifyMat(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
  function bendifyRoot(root) {
    root.traverse(o => {
      if (!o.isMesh && !o.isPoints) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) bendifyMat(m);
      if (o.castShadow) o.customDepthMaterial = bentDepth;
    });
  }

  // Bend schedule (by race.t): settle, then a repeating left/straight/
  // right/hill cycle. bendNow eases toward the active segment's target.
  const BEND_X = 0.0034, BEND_Y = 0.0016;            // ~5.4 lateral / ~2.6 up at dz=40
  const bendPlan = (() => {
    const p = [{ t: 1.6, x: 0, y: 0 }];
    const cycle = [[-1, 0, 3.8], [0, 0, 2.2], [1, 0, 3.8], [0, 1, 3.6], [0, 0, 2.4]];
    let tt = 1.6, i = 0;
    while (tt < 150) { const [x, y, d] = cycle[i++ % cycle.length]; tt += d; p.push({ t: tt, x, y }); }
    return p;
  })();

  /* ---------- static world ---------- */
  const ROAD_LEN = 240, ROAD_Z = -100;

  // Long static geometry is subdivided along Z so the vertex-shader bend
  // (below) can curve it smoothly — a 2-quad plane could only tilt.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(30, ROAD_LEN + 40, 1, 140),
    new THREE.MeshLambertMaterial({ color: C.road2 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.02, ROAD_Z);
  ground.receiveShadow = true;
  scene.add(ground);

  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(ROAD_HALF * 2, ROAD_LEN, 1, 120),
    new THREE.MeshLambertMaterial({ color: C.road }));
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0, ROAD_Z);
  road.receiveShadow = true;
  scene.add(road);

  for (const s of [-1, 1]) {                                 // road edges
    const e = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.05, ROAD_LEN, 1, 1, 120),
      new THREE.MeshLambertMaterial({ color: C.edge }));
    e.position.set(s * ROAD_HALF, 0.025, ROAD_Z);
    scene.add(e);
  }
  for (const s of [-1, 1]) {                                 // lane dividers: real straight geometry
    const d = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.045, ROAD_LEN, 1, 1, 120),
      new THREE.MeshLambertMaterial({ color: C.line }));
    d.position.set(s * LANE_W / 2, 0.022, ROAD_Z);
    scene.add(d);
  }
  for (const s of [-1, 1]) {                                 // room walls + baseboards
    const w = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 7.5, ROAD_LEN + 40, 1, 1, 140),
      new THREE.MeshLambertMaterial({ color: C.wall }));
    w.position.set(s * 10.2, 3.75, ROAD_Z);
    scene.add(w);
    const b = new THREE.Mesh(
      new THREE.BoxGeometry(0.72, 0.5, ROAD_LEN + 40, 1, 1, 140),
      new THREE.MeshLambertMaterial({ color: C.wall2 }));
    b.position.set(s * 10.1, 0.25, ROAD_Z);
    scene.add(b);
  }

  /* ---------- scrolling decor (speed cue) ---------- */
  const SPAN = 150, WRAP_Z = 14;
  const scrollers = [];

  const stripeGeo = new THREE.BoxGeometry(ROAD_HALF * 2 - 0.3, 0.016, 0.55);
  const stripeMat = new THREE.MeshLambertMaterial({ color: C.road2, transparent: true, opacity: 0.65 });
  for (let i = 0; i < 20; i++) {
    const s = new THREE.Mesh(stripeGeo, stripeMat);
    s.position.set(0, 0.009, WRAP_Z - SPAN + i * (SPAN / 20));
    scene.add(s); scrollers.push(s);
  }

  const propCols = [C.berry, C.mint, C.gold, C.blue, C.wall2];
  for (let i = 0; i < 16; i++) {
    const w = 1 + Math.random() * 1.2, h = 0.8 + Math.random() * 1.8, d = 0.8 + Math.random() * 1.2;
    const p = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshLambertMaterial({ color: propCols[i % propCols.length] }));
    const side = i % 2 ? 1 : -1;
    p.position.set(side * (5.8 + Math.random() * 1.2), h / 2, WRAP_Z - SPAN + i * (SPAN / 16));
    p.rotation.y = (Math.random() - 0.5) * 0.6;
    p.castShadow = true;
    scene.add(p); scrollers.push(p);
  }

  /* ---------- player: hamster in a barrel wheel ---------- */
  const player = new THREE.Group();
  const wheel = new THREE.Group();

  // Rolling wheel: axle along X — rims in the YZ plane at x=±0.85,
  // rungs parallel to X spanning between them, spin about X.
  const rimGeo = new THREE.TorusGeometry(1.05, 0.07, 12, 36);
  rimGeo.rotateY(Math.PI / 2);
  const rimMat = new THREE.MeshLambertMaterial({ color: C.wood });
  for (const xx of [-0.85, 0.85]) {
    const r = new THREE.Mesh(rimGeo, rimMat);
    r.position.x = xx; r.castShadow = true;
    wheel.add(r);
  }
  const rungGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.7, 6);
  rungGeo.rotateZ(Math.PI / 2);
  const rungMat = new THREE.MeshLambertMaterial({ color: C.woodDark });
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    const g = new THREE.Mesh(rungGeo, rungMat);
    g.position.set(0, Math.cos(a) * 1.0, Math.sin(a) * 1.0);
    g.castShadow = true;
    wheel.add(g);
  }
  wheel.position.y = 1.12;
  player.add(wheel);
  player.scale.setScalar(1.12);

  // Sprite sheets; on load failure swap in a procedural blob so the wheel is never empty.
  function hamsterBlobCanvas(frames) {
    const c = document.createElement('canvas');
    c.width = 256 * frames; c.height = 256;
    const x = c.getContext('2d');
    const TAU = Math.PI * 2;
    for (let i = 0; i < frames; i++) {
      const cx = i * 256 + 128;
      x.fillStyle = '#d9a066';
      x.beginPath(); x.ellipse(cx, 152, 82, 92, 0, 0, TAU); x.fill();      // body
      x.beginPath(); x.ellipse(cx - 52, 64, 26, 30, 0, 0, TAU); x.fill();  // ears
      x.beginPath(); x.ellipse(cx + 52, 64, 26, 30, 0, 0, TAU); x.fill();
      x.fillStyle = '#f3d8b8';
      x.beginPath(); x.ellipse(cx, 180, 52, 52, 0, 0, TAU); x.fill();      // belly patch
      x.beginPath(); x.ellipse(cx, 226, 14, 10, 0, 0, TAU); x.fill();      // tail nub
      x.fillStyle = '#f0a0a8';
      x.beginPath(); x.ellipse(cx - 34, 236, 20, 12, 0, 0, TAU); x.fill(); // feet
      x.beginPath(); x.ellipse(cx + 34, 236, 20, 12, 0, 0, TAU); x.fill();
    }
    return c;
  }

  const texLoader = new THREE.TextureLoader();
  const runTex = texLoader.load('assets/chomik_run.png', t => renderer.initTexture(t), undefined,
    () => { runTex.image = hamsterBlobCanvas(6); runTex.needsUpdate = true; });
  runTex.colorSpace = THREE.SRGBColorSpace;
  runTex.repeat.set(1 / 6, 1);
  const laneTex = texLoader.load('assets/chomik_lane.png', t => renderer.initTexture(t), undefined,
    () => { laneTex.image = hamsterBlobCanvas(3); laneTex.needsUpdate = true; });
  laneTex.colorSpace = THREE.SRGBColorSpace;
  laneTex.repeat.set(1 / 3, 1);

  const hamMat = new THREE.MeshBasicMaterial({
    map: runTex, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide,
  });
  const hamster = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), hamMat);
  hamster.position.set(0, 1.0, 0.1);
  player.add(hamster);
  player.position.set(laneCenterX(1), 0, 0);
  scene.add(player);

  /* ---------- the carrot being chased (Sprinterka) ---------- */
  const carrotTex = new THREE.CanvasTexture(carrotSheet(() => {
    carrotTex.needsUpdate = true;
    renderer.initTexture(carrotTex);
  }));
  carrotTex.colorSpace = THREE.SRGBColorSpace;
  carrotTex.repeat.set(1 / CARROT_FRAMES, 1);
  const carrotMat = new THREE.MeshBasicMaterial({
    map: carrotTex, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide,
  });
  const carrot = new THREE.Mesh(new THREE.PlaneGeometry(CARROT_H * CARROT_ASPECT, CARROT_H), carrotMat);
  carrot.position.set(laneCenterX(1), CARROT_H / 2, -GAP0);
  scene.add(carrot);
  const chaseInit = () => ({
    lane: 1, x: laneCenterX(1), hopAt: 2, hopK: -1, laughT: 0, taunted: false, side: 1,
    warnT: 0, warnLane: -1, leafAt: 1.2, tripT: 0, tripsLeft: 2, tripAt: 0.28 + Math.random() * 0.17,
  });
  const chase = chaseInit();

  /* ---------- items (world space, pooled) ---------- */
  const seedGeo = new THREE.SphereGeometry(0.34, 20, 16);
  const seedMat = new THREE.MeshLambertMaterial({ color: C.gold, emissive: 0x4a3205 });
  // Obstacles are bright lettered toy blocks — unmistakably a toy in the
  // way, never a stone. One shared cube geometry, one canvas texture per
  // block (colour + white letter).
  const blockGeo = new THREE.BoxGeometry(1, 1, 1);
  const blockMats = [['A', '#ff5a6e'], ['B', '#ffc94d'], ['C', '#4f9dff']].map(([letter, col]) =>
    new THREE.MeshLambertMaterial({
      map: canvasTex(128, 128, (x, w, h) => {
        x.fillStyle = col;
        x.fillRect(0, 0, w, h);
        x.strokeStyle = 'rgba(255,255,255,0.85)';
        x.lineWidth = 9;
        x.strokeRect(11, 11, w - 22, h - 22);
        x.fillStyle = '#ffffff';
        x.font = '800 78px sans-serif';
        x.textAlign = 'center';
        x.textBaseline = 'middle';
        x.fillText(letter, w / 2, h / 2 + 4);
      }),
    }));

  function starShape(R = 0.52, r = 0.24) {
    const s = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r : R;
      i ? s.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : s.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    s.closePath();
    return s;
  }
  const starGeo = new THREE.ExtrudeGeometry(starShape(), {
    depth: 0.16, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 2,
  });
  starGeo.center();
  const starMat = new THREE.MeshLambertMaterial({ color: C.star, emissive: 0x5c4706 });

  const leafGeo = (() => {
    const s = new THREE.Shape();
    s.moveTo(0, -0.42);
    s.bezierCurveTo(0.34, -0.2, 0.3, 0.22, 0, 0.42);
    s.bezierCurveTo(-0.3, 0.22, -0.34, -0.2, 0, -0.42);
    const g = new THREE.ShapeGeometry(s, 10);
    g.rotateX(-Math.PI / 2);
    return g;
  })();
  const leafMat = new THREE.MeshLambertMaterial({ color: 0x6ccf63, emissive: 0x1d4a18, side: THREE.DoubleSide });
  const veinMat = new THREE.MeshBasicMaterial({ color: 0x3f9a45 });
  const veinGeo = new THREE.BoxGeometry(0.03, 0.02, 0.7);

  const builders = {
    leaf() {
      const g = new THREE.Group();
      const m = new THREE.Group();
      const l = new THREE.Mesh(leafGeo, leafMat);
      l.castShadow = true;
      const v = new THREE.Mesh(veinGeo, veinMat);
      v.position.y = 0.012;
      m.add(l, v);
      m.position.y = 0.55;
      m.rotation.x = 0.9;                          // tilted up so it reads from the chase-cam
      g.add(m);
      g.userData.tick = (it, dt) => {
        m.rotation.y += dt * 2.4;
        m.position.y = 0.55 + Math.sin(it.d * 14) * 0.07;
      };
      return g;
    },
    seed() {
      const g = new THREE.Group();
      const m = new THREE.Mesh(seedGeo, seedMat);
      m.scale.set(1, 1.28, 1);
      m.position.y = 0.36;
      m.castShadow = true;
      g.add(m);
      g.userData.tick = (it, dt) => { m.rotation.y += dt * 2; };
      return g;
    },
    obs() {
      const g = new THREE.Group();
      const sizes = [0.78, 0.66, 0.55];
      let y = 0;
      for (let i = 0; i < 3; i++) {
        const b = new THREE.Mesh(blockGeo, blockMats[i]);
        b.scale.setScalar(sizes[i]);
        b.position.y = y + sizes[i] / 2;
        b.rotation.y = (i - 1) * 0.22;
        b.castShadow = true;
        g.add(b);
        y += sizes[i] * 0.97;
      }
      g.userData.tick = (it, dt) => { g.rotation.z = Math.sin(it.d * 9) * 0.05; };  // gentle teeter
      return g;
    },
    power() {
      const g = new THREE.Group();
      const m = new THREE.Mesh(starGeo, starMat);
      m.position.y = 0.78;
      m.castShadow = true;
      g.add(m);
      g.userData.tick = (it, dt) => {
        m.rotation.z += dt * 3;
        m.position.y = 0.78 + Math.sin(it.d * 12) * 0.08;
      };
      return g;
    },
  };

  const items = [];
  const pool = { seed: [], obs: [], power: [], leaf: [] };
  const flying = [];                 // knocked-away obstacles still in the air

  // Dizzy stars that circle above the hamster during a stumble.
  const dizzy = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const s = new THREE.Mesh(starGeo, starMat);
    s.scale.setScalar(0.38);
    const a = i / 3 * Math.PI * 2;
    s.position.set(Math.cos(a) * 0.72, 0, Math.sin(a) * 0.72);
    s.rotation.x = -0.35;
    dizzy.add(s);
  }
  dizzy.position.y = 2.6;
  dizzy.visible = false;
  player.add(dizzy);

  function deactivate(it) {
    if (!it.active) return;
    it.active = false;
    it.obj.visible = false;
    pool[it.type].push(it);
  }

  function spawnItem() {
    const lane = (Math.random() * 3) | 0, r = Math.random();
    let type = r < 0.30 ? 'obs' : (r > 0.92 ? 'power' : 'seed');
    if (type === 'obs') {
      let far = 0;
      for (const it of items) if (it.active && it.type === 'obs' && it.d < FAR_D) far++;
      if (far >= 1 || FINISH_T - race.t < 1.5) type = 'seed';   // nothing to dodge at the gate
    }
    place(acquire(type), lane, 0.001);
  }

  function acquire(type) {
    let it = pool[type].pop();
    if (!it) {
      it = { type, active: false, lane: 0, d: 0, obj: builders[type]() };
      bendifyRoot(it.obj);           // created after boot's scene-wide pass
      scene.add(it.obj);
      items.push(it);
    }
    return it;
  }

  function place(it, lane, d) {
    it.lane = lane;
    it.d = d;
    it.active = true;
    it.obj.visible = true;
    it.obj.rotation.set(0, 0, 0);
    it.obj.scale.setScalar(1);
    it.obj.position.set(laneCenterX(lane), 0, zOfD(it.d));
  }

  /* ---------- popups ---------- */
  const tmpV = new THREE.Vector3();
  function pop(key, cls, at) {
    const el = document.createElement('div');
    el.className = 'pop ' + cls;
    el.textContent = t(key);
    if (at) {                                    // world point, bent like the scene
      const b = bendAt(-at.z);
      tmpV.set(at.x + b.x, at.y + b.y, at.z).project(camera);
    } else tmpV.set(player.position.x, 2.35, 0).project(camera);
    el.style.insetInlineStart = ((tmpV.x * 0.5 + 0.5) * innerWidth) + 'px';
    el.style.top = ((-tmpV.y * 0.5 + 0.5) * innerHeight) + 'px';
    popupsEl.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
  }

  /* ---------- fx: canvas textures, tiny anims, particle bursts ---------- */
  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const tx = new THREE.CanvasTexture(c);
    tx.colorSpace = THREE.SRGBColorSpace;
    return tx;
  }

  // Wall-clock driven one-shot anims — they keep running through the finish
  // celebration even though race.nowMs is already frozen.
  const fxAnims = [];
  const addFx = (dur, update, end) => fxAnims.push({ t: 0, dur, update, end });
  function updateFx(dt) {
    for (let i = fxAnims.length - 1; i >= 0; i--) {
      const f = fxAnims[i];
      f.t += dt;
      if (f.t >= f.dur) { fxAnims.splice(i, 1); if (f.end) f.end(); }
      else f.update(f.t / f.dur);
    }
  }

  const PMAX = 180;
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(PMAX * 3);
  const pCol = new Float32Array(PMAX * 3);
  const pVel = new Float32Array(PMAX * 3);
  const pLife = new Float32Array(PMAX);
  pPos.fill(-999);
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const points = new THREE.Points(pGeo, new THREE.PointsMaterial({
    size: 0.17, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false,
  }));
  points.frustumCulled = false;
  scene.add(points);
  let pHead = 0;
  const tmpC = new THREE.Color();
  function burst(x, y, z, { n = 12, cols = [C.gold], speed = 2, up = 3, life = 0.8 } = {}) {
    for (let i = 0; i < n; i++) {
      const idx = pHead;
      pHead = (pHead + 1) % PMAX;
      const j = idx * 3;
      pPos[j] = x; pPos[j + 1] = y; pPos[j + 2] = z;
      const a = Math.random() * Math.PI * 2, r = (0.35 + Math.random() * 0.65) * speed;
      pVel[j] = Math.cos(a) * r;
      pVel[j + 1] = up * (0.4 + Math.random());
      pVel[j + 2] = Math.sin(a) * r - 1.5;               // drift a little down-track
      pLife[idx] = life * (0.7 + Math.random() * 0.6);
      tmpC.setHex(cols[(Math.random() * cols.length) | 0]);
      pCol[j] = tmpC.r; pCol[j + 1] = tmpC.g; pCol[j + 2] = tmpC.b;
    }
    pGeo.attributes.color.needsUpdate = true;
  }
  function updateParticles(dt) {
    for (let i = 0; i < PMAX; i++) {
      if (pLife[i] <= 0) continue;
      pLife[i] -= dt;
      const j = i * 3;
      pVel[j + 1] -= 8.5 * dt;
      pPos[j] += pVel[j] * dt;
      pPos[j + 1] += pVel[j + 1] * dt;
      pPos[j + 2] += pVel[j + 2] * dt;
      if (pLife[i] <= 0 || pPos[j + 1] < -0.3) { pLife[i] = 0; pPos[j + 1] = -999; }
    }
    pGeo.attributes.position.needsUpdate = true;
  }

  // Soft radial glow flashed on a star pickup.
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: canvasTex(128, 128, (x, w, h) => {
        const g = x.createRadialGradient(64, 64, 4, 64, 64, 62);
        g.addColorStop(0, 'rgba(255,240,170,1)');
        g.addColorStop(0.5, 'rgba(255,215,107,0.55)');
        g.addColorStop(1, 'rgba(255,215,107,0)');
        x.fillStyle = g;
        x.fillRect(0, 0, w, h);
      }),
      transparent: true, depthWrite: false, opacity: 0,
    }));
  glow.visible = false;
  scene.add(glow);

  // Speed streaks between the hamster and the carrot while turbo is on.
  const streaks = new THREE.Group();
  const streakMat = new THREE.MeshBasicMaterial({
    color: 0xffb627, transparent: true, opacity: 0, depthWrite: false,
  });
  const streakGeo = new THREE.BoxGeometry(0.05, 0.05, 2.4);
  // either side of the wheel (it is ~1.2 wide each way), never through the hamster
  const streakX = () => (Math.random() < 0.5 ? -1 : 1) * (1.3 + Math.random() * 0.6);
  for (let i = 0; i < 18; i++) {
    const m = new THREE.Mesh(streakGeo, streakMat);
    m.position.set(streakX(), 0.25 + Math.random() * 2.2, -30 + Math.random() * 28);
    streaks.add(m);
  }
  streaks.visible = false;
  scene.add(streaks);
  /* ---------- finish gate: a bright arch that rolls in like an item ---------- */
  const GATE_SPEED = SCROLL * K;                      // world units per race-second
  const gate = new THREE.Group();
  {
    const poleTex = canvasTex(32, 128, (x, w, h) => {
      for (let i = 0; i < 8; i++) {
        x.fillStyle = i % 2 ? '#e5484d' : '#ffffff';
        x.fillRect(0, i * h / 8, w, h / 8 + 1);
      }
    });
    const poleMat = new THREE.MeshLambertMaterial({ map: poleTex });
    const poleGeo = new THREE.CylinderGeometry(0.17, 0.22, 4.4, 14);
    const knobGeo = new THREE.SphereGeometry(0.32, 14, 10);
    const knobMat = new THREE.MeshLambertMaterial({ color: C.gold });
    const PX = ROAD_HALF + 0.85;
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(poleGeo, poleMat);
      p.position.set(s * PX, 2.2, 0);
      p.castShadow = true;
      gate.add(p);
      const k = new THREE.Mesh(knobGeo, knobMat);
      k.position.set(s * PX, 4.55, 0);
      gate.add(k);
    }
    const banTex = canvasTex(512, 96, (x, w, h) => {
      const ch = 20, cw = w / 12;
      for (let i = 0; i < 12; i++) {
        x.fillStyle = i % 2 ? '#2b2b2b' : '#ffffff';
        x.fillRect(i * cw, 0, cw, ch);
        x.fillStyle = i % 2 ? '#ffffff' : '#2b2b2b';
        x.fillRect(i * cw, h - ch, cw, ch);
      }
      x.fillStyle = '#ffffff';
      x.fillRect(0, ch, w, h - 2 * ch);
      x.fillStyle = '#d23b3b';
      x.font = '800 46px sans-serif';
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.fillText(t('gate_word'), w / 2, h / 2 + 2);
    });
    const banner = new THREE.Mesh(
      new THREE.PlaneGeometry(PX * 2, 1.05),
      new THREE.MeshLambertMaterial({ map: banTex, side: THREE.DoubleSide }));
    banner.position.set(0, 3.55, -0.08);
    gate.add(banner);
    const flagShape = new THREE.Shape();
    flagShape.moveTo(-0.26, 0);
    flagShape.lineTo(0.26, 0);
    flagShape.lineTo(0, -0.5);
    flagShape.closePath();
    const flagGeo = new THREE.ShapeGeometry(flagShape);
    const flagCols = [0xff5a6e, 0xffc94d, 0x4f9dff, 0x8fd9b6];
    const flagMats = flagCols.map(c => new THREE.MeshLambertMaterial({ color: c, side: THREE.DoubleSide }));
    for (let i = 0; i <= 10; i++) {
      const u = i / 10;
      const f = new THREE.Mesh(flagGeo, flagMats[i % flagMats.length]);
      f.position.set((u - 0.5) * (PX * 2 - 0.7), 4.5 - 0.55 * (1 - (2 * u - 1) ** 2), 0.1);
      f.rotation.z = (u - 0.5) * 0.8;
      gate.add(f);
    }
  }
  gate.position.z = -FINISH_T * GATE_SPEED;
  gate.visible = false;                    // the carrot replaced the finish line
  scene.add(gate);

  /* ---------- sound: tiny WebAudio synth, no audio files ---------- */
  const snd = (() => {
    let ctx = null, master = null, muted = false;
    try { muted = localStorage.getItem('chomiczki_mute') === '1'; } catch (e) {}
    function unlock() {
      if (!ctx) {
        try {
          ctx = new (window.AudioContext || window.webkitAudioContext)();
          master = ctx.createGain();
          master.gain.value = 0.5;
          master.connect(ctx.destination);
        } catch (e) { ctx = null; }
      }
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    }
    function tone(f0, f1, dur, type, vol, at = 0) {
      if (!ctx || muted) return;
      const t0 = ctx.currentTime + at;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t0);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t0 + dur);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(master);
      o.start(t0);
      o.stop(t0 + dur + 0.05);
    }
    function hiss(dur, f0, f1, vol, at = 0) {
      if (!ctx || muted) return;
      const t0 = ctx.currentTime + at;
      const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.1;
      bp.frequency.setValueAtTime(f0, t0);
      bp.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t0 + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(bp).connect(g).connect(master);
      src.start(t0);
    }
    return {
      unlock,
      get muted() { return muted; },
      toggle() {
        muted = !muted;
        try { localStorage.setItem('chomiczki_mute', muted ? '1' : '0'); } catch (e) {}
        return muted;
      },
      pling() { tone(880, 1560, 0.12, 'triangle', 0.22); tone(1760, 1760, 0.07, 'sine', 0.1, 0.03); },
      bonk() { tone(230, 75, 0.2, 'square', 0.2); hiss(0.14, 700, 180, 0.22); },
      whoosh() { hiss(0.42, 500, 3400, 0.16); tone(320, 980, 0.32, 'sine', 0.07); },
      zoom() { tone(260, 820, 0.28, 'sawtooth', 0.05); hiss(0.3, 900, 4200, 0.1); },
      oops() { tone(760, 380, 0.16, 'sine', 0.16); tone(560, 260, 0.22, 'sine', 0.14, 0.14); },
      fanfare() { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, f, 0.16, 'triangle', 0.22, i * 0.1)); },
      giggle(at = 0) {
        for (let i = 0; i < 5; i++) tone(1250 - i * 60, 1500 - i * 60, 0.07, 'sine', 0.16, at + i * 0.11);
      },
    };
  })();

  /* ---------- race state ---------- */
  let gameState = 'menu';
  const race = {
    lane: 1, t: 0, score: 0, stumbles: 0, nowMs: 0, lastSwitchAt: -1e9,
    spawnAcc: 0, spawnEvery: SPAWN0, stumbleUntil: -1, boostUntil: -1, invulnUntil: -1,
    finished: false, shakeT: 0, tween: null, leanUntil: -1, tintUntil: -1, runT: 0,
    hitK: -1, dizzyT: 0, turbo: false, turboIn: 0, turboOut: 0, trailT: 0, turboOffT: 99,
  };

  const eff = () => race.nowMs < race.stumbleUntil ? 0.45 : race.nowMs < race.boostUntil ? 1.55
    : race.turbo ? TURBO_K : 1;

  function resetHamsterLook() {
    hamMat.color.setHex(0xffffff);
    if (hamMat.map !== runTex) { hamMat.map = runTex; hamMat.needsUpdate = true; }
  }

  function toLane(z) {
    z = Math.max(0, Math.min(2, z | 0));
    if (gameState !== 'race' || race.finished) return;
    if (performance.now() - race.lastSwitchAt < DEBOUNCE || z === race.lane) return;
    const dir = z - race.lane;
    race.lane = z;
    race.lastSwitchAt = performance.now();
    race.tween = { from: player.position.x, to: laneCenterX(z), p: 0 };
    laneTex.offset.x = dir < 0 ? 1 / 3 : 2 / 3;
    hamMat.map = laneTex;
    hamMat.needsUpdate = true;
    race.leanUntil = race.nowMs + LANE_S * 1000 + 140;
  }

  function collect(it) {
    it.active = false;              // stays visible: it squashes into the hamster
    race.score++;
    scoreEl.textContent = race.score;
    race.boostUntil = race.nowMs + 240;
    pop('plus', '');
    snd.pling();
    const o = it.obj;
    burst(o.position.x, 0.9, o.position.z, { n: 10, cols: [0xffc94d, 0xfff3b0], speed: 1.7, up: 2.2, life: 0.5 });
    const from = o.position.clone();
    const to = new THREE.Vector3(player.position.x, 1.15, 0.4);
    addFx(0.17, k => {
      o.position.lerpVectors(from, to, k);
      o.scale.setScalar(1 - 0.78 * k);
    }, () => { o.visible = false; o.scale.setScalar(1); pool[it.type].push(it); });
  }
  function powerup(it) {
    it.active = false;              // stays visible for the glow flash
    race.boostUntil = race.nowMs + 3000;
    race.invulnUntil = race.nowMs + 3000;
    hamMat.color.setHex(0xffe08a);
    race.tintUntil = race.nowMs + 3000;
    pop('star_pop', 'star');
    snd.whoosh();
    const o = it.obj;
    burst(o.position.x, 1.2, o.position.z, { n: 16, cols: [0xffd76b, 0xffffff], speed: 2.4, up: 3.4, life: 0.7 });
    glow.position.set(o.position.x, 1.2, o.position.z);
    addFx(0.5, k => {
      glow.visible = true;
      glow.scale.setScalar(0.7 + 2.6 * k);
      glow.material.opacity = 0.8 * (1 - k);
      o.scale.setScalar(Math.max(0.01, 1 - 1.3 * k));
    }, () => {
      glow.visible = false;
      o.visible = false;
      o.scale.setScalar(1);
      pool[it.type].push(it);
    });
  }
  function hit(it) {
    it.active = false;              // stays visible: it gets knocked away
    const o = it.obj;
    it.knock = {
      t: 0,
      vx: (o.position.x >= player.position.x ? 1 : -1) * (2.4 + Math.random() * 1.4),
      vy: 7 + Math.random(),
      vz: -(2.5 + Math.random() * 1.5),
      sx: (Math.random() - 0.5) * 12,
      sz: (Math.random() - 0.5) * 10,
    };
    flying.push(it);
    race.stumbles++;
    race.stumbleUntil = race.nowMs + 1300;
    race.turbo = false;             // a bump ends the slipstream at once (updateTurbo ran earlier this frame)
    race.turboIn = 0;
    race.invulnUntil = race.nowMs + 1100;
    hamMat.color.setHex(0xff8a8a);
    race.tintUntil = race.nowMs + 900;
    race.shakeT = 0.38;
    race.hitK = 0;
    race.dizzyT = 0.85;
    pop('oj', 'red');
    snd.bonk();
  }

  function win() {
    race.finished = true;
    race.turbo = false;
    race.leanUntil = -1;            // nowMs freezes once finished — reset visuals here
    race.tintUntil = -1;
    race.hitK = -1;
    player.rotation.set(0, 0, 0);
    resetHamsterLook();
    snd.fanfare();
    snd.giggle(0.45);
    snd.giggle(1.1);
    // caught! the carrot turns round and giggles while the hamster tickles it
    chase.laughT = 0.001;
    // it hops out beside the wheel so the tickling is in plain view
    chase.side = player.position.x > 0.1 ? -1 : 1;
    const at = () => ({ x: carrot.position.x, y: CARROT_H + 0.3, z: carrot.position.z });
    setTimeout(() => pop('hihi', 'talk', at()), 300);
    setTimeout(() => pop('hihi', 'talk', at()), 1000);
    addFx(0.9, k => { player.position.y = Math.sin(k * Math.PI) * 1.05; },
      () => { player.position.y = 0; });                       // little victory hop
    burst(carrot.position.x, 1.6, carrot.position.z, {
      n: 40, speed: 3, up: 4.5, life: 1.2, cols: [0xff8a3c, 0x6ccf63, 0xffffff],
    });
    burst(player.position.x, 2.4, -0.8, {
      n: 90, speed: 4.2, up: 5.5, life: 1.5,
      cols: [0xff5a6e, 0xffc94d, 0x4f9dff, 0x8fd9b6, 0xffffff],
    });
    finishEl.classList.remove('hidden');
    setTimeout(() => {
      finishEl.classList.add('hidden');
      showResult();
    }, 2300);                                  // time to enjoy the tickling
  }

  function showResult() {
    gameState = 'result';
    hudEl.classList.add('hidden');
    const stars = 1 + (race.score >= 8) + (race.stumbles <= 2);
    starEls.forEach((el, i) => el.classList.toggle('on', i < stars));
    $('seednum').textContent = t('seed_count', { n: race.score });
    resultEl.classList.remove('hidden');
  }

  function startRace() {
    snd.unlock();                      // START click / Space is the first gesture
    gameState = 'race';
    Object.assign(race, {
      lane: 1, t: 0, score: 0, stumbles: 0, nowMs: 0, lastSwitchAt: -1e9,
      spawnAcc: 0, spawnEvery: SPAWN0, stumbleUntil: -1, boostUntil: -1, invulnUntil: -1,
      finished: false, shakeT: 0, tween: null, leanUntil: -1, tintUntil: -1,
      hitK: -1, dizzyT: 0, turbo: false, turboIn: 0, turboOut: 0, trailT: 0, turboOffT: 99,
    });
    for (const it of items) deactivate(it);
    for (const it of flying) {                      // knocked obstacles are inactive but visible
      it.obj.visible = false;
      it.obj.rotation.set(0, 0, 0);
      it.obj.position.y = 0;
      pool[it.type].push(it);
    }
    flying.length = 0;
    dizzy.visible = false;
    player.rotation.set(0, 0, 0);
    player.position.set(laneCenterX(1), 0, 0);
    resetHamsterLook();
    Object.assign(chase, chaseInit());
    popupsEl.replaceChildren();                    // no leftover "hihihi!" from the last catch
    scoreEl.textContent = '0';
    barfillEl.style.inlineSize = '0%';
    menuEl.classList.add('hidden');
    resultEl.classList.add('hidden');
    finishEl.classList.add('hidden');
    hudEl.classList.remove('hidden');
  }

  /* ---------- input ---------- */
  startBtn.addEventListener('click', startRace);
  againBtn.addEventListener('click', startRace);
  const muteBtn = muteEl, muteIco = $('muteico');
  function paintMute() {
    const m = snd.muted;
    muteIco.textContent = m ? '🔇' : '🔊';
    muteBtn.setAttribute('aria-pressed', m ? 'true' : 'false');
    muteBtn.setAttribute('aria-label', t(m ? 'aria_unmute' : 'aria_mute'));
  }
  muteBtn.addEventListener('click', () => { snd.unlock(); snd.toggle(); paintMute(); });
  paintMute();
  addEventListener('keydown', e => {
    if (e.code === 'Space') {
      e.preventDefault();
      if (gameState === 'menu' || gameState === 'result') startRace();
    } else if (e.code === 'ArrowLeft') { e.preventDefault(); toLane(race.lane - 1); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); toLane(race.lane + 1); }
  });
  addEventListener('pointerdown', e => {
    if (gameState !== 'race' || !(e.target instanceof Element) || e.target.closest('button')) return;
    toLane(Math.floor(3 * e.clientX / innerWidth));
  });

  /* ---------- camera layout (portrait & landscape) ---------- */
  let camZ = 7.4, camY = 3.5, camXsmooth = 0, baseFov = 55;
  function layout() {
    const w = innerWidth, h = innerHeight, a = w / h;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));   // re-apply on monitor/DPR change
    renderer.setSize(w, h);
    camera.aspect = a;
    if (a >= 1) {
      camZ = 7.4; camY = 3.5; camera.fov = 55;
    } else {
      camZ = Math.min(15, 7.4 / a * 0.92);
      camY = camZ * 0.45;
      const need = (ROAD_HALF + 0.45) / (camZ * a);
      camera.fov = THREE.MathUtils.clamp(2 * Math.atan(need) * THREE.MathUtils.RAD2DEG + 1.5, 52, 80);
    }
    baseFov = camera.fov;
    camera.updateProjectionMatrix();
    camera.position.set(0, camY, camZ);
    camera.lookAt(0, camY - 0.194 * (camZ + 10), -10);   // ~11° downward tilt → horizon in upper third
  }
  addEventListener('resize', layout);
  layout();

  // Everything placed in the scene during boot bends with the world.
  bendifyRoot(scene);

  /* ---------- shader warm-up ----------
     Item/glow/gate resources used to initialize lazily on first render —
     mid-race stalls that could swallow a lane input. One instance of
     every item type exists from boot as pool stock; compile() walks the
     whole graph (visible or culled) for programs, then one offscreen
     frame draws everything so textures and buffers upload too. All warm
     before START can be pressed. */
  for (const type of ['seed', 'obs', 'power', 'leaf']) {
    const it = { type, active: false, lane: 0, d: 0, obj: builders[type]() };
    bendifyRoot(it.obj);
    it.obj.visible = false;
    scene.add(it.obj);
    items.push(it);
    pool[type].push(it);
  }
  renderer.compile(scene, camera);
  {
    const warm = [glow, dizzy, streaks];
    gate.position.z = -8;
    for (const o of warm) o.visible = true;
    for (const it of items) it.obj.visible = true;
    const rt = new THREE.WebGLRenderTarget(4, 4);
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    rt.dispose();
    gate.position.z = -FINISH_T * GATE_SPEED;
    for (const o of warm) o.visible = false;
    for (const it of items) it.obj.visible = false;
  }

  /* ---------- per-frame ---------- */
  function updateRace(dt, e, v) {
    race.nowMs += dt * 1000;
    race.t += dt * e;
    race.spawnAcc += dt * 1000;
    if (race.spawnAcc >= race.spawnEvery) {
      race.spawnAcc = 0;
      spawnItem();
      race.spawnEvery = Math.max(SPAWN_MIN, race.spawnEvery - SPAWN_STEP);
    }
    const inv = race.nowMs < race.invulnUntil;
    for (const it of items) {
      if (!it.active) continue;
      const prev = it.d;
      it.d += v * dt;
      if (it.d > KILL_D) { deactivate(it); continue; }
      it.obj.position.z = zOfD(it.d);
      it.obj.userData.tick?.(it, dt, v);
      if (prev < PLAYER_D && it.d >= PLAYER_D && it.lane === race.lane) {
        if (it.type === 'seed' || it.type === 'leaf') collect(it);
        else if (it.type === 'power') powerup(it);
        else if (!inv) hit(it);
      }
    }
    barfillEl.style.inlineSize = (Math.min(1, race.t / FINISH_T) * 100) + '%';
    if (race.t >= FINISH_T) win();
  }

  /* ---------- turbo: slipstream behind the carrot ---------- */
  let announceCount = 0;                          // for the test hook
  function updateTurbo(dt) {
    const stum = race.nowMs < race.stumbleUntil;
    if (race.lane === chase.lane && !stum) { race.turboIn += dt; race.turboOut = 0; }
    else { race.turboOut += dt; race.turboIn = 0; }
    const was = race.turbo;
    race.turbo = !stum && (was ? race.turboOut < TURBO_GRACE : race.turboIn >= TURBO_ON);
    const offFor = race.turboOffT;
    race.turboOffT = race.turbo ? 0 : race.turboOffT + dt;
    if (race.turbo && !was) {
      if (offFor >= TURBO_ANNOUNCE_GAP) { announceCount++; pop('turbo', 'star'); snd.zoom(); }
      burst(player.position.x, 1.2, -0.6, { n: 14, cols: [0xffc94d, 0xff8a3c, 0xffffff], speed: 2.2, up: 2.4, life: 0.55 });
    }
    if (race.turbo) {                               // sparkle trail behind the wheel
      race.trailT -= dt;
      if (race.trailT <= 0) {
        race.trailT = 0.07;
        for (const s of [-1, 1]) {
          burst(player.position.x + s * 0.95, 0.25, 0.9, { n: 2, cols: [0xffc94d, 0xff8a3c], speed: 0.5, up: 1.2, life: 0.4 });
        }
      }
    }
  }

  let streakVis = 0;
  const STREAK_NEAR = 2.5;                        // they flank the wheel, so they can rush past it
  function placeStreak(m, zFar) {
    m.position.set(streakX(), 0.25 + Math.random() * 2.2, zFar + Math.random() * (STREAK_NEAR - zFar));
  }
  function updateStreaks(dt, vw) {
    streakVis += ((race.turbo ? 1 : 0) - streakVis) * Math.min(1, dt * 6);
    streaks.visible = streakVis > 0.02;
    if (!streaks.visible) return;
    streakMat.opacity = 0.85 * streakVis;
    streaks.position.x = player.position.x;
    const zFar = Math.min(-3, carrot.position.z + 1);
    for (const m of streaks.children) {
      m.position.z += (vw * 1.8 + 12) * dt;
      if (m.position.z > STREAK_NEAR) { placeStreak(m, zFar); m.position.z = zFar; }
    }
  }

  // The carrot drops a leaf onto its own lane: follow its trail to collect it.
  function dropLeaf(lane, z) {
    place(acquire('leaf'), lane, z / K + PLAYER_D);
  }

  // A lane is blocked for the carrot when an obstacle is about to pass it.
  const carrotBlocked = (lane, z) => items.some(it =>
    it.active && it.type === 'obs' && it.lane === lane && Math.abs(it.obj.position.z - z) < 7);

  function updateCarrot(dt, racing) {
    const p = Math.min(1, race.t / FINISH_T);
    let z = -(CATCH_GAP + (GAP0 - CATCH_GAP) * (1 - p));
    if (racing) {
      if (!chase.taunted && race.t > 0.25) {
        chase.taunted = true;
        pop('taunt', 'talk', { x: carrot.position.x, y: CARROT_H + 0.3, z });
      }
      chase.hopAt -= dt;
      let want = chase.lane;
      const freeNext = () => [0, 1, 2].filter(l =>
        l !== chase.lane && Math.abs(l - chase.lane) === 1 && !carrotBlocked(l, z));
      const pick = ls => ls[(Math.random() * ls.length) | 0];
      if (p > 0.82 && !carrotBlocked(race.lane, z)) {                   // last stretch: let itself be caught
        want = race.lane;
        chase.warnT = 0;
      } else if (carrotBlocked(chase.lane, z)) {                         // dodge at once, no time to peek
        const free = freeNext();
        if (free.length) want = pick(free);
        chase.warnT = 0;
        chase.hopAt = 1.6 + Math.random() * 2.2;
      } else if (chase.warnT > 0) {                                      // peeking back, then hop
        chase.warnT -= dt;
        if (chase.warnT <= 0) {
          chase.warnT = 0;
          const free = freeNext();
          if (free.length) want = free.includes(chase.warnLane) ? chase.warnLane : pick(free);
          chase.hopAt = 1.6 + Math.random() * 2.2;
        }
      } else if (chase.hopAt <= 0 && chase.tripT <= 0) {
        const free = freeNext();
        if (free.length) { chase.warnLane = pick(free); chase.warnT = WARN_S; }
        else chase.hopAt = 1.6 + Math.random() * 2.2;
      }
      if (want !== chase.lane) { chase.lane = want; chase.hopK = 0; }

      // trips now and then ("ojej!"): a chance to catch up
      // the whole trip (even at full boost) must end well before the last stretch
      const tripEndP = p + TRIP_S * 1.55 / FINISH_T;
      if (chase.tripsLeft > 0 && p >= chase.tripAt && tripEndP < 0.78 && chase.tripT <= 0
          && chase.warnT <= 0 && chase.hopK < 0) {
        chase.tripsLeft--;
        chase.tripAt = p + 0.22 + Math.random() * 0.12;
        chase.tripT = 0.001;
        chase.side = Math.random() < 0.5 ? -1 : 1;
        pop('ojej', 'talk', { x: carrot.position.x, y: CARROT_H + 0.3, z: carrot.position.z });
        snd.oops();
      }

      // leaves drop off its top onto the trail
      chase.leafAt -= dt;
      if (chase.leafAt <= 0) {
        chase.leafAt = 1.3 + Math.random() * 1.1;
        if (p < 0.9 && chase.hopK < 0 && chase.tripT <= 0 && !carrotBlocked(chase.lane, z)
            && !items.some(it => it.active && it.lane === chase.lane && Math.abs(it.obj.position.z - z) < 2.5)) {
          dropLeaf(chase.lane, z + 0.9);
        }
      }
    } else chase.warnT = 0;
    let trip = 0;
    if (chase.tripT > 0) {
      chase.tripT += dt;
      if (chase.tripT >= TRIP_S) chase.tripT = 0;
      else {
        trip = Math.sin(chase.tripT / TRIP_S * Math.PI);
        // it stumbles: the gap shrinks for a moment, but never past TRIP_NEAREST.
        // Kept during the catch too, so the carrot does not jump when caught mid-trip.
        z += Math.max(0, Math.min(TRIP_GAP * trip, TRIP_NEAREST - z));
      }
    }
    let tx = laneCenterX(chase.lane);
    if (chase.laughT > 0) {                        // caught: beside the wheel, a bit forward
      const k = Math.min(1, chase.laughT / 0.35);
      tx = player.position.x + chase.side * 1.9;
      z += (-0.7 - z) * k;
    }
    chase.x += (tx - chase.x) * Math.min(1, dt * 7);
    let y = CARROT_H / 2;
    if (chase.hopK >= 0) {                         // a little side-jump when changing lanes
      chase.hopK += dt / 0.32;
      if (chase.hopK >= 1) chase.hopK = -1;
      else y += Math.sin(chase.hopK * Math.PI) * 0.55;
    }
    let frame;
    if (chase.laughT > 0) {                        // being tickled: giggle and wiggle
      chase.laughT += dt;
      frame = RUN_FRAMES + (((chase.laughT * 8) | 0) % 2);
      carrot.rotation.z = Math.sin(chase.laughT * 22) * 0.12;
      y += Math.abs(Math.sin(chase.laughT * 11)) * 0.18;
    } else if (chase.warnT > 0) {                  // peek back and lean toward the lane it will hop to
      frame = LOOK_FRAME;
      const dir = Math.sign(chase.warnLane - chase.lane);
      const k = 1 - chase.warnT / WARN_S;
      carrot.rotation.z = -dir * 0.32 * Math.min(1, k * 3);
      y += Math.abs(Math.sin(k * Math.PI * 2)) * 0.22;
      chase.x += (laneCenterX(chase.lane) + dir * 0.35 - chase.x) * Math.min(1, dt * 6);
    } else {
      frame = ((race.runT * (trip ? 26 : 13)) | 0) % RUN_FRAMES;   // legs flail while tripping
      carrot.rotation.z = trip ? chase.side * 0.85 * trip : 0;
      y -= trip * 0.35;
    }
    carrotTex.offset.x = frame / CARROT_FRAMES;
    carrot.position.set(chase.x, y, z);
  }

  function tick(dt) {
    const racing = gameState === 'race' && !race.finished;
    if (racing) updateTurbo(dt);
    const e = racing ? eff() : 1;
    const v = SCROLL * e;                                // normalized depth/s
    const vw = racing ? v * K : 0;                       // world units/s

    if (racing) for (const s of scrollers) {
      s.position.z += vw * dt;
      if (s.position.z > WRAP_Z) s.position.z -= SPAN;
    }

    race.runT += dt * (racing ? e : 0.7);
    runTex.offset.x = ((race.runT * 14) | 0) % 6 / 6;
    hamster.position.y = 1.0 + Math.sin(race.runT * 26) * 0.035;
    if (race.leanUntil <= race.nowMs && hamMat.map !== runTex) {
      hamMat.map = runTex;
      hamMat.needsUpdate = true;
    }

    // roll forward: rungs under the hamster move backward (+Z, toward camera)
    wheel.rotation.x -= (racing ? vw * 0.32 : 2.5) * dt;

    if (race.tween) {
      const tw = race.tween;
      tw.p += dt / LANE_S;
      if (tw.p >= 1) { player.position.x = tw.to; race.tween = null; }
      else player.position.x = tw.from + (tw.to - tw.from) * Math.sin(tw.p * Math.PI / 2);
    }

    if (racing) updateRace(dt, e, v);

    // ease the world bend toward the active segment's target
    let seg = bendPlan[bendPlan.length - 1];
    for (const s of bendPlan) if (race.t < s.t) { seg = s; break; }
    const bendK = Math.min(1, dt * 1.8);
    bendNow.x += (seg.x * BEND_X - bendNow.x) * bendK;
    bendNow.y += (seg.y * BEND_Y - bendNow.y) * bendK;
    bendU.value.set(bendNow.x, bendNow.y);

    // the finish gate rolls in like an item and reaches the player at FINISH_T
    gate.position.z = -Math.max(0, FINISH_T - race.t) * GATE_SPEED;
    updateCarrot(dt, racing);
    updateStreaks(dt, vw);

    updateFx(dt);
    updateParticles(dt);

    // knocked obstacles tumble up and sideways, then return to the pool
    for (let i = flying.length - 1; i >= 0; i--) {
      const it = flying[i], k = it.knock;
      k.t += dt;
      k.vy -= 21 * dt;
      it.obj.position.x += k.vx * dt;
      it.obj.position.y += k.vy * dt;
      it.obj.position.z += k.vz * dt;
      it.obj.rotation.x += k.sx * dt;
      it.obj.rotation.z += k.sz * dt;
      if (k.t >= 0.8 || it.obj.position.y < -0.4) {
        it.obj.visible = false;
        it.obj.rotation.set(0, 0, 0);
        it.obj.position.y = 0;
        flying.splice(i, 1);
        pool[it.type].push(it);
      }
    }

    // hit reaction: the whole wheel hops and wobbles, dizzy stars orbit
    if (race.hitK >= 0) {
      race.hitK += dt;
      const k = race.hitK / 0.8;
      if (k >= 1) {
        race.hitK = -1;
        player.position.y = 0;
        player.rotation.set(0, 0, 0);
      } else {
        const d = 1 - k;
        player.position.y = Math.abs(Math.sin(k * 7.5)) * 0.42 * d;
        player.rotation.z = Math.sin(k * 11) * 0.5 * d;
        player.rotation.x = Math.sin(k * 8 + 0.8) * 0.3 * d;
      }
    }
    if (race.dizzyT > 0) {
      race.dizzyT -= dt;
      dizzy.visible = race.dizzyT > 0;
      dizzy.rotation.y += dt * 8;
    } else dizzy.visible = false;

    // the stumble slowdown reads in the camera too: FOV narrows (and widens
    // on a boost); wheel spin and road scroll already scale with eff()
    const fovT = baseFov * (racing && race.nowMs < race.stumbleUntil ? 0.85
      : racing && (race.nowMs < race.boostUntil || race.turbo) ? 1.06 : 1);
    camera.fov += (fovT - camera.fov) * Math.min(1, dt * 7);
    camera.updateProjectionMatrix();

    if (race.tintUntil >= 0 && race.nowMs > race.tintUntil) {
      hamMat.color.setHex(0xffffff);
      race.tintUntil = -1;
    }

    race.shakeT = Math.max(0, race.shakeT - dt);
    const sh = race.shakeT > 0 ? (race.shakeT / 0.38) * 0.3 : 0;
    camXsmooth += (player.position.x * 0.22 - camXsmooth) * Math.min(1, dt * 8);
    camera.position.set(
      camXsmooth + (sh ? (Math.random() - 0.5) * sh : 0),
      camY + (sh ? (Math.random() - 0.5) * sh : 0),
      camZ);
  }

  let last = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    tick(dt);
    renderer.render(scene, camera);
  });

  /* ---------- acceptance-test hook ---------- */
  window.__chomiczki = {
    THREE, camera, renderer, player,
    state: () => gameState,
    lane: () => race.lane,
    items: () => items.filter(i => i.active).map(i => ({ type: i.type, lane: i.lane, object: i.obj })),
    laneCenterX, laneBoundaryX,
    score: () => race.score,
    stumbles: () => race.stumbles,
    bendAt,
    finishGate: () => gate,
    playerZ: () => player.position.z,
    finished: () => race.finished,
    raceTime: () => race.t,
    clock: () => race.nowMs,
    boosting: () => race.nowMs < race.boostUntil,
    knocked: () => flying.map(i => i.obj),
    carrot: () => ({
      x: carrot.position.x, z: carrot.position.z, lane: chase.lane,
      visible: carrot.visible, laughing: chase.laughT > 0,
      warn: chase.warnT > 0, tripping: chase.tripT > 0,
    }),
    turbo: () => race.turbo,
    stumbling: () => race.nowMs < race.stumbleUntil,
    announces: () => announceCount,
  };
}
