import { Game } from './game.js';
import { rateLimit } from './limits.js';
import { Ranking, MIN_HUMANS, PERIODS } from './ranking.js';
import { LEVELS, LEVEL_IDS, LEVEL_MODES, seasonForDate, eventForDate } from '../shared/levels.js';

const HEMISPHERE = process.env.HEMISPHERE === 'south' ? 'south' : 'north';
// Permite probar otra fecha: FAKE_DATE=2026-12-24
const today = () => (process.env.FAKE_DATE ? new Date(`${process.env.FAKE_DATE}T12:00:00`) : new Date());
import { TICK_RATE, MATCH, MAX_PLAYERS, MIN_PLAYERS, BOT_NAMES, DURATION_OPTIONS, ESCAPE_OPTIONS, sanitizeCustom, randomCustom } from '../shared/constants.js';

const TIME_SCALE = Number(process.env.TIME_SCALE || 1); // solo para pruebas aceleradas
const STEP = 1 / TICK_RATE;  // paso fijo de simulación, en segundos de juego
const MAX_STEPS = 4;         // pasos que se recuperan como mucho tras un retraso
// Alfanumérico sin caracteres ambiguos (0/O, 1/I/L)
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const VISIBILITIES = ['public', 'private'];
// Si alguien pierde la conexión en plena partida, puede volver a su lugar durante este tiempo
const RECONNECT_GRACE = Number(process.env.RECONNECT_GRACE || 60) * 1000;
const KEY_RE = /^[\w-]{16,64}$/;

// Quién es la persona detrás de una conexión: la clave de su navegador si la hay (así sigue
// siendo la misma aunque recargue o abra otra pestaña)
const identity = (s) => s.data.player || s.data.key || s.id;
const cleanLevel = (l) => Math.max(1, Math.min(999, Number(l) | 0));
const cleanName = (n) => (typeof n === 'string' ? n.replace(/[<>]/g, '').trim().slice(0, 16) : '') || 'Jugador';

class Room {
  constructor(mgr, code, hostId, visibility = 'public') {
    this.mgr = mgr; this.io = mgr.io; this.code = code; this.hostId = hostId;
    this.members = new Map();       // id -> { id, name, isBot, socket? }
    this.state = 'lobby';           // lobby | playing | ended
    this.settings = { duration: 180, escapesToWin: 3, level: 'rotacion', visibility };
    this.rotation = 0; // índice del próximo nivel en modo rotación
    this.autoBots = false; // salas de partida rápida: los bots se ajustan solos hasta el mínimo de jugadores
    this.kicked = new Set(); // personas que el anfitrión sacó de la sala (no pueden volver a entrar)
    this.game = null; this.loopTimer = null; this.endTimer = null; this.botSeq = 0;
  }

  humans() { return [...this.members.values()].filter((m) => !m.isBot); }

  lobbyPayload() {
    return {
      code: this.code, hostId: this.hostId, state: this.state, settings: this.settings, next: this.nextMatch(),
      members: [...this.members.values()].map((m) => ({ id: m.id, name: m.name, isBot: m.isBot, custom: m.custom, level: m.level })),
    };
  }

  broadcastLobby() {
    this.io.to(this.code).emit('room:update', this.lobbyPayload());
    this.mgr.broadcastList();
  }

  addBot() {
    if (this.members.size >= MAX_PLAYERS) return 'La sala está llena.';
    const used = new Set([...this.members.values()].map((m) => m.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || `Bot ${++this.botSeq}`;
    const id = `bot-${this.code}-${++this.botSeq}`;
    this.members.set(id, { id, name, isBot: true, custom: randomCustom() });
    return null;
  }

  removeBot() {
    const bots = [...this.members.values()].filter((m) => m.isBot);
    if (bots.length) this.members.delete(bots[bots.length - 1].id);
    return bots.length > 0;
  }

  // Con autoBots, añade bots hasta el mínimo y los retira a medida que entran humanos
  fillBots() {
    if (!this.autoBots || this.state !== 'lobby') return;
    while (this.members.size < MIN_PLAYERS && !this.addBot());
    while (this.members.size > MIN_PLAYERS && this.removeBot());
  }

  // Nivel, temporada y evento que tendrá la próxima partida. La temporada y el evento no se
  // configuran: siempre son los del calendario.
  nextMatch() {
    const st = this.settings, d = today();
    let level = st.level;
    if (level === 'rotacion') level = LEVEL_IDS[this.rotation % LEVEL_IDS.length];
    else if (level === 'aleatorio') level = this.randomPick || (this.randomPick = LEVEL_IDS[Math.floor(Math.random() * LEVEL_IDS.length)]);
    return { level, season: seasonForDate(d, HEMISPHERE), event: eventForDate(d) };
  }

  start() {
    if (this.state !== 'lobby') return 'La partida ya está en curso.';
    if (this.members.size < MIN_PLAYERS) return `Se necesitan al menos ${MIN_PLAYERS} jugadores (puedes añadir bots).`;
    const parts = [...this.members.values()].map((m) => ({ id: m.id, name: m.name, isBot: m.isBot, custom: m.custom }));
    const next = this.nextMatch();
    this.game = new Game(parts, { ...this.settings, level: next.level, season: next.season, event: next.event });
    if (this.settings.level === 'rotacion') this.rotation++;
    this.randomPick = null;
    this.state = 'playing';
    this.mgr.metrics.matchesStarted++;
    const payload = this.game.startPayload();
    for (const m of this.humans()) m.socket.emit('game:start', { ...payload, you: m.id });
    this.broadcastLobby();
    this.last = process.hrtime.bigint(); this.acc = 0;
    this.loop();
    return null;
  }

  // Bucle de paso fijo: se simulan pasos exactos de 1/30 s según el tiempo real transcurrido.
  // Los temporizadores de Windows tienen ~15,6 ms de precisión y un setInterval de 33 ms acababa
  // en ~47 ms (21 actualizaciones por segundo); con el acumulador el promedio es siempre 30 y
  // cada snapshot avanza exactamente un paso de juego.
  loop() {
    const g = this.game; if (!g || this.state !== 'playing') return;
    const nowNs = process.hrtime.bigint();
    this.acc += Math.min(Number(nowNs - this.last) / 1e9, 0.25) * TIME_SCALE;
    this.last = nowNs;
    let steps = 0;
    while (this.acc >= STEP && steps < MAX_STEPS && !g.result) { this.acc -= STEP; steps++; this.step(); }
    if (this.acc > STEP * MAX_STEPS) this.acc = 0; // tras un parón largo no se intenta recuperar todo
    if (steps) this.broadcastState();
    if (g.result) return this.finish();
    const wait = ((STEP - this.acc) / TIME_SCALE) * 1000;
    this.loopTimer = setTimeout(() => this.loop(), Math.max(1, Math.floor(wait)));
  }

  step() {
    const g = this.game;
    try {
      g.tick(STEP);
    } catch (err) {
      console.error(`[${this.code}] Error en la simulación:`, err);
      g.end('none', 'La partida se detuvo por un error del servidor.');
    }
  }

  broadcastState() {
    const g = this.game;
    this.flushEvents();
    const snaps = { red: g.snapshotGroup('red'), blue: g.snapshotGroup('blue'), target: g.snapshotGroup('target') };
    for (const m of this.humans()) {
      const p = g.players.get(m.id);
      if (!p) continue;
      // Volátil: si la conexión de alguien se atasca, se descarta este estado en vez de encolarlo
      // (el siguiente lo reemplaza); así el retraso no se acumula. Los eventos sí son fiables.
      m.socket.volatile.emit('game:state', { ...snaps[g.groupOf(p)], me: g.meInfo(m.id) });
    }
  }

  flushEvents() {
    const g = this.game;
    for (const ev of g.drainEvents()) {
      for (const m of this.humans()) {
        const p = g.players.get(m.id);
        if (!p) continue;
        if (ev.to === 'all' || ev.to === g.groupOf(p) || ev.to === m.id) m.socket.emit('game:event', { text: ev.text, kind: ev.kind, sfx: ev.sfx, emote: ev.emote });
      }
    }
  }

  finish() {
    clearTimeout(this.loopTimer); this.loopTimer = null;
    this.state = 'ended';
    this.io.to(this.code).emit('game:end', { ...this.game.result, backIn: MATCH.endScreen });
    this.recordResult();
    this.endTimer = setTimeout(() => {
      this.state = 'lobby'; this.game = null;
      this.fillBots();
      this.broadcastLobby();
    }, MATCH.endScreen * 1000);
    this.mgr.broadcastList();
  }

  // Métricas y ranking global al terminar una partida
  recordResult() {
    const g = this.game, res = g.result, mt = this.mgr.metrics;
    mt.matchesFinished++;
    mt.matchSeconds += Math.max(0, g.now - MATCH.intro - MATCH.countdown);
    if (mt.wins[res.winner] !== undefined) mt.wins[res.winner]++;
    if (res.winner === 'none') return;
    // Una entrada por persona (dos pestañas del mismo navegador comparten clave y cuentan una vez)
    const byKey = new Map();
    for (const st of res.stats) {
      const m = this.members.get(st.id), key = m?.socket?.data.player;
      if (!key || m.isBot || byKey.has(key)) continue;
      const won = res.winner === 'target' ? st.role === 'target' : res.winner === st.team;
      byKey.set(key, { key, name: m.name, won, captures: st.captures, escapes: st.escapes, tackles: st.tackles });
    }
    if (byKey.size < MIN_HUMANS) return;
    this.mgr.ranking.record([...byKey.values()]);
    mt.rankedMatches++;
  }

  removeMember(id) {
    const m = this.members.get(id);
    if (!m) return;
    this.members.delete(id);
    if (this.game && this.state === 'playing') {
      this.game.handleDisconnect(id);
      this.io.to(this.code).emit('game:roster', this.game.roster());
    }
    if (this.hostId === id) {
      const next = this.humans()[0];
      this.hostId = next ? next.id : null;
    }
  }

  destroy() {
    clearTimeout(this.loopTimer); clearTimeout(this.endTimer);
    this.loopTimer = null; this.game = null;
  }
}

export class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this.socketRoom = new Map();
    this.sessions = new Map(); // clave de sesión -> lugar reservado de quien se desconectó en plena partida
    this.ranking = new Ranking();
    this.metrics = {
      startedAt: Date.now(), peakConnections: 0, matchesStarted: 0, matchesFinished: 0, matchSeconds: 0,
      wins: { red: 0, blue: 0, target: 0, none: 0 }, rankedMatches: 0, quickPlays: 0, midGameDisconnects: 0, reconnects: 0,
    };
    io.on('connection', (s) => this.onConnection(s));
  }

  newCode() {
    let code;
    do { code = Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''); }
    while (this.rooms.has(code));
    return code;
  }

  publicList() {
    return [...this.rooms.values()].filter((r) => r.settings.visibility === 'public').map((r) => ({
      code: r.code, state: r.state, count: r.members.size, max: MAX_PLAYERS,
      host: r.members.get(r.hostId)?.name || '—',
    }));
  }

  broadcastList() { this.io.emit('rooms:list', this.publicList()); }

  // Resumen para /metrics: solo números agregados, nada que identifique a nadie
  metricsSnapshot() {
    const m = this.metrics, rooms = [...this.rooms.values()];
    return {
      uptimeSeconds: Math.round((Date.now() - m.startedAt) / 1000),
      connections: this.io.engine.clientsCount,
      peakConnections: m.peakConnections,
      rooms: rooms.length,
      roomsPlaying: rooms.filter((r) => r.state === 'playing').length,
      playersInRooms: rooms.reduce((n, r) => n + r.humans().length, 0),
      matchesStarted: m.matchesStarted,
      matchesFinished: m.matchesFinished,
      avgMatchSeconds: m.matchesFinished ? Math.round(m.matchSeconds / m.matchesFinished) : 0,
      wins: m.wins,
      rankedMatches: m.rankedMatches,
      quickPlays: m.quickPlays,
      midGameDisconnects: m.midGameDisconnects,
      reconnects: m.reconnects,
      rankedPlayers: this.ranking.players.size,
    };
  }

  roomOf(s) { const code = this.socketRoom.get(s.id); return code ? this.rooms.get(code) : null; }

  createRoom(hostId, visibility, autoBots = false) {
    const room = new Room(this, this.newCode(), hostId, visibility);
    room.autoBots = autoBots;
    this.rooms.set(room.code, room);
    return room;
  }

  join(s, room, name, custom, level) {
    // Si la sala está llena pero tiene bots, un bot cede su lugar
    if (room.members.size >= MAX_PLAYERS) room.removeBot();
    const id = s.data.pid;
    room.members.set(id, { id, name: cleanName(name), isBot: false, socket: s, custom: sanitizeCustom(custom), level: cleanLevel(level) });
    this.socketRoom.set(s.id, room.code);
    s.join(room.code);
    room.fillBots();
    room.broadcastLobby();
  }

  // reserve: la conexión se cortó (no salió a propósito); si hay partida, se le guarda el lugar
  leave(s, reserve = false) {
    const room = this.roomOf(s);
    if (!room) return;
    const id = s.data.pid, m = room.members.get(id), key = s.data.key;
    if (reserve && key && m && room.state === 'playing') {
      const timer = setTimeout(() => {
        if (this.sessions.get(key)?.timer === timer) this.sessions.delete(key);
        this.dropIfEmpty(room);
      }, RECONNECT_GRACE);
      this.sessions.set(key, { code: room.code, pid: id, name: m.name, custom: m.custom, level: m.level, timer });
      this.metrics.midGameDisconnects++;
    }
    this.socketRoom.delete(s.id);
    s.leave(room.code);
    room.removeMember(id);
    if (!this.dropIfEmpty(room)) {
      room.fillBots();
      room.broadcastLobby();
    }
  }

  // Cierra la sala si no quedan humanos ni lugares reservados para quien pueda volver
  dropIfEmpty(room) {
    if (!this.rooms.has(room.code) || room.humans().length) return false;
    if ([...this.sessions.values()].some((r) => r.code === room.code)) return false;
    room.destroy();
    this.rooms.delete(room.code);
    this.broadcastList();
    return true;
  }

  // Devuelve a quien se reconecta a su lugar en la partida (s.data.pid ya es su id anterior)
  resumeGame(s, room, res) {
    const g = room.game;
    room.members.set(res.pid, { id: res.pid, name: res.name, isBot: false, socket: s, custom: res.custom, level: res.level });
    this.socketRoom.set(s.id, room.code);
    s.join(room.code);
    if (!room.hostId) room.hostId = res.pid;
    g.handleReconnect(res.pid);
    this.metrics.reconnects++;
    s.emit('game:start', { ...g.startPayload(), you: res.pid });
    this.io.to(room.code).emit('game:roster', g.roster());
    room.broadcastLobby();
  }

  onConnection(s) {
    rateLimit(s);
    this.metrics.peakConnections = Math.max(this.metrics.peakConnections, this.io.engine.clientsCount);
    const err = (msg) => s.emit('error:msg', msg);
    const hostRoom = () => { const r = this.roomOf(s); return r && r.hostId === s.data.pid ? r : null; };

    // Identidad del jugador: por defecto el id del socket; si trae la clave de una sesión
    // reservada, recupera su lugar en la partida
    const key = s.handshake.auth?.key;
    s.data.key = typeof key === 'string' && KEY_RE.test(key) ? key : null;
    // Clave del jugador para el ranking (permanente en su navegador; nunca se envía a otros)
    const player = s.handshake.auth?.player;
    s.data.player = typeof player === 'string' && KEY_RE.test(player) ? player : null;
    s.data.pid = s.id;
    const res = s.data.key && this.sessions.get(s.data.key);
    if (res) { this.sessions.delete(s.data.key); clearTimeout(res.timer); }
    const room = res && this.rooms.get(res.code);
    const inGame = room && room.state === 'playing' && room.game.players.has(res.pid);
    if (inGame) s.data.pid = res.pid;
    s.emit('session', { id: s.data.pid, resumed: !!room });
    if (inGame) this.resumeGame(s, room, res);
    else if (room) {
      // La partida terminó mientras estaba fuera: vuelve a la sala
      if (room.humans().length < MAX_PLAYERS) this.join(s, room, res.name, res.custom, res.level);
      this.dropIfEmpty(room);
    }

    // El cliente manda la última latencia que midió; se usa para compensar los placajes
    s.on('net:ping', (rtt, ack) => {
      if (typeof ack === 'function') ack();
      this.roomOf(s)?.game?.setLatency(s.data.pid, Number(rtt));
    });

    s.on('rooms:list', () => s.emit('rooms:list', this.publicList()));
    s.on('ranking:get', ({ period } = {}) => s.emit('ranking', this.ranking.top(PERIODS.includes(period) ? period : 'day', s.data.player)));

    s.on('room:create', ({ name, custom, visibility, level } = {}) => {
      if (this.roomOf(s)) this.leave(s);
      // Privada salvo que se pida otra cosa: crear una sala suele ser para invitar a amigos
      this.join(s, this.createRoom(s.data.pid, VISIBILITIES.includes(visibility) ? visibility : 'private'), name, custom, level);
    });

    // Partida rápida: entra a la sala pública en espera con más humanos, o crea una con bots
    s.on('room:quick', ({ name, custom, level } = {}) => {
      if (this.roomOf(s)) this.leave(s);
      this.metrics.quickPlays++;
      const open = [...this.rooms.values()]
        .filter((r) => r.settings.visibility === 'public' && r.state === 'lobby' && r.humans().length < MAX_PLAYERS && !r.kicked.has(identity(s)))
        .sort((x, y) => y.humans().length - x.humans().length)[0];
      this.join(s, open || this.createRoom(s.data.pid, 'public', true), name, custom, level);
    });

    s.on('room:join', ({ code, name, custom, level } = {}) => {
      code = String(code || '').toUpperCase().trim();
      if (code.length !== CODE_LENGTH) return err(`El código tiene ${CODE_LENGTH} caracteres.`);
      const room = this.rooms.get(code);
      if (!room) return err('No existe una sala con ese código.');
      if (room.kicked.has(identity(s))) return err('El anfitrión te sacó de esa sala; no puedes volver a entrar.');
      if (room.state !== 'lobby') return err('Esa partida ya está en curso. Espera a que termine.');
      if (room.humans().length >= MAX_PLAYERS) return err('La sala está llena.');
      if (this.roomOf(s)) this.leave(s);
      this.join(s, room, name, custom, level);
    });

    s.on('room:customize', (custom) => {
      const r = this.roomOf(s); const m = r?.members.get(s.data.pid);
      if (!m || r.state !== 'lobby') return;
      m.custom = sanitizeCustom(custom);
      r.broadcastLobby();
    });

    s.on('room:leave', () => { this.leave(s); s.emit('room:left'); });

    s.on('room:addBot', () => {
      const r = hostRoom(); if (!r || r.state !== 'lobby') return;
      const e = r.addBot(); if (e) return err(e);
      r.autoBots = false;
      r.broadcastLobby();
    });

    s.on('room:removeBot', () => {
      const r = hostRoom(); if (!r || r.state !== 'lobby') return;
      r.removeBot(); r.autoBots = false; r.broadcastLobby();
    });

    // El anfitrión saca a alguien de la sala (antes de empezar). Una persona sacada no puede
    // volver a entrar a esa sala; un bot simplemente se quita.
    s.on('room:kick', ({ id } = {}) => {
      const r = hostRoom(); const m = r?.members.get(id);
      if (!m || r.state !== 'lobby' || id === s.data.pid) return;
      if (m.isBot) { r.members.delete(id); r.autoBots = false; r.broadcastLobby(); return; }
      r.kicked.add(identity(m.socket));
      this.leave(m.socket);
      m.socket.emit('room:kicked', 'El anfitrión te sacó de la sala.');
    });

    // El anfitrión cede el mando a otra persona de la sala
    s.on('room:transferHost', ({ id } = {}) => {
      const r = hostRoom(); const m = r?.members.get(id);
      if (!m || m.isBot || id === s.data.pid) return;
      r.hostId = id;
      r.broadcastLobby();
    });

    s.on('room:settings', (st = {}) => {
      const r = hostRoom(); if (!r || r.state !== 'lobby') return;
      const duration = Number(st.duration), escapes = Number(st.escapesToWin);
      if (DURATION_OPTIONS.includes(duration)) r.settings.duration = duration;
      if (ESCAPE_OPTIONS.includes(escapes)) r.settings.escapesToWin = escapes;
      if (LEVELS[st.level] || LEVEL_MODES[st.level]) { if (st.level !== r.settings.level) r.randomPick = null; r.settings.level = st.level; }
      if (VISIBILITIES.includes(st.visibility)) r.settings.visibility = st.visibility;
      r.broadcastLobby();
    });

    s.on('room:start', () => {
      const r = hostRoom(); if (!r) return err('Solo el anfitrión puede iniciar la partida.');
      const e = r.start(); if (e) err(e);
    });

    s.on('input', (inp) => this.roomOf(s)?.game?.setInput(s.data.pid, inp));
    s.on('action', (a) => this.roomOf(s)?.game?.handleAction(s.data.pid, a));
    s.on('disconnect', () => this.leave(s, true));
  }
}
