// Ranking global: puntos de cada jugador por día, por semana y desde siempre.
// No hay cuentas: a cada jugador lo identifica una clave secreta que guarda su navegador.
// Se guarda en un archivo JSON (RANKING_FILE) para sobrevivir a los reinicios del servidor.
import fs from 'node:fs';
import path from 'node:path';

export const POINTS = { play: 1, win: 10, capture: 3, escape: 3, tackle: 1 };
// Solo cuentan las partidas con al menos esta cantidad de personas distintas (no se puede
// subir en el ranking jugando solo contra bots)
export const MIN_HUMANS = 2;
export const PERIODS = ['day', 'week', 'all'];
const TOP = 20;

const dayKey = (d) => d.toISOString().slice(0, 10); // en UTC, igual para todos
function weekKey(d) {
  // Semana ISO: la semana del jueves más cercano
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const week = Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export class Ranking {
  constructor(file = process.env.RANKING_FILE || path.join(process.cwd(), 'data', 'ranking.json')) {
    this.file = file;
    this.players = new Map(); // clave -> { name, total, games, wins, day: { key, pts }, week: { key, pts } }
    this.load();
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [k, v] of Object.entries(data.players || {})) this.players.set(k, v);
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`No se pudo leer el ranking (${this.file}):`, e.message);
    }
  }

  // Escribe a un archivo temporal y lo renombra, para no dejar un JSON a medias si el proceso se corta
  save() {
    clearTimeout(this.timer); this.timer = null;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ players: Object.fromEntries(this.players) }));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error(`No se pudo guardar el ranking (${this.file}):`, e.message);
    }
  }

  saveSoon() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.save(), 2000);
    this.timer.unref?.();
  }

  // results: [{ key, name, won, captures, escapes, tackles }], una entrada por persona
  record(results, now = new Date()) {
    const day = dayKey(now), week = weekKey(now);
    for (const r of results) {
      const pts = POINTS.play + (r.won ? POINTS.win : 0) + r.captures * POINTS.capture + r.escapes * POINTS.escape + r.tackles * POINTS.tackle;
      const e = this.players.get(r.key) || { name: r.name, total: 0, games: 0, wins: 0, day: { key: day, pts: 0 }, week: { key: week, pts: 0 } };
      e.name = r.name;
      e.total += pts; e.games++; if (r.won) e.wins++;
      if (e.day.key !== day) e.day = { key: day, pts: 0 };
      if (e.week.key !== week) e.week = { key: week, pts: 0 };
      e.day.pts += pts; e.week.pts += pts;
      this.players.set(r.key, e);
    }
    this.saveSoon();
  }

  // Los mejores del período y la posición de quien pregunta (por su clave)
  top(period, key, now = new Date()) {
    if (!PERIODS.includes(period)) period = 'day';
    const cur = period === 'day' ? dayKey(now) : period === 'week' ? weekKey(now) : null;
    const score = (e) => (period === 'all' ? e.total : e[period]?.key === cur ? e[period].pts : 0);
    const list = [...this.players.entries()]
      .map(([k, e]) => ({ k, name: e.name, pts: score(e) }))
      .filter((x) => x.pts > 0)
      .sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name));
    const row = (x, i) => ({ rank: i + 1, name: x.name, pts: x.pts, you: !!key && x.k === key });
    const mine = key ? list.findIndex((x) => x.k === key) : -1;
    return { period, rows: list.slice(0, TOP).map(row), you: mine >= 0 ? row(list[mine], mine) : null };
  }
}
