import {
  T, ROLE, TEAM_NAMES, PLAYER_RADIUS as R, SPEED, CARRY_SPEED_FACTOR, VIEW_RADIUS,
  BUSH_REVEAL_DIST, TACKLE, CAPTURE_RANGE, RELEASE_IMMUNITY, STRUGGLE, MATCH, ITEMS,
  ITEM_WEIGHTS, ITEM_SPAWN, INVENTORY_SIZE, F, EMOTES, EMOTE, STORM,
  sanitizeCustom,
} from '../shared/constants.js';
import { generateMap, lineOfSight, mulberry32, cellCenter } from './map.js';
import { tileAt, stepPlayer, fortBounds } from '../shared/movement.js';
import { LEVELS, SEASONS, EVENTS } from '../shared/levels.js';
import { botThink } from './bots.js';

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// De dónde viene el viento según hacia dónde empuja (0 = hacia el este, luego en sentido antihorario)
const WIND_NAMES = ['del oeste', 'del suroeste', 'del sur', 'del sureste', 'del este', 'del noreste', 'del norte', 'del noroeste'];
const GROUPS = ['red', 'blue', 'target'];
// Compensación de latencia en los placajes: el atacante ve a los rivales con retraso
// (su ping más la interpolación del cliente), así que se revisa también dónde estaban entonces.
const INTERP_DELAY = 0.09;   // retraso de interpolación del cliente, en segundos
const MAX_REWIND = 0.25;     // nunca se mira más atrás que esto
const HISTORY_SPAN = 0.4;

/**
 * Una partida. Es autoritativa: los clientes solo envían intenciones
 * (dirección de movimiento y acciones) y el servidor decide el resultado.
 */
export class Game {
  constructor(participants, settings) {
    this.settings = settings;
    this.seed = (Math.random() * 1e9) >>> 0;
    this.rnd = mulberry32(this.seed ^ 0x9e3779b9);
    this.level = LEVELS[settings.level] ? settings.level : 'pradera';
    this.season = SEASONS[settings.season] ? settings.season : 'verano';
    this.event = EVENTS[settings.event] ? settings.event : null;
    this.map = generateMap(this.seed, this.level, this.season, this.event);
    const L = LEVELS[this.level], S = SEASONS[this.season];
    this.visionMul = L.visionMul * S.visionMul;
    this.itemInterval = L.itemInterval * S.itemMul;

    this.now = 0;
    this.phase = 'countdown';
    // Presentación del rol + cuenta regresiva; el reloj de juego empieza después
    const go = MATCH.intro + MATCH.countdown;
    this.countdownEnd = go;
    this.hunterReleaseAt = go + MATCH.targetHeadStart;
    this.huntersReleased = false;
    this.endAt = go + settings.duration;
    this.nextReveal = this.hunterReleaseAt + MATCH.revealInterval;
    this.revealUntil = 0;
    this.nextItemAt = go + this.itemInterval;
    // Modo tormenta: calma → aviso → tormenta → calma…
    this.storm = { state: 'calm', next: this.hunterReleaseAt + this.between(STORM.firstAfter), until: 0, wind: { x: 0, y: 0 }, bolts: [], strikes: [], nextBolt: 0 };

    this.items = []; this.traps = []; this.smokes = [];
    this.teamRadar = { red: 0, blue: 0 };
    this.lastSeen = { red: null, blue: null };
    this.escapes = 0;
    this.events = [];
    this.result = null;
    this.uid = 1;
    this.players = new Map();
    this.history = []; // posiciones recientes para la compensación de latencia: [{ t, pos: Map(id -> {x, y}) }]
    this.vis = { red: new Set(), blue: new Set(), target: new Set() };

    this.assignRoles(participants);
    for (let i = 0; i < ITEM_SPAWN.initial; i++) this.spawnItem();
    this.computeVisibility();
  }

  // ---------- preparación ----------
  assignRoles(parts) {
    const list = [...parts];
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    const [targetPart, ...hunters] = list;
    const fortSlots = { red: [...this.map.fortCells.red], blue: [...this.map.fortCells.blue] };
    for (const k of ['red', 'blue']) fortSlots[k].sort(() => this.rnd() - 0.5);

    // Objetivo: aparece cerca del centro del mapa
    const half = this.map.w / 2;
    const centerCells = this.map.floorCells.filter(([x]) => x >= half - 6 && x < half + 6);
    const [cx, cy] = centerCells[Math.floor(this.rnd() * centerCells.length)];
    const tc = cellCenter(cx, cy);
    this.addPlayer(targetPart, ROLE.TARGET, null, tc.x, tc.y);
    this.targetId = targetPart.id;

    this.teams = { red: [], blue: [] };
    hunters.forEach((part, i) => {
      const team = i % 2 === 0 ? 'red' : 'blue';
      const [fx, fy] = fortSlots[team][Math.floor(i / 2) % fortSlots[team].length];
      const c = cellCenter(fx, fy);
      this.teams[team].push(this.addPlayer(part, ROLE.HUNTER, team, c.x, c.y));
    });
  }

  addPlayer(part, role, team, x, y) {
    const p = {
      id: part.id, name: part.name, isBot: !!part.isBot, custom: sanitizeCustom(part.custom), role, team, x, y,
      input: { mx: 0, my: 0 }, vx: 0, vy: 0, rtt: 0, inventory: [], tackleReadyAt: 0, lastTackleAt: -9,
      fx: { speed: 0, invis: 0, slow: 0, root: 0, stun: 0, shield: 0, immune: 0, radar: 0 },
      carrying: null, carriedBy: null, struggle: 0, lastStruggle: 0,
      stats: { captures: 0, tackles: 0, items: 0, escapes: 0 },
      bot: null,
    };
    this.players.set(p.id, p);
    return p;
  }

  get target() { return this.players.get(this.targetId); }
  groupOf(p) { return p.role === ROLE.TARGET ? 'target' : p.team; }

  startPayload() {
    const { w, h, tiles, kinds, forts, seed, deco } = this.map;
    return {
      map: { w, h, tiles, kinds, forts, seed, deco, level: this.level, season: this.season, event: this.event, visionMul: this.visionMul },
      players: this.roster(),
      settings: this.settings,
    };
  }

  roster() {
    return [...this.players.values()].map((p) => ({ id: p.id, name: p.name, team: p.team, role: p.role, isBot: p.isBot, custom: p.custom }));
  }

  emit(to, text, kind = 'info', sfx = null) { this.events.push({ to, text, kind, sfx }); }
  drainEvents() { const e = this.events; this.events = []; return e; }

  // ---------- entradas ----------
  setInput(id, inp) {
    const p = this.players.get(id);
    if (!p || p.isBot || !inp) return;
    const mx = Number(inp.mx), my = Number(inp.my);
    p.input.mx = Number.isFinite(mx) ? Math.max(-1, Math.min(1, mx)) : 0;
    p.input.my = Number.isFinite(my) ? Math.max(-1, Math.min(1, my)) : 0;
  }

  // Latencia (ida y vuelta, en ms) que mide el cliente; se usa para compensar los placajes
  setLatency(id, ms) {
    const p = this.players.get(id);
    if (p && !p.isBot && Number.isFinite(ms)) p.rtt = Math.max(0, Math.min(1000, ms)) / 1000;
  }

  handleAction(id, action) {
    const p = this.players.get(id);
    if (!p || !action || this.result) return;
    if (action.type === 'emote') return this.emote(p, Number(action.id));
    if (this.phase !== 'playing') return;
    if (action.type === 'tackle') this.tackle(p);
    else if (action.type === 'struggle') this.struggle(p);
    else if (action.type === 'use') this.useItem(p, Number(action.slot) | 0);
  }

  // El emote llega a los grupos que ven al jugador (su propio grupo siempre lo ve)
  emote(p, idx) {
    if (!EMOTES[idx] || this.now - (p.emoteAt ?? -99) < EMOTE.cooldown) return;
    p.emoteAt = this.now;
    for (const g of GROUPS) {
      if (this.vis[g].has(p.id)) this.events.push({ to: g, emote: { id: p.id, e: idx } });
    }
  }

  handleDisconnect(id) {
    const p = this.players.get(id);
    if (!p || p.isBot) return;
    p.isBot = true; p.bot = null; p.input = { mx: 0, my: 0 };
    this.emit('all', `${p.name} se desconectó; un bot toma su lugar.`, 'info');
    p.humanName = p.name;
    p.name = `${p.name} (bot)`;
  }

  handleReconnect(id) {
    const p = this.players.get(id);
    if (!p || !p.isBot || !p.humanName) return;
    p.isBot = false; p.bot = null; p.input = { mx: 0, my: 0 };
    p.name = p.humanName;
    this.emit('all', `${p.name} volvió a la partida.`, 'info');
  }

  // ---------- bucle principal ----------
  tick(dt) {
    if (this.result) return;
    this.now += dt;
    const now = this.now;

    if (this.phase === 'countdown' && now >= this.countdownEnd) {
      this.phase = 'playing';
      const L = LEVELS[this.level], S = SEASONS[this.season], E = EVENTS[this.event];
      this.emit('all', `${L.icon} ${L.name} · ${S.icon} ${S.name}${E ? ` · ${E.icon} ${E.name}` : ''}`, 'reveal');
      this.emit('all', `${L.mechanic} ${S.mechanic} ⛈️ Habrá tormentas.`, 'info');
      this.emit('all', '¡Comienza la partida! El Objetivo tiene ventaja de salida.', 'info', 'go');
    }
    if (this.phase === 'playing') {
      if (!this.huntersReleased && now >= this.hunterReleaseAt) {
        this.huntersReleased = true;
        this.emit('all', '¡Los cazadores salen de sus fuertes!', 'info', 'release');
      }
      if (now >= this.nextReveal) {
        this.revealUntil = now + MATCH.revealDuration;
        this.nextReveal = now + MATCH.revealInterval;
        this.emit('all', '📍 ¡La posición del Objetivo ha sido revelada!', 'reveal', 'reveal');
      }
      // Orden aleatorio para que ningún equipo tenga ventaja por actuar primero
      const bots = [...this.players.values()].filter((p) => p.isBot).sort(() => Math.random() - 0.5);
      for (const p of bots) botThink(this, p, dt);
      this.updateStorm();
      this.movePlayers(dt);
      this.recordHistory();
      this.updateItems();
      this.updateTraps();
      this.updateCaptures();
      const t = this.target;
      if (t.carriedBy) t.struggle = Math.max(0, t.struggle - STRUGGLE.decay * dt);
      this.smokes = this.smokes.filter((s) => s.until > now);
      this.computeVisibility();
      this.checkWin();
    }
  }

  movePlayers(dt) {
    const now = this.now, wind = this.windNow();
    for (const p of this.players.values()) {
      if (p.carriedBy) { p.vx = p.vy = 0; continue; }
      // Antes de salir, los cazadores solo pueden moverse dentro de su fuerte
      const inFort = p.role === ROLE.HUNTER && now < this.hunterReleaseAt;
      let sp = SPEED[p.role];
      if (p.fx.speed > now) sp *= ITEMS.speed.factor;
      if (p.fx.slow > now) sp *= ITEMS.ice.slow;
      if (p.carrying) sp *= CARRY_SPEED_FACTOR;
      stepPlayer(this.map, p, p.input.mx, p.input.my, sp, dt, {
        frozen: p.fx.stun > now || p.fx.root > now,
        rooted: p.fx.root > now,
        bounds: inFort ? fortBounds(this.map, p.team) : null,
        wind,
      });
    }
    const t = this.target;
    if (t.carriedBy) {
      const c = this.players.get(t.carriedBy);
      t.x = c.x; t.y = c.y - 8;
    }
  }

  // ---------- tormenta ----------
  between([a, b]) { return a + this.rnd() * (b - a); }
  get stormActive() { return this.storm?.state === 'active'; }
  windNow() { return this.stormActive ? this.storm.wind : null; }
  visionNow() { return this.visionMul * (this.stormActive ? STORM.vision : 1); }

  updateStorm() {
    const st = this.storm, now = this.now;
    if (!st) return;
    if (st.state === 'calm' && now >= st.next - STORM.warn) {
      // No empieza una tormenta que apenas duraría
      if (st.next + 6 > this.endAt) { st.next = Infinity; return; }
      // El viento sopla en diagonal o recto; en y positivo es hacia el sur (abajo en el mapa)
      const dir = Math.floor(this.rnd() * 8), ang = (dir / 8) * Math.PI * 2;
      st.wind = { x: Math.round(Math.cos(ang) * STORM.wind * 100) / 100, y: Math.round(-Math.sin(ang) * STORM.wind * 100) / 100 };
      st.state = 'warning';
      this.emit('all', `⛈️ ¡Se acerca una tormenta! En ${STORM.warn} s: viento ${WIND_NAMES[dir]} y rayos.`, 'storm', 'storm_warn');
    } else if (st.state === 'warning' && now >= st.next) {
      st.state = 'active';
      st.until = now + STORM.duration;
      st.nextBolt = now + 0.8;
      this.emit('all', '⛈️ ¡Tormenta! El viento empuja y caen rayos: sal de las marcas ⚡.', 'storm', 'storm_start');
    } else if (st.state === 'active') {
      if (now >= st.until) {
        st.state = 'calm';
        st.next = now + this.between(STORM.calm);
        st.wind = { x: 0, y: 0 }; st.bolts = [];
        this.emit('all', '🌤️ La tormenta pasó.', 'storm');
      } else {
        if (now >= st.nextBolt) {
          st.nextBolt = now + this.between(STORM.boltEvery);
          const pos = this.boltSpot();
          if (pos) st.bolts.push({ id: this.uid++, x: pos.x, y: pos.y, at: now + STORM.boltWarn });
        }
        for (const b of st.bolts) if (now >= b.at) this.strike(b);
        st.bolts = st.bolts.filter((b) => now < b.at);
      }
    }
    st.strikes = st.strikes.filter((s) => now - s.t < 0.6);
  }

  // Dónde cae el próximo rayo: casi siempre cerca de alguien (para que importe), a veces en cualquier lado
  boltSpot() {
    const free = [...this.players.values()].filter((p) => !p.carriedBy);
    for (let tries = 0; tries < 12; tries++) {
      let pos;
      if (free.length && this.rnd() < 0.65) {
        const p = free[Math.floor(this.rnd() * free.length)], a = this.rnd() * Math.PI * 2, r = this.rnd() * 70;
        pos = { x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r };
      } else {
        const [cx, cy] = this.map.floorCells[Math.floor(this.rnd() * this.map.floorCells.length)];
        pos = cellCenter(cx, cy);
      }
      const tile = tileAt(this.map, pos.x, pos.y);
      if (tile === T.WALL || tile === T.FORT_RED || tile === T.FORT_BLUE) continue; // los fuertes tienen pararrayos
      if (this.storm.bolts.some((b) => dist(b, pos) < STORM.boltRadius * 1.5)) continue;
      return { x: Math.round(pos.x), y: Math.round(pos.y) };
    }
    return null;
  }

  strike(b) {
    const now = this.now;
    this.storm.strikes.push({ id: b.id, x: b.x, y: b.y, t: now });
    for (const p of this.players.values()) {
      if (p.carriedBy || dist(p, b) > STORM.boltRadius) continue;
      const tile = tileAt(this.map, p.x, p.y);
      if (tile === T.FORT_RED || tile === T.FORT_BLUE) continue; // dentro de un fuerte no cae ningún rayo
      if (p.fx.shield > now) { this.emit(p.id, '🛡️ Tu escudo paró un rayo.', 'good', 'block'); continue; }
      p.fx.stun = Math.max(p.fx.stun, now + STORM.boltStun);
      if (p.carrying) {
        this.release(this.players.get(p.carrying), 'drop', false);
        this.emit('all', `⚡ Un rayo derribó a ${p.name} y el Objetivo quedó libre.`, 'drop', 'drop');
      } else this.emit(p.id, '⚡ ¡Te cayó un rayo! Estás aturdido.', 'bad', 'hit');
    }
  }

  recordHistory() {
    this.history.push({ t: this.now, pos: new Map([...this.players.values()].map((p) => [p.id, { x: p.x, y: p.y }])) });
    while (this.history.length && this.history[0].t < this.now - HISTORY_SPAN) this.history.shift();
  }

  // Dónde estaba un jugador hace `ago` segundos (la muestra más cercana del historial)
  positionAgo(q, ago) {
    const t = this.now - ago;
    let best = null;
    for (const h of this.history) { if (h.t <= t) best = h; else break; }
    return (best || this.history[0])?.pos.get(q.id) || q;
  }

  // ---------- objetos ----------
  pickItemType() {
    const entries = Object.entries(ITEM_WEIGHTS);
    let total = entries.reduce((s, [, w]) => s + w, 0);
    let r = this.rnd() * total;
    for (const [type, w] of entries) { if ((r -= w) <= 0) return type; }
    return entries[0][0];
  }

  spawnItem() {
    const cells = this.map.floorCells;
    for (let tries = 0; tries < 25; tries++) {
      const [cx, cy] = cells[Math.floor(this.rnd() * cells.length)];
      const pos = cellCenter(cx, cy);
      let ok = true;
      for (const p of this.players.values()) if (dist(p, pos) < ITEM_SPAWN.minDistFromPlayers) { ok = false; break; }
      if (ok) for (const it of this.items) if (dist(it, pos) < 96) { ok = false; break; }
      if (!ok) continue;
      this.items.push({ id: this.uid++, type: this.pickItemType(), x: pos.x, y: pos.y });
      return;
    }
  }

  updateItems() {
    if (this.now >= this.nextItemAt) {
      this.nextItemAt = this.now + this.itemInterval;
      if (this.items.length < ITEM_SPAWN.max) this.spawnItem();
    }
    for (const p of this.players.values()) {
      if (p.carriedBy || p.inventory.length >= INVENTORY_SIZE) continue;
      const idx = this.items.findIndex((it) => dist(it, p) < ITEM_SPAWN.pickupRange + R);
      if (idx < 0) continue;
      const [it] = this.items.splice(idx, 1);
      p.inventory.push(it.type);
      this.emit(p.id, `Recogiste ${ITEMS[it.type].icon} ${ITEMS[it.type].name}.`, 'item', 'pickup');
    }
  }

  useItem(p, slot) {
    const now = this.now;
    const type = p.inventory[slot];
    if (!type || p.fx.stun > now) return;
    if (p.role === ROLE.HUNTER && now < this.hunterReleaseAt) return;
    p.inventory.splice(slot, 1);
    p.stats.items++;
    const info = ITEMS[type];
    const group = this.groupOf(p);
    switch (type) {
      case 'speed': p.fx.speed = now + info.duration; break;
      case 'invis': p.fx.invis = now + info.duration; break;
      case 'shield': p.fx.shield = now + info.duration; break;
      case 'radar':
        if (p.role === ROLE.HUNTER) {
          this.teamRadar[p.team] = now + info.duration;
          this.emit(p.team, `📡 ${p.name} activó el radar: el Objetivo es visible para tu equipo.`, 'item', 'item_radar');
        } else {
          p.fx.radar = now + info.duration;
        }
        break;
      case 'trap':
        this.traps.push({ id: this.uid++, x: p.x, y: p.y, side: group, owner: p.id, until: now + info.life });
        break;
      case 'smoke':
        this.smokes.push({ id: this.uid++, x: p.x, y: p.y, r: info.radius, until: now + info.duration });
        if (p.carriedBy) {
          const c = this.players.get(p.carriedBy);
          this.release(p, 'escape', true);
          this.emit('all', `💨 ¡El Objetivo usó una bomba de humo y escapó de ${c.name}!`, 'escape', 'escape');
        }
        break;
      case 'ice': {
        let hit = 0;
        for (const q of this.players.values()) {
          if (!this.isEnemy(p, q) || q.fx.shield > now) continue;
          if (dist(p, q) <= info.radius) { q.fx.slow = now + info.duration; hit++; this.emit(q.id, '❄️ ¡Te congelaron! Vas más lento.', 'bad', 'freeze'); }
        }
        this.emit(p.id, hit ? `❄️ Ralentizaste a ${hit} rival(es).` : '❄️ La granada no alcanzó a nadie.', 'item', 'item_ice');
        break;
      }
    }
    if (type !== 'radar' && type !== 'ice') this.emit(group === 'target' ? p.id : group, `${p.name} usó ${info.icon} ${info.name}.`, 'item', `item_${type}`);
  }

  isEnemy(a, b) {
    if (a === b) return false;
    if (a.role === ROLE.TARGET) return b.role === ROLE.HUNTER;
    return b.role === ROLE.TARGET || b.team !== a.team;
  }

  updateTraps() {
    const now = this.now;
    this.traps = this.traps.filter((t) => t.until > now);
    for (const trap of this.traps) {
      for (const p of this.players.values()) {
        if (trap.dead || p.carriedBy) continue;
        const enemy = trap.side === 'target' ? p.role === ROLE.HUNTER : (p.role === ROLE.TARGET || p.team !== trap.side);
        if (!enemy || p.fx.shield > now) continue;
        if (dist(trap, p) < ITEMS.trap.radius + R) {
          p.fx.root = now + ITEMS.trap.root;
          trap.dead = true;
          this.emit(p.id, '🕸️ ¡Caíste en una trampa!', 'bad', 'trap');
          this.emit(trap.side === 'target' ? trap.owner : trap.side, `🕸️ ${p.name} cayó en una trampa.`, 'good', 'trap_other');
        }
      }
    }
    this.traps = this.traps.filter((t) => !t.dead);
  }

  // ---------- captura, placaje y forcejeo ----------
  updateCaptures() {
    const now = this.now, t = this.target;
    if (t.carriedBy || t.fx.immune > now || t.fx.shield > now || now < this.hunterReleaseAt) return;
    let best = null, bd = Infinity;
    for (const h of this.players.values()) {
      if (h.role !== ROLE.HUNTER || h.carrying || h.fx.stun > now) continue;
      const d = dist(h, t);
      if (d < CAPTURE_RANGE && d < bd) { best = h; bd = d; }
    }
    if (!best) return;
    best.carrying = t.id; t.carriedBy = best.id; t.struggle = 0; t.fx.invis = 0;
    best.fx.invis = 0;
    best.stats.captures++;
    this.emit('all', `🎯 ${best.name} (equipo ${TEAM_NAMES[best.team]}) capturó al Objetivo.`, 'capture', 'capture');
  }

  release(t, reason, stunCarrier) {
    const c = this.players.get(t.carriedBy);
    if (!c) return;
    c.carrying = null; t.carriedBy = null;
    t.x = c.x; t.y = c.y;
    t.fx.immune = this.now + RELEASE_IMMUNITY;
    t.struggle = 0;
    if (stunCarrier) c.fx.stun = this.now + STRUGGLE.carrierStun;
    if (reason === 'escape') {
      t.stats.escapes++;
      this.escapes++;
      const need = this.settings.escapesToWin;
      if (need > 0 && this.escapes >= need) this.end('target', `El Objetivo escapó ${this.escapes} veces y se ganó la libertad.`);
    }
  }

  tackle(p) {
    const now = this.now;
    if (p.role !== ROLE.HUNTER || p.carrying || p.fx.stun > now || now < this.hunterReleaseAt || now < p.tackleReadyAt) return;
    let victim = null, bd = Infinity;
    const rewind = p.isBot ? 0 : Math.min(MAX_REWIND, p.rtt + INTERP_DELAY);
    for (const q of this.players.values()) {
      if (q.carriedBy || !this.isEnemy(p, q)) continue;
      // Cuenta la distancia actual o la que veía el atacante en su pantalla, la menor
      const d = Math.min(dist(p, q), rewind ? dist(p, this.positionAgo(q, rewind)) : Infinity);
      if (d <= TACKLE.range && d < bd) { victim = q; bd = d; }
    }
    p.lastTackleAt = now;
    if (!victim) { p.tackleReadyAt = now + TACKLE.missCooldown; return; }
    p.tackleReadyAt = now + TACKLE.cooldown;
    if (victim.fx.shield > now) {
      this.emit(p.id, `🛡️ ${victim.name} bloqueó tu placaje.`, 'bad', 'block');
      return;
    }
    victim.fx.stun = now + TACKLE.stun;
    p.stats.tackles++;
    if (victim.carrying) {
      const t = this.players.get(victim.carrying);
      this.release(t, 'drop', false);
      this.emit('all', `💥 ${p.name} derribó a ${victim.name} y el Objetivo quedó libre.`, 'drop', 'drop');
    } else {
      this.emit(victim.id, `💥 ${p.name} te derribó.`, 'bad', 'hit');
      this.emit(p.id, `💥 Derribaste a ${victim.name}.`, 'good', 'hit_other');
    }
  }

  struggle(p) {
    const now = this.now;
    if (p.role !== ROLE.TARGET || !p.carriedBy) return;
    if (now - p.lastStruggle < STRUGGLE.minInterval) return;
    p.lastStruggle = now;
    p.struggle += STRUGGLE.perPress;
    if (p.struggle >= 1) {
      const c = this.players.get(p.carriedBy);
      this.release(p, 'escape', true);
      if (!this.result) this.emit('all', `💪 ¡El Objetivo forcejeó y se liberó de ${c.name}!`, 'escape', 'escape');
    }
  }

  // ---------- visibilidad (niebla de guerra autoritativa) ----------
  smokeAt(p) {
    for (const s of this.smokes) if (dist(s, p) < s.r) return s.id;
    return null;
  }

  groupCanSee(g, q) {
    const now = this.now;
    if (this.groupOf(q) === g) return true;
    const isTarget = q.role === ROLE.TARGET;
    if (q.carriedBy || q.carrying) return true;               // cargar al Objetivo es ruidoso
    if (isTarget && now < this.revealUntil) return true;      // pulso de revelación
    if (isTarget && g !== 'target' && this.teamRadar[g] > now) return true;
    if (g === 'target' && this.target.fx.radar > now) return true;
    if (q.fx.invis > now) return false;
    const viewers = g === 'target' ? [this.target] : this.teams[g];
    const inBush = tileAt(this.map, q.x, q.y) === T.BUSH;
    const qSmoke = this.smokeAt(q);
    const vision = this.visionNow();
    for (const v of viewers) {
      const d = dist(v, q);
      if (d > VIEW_RADIUS[v.role] * vision) continue;
      if (inBush && d > BUSH_REVEAL_DIST) continue;
      if (qSmoke && this.smokeAt(v) !== qSmoke) continue;
      if (lineOfSight(this.map, v.x, v.y, q.x, q.y)) return true;
    }
    return false;
  }

  computeVisibility() {
    for (const g of GROUPS) {
      const set = this.vis[g]; set.clear();
      for (const q of this.players.values()) if (this.groupCanSee(g, q)) set.add(q.id);
    }
    const t = this.target;
    for (const team of ['red', 'blue']) {
      if (this.vis[team].has(t.id)) this.lastSeen[team] = { x: t.x, y: t.y, t: this.now };
    }
  }

  // ---------- victoria ----------
  checkWin() {
    if (this.result) return;
    const t = this.target;
    if (t.carriedBy) {
      const c = this.players.get(t.carriedBy);
      const fortTile = c.team === 'red' ? T.FORT_RED : T.FORT_BLUE;
      if (tileAt(this.map, c.x, c.y) === fortTile) {
        return this.end(c.team, `${c.name} llevó al Objetivo al fuerte ${TEAM_NAMES[c.team]}.`);
      }
    }
    if (this.now >= this.endAt) this.end('target', 'El Objetivo sobrevivió hasta que se agotó el tiempo.');
  }

  end(winner, reason) {
    if (this.result) return;
    this.phase = 'ended';
    this.result = {
      winner, reason,
      stats: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, team: p.team, role: p.role, isBot: p.isBot, ...p.stats })),
    };
  }

  // ---------- snapshots ----------
  flagsOf(q, ally) {
    const now = this.now; let f = 0;
    if (q.fx.stun > now) f |= F.STUN;
    if (q.fx.slow > now) f |= F.SLOW;
    if (q.fx.root > now) f |= F.ROOT;
    if (q.fx.shield > now) f |= F.SHIELD;
    if (q.fx.speed > now) f |= F.SPEED;
    if (ally && q.fx.invis > now) f |= F.INVIS;
    if (q.carrying) f |= F.CARRYING;
    if (q.carriedBy) f |= F.CARRIED;
    if (q.fx.immune > now) f |= F.IMMUNE;
    if (now - q.lastTackleAt < 0.25) f |= F.TACKLE;
    if (tileAt(this.map, q.x, q.y) === T.BUSH) f |= F.BUSH;
    return f;
  }

  snapshotGroup(g) {
    const now = this.now, vis = this.vis[g], t = this.target;
    const players = [];
    for (const q of this.players.values()) {
      if (!vis.has(q.id)) continue;
      players.push({ id: q.id, x: Math.round(q.x), y: Math.round(q.y), f: this.flagsOf(q, this.groupOf(q) === g) });
    }
    const carrier = t.carriedBy ? this.players.get(t.carriedBy) : null;
    const target = {
      status: carrier ? 'carried' : (g === 'target' || vis.has(t.id) ? 'visible' : 'hidden'),
      carrierTeam: carrier ? carrier.team : null,
    };
    if (g === 'target') {
      target.seenBy = ['red', 'blue'].filter((tm) => this.vis[tm].has(t.id));
    } else {
      const ls = this.lastSeen[g];
      target.lastSeen = ls ? { x: Math.round(ls.x), y: Math.round(ls.y), age: +(now - ls.t).toFixed(1) } : null;
      target.radar = this.teamRadar[g] > now;
    }
    return {
      t: +now.toFixed(3),
      phase: this.phase,
      timeLeft: Math.max(0, this.endAt - now),
      countdown: Math.max(0, this.countdownEnd - now),
      release: Math.max(0, this.hunterReleaseAt - now),
      reveal: now < this.revealUntil,
      nextReveal: Math.max(0, this.nextReveal - now),
      escapes: this.escapes,
      players,
      items: this.items.map((i) => ({ id: i.id, type: i.type, x: i.x, y: i.y })),
      traps: this.traps.filter((tr) => tr.side === g).map((tr) => ({ id: tr.id, x: Math.round(tr.x), y: Math.round(tr.y) })),
      smokes: this.smokes.map((s) => ({ id: s.id, x: Math.round(s.x), y: Math.round(s.y), r: s.r, left: +(s.until - now).toFixed(2) })),
      storm: this.stormSnapshot(),
      target,
    };
  }

  // La tormenta y sus rayos los ven todos (no dependen de la niebla de guerra)
  stormSnapshot() {
    const st = this.storm, now = this.now;
    if (!st) return null;
    const left = st.state === 'active' ? st.until - now : st.next - now;
    return {
      s: st.state,
      left: Number.isFinite(left) ? Math.max(0, +left.toFixed(1)) : -1,
      wind: st.wind,
      bolts: st.bolts.map((b) => ({ id: b.id, x: b.x, y: b.y, left: Math.max(0, +(b.at - now).toFixed(2)) })),
      strikes: st.strikes.map((s) => ({ id: s.id, x: s.x, y: s.y })),
    };
  }

  meInfo(id) {
    const p = this.players.get(id); const now = this.now;
    if (!p) return null;
    const rem = (v) => Math.max(0, +(v - now).toFixed(2));
    return {
      inv: [...p.inventory],
      tackleCd: rem(p.tackleReadyAt),
      struggle: +p.struggle.toFixed(3),
      fx: Object.fromEntries(Object.entries(p.fx).map(([k, v]) => [k, rem(v)])),
      teamRadar: p.team ? rem(this.teamRadar[p.team]) : 0,
    };
  }
}
