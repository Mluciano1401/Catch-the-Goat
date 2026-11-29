import { TILE, T, ITEMS, VIEW_RADIUS, PLAYER_RADIUS as R, TEAM_NAMES, F, MATCH, SPEED, CARRY_SPEED_FACTOR, EMOTES, EMOTE, STORM } from '/shared/constants.js';
import { LEVELS, SEASONS, EVENTS, STORM_DESC } from '/shared/levels.js';
import { stepPlayer, fortBounds } from '/shared/movement.js';
import { RoleReveal } from './rolereveal.js';
import { audio } from './audio.js';

const COL = { red: '#f05252', blue: '#4c8dff', target: '#ffc53d' };
// Colchón de interpolación (ms): se adapta a la red, entre estos límites
const BUF_MIN = 50, BUF_MAX = 250;
const EXTRAPOLATE_MAX = 100; // ms que se adelanta a los demás si un snapshot llega tarde
const FOG_SCALE = 0.25;      // la niebla 2D se dibuja a un cuarto de resolución (es un degradado)
// Resolución dinámica (la calidad siempre es automática), común a las vistas 2D y 3D
const MIN_SCALE = 0.5;   // resolución interna mínima (relativa a la del lienzo en CSS)
const SLOW_FRAME = 21;          // ms: por encima, la resolución baja
const FAST_FRAME = 17.5;        // ms: por debajo (≈60 FPS sostenidos), puede subir
const pctl = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0);
const SNAP_DIST = 96;     // si la predicción se aleja más que esto del servidor, se salta directo
const MOVE_KEYS = {
  KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
};
const fmtTime = (s) => { s = Math.ceil(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// Solo tocan el DOM si el contenido cambió: reescribirlo 10 veces por segundo fuerza
// al navegador a recalcular la página y provoca tirones en la animación.
const setHtml = (el, v) => { if (el._html !== v) { el._html = v; el.innerHTML = v; } };
const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class GameClient {
  constructor({ socket, start, root, onExit, tips = false }) {
    this.socket = socket; this.root = root; this.onExit = onExit;
    this.tips = tips; this.tipsShown = new Set();
    this.you = start.you; this.map = start.map; this.settings = start.settings;
    this.onRoster(start.players);
    const me = this.roster.get(this.you);
    this.role = me.role; this.team = me.team;
    this.group = this.role === 'target' ? 'target' : this.team;
    this.targetId = start.players.find((p) => p.role === 'target').id;

    this.mini = root.querySelector('#minimap');
    this.mctx = this.mini.getContext('2d');
    this.miniBase = this.prerenderMini();

    this.buf = []; this.latest = null; this.feed = [];
    // Estadísticas de la red: desfase de llegada de cada snapshot y separación entre snapshots
    this.net = { samples: [], lastAt: 0, minOff: 0, jitter: 0, gap: 33, gapP95: 40, delay: 100 };
    this.perf = { frames: [], extrapolated: 0, counted: 0 };
    this.sizes = new Map(); // tamaño en pantalla de cada lienzo (ResizeObserver; leerlo a mano fuerza un recálculo de la página)
    this.ro = new ResizeObserver((entries) => { for (const e of entries) this.sizes.set(e.target, { w: e.contentRect.width, h: e.contentRect.height }); });
    this.labels = new Map(); // nombres ya dibujados (2D)
    this.emotes = new Map(); // id de jugador -> { e, until }
    this.keys = { up: false, down: false, left: false, right: false };
    this.stick = null; // dirección del joystick táctil
    this.pred = null; this.predHist = []; this.fix = { x: 0, y: 0 }; // predicción del movimiento propio
    this.rtt = 0.1; // latencia de ida y vuelta en segundos (se mide con el ping)
    this.lastSent = { mx: 0, my: 0 }; this.lastSentAt = 0;
    this.touch = matchMedia('(pointer: coarse)').matches;
    this.SPACE = this.touch ? 'TOCA LA DERECHA' : 'ESPACIO';
    this.hudAt = 0; this.ended = false; this.endInfo = null;
    // Tormenta: intensidad visual (0 a 1), rayos ya vistos y rayos que se están dibujando
    this.stormK = 0; this.strikesSeen = new Set(); this.boltFx = [];
    this.flashEl = root.querySelector('#storm-flash');

    this.$ = (s) => root.querySelector(s);
    this.initRenderer();
    this.$('#end-overlay').classList.add('hidden');
    this.$('#help-panel').classList.add('hidden');
    this.$('#hud-feed').innerHTML = '';
    this.buildHelp();
    const { L, S, E } = this.theme;
    // Presentación del rol (antes de entrar al escenario)
    this.reveal = new RoleReveal(root, { you: this.you, roster: this.roster, theme: this.theme, settings: this.settings });
    this.$('#hud-level').innerHTML = `${L.icon} <b>${L.name}</b> · ${S.icon} ${S.name}${E ? ` · ${E.icon} ${E.name}` : ''}`;
    this.$('#btn-help').onclick = () => this.toggleHelp();
    this.buildEmoteBar();
    this.$('#btn-exit').onclick = () => { if (confirm('¿Salir de la partida? Un bot tomará tu lugar.')) this.onExit(); };

    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    this.onBlur = () => { for (const k in this.keys) this.keys[k] = false; this.stick = null; this.sendInput(true); };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    // Al cambiar de pestaña el personaje se detiene; al volver se avisa
    this.onVisibility = () => {
      if (document.hidden) { this.awayAt = performance.now(); this.onBlur(); return; }
      if (this.awayAt && performance.now() - this.awayAt > 1500 && this.latest?.phase === 'playing' && !this.ended) {
        this.onEvent({ text: 'Volviste a la partida. Mientras no estabas, tu personaje se quedó quieto.', kind: 'info' });
      }
      this.awayAt = 0;
    };
    document.addEventListener('visibilitychange', this.onVisibility);
    this.inputTimer = setInterval(() => this.sendInput(true), 150);
    this.initTouch();
    this.initPing();
    let perfOn = false;
    try { perfOn = localStorage.getItem('ato-perf') === '1'; } catch { /* sin almacenamiento */ }
    this.togglePerf(perfOn);

    this.frame = this.frame.bind(this);
    this.raf = requestAnimationFrame(this.frame);
  }

  // Render 2D (la versión 3D sobrescribe este método y frame())
  initRenderer() {
    this.root.querySelector('#game-canvas-3d').style.display = 'none';
    this.canvas = this.root.querySelector('#game-canvas');
    this.canvas.style.display = 'block';
    this.ctx = this.canvas.getContext('2d');
    // Resolución del lienzo: como mucho 1 píxel por píxel CSS; baja si hace falta para sostener ~60 FPS
    this.scaleKey = 'ato-scale2d';
    this.maxScale = Math.min(window.devicePixelRatio || 1, 1);
    this.initScale();
    this.fog = document.createElement('canvas');
    this.fctx = this.fog.getContext('2d');
    this.mapCanvas = this.prerenderMap();
  }

  destroy() {
    this.reveal?.destroy();
    cancelAnimationFrame(this.raf);
    clearInterval(this.inputTimer);
    clearInterval(this.endTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.perfTimer);
    this.ro.disconnect();
    try { localStorage.setItem(this.scaleKey, String(this.scale)); } catch { /* sin almacenamiento */ }
    clearTimeout(this.inputTimeout);
    audio.rain(0);
    this.destroyTouch?.();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.$('#end-overlay').classList.add('hidden');
    this.$('#help-panel').classList.add('hidden');
  }

  // ---------- red ----------
  onRoster(list) { this.roster = new Map(list.map((p) => [p.id, p])); this.rosterDirty = true; }

  onState(s) {
    if (this.reveal && !this.reveal.done) this.reveal.update(s.phase === 'countdown' ? s.countdown - MATCH.countdown : 0);
    this.soundFromState(s);
    this.stormFromState(s);
    this.tipsFromState(s);
    // Se ordena por el reloj del servidor, no por la hora de llegada: así la variación de
    // la red (paquetes que llegan en ráfagas) no se ve como tirones en el movimiento.
    const now = performance.now(), at = s.t * 1000;
    if (this.buf.length && at <= this.buf[this.buf.length - 1].at) return; // paquete viejo o repetido
    this.trackNetwork(now, at);
    this.buf.push({ at, s });
    this.latest = s;
    while (this.buf.length > 2 && this.buf[1].at < at - 1000) this.buf.shift();
    this.reconcile(s);
  }

  // ---------- predicción del movimiento propio ----------
  // El servidor sigue mandando: el cliente adelanta su propio movimiento con el mismo código que
  // el servidor (shared/movement.js) para no sentir la latencia, y corrige poco a poco la
  // diferencia con lo que dice el servidor.
  predictable(s) {
    const me = s?.players.find((p) => p.id === this.you);
    return !this.ended && s?.phase === 'playing' && me && !(me.f & F.CARRIED) ? me : null;
  }

  reconcile(s) {
    const me = this.predictable(s);
    if (!me) { this.pred = null; return; }
    if (!this.pred) {
      this.pred = { x: me.x, y: me.y, vx: 0, vy: 0 };
      this.predHist = []; this.fix = { x: 0, y: 0 };
      return;
    }
    // Lo que dice el servidor ahora corresponde a lo que el cliente predijo hace un viaje de ida y vuelta
    const at = performance.now() - this.rtt * 1000;
    let h = this.predHist[0];
    for (const e of this.predHist) { if (e.t <= at) h = e; else break; }
    if (!h) return;
    const ex = me.x - h.x, ey = me.y - h.y;
    if (Math.hypot(ex, ey) > SNAP_DIST) {
      Object.assign(this.pred, { x: me.x, y: me.y, vx: 0, vy: 0 });
      this.predHist = []; this.fix = { x: 0, y: 0 };
      return;
    }
    this.fix = { x: ex, y: ey };
  }

  stepPrediction() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - (this.predAt || now)) / 1000);
    this.predAt = now;
    const p = this.pred, me = this.predictable(this.latest);
    if (!p || !me || !dt) return;
    const f = me.f;
    let sp = SPEED[this.role];
    if (f & F.SPEED) sp *= ITEMS.speed.factor;
    if (f & F.SLOW) sp *= ITEMS.ice.slow;
    if (f & F.CARRYING) sp *= CARRY_SPEED_FACTOR;
    const { mx, my } = this.moveVector();
    stepPlayer(this.map, p, mx, my, sp, dt, {
      frozen: !!(f & (F.STUN | F.ROOT)),
      rooted: !!(f & F.ROOT),
      bounds: this.role === 'hunter' && this.latest.release > 0 ? fortBounds(this.map, this.team) : null,
      wind: this.latest.storm?.s === 'active' ? this.latest.storm.wind : null,
    });
    // Corrección suave; se aplica también al historial para no corregir dos veces lo mismo
    const k = 1 - Math.exp(-dt * 10);
    const cx = this.fix.x * k, cy = this.fix.y * k;
    p.x += cx; p.y += cy; this.fix.x -= cx; this.fix.y -= cy;
    for (const e of this.predHist) { e.x += cx; e.y += cy; }
    this.predHist.push({ t: now, x: p.x, y: p.y });
    while (this.predHist.length > 2 && this.predHist[0].t < now - 1000) this.predHist.shift();
  }

  // Sonidos y música que se deducen del estado (lo demás llega con los eventos del servidor)
  soundFromState(s) {
    const prev = this.prevSnd, theme = this.map.event || this.map.season;
    const me = s.players.find((p) => p.id === this.you);
    // Cuenta regresiva 3-2-1
    if (s.phase === 'countdown' && s.countdown <= MATCH.countdown) {
      const n = Math.ceil(s.countdown);
      if (n > 0 && n !== prev?.count) audio.sfx('tick');
      this.prevSnd = { ...(prev || {}), count: n };
    }
    if (s.phase !== 'playing' || !me) { this.prevSnd = { ...(this.prevSnd || {}), me }; return; }
    // Música: tensión al final o con la oveja en juego cerca de mí
    const tense = s.timeLeft <= 30 || (me.f & (F.CARRYING | F.CARRIED)) || s.target.status === 'carried';
    audio.setMood(tense ? 'tension' : 'game', theme);
    const sec = Math.ceil(s.timeLeft);
    if (sec <= 10 && sec > 0 && sec !== prev?.sec) audio.sfx(sec <= 3 ? 'tick' : 'warning');
    // Placajes de otros jugadores visibles (volumen según distancia)
    const prevPlayers = prev?.players || new Map();
    for (const p of s.players) {
      if (p.id === this.you) continue;
      if ((p.f & F.TACKLE) && !(prevPlayers.get(p.id) & F.TACKLE)) {
        const d = Math.hypot(p.x - me.x, p.y - me.y);
        if (d < 500) audio.sfx('tackle', { vol: Math.max(0.15, 1 - d / 500) });
      }
    }
    // Pasos según el terreno
    if (prev?.me && !(me.f & F.CARRIED)) {
      this.stepAcc = (this.stepAcc || 0) + Math.hypot(me.x - prev.me.x, me.y - prev.me.y);
      if (this.stepAcc > 36) {
        this.stepAcc = 0;
        const tile = this.map.tiles[Math.floor(me.y / TILE)]?.[Math.floor(me.x / TILE)];
        audio.sfx(tile === T.WATER ? 'step_water' : tile === T.ICE ? 'step_ice' : tile === T.MUD ? 'step_mud' : 'step');
      }
    }
    // Objetos: lo que tenía y ya no tengo lo acabo de usar (el sonido llega del servidor)
    this.prevSnd = { count: prev?.count, sec, me, players: new Map(s.players.map((p) => [p.id, p.f])) };
  }

  // ---------- tormenta ----------
  // Rayos que acaban de caer: destello y trueno (más fuertes cuanto más cerca), y lluvia de fondo
  stormFromState(s) {
    const st = s.storm;
    if (!st) return;
    audio.rain(st.s === 'active' && !this.ended ? 1 : 0);
    const me = s.players.find((p) => p.id === this.you);
    for (const k of st.strikes) {
      if (this.strikesSeen.has(k.id)) continue;
      this.strikesSeen.add(k.id);
      const d = me ? Math.hypot(k.x - me.x, k.y - me.y) : 1e4, near = Math.max(0, 1 - d / 900);
      this.flashEl?.animate([{ opacity: 0.1 + 0.45 * near }, { opacity: 0 }], { duration: 380, easing: 'ease-out' });
      audio.sfx('thunder', { vol: 0.35 + 0.65 * near, near: d < 300 });
      this.boltFx.push({ x: k.x, y: k.y, at: performance.now(), seed: Math.random() * 1000 });
      this.lastStrikeAt = performance.now(); this.lastStrikeK = 0.3 + 0.7 * near;
    }
    if (this.strikesSeen.size > 300) this.strikesSeen = new Set([...this.strikesSeen].slice(-60));
  }

  // Intensidad visual de la tormenta: sube y baja en ~1 s en lugar de cambiar de golpe
  updateStormK(dt) {
    const goal = this.latest?.storm?.s === 'active' && !this.ended ? 1 : 0;
    this.stormK += (goal - this.stormK) * Math.min(1, dt * 2.5);
    if (Math.abs(goal - this.stormK) < 0.003) this.stormK = goal;
    if (this.latest?.storm?.s === 'active') this.windVis = this.latest.storm.wind; // el viento sigue al apagarse
  }

  // Visión actual: la lluvia de una tormenta la reduce
  visionMul() { return (this.map.visionMul || 1) * (1 - (1 - STORM.vision) * this.stormK); }

  // Desvío lateral de cada tramo de un rayo (el mismo rayo siempre se dibuja igual)
  boltJitter(e, i) { const v = Math.sin(e.seed + i * 78.233) * 43758.5453; return v - Math.floor(v) - 0.5; }

  // 2D: oscurece, marca dónde caerán los rayos, lluvia inclinada por el viento y rayos que caen
  drawStorm2D(ctx, s, cam, W, H, dt) {
    const k = this.stormK, st = s.storm, now = performance.now();
    this.boltFx = this.boltFx.filter((e) => now - e.at < 300);
    if (!st || (k <= 0 && !st.bolts.length && !this.boltFx.length)) return;
    const t = now / 1000, BR = STORM.boltRadius;
    // Marcas: se llenan y enrojecen a medida que se acerca el impacto (⚡ dibujado una sola vez)
    if (!this.boltIcon) {
      const c = this.boltIcon = document.createElement('canvas'); c.width = c.height = 32;
      const g = c.getContext('2d'); g.font = '24px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('⚡', 16, 17);
    }
    for (const b of st.bolts) {
      const x = b.x - cam.x, y = b.y - cam.y;
      if (x < -BR || y < -BR || x > W + BR || y > H + BR) continue;
      const u = 1 - Math.min(1, b.left / STORM.boltWarn);
      ctx.fillStyle = `rgba(255,${Math.round(220 - 160 * u)},60,${0.12 + 0.25 * u})`;
      ctx.beginPath(); ctx.arc(x, y, BR, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255,${Math.round(230 - 150 * u)},80,${0.55 + 0.45 * Math.abs(Math.sin(t * (6 + 10 * u)))})`;
      ctx.lineWidth = 3; ctx.stroke();
      ctx.drawImage(this.boltIcon, x - 16, y - 16);
    }
    // Lluvia
    if (k > 0.01) {
      const w = this.windVis || { x: 0, y: 0 };
      const vx = w.x * 7, vy = 520 + w.y * 5, vl = Math.hypot(vx, vy) || 1, lx = (vx / vl) * 16, ly = (vy / vl) * 16;
      if (!this.rain2d) this.rain2d = Array.from({ length: 140 }, () => ({ x: Math.random() * W, y: Math.random() * H, s: 0.7 + Math.random() * 0.6 }));
      const n = Math.round(this.rain2d.length * k);
      ctx.strokeStyle = 'rgba(175,205,245,.45)'; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const d = this.rain2d[i];
        d.x += vx * d.s * dt; d.y += vy * d.s * dt;
        if (d.y > H + 20) { d.y = -20; d.x = Math.random() * W; }
        if (d.x > W + 20) d.x -= W + 40; else if (d.x < -20) d.x += W + 40;
        ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - lx * d.s, d.y - ly * d.s);
      }
      ctx.stroke();
    }
    // Rayos que acaban de caer: línea quebrada desde arriba de la pantalla
    for (const e of this.boltFx) {
      const a = 1 - (now - e.at) / 300, x = e.x - cam.x, y = e.y - cam.y, top = Math.min(-20, -y) + y;
      ctx.beginPath();
      const segs = 9;
      for (let i = 0; i <= segs; i++) {
        const f = i / segs, jx = i === segs ? 0 : this.boltJitter(e, i) * 46 * (1 - f * 0.6);
        const px = x + jx + (1 - f) * 40, py = top + (y - top) * f;
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      }
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `rgba(156,196,255,${0.35 * a})`; ctx.lineWidth = 12; ctx.stroke();
      ctx.strokeStyle = `rgba(240,245,255,${a})`; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.fillStyle = `rgba(200,220,255,${0.5 * a})`; ctx.beginPath(); ctx.arc(x, y, BR * (1 - a * 0.4), 0, Math.PI * 2); ctx.fill();
    }
  }

  // ---------- consejos (primeras partidas) ----------
  // Aparecen una sola vez por partida, en el momento en que sirven
  tip(key, text) {
    if (!this.tips || this.tipsShown.has(key)) return;
    this.tipsShown.add(key);
    this.onEvent({ text: `💡 ${text}`, kind: 'tip', ttl: 10000 });
  }

  tipsFromState(s) {
    if (!this.tips || s.phase !== 'playing' || this.ended) return;
    const me = s.players.find((p) => p.id === this.you);
    if (!me) return;
    const move = this.touch ? 'Arrastra el dedo en la mitad izquierda para moverte' : 'Muévete con WASD o las flechas';
    if (this.role === 'target') {
      this.tip('start', `${move}. Escóndete en los arbustos 🌿: ahí solo te ven si están muy cerca.`);
      if (me.f & F.CARRIED) this.tip('carried', `¡Te atraparon! ${this.touch ? 'Toca la mitad derecha' : 'Pulsa ESPACIO'} muchas veces seguidas para soltarte.`);
    } else {
      this.tip('start', `${move}. Encuentra a la oveja 🐑 y tócala para capturarla; la flecha ★ apunta hacia ella cuando tu equipo la ve.`);
      if (me.f & F.CARRYING) this.tip('carrying', 'Llévala a tu fuerte siguiendo la flecha ⚑. Cargándola vas más lento: tus compañeros pueden escoltarte.');
      if (s.target.status === 'carried' && s.target.carrierTeam !== this.team) this.tip('steal', `¡El otro equipo tiene la oveja! Alcanza al portador y haz un placaje con ${this.SPACE}.`);
    }
    if (s.me?.inv.length) this.tip('item', this.touch ? 'Recogiste un objeto: toca su casilla abajo para usarlo.' : 'Recogiste un objeto: úsalo con 1 o 2 (o Q y E). Pulsa H para ver qué hace cada uno.');
    if (s.reveal) this.tip('reveal', 'Cada 30 s todos ven durante 3 s dónde está la oveja.');
    if (s.storm?.s === 'warning') this.tip('storm', 'Se acerca una tormenta: el viento te empujará y caerán rayos donde aparezca la marca ⚡. ¡Sal de ella antes de que caiga!');
  }

  onEvent(e) {
    if (e.emote) {
      if (!EMOTES[e.emote.e]) return;
      this.emotes.set(e.emote.id, { e: e.emote.e, until: performance.now() + EMOTE.duration * 1000 });
      audio.sfx('select', { vol: e.emote.id === this.you ? 0.6 : 0.4 });
      return;
    }
    if (e.sfx) audio.sfx(e.sfx);
    this.feed.push({ ...e, at: performance.now() });
    if (this.feed.length > 6) this.feed.shift();
    this.renderFeed();
  }

  onEnd(r) {
    this.ended = true;
    for (const k in this.keys) this.keys[k] = false;
    const won = r.winner === 'target' ? this.role === 'target' : r.winner === this.team;
    audio.setMood('silent');
    audio.rain(0);
    if (r.winner !== 'none') audio.sfx(won ? 'win' : 'lose');
    const title = { red: '¡Gana el equipo Rojo!', blue: '¡Gana el equipo Azul!', target: '¡El Objetivo escapó!', none: 'Partida cancelada' }[r.winner];
    const color = { red: COL.red, blue: COL.blue, target: COL.target, none: '#ccc' }[r.winner];
    const rows = [...r.stats].sort((a, b) => (a.role === 'target' ? -1 : 0) - (b.role === 'target' ? -1 : 0) || String(a.team).localeCompare(String(b.team)));
    const el = this.$('#end-overlay');
    el.innerHTML = `
      <div class="end-card">
        <div class="outcome">${r.winner === 'none' ? '' : won ? '🏆 Victoria' : 'Derrota'}</div>
        <h2 style="color:${color}">${title}</h2>
        <p>${esc(r.reason)}</p>
        <table>
          <tr><th>Jugador</th><th>Rol</th><th>Capturas</th><th>Placajes</th><th>Objetos</th><th>Escapes</th></tr>
          ${rows.map((p) => `<tr>
            <td><span class="dot" style="background:${p.role === 'target' ? COL.target : COL[p.team]}"></span>${esc(p.name)}${p.id === this.you ? ' <b class="gold">(tú)</b>' : ''}</td>
            <td>${p.role === 'target' ? 'Objetivo' : `Cazador ${TEAM_NAMES[p.team]}`}</td>
            <td>${p.captures}</td><td>${p.tackles}</td><td>${p.items}</td><td>${p.escapes}</td></tr>`).join('')}
        </table>
        <div class="back">Volviendo a la sala en <span id="end-count">${r.backIn}</span> s…</div>
      </div>`;
    el.classList.remove('hidden');
    let left = r.backIn;
    this.endTimer = setInterval(() => { left = Math.max(0, left - 1); const c = this.$('#end-count'); if (c) c.textContent = left; }, 1000);
  }

  // ---------- entrada ----------
  onKeyDown(e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    if (e.code === 'F3') e.preventDefault(); // el navegador lo usa para buscar
    const dir = MOVE_KEYS[e.code];
    if (dir) { e.preventDefault(); if (!this.keys[dir]) { this.keys[dir] = true; this.sendInput(); } return; }
    if (e.code === 'Space') e.preventDefault();
    if (e.repeat || this.ended) return;
    if (e.code === 'Space') this.doAction();
    else if (e.code === 'Digit1' || e.code === 'KeyQ') this.useSlot(0);
    else if (e.code === 'Digit2' || e.code === 'KeyE') this.useSlot(1);
    else if (/^Digit[3-8]$/.test(e.code)) this.sendEmote(Number(e.code.slice(5)) - 3);
    else if (e.code === 'KeyH') this.toggleHelp();
    else if (e.code === 'F3') { e.preventDefault(); this.togglePerf(); }
    else if (e.code === 'Escape') this.$('#help-panel').classList.add('hidden');
  }

  onKeyUp(e) {
    const dir = MOVE_KEYS[e.code];
    if (dir) { this.keys[dir] = false; this.sendInput(); }
  }

  // Placaje (cazador) o forcejeo (Objetivo)
  doAction() {
    if (this.ended) return;
    this.socket.emit('action', { type: this.role === 'target' ? 'struggle' : 'tackle' });
    const me = this.latest?.players.find((p) => p.id === this.you);
    if (this.latest?.phase === 'playing') {
      if (this.role === 'target') { if (me && (me.f & F.CARRIED)) audio.sfx('struggle'); }
      else if (this.latest.me?.tackleCd <= 0 && !(me && me.f & F.CARRYING)) audio.sfx('tackle');
    }
  }

  useSlot(slot) { if (!this.ended) this.socket.emit('action', { type: 'use', slot }); }

  // ---------- emotes ----------
  sendEmote(i) {
    if (this.ended || !EMOTES[i]) return;
    this.socket.emit('action', { type: 'emote', id: i });
    this.$('#emote-bar').classList.add('hidden');
  }

  activeEmote(id) {
    const e = this.emotes.get(id);
    return e && e.until > performance.now() ? EMOTES[e.e] : null;
  }

  buildEmoteBar() {
    const bar = this.$('#emote-bar');
    bar.classList.add('hidden');
    bar.innerHTML = EMOTES.map((em, i) => `<button class="btn ghost small" data-i="${i}" title="${em.name}${this.touch ? '' : ` (${i + 3})`}">${em.icon}</button>`).join('');
    for (const b of bar.querySelectorAll('button')) b.onclick = () => this.sendEmote(Number(b.dataset.i));
    this.$('#btn-emote').onclick = () => bar.classList.toggle('hidden');
  }

  // Dirección de movimiento actual: teclado o, si no se pulsa nada, el joystick táctil
  moveVector() {
    const k = this.keys;
    let mx = (k.right ? 1 : 0) - (k.left ? 1 : 0);
    let my = (k.down ? 1 : 0) - (k.up ? 1 : 0);
    if (!mx && !my && this.stick) ({ mx, my } = this.stick);
    return { mx, my };
  }

  sendInput(force = false) {
    const { mx, my } = this.moveVector();
    if (!force && mx === this.lastSent.mx && my === this.lastSent.my) return;
    // Como mucho 20 envíos por segundo: el joystick cambia con cada movimiento del dedo
    const now = performance.now();
    if (!force && now - this.lastSentAt < 50) {
      this.inputTimeout ??= setTimeout(() => { this.inputTimeout = null; this.sendInput(); }, 50);
      return;
    }
    this.lastSentAt = now;
    this.lastSent = { mx, my };
    this.socket.emit('input', { mx, my });
  }

  // ---------- controles táctiles ----------
  // Joystick que aparece donde se toca en la mitad izquierda; tocar la mitad derecha equivale a
  // ESPACIO. Los espacios de objetos y el de acción de la barra inferior también se pueden tocar.
  initTouch() {
    this.root.classList.toggle('touch-mode', this.touch);
    this.$('#hud-struggle small').textContent = this.touch
      ? '¡Toca la mitad derecha repetidamente para liberarte!' : '¡Pulsa ESPACIO repetidamente para liberarte!';
    if (!this.touch) return;
    const pad = this.$('#touch-pad'), stick = pad.querySelector('.stick'), knob = stick.querySelector('span');
    const MAX = 56, DEAD = 10;
    let sid = null, ox = 0, oy = 0;
    const move = (e) => {
      let dx = e.clientX - ox, dy = e.clientY - oy;
      const d = Math.hypot(dx, dy);
      if (d > MAX) { dx *= MAX / d; dy *= MAX / d; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const q = (v) => (d < DEAD ? 0 : Math.round((v / MAX) * 10) / 10);
      this.stick = { mx: q(dx), my: q(dy) };
      this.sendInput();
    };
    const down = (e) => {
      e.preventDefault();
      if (e.clientX >= innerWidth / 2) return this.doAction();
      if (sid !== null) return;
      sid = e.pointerId; ox = e.clientX; oy = e.clientY;
      pad.setPointerCapture(sid);
      stick.style.left = `${ox}px`; stick.style.top = `${oy}px`;
      stick.classList.add('on');
      move(e);
    };
    const drag = (e) => { if (e.pointerId === sid) move(e); };
    const up = (e) => {
      if (e.pointerId !== sid) return;
      sid = null; stick.classList.remove('on'); knob.style.transform = '';
      this.stick = null; this.sendInput();
    };
    pad.addEventListener('pointerdown', down);
    pad.addEventListener('pointermove', drag);
    pad.addEventListener('pointerup', up);
    pad.addEventListener('pointercancel', up);
    const slots = [['#slot-0', () => this.useSlot(0)], ['#slot-1', () => this.useSlot(1)], ['#slot-action', () => this.doAction()]];
    for (const [sel, fn] of slots) this.$(sel).onpointerdown = (e) => { e.preventDefault(); fn(); };
    this.destroyTouch = () => {
      pad.removeEventListener('pointerdown', down);
      pad.removeEventListener('pointermove', drag);
      pad.removeEventListener('pointerup', up);
      pad.removeEventListener('pointercancel', up);
      stick.classList.remove('on');
      for (const [sel] of slots) this.$(sel).onpointerdown = null;
    };
  }

  // ---------- panel de rendimiento (F3) ----------
  togglePerf(show) {
    const el = this.$('#perf-panel');
    const on = show ?? el.classList.contains('hidden');
    el.classList.toggle('hidden', !on);
    try { localStorage.setItem('ato-perf', on ? '1' : ''); } catch { /* sin almacenamiento */ }
    clearInterval(this.perfTimer);
    if (on) { this.updatePerf(); this.perfTimer = setInterval(() => this.updatePerf(), 500); }
  }

  updatePerf() {
    const f = this.perf.frames, n = this.net;
    const gaps = f.slice(1).map((t, i) => t - f[i]).sort((x, y) => x - y);
    const fps = f.length > 1 ? Math.round(((f.length - 1) * 1000) / (f[f.length - 1] - f[0])) : 0;
    const ext = this.perf.counted ? Math.round((this.perf.extrapolated / this.perf.counted) * 100) : 0;
    this.perf.extrapolated = this.perf.counted = 0;
    this.$('#perf-panel').textContent = [
      `FPS ${fps} · cuadro p95 ${Math.round(pctl(gaps, 0.95))} ms`,
      `Ping ${Math.round(this.rtt * 1000)} ms · snapshot cada ${Math.round(n.gap)} ms (p95 ${Math.round(n.gapP95)}) · variación ${Math.round(n.jitter)} ms`,
      `Colchón ${Math.round(n.delay)} ms · extrapolado ${ext}% de los cuadros`,
      this.perfInfo(),
    ].join('\n');
  }

  perfInfo() { return `2D · resolución ${Math.round(this.scale * 100)}% · lienzo ${this.canvas.width}x${this.canvas.height}`; }

  // ---------- resolución dinámica ----------
  // Arranca donde quedó la partida anterior para no empezar siempre lento
  initScale() {
    let saved = 0;
    try { saved = Number(localStorage.getItem(this.scaleKey)); } catch { /* sin almacenamiento */ }
    this.scale = saved >= MIN_SCALE ? Math.min(saved, this.maxScale) : this.maxScale;
    this.scaleAt = 0; this.calmUntil = 0;
  }

  setScale(s) {
    this.scale = Math.round(s * 100) / 100; // el próximo cuadro ajusta el tamaño del lienzo
    this.scaleAt = performance.now();
  }

  // Efectos que se pueden apagar cuando bajar la resolución no alcanza (la 3D apaga las sombras)
  hasEffects() { return false; }
  dropEffects() {}

  // Orden: primero un poco de resolución, luego los efectos y solo después el resto de la
  // resolución. Los primeros segundos no cuentan: compilar y subir recursos los hace lentos.
  adaptQuality(ms) {
    if (ms > 250) return; // una pestaña en segundo plano da saltos enormes
    const now = performance.now();
    this.adaptFrom ??= now + 2500;
    if (now < this.adaptFrom) return;
    this.ftAvg = this.ftAvg === undefined ? ms : this.ftAvg * 0.9 + ms * 0.1;
    if (now - this.scaleAt < 1500) return;
    if (this.ftAvg > SLOW_FRAME) {
      const floor = this.hasEffects() ? Math.max(MIN_SCALE, this.maxScale * 0.85) : MIN_SCALE;
      if (this.scale > floor + 0.01) this.setScale(Math.max(floor, this.scale - 0.15));
      else if (this.hasEffects()) { this.dropEffects(); this.scaleAt = now; }
      this.calmUntil = now + 8000; // tras bajar, se espera antes de volver a subir
      this.ftAvg = undefined;
    } else if (this.ftAvg < FAST_FRAME && now > this.calmUntil && this.scale < this.maxScale - 0.01) {
      this.setScale(Math.min(this.maxScale, this.scale + 0.1));
    }
  }

  // Tamaño en pantalla de un elemento sin forzar un recálculo de la página en cada cuadro
  sizeOf(el) {
    let s = this.sizes.get(el);
    if (!s) { s = { w: el.clientWidth, h: el.clientHeight }; this.sizes.set(el, s); this.ro.observe(el); }
    return s;
  }

  // ---------- latencia ----------
  initPing() {
    const el = this.$('#hud-ping');
    const check = () => {
      const t0 = performance.now();
      // Se envía la última latencia medida: el servidor la usa para compensar los placajes
      this.socket.timeout(3000).emit('net:ping', Math.round(this.rtt * 1000), (err) => {
        if (err) { setText(el, 'sin señal'); el.className = 'ping bad'; return; }
        const ms = Math.round(performance.now() - t0);
        this.rtt = ms / 1000;
        setText(el, `${ms} ms`);
        el.className = `ping ${ms < 80 ? 'good' : ms < 160 ? 'ok' : 'bad'}`;
      });
    };
    setText(el, '');
    check();
    this.pingTimer = setInterval(check, 2000);
  }

  // ---------- interpolación ----------
  // Colchón adaptable: lo justo para que casi siempre haya un snapshot posterior al instante
  // que se dibuja. Cubre la separación entre snapshots y cuánto se atrasan los que llegan tarde.
  trackNetwork(now, at) {
    const n = this.net;
    n.samples.push({ now, off: now - at, gap: n.lastAt ? at - n.lastAt : 0 });
    n.lastAt = at;
    while (n.samples.length > 2 && n.samples[0].now < now - 3000) n.samples.shift();
    // Referencia: el snapshot que llegó más rápido en el último segundo. Una ventana corta se
    // adapta enseguida si el reloj del servidor se atrasa (por ejemplo, con el PC saturado).
    n.minOff = Math.min(...n.samples.filter((x) => x.now >= now - 1000).map((x) => x.off));
    n.jitter = pctl(n.samples.map((x) => Math.max(0, x.off - n.minOff)).sort((x, y) => x - y), 0.95);
    const gaps = n.samples.map((x) => x.gap).filter((g) => g > 0 && g < 500).sort((x, y) => x - y);
    if (gaps.length) { n.gap = pctl(gaps, 0.5); n.gapP95 = pctl(gaps, 0.95); }
    n.delay = Math.max(BUF_MIN, Math.min(BUF_MAX, n.gapP95 + n.jitter + 8));
  }

  // Instante (en el reloj del servidor) que se dibuja. Avanza al ritmo real y se corrige como
  // mucho un 8% para alcanzar el objetivo: los cambios del colchón no se ven como saltos.
  renderTime(now) {
    const n = this.net, target = now - n.minOff - n.delay;
    if (this.rt === undefined || Math.abs(target - this.rt) > 300) this.rt = target;
    else {
      const dt = now - this.rtAt;
      const err = target - (this.rt + dt);
      this.rt += dt + Math.max(-0.08 * dt, Math.min(0.08 * dt, err * 0.1));
    }
    this.rtAt = now;
    return this.rt;
  }

  interpolated() {
    this.stepPrediction();
    const b = this.buf; if (!b.length) return null;
    const now = performance.now();
    const pf = this.perf;
    pf.frames.push(now);
    while (pf.frames.length && pf.frames[0] < now - 2000) pf.frames.shift();
    const rt = this.renderTime(now);
    let i = b.length - 1;
    while (i > 0 && b[i].at > rt) i--;
    // Entre el snapshot a y el siguiente se interpola; si el siguiente aún no llegó, se extrapola
    // un poco con la velocidad de los dos últimos en vez de congelar a todos.
    let a = b[i], c = b[i + 1], k;
    pf.counted++;
    if (c) k = Math.min(1, Math.max(0, (rt - a.at) / (c.at - a.at)));
    else if (i > 0) {
      c = a; a = b[i - 1];
      k = 1 + Math.min(Math.max(0, rt - c.at), EXTRAPOLATE_MAX) / (c.at - a.at);
      if (rt > c.at) pf.extrapolated++;
    } else { c = a; k = 1; }
    const prev = new Map(a.s.players.map((p) => [p.id, p]));
    const players = c.s.players.map((p) => {
      const q = prev.get(p.id);
      return q ? { ...p, x: q.x + (p.x - q.x) * k, y: q.y + (p.y - q.y) * k } : p;
    });
    // El propio jugador se dibuja donde lo predice el cliente (y al Objetivo, si lo carga)
    if (this.pred && this.predictable(this.latest)) {
      const i = players.findIndex((p) => p.id === this.you);
      if (i >= 0) {
        const me = players[i] = { ...players[i], x: this.pred.x, y: this.pred.y };
        const j = me.f & F.CARRYING ? players.findIndex((p) => p.f & F.CARRIED) : -1;
        if (j >= 0) players[j] = { ...players[j], x: me.x, y: me.y - 8 };
      }
    }
    return { ...c.s, players, byId: new Map(players.map((p) => [p.id, p])) };
  }

  // ---------- render ----------
  frame(ts) {
    this.raf = requestAnimationFrame(this.frame);
    if (this.reveal && !this.reveal.done) { this.camPos = null; return; } // el escenario espera tras la presentación
    const now0 = performance.now();
    this.adaptQuality(now0 - (this.lastFrame || now0));
    const dtf = Math.min(0.1, (now0 - (this.lastFrame || now0)) / 1000);
    this.updateStormK(dtf);
    this.lastFrame = now0;
    const cv = this.canvas, dpr = this.scale;
    const { w: W, h: H } = this.sizeOf(cv);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const fw = Math.ceil(W * FOG_SCALE), fh = Math.ceil(H * FOG_SCALE);
    if (this.fog.width !== fw || this.fog.height !== fh) { this.fog.width = fw; this.fog.height = fh; }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05080f'; ctx.fillRect(0, 0, W, H);

    const s = this.interpolated();
    if (!s) return;
    const me = s.byId.get(this.you);
    if (!me) return;

    const mw = this.map.w * TILE, mh = this.map.h * TILE;
    const cam = {
      x: mw <= W ? (mw - W) / 2 : Math.max(0, Math.min(mw - W, me.x - W / 2)),
      y: mh <= H ? (mh - H) / 2 : Math.max(0, Math.min(mh - H, me.y - H / 2)),
    };
    this.cam = cam;
    const t = ts / 1000;

    ctx.save();
    const ox = Math.round(cam.x), oy = Math.round(cam.y);
    ctx.translate(-ox, -oy);
    // Solo la parte visible del mapa prerenderizado
    const sx = Math.max(0, ox), sy = Math.max(0, oy);
    const sw = Math.min(mw - sx, W + 1), sh = Math.min(mh - sy, H + 1);
    if (sw > 0 && sh > 0) ctx.drawImage(this.mapCanvas, sx, sy, sw, sh, sx, sy, sw, sh);
    this.drawTraps(ctx, s);
    this.drawItems(ctx, s, t);
    this.drawSmokes(ctx, s);
    this.drawLastSeen(ctx, s, t);
    const carried = [];
    for (const p of s.players) { if (p.f & F.CARRIED) carried.push(p); else this.drawPlayer(ctx, p, t); }
    for (const p of carried) this.drawPlayer(ctx, p, t);
    if (s.reveal) {
      const tp = s.byId.get(this.targetId);
      if (tp) this.ring(ctx, tp.x, tp.y, 20 + ((t * 60) % 40), `rgba(192,132,252,${0.9 - ((t * 60) % 40) / 45})`, 3);
    }
    ctx.restore();

    this.drawFog(s, cam, W, H);
    this.drawStorm2D(ctx, s, cam, W, H, dtf);
    const now2 = performance.now(); this.drawParticles2D(ctx, W, H, Math.min(0.1, (now2 - (this.lastFrame2d || now2)) / 1000)); this.lastFrame2d = now2;
    this.drawIndicators(ctx, s, me, cam, W, H);

    if (ts - this.hudAt > 100) { this.hudAt = ts; this.updateHud(s); this.drawMinimap(s, me, cam, W, H); }
  }

  // ---------- tema (nivel + temporada + evento) ----------
  get theme() {
    if (!this._theme) {
      const L = LEVELS[this.map.level] || LEVELS.pradera, S = SEASONS[this.map.season] || SEASONS.verano;
      this._theme = { L, S, P: S.palette, E: EVENTS[this.map.event] || null };
    }
    return this._theme;
  }
  kindAt(x, y) { return this.map.kinds ? this.map.kinds[y][x] : '.'; }

  prerenderMap() {
    const { w, h, tiles, forts } = this.map;
    const { P, E } = this.theme;
    const c = document.createElement('canvas');
    c.width = w * TILE; c.height = h * TILE;
    const g = c.getContext('2d');
    const hash = (x, y) => { let n = x * 374761393 + y * 668265263; n = (n ^ (n >>> 13)) * 1274126177; return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
    const circ = (x, y, r, col) => { g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); };
    // Suelo y terreno
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = tiles[y][x], px = x * TILE, py = y * TILE, k = this.kindAt(x, y);
      g.fillStyle = P.grass2d[(x + y) % 2];
      if (v === T.FORT_RED) g.fillStyle = (x + y) % 2 ? '#3a1a24' : '#401d28';
      if (v === T.FORT_BLUE) g.fillStyle = (x + y) % 2 ? '#18264a' : '#1b2a52';
      g.fillRect(px, py, TILE, TILE);
      if (v === T.WATER) {
        g.fillStyle = (x + y) % 2 ? '#1d4f8a' : '#21589a'; g.fillRect(px, py, TILE, TILE);
        g.strokeStyle = 'rgba(160,210,255,.35)'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(px + 5, py + 12 + hash(x, y) * 8); g.quadraticCurveTo(px + 12, py + 6, px + 20, py + 12); g.stroke();
      } else if (v === T.ICE) {
        g.fillStyle = (x + y) % 2 ? '#9cc7e0' : '#a6cfe6'; g.fillRect(px, py, TILE, TILE);
        g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 1.5;
        if (hash(x, y) < 0.5) { g.beginPath(); g.moveTo(px + 6, py + 24); g.lineTo(px + 20, py + 8); g.stroke(); }
      } else if (v === T.MUD) {
        g.fillStyle = '#4a3523'; g.fillRect(px, py, TILE, TILE);
        circ(px + 10 + hash(x, y) * 10, py + 12, 5, 'rgba(120,90,60,.6)');
        circ(px + 20, py + 22 - hash(y, x) * 6, 3, 'rgba(160,200,230,.35)');
      } else if (k === '=') { // puente
        g.fillStyle = '#7a5532'; g.fillRect(px, py, TILE, TILE);
        g.fillStyle = 'rgba(0,0,0,.25)'; for (let i = 0; i < 4; i++) g.fillRect(px + i * 8, py, 1.5, TILE);
      } else if (v === T.FLOOR && hash(x, y) < 0.1) {
        g.fillStyle = this.map.season === 'invierno' ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.05)'; g.fillRect(px + 10, py + 12, 3, 3);
      }
    }
    // Escondites: arbustos (según temporada), pacas, hojas
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (tiles[y][x] !== T.BUSH) continue;
      const px = x * TILE, py = y * TILE, k = this.kindAt(x, y);
      if (k === 'y') {
        g.fillStyle = '#d9b44a'; g.fillRect(px + 2, py + 5, TILE - 4, TILE - 10);
        g.strokeStyle = '#a8862c'; g.lineWidth = 2;
        for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(px + 2, py + 5 + i * 5.5); g.lineTo(px + TILE - 2, py + 5 + i * 5.5); g.stroke(); }
        g.strokeStyle = '#7a3b1e'; g.beginPath(); g.moveTo(px + 11, py + 5); g.lineTo(px + 11, py + TILE - 5); g.moveTo(px + 21, py + 5); g.lineTo(px + 21, py + TILE - 5); g.stroke();
        continue;
      }
      const leaves = k === 'l';
      for (let i = 0; i < 4; i++) {
        const ox = 6 + hash(x * 3 + i, y) * 20, oy = 6 + hash(x, y * 5 + i) * 20, r = (leaves ? 7 : 9) + hash(x + i, y + i) * 7;
        circ(px + ox, py + oy, r, leaves ? ['#d9822b', '#c4501f', '#e3a93b', '#a83a1e'][i] : P.bush[i % P.bush.length]);
      }
      if (k === 'n' || (P.snowCaps && k === 'g')) { circ(px + 12, py + 9, 7, 'rgba(240,246,255,.9)'); circ(px + 21, py + 12, 5, 'rgba(240,246,255,.85)'); }
      else if (k === 'p' && P.blossom) for (let i = 0; i < 4; i++) circ(px + 6 + hash(i, x) * 20, py + 6 + hash(y, i) * 20, 2.5, P.blossom[i % P.blossom.length]);
      else circ(px + 12, py + 10, 4, 'rgba(255,255,255,.12)');
    }
    // Sombras de los muros
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (tiles[y][x] !== T.WALL) continue;
      if (y + 1 < h && tiles[y + 1][x] !== T.WALL) { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(x * TILE, y * TILE + TILE, TILE, 8); }
    }
    // Muros según su tipo
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (tiles[y][x] !== T.WALL) continue;
      const px = x * TILE, py = y * TILE, k = this.kindAt(x, y);
      const topOpen = y === 0 || tiles[y - 1][x] !== T.WALL;
      if (k === 't') { // árbol: copa vista desde arriba
        circ(px + 16, py + 18, 15, 'rgba(0,0,0,.3)');
        const col = this.map.season === 'otono' ? ['#d9822b', '#c4501f', '#e3a93b'][Math.floor(hash(x, y) * 3)]
          : this.map.season === 'invierno' ? '#2f5d46' : this.map.season === 'primavera' && hash(y, x) < 0.3 ? '#e48bb3' : '#2c6e3a';
        circ(px + 16, py + 15, 15, col);
        circ(px + 12, py + 11, 7, this.map.season === 'invierno' ? 'rgba(240,246,255,.9)' : 'rgba(255,255,255,.12)');
      } else if (k === 'f') { // cerca de madera
        g.fillStyle = '#8a5a32';
        const hz = tiles[y][x - 1] === T.WALL || tiles[y][x + 1] === T.WALL;
        if (hz) { g.fillRect(px, py + 10, TILE, 4); g.fillRect(px, py + 19, TILE, 4); g.fillStyle = '#6b4224'; g.fillRect(px + 12, py + 6, 8, 20); }
        else { g.fillRect(px + 10, py, 4, TILE); g.fillRect(px + 19, py, 4, TILE); g.fillStyle = '#6b4224'; g.fillRect(px + 6, py + 12, 20, 8); }
      } else if (k === 'b') { // granero
        g.fillStyle = '#9b2d2d'; g.fillRect(px, py, TILE, TILE);
        g.fillStyle = 'rgba(0,0,0,.18)'; for (let i = 0; i < 4; i++) g.fillRect(px + i * 8, py, 1.5, TILE);
        if (topOpen) { g.fillStyle = '#e8e2d4'; g.fillRect(px, py, TILE, 5); }
      } else if (k === 'h') { // seto
        g.fillStyle = this.map.season === 'otono' ? '#5e6b2a' : this.map.season === 'invierno' ? '#2e5240' : '#2a6436';
        g.fillRect(px, py, TILE, TILE);
        for (let i = 0; i < 3; i++) circ(px + 6 + hash(x * 7 + i, y) * 20, py + 6 + hash(x, y * 3 + i) * 20, 5, 'rgba(255,255,255,.07)');
        if (topOpen) { g.fillStyle = this.map.season === 'invierno' ? '#e8f0f8' : 'rgba(255,255,255,.12)'; g.fillRect(px, py, TILE, 5); }
      } else if (k === 'r') { // roca
        circ(px + 16, py + 17, 14, '#4f5566'); circ(px + 13, py + 13, 11, '#6b7286'); circ(px + 10, py + 10, 4, 'rgba(255,255,255,.15)');
        if (this.map.season === 'invierno') circ(px + 14, py + 9, 6, 'rgba(240,246,255,.85)');
      } else { // piedra
        g.fillStyle = '#36435f'; g.fillRect(px, py, TILE, TILE);
        if (topOpen) { g.fillStyle = this.map.season === 'invierno' ? '#e8f0f8' : '#5d6e94'; g.fillRect(px, py, TILE, 6); }
        g.fillStyle = 'rgba(255,255,255,.03)'; g.fillRect(px + 2, py + 8, TILE - 4, 2);
      }
    }
    // Decoración de eventos
    for (const d of this.map.deco || []) {
      const px = d.x * TILE + 16, py = d.y * TILE + 16;
      if (d.type === 'pumpkin') {
        circ(px, py + 2, 11, '#e8741c'); circ(px - 5, py + 2, 8, '#f08a2c'); circ(px + 5, py + 2, 8, '#d9650f');
        g.fillStyle = '#3d7a2a'; g.fillRect(px - 2, py - 11, 4, 6);
        g.fillStyle = '#ffd25a'; g.beginPath(); g.moveTo(px - 6, py); g.lineTo(px - 3, py - 4); g.lineTo(px, py); g.fill();
        g.beginPath(); g.moveTo(px + 1, py); g.lineTo(px + 4, py - 4); g.lineTo(px + 7, py); g.fill();
        g.fillRect(px - 5, py + 5, 10, 2);
      } else if (d.type === 'gift') {
        g.fillStyle = ['#e23d3d', '#2f9e5a', '#3a6fe0', '#c94bd6'][d.v]; g.fillRect(px - 9, py - 7, 18, 16);
        g.fillStyle = '#ffd84a'; g.fillRect(px - 2, py - 7, 4, 16); g.fillRect(px - 9, py, 18, 3);
      } else if (d.type === 'xmastree') {
        g.fillStyle = '#1f6b3a'; g.beginPath(); g.moveTo(px, py - 30); g.lineTo(px + 18, py + 6); g.lineTo(px - 18, py + 6); g.fill();
        circ(px, py - 30, 4, '#ffd84a');
      }
    }
    // Fuertes
    for (const team of ['red', 'blue']) {
      const f = forts[team];
      const x0 = f.x0 * TILE, y0 = f.y0 * TILE, fw = (f.x1 - f.x0 + 1) * TILE, fh = (f.y1 - f.y0 + 1) * TILE;
      g.strokeStyle = COL[team]; g.lineWidth = 3; g.setLineDash([10, 6]);
      g.strokeRect(x0 + 2, y0 + 2, fw - 4, fh - 4); g.setLineDash([]);
      g.strokeStyle = '#ddd'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(f.cx - 8, f.cy + 22); g.lineTo(f.cx - 8, f.cy - 26); g.stroke();
      g.fillStyle = COL[team];
      g.beginPath(); g.moveTo(f.cx - 7, f.cy - 26); g.lineTo(f.cx + 20, f.cy - 17); g.lineTo(f.cx - 7, f.cy - 8); g.fill();
      g.font = '800 12px Inter, sans-serif'; g.textAlign = 'center'; g.fillStyle = COL[team];
      g.fillText(`FUERTE ${TEAM_NAMES[team].toUpperCase()}`, f.cx, f.cy + 46);
    }
    if (E) { g.fillStyle = this.map.event === 'halloween' ? 'rgba(80,20,110,.12)' : 'rgba(255,220,150,.05)'; g.fillRect(0, 0, c.width, c.height); }
    return c;
  }

  prerenderMini() {
    const { w, h, tiles } = this.map;
    const { P } = this.theme;
    const c = document.createElement('canvas');
    c.width = w * 4; c.height = h * 4;
    const g = c.getContext('2d');
    const col = {
      [T.FLOOR]: this.map.season === 'invierno' ? '#3a4458' : '#1a2338', [T.WALL]: '#56627f', [T.BUSH]: P.bush[0],
      [T.FORT_RED]: '#7a2a35', [T.FORT_BLUE]: '#27408a', [T.WATER]: '#2a64b0', [T.ICE]: '#a6cfe6', [T.MUD]: '#5a3f26',
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = this.kindAt(x, y);
      g.fillStyle = k === 'y' ? '#d9b44a' : k === 'l' ? '#d9822b' : k === 't' ? '#2f6b3a' : k === 'b' ? '#9b2d2d' : col[tiles[y][x]];
      g.fillRect(x * 4, y * 4, 4, 4);
    }
    return c;
  }

  // ---------- partículas de temporada en 2D (pantalla) ----------
  drawParticles2D(ctx, W, H, dt) {
    const kind = this.theme.P.particles;
    if (!this.parts2d) {
      this.parts2d = Array.from({ length: kind === 'fireflies' ? 40 : 90 }, () => ({ x: Math.random() * W, y: Math.random() * H, p: Math.random() * 6, s: 0.6 + Math.random() * 0.8 }));
    }
    const t = performance.now() / 1000;
    const sprites = this.particleSprites(kind);
    const dpr = this.scale;
    for (const q of this.parts2d) {
      if (kind === 'snow') { q.y += 40 * q.s * dt; q.x += Math.sin(t + q.p) * 15 * dt; }
      else if (kind === 'leaves') { q.y += 55 * q.s * dt; q.x += (Math.sin(t * 1.5 + q.p) * 40 + 20) * dt; }
      else if (kind === 'petals') { q.y += 35 * q.s * dt; q.x += (Math.sin(t * 2 + q.p) * 30 + 15) * dt; }
      else { q.x += Math.sin(t * 0.7 + q.p) * 20 * dt; q.y += Math.cos(t * 0.6 + q.p) * 15 * dt; }
      if (q.y > H + 10) { q.y = -10; q.x = Math.random() * W; }
      if (q.x > W + 10) q.x = -10; if (q.x < -10) q.x = W + 10; if (q.y < -10) q.y = H + 10;
      // Rotación y escala con una sola matriz (sin save/restore por partícula)
      const ang = kind === 'leaves' ? t * 2 + q.p : kind === 'petals' ? t * 1.5 + q.p : 0;
      const sc = q.s * dpr, cs = Math.cos(ang) * sc, sn = Math.sin(ang) * sc;
      ctx.setTransform(cs, sn, -sn, cs, q.x * dpr, q.y * dpr);
      ctx.globalAlpha = kind === 'fireflies' ? 0.4 + 0.4 * Math.sin(t * 3 + q.p * 5) : 1;
      const img = sprites[Math.floor(q.p) % sprites.length];
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // Partículas dibujadas una vez en lienzos pequeños (el brillo de las luciérnagas incluido)
  particleSprites(kind) {
    if (this.sprites2d) return this.sprites2d;
    const make = (w, h, draw) => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w / 2, h / 2); return c; };
    const ellipse = (col, rx, ry) => make(rx * 2 + 2, ry * 2 + 2, (g, x, y) => { g.fillStyle = col; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fill(); });
    this.sprites2d = kind === 'snow' ? [make(6, 6, (g, x, y) => { g.fillStyle = 'rgba(255,255,255,.85)'; g.beginPath(); g.arc(x, y, 2.2, 0, Math.PI * 2); g.fill(); })]
      : kind === 'leaves' ? ['#e3a93b', '#d9822b', '#c4501f'].map((col) => ellipse(col, 5, 2.5))
      : kind === 'petals' ? [ellipse('rgba(255,190,215,.9)', 3.5, 2)]
      : [make(20, 20, (g, x, y) => {
        const gr = g.createRadialGradient(x, y, 0, x, y, 10);
        gr.addColorStop(0, 'rgba(255,240,160,1)'); gr.addColorStop(0.25, 'rgba(255,230,128,.9)'); gr.addColorStop(1, 'rgba(255,230,128,0)');
        g.fillStyle = gr; g.fillRect(0, 0, 20, 20);
      })];
    return this.sprites2d;
  }

  colorOf(info) { return info.role === 'target' ? COL.target : COL[info.team]; }

  drawPlayer(ctx, p, t) {
    const info = this.roster.get(p.id); if (!info) return;
    const isMe = p.id === this.you, f = p.f;
    ctx.save();
    if (f & F.INVIS) ctx.globalAlpha = 0.4;
    else if ((f & F.BUSH) && (isMe || this.allyOf(info))) ctx.globalAlpha = 0.7;
    if (f & F.SPEED) {
      ctx.strokeStyle = 'rgba(255,230,120,.5)'; ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(p.x, p.y, R + 4 + i * 4, 0.6 + t * 8 + i, 1.4 + t * 8 + i); ctx.stroke(); }
    }
    if (f & F.TACKLE) this.ring(ctx, p.x, p.y, R + 12, 'rgba(255,255,255,.7)', 3);
    // sombra
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.beginPath(); ctx.ellipse(p.x, p.y + R - 2, R, 5, 0, 0, Math.PI * 2); ctx.fill();
    // cuerpo
    ctx.fillStyle = this.colorOf(info);
    ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = isMe ? 3 : 2;
    ctx.strokeStyle = isMe ? '#ffffff' : 'rgba(0,0,0,.55)';
    ctx.stroke();
    if (info.role === 'target') {
      ctx.font = '16px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('🐑', p.x, p.y + 1);
    }
    if (f & F.SHIELD) this.ring(ctx, p.x, p.y, R + 6, 'rgba(120,220,255,.9)', 3);
    if (f & F.IMMUNE) this.ring(ctx, p.x, p.y, R + 4, `rgba(255,255,255,${0.3 + 0.3 * Math.sin(t * 12)})`, 2);
    if (f & F.SLOW) this.ring(ctx, p.x, p.y, R + 3, 'rgba(140,200,255,.9)', 2, [4, 3]);
    if (f & F.ROOT) { ctx.font = '16px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('🕸️', p.x, p.y + R + 10); }
    if (f & F.STUN) {
      ctx.fillStyle = '#ffe066'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
      for (let i = 0; i < 3; i++) { const a = t * 6 + (i * Math.PI * 2) / 3; ctx.fillText('✦', p.x + Math.cos(a) * 12, p.y - R - 6 + Math.sin(a) * 4); }
    }
    // nombre (dibujado una vez en un lienzo aparte y reutilizado)
    ctx.globalAlpha = 1;
    const label = (f & F.CARRYING) ? `${info.name} ★` : info.name;
    const ly = p.y - R - ((f & F.CARRIED) ? 30 : 14); // el Objetivo cargado lleva su nombre más arriba
    const img = this.labelImage(label, isMe);
    ctx.drawImage(img, p.x - img.width / img.k / 2, ly - img.base, img.width / img.k, img.height / img.k);
    const em = this.activeEmote(p.id);
    if (em) {
      const ey = ly - 24 + Math.sin(t * 6) * 2;
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.beginPath(); ctx.arc(p.x, ey, 15, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(p.x - 5, ey + 12); ctx.lineTo(p.x, ey + 20); ctx.lineTo(p.x + 5, ey + 12); ctx.fill();
      ctx.font = '18px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(em.icon, p.x, ey + 1);
    }
    ctx.restore();
  }

  labelImage(label, isMe) {
    const key = `${isMe ? 1 : 0}${label}`;
    let c = this.labels.get(key);
    if (c) return c;
    const k = Math.max(1, Math.ceil(window.devicePixelRatio || 1)); // nítido en pantallas densas
    c = document.createElement('canvas');
    const g = c.getContext('2d');
    const font = `${isMe ? 800 : 600} 11px Inter, sans-serif`;
    g.font = font;
    const w = Math.ceil(g.measureText(label).width) + 8;
    c.width = w * k; c.height = 18 * k; c.k = k; c.base = 13;
    g.scale(k, k);
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.75)'; g.lineJoin = 'round';
    g.strokeText(label, w / 2, c.base);
    g.fillStyle = isMe ? '#fff' : '#dfe6f5';
    g.fillText(label, w / 2, c.base);
    this.labels.set(key, c);
    return c;
  }

  allyOf(info) { return this.role !== 'target' && info.role === 'hunter' && info.team === this.team; }

  ring(ctx, x, y, r, color, w, dash) {
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = w; if (dash) ctx.setLineDash(dash);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }

  drawItems(ctx, s, t) {
    for (const it of s.items) {
      const bob = Math.sin(t * 3 + it.id) * 3;
      ctx.fillStyle = 'rgba(0,0,0,.35)';
      ctx.beginPath(); ctx.ellipse(it.x, it.y + 12, 10, 4, 0, 0, Math.PI * 2); ctx.fill();
      const g = ctx.createRadialGradient(it.x, it.y + bob, 2, it.x, it.y + bob, 18);
      g.addColorStop(0, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(it.x, it.y + bob, 18, 0, Math.PI * 2); ctx.fill();
      ctx.font = '20px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(ITEMS[it.type].icon, it.x, it.y + bob);
    }
  }

  drawTraps(ctx, s) {
    for (const tr of s.traps) {
      ctx.save(); ctx.globalAlpha = 0.65;
      this.ring(ctx, tr.x, tr.y, ITEMS.trap.radius, 'rgba(255,255,255,.35)', 1, [3, 3]);
      ctx.font = '18px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('🕸️', tr.x, tr.y); ctx.restore();
    }
  }

  drawSmokes(ctx, s) {
    for (const sm of s.smokes) {
      const a = Math.min(1, sm.left / 1.5);
      const g = ctx.createRadialGradient(sm.x, sm.y, 10, sm.x, sm.y, sm.r);
      g.addColorStop(0, `rgba(190,200,215,${0.75 * a})`); g.addColorStop(1, `rgba(160,170,190,${0.15 * a})`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(sm.x, sm.y, sm.r, 0, Math.PI * 2); ctx.fill();
    }
  }

  drawLastSeen(ctx, s, t) {
    if (this.role === 'target' || s.target.status !== 'hidden' || !s.target.lastSeen) return;
    const ls = s.target.lastSeen; if (ls.age > 20) return;
    const a = Math.max(0.15, 1 - ls.age / 20);
    this.ring(ctx, ls.x, ls.y, 22, `rgba(255,197,61,${a})`, 2, [5, 4]);
    ctx.fillStyle = `rgba(255,197,61,${a})`; ctx.font = '800 16px Inter, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', ls.x, ls.y);
  }

  drawFog(s, cam, W, H) {
    const f = this.fctx;
    f.setTransform(FOG_SCALE, 0, 0, FOG_SCALE, 0, 0);
    f.globalCompositeOperation = 'source-over';
    f.clearRect(0, 0, W, H);
    f.fillStyle = this.map.event === 'halloween' ? 'rgba(18,6,28,0.82)' : 'rgba(3,6,14,0.8)'; f.fillRect(0, 0, W, H);
    f.globalCompositeOperation = 'destination-out';
    const viewers = this.role === 'target'
      ? s.players.filter((p) => p.id === this.you)
      : s.players.filter((p) => { const i = this.roster.get(p.id); return i && i.role === 'hunter' && i.team === this.team; });
    for (const v of viewers) {
      const info = this.roster.get(v.id), r = VIEW_RADIUS[info.role] * this.visionMul();
      const x = v.x - cam.x, y = v.y - cam.y;
      const g = f.createRadialGradient(x, y, r * 0.6, x, y, r);
      g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      f.fillStyle = g; f.beginPath(); f.arc(x, y, r, 0, Math.PI * 2); f.fill();
    }
    // La tormenta oscurece todo; se pinta aquí, a un cuarto de resolución, y no sobre el lienzo grande
    if (this.stormK > 0) { f.globalCompositeOperation = 'source-over'; f.fillStyle = `rgba(8,12,28,${0.3 * this.stormK})`; f.fillRect(0, 0, W, H); }
    this.ctx.drawImage(this.fog, 0, 0, W, H);
  }

  drawIndicators(ctx, s, me, cam, W, H) {
    const marks = [];
    const tp = s.byId.get(this.targetId);
    if (this.role !== 'target') {
      if (tp && !(me.f & F.CARRYING)) marks.push({ x: tp.x, y: tp.y, color: COL.target, label: '★' });
      else if (!tp && s.target.lastSeen && s.target.lastSeen.age < 20) marks.push({ x: s.target.lastSeen.x, y: s.target.lastSeen.y, color: 'rgba(255,197,61,.6)', label: '?' });
      if (me.f & F.CARRYING) { const fo = this.map.forts[this.team]; marks.push({ x: fo.cx, y: fo.cy, color: COL[this.team], label: '⚑' }); }
    }
    for (const m of marks) {
      const sx = m.x - cam.x, sy = m.y - cam.y;
      if (sx > 30 && sy > 30 && sx < W - 30 && sy < H - 30) continue;
      const cx = W / 2, cy = H / 2, ang = Math.atan2(sy - cy, sx - cx);
      const pad = 46;
      const k = Math.min((W / 2 - pad) / Math.abs(Math.cos(ang) || 1e-6), (H / 2 - pad) / Math.abs(Math.sin(ang) || 1e-6));
      const ax = cx + Math.cos(ang) * k, ay = cy + Math.sin(ang) * k;
      ctx.save(); ctx.translate(ax, ay); ctx.rotate(ang);
      ctx.fillStyle = m.color;
      ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-6, -11); ctx.lineTo(-6, 11); ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.fillStyle = m.color; ctx.font = '800 14px Inter, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(m.label, ax - Math.cos(ang) * 22, ay - Math.sin(ang) * 22);
    }
  }

  drawMinimap(s, me, cam, W, H) {
    const cv = this.mini, dpr = window.devicePixelRatio || 1;
    const { w: cw, h: ch } = this.sizeOf(cv);
    if (cv.width !== Math.round(cw * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
    const g = this.mctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    const sc = Math.min(cw / (this.map.w * TILE), ch / (this.map.h * TILE));
    const ox = (cw - this.map.w * TILE * sc) / 2, oy = (ch - this.map.h * TILE * sc) / 2;
    g.drawImage(this.miniBase, ox, oy, this.map.w * TILE * sc, this.map.h * TILE * sc);
    const P = (x, y) => [ox + x * sc, oy + y * sc];
    for (const it of s.items) { const [x, y] = P(it.x, it.y); g.fillStyle = 'rgba(255,255,255,.7)'; g.fillRect(x - 1, y - 1, 2, 2); }
    for (const b of s.storm?.bolts || []) {
      const [x, y] = P(b.x, b.y);
      g.strokeStyle = '#ffd34d'; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, Math.max(3, STORM.boltRadius * sc), 0, Math.PI * 2); g.stroke();
    }
    if (this.role !== 'target' && s.target.status === 'hidden' && s.target.lastSeen && s.target.lastSeen.age < 20) {
      const [x, y] = P(s.target.lastSeen.x, s.target.lastSeen.y);
      g.fillStyle = 'rgba(255,197,61,.8)'; g.font = '800 10px Inter'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('?', x, y);
    }
    for (const p of s.players) {
      const info = this.roster.get(p.id); if (!info) continue;
      const [x, y] = P(p.x, p.y);
      g.fillStyle = this.colorOf(info);
      g.beginPath(); g.arc(x, y, info.role === 'target' ? 3.5 : 2.5, 0, Math.PI * 2); g.fill();
      if (p.id === this.you) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
    }
    const [vx, vy] = P(cam.x, cam.y);
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1; g.strokeRect(vx, vy, W * sc, H * sc);
  }

  // ---------- HUD ----------
  updateHud(s) {
    const me = s.byId.get(this.you), info = s.me;
    if (!me || !info) return;
    const $ = this.$;
    const isTarget = this.role === 'target';

    // Rol / equipo
    const rolePill = $('#hud-role');
    rolePill.style.borderColor = isTarget ? COL.target : COL[this.team];
    setHtml(rolePill, isTarget
      ? `<span class="gold">🐑 Eres el OBJETIVO (la oveja)</span><small>Escóndete y sobrevive</small>`
      : `<span style="color:${COL[this.team]}">Equipo ${TEAM_NAMES[this.team]}</span><small>Cazador · lleva al Objetivo a tu fuerte</small>`);

    // Tiempo
    const timer = $('#hud-timer');
    setText(timer, fmtTime(Math.min(s.timeLeft, this.settings.duration)));
    timer.classList.toggle('low', s.timeLeft <= 30 && s.phase === 'playing');
    const sto = s.phase === 'playing' ? s.storm : null;
    const stormTxt = sto?.s === 'warning' ? ` · ⛈️ Tormenta en ${Math.ceil(sto.left)} s` : sto?.s === 'active' ? ` · ⛈️ Tormenta ${Math.ceil(sto.left)} s` : '';
    setText($('#hud-reveal'), (s.phase === 'playing' ? (s.reveal ? '📍 Objetivo revelado' : `Revelación en ${Math.ceil(s.nextReveal)} s`) : '')
      + (s.escapes && this.settings.escapesToWin ? ` · Escapes ${s.escapes}/${this.settings.escapesToWin}` : '') + stormTxt);
    const inBolt = !(me.f & F.CARRIED) && sto?.bolts.some((b) => Math.hypot(b.x - me.x, b.y - me.y) <= STORM.boltRadius);

    // Estado del Objetivo
    const tg = s.target, tPill = $('#hud-target');
    let html;
    if (isTarget) {
      if (tg.status === 'carried') html = `<span style="color:${COL[tg.carrierTeam]}">¡Te lleva el equipo ${TEAM_NAMES[tg.carrierTeam]}!</span><small>Forcejea con ${this.SPACE}</small>`;
      else if (tg.seenBy && tg.seenBy.length) html = `<span class="red">👁 Te están viendo</span><small>Equipo(s): ${tg.seenBy.map((t) => TEAM_NAMES[t]).join(', ')}</small>`;
      else html = `<span style="color:#7be3a0">Nadie te ve</span><small>${me.f & F.BUSH ? '🌿 Escondido en un arbusto' : 'Busca un arbusto 🌿'}</small>`;
      tPill.style.borderColor = COL.target;
    } else {
      if (tg.status === 'carried') {
        const mine = tg.carrierTeam === this.team;
        html = `<span style="color:${COL[tg.carrierTeam]}">Objetivo capturado por ${TEAM_NAMES[tg.carrierTeam]}</span><small>${mine ? '¡Escóltalo hasta tu fuerte!' : `¡Derriba al portador con ${this.SPACE}!`}</small>`;
      } else if (tg.status === 'visible') {
        const tp = s.byId.get(this.targetId);
        const d = tp ? Math.round(Math.hypot(tp.x - me.x, tp.y - me.y) / TILE) : '?';
        html = `<span class="gold">🐑 Oveja a la vista</span><small>A ${d} casillas${tg.radar ? ' · 📡 radar activo' : ''}</small>`;
      } else if (tg.lastSeen) {
        html = `<span>Objetivo oculto</span><small>Visto por tu equipo hace ${Math.floor(tg.lastSeen.age)} s</small>`;
      } else html = `<span>Paradero desconocido</span><small>Exploren el mapa</small>`;
      tPill.style.borderColor = 'var(--line)';
    }
    setHtml(tPill, html);

    // Banner central
    const banner = $('#hud-banner');
    let btxt = '', big = false, bcol = '#fff';
    if (s.phase === 'countdown') { if (s.countdown <= MATCH.countdown) { btxt = String(Math.ceil(s.countdown)); big = true; } }
    else if (s.release > 0) btxt = isTarget ? `¡Corre a esconderte! Los cazadores salen en ${Math.ceil(s.release)} s` : `Muévete por tu fuerte · sales en ${Math.ceil(s.release)} s`;
    else if (isTarget && (me.f & F.CARRIED)) { btxt = this.touch ? '¡TE CAPTURARON! Toca la derecha' : '¡TE CAPTURARON! Pulsa ESPACIO'; bcol = COL.target; }
    else if (inBolt) { btxt = '⚡ ¡Sal de la marca, va a caer un rayo!'; bcol = '#ffd34d'; }
    else if (me.f & F.CARRYING) { btxt = '¡Lleva al Objetivo a tu fuerte!'; bcol = COL[this.team]; }
    else if (s.reveal) { btxt = '📍 ¡Objetivo revelado!'; bcol = '#c084fc'; }
    else if (me.f & F.STUN) { btxt = '¡Aturdido!'; bcol = '#ffe066'; }
    else if (me.f & F.ROOT) { btxt = '¡Atrapado en una trampa!'; bcol = '#ff9b9b'; }
    else if (sto?.s === 'warning') { btxt = '⛈️ ¡Se acerca una tormenta!'; bcol = '#9fd8ff'; }
    if (this.ended) btxt = '';
    setText(banner, btxt); banner.classList.toggle('big', big); banner.style.color = bcol;

    // Objetos
    for (let i = 0; i < 2; i++) {
      const el = $(`#slot-${i}`), type = info.inv[i];
      el.classList.toggle('empty', !type);
      el.title = type ? ITEMS[type].desc : '';
      setHtml(el, `<span class="key">${i + 1}</span>${type
        ? `<div><div class="ico">${ITEMS[type].icon}</div><div class="nm">${ITEMS[type].name}</div></div>`
        : '<div><div class="ico">◌</div><div class="nm">Vacío</div></div>'}`);
    }
    const act = $('#slot-action');
    if (isTarget) {
      const carried = !!(me.f & F.CARRIED);
      act.classList.toggle('ready', carried);
      setHtml(act, `<span class="key">ESPACIO</span><div><div class="ico">💪</div><div class="nm">${carried ? '¡Forcejear!' : 'Forcejear (si te atrapan)'}</div></div>`);
    } else {
      const cd = info.tackleCd, carrying = !!(me.f & F.CARRYING);
      act.classList.toggle('ready', cd <= 0 && !carrying && s.release <= 0);
      setHtml(act, `<span class="key">ESPACIO</span><div><div class="ico">💥</div><div class="nm">${carrying ? 'Cargando…' : cd > 0 ? `Placaje ${cd.toFixed(1)} s` : 'Placaje'}</div></div>
        <div class="cd" style="width:${Math.min(100, (cd / 3) * 100)}%"></div>`);
    }

    // Efectos activos
    const names = { speed: '⚡ Veloz', invis: '👻 Invisible', shield: '🛡️ Escudo', slow: '❄️ Lento', stun: '💫 Aturdido', root: '🕸️ Atrapado', immune: '✨ Inmune', radar: '📡 Radar' };
    const fx = Object.entries(info.fx).filter(([k, v]) => v > 0 && names[k]).map(([k, v]) => `<span>${names[k]} ${v.toFixed(1)}s</span>`);
    if (info.teamRadar > 0) fx.push(`<span>📡 Radar de equipo ${info.teamRadar.toFixed(1)}s</span>`);
    setHtml($('#hud-effects'), fx.join(''));

    // Forcejeo
    const st = $('#hud-struggle');
    const showSt = isTarget && !!(me.f & F.CARRIED);
    st.classList.toggle('show', showSt);
    if (showSt) st.querySelector('.bar span').style.width = `${Math.min(100, info.struggle * 100)}%`;

    // Lista de jugadores
    if (this.rosterDirty) {
      this.rosterDirty = false;
      const by = { target: [], red: [], blue: [] };
      for (const p of this.roster.values()) by[p.role === 'target' ? 'target' : p.team].push(p);
      $('#hud-roster').innerHTML = ['target', 'red', 'blue'].map((k) => `
        <div class="team"><b style="color:${COL[k]}">${k === 'target' ? 'Objetivo' : `Equipo ${TEAM_NAMES[k]}`}</b>
        ${by[k].map((p) => `${esc(p.name)}${p.id === this.you ? ' (tú)' : ''}`).join('<br />')}</div>`).join('');
    }

    // Desvanecer eventos viejos
    const now = performance.now();
    if (this.feed.some((e) => now - e.at > (e.ttl || 7000))) { this.feed = this.feed.filter((e) => now - e.at <= (e.ttl || 7000)); this.renderFeed(); }
  }

  renderFeed() {
    this.$('#hud-feed').innerHTML = this.feed.map((e) => `<li class="${e.kind}">${esc(e.text)}</li>`).join('');
  }

  buildHelp() {
    const isTarget = this.role === 'target';
    this.$('#help-panel').innerHTML = `
      <h3>${isTarget ? '★ Eres el Objetivo' : `Eres cazador del equipo ${TEAM_NAMES[this.team]}`}</h3>
      <ul>
        ${isTarget
          ? `<li>Escóndete en los arbustos 🌿: solo te ven si están muy cerca.</li>
             <li>Si un cazador te toca, te captura. Pulsa <kbd>Espacio</kbd> repetidamente para liberarte.</li>
             <li>Sobrevive hasta que acabe el tiempo${this.settings.escapesToWin ? ` o escapa ${this.settings.escapesToWin} veces` : ''}.</li>`
          : `<li>Encuentra al Objetivo (la oveja 🐑) y tócalo para capturarlo.</li>
             <li>Llévalo hasta el fuerte ${TEAM_NAMES[this.team]} (sigue la flecha ⚑).</li>
             <li><kbd>Espacio</kbd>: placaje. Si derribas a un rival que carga al Objetivo, este queda libre.</li>
             <li>Tu equipo comparte visión: lo que ve un compañero lo ves tú.</li>`}
        <li>Cada ${MATCH.revealInterval} s la posición del Objetivo se revela a todos durante ${MATCH.revealDuration} s.</li>
        <li>${this.touch
          ? 'Movimiento: toca y arrastra en la mitad izquierda · Placaje o forcejeo: toca la mitad derecha · Objetos: toca sus casillas abajo'
          : 'Movimiento: <kbd>WASD</kbd>/flechas · Objetos: <kbd>1</kbd> <kbd>2</kbd> (o <kbd>Q</kbd> <kbd>E</kbd>) · Emotes: <kbd>3</kbd>–<kbd>8</kbd> · Ayuda: <kbd>H</kbd>'}</li>
        <li>Emotes (botón 😀): ${EMOTES.map((em) => `${em.icon} ${em.name}`).join(' · ')}. Solo los ve quien puede verte.</li>
      </ul>
      <h3>${this.theme.L.icon} ${this.theme.L.name} · ${this.theme.S.icon} ${this.theme.S.name}</h3>
      <ul><li>${this.theme.L.desc} ${this.theme.L.mechanic}</li><li>${this.theme.S.mechanic}</li>
      <li>⛈️ ${STORM_DESC} Los fuertes tienen pararrayos y el escudo 🛡️ también protege.</li>
      ${this.theme.E ? `<li>${this.theme.E.icon} Evento de ${this.theme.E.name}: ${this.theme.E.desc}</li>` : ''}</ul>
      <h3>Objetos</h3>
      <div class="items">${Object.values(ITEMS).map((it) => `<div><span class="i">${it.icon}</span><p><b>${it.name}.</b> ${it.desc}</p></div>`).join('')}</div>
      <p style="text-align:right;margin:12px 0 0"><button class="btn small" id="btn-help-close">Cerrar</button></p>`;
    this.$('#btn-help-close').onclick = () => this.toggleHelp(false);
  }

  toggleHelp(force) {
    const p = this.$('#help-panel');
    const show = force === undefined ? p.classList.contains('hidden') : force;
    p.classList.toggle('hidden', !show);
  }
}
