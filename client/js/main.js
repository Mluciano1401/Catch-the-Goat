import { GameClient } from './game.js';
import { audio, mountAudioControls } from './audio.js';
import { getProgress, recordMatch, playerLevel } from './progress.js';
import { MIN_PLAYERS, MAX_PLAYERS, sanitizeCustom, randomCustom, SHEEP_KEYS } from '/shared/constants.js';
import { LEVELS, LEVEL_IDS, LEVEL_MODES, SEASONS, EVENTS, STORM_DESC, seasonForDate, eventForDate } from '/shared/levels.js';

/* global io */
// Clave de sesión por pestaña (sobrevive a recargas): si se corta la conexión en plena
// partida, el servidor la usa para devolverte a tu lugar
// Clave aleatoria guardada en el almacenamiento indicado (se crea la primera vez)
function storedKey(storage, name) {
  let k = null;
  try { k = window[storage].getItem(name); } catch { /* sin almacenamiento */ }
  if (!k || !/^[\w-]{16,64}$/.test(k)) {
    k = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try { window[storage].setItem(name, k); } catch { /* sin almacenamiento */ }
  }
  return k;
}
const sessionKey = storedKey('sessionStorage', 'ato-session');
// Clave permanente del jugador para el ranking global (no hay cuentas; es secreta y no se comparte)
const playerKey = storedKey('localStorage', 'ato-player');
// WebSocket desde el principio (sin pasar por long-polling); si una red lo bloquea, se usa polling
const socket = io({ auth: { key: sessionKey, player: playerKey }, transports: ['websocket', 'polling'], tryAllTransports: true });
const $ = (s) => document.querySelector(s);
let lobby = null;
let game = null;
let myId = null; // id de jugador que asigna el servidor (se conserva al reconectar)

// ---------- utilidades de UI ----------
function show(name) {
  for (const el of document.querySelectorAll('.screen')) el.classList.toggle('active', el.id === `screen-${name}`);
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
};

// ---------- enlace de invitación (?sala=CODIGO) ----------
let linkCode = (() => {
  const c = new URLSearchParams(location.search).get('sala');
  return c && /^[A-Z0-9]{6}$/i.test(c) ? c.toUpperCase() : null;
})();
const roomLink = (code) => { const u = new URL(location.href); u.search = ''; u.hash = ''; u.searchParams.set('sala', code); return u.href; };
// La barra de direcciones refleja la sala actual: recargar la página vuelve a entrar
function setRoomUrl(code) {
  const u = new URL(location.href);
  if (code) u.searchParams.set('sala', code); else u.searchParams.delete('sala');
  if (u.href !== location.href) history.replaceState(null, '', u);
}

// ---------- pantalla de inicio ----------
const onStart = () => $('#screen-start').classList.contains('active');
{
  const se = SEASONS[seasonForDate()], ev = eventForDate();
  $('#start-season').textContent = `Temporada actual: ${se.icon} ${se.name}${ev ? ` · ${EVENTS[ev].icon} ${EVENTS[ev].name}` : ''}`;
}
const themeNow = () => eventForDate() || seasonForDate();
function leaveStart() {
  const st = $('#screen-start');
  if (!onStart() || st.classList.contains('leaving')) return;
  // El primer gesto del usuario habilita el audio
  audio.unlock(); audio.sfx('start'); audio.setMood('menu', themeNow());
  st.classList.add('leaving');
  setTimeout(() => {
    st.classList.remove('leaving'); show('menu'); $('#in-name').focus();
    if (linkCode && !lobby && !game && !starting) socket.emit('room:join', { code: linkCode, name: playerName(), custom, level: playerLevel() });
    linkCode = null;
  }, 420);
}
$('#screen-start').addEventListener('click', leaveStart);
// Si se vuelve directo a una partida (reconexión), el audio se activa con el primer toque o tecla
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => audio.unlock(), { once: true, capture: true });
window.addEventListener('keydown', (e) => { if (onStart() && !e.repeat) { e.preventDefault(); leaveStart(); } });

// ---------- audio ----------
const dock = document.createElement('div'); dock.id = 'audio-dock'; document.body.appendChild(dock);
mountAudioControls(dock);
mountAudioControls($('#screen-game .corner-btns'));
document.addEventListener('click', (e) => { if (e.target.closest('.btn, .chip, .swatch, .tabs button, .seg button')) { audio.unlock(); audio.sfx('click'); } }, true);
window.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyM' || e.repeat || onStart()) return;
  if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  audio.unlock(); audio.toggleMute();
});

// ---------- menú ----------
const nameInput = $('#in-name');
nameInput.value = store.get('ato-name') || '';
const playerName = () => { const n = nameInput.value.trim(); store.set('ato-name', n); return n || 'Jugador'; };

// Personalización (se guarda en el navegador y se envía al servidor)
let custom;
try { custom = sanitizeCustom(JSON.parse(store.get('ato-custom'))); } catch { custom = null; }
if (!store.get('ato-custom')) custom = randomCustom();
store.set('ato-custom', JSON.stringify(custom));
let customizer = null;
async function ensureCustomizer() {
  if (customizer || !webgl) return;
  try {
    const { Customizer } = await import('./customize.js');
    customizer = new Customizer({
      root: $('#customizer'), canvas: $('#preview-canvas'),
      getCustom: () => custom,
      onChange: (c) => {
        const changedSheep = SHEEP_KEYS.some((k) => c[k] !== custom[k]);
        custom = sanitizeCustom(c);
        if (changedSheep) audio.sfx('baa', { pitch: custom.sheepType === 'carnero' ? 0.75 : 1.15, vol: 0.7 });
        store.set('ato-custom', JSON.stringify(custom));
        customizer.refresh();
        socket.emit('room:customize', custom);
      },
    });
  } catch (e) {
    console.error(e);
    $('#preview-canvas').style.display = 'none';
  }
}

// Vista 3D o 2D
const webgl = (() => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } })();
let view = webgl ? (store.get('ato-view') || '3d') : '2d';
function renderViewToggle() {
  for (const b of document.querySelectorAll('#view-toggle button')) {
    b.classList.toggle('on', b.dataset.view === view);
    if (b.dataset.view === '3d' && !webgl) { b.disabled = true; b.title = 'Tu navegador no soporta WebGL'; }
  }
}
for (const b of document.querySelectorAll('#view-toggle button')) {
  b.onclick = () => { if (b.disabled) return; view = b.dataset.view; store.set('ato-view', view); renderViewToggle(); };
}
renderViewToggle();

$('#btn-quick').onclick = () => socket.emit('room:quick', { name: playerName(), custom, level: playerLevel() });
// Sala privada propia (para invitar con el código o el enlace); el anfitrión puede hacerla pública desde la sala
$('#btn-create').onclick = () => socket.emit('room:create', { name: playerName(), custom, level: playerLevel() });
if (linkCode) $('#in-code').value = linkCode;
$('#in-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('#btn-join').onclick = () => {
  const code = $('#in-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) return toast('El código tiene 6 letras o números.');
  socket.emit('room:join', { code, name: playerName(), custom, level: playerLevel() });
};
$('#in-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });
$('#btn-refresh').onclick = () => socket.emit('rooms:list');

function renderRooms(list) {
  const ul = $('#room-list');
  if (!list.length) { ul.innerHTML = '<li class="empty">No hay salas todavía. Pulsa ⚡ Jugar ya para abrir una.</li>'; return; }
  ul.innerHTML = list.map((r) => `
    <li>
      <div><b>Sala de ${esc(r.host)}</b><br /><small>${r.count}/${r.max} jugadores</small></div>
      ${r.state === 'lobby'
        ? `<button class="btn small" data-code="${esc(r.code)}">Unirse</button>`
        : '<span class="tag live">En partida</span>'}
    </li>`).join('');
  for (const b of ul.querySelectorAll('button[data-code]')) {
    b.onclick = () => socket.emit('room:join', { code: b.dataset.code, name: playerName(), custom, level: playerLevel() });
  }
}

// ---------- sala ----------
$('#btn-leave').onclick = () => socket.emit('room:leave');
$('#btn-copy').onclick = async () => {
  const link = roomLink(lobby.code);
  try { await navigator.clipboard.writeText(link); toast('Enlace copiado. Compártelo para invitar.'); } catch { toast(`Enlace: ${link}`); }
};
$('#btn-add-bot').onclick = () => socket.emit('room:addBot');
$('#btn-remove-bot').onclick = () => socket.emit('room:removeBot');
$('#btn-start').onclick = () => socket.emit('room:start');
const sendSettings = () => socket.emit('room:settings', {
  duration: Number($('#sel-duration').value), escapesToWin: Number($('#sel-escapes').value),
  level: $('#sel-level').value, visibility: $('#sel-visibility').value,
});
for (const id of ['#sel-duration', '#sel-escapes', '#sel-level', '#sel-visibility']) $(id).onchange = sendSettings;
$('#sel-level').innerHTML =
  Object.entries(LEVEL_MODES).map(([v, n]) => `<option value="${v}">${v === 'rotacion' ? '🔁' : '🎲'} ${n}</option>`).join('') +
  LEVEL_IDS.map((id) => `<option value="${id}">${LEVELS[id].icon} Nivel ${LEVELS[id].order}: ${LEVELS[id].name}</option>`).join('');

// La temporada no se configura: es la del calendario y se muestra aquí
function renderNextMatch() {
  const n = lobby.next; if (!n) return;
  const L = LEVELS[n.level], S = SEASONS[n.season], E = n.event ? EVENTS[n.event] : null;
  $('#next-match').innerHTML = `
    <span class="big">${L.icon}</span>
    <b>Próxima partida: ${L.name}</b>
    <span><span class="badge">${S.icon} ${S.name}</span>${E ? `<span class="badge event">${E.icon} ${E.name}</span>` : ''}${lobby.settings.level === 'rotacion' ? `<span class="badge">Nivel ${L.order} de ${LEVEL_IDS.length}</span>` : ''}</span>
    <p>${L.desc} <b>${L.mechanic}</b><br />${S.mechanic}${E ? `<br />${E.desc}` : ''}<br />⛈️ ${STORM_DESC}</p>`;
}

// Versión de solo lectura de las reglas para los invitados: el mismo texto que la opción elegida
function renderRulesInfo() {
  const rows = [
    ['Tipo de partida', '#sel-visibility'], ['Duración', '#sel-duration'], ['Nivel', '#sel-level'],
    ['El Objetivo gana si escapa', '#sel-escapes'],
  ];
  $('#rules-info').innerHTML = rows.map(([label, sel]) =>
    `<div><dt>${label}</dt><dd>${esc($(sel).selectedOptions[0]?.textContent || '—')}</dd></div>`).join('');
}

function renderLobby() {
  const isHost = lobby.hostId === myId;
  document.body.classList.toggle('is-host', isHost);
  // Solo las salas privadas tienen código; las públicas se encuentran en «Salas abiertas»
  const priv = lobby.settings.visibility === 'private';
  const hostName = lobby.members.find((m) => m.id === lobby.hostId)?.name || '—';
  $('#lobby-visibility').textContent = priv ? '🔒 Privada' : '🌐 Pública';
  $('#lobby-label').textContent = priv ? 'Código de la sala' : 'Aparece en «Salas abiertas»';
  $('#lobby-code').textContent = priv ? lobby.code : `Sala de ${hostName}`;
  $('#lobby-code').classList.toggle('room-title', !priv);
  $('#sel-visibility').value = lobby.settings.visibility;
  $('#lobby-count').textContent = `(${lobby.members.length}/${MAX_PLAYERS})`;
  // El anfitrión puede sacar a cualquiera y ceder el mando a otra persona (antes de empezar)
  const manage = isHost && lobby.state === 'lobby';
  $('#lobby-members').innerHTML = lobby.members.map((m) => `
    <li>
      <span class="avatar" style="background:${m.custom?.wool || '#23304f'}">${m.isBot ? '🤖' : '🙂'}</span>
      <span>${esc(m.name)} ${m.id === myId ? '<span class="me">(tú)</span>' : ''}${m.level ? ` <span class="lvl">Nv ${m.level}</span>` : ''}</span>
      ${m.id === lobby.hostId ? '<span class="crown">♛ Anfitrión</span>' : ''}
      ${manage && m.id !== myId ? `<span class="member-actions">
        ${m.isBot ? '' : `<button class="btn ghost small" data-host="${esc(m.id)}" title="Cederle el mando de la sala">♛ Ceder</button>`}
        <button class="btn ghost small" data-kick="${esc(m.id)}" title="Sacar de la sala">✕</button>
      </span>` : ''}
    </li>`).join('');
  $('#sel-duration').value = String(lobby.settings.duration);
  $('#sel-level').value = lobby.settings.level;
  renderNextMatch();
  $('#sel-escapes').value = String(lobby.settings.escapesToWin);
  renderRulesInfo();
  const enough = lobby.members.length >= MIN_PLAYERS;
  $('#btn-start').disabled = !enough;
  $('#btn-start').textContent = enough ? 'Iniciar partida' : `Faltan ${MIN_PLAYERS - lobby.members.length} jugador(es) — añade bots`;
  $('#wait-host').textContent = lobby.state === 'lobby' ? 'Esperando a que el anfitrión inicie la partida…' : 'Partida en curso…';
}

$('#lobby-members').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-kick], button[data-host]');
  const m = b && lobby?.members.find((x) => x.id === (b.dataset.kick || b.dataset.host));
  if (!m) return;
  if (b.dataset.kick) {
    if (m.isBot || confirm(`¿Sacar a ${m.name} de la sala? No podrá volver a entrar.`)) socket.emit('room:kick', { id: m.id });
  } else if (confirm(`¿Cederle el mando a ${m.name}? Dejarás de ser el anfitrión.`)) {
    socket.emit('room:transferHost', { id: m.id });
  }
});

// ---------- socket ----------
const conn = $('#conn');
socket.on('connect', () => { conn.classList.add('ok'); socket.emit('rooms:list'); });
socket.on('connect_error', (e) => { conn.classList.remove('ok'); conn.textContent = /conexiones/.test(e.message) ? e.message : 'Sin conexión con el servidor. Reintentando…'; });
socket.on('session', ({ id, resumed }) => {
  myId = id;
  // Tras un corte estando en una sala (sin partida), vuelve a entrar con el enlace de la barra de direcciones
  const code = new URLSearchParams(location.search).get('sala');
  if (!resumed && !onStart() && !lobby && !game && code && /^[A-Z0-9]{6}$/i.test(code)) {
    socket.emit('room:join', { code: code.toUpperCase(), name: playerName(), custom, level: playerLevel() });
  }
});
socket.on('disconnect', () => {
  conn.classList.remove('ok'); conn.textContent = 'Conexión perdida. Reintentando…';
  if (game) { game.destroy(); game = null; }
  lobby = null; if (!onStart()) show('menu');
});
socket.on('rooms:list', renderRooms);
socket.on('error:msg', toast);
function backToMenu() {
  setRoomUrl(null);
  if (game) { game.destroy(); game = null; }
  lobby = null; show('menu'); audio.setMood('menu', themeNow()); socket.emit('rooms:list');
}
socket.on('room:left', backToMenu);
socket.on('room:kicked', (msg) => { backToMenu(); toast(msg); });
socket.on('room:update', (data) => {
  // Aviso al recibir el mando (porque te lo cedieron o porque el anfitrión se fue)
  if (lobby && lobby.code === data.code && lobby.hostId !== myId && data.hostId === myId) toast('♛ Ahora eres el anfitrión de la sala.');
  lobby = data;
  setRoomUrl(data.code);
  if (game && data.state === 'lobby') { game.destroy(); game = null; }
  if (!game && !starting) {
    show('lobby'); renderLobby(); ensureCustomizer();
    audio.setMood('menu', data.next ? (data.next.event || data.next.season) : themeNow());
  }
});
let starting = false;
socket.on('game:start', async (data) => {
  if (game) { game.destroy(); game = null; }
  starting = true;
  notifyIfHidden('🐑 ¡Empezó la partida!');
  show('game');
  audio.setMood('intro', data.map.event || data.map.season);
  let Client = GameClient;
  if (view === '3d') {
    try { Client = (await import('./game3d.js')).GameClient3D; } catch (e) { console.error(e); toast('No se pudo cargar la vista 3D; usando 2D.'); }
  }
  // Consejos en pantalla durante las primeras partidas
  const opts = { socket, start: data, root: $('#screen-game'), onExit: () => socket.emit('room:leave'), tips: getProgress().stats.games < 3 };
  try { game = new Client(opts); } catch (e) { console.error(e); game = new GameClient(opts); }
  starting = false;
  for (const s of pending.splice(0)) game.onState(s);
});
// Snapshots que llegan mientras se carga el módulo 3D
const pending = [];
socket.on('game:state', (s) => { if (game) game.onState(s); else if ($('#screen-game').classList.contains('active')) { pending.push(s); if (pending.length > 30) pending.shift(); } });
socket.on('game:event', (e) => game?.onEvent(e));
socket.on('game:roster', (r) => game?.onRoster(r));
socket.on('game:end', (r) => {
  if (!game) return;
  const sum = recordMatch(r, game.you, game.map.level);
  game.onEnd(r);
  if (sum) $('#end-overlay .back')?.insertAdjacentHTML('beforebegin', progressSummary(sum));
  renderProgress();
  setTimeout(requestRanking, 3000); // el servidor guarda los puntos al terminar la partida
});

// ---------- aviso en la pestaña ----------
// Si la partida empieza mientras miras otra pestaña, el título parpadea hasta que vuelvas
const baseTitle = document.title;
let titleTimer = null;
function notifyIfHidden(msg) {
  if (!document.hidden || titleTimer) return;
  let on = false;
  titleTimer = setInterval(() => { on = !on; document.title = on ? msg : baseTitle; }, 900);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !titleTimer) return;
  clearInterval(titleTimer); titleTimer = null;
  document.title = baseTitle;
});

// ---------- ranking global ----------
let rankPeriod = 'day';
const RANK_EMPTY = { day: 'Nadie ha sumado puntos hoy.', week: 'Nadie ha sumado puntos esta semana.', all: 'Todavía no hay puntos.' };
for (const b of document.querySelectorAll('#rank-tabs button')) {
  b.onclick = () => { rankPeriod = b.dataset.period; requestRanking(); };
}
function requestRanking() {
  for (const b of document.querySelectorAll('#rank-tabs button')) b.classList.toggle('on', b.dataset.period === rankPeriod);
  socket.emit('ranking:get', { period: rankPeriod });
}
socket.on('ranking', (r) => {
  if (r.period !== rankPeriod) return;
  const row = (x) => `<li class="${x.you ? 'you' : ''}"><span class="pos">${x.rank <= 3 ? ['🥇', '🥈', '🥉'][x.rank - 1] : x.rank}</span><span class="nm">${esc(x.name)}${x.you ? ' (tú)' : ''}</span><b>${x.pts}</b></li>`;
  let html = r.rows.length ? r.rows.map(row).join('') : `<li class="empty">${RANK_EMPTY[r.period]}</li>`;
  if (r.you && !r.rows.some((x) => x.you)) html += `<li class="sep">…</li>${row(r.you)}`;
  $('#rank-list').innerHTML = html;
});
socket.on('connect', requestRanking);
$('#btn-rank-refresh').onclick = requestRanking;

// ---------- progreso (se guarda en este navegador) ----------
function renderProgress() {
  const pr = getProgress();
  const st = pr.stats;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  $('#progress-level').innerHTML = `<b>Nivel ${pr.level}</b><div class="xpbar"><span style="width:${(pr.into / pr.need) * 100}%"></span></div><small>${pr.into} / ${pr.need} XP</small>`;
  $('#daily-list').innerHTML = pr.challenges.map((c) => `
    <li class="${c.done ? 'done' : ''}"><span>${c.done ? '✅' : '🎯'} ${esc(c.text)}</span><small>${c.done ? `+${pr.challengeXp} XP` : `${c.progress}/${c.goal}`}</small></li>`).join('');
  const cells = st.games ? [
    ['Partidas', st.games], ['Victorias', `${st.wins} (${pct(st.wins, st.games)})`],
    ['Como oveja', `${st.asTarget} · ganadas ${st.targetWins}`], ['Capturas', st.captures],
    ['Placajes', st.tackles], ['Escapes', st.escapes], ['Objetos usados', st.items],
  ] : [];
  $('#stats-grid').innerHTML = cells.map(([k, v]) => `<div><b>${v}</b><small>${k}</small></div>`).join('');
  const got = pr.achievements.filter((a) => a.unlocked).length;
  $('#ach-count').textContent = `${got}/${pr.achievements.length}`;
  $('#ach-grid').innerHTML = pr.achievements.map((a) => `
    <div class="ach ${a.unlocked ? 'on' : ''}" title="${esc(a.desc)}"><span>${a.icon}</span><small>${esc(a.name)}</small></div>`).join('');
}
renderProgress();

// Resumen de experiencia, retos y logros bajo la tabla de resultados
function progressSummary(sum) {
  const parts = [`<b>+${sum.xp} XP</b>${sum.xp > sum.matchXp ? ` <small>(${sum.matchXp} de la partida + retos)</small>` : ''}`];
  parts.push(sum.levelUp ? `<b class="gold">⬆ ¡Subiste al nivel ${sum.level}!</b>` : `Nivel ${sum.level} · ${sum.into}/${sum.need} XP`);
  for (const c of sum.challenges) parts.push(`✅ Reto cumplido: ${esc(c.text)}`);
  for (const a of sum.achievements) parts.push(`${a.icon} Logro: <b>${esc(a.name)}</b>`);
  return `<div class="end-progress">${parts.map((x) => `<span>${x}</span>`).join('')}</div>`;
}
