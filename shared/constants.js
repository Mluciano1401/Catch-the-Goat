// Constantes compartidas entre servidor (Node) y cliente (navegador).
// Cambiar valores aquí ajusta el balance del juego en ambos lados.

export const TICK_RATE = 30;            // simulaciones por segundo en el servidor
export const TILE = 32;                 // tamaño de cada celda del mapa en píxeles
export const MAP_W = 62;                // ancho del mapa en celdas (par; con el laberinto, MAP_W/2 - 1 múltiplo de 3)
export const MAP_H = 40;                // alto del mapa en celdas (par)
export const MAX_PLAYERS = 12;
export const MIN_PLAYERS = 3;           // 1 Objetivo + al menos 1 cazador por equipo

export const T = { FLOOR: 0, WALL: 1, BUSH: 2, FORT_RED: 3, FORT_BLUE: 4, WATER: 5, ICE: 6, MUD: 7 };
export const ROLE = { HUNTER: 'hunter', TARGET: 'target' };
export const TEAM_NAMES = { red: 'Rojo', blue: 'Azul', target: 'Objetivo' };

export const PLAYER_RADIUS = 12;
export const SPEED = { hunter: 165, target: 185 };      // px/s
export const CARRY_SPEED_FACTOR = 0.55;                  // quien carga al Objetivo va más lento
export const VIEW_RADIUS = { hunter: 240, target: 320 }; // radio de visión
export const BUSH_REVEAL_DIST = 64;                      // a esta distancia se ve a alguien dentro de un arbusto

export const TACKLE = { range: 46, stun: 1.6, cooldown: 3.0, missCooldown: 0.6 };
export const CAPTURE_RANGE = PLAYER_RADIUS * 2 + 4;
export const RELEASE_IMMUNITY = 2.2;                     // segundos sin poder ser capturado tras liberarse
export const STRUGGLE = { perPress: 0.04, decay: 0.07, minInterval: 0.09, carrierStun: 1.0 };

export const MATCH = {
  intro: 5,              // presentación del rol antes de entrar al escenario (todos congelados)
  countdown: 3,          // cuenta regresiva inicial (todos congelados)
  targetHeadStart: 6,    // ventaja extra del Objetivo; mientras tanto los cazadores solo se mueven dentro de su fuerte
  revealInterval: 30,    // cada cuánto se revela la posición del Objetivo (la primera vez, 30 s después de liberar a los cazadores)
  revealDuration: 3,
  endScreen: 10,         // segundos en la pantalla de resultados antes de volver a la sala
};
// Modo tormenta (en todos los niveles): cada cierto tiempo llega una tormenta con
// lluvia (menos visión), viento que empuja a todos y rayos. Cada rayo marca antes dónde caerá.
export const STORM = {
  firstAfter: [15, 25],   // s desde que salen los cazadores hasta la primera tormenta
  calm: [28, 40],         // s de calma entre tormentas
  warn: 5,                // s de aviso antes de que empiece
  duration: 18,           // s que dura cada tormenta
  vision: 0.7,            // la lluvia reduce la visión a este factor
  wind: 38,               // px/s con que empuja el viento
  boltEvery: [1.3, 2.3],  // s entre rayos
  boltWarn: 1.4,          // s que se ve la marca antes de que caiga el rayo
  boltRadius: 52,         // px de alcance del rayo
  boltStun: 1.5,          // s de aturdimiento
};
export const DURATION_OPTIONS = [60, 120, 180, 240, 300];
export const ESCAPE_OPTIONS = [0, 3, 5];                 // 0 = desactivado

export const ITEMS = {
  speed:  { name: 'Botas veloces',    icon: '⚡', duration: 5, factor: 1.55, desc: '+55% de velocidad durante 5 s.' },
  invis:  { name: 'Capa',             icon: '👻', duration: 5, desc: 'Invisible para los rivales durante 5 s (no funciona si estás cargando o siendo cargado).' },
  radar:  { name: 'Radar',            icon: '📡', duration: 5, desc: 'Cazador: revela al Objetivo a tu equipo. Objetivo: revela a todos los cazadores.' },
  trap:   { name: 'Trampa',           icon: '🕸️', root: 2.2, life: 45, radius: 18, desc: 'Deja una trampa oculta que inmoviliza 2.2 s al primer rival que la pise.' },
  smoke:  { name: 'Bomba de humo',    icon: '💨', radius: 110, duration: 6, desc: 'Nube que oculta a quien esté dentro. Si te están cargando, te libera al instante.' },
  ice:    { name: 'Granada de hielo', icon: '❄️', radius: 190, slow: 0.5, duration: 3, desc: 'Ralentiza a la mitad a los rivales cercanos durante 3 s.' },
  shield: { name: 'Escudo',           icon: '🛡️', duration: 4, desc: 'Inmune a placajes, trampas, hielo y captura durante 4 s.' },
};
export const ITEM_WEIGHTS = { speed: 3, invis: 2, radar: 2, trap: 2, smoke: 2, ice: 2, shield: 2 };
export const ITEM_SPAWN = { interval: 7, max: 10, initial: 5, minDistFromPlayers: 120, pickupRange: 20 };
export const INVENTORY_SIZE = 2;

// Emotes rápidos (en lugar de chat libre): teclas 3 a 8 o el botón 😀 del HUD.
// Solo los ve quien puede ver al jugador, así que no delatan a nadie escondido.
export const EMOTES = [
  { icon: '👋', name: 'Hola' }, { icon: '👍', name: '¡Bien!' }, { icon: '😂', name: 'Jaja' },
  { icon: '😡', name: 'Grr' }, { icon: '🐑', name: '¡Beee!' }, { icon: '❗', name: '¡Por aquí!' },
];
export const EMOTE = { cooldown: 1.5, duration: 2.5 };

// Banderas de estado que viajan en cada snapshot (bitmask)
export const F = {
  STUN: 1, SLOW: 2, ROOT: 4, SHIELD: 8, SPEED: 16, INVIS: 32,
  CARRYING: 64, CARRIED: 128, IMMUNE: 256, TACKLE: 512, BUSH: 1024,
};

export const BOT_NAMES = [
  'Bot Ana', 'Bot Luis', 'Bot Carla', 'Bot Pedro', 'Bot Sofía', 'Bot Diego',
  'Bot Rosa', 'Bot Iván', 'Bot Elena', 'Bot Tomás', 'Bot Nina', 'Bot Raúl',
];

// ---------- Personalización de personajes ----------
// El Objetivo se ve como una oveja (o carnero) y los cazadores como cazadores. Cada jugador
// elige el aspecto de ambos; el chaleco del cazador siempre usa el color de su equipo.
// El primer valor de cada opción es el predeterminado. `section` agrupa los controles en el panel.
const N = (o) => o; // ayuda visual: names
export const CUSTOM_OPTIONS = {
  // --- Cazador ---
  body:      { who: 'hunter', section: 'Cuerpo', label: 'Sexo', type: 'choice', values: ['masculino', 'femenino'],
               names: N({ masculino: 'Masculino', femenino: 'Femenino' }) },
  skin:      { who: 'hunter', section: 'Cuerpo', label: 'Piel', type: 'color', values: ['#f1c27d', '#ffdbac', '#e0ac69', '#c68642', '#8d5524', '#5c3a1e'] },
  hair:      { who: 'hunter', section: 'Cuerpo', label: 'Peinado', type: 'choice', values: ['corto', 'largo', 'coleta', 'mono', 'rizado', 'trenzas', 'rapado'],
               names: N({ corto: 'Corto', largo: 'Largo', coleta: 'Coleta', mono: 'Moño', rizado: 'Rizado', trenzas: 'Trenzas', rapado: 'Rapado' }) },
  hairColor: { who: 'hunter', section: 'Cuerpo', label: 'Color de pelo', type: 'color', values: ['#2b1d14', '#5a3a22', '#a0612c', '#d8b25a', '#b8432c', '#c9c9c9', '#3a5bd9', '#d94fa0'] },
  facial:    { who: 'hunter', section: 'Cara', label: 'Rostro', type: 'choice', values: ['ninguno', 'bigote', 'barba', 'pecas', 'mejillas'],
               names: N({ ninguno: 'Nada', bigote: 'Bigote', barba: 'Barba', pecas: 'Pecas', mejillas: 'Rubor' }) },
  expression: { who: 'hunter', section: 'Cara', label: 'Expresión', type: 'choice', values: ['feliz', 'alegre', 'guino', 'sorprendido', 'serio', 'enojado', 'triste'],
               names: N({ feliz: 'Feliz', alegre: 'Muy alegre', guino: 'Guiño', sorprendido: 'Sorprendido', serio: 'Serio', enojado: 'Enojado', triste: 'Triste' }) },
  eyewear:   { who: 'hunter', section: 'Cara', label: 'Gafas', type: 'choice', values: ['ninguno', 'gafas', 'sol', 'parche', 'antifaz'],
               names: N({ ninguno: 'Sin gafas', gafas: 'Gafas', sol: 'Gafas de sol', parche: 'Parche', antifaz: 'Antifaz' }) },
  hat:       { who: 'hunter', section: 'Ropa', label: 'Sombrero', type: 'choice', values: ['safari', 'gorra', 'boina', 'casco', 'vaquero', 'lana', 'bruja', 'santa', 'corona', 'ninguno'],
               names: N({ safari: 'Safari', gorra: 'Gorra', boina: 'Boina', casco: 'Casco', vaquero: 'Vaquero', lana: 'Gorro de lana', bruja: 'Bruja', santa: 'Santa', corona: 'Corona', ninguno: 'Sin sombrero' }) },
  hatColor:  { who: 'hunter', section: 'Ropa', label: 'Color del sombrero', type: 'color', values: ['#8a6d3b', '#3f5f3a', '#1f2937', '#b45309', '#e5e7eb', '#7c3aed', '#be185d'] },
  pants:     { who: 'hunter', section: 'Ropa', label: 'Pantalón', type: 'color', values: ['#3b3b4f', '#5b4636', '#2f3e2f', '#1e3a5f', '#111827', '#7f1d1d', '#a16207'] },
  neck:      { who: 'hunter', section: 'Ropa', label: 'Cuello', type: 'choice', values: ['ninguno', 'bufanda', 'panuelo', 'collar', 'corbata'],
               names: N({ ninguno: 'Nada', bufanda: 'Bufanda', panuelo: 'Pañuelo', collar: 'Collar', corbata: 'Corbata' }) },
  back:      { who: 'hunter', section: 'Equipo', label: 'Espalda', type: 'choice', values: ['ninguno', 'mochila', 'capa', 'alas', 'tanque'],
               names: N({ ninguno: 'Nada', mochila: 'Mochila', capa: 'Capa', alas: 'Alas', tanque: 'Jetpack' }) },
  tool:      { who: 'hunter', section: 'Equipo', label: 'Herramienta', type: 'choice', values: ['red', 'lazo', 'linterna', 'silbato', 'ninguna'],
               names: N({ red: 'Red', lazo: 'Lazo', linterna: 'Linterna', silbato: 'Silbato', ninguna: 'Ninguna' }) },
  accColor:  { who: 'hunter', section: 'Equipo', label: 'Color de accesorios', type: 'color', values: ['#f59e0b', '#ef4444', '#10b981', '#3b82f6', '#a855f7', '#f5f5f4', '#1f2937'] },
  // --- Oveja ---
  sheepType: { who: 'sheep', section: 'Oveja', label: 'Sexo', type: 'choice', values: ['oveja', 'carnero'],
               names: N({ oveja: 'Oveja (hembra)', carnero: 'Carnero (macho, con cuernos)' }) },
  wool:      { who: 'sheep', section: 'Oveja', label: 'Lana', type: 'color', values: ['#f5f3ea', '#d8cfc0', '#3d3a38', '#f4c2d7', '#c9a27e', '#bfe3f2', '#e8d36a'] },
  face:      { who: 'sheep', section: 'Oveja', label: 'Cara', type: 'color', values: ['#a39184', '#2b2b2b', '#efe4d6', '#7a5230'] },
  sheepExpression: { who: 'sheep', section: 'Oveja', label: 'Expresión', type: 'choice', values: ['feliz', 'alegre', 'guino', 'sorprendido', 'serio', 'enojado', 'triste'],
               names: N({ feliz: 'Feliz', alegre: 'Muy alegre', guino: 'Guiño', sorprendido: 'Sorprendido', serio: 'Serio', enojado: 'Enojado', triste: 'Triste' }) },
  sheepHead: { who: 'sheep', section: 'Accesorios', label: 'Cabeza', type: 'choice', values: ['ninguno', 'lazo', 'gorrito', 'corona', 'flor', 'bruja', 'santa', 'vaquero'],
               names: N({ ninguno: 'Nada', lazo: 'Lazo', gorrito: 'Gorrito de fiesta', corona: 'Corona', flor: 'Flor', bruja: 'Bruja', santa: 'Santa', vaquero: 'Vaquero' }) },
  sheepNeck: { who: 'sheep', section: 'Accesorios', label: 'Cuello', type: 'choice', values: ['campana', 'bufanda', 'collar', 'pajarita', 'ninguno'],
               names: N({ campana: 'Campana', bufanda: 'Bufanda', collar: 'Collar de flores', pajarita: 'Pajarita', ninguno: 'Nada' }) },
  sheepEyes: { who: 'sheep', section: 'Accesorios', label: 'Ojos', type: 'choice', values: ['ninguno', 'sol', 'gafas', 'pestanas'],
               names: N({ ninguno: 'Normales', sol: 'Gafas de sol', gafas: 'Gafas', pestanas: 'Pestañas largas' }) },
};
export const HUNTER_KEYS = Object.keys(CUSTOM_OPTIONS).filter((k) => CUSTOM_OPTIONS[k].who === 'hunter');
export const SHEEP_KEYS = Object.keys(CUSTOM_OPTIONS).filter((k) => CUSTOM_OPTIONS[k].who === 'sheep');

export function defaultCustom() {
  return Object.fromEntries(Object.entries(CUSTOM_OPTIONS).map(([k, o]) => [k, o.values[0]]));
}

export function sanitizeCustom(c) {
  const out = defaultCustom();
  if (c && typeof c === 'object') {
    // Compatibilidad con personajes guardados en la versión anterior (un solo accesorio de oveja)
    if (c.sheepAcc && !c.sheepHead && !c.sheepNeck) {
      if (c.sheepAcc === 'lazo') c = { ...c, sheepHead: 'lazo', sheepNeck: 'ninguno' };
      else if (c.sheepAcc === 'gorro') c = { ...c, sheepHead: 'gorrito', sheepNeck: 'ninguno' };
      else if (c.sheepAcc === 'ninguno') c = { ...c, sheepNeck: 'ninguno' };
    }
    for (const [k, o] of Object.entries(CUSTOM_OPTIONS)) if (o.values.includes(c[k])) out[k] = c[k];
  }
  return out;
}

export function randomCustom(rnd = Math.random) {
  const pick = (k) => { const v = CUSTOM_OPTIONS[k].values; return v[Math.floor(rnd() * v.length)]; };
  const c = Object.fromEntries(Object.keys(CUSTOM_OPTIONS).map((k) => [k, pick(k)]));
  // Accesorios llamativos con menos frecuencia para que los bots no parezcan disfrazados
  for (const k of ['eyewear', 'back', 'neck', 'sheepEyes']) if (rnd() < 0.55) c[k] = CUSTOM_OPTIONS[k].values.find((v) => v === 'ninguno') || c[k];
  if (c.body === 'masculino' && rnd() < 0.6) c.hair = ['corto', 'rapado', 'rizado'][Math.floor(rnd() * 3)];
  if (c.body === 'femenino' && rnd() < 0.6) c.hair = ['largo', 'coleta', 'mono', 'trenzas'][Math.floor(rnd() * 4)];
  if (c.body === 'femenino' && (c.facial === 'bigote' || c.facial === 'barba')) c.facial = 'ninguno';
  return c;
}
