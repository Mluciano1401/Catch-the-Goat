import { ROLE, TACKLE, ITEMS, STORM, SPEED } from '../shared/constants.js';
import { findPath, cellCenter, isWall } from './map.js';
import { TILE, T } from '../shared/constants.js';

// IA sencilla para completar partidas o reemplazar jugadores desconectados.
// Los bots usan la misma información de visibilidad que tendría un humano de su grupo.

const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const rand = (a, b) => a + Math.random() * (b - a);

export function botThink(game, p, dt) {
  if (!p.bot) p.bot = { path: [], goal: null, repathAt: 0, actAt: 0, itemAt: 0, stuckAt: 0, lastPos: { x: p.x, y: p.y }, heldSince: [] };
  const b = p.bot, now = game.now;
  if (p.role === ROLE.TARGET) targetThink(game, p, b, now);
  else hunterThink(game, p, b, now);
  followPath(game, p, b, now);
}

function setGoal(game, p, b, goal, now, force = false) {
  if (!goal) { b.goal = null; b.path = []; return; }
  const moved = !b.goal || Math.hypot(b.goal.x - goal.x, b.goal.y - goal.y) > 40;
  if (!force && !moved && now < b.repathAt) return;
  b.goal = { x: goal.x, y: goal.y };
  b.path = findPath(game.map, p.x, p.y, goal.x, goal.y);
  b.repathAt = now + rand(0.35, 0.55);
}

function followPath(game, p, b, now) {
  if (p.carriedBy) { p.input = { mx: 0, my: 0 }; return; }
  while (b.path.length && d(p, b.path[0]) < 7) b.path.shift();
  let next = b.path[0];
  if (!next && b.goal && d(p, b.goal) > 6) next = b.goal;
  if (!next) { p.input = { mx: 0, my: 0 }; return; }
  const dx = next.x - p.x, dy = next.y - p.y, len = Math.hypot(dx, dy) || 1;
  p.input = { mx: dx / len, my: dy / len };
  // Con viento apuntan un poco contra él (como haría una persona) para no salirse del camino
  const wind = game.windNow();
  if (wind) {
    const sp = SPEED[p.role];
    const ax = p.input.mx - (wind.x / sp) * 0.6, ay = p.input.my - (wind.y / sp) * 0.6, al = Math.hypot(ax, ay) || 1;
    p.input = { mx: ax / al, my: ay / al };
  }
  // Dentro de la marca de un rayo: salir de ella antes que nada
  const bolt = game.storm?.bolts.find((bo) => d(p, bo) < STORM.boltRadius + 16);
  if (bolt) {
    const ex = p.x - bolt.x, ey = p.y - bolt.y, el = Math.hypot(ex, ey) || 1;
    p.input = { mx: ex / el, my: ey / el };
    return;
  }

  // Detección de atascos: si no avanza, empujón aleatorio y recálculo
  if (now >= b.stuckAt) {
    const moved = d(p, b.lastPos);
    const canMove = p.fx.stun <= now && p.fx.root <= now && !(p.role === ROLE.HUNTER && now < game.hunterReleaseAt);
    if (canMove && moved < 4) {
      p.input = { mx: rand(-1, 1), my: rand(-1, 1) };
      b.repathAt = 0;
    }
    b.lastPos = { x: p.x, y: p.y };
    b.stuckAt = now + 1;
  }
}

function randomCell(game, preferBush) {
  const list = preferBush && game.map.bushCells.length ? game.map.bushCells : game.map.floorCells;
  const [x, y] = list[Math.floor(Math.random() * list.length)];
  return cellCenter(x, y);
}

function nearestItem(game, p, maxDist) {
  let best = null, bd = maxDist;
  for (const it of game.items) { const dd = d(it, p); if (dd < bd) { best = it; bd = dd; } }
  return best;
}

function useSlot(game, p, type) {
  const i = p.inventory.indexOf(type);
  if (i < 0) return false;
  game.handleAction(p.id, { type: 'use', slot: i });
  return true;
}

// ---------------- Cazador ----------------
function hunterThink(game, p, b, now) {
  const t = game.target, team = p.team;
  if (now < game.hunterReleaseAt) { setGoal(game, p, b, null, now); return; }
  const targetVisible = game.vis[team].has(t.id);
  const enemies = [...game.players.values()].filter((q) => q.role === ROLE.HUNTER && q.team !== team && game.vis[team].has(q.id));

  // Placaje
  if (!p.carrying && now >= p.tackleReadyAt) {
    for (const q of game.players.values()) {
      if (q.carriedBy || !game.isEnemy(p, q)) continue;
      if (d(p, q) > TACKLE.range - 4) continue;
      const important = q.carrying || q.role === ROLE.TARGET || d(q, t) < 150 || Math.random() < 0.03;
      if (important) { game.handleAction(p.id, { type: 'tackle' }); break; }
    }
  }

  // Objetos
  if (now >= b.itemAt && p.inventory.length) {
    b.itemAt = now + 0.5;
    const nearEnemy = enemies.reduce((m, q) => Math.min(m, d(p, q)), Infinity);
    if (p.carrying) {
      if (nearEnemy < 170 && (useSlot(game, p, 'shield') || useSlot(game, p, 'ice'))) {}
      else useSlot(game, p, 'speed') || (nearEnemy < 260 && useSlot(game, p, 'trap'));
    } else if (t.carriedBy && game.players.get(t.carriedBy).team !== team) {
      const c = game.players.get(t.carriedBy);
      if (d(p, c) < ITEMS.ice.radius) useSlot(game, p, 'ice');
      else useSlot(game, p, 'speed');
    } else if (targetVisible && d(p, t) > 90) {
      useSlot(game, p, 'speed') || (d(p, t) < 180 && useSlot(game, p, 'ice'));
    } else if (!targetVisible) {
      const ls = game.lastSeen[team];
      if (!ls || now - ls.t > 10) useSlot(game, p, 'radar');
    }
    if (p.inventory.length >= 2 && Math.random() < 0.05) useSlot(game, p, p.inventory[0]);
  }

  // Meta de movimiento
  let goal = null;
  if (p.carrying) {
    const f = game.map.forts[team];
    goal = { x: f.cx, y: f.cy };
  } else if (t.carriedBy) {
    const c = game.players.get(t.carriedBy);
    if (c.team === team) {
      // Escoltar: perseguir al rival más cercano al portador, o acompañarlo
      const threat = enemies.filter((q) => d(q, c) < 260).sort((a, b2) => d(a, c) - d(b2, c))[0];
      goal = threat || { x: c.x + (p.x > c.x ? 30 : -30), y: c.y };
    } else goal = c;
  } else if (targetVisible) {
    goal = t;
  } else {
    const ls = game.lastSeen[team];
    if (ls && now - ls.t < 14 && b.ignoreLs !== ls.t) {
      goal = ls;
      if (d(p, ls) < 48) b.ignoreLs = ls.t;
    } else {
      if (p.inventory.length < 2) goal = nearestItem(game, p, 320);
      if (!goal) {
        if (!b.wander || now > b.wanderUntil || d(p, b.wander) < 40) {
          b.wander = randomCell(game, Math.random() < 0.35);
          b.wanderUntil = now + 9;
        }
        goal = b.wander;
      }
    }
  }
  setGoal(game, p, b, goal, now);
}

// ---------------- Objetivo ----------------
// Distancia al fuerte más cercano: cerca de un fuerte, a la oveja la capturan y la entregan en segundos
const fortDist = (game, c) => Math.min(d(c, { x: game.map.forts.red.cx, y: game.map.forts.red.cy }), d(c, { x: game.map.forts.blue.cx, y: game.map.forts.blue.cy }));

function pickFlee(game, p, threats) {
  let best = null, bs = -Infinity;
  for (let i = 0; i < 40; i++) {
    const cx = Math.floor(p.x / TILE + rand(-11, 11)), cy = Math.floor(p.y / TILE + rand(-11, 11));
    if (isWall(game.map, cx, cy)) continue;
    const c = cellCenter(cx, cy);
    const minThreat = threats.reduce((m, q) => Math.min(m, d(c, q)), Infinity);
    const bush = game.map.tiles[cy][cx] === T.BUSH ? 90 : 0;
    // Evitar huir "a través" de un cazador
    const toward = threats.some((q) => d(c, q) < d(p, q) - 20) ? -120 : 0;
    const fortPenalty = fortDist(game, c) < 14 * TILE ? -150 : 0;
    const score = minThreat - 0.25 * d(c, p) + bush + toward + fortPenalty;
    if (score > bs) { bs = score; best = c; }
  }
  return best;
}

function targetThink(game, p, b, now) {
  if (p.carriedBy) {
    if (now >= b.actAt) { b.actAt = now + rand(0.1, 0.16); game.handleAction(p.id, { type: 'struggle' }); }
    if (now >= b.itemAt) { b.itemAt = now + 0.7; useSlot(game, p, 'smoke'); }
    b.path = []; b.goal = null;
    return;
  }
  const threats = [...game.players.values()].filter((h) =>
    h.role === ROLE.HUNTER && game.vis.target.has(h.id) && d(p, h) < 320 &&
    now >= game.hunterReleaseAt && !(h.fx.stun > now && d(p, h) > 80));
  const nd = threats.reduce((m, q) => Math.min(m, d(p, q)), Infinity);

  if (threats.length) {
    b.lastThreat = now;
    if (now >= b.itemAt && p.inventory.length) {
      b.itemAt = now + 0.4;
      if (nd < 70) useSlot(game, p, 'shield') || useSlot(game, p, 'ice') || useSlot(game, p, 'smoke');
      else if (nd < 140) useSlot(game, p, 'invis') || useSlot(game, p, 'ice') || useSlot(game, p, 'speed');
      else if (nd < 230) useSlot(game, p, 'speed') || useSlot(game, p, 'trap');
    }
    if (!b.flee || now >= b.fleeAt || d(p, b.flee) < 40) {
      b.flee = pickFlee(game, p, threats) || randomCell(game, true);
      b.fleeAt = now + 0.8;
      setGoal(game, p, b, b.flee, now, true);
    } else setGoal(game, p, b, b.flee, now);
    return;
  }
  b.flee = null;

  if (now >= b.itemAt && p.inventory.includes('radar') && Math.random() < 0.02) useSlot(game, p, 'radar');

  // Recoger objetos cercanos si está tranquilo
  if (p.inventory.length < 2 && now - (b.lastThreat || -99) > 3) {
    const it = nearestItem(game, p, 260);
    if (it) { setGoal(game, p, b, it, now); return; }
  }

  // Esconderse en arbustos y cambiar de escondite de vez en cuando
  const inBush = game.map.tiles[Math.floor(p.y / TILE)][Math.floor(p.x / TILE)] === T.BUSH;
  if (inBush && b.hideUntil && now < b.hideUntil && (!b.hide || d(p, b.hide) < 20)) { setGoal(game, p, b, null, now); return; }
  if (!b.hide || (b.hideUntil && now >= b.hideUntil)) {
    // Escondite cercano y lejos de los fuertes; si no hay, el más alejado de los fuertes que se haya visto
    let pick = null, fallback = null;
    for (let i = 0; i < 40; i++) {
      const c = randomCell(game, true);
      if (d(c, p) < 18 * TILE && fortDist(game, c) > 16 * TILE && (!pick || Math.random() < 0.5)) pick = c;
      if (!fallback || fortDist(game, c) > fortDist(game, fallback)) fallback = c;
    }
    b.hide = pick || fallback;
    b.hideUntil = null;
  }
  if (d(p, b.hide) < 20 && !b.hideUntil) b.hideUntil = now + rand(12, 24);
  setGoal(game, p, b, b.hide, now);
}
