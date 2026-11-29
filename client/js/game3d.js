import * as THREE from 'three';
import { GameClient } from './game.js';
import { TILE, T, ITEMS, VIEW_RADIUS, F, STORM } from '/shared/constants.js';
import { buildHunter, buildSheep, animateCharacter, setOpacity, disposeCharacter, mergeCharacter } from './models.js';

// Vista 3D. Reutiliza toda la lógica de red, entrada, HUD y minimapa de la versión 2D
// (GameClient) y solo reemplaza el render. 1 unidad del mundo = 1 casilla del servidor.

const TEAM_HEX = { red: '#f05252', blue: '#4c8dff', target: '#ffc53d' };
const VIS_RES = 8;              // píxeles de la máscara de visión por casilla
// Cámara: altura y retroceso por unidad de distancia (≈57° de inclinación; más baja, los muros tapan al jugador)
const CAM_UP = 0.95, CAM_BACK = 0.62;
const wx = (px) => px / TILE;   // píxeles del servidor → unidades del mundo
const RAIN_DROPS = 700, BOLT_SEGS = 8;

// Calidad gráfica automática: según la GPU se usa la versión alta (bordes suavizados con MSAA y
// materiales PBR) o la ligera (sin MSAA y con Lambert, mucho más barato en una GPU integrada).
// Las dos empiezan con sombras y resolución dinámica: si los cuadros tardan baja la resolución
// interna, si aún no alcanza apaga las sombras, y cuando sobra margen vuelve a subir.
const QUALITY = {
  alta: { aa: true, lambert: false },
  ligera: { aa: false, lambert: true },
};
const LOW_GPU = /intel|swiftshader|llvmpipe|mali|adreno|powervr|microsoft basic|radeon\(tm\) graphics/i;

// Nombre de la GPU que usa el navegador (para elegir la calidad automática)
export function gpuName() {
  try {
    const c = document.createElement('canvas');
    const g = c.getContext('webgl2') || c.getContext('webgl');
    if (!g) return '';
    const ext = g.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER));
    g.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch { return ''; }
}

function textSprite(text, { color = '#ffffff', size = 46, bg = 'rgba(8,12,24,.72)', font = '700' } = {}) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  g.font = `${font} ${size}px Inter, system-ui, sans-serif`;
  const w = Math.ceil(g.measureText(text).width) + size;
  c.width = w; c.height = Math.ceil(size * 1.6);
  g.font = `${font} ${size}px Inter, system-ui, sans-serif`;
  if (bg) { g.fillStyle = bg; const r = c.height / 2; g.beginPath(); g.roundRect(0, 0, c.width, c.height, r); g.fill(); }
  g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  const h = 0.3;
  sp.scale.set((h * c.width) / c.height, h, 1);
  sp.renderOrder = 20;
  return sp;
}

const emojiTexCache = new Map();
function emojiTexture(e) {
  if (emojiTexCache.has(e)) return emojiTexCache.get(e);
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.font = '96px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(e, 64, 70);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  emojiTexCache.set(e, tex);
  return tex;
}

let glowTex = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

// Brillo falso en lugar de luces puntuales: cada PointLight encarece el sombreado de todo
// el mapa (con 8 luces el juego bajaba de ~90 a ~50 FPS en una GPU integrada).
function glowSprite(color, size, opacity = 0.8) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }));
  sp.scale.setScalar(size);
  return sp;
}
function groundGlow(color, radius, opacity = 0.5) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2),
    new THREE.MeshBasicMaterial({ map: glowTexture(), color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }));
  m.rotation.x = -Math.PI / 2;
  return m;
}

export class GameClient3D extends GameClient {
  initRenderer() {
    this.root.querySelector('#game-canvas').style.display = 'none';
    // Lienzo nuevo en cada partida: el suavizado (MSAA) se fija al crear el contexto WebGL
    const old = this.root.querySelector('#game-canvas-3d');
    this.canvas = old.cloneNode(false);
    old.replaceWith(this.canvas);
    this.canvas.style.display = 'block';

    this.gpu = gpuName();
    this.qualityName = LOW_GPU.test(this.gpu) ? 'ligera' : 'alta';
    const Q = QUALITY[this.qualityName];
    this.lambert = Q.lambert;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: Q.aa, powerPreference: 'high-performance' });
    // Resolución interna: hasta 2x en pantallas densas; arranca donde quedó la partida anterior
    this.maxScale = Math.min(window.devicePixelRatio || 1, Q.aa ? 2 : 1.25);
    this.scaleKey = 'ato-scale';
    this.initScale();
    r.setPixelRatio(this.scale);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.outputColorSpace = THREE.SRGBColorSpace;

    const { P, E } = this.theme;
    const halloween = this.map.event === 'halloween';
    this.scene = new THREE.Scene();
    // Cielo y niebla según la temporada (Halloween los tiñe de morado)
    const skyCol = (halloween && E.sky) || P.sky, fogCol = (halloween && E.fog) || P.fog;
    this.scene.background = new THREE.Color(skyCol);
    this.scene.fog = new THREE.Fog(fogCol, 26, 62);
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 200);
    this.camDist = 11;
    this.camPos = null;

    this.hemi = new THREE.HemisphereLight(halloween ? '#9b86d6' : P.hemiSky, P.hemiGround, halloween ? 0.85 : 1.15);
    this.scene.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(halloween ? '#c9b0ff' : P.sun, halloween ? 1.1 : P.sunI * 0.8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024); // 2048 costaba ~25% de FPS en GPUs integradas
    Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 1, far: 60 });
    sun.shadow.bias = -0.0008;
    this.scene.add(sun, sun.target);

    // Máscara de visión: se dibuja cada cuadro y oscurece el mundo fuera del rango de tu equipo
    this.visCanvas = document.createElement('canvas');
    this.visCanvas.width = this.map.w * VIS_RES; this.visCanvas.height = this.map.h * VIS_RES;
    this.vctx = this.visCanvas.getContext('2d');
    this.visTex = new THREE.CanvasTexture(this.visCanvas);
    this.visTex.flipY = false;
    this.visUniforms = { uVis: { value: this.visTex }, uMapSize: { value: new THREE.Vector2(this.map.w, this.map.h) } };

    this.buildWorld();

    this.actors = new Map();
    this.itemObjs = new Map();
    this.trapObjs = new Map();
    this.smokeObjs = new Map();
    this.boltObjs = new Map();
    this.buildStorm();
    this.buildMarkers();
    this.warmUp();

    this.onWheel = (e) => { e.preventDefault(); this.camDist = Math.max(7, Math.min(24, this.camDist + Math.sign(e.deltaY) * 1.2)); };
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.clock = performance.now();
  }

  destroy() {
    super.destroy();
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.scene.traverse((o) => {
      if (o.geometry && !o.userData.sharedGeo) o.geometry.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) { m.map?.dispose?.(); m.dispose(); }
    });
    this.renderer.dispose();
    this.renderer.forceContextLoss(); // libera el contexto WebGL (los navegadores admiten pocos a la vez)
    this.canvas.style.display = 'none';
  }

  // Inyecta la máscara de visión en un material estándar
  applyVision(material) {
    material.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.visUniforms);
      sh.vertexShader = 'varying vec3 vVisWorld;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        vec4 visW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          visW = instanceMatrix * visW;
        #endif
        vVisWorld = (modelMatrix * visW).xyz;`);
      sh.fragmentShader = 'uniform sampler2D uVis;\nuniform vec2 uMapSize;\nvarying vec3 vVisWorld;\n' +
        sh.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>
        float visAmt = texture2D(uVis, vec2(vVisWorld.x / uMapSize.x, vVisWorld.z / uMapSize.y)).r;
        gl_FragColor.rgb *= mix(0.2, 1.0, visAmt);`);
    };
    return material;
  }

  // ---------- mundo estático ----------
  buildWorld() {
    const { w, h, tiles, forts } = this.map;
    const { P } = this.theme;
    const season = this.map.season, winter = season === 'invierno';
    const kindAt = (x, y) => this.kindAt(x, y);
    const hash = (a, b) => { let n = a * 374761393 + b * 668265263; n = (n ^ (n >>> 13)) * 1274126177; return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color(), eul = new THREE.Euler();
    // En calidad ligera se usa Lambert: mucho más barato por píxel que el PBR estándar
    const std = (color, extra = {}) => {
      if (!this.lambert) return this.applyVision(new THREE.MeshStandardMaterial({ color, roughness: 0.9, ...extra }));
      const { roughness, metalness, ...rest } = extra;
      return this.applyVision(new THREE.MeshLambertMaterial({ color, ...rest }));
    };
    const addInst = (geo, mat, list, place, opts = {}) => {
      if (!list.length) return null;
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((it, i) => { const c = place(it, i); mesh.setMatrixAt(i, c.m); if (c.color) mesh.setColorAt(i, col.set(c.color)); });
      mesh.castShadow = opts.cast !== false; mesh.receiveShadow = opts.receive !== false;
      this.scene.add(mesh);
      return mesh;
    };
    const M = (x, y, z, sx = 1, sy = 1, sz = 1, ry = 0) => { q.setFromEuler(eul.set(0, ry, 0)); return m4.compose(pos.set(x, y, z), q, sc.set(sx, sy, sz)).clone(); };

    // ----- Suelo pintado: césped/nieve de la temporada, agua, hielo, barro, puentes -----
    const px = 16;
    const gc = document.createElement('canvas'); gc.width = w * px; gc.height = h * px;
    const g = gc.getContext('2d');
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = tiles[y][x], k = kindAt(x, y);
      let c = P.grass[(x + y) % 2];
      if (v === T.FORT_RED) c = (x + y) % 2 ? '#6b2a33' : '#77303a';
      if (v === T.FORT_BLUE) c = (x + y) % 2 ? '#253f78' : '#2a4686';
      if (v === T.WATER) c = '#1f5d9e';
      if (v === T.ICE) c = '#a9d3ea';
      if (v === T.MUD) c = (x + y) % 2 ? '#5a3f26' : '#634529';
      if (v === T.WALL) c = winter ? '#cfd8e4' : '#3a3f33';
      if (k === '=') c = '#7a5532';
      g.fillStyle = c; g.fillRect(x * px, y * px, px, px);
      if (k === '=') { g.fillStyle = 'rgba(0,0,0,.25)'; for (let i = 0; i < 4; i++) g.fillRect(x * px + i * 4, y * px, 1, px); }
      if (v === T.FLOOR && k !== '=' && hash(x, y) < 0.14) {
        g.fillStyle = winter ? 'rgba(255,255,255,.5)' : season === 'otono' ? 'rgba(220,120,40,.5)' : season === 'primavera' ? ['#ffd1e3', '#fff3a6', '#ffffff'][Math.floor(hash(y, x) * 3)] : 'rgba(255,255,255,.08)';
        g.fillRect(x * px + 5, y * px + 7, 3, 3);
      }
    }
    for (const team of ['red', 'blue']) {
      const f = forts[team];
      g.strokeStyle = TEAM_HEX[team]; g.lineWidth = 3; g.setLineDash([8, 5]);
      g.strokeRect(f.x0 * px + 2, f.y0 * px + 2, (f.x1 - f.x0 + 1) * px - 4, (f.y1 - f.y0 + 1) * px - 4);
    }
    const groundTex = new THREE.CanvasTexture(gc);
    groundTex.colorSpace = THREE.SRGBColorSpace; groundTex.anisotropy = 4;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(w, h), std('#ffffff', { map: groundTex, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(w / 2, 0, h / 2); ground.receiveShadow = true;
    this.scene.add(ground);

    // ----- Agua (brillante, se anima) y hielo (pulido) -----
    const water = [], ice = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (tiles[y][x] === T.WATER) water.push([x, y]); else if (tiles[y][x] === T.ICE) ice.push([x, y]); }
    const plane = new THREE.PlaneGeometry(1, 1); plane.rotateX(-Math.PI / 2);
    this.waterMat = std('#3d8fd6', { transparent: true, opacity: 0.78, roughness: 0.12, metalness: 0.2, emissive: '#0d3a6a', emissiveIntensity: 0.4 });
    addInst(plane, this.waterMat, water, ([x, y]) => ({ m: M(x + 0.5, 0.05, y + 0.5) }), { cast: false });
    addInst(plane, std('#d8f0ff', { transparent: true, opacity: 0.55, roughness: 0.04, metalness: 0.3 }), ice, ([x, y]) => ({ m: M(x + 0.5, 0.03, y + 0.5) }), { cast: false });

    // ----- Muros según su tipo -----
    const byKind = {};
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (tiles[y][x] === T.WALL) (byKind[kindAt(x, y)] ||= []).push([x, y]);
    const stone = [...(byKind.s || []), ...(byKind.w || []), ...(byKind['.'] || []), ...(byKind['~'] || [])];
    const wallH = 1.5;
    addInst(new THREE.BoxGeometry(1, wallH, 1), std(P.wall), stone, ([x, y]) => ({ m: M(x + 0.5, wallH / 2, y + 0.5) }));
    addInst(new THREE.BoxGeometry(1.02, 0.12, 1.02), std(winter ? '#f2f6fb' : '#9aa6c2', { roughness: 0.7 }), stone, ([x, y]) => ({ m: M(x + 0.5, wallH + 0.05, y + 0.5) }));

    // Árboles: tronco + copa (cono en invierno con nieve; colores de otoño; flores en primavera)
    const trees = byKind.t || [];
    addInst(new THREE.CylinderGeometry(0.13, 0.18, 1.1, 7), std('#6b4426'), trees, ([x, y]) => ({ m: M(x + 0.5, 0.55, y + 0.5) }));
    const canopyGeo = winter ? new THREE.ConeGeometry(0.62, 1.7, 7) : new THREE.IcosahedronGeometry(0.62, 0);
    const canopyCols = season === 'otono' ? ['#d9822b', '#c4501f', '#e3a93b', '#b8461c'] : season === 'primavera' ? ['#22683a', '#e48bb3', '#2a7342', '#f2a7c8'] : winter ? ['#1f4a37', '#1b4231'] : ['#1d5a2a', '#236632', '#184d24'];
    // Las copas son oscuras y los arbustos claros: así un árbol (obstáculo) no se confunde con un escondite
    addInst(canopyGeo, std('#ffffff', { flatShading: true }), trees, ([x, y]) => {
      const s2 = 0.9 + hash(x, y) * 0.35;
      return { m: M(x + 0.5, winter ? 1.75 : 1.55, y + 0.5, s2, winter ? 1 : s2 * 1.15, s2, hash(y, x) * 6), color: canopyCols[Math.floor(hash(x * 3, y) * canopyCols.length)] };
    });
    if (winter) addInst(new THREE.ConeGeometry(0.34, 0.6, 7), std('#f4f8fc', { flatShading: true }), trees, ([x, y]) => ({ m: M(x + 0.5, 2.38, y + 0.5) }));

    // Rocas
    addInst(new THREE.DodecahedronGeometry(0.55, 0), std('#7a8090', { flatShading: true }), byKind.r || [], ([x, y]) => {
      const s2 = 0.85 + hash(x, y) * 0.3; return { m: M(x + 0.5, 0.4, y + 0.5, s2 * 1.05, s2 * 0.85, s2, hash(y, x) * 6) };
    });
    if (winter) addInst(new THREE.SphereGeometry(0.42, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), std('#f4f8fc'), byKind.r || [], ([x, y]) => ({ m: M(x + 0.5, 0.72, y + 0.5, 1, 0.5, 1) }));

    // Setos
    const hedgeCol = season === 'otono' ? '#6b7a2e' : winter ? '#2e5240' : season === 'primavera' ? '#3a8f4a' : '#2a6e38';
    addInst(new THREE.BoxGeometry(1, 1.7, 1), std(hedgeCol, { roughness: 1 }), byKind.h || [], ([x, y]) => ({ m: M(x + 0.5, 0.85, y + 0.5) }));
    addInst(new THREE.BoxGeometry(1.03, 0.14, 1.03), std(winter ? '#f4f8fc' : hedgeCol, { roughness: 1 }), byKind.h || [], ([x, y]) => ({ m: M(x + 0.5, 1.72, y + 0.5) }));

    // Graneros: paredes rojas con franja blanca y techo oscuro
    addInst(new THREE.BoxGeometry(1, 2.2, 1), std('#a3302e'), byKind.b || [], ([x, y]) => ({ m: M(x + 0.5, 1.1, y + 0.5) }));
    addInst(new THREE.BoxGeometry(1.04, 0.16, 1.04), std('#eee6d6'), byKind.b || [], ([x, y]) => ({ m: M(x + 0.5, 2.0, y + 0.5) }));
    addInst(new THREE.BoxGeometry(1.06, 0.25, 1.06), std(winter ? '#f4f8fc' : '#3d2b22'), byKind.b || [], ([x, y]) => ({ m: M(x + 0.5, 2.32, y + 0.5) }));

    // Cercas: postes y dos tablones en la dirección de la cerca
    const fences = byKind.f || [];
    const isW = (x, y) => tiles[y]?.[x] === T.WALL;
    addInst(new THREE.BoxGeometry(0.2, 1.1, 0.2), std('#6b4224'), fences, ([x, y]) => ({ m: M(x + 0.5, 0.55, y + 0.5) }));
    const rails = [];
    for (const [x, y] of fences) {
      const hz = isW(x - 1, y) || isW(x + 1, y), vt = isW(x, y - 1) || isW(x, y + 1);
      if (hz || !vt) { rails.push([x, y, 0, 0.42]); rails.push([x, y, 0, 0.82]); }
      if (vt) { rails.push([x, y, 1, 0.42]); rails.push([x, y, 1, 0.82]); }
    }
    addInst(new THREE.BoxGeometry(1.02, 0.14, 0.08), std('#9a6a3c'), rails, ([x, y, r, hy]) => ({ m: M(x + 0.5, hy, y + 0.5, 1, 1, 1, r ? Math.PI / 2 : 0) }));

    // ----- Escondites -----
    const hides = {};
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (tiles[y][x] === T.BUSH) (hides[kindAt(x, y)] ||= []).push([x, y]);
    const bushes = [...(hides.g || []), ...(hides.n || []), ...(hides.p || []), ...(hides['.'] || [])];
    const per = 3, bushList = [];
    for (const [x, y] of bushes) for (let k = 0; k < per; k++) bushList.push([x, y, k]);
    addInst(new THREE.IcosahedronGeometry(0.42, 1), std('#ffffff', { roughness: 0.95, flatShading: true }), bushList, ([x, y, k]) => {
      const r1 = hash(x * 3 + k, y), r2 = hash(x, y * 5 + k), r3 = hash(x + k * 7, y + k), s2 = 0.95 + r3 * 0.45;
      return { m: M(x + 0.25 + r1 * 0.5, 0.42 + r3 * 0.18, y + 0.25 + r2 * 0.5, s2, s2 * (0.85 + r1 * 0.3), s2, r2 * 6), color: P.bush[Math.floor(r1 * P.bush.length)] };
    });
    // Nieve sobre los arbustos / flores en primavera
    const snowy = winter ? bushes : [];
    addInst(new THREE.SphereGeometry(0.36, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), std('#f4f8fc'), snowy, ([x, y]) => ({ m: M(x + 0.5, 0.78, y + 0.5, 1.1, 0.55, 1.1) }), { cast: false });
    const flowers = [];
    for (const [x, y] of hides.p || []) for (let k = 0; k < 6; k++) flowers.push([x, y, k]);
    addInst(new THREE.IcosahedronGeometry(0.07, 0), std('#ffffff', { emissive: '#3a1a28', emissiveIntensity: 0.3 }), flowers, ([x, y, k]) => {
      const a = hash(x + k, y) * 6.28, r = 0.2 + hash(y, x + k) * 0.25;
      return { m: M(x + 0.5 + Math.cos(a) * r, 0.75 + hash(k, x) * 0.2, y + 0.5 + Math.sin(a) * r), color: P.blossom ? P.blossom[k % P.blossom.length] : '#ffffff' };
    }, { cast: false });
    // Bayas rojas sobre los arbustos (salvo en invierno): distinguen el escondite de un árbol
    const berries = [];
    if (!winter) for (const [x, y] of [...(hides.g || []), ...(hides.n || []), ...(hides['.'] || [])]) for (let k = 0; k < 5; k++) berries.push([x, y, k]);
    addInst(new THREE.IcosahedronGeometry(0.06, 1), std('#d6283a', { roughness: 0.4, emissive: '#5a0010', emissiveIntensity: 0.4 }), berries, ([x, y, k]) => {
      const a = hash(x + k * 3, y) * 6.28, r = 0.18 + hash(y + k, x) * 0.2;
      return { m: M(x + 0.5 + Math.cos(a) * r, 0.62 + hash(k, y) * 0.16, y + 0.5 + Math.sin(a) * r) };
    }, { cast: false });
    // Pacas de heno (cilindros acostados)
    const hayGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.9, 12); hayGeo.rotateZ(Math.PI / 2);
    addInst(hayGeo, std('#d9b44a', { roughness: 1 }), hides.y || [], ([x, y]) => ({ m: M(x + 0.5, 0.42, y + 0.5, 1, 1, 1, hash(x, y) < 0.5 ? 0 : Math.PI / 2) }));
    if (winter) addInst(new THREE.BoxGeometry(0.85, 0.08, 0.5), std('#f4f8fc'), hides.y || [], ([x, y]) => ({ m: M(x + 0.5, 0.86, y + 0.5) }), { cast: false });
    // Montones de hojas
    const leafList = [];
    for (const [x, y] of hides.l || []) for (let k = 0; k < 4; k++) leafList.push([x, y, k]);
    addInst(new THREE.IcosahedronGeometry(0.4, 0), std('#ffffff', { flatShading: true, roughness: 1 }), leafList, ([x, y, k]) => {
      const r1 = hash(x * 5 + k, y), r2 = hash(x, y * 7 + k);
      return { m: M(x + 0.2 + r1 * 0.6, 0.22, y + 0.2 + r2 * 0.6, 1.1, 0.55 + r2 * 0.25, 1.1, r1 * 6), color: ['#d9822b', '#c4501f', '#e3a93b', '#a83a1e'][k] };
    });

    // ----- Decoración de eventos -----
    this.eventLights = [];
    const deco = this.map.deco || [];
    const pumpkins = deco.filter((d) => d.type === 'pumpkin'), gifts = deco.filter((d) => d.type === 'gift'), xtrees = deco.filter((d) => d.type === 'xmastree');
    const pGeo = new THREE.SphereGeometry(0.32, 10, 8); pGeo.scale(1.2, 0.85, 1.2);
    addInst(pGeo, std('#e8741c', { emissive: '#ff6a00', emissiveIntensity: 0.35, flatShading: true }), pumpkins, (d) => ({ m: M(d.x + 0.5, 0.27, d.y + 0.5, 1, 1, 1, d.v) }));
    addInst(new THREE.CylinderGeometry(0.04, 0.05, 0.14, 5), std('#3d7a2a'), pumpkins, (d) => ({ m: M(d.x + 0.5, 0.58, d.y + 0.5) }), { cast: false });
    // Caras brillantes: pequeños planos amarillos al frente
    addInst(new THREE.PlaneGeometry(0.3, 0.14), new THREE.MeshBasicMaterial({ color: '#ffd25a', side: THREE.DoubleSide }), pumpkins, (d) => ({ m: M(d.x + 0.5, 0.3, d.y + 0.5 + 0.39) }), { cast: false });
    pumpkins.forEach((d) => {
      const gl = glowSprite('#ff8a1a', 1.5, 0.7); gl.position.set(d.x + 0.5, 0.45, d.y + 0.5);
      const pool = groundGlow('#ff7a10', 1.6, 0.45); pool.position.set(d.x + 0.5, 0.02, d.y + 0.5);
      this.scene.add(gl, pool); this.eventLights.push(gl);
    });
    addInst(new THREE.BoxGeometry(0.5, 0.42, 0.5), std('#ffffff'), gifts, (d) => ({ m: M(d.x + 0.5, 0.21, d.y + 0.5, 1, 1, 1, d.v), color: ['#e23d3d', '#2f9e5a', '#3a6fe0', '#c94bd6'][d.v] }));
    addInst(new THREE.BoxGeometry(0.53, 0.45, 0.1), std('#ffd84a', { metalness: 0.4, roughness: 0.4 }), gifts, (d) => ({ m: M(d.x + 0.5, 0.22, d.y + 0.5, 1, 1, 1, d.v) }), { cast: false });
    for (const d of xtrees) {
      for (let i = 0; i < 3; i++) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.9 - i * 0.22, 1.1, 8), std('#1f6b3a', { flatShading: true }));
        cone.position.set(d.x + 0.5, 0.8 + i * 0.6, d.y + 0.5); cone.castShadow = true; this.scene.add(cone);
      }
      const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.18), new THREE.MeshBasicMaterial({ color: '#ffd84a' }));
      star.position.set(d.x + 0.5, 2.55, d.y + 0.5); this.scene.add(star);
      const gl = glowSprite('#ffd27a', 1.6, 0.8); gl.position.set(d.x + 0.5, 2.55, d.y + 0.5);
      const pool = groundGlow('#ffd27a', 2.2, 0.35); pool.position.set(d.x + 0.5, 0.02, d.y + 0.5);
      this.scene.add(gl, pool);
    }

    // ----- Fuertes: mástil, bandera y luz del equipo -----
    this.flags = []; this.fortLabels = [];
    for (const team of ['red', 'blue']) {
      const f = forts[team];
      const cx = wx(f.cx), cz = wx(f.cy);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 3, 8), new THREE.MeshStandardMaterial({ color: '#dddddd', metalness: 0.6, roughness: 0.3 }));
      pole.position.set(cx, 1.5, cz); pole.castShadow = true;
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.65, 8, 1),
        new THREE.MeshStandardMaterial({ color: TEAM_HEX[team], side: THREE.DoubleSide, emissive: TEAM_HEX[team], emissiveIntensity: 0.35 }));
      flag.position.set(cx + 0.58, 2.6, cz); flag.castShadow = true;
      this.flags.push(flag);
      const light = groundGlow(TEAM_HEX[team], 3.5, 0.55);
      light.position.set(cx, 0.03, cz);
      const label = textSprite(`FUERTE ${team === 'red' ? 'ROJO' : 'AZUL'}`, { color: TEAM_HEX[team], size: 52, font: '800' });
      label.position.set(cx, 4.2, cz); label.scale.multiplyScalar(1.6);
      this.fortLabels.push({ label, f });
      this.scene.add(pole, flag, light, label);
    }

    this.buildParticles();
  }

  // Partículas de temporada alrededor de la cámara: nieve, hojas, pétalos o luciérnagas
  buildParticles() {
    const kind = this.theme.P.particles;
    const N = kind === 'fireflies' ? 120 : 650;
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d');
    if (kind === 'snow') { const gr = g.createRadialGradient(16, 16, 1, 16, 16, 14); gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 32, 32); }
    else if (kind === 'fireflies') { const gr = g.createRadialGradient(16, 16, 1, 16, 16, 15); gr.addColorStop(0, '#fff7c2'); gr.addColorStop(0.3, 'rgba(255,230,120,.8)'); gr.addColorStop(1, 'rgba(255,220,100,0)'); g.fillStyle = gr; g.fillRect(0, 0, 32, 32); }
    else { g.fillStyle = kind === 'leaves' ? '#e08a2c' : '#ffc2da'; g.beginPath(); g.ellipse(16, 16, 13, 7, 0.6, 0, Math.PI * 2); g.fill(); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.BufferGeometry();
    const arr = new Float32Array(N * 3);
    this.partSeed = new Float32Array(N);
    for (let i = 0; i < N; i++) { arr[i * 3] = (Math.random() - 0.5) * 40; arr[i * 3 + 1] = Math.random() * 6.5; arr[i * 3 + 2] = (Math.random() - 0.5) * 32; this.partSeed[i] = Math.random() * 10; }
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const size = { snow: 0.16, leaves: 0.3, petals: 0.2, fireflies: 0.35 }[kind];
    this.particles = new THREE.Points(geo, new THREE.PointsMaterial({
      map: tex, size, transparent: true, depthWrite: false, sizeAttenuation: true,
      blending: kind === 'fireflies' ? THREE.AdditiveBlending : THREE.NormalBlending, fog: true,
    }));
    this.particles.userData.kind = kind;
    this.particles.frustumCulled = false;
    this.scene.add(this.particles);
  }

  updateParticles(dt, t, cx, cz) {
    const p = this.particles; if (!p) return;
    const kind = p.userData.kind, a = p.geometry.attributes.position.array, sd = this.partSeed;
    p.position.set(cx, 0, cz);
    for (let i = 0; i < sd.length; i++) {
      const k = i * 3, s0 = sd[i];
      if (kind === 'snow') { a[k + 1] -= dt * (0.9 + (s0 % 1) * 0.6); a[k] += Math.sin(t + s0) * dt * 0.3; }
      else if (kind === 'leaves') { a[k + 1] -= dt * (1.1 + (s0 % 1)); a[k] += (Math.sin(t * 1.4 + s0) * 0.8 + 0.4) * dt; a[k + 2] += Math.cos(t + s0) * dt * 0.4; }
      else if (kind === 'petals') { a[k + 1] -= dt * (0.6 + (s0 % 1) * 0.5); a[k] += (Math.sin(t * 2 + s0) * 0.6 + 0.3) * dt; }
      else { a[k] += Math.sin(t * 0.6 + s0) * dt * 0.5; a[k + 1] = 0.6 + ((s0 * 1.7) % 2.2) + Math.sin(t + s0) * 0.3; a[k + 2] += Math.cos(t * 0.5 + s0) * dt * 0.5; }
      if (a[k + 1] < 0) a[k + 1] += 6.5;
      if (a[k] > 20) a[k] -= 40; else if (a[k] < -20) a[k] += 40;
      if (a[k + 2] > 16) a[k + 2] -= 32; else if (a[k + 2] < -16) a[k + 2] += 32;
    }
    p.geometry.attributes.position.needsUpdate = true;
    if (kind === 'fireflies') p.material.opacity = 0.65 + 0.35 * Math.sin(t * 3);
  }

  buildMarkers() {
    // Anillo bajo tus pies
    this.meRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.52, 32), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85 }));
    this.meRing.rotation.x = -Math.PI / 2; this.meRing.position.y = 0.03;
    this.scene.add(this.meRing);

    // Flechas que orbitan alrededor de ti y apuntan al Objetivo / a tu fuerte
    const arrowGeo = new THREE.ConeGeometry(0.16, 0.42, 4);
    arrowGeo.rotateX(Math.PI / 2);
    this.pointerTarget = new THREE.Mesh(arrowGeo, new THREE.MeshBasicMaterial({ color: TEAM_HEX.target }));
    this.pointerFort = new THREE.Mesh(arrowGeo, new THREE.MeshBasicMaterial({ color: this.team ? TEAM_HEX[this.team] : '#ffffff' }));
    this.scene.add(this.pointerTarget, this.pointerFort);

    // Pulso de revelación y última posición conocida
    this.revealRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 6, 40), new THREE.MeshBasicMaterial({ color: '#c084fc', transparent: true }));
    this.revealRing.rotation.x = Math.PI / 2;
    this.lastSeenMark = new THREE.Group();
    const q = textSprite('?', { color: '#ffc53d', size: 70, bg: null, font: '900' });
    q.position.y = 1.2; q.scale.multiplyScalar(1.6);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.62, 28), new THREE.MeshBasicMaterial({ color: '#ffc53d', transparent: true, opacity: 0.7 }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.04;
    this.lastSeenMark.add(q, ring);
    this.scene.add(this.revealRing, this.lastSeenMark);
  }

  // Compila de antemano todos los shaders. Si no, cada personaje, objeto, trampa o humo
  // que aparece por primera vez congela la imagen mientras el navegador compila su shader.
  warmUp() {
    for (const id of this.roster.keys()) this.actorFor(id);
    this.updateWorldObjects({
      items: Object.keys(ITEMS).map((type, i) => ({ id: -1 - i, type, x: 0, y: 0 })),
      traps: [{ id: -1, x: 0, y: 0 }],
      smokes: [{ id: -1, x: 0, y: 0, r: ITEMS.smoke.radius, left: 5 }],
      storm: { bolts: [{ id: -1, x: 0, y: 0, left: 1 }] },
    }, 0);
    // Las muestras se quedan ocultas en la escena para que sus shaders no se liberen
    const samples = [...this.itemObjs.values(), ...this.trapObjs.values(), ...this.smokeObjs.values(), ...this.boltObjs.values()];
    this.itemObjs.clear(); this.trapObjs.clear(); this.smokeObjs.clear(); this.boltObjs.clear();
    const hidden = [];
    this.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    this.renderer.compile(this.scene, this.camera);
    for (const o of hidden) o.visible = false;
    for (const o of samples) o.visible = false;
  }

  // ---------- actores ----------
  actorFor(id) {
    let a = this.actors.get(id);
    const info = this.roster.get(id);
    if (!info) return null;
    if (a && a.name === info.name) return a;
    if (a) { this.scene.remove(a.root); disposeCharacter(a.ch); }

    const root = new THREE.Group();
    root.scale.setScalar(1.3); // un poco más grandes que la casilla de colisión para que se lean bien
    const ch = mergeCharacter(info.role === 'target' ? buildSheep(info.custom || {}) : buildHunter(info.custom || {}, TEAM_HEX[info.team]));
    root.add(ch.group);
    // Disco de color de equipo bajo los pies (identifica rápido a cada bando)
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.4, 24),
      new THREE.MeshBasicMaterial({ color: info.role === 'target' ? TEAM_HEX.target : TEAM_HEX[info.team], transparent: true, opacity: 0.45 }));
    disc.rotation.x = -Math.PI / 2; disc.position.y = 0.02; disc.userData.keepOpacity = true;
    root.add(disc);
    const label = textSprite(info.name + (id === this.you ? ' (tú)' : ''), { color: info.role === 'target' ? '#ffd56b' : TEAM_HEX[info.team] });
    label.position.y = ch.height + 0.35;
    root.add(label);

    // Efectos (se muestran según las banderas del snapshot)
    const fx = {};
    fx.shield = new THREE.Mesh(new THREE.SphereGeometry(0.75, 20, 14), new THREE.MeshBasicMaterial({ color: '#7dd3fc', transparent: true, opacity: 0.22, depthWrite: false }));
    fx.shield.position.y = 0.55;
    fx.slow = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.04, 6, 24), new THREE.MeshBasicMaterial({ color: '#93c5fd' }));
    fx.slow.rotation.x = Math.PI / 2; fx.slow.position.y = 0.15;
    fx.root = new THREE.Sprite(new THREE.SpriteMaterial({ map: emojiTexture('🕸️'), transparent: true }));
    fx.root.scale.setScalar(0.9); fx.root.position.y = 0.3;
    fx.stun = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const st = new THREE.Mesh(new THREE.OctahedronGeometry(0.08), new THREE.MeshBasicMaterial({ color: '#ffe066' }));
      st.position.set(Math.cos((i * Math.PI * 2) / 3) * 0.32, 0, Math.sin((i * Math.PI * 2) / 3) * 0.32);
      fx.stun.add(st);
    }
    fx.stun.position.y = ch.height + 0.1;
    fx.tackle = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.62, 28), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, side: THREE.DoubleSide }));
    fx.tackle.rotation.x = -Math.PI / 2; fx.tackle.position.y = 0.1;
    // Brillo de velocidad sin luz real: encender/apagar luces obliga a recompilar todos los shaders
    fx.speed = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#ffe680', transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
    fx.speed.scale.setScalar(1.6); fx.speed.position.y = 0.6;
    for (const o of Object.values(fx)) { o.visible = false; o.userData.keepOpacity = true; root.add(o); }
    for (const o of [fx.shield, fx.slow, fx.tackle]) o.traverse((n) => { n.userData.keepOpacity = true; });

    a = { root, ch, label, disc, fx, name: info.name, info, yaw: 0, prev: null, moving: 0 };
    this.actors.set(id, a);
    this.scene.add(root);
    return a;
  }

  updateActors(s, t, dt) {
    const seen = new Set();
    for (const p of s.players) {
      const a = this.actorFor(p.id); if (!a) continue;
      seen.add(p.id);
      const f = p.f, x = wx(p.x), z = wx(p.y);
      const carried = !!(f & F.CARRIED);
      // Orientación según el movimiento
      if (a.prev) {
        const dx = x - a.prev.x, dz = z - a.prev.z, d = Math.hypot(dx, dz);
        const sp = d / Math.max(dt, 1e-3);
        a.moving = a.moving * 0.8 + (sp > 0.6 ? 1 : 0) * 0.2;
        if (d > 0.004 && !carried) a.yawTarget = Math.atan2(dx, dz);
      }
      a.prev = { x, z };
      if (a.yawTarget !== undefined) {
        let diff = a.yawTarget - a.yaw;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        a.yaw += diff * Math.min(1, dt * 12);
      }
      a.root.visible = true;
      a.root.position.set(x, 0, z);
      a.ch.group.rotation.set(0, a.yaw, 0);
      a.ch.group.position.y = 0;
      if (carried) {
        // La oveja va cargada sobre la cabeza del cazador y patalea
        const struggle = p.id === this.you && this.latest?.me ? this.latest.me.struggle : 0.3;
        a.ch.group.position.y = 1.35;
        a.ch.group.rotation.set(0, a.yaw + Math.PI / 2, Math.PI + Math.sin(t * 18) * 0.15 * (0.4 + struggle));
        a.ch.group.position.y += 0.45;
      }
      a.disc.visible = !carried;
      a.label.position.y = carried ? 2.6 : a.ch.height + 0.35;
      animateCharacter(a.ch, t, carried ? true : a.moving > 0.5 && !(f & (F.STUN | F.ROOT)));

      const isAlly = a.info.role === 'hunter' && a.info.team === this.team && this.role !== 'target';
      let op = 1;
      if (f & F.INVIS) op = 0.35;
      else if (f & F.IMMUNE) op = 0.55 + 0.35 * Math.sin(t * 14);
      setOpacity(a.ch, op);
      a.disc.material.opacity = (f & F.BUSH) && (isAlly || p.id === this.you) ? 0.8 : 0.45;

      a.fx.shield.visible = !!(f & F.SHIELD);
      a.fx.slow.visible = !!(f & F.SLOW);
      a.fx.root.visible = !!(f & F.ROOT);
      a.fx.stun.visible = !!(f & F.STUN);
      if (f & F.STUN) a.fx.stun.rotation.y = t * 5;
      a.fx.speed.visible = !!(f & F.SPEED);
      a.fx.tackle.visible = !!(f & F.TACKLE);
      if (f & F.TACKLE) { const k = (t * 4) % 1; a.fx.tackle.scale.setScalar(1 + k * 1.2); a.fx.tackle.material.opacity = 1 - k; }

      // Emote sobre la cabeza
      const em = this.activeEmote(p.id);
      if (em && !a.emote) {
        a.emote = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
        a.emote.scale.setScalar(0.95);
        a.root.add(a.emote);
      }
      if (a.emote) {
        a.emote.visible = !!em;
        if (em) {
          const tex = emojiTexture(em.icon);
          if (a.emote.material.map !== tex) { a.emote.material.map = tex; a.emote.material.needsUpdate = true; }
          a.emote.position.y = a.label.position.y + 0.75 + Math.sin(t * 6) * 0.05;
        }
      }
    }
    for (const [id, a] of this.actors) if (!seen.has(id)) { a.root.visible = false; a.prev = null; }
  }

  // ---------- objetos, trampas y humo ----------
  syncSet(map, list, create, update) {
    const ids = new Set();
    for (const o of list) {
      ids.add(o.id);
      let obj = map.get(o.id);
      if (!obj) { obj = create(o); map.set(o.id, obj); this.scene.add(obj); }
      update(obj, o);
    }
    for (const [id, obj] of map) if (!ids.has(id)) {
      this.scene.remove(obj);
      obj.traverse((n) => { n.geometry?.dispose(); if (n.material && !n.material.map) n.material.dispose(); else n.material?.dispose(); });
      map.delete(id);
    }
  }

  updateWorldObjects(s, t) {
    this.syncSet(this.itemObjs, s.items, (it) => {
      const g = new THREE.Group();
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: emojiTexture(ITEMS[it.type].icon), transparent: true }));
      sp.scale.setScalar(0.75); sp.name = 'icon';
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.36, 0.08, 16), new THREE.MeshStandardMaterial({ color: '#e8edf8', emissive: '#7aa2ff', emissiveIntensity: 0.6 }));
      base.position.y = 0.04;
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#bcd0ff', transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending }));
      glow.scale.setScalar(1.4); glow.position.y = 0.6;
      g.add(sp, base, glow);
      g.position.set(wx(it.x), 0, wx(it.y));
      return g;
    }, (g, it) => { g.getObjectByName('icon').position.y = 0.75 + Math.sin(t * 3 + it.id) * 0.12; });

    this.syncSet(this.trapObjs, s.traps, (tr) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), new THREE.MeshBasicMaterial({ map: emojiTexture('🕸️'), transparent: true, opacity: 0.75, depthWrite: false }));
      m.rotation.x = -Math.PI / 2; m.position.set(wx(tr.x), 0.04, wx(tr.y));
      return m;
    }, () => {});

    this.syncSet(this.smokeObjs, s.smokes, (sm) => {
      const g = new THREE.Group();
      const r = wx(sm.r);
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2, d = i === 0 ? 0 : r * 0.55;
        const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(r * 0.55, 1),
          new THREE.MeshStandardMaterial({ color: '#c3c9d6', transparent: true, opacity: 0.55, roughness: 1, depthWrite: false, flatShading: true }));
        puff.position.set(Math.cos(a) * d, r * 0.35 + (i % 3) * 0.2, Math.sin(a) * d);
        g.add(puff);
      }
      g.position.set(wx(sm.x), 0, wx(sm.y));
      return g;
    }, (g, sm) => {
      const a = Math.min(1, sm.left / 1.5);
      g.children.forEach((c, i) => { c.material.opacity = 0.55 * a; c.rotation.y = t * 0.3 + i; });
    });

    this.syncBoltMarks(s.storm?.bolts || [], t);
  }

  // ---------- tormenta ----------
  buildStorm() {
    this.stormBase = { bg: this.scene.background.clone(), fog: this.scene.fog.color.clone(), hemi: this.hemi.intensity, sun: this.sun.intensity };
    this.stormSky = new THREE.Color('#2f3846');
    this.flashCol = new THREE.Color('#dfe8ff');
    // Lluvia: segmentos alrededor del jugador (solo se actualizan mientras llueve)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RAIN_DROPS * 6), 3));
    this.rainDrops = new Float32Array(RAIN_DROPS * 3);
    for (let i = 0; i < RAIN_DROPS; i++) {
      this.rainDrops[i * 3] = (Math.random() - 0.5) * 36; this.rainDrops[i * 3 + 1] = Math.random() * 9; this.rainDrops[i * 3 + 2] = (Math.random() - 0.5) * 30;
    }
    this.rain = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: '#b4cdf0', transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.rain.frustumCulled = false; this.rain.visible = false;
    this.scene.add(this.rain);
    // Rayos: unos pocos que se reutilizan; cada uno es una línea quebrada de cilindros finos y un brillo en el suelo
    const seg = new THREE.CylinderGeometry(0.14, 0.14, 1, 5);
    this.boltPool = Array.from({ length: 3 }, () => {
      const g = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({ color: '#f2f6ff', transparent: true, depthWrite: false, fog: false });
      for (let i = 0; i < BOLT_SEGS; i++) g.add(new THREE.Mesh(seg, mat));
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#a9c8ff', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
      glow.scale.setScalar(5.5); g.add(glow);
      g.visible = false; g.userData.mat = mat; g.userData.glow = glow;
      this.scene.add(g);
      return g;
    });
    this.boltNext = 0;
  }

  // Coloca un rayo del grupo en el punto del impacto
  placeBolt(g, e) {
    const x = wx(e.x), z = wx(e.y), pts = [];
    for (let i = 0; i <= BOLT_SEGS; i++) {
      const f = i / BOLT_SEGS, last = i === BOLT_SEGS;
      pts.push(new THREE.Vector3(
        x + (last ? 0 : this.boltJitter(e, i) * 1.4 * (1 - f * 0.6) + (1 - f) * 1.2),
        8 * (1 - f),
        z + (last ? 0 : this.boltJitter(e, i + 40) * 1.4 * (1 - f * 0.6)),
      ));
    }
    const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3();
    for (let i = 0; i < BOLT_SEGS; i++) {
      const m = g.children[i], a = pts[i], b = pts[i + 1];
      dir.subVectors(b, a); const len = dir.length(); dir.divideScalar(len || 1);
      m.position.addVectors(a, b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(up, dir);
      m.scale.set(1, len, 1);
    }
    g.userData.glow.position.set(x, 0.5, z);
  }

  updateStorm3D(s, t, dt, mx, mz) {
    const k = this.stormK, B = this.stormBase, now = performance.now();
    // Cielo, niebla y luz más oscuros; destello al caer un rayo
    const flash = this.lastStrikeAt ? Math.max(0, 1 - (now - this.lastStrikeAt) / 260) * this.lastStrikeK : 0;
    if (k !== this.appliedK || flash > 0 || this.appliedFlash > 0) {
      this.scene.background.copy(B.bg).lerp(this.stormSky, k * 0.85).lerp(this.flashCol, flash * 0.6);
      this.scene.fog.color.copy(B.fog).lerp(this.stormSky, k * 0.8).lerp(this.flashCol, flash * 0.4);
      this.scene.fog.near = 26 - 10 * k; this.scene.fog.far = 62 - 22 * k;
      this.hemi.intensity = B.hemi * (1 - 0.35 * k) + 1.8 * flash;
      this.sun.intensity = B.sun * (1 - 0.6 * k);
      this.appliedK = k; this.appliedFlash = flash;
    }
    // Lluvia inclinada por el viento
    this.rain.visible = k > 0.01;
    if (this.rain.visible) {
      const w = this.windVis || { x: 0, y: 0 };
      const vx = wx(w.x) * 4, vz = wx(w.y) * 4, vy = -16, L = 0.045;
      const d = this.rainDrops, a = this.rain.geometry.attributes.position.array;
      for (let i = 0; i < RAIN_DROPS; i++) {
        const j = i * 3, o = i * 6;
        d[j] += vx * dt; d[j + 1] += vy * dt; d[j + 2] += vz * dt;
        if (d[j + 1] < 0) { d[j + 1] += 9; d[j] = (Math.random() - 0.5) * 36; d[j + 2] = (Math.random() - 0.5) * 30; }
        if (d[j] > 18) d[j] -= 36; else if (d[j] < -18) d[j] += 36;
        if (d[j + 2] > 15) d[j + 2] -= 30; else if (d[j + 2] < -15) d[j + 2] += 30;
        const x = mx + d[j], y = d[j + 1], z = mz + 3 + d[j + 2];
        a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = x - vx * L; a[o + 4] = y - vy * L; a[o + 5] = z - vz * L;
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
      this.rain.material.opacity = 0.55 * k;
    }
    // Rayos que acaban de caer
    this.boltFx = this.boltFx.filter((e) => now - e.at < 300);
    for (const e of this.boltFx) {
      if (e.slot !== undefined) continue;
      e.slot = this.boltNext; this.boltNext = (this.boltNext + 1) % this.boltPool.length;
      this.placeBolt(this.boltPool[e.slot], e);
    }
    this.boltPool.forEach((g, i) => {
      const e = this.boltFx.findLast((x) => x.slot === i);
      g.visible = !!e;
      if (e) { const a = 1 - (now - e.at) / 300; g.userData.mat.opacity = a; g.userData.glow.material.opacity = a; }
    });
  }

  // Marcas en el suelo donde caerá un rayo (se ven aunque estén fuera de tu visión)
  syncBoltMarks(bolts, t) {
    const BR = wx(STORM.boltRadius);
    this.syncSet(this.boltObjs, bolts, (b) => {
      const g = new THREE.Group();
      const disk = new THREE.Mesh(new THREE.CircleGeometry(BR, 32), new THREE.MeshBasicMaterial({ color: '#ffd34d', transparent: true, opacity: 0.2, depthWrite: false }));
      const ring = new THREE.Mesh(new THREE.RingGeometry(BR * 0.88, BR, 40), new THREE.MeshBasicMaterial({ color: '#ffe066', transparent: true, depthWrite: false }));
      disk.rotation.x = ring.rotation.x = -Math.PI / 2; disk.position.y = 0.05; ring.position.y = 0.06;
      const icon = new THREE.Sprite(new THREE.SpriteMaterial({ map: emojiTexture('⚡'), transparent: true, depthWrite: false }));
      icon.scale.setScalar(0.9);
      g.add(disk, ring, icon);
      g.userData.parts = { disk, ring, icon };
      g.position.set(wx(b.x), 0, wx(b.y));
      return g;
    }, (g, b) => {
      const u = 1 - Math.min(1, b.left / STORM.boltWarn), { disk, ring, icon } = g.userData.parts;
      disk.material.color.setRGB(1, 0.85 - 0.6 * u, 0.2); disk.material.opacity = 0.15 + 0.3 * u;
      ring.material.color.setRGB(1, 0.9 - 0.5 * u, 0.3); ring.material.opacity = 0.55 + 0.45 * Math.abs(Math.sin(t * (6 + 10 * u)));
      icon.position.y = 1.3 + Math.sin(t * 8) * 0.1;
    });
  }

  // ---------- máscara de visión ----------
  drawVision(s) {
    const g = this.vctx, k = VIS_RES;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#000'; g.fillRect(0, 0, this.visCanvas.width, this.visCanvas.height);
    g.globalCompositeOperation = 'lighter';
    const viewers = this.role === 'target'
      ? s.players.filter((p) => p.id === this.you)
      : s.players.filter((p) => { const i = this.roster.get(p.id); return i && i.role === 'hunter' && i.team === this.team; });
    for (const v of viewers) {
      const info = this.roster.get(v.id), r = wx(VIEW_RADIUS[info.role] * this.visionMul()) * k;
      const x = wx(v.x) * k, y = wx(v.y) * k;
      const gr = g.createRadialGradient(x, y, r * 0.6, x, y, r);
      gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    this.visTex.needsUpdate = true;
  }

  // Punto al que mira la cámara: sigue al jugador, pero junto a los bordes se detiene para no
  // mostrar el vacío de fuera del mapa (se permite asomar 1 casilla de borde).
  clampView(x, z) {
    const D = this.camDist, fov = THREE.MathUtils.degToRad(this.camera.fov) / 2, pitch = Math.atan2(CAM_UP, CAM_BACK);
    const far = (D * CAM_UP) / Math.tan(pitch - fov) - D * CAM_BACK;   // suelo visible por delante del punto
    const near = D * CAM_BACK - (D * CAM_UP) / Math.tan(pitch + fov);  // y por detrás
    const halfW = Math.hypot(D * CAM_UP, D * CAM_BACK) * Math.tan(fov) * this.camera.aspect;
    const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
    const m = 1;
    return { x: clamp(x, halfW - m, this.map.w - halfW + m), z: clamp(z, far - m, this.map.h - near + m) };
  }

  // ---------- calidad dinámica ----------
  setScale(s) {
    super.setScale(s);
    this.renderer.setPixelRatio(this.scale); // el próximo cuadro ajusta el tamaño del lienzo
  }

  // Si con poca resolución aún no alcanza, se apagan las sombras (lo más caro en una GPU integrada)
  hasEffects() { return this.sun.castShadow; }
  dropEffects() { this.sun.castShadow = false; }

  perfInfo() {
    const i = this.renderer.info.render;
    return `calidad ${this.qualityName} · resolución ${Math.round(this.scale * 100)}%${this.sun.castShadow ? '' : ' · sin sombras'} · ${i.calls} dibujos · ${Math.round(i.triangles / 1000)}k triángulos\nGPU: ${this.gpu || 'desconocida'}`;
  }

  // ---------- bucle de render ----------
  frame(ts) {
    this.raf = requestAnimationFrame(this.frame);
    if (this.reveal && !this.reveal.done) { this.camPos = null; return; } // el escenario espera tras la presentación
    const now = performance.now();
    this.adaptQuality(now - this.clock);
    const dt = Math.min(0.1, (now - this.clock) / 1000); this.clock = now;
    const t = ts / 1000;
    this.updateStormK(dt);

    const cv = this.canvas, { w: W, h: H } = this.sizeOf(cv);
    const pr = this.renderer.getPixelRatio();
    if (cv.width !== Math.round(W * pr) || cv.height !== Math.round(H * pr)) {
      this.renderer.setSize(W, H, false);
      this.camera.aspect = W / H; this.camera.updateProjectionMatrix();
    }

    const s = this.interpolated();
    if (!s) { this.renderer.render(this.scene, this.camera); return; }
    const me = s.byId.get(this.you);
    if (!me) return;
    const mx = wx(me.x), mz = wx(me.y);

    // Cámara en tercera persona con seguimiento suave, sin asomarse fuera del mapa
    const view = this.clampView(mx, mz);
    const desired = new THREE.Vector3(view.x, this.camDist * CAM_UP, view.z + this.camDist * CAM_BACK);
    if (!this.camPos || this.camPos.distanceTo(desired) > 8) this.camPos = desired.clone();
    this.camPos.lerp(desired, 1 - Math.exp(-dt * 10));
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camPos.x, 0.4, this.camPos.z - this.camDist * CAM_BACK);

    // La luz y su sombra siguen al jugador
    this.sun.position.set(mx + 7, 16, mz + 5);
    this.sun.target.position.set(mx, 0, mz);

    // La máscara de visión se sube a la GPU a 30 por segundo: su borde es difuso y no se nota
    this.visFrame = (this.visFrame || 0) + 1;
    if (this.visFrame % 2) this.drawVision(s);
    this.updateActors(s, t, dt);
    this.updateWorldObjects(s, t);
    this.updateParticles(dt, t, mx, mz);
    this.updateStorm3D(s, t, dt, mx, mz);
    if (this.waterMat) this.waterMat.emissiveIntensity = 0.35 + Math.sin(t * 1.8) * 0.12;
    for (const l of this.eventLights) l.material.opacity = 0.55 + Math.sin(t * 9 + l.position.x) * 0.12 + Math.random() * 0.08; // parpadeo de vela
    for (const fl of this.flags) {
      const pos = fl.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) { const x = pos.getX(i); pos.setZ(i, Math.sin(t * 4 + x * 4) * 0.08 * (x + 0.55)); }
      pos.needsUpdate = true;
    }

    // El cartel del fuerte se atenúa cuando estás dentro o junto a él, para no tapar a nadie
    for (const { label, f } of this.fortLabels) {
      const near = mx > f.x0 - 2 && mx < f.x1 + 3 && mz > f.y0 - 2 && mz < f.y1 + 3;
      const o = label.material; o.opacity += ((near ? 0.2 : 1) - o.opacity) * Math.min(1, dt * 6);
    }

    // Anillo propio
    this.meRing.position.set(mx, 0.03, mz);
    this.meRing.visible = !(me.f & F.CARRIED);

    // Revelación y última posición conocida
    const tp = s.byId.get(this.targetId);
    this.revealRing.visible = !!(s.reveal && tp);
    if (this.revealRing.visible) {
      const k = (t * 1.5) % 1;
      this.revealRing.position.set(wx(tp.x), 0.1, wx(tp.y));
      this.revealRing.scale.setScalar(0.6 + k * 2.2);
      this.revealRing.material.opacity = 1 - k;
    }
    const ls = s.target.lastSeen;
    this.lastSeenMark.visible = this.role !== 'target' && s.target.status === 'hidden' && !!ls && ls.age < 20;
    if (this.lastSeenMark.visible) this.lastSeenMark.position.set(wx(ls.x), 0, wx(ls.y));

    // Flechas orbitales
    const placePointer = (mesh, tx, tz, show) => {
      const dx = tx - mx, dz = tz - mz, d = Math.hypot(dx, dz);
      mesh.visible = show && d > 3.5;
      if (!mesh.visible) return;
      const ang = Math.atan2(dx, dz);
      mesh.position.set(mx + Math.sin(ang) * 1.05, 0.25 + Math.sin(t * 5) * 0.05, mz + Math.cos(ang) * 1.05);
      mesh.rotation.set(0, ang, 0);
    };
    const carrying = !!(me.f & F.CARRYING);
    if (this.role !== 'target' && !carrying && tp) placePointer(this.pointerTarget, wx(tp.x), wx(tp.y), true);
    else if (this.role !== 'target' && !carrying && ls && ls.age < 20 && s.target.status === 'hidden') placePointer(this.pointerTarget, wx(ls.x), wx(ls.y), true);
    else this.pointerTarget.visible = false;
    if (carrying) { const fo = this.map.forts[this.team]; placePointer(this.pointerFort, wx(fo.cx), wx(fo.cy), true); }
    else this.pointerFort.visible = false;

    this.renderer.render(this.scene, this.camera);

    if (ts - this.hudAt > 100) {
      this.hudAt = ts;
      this.updateHud(s);
      const rect = this.groundRect();
      this.drawMinimap(s, me, { x: rect.x0 * TILE, y: rect.z0 * TILE }, (rect.x1 - rect.x0) * TILE, (rect.z1 - rect.z0) * TILE);
    }
  }

  // Zona del suelo visible en pantalla (para el rectángulo del minimapa)
  groundRect() {
    const ray = new THREE.Raycaster(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3();
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ray.setFromCamera(new THREE.Vector2(u, v), this.camera);
      if (!ray.ray.intersectPlane(plane, hit)) continue;
      x0 = Math.min(x0, hit.x); x1 = Math.max(x1, hit.x); z0 = Math.min(z0, hit.z); z1 = Math.max(z1, hit.z);
    }
    if (!Number.isFinite(x0)) return { x0: 0, x1: 1, z0: 0, z1: 1 };
    return { x0, x1, z0, z1 };
  }
}
