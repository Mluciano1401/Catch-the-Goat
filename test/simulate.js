// Prueba de extremo a extremo: levanta el servidor, conecta dos "humanos" simulados,
// crea una sala, añade bots, juega una partida acelerada y verifica el flujo completo.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';

const PORT = Number(process.env.TEST_PORT || 3999);
// El ranking de la prueba va a un archivo temporal, no al de verdad
const RANKING_FILE = path.join(os.tmpdir(), `ato-ranking-test-${process.pid}.json`);
const server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), TIME_SCALE: '4', RANKING_FILE }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('corriendo')) res(); }));

const url = `http://localhost:${PORT}`;
const cleanup = () => { server.kill(); for (const f of [RANKING_FILE, `${RANKING_FILE}.tmp`]) fs.rmSync(f, { force: true }); };
const fail = (msg) => { console.error('✗', msg); cleanup(); process.exit(1); };
const ok = (msg) => console.log('✓', msg);
// Espera un evento que cumpla una condición (descarta los anteriores, por ejemplo actualizaciones viejas)
const until = (s, ev, pred, ms = 5000) => new Promise((res, rej) => {
  const t = setTimeout(() => { s.off(ev, h); rej(new Error(`timeout ${ev}`)); }, ms);
  const h = (d) => { if (pred(d)) { clearTimeout(t); s.off(ev, h); res(d); } };
  s.on(ev, h);
});
const once = (s, ev, ms = 5000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`timeout ${ev}`)), ms); s.once(ev, (d) => { clearTimeout(t); res(d); }); });

// Beto trae una clave de sesión para poder volver a su lugar si se desconecta
const BETO_KEY = 'clave-de-prueba-beto-0001';
const ANA_PLAYER = 'jugador-de-prueba-ana-01', BETO_PLAYER = 'jugador-de-prueba-beto-1';
const a = io(url, { auth: { player: ANA_PLAYER } }), b = io(url, { auth: { key: BETO_KEY, player: BETO_PLAYER } });
await Promise.all([once(a, 'connect'), once(b, 'connect')]);
ok('dos clientes conectados');

// Límite de frecuencia: una ráfaga de pedidos se recorta sin cortar la conexión
const spam = io(url); await once(spam, 'connect');
let lists = 0;
spam.on('rooms:list', () => lists++);
for (let i = 0; i < 60; i++) spam.emit('rooms:list');
await new Promise((res) => setTimeout(res, 400));
if (lists < 5 || lists > 20) fail(`el límite de frecuencia no funciona: se atendieron ${lists} de 60 pedidos`);
if (!spam.connected) fail('una ráfaga corta no debería cortar la conexión');
ok(`límite de frecuencia: de 60 pedidos seguidos se atendieron ${lists}`);
spam.close();

// Partida rápida: sin salas abiertas crea una con bots; el siguiente entra a la misma y un bot le cede el lugar
const r1 = io(url), r2 = io(url);
await Promise.all([once(r1, 'connect'), once(r2, 'connect')]);
r1.emit('room:quick', { name: 'Rápido' });
const qa = await once(r1, 'room:update');
if (qa.members.length !== 3 || qa.members.filter((m) => m.isBot).length !== 2 || qa.hostId !== r1.id) fail(`la partida rápida debería crear una sala con 1 humano + 2 bots: ${JSON.stringify(qa.members.map((m) => m.name))}`);
r2.emit('room:quick', { name: 'Veloz' });
const qb = await once(r2, 'room:update');
if (qb.code !== qa.code) fail('la segunda partida rápida debería entrar a la sala abierta');
if (qb.members.length !== 3 || qb.members.filter((m) => m.isBot).length !== 1) fail('al entrar un humano debería salir un bot');
r1.close(); r2.close();
await new Promise((res) => setTimeout(res, 100));
ok('partida rápida: crea sala con bots, el siguiente jugador entra a la misma y reemplaza a un bot');

// Crear partida es privada por defecto
const def = io(url); await once(def, 'connect');
def.emit('room:create', { name: 'Sin opciones' });
if ((await once(def, 'room:update')).settings.visibility !== 'private') fail('crear partida debería hacer una sala privada por defecto');
def.close();
ok('crear partida sin opciones hace una sala privada');

a.emit('room:create', { name: 'Ana', level: 7, visibility: 'public' });
const lobby = await once(a, 'room:update');
if (lobby.members[0].level !== 7) fail('el nivel del jugador debería verse en la sala');
if (!/^[A-Z0-9]{6}$/.test(lobby.code)) fail(`el código debe ser de 6 caracteres alfanuméricos: ${lobby.code}`);
ok(`sala creada con código ${lobby.code}`);

// Partidas privadas: no aparecen en la lista pública, pero se puede entrar con el código
const p = io(url); await once(p, 'connect');
p.emit('room:create', { name: 'Priv', visibility: 'private' });
const plobby = await once(p, 'room:update');
if (plobby.settings.visibility !== 'private') fail('la sala debería ser privada');
p.emit('rooms:list');
const plist = await once(p, 'rooms:list');
if (plist.some((r) => r.code === plobby.code)) fail('la sala privada no debería aparecer en la lista');
if (!plist.some((r) => r.code === lobby.code)) fail('la sala pública debería aparecer en la lista');
const q = io(url); await once(q, 'connect');
q.emit('room:join', { code: plobby.code.toLowerCase(), name: 'Invitado' });
if ((await once(q, 'room:update')).members.length !== 2) fail('no se pudo entrar a la sala privada con el código');
p.emit('room:settings', { visibility: 'public' });
await once(p, 'room:update');
p.emit('rooms:list');
if (!(await once(p, 'rooms:list')).some((r) => r.code === plobby.code)) fail('al hacerla pública debería aparecer en la lista');
ok('sala privada oculta de la lista, accesible por código y convertible en pública');
p.close(); q.close();

// El anfitrión cede el mando y saca a jugadores; quien fue sacado no puede volver a entrar
{
  const h = io(url), g = io(url), k = io(url);
  await Promise.all([once(h, 'connect'), once(g, 'connect'), once(k, 'connect')]);
  h.emit('room:create', { name: 'Hugo' });
  const room = await once(h, 'room:update');
  g.emit('room:join', { code: room.code, name: 'Gala' }); await once(g, 'room:update');
  k.emit('room:join', { code: room.code, name: 'Kiko' }); await once(k, 'room:update');
  const transferred = until(g, 'room:update', (u) => u.hostId === g.id);
  h.emit('room:transferHost', { id: g.id });
  await transferred;
  h.emit('room:kick', { id: k.id }); // Hugo ya no es anfitrión: no puede sacar a nadie
  const botAdded = until(g, 'room:update', (u) => u.members.some((m) => m.isBot));
  g.emit('room:addBot');
  const withBot = await botAdded;
  if (withBot.members.length !== 4) fail(`un ex anfitrión no debería poder sacar a nadie (${withBot.members.length} miembros)`);
  const kicked = once(k, 'room:kicked');
  g.emit('room:kick', { id: k.id });
  await kicked;
  k.emit('room:join', { code: room.code, name: 'Kiko' });
  const again = await once(k, 'error:msg');
  if (!/sacó/.test(again)) fail(`quien fue sacado no debería poder volver: "${again}"`);
  const bot = withBot.members.find((m) => m.isBot);
  const botGone = until(g, 'room:update', (u) => !u.members.some((m) => m.isBot));
  g.emit('room:kick', { id: bot.id });
  const left = await botGone;
  if (left.members.length !== 2 || left.members.some((m) => m.id === k.id)) fail(`deberían quedar solo Hugo y Gala: ${left.members.map((m) => m.name)}`);
  ok(`el anfitrión cedió el mando y sacó a un jugador y a un bot; al volver: "${again}"`);
  h.close(); g.close(); k.close();
}

b.emit('room:join', { code: 'ZZZZZZ', name: 'Beto' });
const e1 = await once(b, 'error:msg');
ok(`código inválido rechazado: "${e1}"`);

b.emit('room:join', { code: lobby.code, name: 'Beto', custom: { hat: 'gorra', wool: '#3d3a38' } });
await once(b, 'room:update');

// Personalización: valores válidos se guardan, valores inventados se reemplazan por los predeterminados
b.emit('room:customize', { body: 'femenino', hair: 'trenzas', hat: 'boina', back: 'alas', wool: '#f4c2d7', sheepType: 'carnero', sheepHead: 'cohete', skin: '<script>' });
const lc = await once(b, 'room:update');
const bc = lc.members.find((m) => m.id === b.id).custom;
if (bc.body !== 'femenino' || bc.hair !== 'trenzas' || bc.hat !== 'boina' || bc.back !== 'alas' || bc.sheepType !== 'carnero' || bc.wool !== '#f4c2d7' || bc.sheepHead !== 'ninguno' || bc.skin !== '#f1c27d') fail(`personalización mal saneada: ${JSON.stringify(bc)}`);
ok('personalización guardada y saneada (cazadora con trenzas, boina y alas; carnero de lana rosa; valores inválidos descartados)');

a.emit('room:start');
const e2 = await once(a, 'error:msg');
ok(`no inicia con 2 jugadores: "${e2}"`);

for (let i = 0; i < 5; i++) { a.emit('room:addBot'); await once(a, 'room:update'); }
b.emit('room:addBot'); // un invitado no puede añadir bots
a.emit('room:settings', { duration: 60, escapesToWin: 3, level: 'volcan', season: 'monzon' }); // inválidos: se ignoran
const lob2 = await once(a, 'room:update');
if (lob2.members.length !== 7) fail(`se esperaban 7 miembros, hay ${lob2.members.length}`);
if (lob2.settings.duration !== 60) fail('la configuración no se aplicó');
if (lob2.settings.level !== 'rotacion') fail('se aceptó un nivel inválido');
if ('season' in lob2.settings) fail('la temporada no debería ser configurable');
if (lob2.next.level !== 'pradera') fail(`la rotación debería empezar en pradera, no en ${lob2.next.level}`);
ok(`nivel por defecto: rotación → ${lob2.next.level}; temporada del calendario → ${lob2.next.season}${lob2.next.event ? ` (+ evento ${lob2.next.event})` : ''}`);
a.emit('room:settings', { duration: 60, escapesToWin: 3, level: 'rio', season: 'invierno' }); // la temporada se ignora
const lob3 = await once(a, 'room:update');
if (lob3.next.level !== 'rio') fail('no se aplicó el nivel elegido');
if (lob3.next.season !== lob2.next.season) fail(`la temporada no debería poder elegirse (${lob3.next.season})`);
ok(`nivel fijo: río; la temporada sigue siendo la del calendario (${lob3.next.season})`);
a.emit('room:settings', { duration: 60, escapesToWin: 3, level: 'rotacion' });
await once(a, 'room:update');
ok('7 jugadores (2 humanos + 5 bots), duración 60 s');

const startA = once(a, 'game:start'), startB = once(b, 'game:start');
a.emit('room:start');
const [ga, gb] = await Promise.all([startA, startB]);
const roles = ga.players.map((p) => p.role === 'target' ? 'OBJ' : p.team);
if (roles.filter((r) => r === 'OBJ').length !== 1) fail('debe haber exactamente un Objetivo');
if (ga.map.level !== 'pradera' || !ga.map.kinds || ga.map.kinds.length !== ga.map.h) fail('el mapa no trae nivel o tipos de terreno');
if (ga.players.find((p) => p.id === gb.you).custom.hat !== 'boina') fail('la personalización no llegó a la partida');
ok(`partida iniciada · mapa ${ga.map.w}x${ga.map.h} · roles: ${roles.join(', ')}`);

// La partida arranca con la presentación del rol: todos congelados, cuenta regresiva más larga
const first = await once(a, 'game:state');
if (first.phase !== 'countdown' || first.countdown < 5) fail(`debería empezar con la presentación del rol (countdown=${first.countdown})`);
ok(`presentación del rol: ${first.countdown.toFixed(1)} s antes de empezar, todos congelados`);

// Late joiner rejected
const c = io(url); await once(c, 'connect');
c.emit('room:join', { code: lobby.code, name: 'Tarde' });
ok(`ingreso a partida en curso rechazado: "${await once(c, 'error:msg')}"`);
c.close();

let states = 0, events = 0;
a.on('game:state', (s) => {
  states++;
  if (!s.me || !Array.isArray(s.players)) fail('snapshot inválido');
});
let sfxTags = 0;
a.on('game:event', (e) => { events++; if (e.sfx) sfxTags++; });
b.on('game:event', () => events++);

// Clientes que se mueven y actúan al azar
const wander = setInterval(() => {
  for (const s of [a, b]) {
    s.emit('input', { mx: Math.random() * 2 - 1, my: Math.random() * 2 - 1 });
    s.emit('action', { type: Math.random() < 0.5 ? 'tackle' : 'struggle' });
    s.emit('action', { type: 'use', slot: 0 });
  }
}, 250);
// Emotes: llegan a quien ve al jugador (su propio grupo siempre); los inválidos se ignoran
const emoteBack = new Promise((res) => { const h = (e) => { if (e.emote) { a.off('game:event', h); res(e.emote); } }; a.on('game:event', h); });
a.emit('action', { type: 'emote', id: 99 });
a.emit('action', { type: 'emote', id: 4 });
const em = await Promise.race([emoteBack, new Promise((res) => setTimeout(() => res(null), 3000))]);
if (!em || em.e !== 4 || em.id !== ga.you) fail(`el emote no llegó como se esperaba: ${JSON.stringify(em)}`);
ok('emote enviado y recibido por el propio equipo');

// Entradas basura no deben romper el servidor
a.emit('input', { mx: 'NaN', my: null }); a.emit('action', { type: 'use', slot: 99 }); a.emit('action', null);

// A mitad de partida, B se desconecta: un bot debe tomar su lugar
setTimeout(() => b.disconnect(), 3000);
const roster = await once(a, 'game:roster', 8000);
if (!roster.find((p) => p.id === gb.you)?.isBot) fail('el jugador desconectado no fue reemplazado por un bot');
ok('desconexión manejada: un bot reemplazó a Beto');

// Beto vuelve con la misma clave: recupera su lugar en la partida
const rosterBack = once(a, 'game:roster');
const b2 = io(url, { auth: { key: BETO_KEY, player: BETO_PLAYER } });
const [sess, resumed] = await Promise.all([once(b2, 'session'), once(b2, 'game:start')]);
if (!sess.resumed || sess.id !== gb.you || resumed.you !== gb.you) fail('Beto no volvió a su mismo lugar');
const rosterAfter = await rosterBack;
const beto = rosterAfter.find((p) => p.id === gb.you);
if (!beto || beto.isBot || beto.name !== 'Beto') fail(`tras reconectar Beto debería volver a ser humano: ${JSON.stringify(beto)}`);
const resumedState = await once(b2, 'game:state');
if (!resumedState.me) fail('Beto no recibe el estado de la partida tras reconectar');
ok('reconexión: Beto volvió a su lugar en la partida y recibe el estado');

const end = await once(a, 'game:end', 30000);
clearInterval(wander);
ok(`partida terminada · ganador: ${end.winner} · ${end.reason}`);
ok(`snapshots recibidos: ${states} · eventos: ${events} (con sonido: ${sfxTags})`);
if (!sfxTags) fail('los eventos no traen etiqueta de sonido');
if (states < 60) fail('muy pocos snapshots');

const back = await once(a, 'room:update', 15000);
if (back.state !== 'lobby') fail('la sala no volvió al lobby');
if (back.next.level !== 'bosque') fail(`tras la pradera debería tocar el bosque, no ${back.next.level}`);
ok('la rotación avanzó: siguiente nivel → bosque');
if (!back.members.some((m) => m.id === gb.you && !m.isBot)) fail('Beto debería seguir en la sala tras reconectar');
ok(`la sala volvió al lobby con ${back.members.length} miembros (Ana, Beto y bots)`);

// Ranking global: la partida tuvo 2 personas, así que cuenta para ambas
await new Promise((res) => setTimeout(res, 300));
a.emit('ranking:get', { period: 'day' });
const rk = await once(a, 'ranking');
const anaRow = rk.rows.find((x) => x.name === 'Ana'), betoRow = rk.rows.find((x) => x.name === 'Beto');
if (!anaRow || !betoRow) fail(`Ana y Beto deberían estar en el ranking del día: ${JSON.stringify(rk.rows)}`);
if (!anaRow.you || betoRow.you) fail('el ranking debería marcar solo a quien pregunta');
if (rk.rows.some((x) => /bot/i.test(x.name))) fail('los bots no deben aparecer en el ranking');
ok(`ranking del día: ${rk.rows.map((x) => `${x.name} ${x.pts}`).join(', ')}`);

// Métricas agregadas
const metrics = await (await fetch(`${url}/metrics`)).json();
if (metrics.matchesFinished < 1 || metrics.rankedMatches !== 1 || metrics.reconnects !== 1 || metrics.quickPlays !== 2) fail(`métricas inesperadas: ${JSON.stringify(metrics)}`);
ok(`métricas: ${metrics.matchesFinished} partida(s), duración media ${metrics.avgMatchSeconds} s, ${metrics.reconnects} reconexión(es), pico de ${metrics.peakConnections} conexiones`);

// Modo tormenta (todos los niveles): viento que empuja, rayos que avisan y aturden
{
  const { Game } = await import('../server/game.js');
  const { STORM, TILE, T } = await import('../shared/constants.js');
  const parts = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, name: `Bot ${i}`, isBot: true, custom: {} }));
  const { LEVEL_IDS } = await import('../shared/levels.js');
  for (const level of LEVEL_IDS) {
    if (!new Game(parts, { duration: 120, escapesToWin: 0, level, season: 'verano' }).snapshotGroup('red').storm) fail(`${level} debería tener tormentas`);
  }
  const g = new Game(parts, { duration: 300, escapesToWin: 0, level: 'laberinto', season: 'verano' });
  const seen = new Set();
  // Nadie puede capturar al Objetivo: así la partida no termina antes de que llegue la tormenta
  g.target.fx.immune = Infinity;
  while (g.storm.state !== 'active' && g.now < 120 && !g.result) { g.tick(1 / 30); seen.add(g.storm.state); }
  if (!seen.has('warning') || g.storm.state !== 'active') fail(`la tormenta no llegó con aviso (${[...seen]})`);
  if (Math.hypot(g.storm.wind.x, g.storm.wind.y) < STORM.wind * 0.99) fail('la tormenta debería traer viento');
  // Un jugador quieto (sin bot que lo mueva) se desplaza con el viento
  const p = [...g.players.values()].find((q) => q.role === 'hunter' && !q.carrying);
  // en una casilla abierta (sin muros alrededor) para que nada lo frene
  // (basta con 1 casilla libre alrededor: deja ~36 px de margen y el viento lo mueve ~19 px)
  const open = g.map.floorCells.find(([cx, cy]) => [-1, 0, 1].every((dy) => [-1, 0, 1].every((dx) => g.map.tiles[cy + dy]?.[cx + dx] !== T.WALL)));
  if (!open) fail('el laberinto no tiene ninguna casilla abierta');
  p.x = (open[0] + 0.5) * TILE; p.y = (open[1] + 0.5) * TILE;
  const before = { x: p.x, y: p.y };
  p.isBot = false; p.input = { mx: 0, my: 0 }; p.fx.stun = 0; p.fx.root = 0;
  for (let i = 0; i < 15; i++) g.movePlayers(1 / 30);
  const drift = Math.hypot(p.x - before.x, p.y - before.y);
  if (drift < STORM.wind * 0.5 * 0.8) fail(`el viento debería mover a un jugador quieto (se movió ${drift.toFixed(1)} px)`);
  // Rayo justo encima de un jugador fuera de los fuertes: queda aturdido al caer
  const v = [...g.players.values()].find((q) => !q.carriedBy && ![T.FORT_RED, T.FORT_BLUE].includes(g.map.tiles[Math.floor(q.y / TILE)][Math.floor(q.x / TILE)]));
  v.fx.shield = 0; v.fx.stun = 0;
  g.storm.bolts.push({ id: 99999, x: v.x, y: v.y, at: g.now + 0.05 });
  const snap = g.snapshotGroup('target').storm;
  if (!snap.bolts.some((b) => b.id === 99999)) fail('las marcas de rayo deberían verlas todos');
  for (let i = 0; i < 4; i++) g.tick(1 / 30);
  if (!(v.fx.stun > g.now)) fail('un rayo debería aturdir a quien está en su marca');
  if (!g.snapshotGroup('red').storm.strikes.some((s) => s.id === 99999)) fail('el rayo caído debería ir en el snapshot');
  ok(`tormenta en el laberinto: aviso → tormenta a los ${g.now.toFixed(0)} s, el viento movió ${drift.toFixed(0)} px a un jugador quieto, el rayo aturdió a ${v.name}; los ${LEVEL_IDS.length} niveles tienen tormentas`);
}

a.close(); b2.close(); cleanup();
console.log('\nTodas las pruebas pasaron.');
process.exit(0);
