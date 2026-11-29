import * as THREE from 'three';

// Modelos procedurales estilo caricatura (sin archivos externos). Escala: 1 unidad = 1 casilla.
// Todos miran hacia +Z; el juego los rota según la dirección de movimiento.
// Estilo: formas redondas, sombreado plano de pocos tonos (toon) y contorno oscuro grueso.

const geoCache = new Map();
const geo = (key, make) => { if (!geoCache.has(key)) geoCache.set(key, make()); return geoCache.get(key); };

// Rampa de 3 tonos para el sombreado tipo dibujo animado
const GRADIENT = (() => {
  const t = new THREE.DataTexture(new Uint8Array([110, 190, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false; t.needsUpdate = true;
  return t;
})();

// Contorno por "casco invertido": la misma geometría inflada a lo largo de sus normales,
// dibujada solo por detrás y en color oscuro.
function outlineMaterial() {
  const m = new THREE.MeshBasicMaterial({ color: '#1d1a22', side: THREE.BackSide });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + normal * 0.022;');
  };
  return m;
}

// Geometrías (todas suaves y con normales continuas para que el contorno no se abra)
const G = {
  sphere: (r) => geo(`s${r}`, () => new THREE.SphereGeometry(r, 22, 16)),
  half: (r) => geo(`h${r}`, () => new THREE.SphereGeometry(r, 22, 10, 0, Math.PI * 2, 0, Math.PI / 2)),
  frustum: (rt, rb, h) => geo(`f${rt},${rb},${h}`, () => new THREE.CylinderGeometry(rt, rb, h, 20, 1, true)),
  cap: (r, theta) => geo(`cap${r},${theta}`, () => new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, theta)),
  capsule: (r, len) => geo(`p${r},${len}`, () => new THREE.CapsuleGeometry(r, len, 6, 14)),
  cyl: (rt, rb, h) => geo(`c${rt},${rb},${h}`, () => new THREE.CylinderGeometry(rt, rb, h, 20)),
  cone: (r, h, seg = 16) => geo(`k${r},${h},${seg}`, () => smoothTip(new THREE.ConeGeometry(r, h, seg), h / 2)),
  torus: (r, t, arc = Math.PI * 2) => geo(`t${r},${t},${arc}`, () => new THREE.TorusGeometry(r, t, 10, 28, arc)),
  rbox: (w, h, d, r) => geo(`rb${w},${h},${d},${r}`, () => roundedBoxGeometry(w, h, d, r)),
};

// En la punta de un cono cada lado trae su propia normal: al inflar el contorno a lo largo de
// ellas, la punta se abre en espinas finas. Con una sola normal hacia arriba queda limpia.
function smoothTip(g, tipY) {
  const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) if (Math.abs(p.getY(i) - tipY) < 1e-6) n.setXYZ(i, 0, 1, 0);
  return g;
}

// Caja redondeada: una esfera cuyos octantes se separan hasta las esquinas de la caja
function roundedBoxGeometry(w, h, d, r) {
  const g = new THREE.SphereGeometry(1, 16, 12);
  const p = g.attributes.position;
  const hx = w / 2 - r, hy = h / 2 - r, hz = d / 2 - r;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    p.setXYZ(i, Math.sign(x) * hx + x * r, Math.sign(y) * hy + y * r, Math.sign(z) * hz + z * r);
  }
  g.computeBoundingSphere();
  return g;
}

// Kit de construcción de un personaje: materiales propios (setOpacity los modifica)
// y un contorno compartido por todas sus piezas.
function kit() {
  const outline = outlineMaterial();
  const cache = new Map();
  const mat = (color, extra) => {
    const key = color + (extra ? JSON.stringify(extra) : '');
    if (!cache.has(key)) cache.set(key, new THREE.MeshToonMaterial({ color, gradientMap: GRADIENT, ...extra }));
    return cache.get(key);
  };
  const flat = (color) => {
    const key = 'flat' + color;
    if (!cache.has(key)) cache.set(key, new THREE.MeshBasicMaterial({ color }));
    return cache.get(key);
  };
  // Añade una pieza; `o` = con contorno (los detalles pequeños como ojos o pecas no lo llevan)
  const add = (parent, geometry, material, x = 0, y = 0, z = 0, o = true) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = true;
    if (o) { const ol = new THREE.Mesh(geometry, outline); ol.castShadow = false; m.add(ol); }
    parent.add(m);
    return m;
  };
  return { mat, flat, add };
}

// Rasgos de la cara compartidos por cazador y oveja
function dotEyes(K, parent, x, y, z, r, whites, only) {
  for (const s of only ? [only] : [-1, 1]) {
    if (whites) { const w = K.add(parent, G.sphere(r * 1.5), K.flat('#ffffff'), s * x, y, z - r * 0.3, false); w.scale.set(1, 1.2, 0.4); }
    const e = K.add(parent, G.sphere(r), K.flat('#1d1a22'), s * x, y, z, false); e.scale.set(1, 1.35, 0.5);
    const h = K.add(parent, G.sphere(r * 0.32), K.flat('#ffffff'), s * x + r * 0.3, y + r * 0.45, z + r * 0.35, false); h.scale.z = 0.5;
  }
}
// Expresión de la cara: combina ojos (abiertos o cerrados), cejas y boca.
// p: posición de ojos (ex, ey, ez, er), de boca (my, mz, mr), profundidad de cejas (bz) y colores.
function expressionFace(K, parent, exp, p) {
  const line = K.flat(p.line), browM = K.flat(p.brow), mouthM = K.flat(p.mouth);
  // noEyes: los ojos van tapados (antifaz); se dibujan las cejas y la boca, pero no los ojos
  const open = p.noEyes ? () => {} : (s, big = 1) => dotEyes(K, parent, p.ex, p.ey, p.ez, p.er * big, p.whites, s);
  // Ojo cerrado feliz: arco "∩"
  const closed = p.noEyes ? () => {} : (s) => K.add(parent, G.torus(p.er * 1.15, p.er * 0.3, Math.PI), line, s * p.ex, p.ey - p.er * 0.4, p.ez, false);
  // Ceja: θ es la inclinación (positiva = sube hacia afuera en el lado derecho)
  const brow = (s, theta, lift = 0) => {
    const b = K.add(parent, G.capsule(p.er * 0.3, p.er * 1.5), browM, s * p.ex, p.ey + p.er * (1.85 + lift), p.bz, false);
    b.rotation.z = s * theta - Math.PI / 2;
  };
  const smileM = () => { const m = K.add(parent, G.torus(p.mr, p.mr * 0.3, Math.PI), mouthM, 0, p.my, p.mz, false); m.rotation.z = Math.PI; };
  const frown = () => K.add(parent, G.torus(p.mr * 0.85, p.mr * 0.3, Math.PI), mouthM, 0, p.my - p.mr * 0.6, p.mz, false);
  const flatM = () => { const m = K.add(parent, G.capsule(p.mr * 0.28, p.mr * 1.4), mouthM, 0, p.my, p.mz, false); m.rotation.z = Math.PI / 2; };
  const openSmile = () => {
    K.add(parent, geo(`hd${p.mr}`, () => new THREE.CircleGeometry(p.mr * 1.25, 20, Math.PI, Math.PI)), K.flat('#7a2836'), 0, p.my + p.mr * 0.3, p.mz + 0.004, false);
  };
  const oMouth = () => { const m = K.add(parent, G.sphere(p.mr * 0.6), K.flat('#7a2836'), 0, p.my - p.mr * 0.2, p.mz - 0.004, false); m.scale.set(0.85, 1.1, 0.35); };
  // Sin boca (la oveja): la expresión queda solo en ojos y cejas
  if (p.noMouth) { const none = () => {}; return faceParts(exp, open, closed, brow, none, none, none, none, none); }
  return faceParts(exp, open, closed, brow, smileM, frown, flatM, openSmile, oMouth);
}
function faceParts(exp, open, closed, brow, smileM, frown, flatM, openSmile, oMouth) {
  switch (exp) {
    case 'alegre': closed(-1); closed(1); openSmile(); break;
    case 'guino': open(-1); closed(1); smileM(); break;
    case 'sorprendido': open(-1, 1.25); open(1, 1.25); brow(-1, 0.15, 0.6); brow(1, 0.15, 0.6); oMouth(); break;
    case 'serio': open(-1); open(1); brow(-1, 0); brow(1, 0); flatM(); break;
    case 'enojado': open(-1); open(1); brow(-1, 0.45); brow(1, 0.45); frown(); break;
    case 'triste': open(-1); open(1); brow(-1, -0.4); brow(1, -0.4); frown(); break;
    default: open(-1); open(1); smileM(); // feliz
  }
}
// Ala de sombrero: esfera aplanada (un cilindro fino deja líneas sueltas en el contorno)
function brim(K, parent, r, thick, material, x, y, z) {
  const b = K.add(parent, G.sphere(r), material, x, y, z);
  b.scale.y = thick / r;
  return b;
}
function blush(K, parent, x, y, z, r, color) {
  for (const s of [-1, 1]) { const b = K.add(parent, G.sphere(r), K.flat(color), s * x, y, z, false); b.scale.set(1.3, 0.8, 0.3); }
}
const luminance = (hex) => { const c = new THREE.Color(hex); return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b; };

// ---------------- Cazador ----------------
const HR = 0.3; // radio de la cabeza
const HEAD_SY = 0.97; // la cabeza está un poco achatada

// Banda pegada a la cabeza (antifaz, cinta del parche): sigue su curva y se abomba un poco en el
// centro. Así el contorno solo marca sus bordes (un tubo redondo apoyado en la cabeza dejaba
// asomar su contorno por encima) y los extremos se hunden suavemente en la cabeza.
// yc: altura del centro · h: media altura · bulge: cuánto sobresale · phiMax: hasta dónde llega
// a cada lado desde el frente (π = vuelta completa).
function bandGeometry(yc, h, bulge, phiMax) {
  return geo(`band${yc},${h},${bulge},${phiMax}`, () => {
    const U = 48, V = 8, full = phiMax >= Math.PI - 1e-6, pos = [], idx = [];
    for (let i = 0; i <= U; i++) {
      const phi = -phiMax + (2 * phiMax * i) / U;
      const endK = full ? 1 : Math.min(1, (phiMax - Math.abs(phi)) / 0.4); // se estrecha y se hunde al final
      for (let j = 0; j <= V; j++) {
        const v = -1 + (2 * j) / V;
        const y = yc + v * h * (0.35 + 0.65 * endK);
        const hr = Math.sqrt(Math.max(0, HR * HR - (y / HEAD_SY) ** 2));
        // los bordes quedan bajo la piel aunque la cabeza sea de caras planas (no hacen ondas)
        const r = hr + (bulge + 0.014) * endK * Math.cos((v * Math.PI) / 2) - 0.014;
        pos.push(Math.sin(phi) * r, y, Math.cos(phi) * r);
      }
    }
    for (let i = 0; i < U; i++) for (let j = 0; j < V; j++) {
      const a = i * (V + 1) + j, b = a + V + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1); // caras hacia fuera
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  });
}

// cover: 'none' (cabeza descubierta), 'hat' (sombrero o gorro) o 'crown' (corona).
// Con sombrero, el pelo se pega a la cabeza para quedar por dentro de cualquier sombrero y los
// mechones altos (rizos, moño) bajan a la nuca, por debajo del ala o del borde.
function addHair(K, head, style, M, cover) {
  const hatted = cover === 'hat' || (cover === 'crown' && style === 'rizado');
  // Casquete inclinado hacia atrás: deja ver la frente y cubre la nuca
  const cap = (r = HR * 1.05) => {
    // Con sombrero: pelo fino pegado a la cabeza, que queda por dentro de cualquier sombrero
    const c = hatted ? K.add(head, G.cap(HR * 1.03, 1.48), M, 0, 0, 0, false) : K.add(head, G.cap(r, 1.48), M);
    c.rotation.x = -0.35; return c;
  };
  switch (style) {
    case 'corto': cap(); break;
    case 'rapado': { const c = K.add(head, G.cap(HR * 1.015, 1.35), M, 0, 0, 0, false); c.rotation.x = -0.3; break; }
    case 'largo': {
      cap();
      // Melena hasta los hombros: cubre la nuca por fuera y termina antes de la espalda (así no
      // choca con la mochila, la capa, las alas ni el jetpack)
      // Con sombrero empieza por debajo del borde (los gorros inclinados cubren más la nuca)
      const back = K.add(head, G.capsule(0.17, 0.22), M, 0, hatted ? -0.15 : -0.06, -0.19); back.scale.set(1.6, hatted ? 0.45 : 0.75, 0.75);
      // Mechones laterales por detrás de las orejas
      for (const s of [-1, 1]) K.add(head, G.capsule(0.065, hatted ? 0.14 : 0.2), M, s * 0.262, hatted ? -0.16 : -0.1, -0.13);
      break;
    }
    case 'coleta': {
      cap();
      // Con sombrero, la coleta nace por debajo del borde (los gorros inclinados bajan por detrás)
      K.add(head, G.sphere(0.07), M, 0, hatted ? -0.1 : 0.12, hatted ? -0.29 : -0.3);
      const tail = K.add(head, G.capsule(0.07, 0.18), M, 0, hatted ? -0.2 : -0.06, hatted ? -0.33 : -0.36); tail.rotation.x = 0.35;
      break;
    }
    case 'mono':
      cap();
      // Con sombrero, un moño bajo en la nuca; con corona, asoma por el centro de la corona
      if (cover === 'hat') K.add(head, G.sphere(0.09), M, 0, -0.18, -0.29);
      else if (cover === 'crown') K.add(head, G.sphere(0.115), M, 0, 0.33, -0.02);
      else K.add(head, G.sphere(0.13), M, 0, 0.3, -0.1);
      break;
    case 'rizado':
      cap();
      if (hatted) {
        // Solo rizos bajos en la nuca, por debajo del borde de cualquier sombrero
        for (let i = 0; i < 7; i++) {
          const a = Math.PI * (1.18 + (i / 6) * 0.64);
          K.add(head, G.sphere(0.075), M, Math.cos(a) * 0.25, -0.15 + (i % 2) * 0.03, Math.sin(a) * 0.24);
        }
        break;
      }
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        K.add(head, G.sphere(0.085), M, Math.cos(a) * 0.24, 0.17 + (i % 2) * 0.05, Math.sin(a) * 0.22 - 0.04);
      }
      K.add(head, G.sphere(0.12), M, 0, 0.27, -0.03);
      break;
    case 'trenzas':
      cap();
      for (const s of [-1, 1]) {
        K.add(head, G.capsule(0.055, 0.24), M, s * 0.27, -0.2, -0.05);
        K.add(head, G.sphere(0.05), M, s * 0.27, -0.38, -0.05);
      }
      break;
  }
}

function addHunterHat(K, head, c) {
  const M = K.mat(c.hatColor), dark = K.mat('#2b2530'), acc = K.mat(c.accColor);
  // Gorros sin ala: inclinados hacia atrás para dejar libres los ojos y las cejas
  const tilted = () => { const t = new THREE.Group(); t.rotation.x = -0.35; head.add(t); return t; };
  switch (c.hat) {
    case 'safari': {
      brim(K, head, 0.45, 0.035, M, 0, 0.14, 0);
      const dome = K.add(head, G.half(0.29), M, 0, 0.14, 0); dome.scale.y = 0.85;
      K.add(head, G.cyl(0.293, 0.293, 0.05), dark, 0, 0.17, 0, false);
      // Parche en forma de X como en la referencia
      for (const s of [-1, 1]) { const x = K.add(head, G.capsule(0.013, 0.07), dark, 0, 0.29, 0.24, false); x.rotation.set(-0.6, 0, s * 0.8); }
      break;
    }
    case 'gorra': {
      const t = tilted();
      K.add(t, G.half(0.315), M, 0, 0.05, 0);
      const visor = K.add(t, G.rbox(0.32, 0.035, 0.2, 0.015), M, 0, 0.06, 0.3); visor.rotation.x = 0.4;
      K.add(t, G.sphere(0.03), M, 0, 0.365, 0, false);
      break;
    }
    case 'boina': {
      const b = K.add(head, G.sphere(0.3), M, 0.03, 0.2, -0.02); b.scale.set(1.08, 0.36, 1.05); b.rotation.z = -0.2;
      K.add(head, G.sphere(0.035), M, 0.04, 0.32, -0.02);
      break;
    }
    case 'casco': {
      const t = tilted();
      K.add(t, G.half(0.335), M, 0, 0.05, 0);
      const rim = K.add(t, G.torus(0.306, 0.045), M, 0, 0.04, 0); rim.rotation.x = Math.PI / 2; // apoyado en la cabeza
      break;
    }
    case 'vaquero': {
      brim(K, head, 0.46, 0.035, M, 0, 0.14, 0).scale.z = 0.88;
      const crown = K.add(head, G.half(0.3), M, 0, 0.14, 0); crown.scale.set(1, 1.0, 0.88);
      K.add(head, G.cyl(0.302, 0.302, 0.05), dark, 0, 0.17, 0, false).scale.z = 0.88;
      // Hendidura de la copa
      const crease = K.add(head, G.capsule(0.022, 0.2), dark, 0, 0.43, -0.01, false); crease.rotation.x = Math.PI / 2;
      break;
    }
    case 'lana': {
      const t = tilted();
      K.add(t, G.half(0.315), M, 0, 0.04, 0);
      const rim = K.add(t, G.torus(0.3, 0.05), acc, 0, 0.06, 0); rim.rotation.x = Math.PI / 2;
      K.add(t, G.sphere(0.075), acc, 0, 0.4, 0);
      break;
    }
    case 'bruja': {
      brim(K, head, 0.47, 0.04, M, 0, 0.17, 0);
      K.add(head, G.frustum(0.14, 0.27, 0.3), M, 0, 0.32, 0);
      K.add(head, G.sphere(0.14), M, 0, 0.47, 0);
      const tip = K.add(head, G.cone(0.14, 0.32), M, 0.077, 0.605, 0); tip.rotation.z = -0.5;
      K.add(head, G.cyl(0.262, 0.262, 0.05), acc, 0, 0.21, 0, false);
      break;
    }
    case 'santa': {
      const red = K.mat('#d62828'), white = K.mat('#f5f5f4'), t = tilted();
      K.add(t, G.half(0.315), red, 0, 0.06, 0);
      const k = K.add(t, G.cone(0.2, 0.4), red, 0.1, 0.38, -0.02); k.rotation.z = -1.0;
      K.add(t, G.sphere(0.075), white, 0.28, 0.47, -0.02);
      const rim = K.add(t, G.torus(0.31, 0.065), white, 0, 0.07, 0); rim.rotation.x = Math.PI / 2;
      break;
    }
    case 'corona': {
      const gold = K.mat('#f2c230');
      const ring = K.add(head, G.torus(0.215, 0.045), gold, 0, 0.21, 0); ring.rotation.x = Math.PI / 2; ring.scale.z = 1.5;
      for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2 + Math.PI / 2; K.add(head, G.cone(0.055, 0.14), gold, Math.cos(a) * 0.215, 0.33, Math.sin(a) * 0.215); }
      for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2 + Math.PI / 2; K.add(head, G.sphere(0.022), K.mat(c.accColor), Math.cos(a) * 0.215, 0.41, Math.sin(a) * 0.215, false); }
      K.add(head, G.sphere(0.035), K.mat(c.accColor), 0, 0.21, 0.265, false);
      break;
    }
  }
}

function addFace(K, head, c, female) {
  const hairM = K.mat(c.hairColor), dark = K.flat('#1d1a22'), acc = K.mat(c.accColor);
  expressionFace(K, head, c.expression, { ex: 0.1, ey: 0.02, ez: 0.272, er: 0.035, my: -0.1, mz: 0.278, mr: 0.035, bz: 0.262, line: '#1d1a22', mouth: '#5a2a2a', brow: '#' + new THREE.Color(c.hairColor).multiplyScalar(0.45).getHexString(), noEyes: c.eyewear === 'antifaz' });
  if (female) for (const s of [-1, 1]) { const l = K.add(head, G.capsule(0.009, 0.04), dark, s * 0.14, 0.07, 0.25, false); l.rotation.z = s * 1.0; }
  if (c.facial === 'mejillas') blush(K, head, 0.17, -0.07, 0.228, 0.07, '#f77f98');
  switch (c.facial) {
    case 'bigote':
      for (const s of [-1, 1]) { const b = K.add(head, G.sphere(0.05), hairM, s * 0.045, -0.06, 0.28, false); b.scale.set(1.3, 0.55, 0.55); b.rotation.z = s * 0.3; }
      break;
    case 'barba': { const b = K.add(head, G.sphere(0.25), hairM, 0, -0.13, 0.07); b.scale.set(1.02, 0.45, 0.78); break; }
    case 'pecas':
      for (const s of [-1, 1]) for (const [dx, dy] of [[0, 0], [0.035, -0.02], [-0.03, -0.025]]) K.add(head, G.sphere(0.012), K.flat('#9a5b34'), s * (0.15 + dx), -0.04 + dy, 0.255, false);
      break;
  }
  switch (c.eyewear) {
    case 'gafas':
      for (const s of [-1, 1]) K.add(head, G.torus(0.058, 0.012), dark, s * 0.1, 0.02, 0.29, false);
      K.add(head, G.rbox(0.08, 0.016, 0.016, 0.007), dark, 0, 0.03, 0.3, false);
      break;
    case 'sol': {
      const lens = K.mat('#15131a');
      for (const s of [-1, 1]) { const l = K.add(head, G.sphere(0.068), lens, s * 0.1, 0.02, 0.285); l.scale.set(1.15, 0.85, 0.3); }
      K.add(head, G.rbox(0.08, 0.016, 0.016, 0.007), dark, 0, 0.04, 0.3, false);
      break;
    }
    case 'parche': {
      const p = K.add(head, G.sphere(0.065), K.mat('#15131a'), -0.1, 0.02, 0.278, false); p.scale.set(1, 0.9, 0.3);
      // Cinta pegada a la cabeza por encima de las orejas: pasa por debajo del pelo y de los sombreros
      K.add(head, bandGeometry(0.065, 0.013, 0.011, Math.PI), dark, 0, 0, 0, false);
      break;
    }
    case 'antifaz': {
      // Banda pegada a la cara que tapa los ojos y termina hundiéndose detrás de las orejas
      K.add(head, bandGeometry(0.025, 0.056, 0.024, Math.PI * 0.53), acc);
      for (const s of [-1, 1]) {
        const w = K.add(head, G.sphere(0.042), K.flat('#ffffff'), s * 0.1, 0.028, 0.318, false); w.scale.z = 0.3;
        K.add(head, G.sphere(0.022), dark, s * 0.1, 0.028, 0.329, false).scale.z = 0.4;
      }
      break;
    }
  }
}

export function buildHunter(c, teamColor) {
  const K = kit();
  const female = c.body === 'femenino';
  const g = new THREE.Group();
  const skin = K.mat(c.skin), pants = K.mat(c.pants), team = K.mat(teamColor), dark = K.mat('#2b2530');
  const vestTrim = K.mat('#f5f5f5'), acc = K.mat(c.accColor), hairM = K.mat(c.hairColor);

  // Piernas cortas y zapatos redondos
  const legs = [];
  for (const sx of [-0.1, 0.1]) {
    const piv = new THREE.Group(); piv.position.set(sx, 0.33, 0); g.add(piv); legs.push(piv);
    K.add(piv, G.capsule(0.075, 0.12), pants, 0, -0.12, 0);
    K.add(piv, G.rbox(0.15, 0.09, 0.21, 0.04), dark, 0, -0.27, 0.03);
  }
  // Torso redondeado con la franja del chaleco y cinturón
  const torso = new THREE.Group(); g.add(torso);
  K.add(torso, G.rbox(female ? 0.4 : 0.46, 0.4, 0.3, 0.13), team, 0, 0.53, 0);
  K.add(torso, G.rbox(0.08, 0.32, 0.04, 0.02), vestTrim, 0, 0.55, 0.14, false);
  K.add(torso, G.rbox(female ? 0.42 : 0.47, 0.07, 0.31, 0.03), dark, 0, 0.36, 0, false);
  K.add(torso, G.rbox(0.07, 0.06, 0.02, 0.01), K.mat('#d4a017'), 0, 0.36, 0.16, false);

  // Brazos (cápsulas) con manos redondas
  const arms = [];
  const shoulder = female ? 0.24 : 0.27;
  for (const sx of [-shoulder, shoulder]) {
    const piv = new THREE.Group(); piv.position.set(sx, 0.66, 0); g.add(piv); arms.push(piv);
    K.add(piv, G.capsule(0.065, 0.16), team, 0, -0.13, 0);
    K.add(piv, G.sphere(0.07), skin, 0, -0.29, 0);
  }

  // Cabeza grande y redonda
  const head = new THREE.Group(); head.position.y = 0.98; g.add(head);
  K.add(head, G.sphere(HR), skin).scale.set(1, HEAD_SY, 1);
  for (const s of [-1, 1]) K.add(head, G.sphere(0.07), skin, s * 0.3, -0.02, 0);
  addFace(K, head, c, female);
  if (c.hat === 'ninguno' || c.hair !== 'rapado') addHair(K, head, c.hair, hairM, c.hat === 'ninguno' ? 'none' : c.hat === 'corona' ? 'crown' : 'hat');
  addHunterHat(K, head, c);

  // Cuello
  switch (c.neck) {
    case 'bufanda': {
      const sc = K.add(g, G.torus(0.17, 0.06), acc, 0, 0.71, 0); sc.rotation.x = Math.PI / 2;
      const tail = K.add(g, G.capsule(0.045, 0.16), acc, 0.1, 0.57, 0.16); tail.rotation.z = 0.2;
      break;
    }
    case 'panuelo': { const k = K.add(g, G.cone(0.14, 0.18, 3), acc, 0, 0.64, 0.14); k.rotation.x = Math.PI; k.scale.z = 0.35; break; }
    case 'collar':
      for (let i = 0; i < 9; i++) { const a = Math.PI * 0.12 + (i / 8) * Math.PI * 0.76; K.add(g, G.sphere(0.027), acc, Math.cos(a) * 0.16, 0.71 - Math.sin(a) * 0.05, Math.sin(a) * 0.16, false); }
      break;
    case 'corbata':
      K.add(g, G.sphere(0.035), acc, 0, 0.69, 0.155, false);
      K.add(g, G.rbox(0.07, 0.2, 0.03, 0.014), acc, 0, 0.56, 0.155, false);
      break;
  }

  // Espalda
  let cape = null;
  switch (c.back) {
    case 'mochila':
      K.add(g, G.rbox(0.32, 0.32, 0.16, 0.07), acc, 0, 0.55, -0.2);
      K.add(g, G.rbox(0.33, 0.1, 0.17, 0.04), dark, 0, 0.66, -0.2, false);
      break;
    case 'capa':
      cape = new THREE.Group(); cape.position.set(0, 0.72, -0.175); g.add(cape); // justo por fuera de la espalda
      K.add(cape, G.rbox(0.44, 0.55, 0.03, 0.012), acc, 0, -0.27, 0);
      break;
    case 'alas':
      for (const s of [-1, 1]) {
        const w = K.add(g, G.sphere(0.2), K.mat('#f8fafc'), s * 0.22, 0.6, -0.22); w.scale.set(1, 0.55, 0.15); w.rotation.set(0, s * 0.5, s * 0.4);
      }
      break;
    case 'tanque': {
      const metal = K.mat('#9aa3b2');
      for (const s of [-1, 1]) {
        K.add(g, G.capsule(0.08, 0.22), metal, s * 0.1, 0.55, -0.22);
        const flame = K.add(g, G.cone(0.06, 0.14), K.flat('#ff9a2a'), s * 0.1, 0.33, -0.22, false); flame.rotation.x = Math.PI;
      }
      break;
    }
  }

  // Herramienta en la mano derecha
  const hand = arms[1];
  if (c.tool === 'red') {
    const handle = K.add(hand, G.cyl(0.02, 0.02, 0.55), K.mat('#7a4f2a'), 0, -0.29, 0.25); handle.rotation.x = Math.PI / 2;
    K.add(hand, G.torus(0.16, 0.018), K.mat('#c0c0c0'), 0, -0.29, 0.6);
    const net = new THREE.Mesh(geo('netMesh', () => new THREE.CircleGeometry(0.16, 20)),
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
    net.position.set(0, -0.29, 0.6); hand.add(net);
  } else if (c.tool === 'lazo') {
    const rope = K.add(hand, G.torus(0.13, 0.022), K.mat('#c8a165'), 0, -0.31, 0.1); rope.rotation.y = Math.PI / 2;
  } else if (c.tool === 'linterna') {
    const body = K.add(hand, G.cyl(0.035, 0.035, 0.22), dark, 0, -0.3, 0.1); body.rotation.x = Math.PI / 2;
    const lens = K.add(hand, G.cyl(0.05, 0.035, 0.05), K.flat('#fff3a0'), 0, -0.3, 0.23); lens.rotation.x = Math.PI / 2;
  } else if (c.tool === 'silbato') {
    K.add(hand, G.rbox(0.05, 0.045, 0.1, 0.02), acc, 0, -0.32, 0.09);
    K.add(hand, G.sphere(0.038), acc, 0, -0.32, 0.03);
  }

  return { group: g, legs, arms, head, cape, kind: 'hunter', height: 1.45, headY: head.position.y };
}

// ---------------- Oveja / carnero (el Objetivo) ----------------
export function buildSheep(c) {
  const K = kit();
  const ram = c.sheepType === 'carnero';
  const g = new THREE.Group();
  const wool = K.mat(c.wool), face = K.mat(c.face), hoof = K.mat('#4b4f58'), dark = K.flat('#1d1a22');
  const darkFace = luminance(c.face) < 0.35;

  // Cuerpo de nube: un núcleo y bolitas de lana; el contorno marca cada bolita
  const body = new THREE.Group(); body.position.y = 0.52; g.add(body);
  K.add(body, G.sphere(0.3), wool).scale.set(1.05, 0.9, 1.25);
  const puffs = [[0.2, 0.12, 0.2], [-0.2, 0.12, 0.2], [0.22, 0.1, -0.18], [-0.22, 0.1, -0.18], [0, 0.22, 0], [0, 0.18, -0.3],
    [0.26, -0.05, 0], [-0.26, -0.05, 0], [0, 0.16, 0.28], [0.12, 0.24, -0.14], [-0.12, 0.24, 0.12], [0.2, -0.1, 0.24], [-0.2, -0.1, -0.24]];
  for (const [x, y, z] of puffs) K.add(body, G.sphere(0.16), wool, x, y, z);

  // Patas cortas y pezuñas grandes
  const legs = [];
  for (const [x, z] of [[-0.14, 0.18], [0.14, 0.18], [-0.14, -0.18], [0.14, -0.18]]) {
    const piv = new THREE.Group(); piv.position.set(x, 0.3, z); g.add(piv); legs.push(piv);
    K.add(piv, G.capsule(0.055, 0.14), face, 0, -0.12, 0);
    K.add(piv, G.rbox(0.15, 0.1, 0.17, 0.045), hoof, 0, -0.25, 0.015);
  }
  K.add(g, G.sphere(0.09), wool, 0, 0.62, -0.45); // colita

  // Cabeza ovalada con mechón de lana
  const head = new THREE.Group(); head.position.set(0, 0.68, 0.42); g.add(head);
  K.add(head, G.sphere(0.19), face).scale.set(0.92, 1.08, 0.95);
  for (const [x, y, z, r] of [[0, 0.17, -0.02, 0.09], [0.09, 0.15, -0.02, 0.075], [-0.09, 0.15, -0.02, 0.075], [0, 0.15, 0.07, 0.075]]) K.add(head, G.sphere(r), wool, x, y, z);
  // Orejas caídas hacia los lados, con el interior rosado
  for (const s of [-1, 1]) {
    const ear = K.add(head, G.sphere(0.09), face, s * 0.2, 0.06, -0.02); ear.scale.set(1.4, 0.45, 0.75); ear.rotation.z = s * -0.4;
    const inner = K.add(head, G.sphere(0.06), K.flat('#f4b8c4'), s * 0.21, 0.058, 0.022, false); inner.scale.set(1.4, 0.35, 0.3); inner.rotation.z = s * -0.4;
  }
  const faceLine = darkFace ? '#f5f0e8' : '#1d1a22';
  expressionFace(K, head, c.sheepExpression, { ex: 0.065, ey: 0.03, ez: 0.162, er: 0.028, whites: darkFace, noMouth: true, bz: 0.145, line: faceLine, brow: faceLine, mouth: faceLine });
  // Nariz en lugar de boca: óvalo pequeño, oscuro (rosa suave si la cara es casi negra)
  const nose = K.add(head, G.sphere(0.026), K.flat(luminance(c.face) < 0.08 ? '#d98a9a' : '#3a2b2e'), 0, -0.06, 0.165, false);
  nose.scale.set(1.4, 0.75, 0.4);

  // Carnero: cuernos enroscados a los lados
  if (ram) {
    const horn = K.mat('#e8d3a8');
    for (const s of [-1, 1]) {
      // Centrado en la oreja y con el hueco algo más grande: la oreja asoma por el medio sin rozarlo
      const h = K.add(head, G.torus(0.14, 0.045, Math.PI * 1.65), horn, s * 0.19, 0.045, -0.02);
      h.rotation.set(0, s * Math.PI / 2, s > 0 ? -0.6 : Math.PI + 0.6);
    }
  }

  // Grupo escalado alrededor de un punto de apoyo (los accesorios crecen sin despegarse de la cabeza)
  const anchored = (x, y, z, sc) => {
    const o = new THREE.Group(); o.position.set(x, y, z); o.scale.setScalar(sc); head.add(o);
    const i = new THREE.Group(); i.position.set(-x, -y, -z); o.add(i);
    return i;
  };
  const eyeAcc = anchored(0, 0.03, 0.16, 1.15), top = anchored(0, 0.22, 0.02, 1.35), neck = anchored(0, -0.16, 0, 1.25);
  // Con cuernos, lo que tiene ala o aro ancho sube un poco para apoyarse por encima de ellos
  if (ram && ['bruja', 'vaquero', 'santa', 'corona'].includes(c.sheepHead)) top.parent.position.y += 0.03;

  switch (c.sheepEyes) {
    case 'sol': {
      const lens = K.mat('#15131a');
      for (const s of [-1, 1]) { const l = K.add(eyeAcc, G.sphere(0.052), lens, s * 0.065, 0.03, 0.17); l.scale.set(1.15, 0.85, 0.3); }
      K.add(eyeAcc, G.rbox(0.06, 0.014, 0.014, 0.006), dark, 0, 0.045, 0.18, false);
      break;
    }
    case 'gafas':
      for (const s of [-1, 1]) K.add(eyeAcc, G.torus(0.045, 0.01), dark, s * 0.065, 0.03, 0.18, false);
      K.add(eyeAcc, G.rbox(0.045, 0.012, 0.012, 0.005), dark, 0, 0.04, 0.185, false);
      break;
    case 'pestanas':
      for (const s of [-1, 1]) for (const d of [-0.022, 0, 0.022]) { const l = K.add(eyeAcc, G.capsule(0.006, 0.025), dark, s * 0.065 + d, 0.085, 0.15, false); l.rotation.z = d * -14; }
      break;
  }

  switch (c.sheepHead) {
    case 'lazo': {
      const bow = K.mat('#ec4899');
      for (const s of [-1, 1]) { const w = K.add(top, G.sphere(0.055), bow, 0.1 + s * 0.05, 0.2, 0.06); w.scale.set(1, 0.7, 0.4); w.rotation.z = s * 0.4; }
      K.add(top, G.sphere(0.025), bow, 0.1, 0.2, 0.08);
      break;
    }
    case 'gorrito':
      K.add(top, G.cone(0.08, 0.22), K.mat('#8b5cf6'), 0, 0.33, 0);
      K.add(top, G.sphere(0.035), K.mat('#fde047'), 0, 0.45, 0);
      break;
    case 'corona': {
      const gold = K.mat('#f2c230');
      const ring = K.add(top, G.torus(0.13, 0.03), gold, 0, 0.25, 0); ring.rotation.x = Math.PI / 2; ring.scale.z = 1.5;
      for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; K.add(top, G.cone(0.035, 0.1), gold, Math.cos(a) * 0.13, 0.33, Math.sin(a) * 0.13); }
      break;
    }
    case 'flor': {
      const pet = K.mat('#f9a8d4');
      for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; K.add(top, G.sphere(0.05), pet, 0.13 + Math.cos(a) * 0.065, 0.2 + Math.sin(a) * 0.065, 0.08); }
      K.add(top, G.sphere(0.042), K.mat('#fde047'), 0.13, 0.2, 0.11, false);
      break;
    }
    case 'bruja': {
      const blk = K.mat('#2a1f3d');
      brim(K, top, 0.2, 0.025, blk, 0, 0.23, 0);
      const k = K.add(top, G.cone(0.1, 0.3), blk, 0.02, 0.38, -0.01); k.rotation.z = -0.25;
      K.add(top, G.cyl(0.102, 0.102, 0.03), K.mat('#f97316'), 0, 0.25, 0, false);
      break;
    }
    case 'santa': {
      const k = K.add(top, G.cone(0.13, 0.26), K.mat('#d62828'), 0.03, 0.34, -0.02); k.rotation.z = -0.6;
      const rim = K.add(top, G.torus(0.13, 0.04), K.mat('#f5f5f4'), 0, 0.24, 0); rim.rotation.x = Math.PI / 2;
      K.add(top, G.sphere(0.045), K.mat('#f5f5f4'), 0.12, 0.45, -0.02);
      break;
    }
    case 'vaquero': {
      const brown = K.mat('#8a6d3b');
      brim(K, top, 0.22, 0.025, brown, 0, 0.24, 0);
      K.add(top, G.rbox(0.15, 0.1, 0.14, 0.05), brown, 0, 0.29, 0);
      break;
    }
  }

  switch (c.sheepNeck) {
    case 'campana': {
      const collar = K.add(neck, G.torus(0.13, 0.022), K.mat('#c0392b'), 0, -0.16, -0.02); collar.rotation.x = Math.PI / 2;
      K.add(neck, G.cyl(0.035, 0.06, 0.08), K.mat('#f1c40f'), 0, -0.22, 0.11);
      break;
    }
    case 'bufanda': {
      const red = K.mat('#dc2626');
      const sc = K.add(neck, G.torus(0.13, 0.045), red, 0, -0.16, -0.03); sc.rotation.x = Math.PI / 2;
      K.add(neck, G.capsule(0.035, 0.12), red, 0.08, -0.26, 0.08);
      break;
    }
    case 'collar': {
      const cols = ['#f472b6', '#fde047', '#60a5fa', '#f97316', '#a78bfa'];
      for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; K.add(neck, G.sphere(0.03), K.mat(cols[i % 5]), Math.cos(a) * 0.13, -0.17, Math.sin(a) * 0.13 - 0.02, false); }
      break;
    }
    case 'pajarita': {
      const bt = K.mat('#1d4ed8');
      for (const s of [-1, 1]) { const w = K.add(neck, G.cone(0.045, 0.08, 3), bt, s * 0.045, -0.19, 0.13); w.rotation.z = s * Math.PI / 2; }
      K.add(neck, G.sphere(0.022), bt, 0, -0.19, 0.13, false);
      break;
    }
  }
  if (ram) g.scale.setScalar(1.08);
  return { group: g, legs, arms: [], head, body, kind: 'sheep', height: ram ? 1.02 : 0.95, bodyY: body.position.y };
}

// Animación de caminar / reposo
export function animateCharacter(ch, t, moving) {
  const k = moving ? 1 : 0;
  if (ch.kind === 'hunter') {
    const sw = Math.sin(t * 11) * 0.65 * k;
    ch.legs[0].rotation.x = sw; ch.legs[1].rotation.x = -sw;
    ch.arms[0].rotation.x = -sw * 0.8; ch.arms[1].rotation.x = sw * 0.5 - 0.15;
    ch.head.rotation.z = Math.sin(t * 2) * 0.03;
    ch.head.position.y = ch.headY + Math.abs(Math.sin(t * 11)) * 0.025 * k;
    if (ch.cape) ch.cape.rotation.x = 0.06 + 0.35 * k + Math.sin(t * 9) * 0.06 * k;
  } else {
    const sw = Math.sin(t * 14) * 0.6 * k;
    ch.legs[0].rotation.x = sw; ch.legs[3].rotation.x = sw;
    ch.legs[1].rotation.x = -sw; ch.legs[2].rotation.x = -sw;
    ch.body.position.y = ch.bodyY + Math.abs(Math.sin(t * 14)) * 0.04 * k;
    ch.head.rotation.x = moving ? 0 : Math.sin(t * 1.5) * 0.12 + 0.1; // pastando tranquila
  }
}

// Ajusta transparencia de todo el modelo (aliados invisibles, Objetivo inmune, etc.)
export function setOpacity(ch, opacity) {
  if (ch._opacity === opacity) return;
  ch._opacity = opacity;
  ch.group.traverse((o) => {
    if (!o.isMesh || o.userData.keepOpacity) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (m.userData.baseOpacity === undefined) m.userData.baseOpacity = m.opacity;
      m.transparent = opacity < 1 || m.userData.baseOpacity < 1;
      m.opacity = m.userData.baseOpacity * opacity;
    }
  });
}

export function disposeCharacter(ch) {
  ch.group.traverse((o) => {
    if (!o.isMesh) return;
    if (o.userData.ownGeo) o.geometry.dispose(); // las fusionadas son propias; el resto se comparten
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) m.dispose(); // la rampa de tonos se comparte
  });
}

// ---------------- Optimización para la partida ----------------
// Un personaje tiene ~60 piezas y cada una es una llamada de dibujo (más su sombra). Con 12
// jugadores eran ~1100 llamadas por cuadro y el juego quedaba limitado por la CPU. Aquí se
// fusionan las piezas de cada parte animada (raíz, piernas, brazos, cabeza, capa, cuerpo) en una
// malla por tipo de material (toon, color plano y contorno); el color de cada pieza pasa a ser
// color de vértice. Se ve igual y se anima igual, con ~15 llamadas por personaje.
export function mergeCharacter(ch) {
  const rigs = new Set([ch.group, ch.head, ch.cape, ch.body, ...(ch.legs || []), ...(ch.arms || [])].filter(Boolean));
  const buckets = new Map(); // parte animada -> { toon: [], flat: [], outline: [] }
  const merged = [];
  let outline = null;
  ch.group.updateMatrixWorld(true);
  const meshes = [];
  ch.group.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const m of meshes) {
    const mat = m.material;
    const kind = mat.isMeshToonMaterial && !mat.transparent ? 'toon'
      : mat.isMeshBasicMaterial && mat.side === THREE.BackSide ? 'outline'
      : mat.isMeshBasicMaterial && !mat.transparent && mat.side === THREE.FrontSide ? 'flat' : null;
    let rig = m.parent;
    while (rig && !rigs.has(rig)) rig = rig.parent;
    if (!kind || !rig) continue; // piezas especiales (la red transparente) se quedan como están
    if (kind === 'outline') outline = mat;
    if (!buckets.has(rig)) buckets.set(rig, { toon: [], flat: [], outline: [] });
    const matrix = new THREE.Matrix4().copy(rig.matrixWorld).invert().multiply(m.matrixWorld);
    buckets.get(rig)[kind].push({ geo: m.geometry, matrix, color: mat.color });
    merged.push(m);
  }
  // Las piezas que no se fusionan conservan su lugar aunque su pieza padre desaparezca
  for (const m of meshes) {
    if (merged.includes(m)) continue;
    let rig = m.parent;
    while (rig && !rigs.has(rig)) rig = rig.parent;
    if (rig && merged.includes(m.parent)) rig.attach(m);
  }
  const oldMats = new Set(merged.map((m) => m.material));
  for (const m of merged) m.parent?.remove(m);
  // Grupos intermedios que quedaron vacíos
  for (;;) {
    const empty = [];
    ch.group.traverse((o) => { if (!o.isMesh && !rigs.has(o) && !o.children.length && o.parent) empty.push(o); });
    if (!empty.length) break;
    for (const o of empty) o.parent.remove(o);
  }

  const toonMat = new THREE.MeshToonMaterial({ color: '#ffffff', vertexColors: true, gradientMap: GRADIENT });
  const flatMat = new THREE.MeshBasicMaterial({ color: '#ffffff', vertexColors: true });
  if (outline) oldMats.delete(outline); // el contorno se reutiliza (tiene su propio shader)
  for (const m of oldMats) m.dispose();
  for (const [rig, b] of buckets) {
    for (const [kind, parts] of Object.entries(b)) {
      if (!parts.length) continue;
      const mesh = new THREE.Mesh(mergeParts(parts, kind !== 'outline'), kind === 'toon' ? toonMat : kind === 'flat' ? flatMat : outline);
      mesh.castShadow = kind === 'toon';
      mesh.userData.ownGeo = true;
      rig.add(mesh);
    }
  }
  return ch;
}

// Une geometrías aplicando su transformación (y el color de su material como color de vértice)
function mergeParts(parts, withColor) {
  let vCount = 0, iCount = 0;
  for (const p of parts) {
    const n = p.geo.attributes.position.count;
    vCount += n; iCount += p.geo.index ? p.geo.index.count : n;
  }
  const pos = new Float32Array(vCount * 3), nor = new Float32Array(vCount * 3);
  const col = withColor ? new Float32Array(vCount * 3) : null;
  const idx = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  let vo = 0, io = 0;
  for (const p of parts) {
    const P = p.geo.attributes.position, N = p.geo.attributes.normal;
    nm.getNormalMatrix(p.matrix);
    for (let i = 0; i < P.count; i++) {
      const o = (vo + i) * 3;
      v.fromBufferAttribute(P, i).applyMatrix4(p.matrix);
      pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z;
      if (N) { v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor[o] = v.x; nor[o + 1] = v.y; nor[o + 2] = v.z; }
      if (col) { col[o] = p.color.r; col[o + 1] = p.color.g; col[o + 2] = p.color.b; }
    }
    // Una escala negativa invierte las caras: se corrige el orden de los vértices
    const flip = p.matrix.determinant() < 0;
    const I = p.geo.index ? p.geo.index.array : null;
    const n = I ? I.length : P.count;
    for (let k = 0; k < n; k += 3) {
      const a = I ? I[k] : k, b = I ? I[k + 1] : k + 1, c = I ? I[k + 2] : k + 2;
      idx[io + k] = a + vo; idx[io + k + 1] = (flip ? c : b) + vo; idx[io + k + 2] = (flip ? b : c) + vo;
    }
    io += n; vo += P.count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  return g;
}
