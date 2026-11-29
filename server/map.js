import { MAP_W, MAP_H, TILE, T } from '../shared/constants.js';
import { isWall } from '../shared/movement.js';

export { isWall, tileAt, circleHitsWall } from '../shared/movement.js';

// PRNG determinista para que un mismo seed genere el mismo mapa
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fuerte rojo (celdas inclusivas), centrado en vertical. El azul es su espejo horizontal.
const FORT = { x0: 2, x1: 6, y0: MAP_H / 2 - 4, y1: MAP_H / 2 + 3 };
const nearFort = (x, y) => x <= 11 && y >= FORT.y0 - 5 && y <= FORT.y1 + 5;

/**
 * Genera el mapa de un nivel en una temporada. Siempre se genera la mitad izquierda
 * y se refleja, así ambos equipos tienen exactamente el mismo terreno.
 * `kinds` guarda el aspecto de cada muro/escondite (árbol, cerca, granero, paca…)
 * para que los clientes lo dibujen; no afecta las reglas.
 */
export function generateMap(seed, level = 'pradera', season = 'verano', event = null) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const m = tryGenerate((seed + attempt * 7919) >>> 0, level, season);
    if (m) {
      m.level = level; m.season = season; m.event = event;
      m.deco = makeDeco(m, event, mulberry32(seed ^ 0xdec0));
      return m;
    }
  }
  throw new Error(`No se pudo generar un mapa válido para ${level}`);
}

// ---------- generadores por nivel (escriben solo la mitad izquierda) ----------
function put(c, x, y, v, k) { if (x >= 1 && y >= 1 && x < c.half && y < c.H - 1 && !nearFort(x, y)) { c.g[y][x] = v; c.k[y][x] = k; } }

function bushBlob(c, cx, cy, r, kind = 'g', onto = T.FLOOR) {
  for (let yy = Math.floor(cy - r); yy <= Math.ceil(cy + r); yy++) for (let xx = Math.floor(cx - r); xx <= Math.ceil(cx + r); xx++) {
    if (xx < 1 || yy < 1 || xx >= c.half || yy >= c.H - 1 || nearFort(xx, yy)) continue;
    if ((xx - cx) ** 2 + (yy - cy) ** 2 <= r * r + c.rnd() * 1.5 && c.g[yy][xx] === onto) { c.g[yy][xx] = T.BUSH; c.k[yy][xx] = kind; }
  }
}

const GEN = {
  pradera(c) {
    const { rnd, half, H } = c;
    const blocks = 16 + Math.floor(rnd() * 7);
    for (let i = 0; i < blocks; i++) {
      let bw = 1 + Math.floor(rnd() * 3), bh = 1 + Math.floor(rnd() * 3);
      if (rnd() < 0.35) { if (rnd() < 0.5) { bw = 4 + Math.floor(rnd() * 5); bh = 1; } else { bw = 1; bh = 4 + Math.floor(rnd() * 5); } }
      const x = 2 + Math.floor(rnd() * (half - 2 - bw)), y = 2 + Math.floor(rnd() * (H - 3 - bh));
      let ok = true;
      for (let yy = y - 1; yy <= y + bh && ok; yy++) for (let xx = x - 1; xx <= x + bw; xx++) if (nearFort(xx, yy)) { ok = false; break; }
      if (!ok) continue;
      for (let yy = y; yy < y + bh; yy++) for (let xx = x; xx < x + bw; xx++) put(c, xx, yy, T.WALL, 's');
    }
    const clusters = 13 + Math.floor(rnd() * 5);
    for (let i = 0; i < clusters; i++) bushBlob(c, 2 + Math.floor(rnd() * (half - 3)), 2 + Math.floor(rnd() * (H - 4)), 1 + rnd() * 1.8);
  },

  bosque(c) {
    const { rnd, half, H } = c;
    // Árboles sueltos (cada uno ocupa una casilla) con un claro en el centro
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < half; x++) {
      const clearing = x >= half - 6 && Math.abs(y - H / 2) < 4;
      if (clearing || rnd() > 0.13) continue;
      // evitar árboles pegados en diagonal que cierren pasillos
      if (c.g[y - 1][x - 1] === T.WALL || c.g[y - 1][x] === T.WALL || c.g[y][x - 1] === T.WALL) continue;
      put(c, x, y, T.WALL, 't');
    }
    // Algunos troncos caídos (filas de 2-3 árboles)
    for (let i = 0; i < 5; i++) {
      const x = 3 + Math.floor(rnd() * (half - 8)), y = 3 + Math.floor(rnd() * (H - 6)), len = 2 + Math.floor(rnd() * 2);
      for (let k = 0; k < len; k++) put(c, x + k, y, T.WALL, 'r');
    }
    const clusters = 20 + Math.floor(rnd() * 6);
    for (let i = 0; i < clusters; i++) bushBlob(c, 2 + Math.floor(rnd() * (half - 3)), 2 + Math.floor(rnd() * (H - 4)), 1.2 + rnd() * 2);
  },

  granja(c) {
    const { rnd, half, H } = c;
    // Graneros: bloques macizos
    const barns = 2 + Math.floor(rnd() * 2);
    for (let i = 0; i < barns; i++) {
      const bw = 4 + Math.floor(rnd() * 2), bh = 3 + Math.floor(rnd() * 2);
      const x = 12 + Math.floor(rnd() * (half - 14 - bw)), y = 2 + Math.floor(rnd() * (H - 4 - bh));
      for (let yy = y; yy < y + bh; yy++) for (let xx = x; xx < x + bw; xx++) put(c, xx, yy, T.WALL, 'b');
    }
    // Corrales: rectángulos de cerca con dos puertas
    const pens = 3 + Math.floor(rnd() * 2);
    for (let i = 0; i < pens; i++) {
      const pw = 6 + Math.floor(rnd() * 4), ph = 5 + Math.floor(rnd() * 3);
      const x = 12 + Math.floor(rnd() * (half - 12 - pw)), y = 2 + Math.floor(rnd() * (H - 3 - ph));
      // Perímetro en orden (arriba → derecha → abajo → izquierda) para que las puertas sean huecos continuos
      const ring = [];
      for (let xx = x; xx < x + pw; xx++) ring.push([xx, y]);
      for (let yy = y + 1; yy < y + ph; yy++) ring.push([x + pw - 1, yy]);
      for (let xx = x + pw - 2; xx >= x; xx--) ring.push([xx, y + ph - 1]);
      for (let yy = y + ph - 2; yy > y; yy--) ring.push([x, yy]);
      const g0 = Math.floor(rnd() * ring.length), gates = [g0, (g0 + Math.floor(ring.length / 2)) % ring.length];
      ring.forEach(([xx, yy], idx) => {
        if (gates.some((gi) => Math.min(Math.abs(gi - idx), ring.length - Math.abs(gi - idx)) <= 1)) return;
        if (c.g[yy]?.[xx] === T.FLOOR) put(c, xx, yy, T.WALL, 'f');
      });
      // Heno dentro del corral
      if (rnd() < 0.8) { const hx = x + 2 + Math.floor(rnd() * (pw - 4)), hy = y + 2 + Math.floor(rnd() * Math.max(1, ph - 4)); put(c, hx, hy, T.BUSH, 'y'); put(c, hx + 1, hy, T.BUSH, 'y'); }
    }
    // Pacas de heno sueltas (escondites) y algunos arbustos
    for (let i = 0; i < 16; i++) {
      const x = 2 + Math.floor(rnd() * (half - 4)), y = 2 + Math.floor(rnd() * (H - 4));
      if (c.g[y][x] !== T.FLOOR) continue;
      put(c, x, y, T.BUSH, 'y');
      if (rnd() < 0.6 && c.g[y][x + 1] === T.FLOOR) put(c, x + 1, y, T.BUSH, 'y');
      if (rnd() < 0.4 && c.g[y + 1][x] === T.FLOOR) put(c, x, y + 1, T.BUSH, 'y');
    }
    for (let i = 0; i < 6; i++) bushBlob(c, 2 + Math.floor(rnd() * (half - 3)), 2 + Math.floor(rnd() * (H - 4)), 1 + rnd() * 1.3);
  },

  rio(c) {
    const { rnd, half, H } = c;
    // Río serpenteante en el centro (al reflejarse queda simétrico)
    const phase = rnd() * 6;
    const bridges = new Set();
    const nB = 3;
    for (let i = 0; i < nB; i++) {
      const y = Math.floor(3 + ((H - 6) * (i + 0.5)) / nB + (rnd() - 0.5) * 3);
      bridges.add(y); bridges.add(y + 1);
    }
    for (let y = 1; y < H - 1; y++) {
      const w = 2 + Math.round(1.2 + Math.sin(y * 0.35 + phase) * 1.2);
      for (let x = half - w; x < half; x++) {
        if (bridges.has(y)) { c.g[y][x] = T.FLOOR; c.k[y][x] = '='; } // puente
        else { c.g[y][x] = T.WATER; c.k[y][x] = '~'; }
      }
    }
    // Un estanque cerca de cada fuerte
    const px = 14 + Math.floor(rnd() * 4), py = rnd() < 0.5 ? 6 + Math.floor(rnd() * 3) : H - 9 + Math.floor(rnd() * 3);
    for (let yy = py - 2; yy <= py + 2; yy++) for (let xx = px - 3; xx <= px + 3; xx++) {
      if ((xx - px) ** 2 / 9 + (yy - py) ** 2 / 4 <= 1 + rnd() * 0.3) put(c, xx, yy, T.WATER, '~');
    }
    // Rocas en las orillas y en el campo
    for (let i = 0; i < 22; i++) {
      const x = 2 + Math.floor(rnd() * (half - 7)), y = 2 + Math.floor(rnd() * (H - 4));
      if (c.g[y][x] !== T.FLOOR) continue;
      put(c, x, y, T.WALL, 'r');
      if (rnd() < 0.5 && c.g[y][x + 1] === T.FLOOR) put(c, x + 1, y, T.WALL, 'r');
      if (rnd() < 0.3 && c.g[y + 1][x] === T.FLOOR) put(c, x, y + 1, T.WALL, 'r');
    }
    // Juncos/arbustos junto al agua
    for (let i = 0; i < 14; i++) bushBlob(c, 2 + Math.floor(rnd() * (half - 5)), 2 + Math.floor(rnd() * (H - 4)), 1 + rnd() * 1.6);
  },

  laberinto(c) {
    const { rnd, half, H, g, k } = c;
    // Todo seto, luego se cavan pasillos de 2 casillas (celdas de 3x3)
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < half; x++) if (!nearFort(x, y)) { g[y][x] = T.WALL; k[y][x] = 'h'; }
    const CW = Math.floor((half - 1) / 3), CH = Math.floor((H - 1) / 3); // celdas que caben en la mitad
    const seen = new Uint8Array(CW * CH);
    const carve = (x, y) => { if (x >= 1 && y >= 1 && x < half && y < H - 1) { g[y][x] = T.FLOOR; k[y][x] = '.'; } };
    const cellXY = (i, j) => [1 + i * 3, 1 + j * 3];
    const open = (i, j) => { const [x, y] = cellXY(i, j); carve(x, y); carve(x + 1, y); carve(x, y + 1); carve(x + 1, y + 1); };
    const stack = [[0, 0]]; seen[0] = 1; open(0, 0);
    while (stack.length) {
      const [i, j] = stack[stack.length - 1];
      const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([di, dj]) => [i + di, j + dj, di, dj])
        .filter(([a, b]) => a >= 0 && b >= 0 && a < CW && b < CH && !seen[b * CW + a]);
      if (!nb.length) { stack.pop(); continue; }
      const [a, b, di, dj] = nb[Math.floor(rnd() * nb.length)];
      seen[b * CW + a] = 1; open(a, b);
      const [x, y] = cellXY(i, j);
      if (di === 1) { carve(x + 2, y); carve(x + 2, y + 1); }
      if (di === -1) { carve(x - 1, y); carve(x - 1, y + 1); }
      if (dj === 1) { carve(x, y + 2); carve(x + 1, y + 2); }
      if (dj === -1) { carve(x, y - 1); carve(x + 1, y - 1); }
      stack.push([a, b]);
    }
    // Ciclos extra para que no sea un laberinto perfecto (evita callejones eternos)
    for (let n = 0; n < 12; n++) {
      const i = Math.floor(rnd() * (CW - 1)), j = Math.floor(rnd() * CH), [x, y] = cellXY(i, j);
      carve(x + 2, y); carve(x + 2, y + 1);
      const i2 = Math.floor(rnd() * CW), j2 = Math.floor(rnd() * (CH - 1)), [x2, y2] = cellXY(i2, j2);
      carve(x2, y2 + 2); carve(x2 + 1, y2 + 2);
    }
    // Aberturas hacia la otra mitad y plaza central
    for (let j = 0; j < CH; j++) if (rnd() < 0.55) { const [, y] = cellXY(0, j); for (let x = 3 * CW; x < half; x++) { carve(x, y); carve(x, y + 1); } }
    const cy = H / 2;
    for (let y = cy - 5; y <= cy + 4; y++) for (let x = half - 5; x < half; x++) carve(x, y);
    // Pasillo hacia el fuerte (a la altura de su entrada)
    const fy = Math.floor((FORT.y0 + FORT.y1) / 2);
    for (let x = 9; x <= 13; x++) for (let y = fy; y <= fy + 1; y++) carve(x, y);
    // Pocos escondites: arbustos en algunos callejones
    for (let n = 0; n < 9; n++) {
      const x = 1 + Math.floor(rnd() * (half - 1)), y = 1 + Math.floor(rnd() * (H - 2));
      if (g[y][x] === T.FLOOR && !nearFort(x, y)) { g[y][x] = T.BUSH; k[y][x] = 'g'; }
    }
    // La plaza tiene un seto decorativo en cruz
    put(c, half - 3, cy - 2, T.WALL, 'h'); put(c, half - 3, cy + 1, T.WALL, 'h');
  },
};

// ---------- cambios por temporada (mitad izquierda, antes de reflejar) ----------
function applySeason(c, season) {
  const { rnd, half, H, g, k } = c;
  if (season === 'invierno') {
    for (let y = 0; y < H; y++) for (let x = 0; x < half; x++) if (g[y][x] === T.WATER) { g[y][x] = T.ICE; k[y][x] = '*'; }
    // Charcos congelados sueltos
    for (let i = 0; i < 4; i++) {
      const cx = 4 + Math.floor(rnd() * (half - 8)), cy = 3 + Math.floor(rnd() * (H - 6));
      for (let yy = cy - 1; yy <= cy + 1; yy++) for (let xx = cx - 2; xx <= cx + 2; xx++) if (g[yy]?.[xx] === T.FLOOR && !nearFort(xx, yy) && rnd() < 0.8) { g[yy][xx] = T.ICE; k[yy][xx] = '*'; }
    }
    // Arbustos con nieve: mismo efecto, distinto aspecto
    for (let y = 0; y < H; y++) for (let x = 0; x < half; x++) if (g[y][x] === T.BUSH && k[y][x] === 'g') k[y][x] = 'n';
  } else if (season === 'primavera') {
    for (let i = 0; i < 6; i++) {
      const cx = 4 + Math.floor(rnd() * (half - 7)), cy = 3 + Math.floor(rnd() * (H - 6)), r = 1 + rnd() * 1.4;
      for (let yy = Math.floor(cy - r); yy <= Math.ceil(cy + r); yy++) for (let xx = Math.floor(cx - r); xx <= Math.ceil(cx + r); xx++) {
        if (g[yy]?.[xx] === T.FLOOR && !nearFort(xx, yy) && (xx - cx) ** 2 + (yy - cy) ** 2 <= r * r + rnd()) { g[yy][xx] = T.MUD; k[yy][xx] = 'm'; }
      }
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < half; x++) if (g[y][x] === T.BUSH && k[y][x] === 'g' && rnd() < 0.35) k[y][x] = 'p'; // arbusto en flor
  } else if (season === 'otono') {
    for (let i = 0; i < 7; i++) bushBlob(c, 3 + Math.floor(rnd() * (half - 5)), 2 + Math.floor(rnd() * (H - 4)), 0.8 + rnd() * 1.1, 'l');
  }
}

function tryGenerate(seed, level, season) {
  const rnd = mulberry32(seed);
  const W = MAP_W, H = MAP_H, half = W / 2;
  const g = Array.from({ length: H }, () => new Array(W).fill(T.FLOOR));
  const k = Array.from({ length: H }, () => new Array(W).fill('.'));
  const c = { g, k, rnd, half, H, W };

  (GEN[level] || GEN.pradera)(c);
  applySeason(c, season);

  // Bordes
  const border = { pradera: 's', bosque: 't', granja: 'f', rio: 'r', laberinto: 'h' }[level] || 's';
  for (let x = 0; x < half; x++) { g[0][x] = T.WALL; g[H - 1][x] = T.WALL; k[0][x] = k[H - 1][x] = border; }
  for (let y = 0; y < H; y++) { g[y][0] = T.WALL; k[y][0] = border; }

  // Zona del fuerte despejada + fuerte con muralla y dos entradas
  for (let y = FORT.y0 - 4; y <= FORT.y1 + 4; y++) for (let x = 1; x <= 10; x++) { g[y][x] = T.FLOOR; k[y][x] = '.'; }
  for (let y = FORT.y0; y <= FORT.y1; y++) for (let x = FORT.x0; x <= FORT.x1; x++) g[y][x] = T.FORT_RED;
  for (let x = 1; x <= 8; x++) { g[FORT.y0 - 2][x] = T.WALL; g[FORT.y1 + 2][x] = T.WALL; k[FORT.y0 - 2][x] = k[FORT.y1 + 2][x] = 'w'; }
  for (let y = FORT.y0 - 2; y <= FORT.y1 + 2; y++) { g[y][8] = T.WALL; k[y][8] = 'w'; }
  const mid = Math.floor((FORT.y0 + FORT.y1) / 2);
  g[mid][8] = T.FLOOR; g[mid + 1][8] = T.FLOOR; k[mid][8] = k[mid + 1][8] = '.';
  const gateY = rnd() < 0.5 ? FORT.y0 - 2 : FORT.y1 + 2;
  g[gateY][4] = T.FLOOR; g[gateY][5] = T.FLOOR; k[gateY][4] = k[gateY][5] = '.';

  // Espejo
  for (let y = 0; y < H; y++) for (let x = 0; x < half; x++) {
    let v = g[y][x];
    if (v === T.FORT_RED) v = T.FORT_BLUE;
    g[y][W - 1 - x] = v; k[y][W - 1 - x] = k[y][x];
  }

  // Conectividad: lo que no se alcanza desde el fuerte rojo se vuelve muro
  const seen = new Uint8Array(W * H);
  const sx = FORT.x0 + 2, sy = mid;
  const stack = [sy * W + sx]; seen[sy * W + sx] = 1;
  while (stack.length) {
    const cc = stack.pop(); const x = cc % W, y = (cc / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const kk = ny * W + nx;
      if (seen[kk] || g[ny][nx] === T.WALL) continue;
      seen[kk] = 1; stack.push(kk);
    }
  }
  if (!seen[sy * W + (W - 1 - sx)]) return null;
  let open = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (g[y][x] === T.WALL) continue;
    if (!seen[y * W + x]) { g[y][x] = T.WALL; if (k[y][x] === '.' || k[y][x] === '~') k[y][x] = border; } else open++;
  }
  const minOpen = level === 'laberinto' ? 0.42 : 0.55;
  if (open < W * H * minOpen) return null;

  const fortRect = (x0, x1) => ({
    x0, x1, y0: FORT.y0, y1: FORT.y1,
    cx: ((x0 + x1 + 1) / 2) * TILE, cy: ((FORT.y0 + FORT.y1 + 1) / 2) * TILE,
  });
  const forts = { red: fortRect(FORT.x0, FORT.x1), blue: fortRect(W - 1 - FORT.x1, W - 1 - FORT.x0) };

  // floorCells: casillas transitables "secas" (aparición de objetos y del Objetivo)
  const floorCells = [], bushCells = [], fortCells = { red: [], blue: [] };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = g[y][x];
    if (v === T.FLOOR || v === T.MUD) floorCells.push([x, y]);
    else if (v === T.BUSH) { bushCells.push([x, y]); floorCells.push([x, y]); }
    else if (v === T.FORT_RED) fortCells.red.push([x, y]);
    else if (v === T.FORT_BLUE) fortCells.blue.push([x, y]);
  }
  return { w: W, h: H, tiles: g, kinds: k.map((row) => row.join('')), seed, forts, floorCells, bushCells, fortCells };
}

// Decoración de eventos (no bloquea ni afecta las reglas)
function makeDeco(m, event, rnd) {
  if (!event) return [];
  const type = event === 'halloween' ? 'pumpkin' : 'gift';
  const deco = [];
  const near = m.floorCells.filter(([x, y]) => m.tiles[y][x] === T.FLOOR &&
    [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => m.tiles[y + dy]?.[x + dx] === T.WALL));
  for (let i = 0; i < 22 && near.length; i++) {
    const [x, y] = near.splice(Math.floor(rnd() * near.length), 1)[0];
    deco.push({ type, x, y, v: Math.floor(rnd() * 4) });
  }
  if (event === 'navidad') {
    for (const f of ['red', 'blue']) deco.push({ type: 'xmastree', x: m.forts[f].x0 + 2, y: m.forts[f].y0 - 1, v: 0 });
  }
  return deco;
}

// ---------- utilidades de geometría ----------
export const cellCenter = (cx, cy) => ({ x: cx * TILE + TILE / 2, y: cy * TILE + TILE / 2 });

export function lineOfSight(map, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  const steps = Math.ceil(Math.hypot(dx, dy) / 8);
  for (let i = 1; i < steps; i++) {
    const x = x0 + (dx * i) / steps, y = y0 + (dy * i) / steps;
    if (isWall(map, Math.floor(x / TILE), Math.floor(y / TILE))) return false;
  }
  return true;
}

// BFS en 8 direcciones (sin cortar esquinas). Devuelve centros de celda en píxeles.
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
export function findPath(map, fx, fy, gx, gy) {
  const W = map.w, H = map.h;
  const sx = Math.floor(fx / TILE), sy = Math.floor(fy / TILE);
  const tx = Math.floor(gx / TILE), ty = Math.floor(gy / TILE);
  if (isWall(map, tx, ty)) return [];
  if (sx === tx && sy === ty) return [];
  const prev = new Int32Array(W * H).fill(-1);
  const start = sy * W + sx, goal = ty * W + tx;
  prev[start] = start;
  const queue = new Int32Array(W * H); let qh = 0, qt = 0;
  queue[qt++] = start;
  while (qh < qt) {
    const c = queue[qh++];
    if (c === goal) break;
    const x = c % W, y = (c / W) | 0;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (isWall(map, nx, ny)) continue;
      if (dx && dy && (isWall(map, x + dx, y) || isWall(map, x, y + dy))) continue;
      const k = ny * W + nx;
      if (prev[k] !== -1) continue;
      prev[k] = c; queue[qt++] = k;
    }
  }
  if (prev[goal] === -1) return [];
  const path = [];
  for (let c = goal; c !== start; c = prev[c]) path.push(cellCenter(c % W, (c / W) | 0));
  return path.reverse();
}
