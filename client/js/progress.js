// Progresión guardada en este navegador: estadísticas, experiencia y nivel, logros y retos diarios.
import { LEVEL_IDS } from '/shared/levels.js';

const KEY = 'ato-progress';
const OLD_STATS_KEY = 'ato-stats'; // versión anterior: solo estadísticas
const STAT_KEYS = ['games', 'wins', 'asTarget', 'targetWins', 'captures', 'tackles', 'items', 'escapes'];
const CHALLENGE_XP = 50;
const DAILY_COUNT = 3;

export const ACHIEVEMENTS = [
  { id: 'first', icon: '🎮', name: 'Primera partida', desc: 'Juega una partida.', test: (s) => s.games >= 1 },
  { id: 'win1', icon: '🏆', name: 'Primera victoria', desc: 'Gana una partida.', test: (s) => s.wins >= 1 },
  { id: 'sheep1', icon: '🐑', name: 'Oveja escurridiza', desc: 'Gana siendo la oveja.', test: (s) => s.targetWins >= 1 },
  { id: 'cap10', icon: '🎯', name: 'Cazador', desc: 'Captura a la oveja 10 veces.', test: (s) => s.captures >= 10 },
  { id: 'tackle25', icon: '💥', name: 'Defensa férrea', desc: 'Haz 25 placajes.', test: (s) => s.tackles >= 25 },
  { id: 'escape10', icon: '💪', name: 'Escapista', desc: 'Escápate 10 veces siendo la oveja.', test: (s) => s.escapes >= 10 },
  { id: 'items50', icon: '🎒', name: 'Coleccionista', desc: 'Usa 50 objetos.', test: (s) => s.items >= 50 },
  { id: 'levels', icon: '🗺️', name: 'Trotamundos', desc: `Juega en los ${LEVEL_IDS.length} niveles.`, test: (s) => s.levelsPlayed >= LEVEL_IDS.length },
  { id: 'games25', icon: '📅', name: 'Habitual', desc: 'Juega 25 partidas.', test: (s) => s.games >= 25 },
  { id: 'wins10', icon: '🥇', name: 'Veterano', desc: 'Gana 10 partidas.', test: (s) => s.wins >= 10 },
  { id: 'sheep5', icon: '👑', name: 'Inatrapable', desc: 'Gana 5 veces siendo la oveja.', test: (s) => s.targetWins >= 5 },
  { id: 'cap50', icon: '🪢', name: 'Pastor experto', desc: 'Captura a la oveja 50 veces.', test: (s) => s.captures >= 50 },
];

// Cada día se eligen 3 de esta lista (los mismos para todos ese día)
const CHALLENGES = {
  play3:    { text: 'Juega 3 partidas', stat: 'games', goal: 3 },
  win2:     { text: 'Gana 2 partidas', stat: 'wins', goal: 2 },
  cap3:     { text: 'Captura a la oveja 3 veces', stat: 'captures', goal: 3 },
  tackle6:  { text: 'Haz 6 placajes', stat: 'tackles', goal: 6 },
  items6:   { text: 'Usa 6 objetos', stat: 'items', goal: 6 },
  escape2:  { text: 'Escápate 2 veces siendo la oveja', stat: 'escapes', goal: 2 },
  sheepwin: { text: 'Gana una partida siendo la oveja', stat: 'targetWins', goal: 1 },
};

const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function load() {
  const d = read(KEY) || {};
  const rawStats = d.stats || read(OLD_STATS_KEY) || {};
  return {
    stats: Object.fromEntries(STAT_KEYS.map((k) => [k, num(rawStats[k])])),
    xp: num(d.xp),
    levels: Array.isArray(d.levels) ? d.levels.filter((l) => LEVEL_IDS.includes(l)) : [],
    achievements: Array.isArray(d.achievements) ? d.achievements.filter((id) => ACHIEVEMENTS.some((a) => a.id === id)) : [],
    daily: d.daily && typeof d.daily === 'object' ? d.daily : null,
  };
}

// Renueva los retos si cambió el día. Devuelve true si hubo cambios.
function ensureDaily(d) {
  const day = today();
  if (d.daily?.day === day && Array.isArray(d.daily.ids) && d.daily.ids.every((id) => CHALLENGES[id])) return false;
  // Orden pseudoaleatorio a partir de la fecha
  let h = 0;
  for (const c of day) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const ids = Object.keys(CHALLENGES).map((id, i) => [id, ((h ^ (i * 2654435761)) >>> 0) % 1000]).sort((a, b) => a[1] - b[1]).slice(0, DAILY_COUNT).map(([id]) => id);
  d.daily = { day, ids, base: { ...d.stats }, done: [] };
  return true;
}

// Experiencia necesaria para pasar del nivel n al n + 1
const levelCost = (n) => 100 + (n - 1) * 50;

export function levelInfo(xp) {
  let level = 1, rest = xp;
  while (rest >= levelCost(level)) { rest -= levelCost(level); level++; }
  return { level, into: rest, need: levelCost(level) };
}

function challengeList(d) {
  return d.daily.ids.map((id) => {
    const c = CHALLENGES[id];
    const progress = Math.min(c.goal, d.stats[c.stat] - num(d.daily.base?.[c.stat]));
    return { id, ...c, progress, done: d.daily.done.includes(id) };
  });
}

export function getProgress() {
  const d = load();
  if (ensureDaily(d)) write(KEY, d);
  return {
    stats: d.stats, xp: d.xp, ...levelInfo(d.xp),
    achievements: ACHIEVEMENTS.map((a) => ({ ...a, unlocked: d.achievements.includes(a.id) })),
    challenges: challengeList(d), challengeXp: CHALLENGE_XP,
  };
}

export const playerLevel = () => levelInfo(load().xp).level;

// Suma una partida terminada. Devuelve el resumen para la pantalla de resultados (o null).
export function recordMatch(result, you, levelId) {
  const me = result.stats.find((p) => p.id === you);
  if (!me || result.winner === 'none') return null;
  const d = load();
  ensureDaily(d);
  const before = levelInfo(d.xp).level;
  const isTarget = me.role === 'target';
  const won = result.winner === 'target' ? isTarget : result.winner === me.team;

  const st = d.stats;
  st.games++; if (won) st.wins++;
  if (isTarget) { st.asTarget++; if (won) st.targetWins++; }
  for (const k of ['captures', 'tackles', 'items', 'escapes']) st[k] += num(me[k]);
  if (LEVEL_IDS.includes(levelId) && !d.levels.includes(levelId)) d.levels.push(levelId);

  let xp = 20 + (won ? 30 : 0) + (won && isTarget ? 20 : 0) + num(me.captures) * 10 + num(me.tackles) * 4 + num(me.escapes) * 12 + num(me.items) * 2;
  const matchXp = xp;
  const challenges = [];
  for (const c of challengeList(d)) {
    if (c.done || c.progress < c.goal) continue;
    d.daily.done.push(c.id);
    xp += CHALLENGE_XP;
    challenges.push(c);
  }
  d.xp += xp;
  const ctx = { ...st, levelsPlayed: d.levels.length };
  const achievements = ACHIEVEMENTS.filter((a) => !d.achievements.includes(a.id) && a.test(ctx));
  d.achievements.push(...achievements.map((a) => a.id));
  write(KEY, d);

  const after = levelInfo(d.xp);
  return { matchXp, xp, ...after, levelUp: after.level > before, challenges, achievements };
}
