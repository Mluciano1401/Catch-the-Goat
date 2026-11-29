// Colisiones y movimiento compartidos: el servidor los usa para la simulación autoritativa y el
// cliente para predecir su propio movimiento, así ambos mueven exactamente igual.
import { TILE, T, PLAYER_RADIUS as R } from './constants.js';
import { TERRAIN, ICE_GRIP } from './levels.js';

export function isWall(map, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return true;
  return map.tiles[ty][tx] === T.WALL;
}

export function tileAt(map, px, py) {
  const tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return T.WALL;
  return map.tiles[ty][tx];
}

export function circleHitsWall(map, x, y, r) {
  const x0 = Math.floor((x - r) / TILE), x1 = Math.floor((x + r) / TILE);
  const y0 = Math.floor((y - r) / TILE), y1 = Math.floor((y + r) / TILE);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (!isWall(map, tx, ty)) continue;
      const cx = Math.max(tx * TILE, Math.min(x, (tx + 1) * TILE));
      const cy = Math.max(ty * TILE, Math.min(y, (ty + 1) * TILE));
      if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) return true;
    }
  }
  return false;
}

export function terrainAt(map, x, y) {
  const t = tileAt(map, x, y);
  return t === T.WATER ? 'water' : t === T.ICE ? 'ice' : t === T.MUD ? 'mud' : null;
}

// Límites en píxeles del fuerte de un equipo (el centro del jugador no deja que el cuerpo salga)
export function fortBounds(map, team) {
  const f = map.forts[team];
  return { x0: f.x0 * TILE + R, x1: (f.x1 + 1) * TILE - R, y0: f.y0 * TILE + R, y1: (f.y1 + 1) * TILE - R };
}

// Movimiento por sub-pasos con colisión separada por eje (permite deslizarse por muros)
export function moveCircle(map, p, dx, dy, bounds = null) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 4));
  const sx = dx / steps, sy = dy / steps;
  const okX = (x) => !bounds || (x >= bounds.x0 && x <= bounds.x1);
  const okY = (y) => !bounds || (y >= bounds.y0 && y <= bounds.y1);
  for (let i = 0; i < steps; i++) {
    if (okX(p.x + sx) && !circleHitsWall(map, p.x + sx, p.y, R)) p.x += sx;
    if (okY(p.y + sy) && !circleHitsWall(map, p.x, p.y + sy, R)) p.y += sy;
  }
}

/**
 * Un paso de movimiento de un jugador ({ x, y, vx, vy }).
 * sp: velocidad ya ajustada por efectos (objetos, cargar al Objetivo), sin contar el terreno.
 * frozen: aturdido o atrapado (no avanza); rooted: atrapado (ni siquiera resbala en el hielo).
 * wind: empuje del viento en px/s ({ x, y }) durante una tormenta; no mueve a quien está atrapado.
 */
export function stepPlayer(map, p, mx, my, sp, dt, { frozen = false, rooted = false, bounds = null, wind = null } = {}) {
  const terrain = terrainAt(map, p.x, p.y);
  if (frozen) { mx = 0; my = 0; }
  const len = Math.hypot(mx, my);
  if (len > 1) { mx /= len; my /= len; }
  if (terrain) sp *= TERRAIN[terrain].speed;
  let tvx = mx * sp, tvy = my * sp;
  if (wind && !rooted) { tvx += wind.x; tvy += wind.y; }
  if (terrain === 'ice' && !rooted) {
    // Sobre hielo la velocidad cambia poco a poco: cuesta frenar y girar
    const k = 1 - Math.exp(-ICE_GRIP * dt);
    p.vx += (tvx - p.vx) * k; p.vy += (tvy - p.vy) * k;
  } else { p.vx = tvx; p.vy = tvy; }
  if (Math.abs(p.vx) + Math.abs(p.vy) < 0.5) return;
  const bx = p.x, by = p.y;
  moveCircle(map, p, p.vx * dt, p.vy * dt, bounds);
  // Al chocar con un muro se pierde el impulso en ese eje
  if (Math.abs(p.x - bx) < Math.abs(p.vx * dt) * 0.5) p.vx = 0;
  if (Math.abs(p.y - by) < Math.abs(p.vy * dt) * 0.5) p.vy = 0;
}
