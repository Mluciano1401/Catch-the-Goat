// Niveles (escenarios), temporadas y eventos. Lo usan el servidor (reglas y mapas)
// y los clientes (paletas, decoración, textos).

// Tipos de terreno adicionales (los básicos están en constants.js → T)
export const TERRAIN = {
  water: { speed: 0.55, name: 'Agua', desc: 'Nadar es lento.' },
  ice:   { speed: 1.12, name: 'Hielo', desc: 'Resbala: cuesta frenar y girar.' },
  mud:   { speed: 0.7, name: 'Barro', desc: 'Avanzas más lento.' },
};
export const ICE_GRIP = 2.2; // qué tan rápido cambias de dirección sobre hielo (más bajo = más resbaladizo)

export const LEVELS = {
  pradera: {
    order: 1, name: 'Pradera', icon: '🌾',
    desc: 'Campo abierto con muros de piedra y arbustos. El clásico.',
    mechanic: 'Sin trucos de terreno: ideal para empezar.',
    visionMul: 1, itemInterval: 7, wallStyle: 'stone',
  },
  bosque: {
    order: 2, name: 'Bosque Profundo', icon: '🌲',
    desc: 'Árboles por todas partes y mucha maleza. Ideal para esconderse.',
    mechanic: 'La copa de los árboles reduce la visión un 20%.',
    visionMul: 0.8, itemInterval: 7, wallStyle: 'tree',
  },
  granja: {
    order: 3, name: 'La Granja', icon: '🚜',
    desc: 'Corrales con cercas, graneros y pacas de heno.',
    mechanic: 'Las pacas de heno sirven de escondite y los corrales tienen pocas salidas.',
    visionMul: 1, itemInterval: 6.5, wallStyle: 'farm',
  },
  rio: {
    order: 4, name: 'Río del Valle', icon: '🌊',
    desc: 'Un río parte el mapa en dos y solo unos pocos puentes lo cruzan.',
    mechanic: 'En el agua se nada lento. En invierno el río se congela y resbala.',
    visionMul: 1.05, itemInterval: 7, wallStyle: 'rock',
  },
  laberinto: {
    order: 5, name: 'Laberinto de Setos', icon: '🌀',
    desc: 'Pasillos estrechos de setos alrededor de una plaza central.',
    mechanic: 'Aparecen objetos más seguido; coordinarse es clave.',
    visionMul: 1, itemInterval: 5, wallStyle: 'hedge',
  },
};
// Todos los niveles tienen modo tormenta
export const STORM_DESC = 'Tormentas: de vez en cuando llueve (se ve menos), el viento empuja a todos y caen rayos que aturden a quien esté en su marca ⚡.';
export const LEVEL_IDS = Object.keys(LEVELS).sort((a, b) => LEVELS[a].order - LEVELS[b].order);
export const LEVEL_MODES = { rotacion: 'Rotación (todos en orden)', aleatorio: 'Aleatorio' };

export const SEASONS = {
  primavera: {
    name: 'Primavera', icon: '🌸',
    mechanic: 'Charcos de barro tras la lluvia, y florecen más objetos.',
    visionMul: 1, itemMul: 0.85,
    palette: {
      grass: ['#3f7d43', '#468a4a'], grass2d: ['#1d3326', '#20382a'],
      bush: ['#6cc24a', '#7fd05a', '#5fb341', '#8ad866'], blossom: ['#f4a6c8', '#ffd1e3', '#fff3a6'],
      sky: '#8fc9f0', fog: '#bfe0f5', hemiSky: '#cfe6ff', hemiGround: '#3a4a2a', sun: '#fff4e0', sunI: 2.0,
      wall: '#7d879c', particles: 'petals',
    },
  },
  verano: {
    name: 'Verano', icon: '☀️',
    mechanic: 'Días largos: la visión aumenta un 10%.',
    visionMul: 1.1, itemMul: 1,
    palette: {
      grass: ['#4d8a35', '#56963c'], grass2d: ['#1e3524', '#223a27'],
      bush: ['#6fbf3f', '#82cc4f', '#5fae36', '#93d460'], blossom: null,
      sky: '#5fb6f2', fog: '#a9dbff', hemiSky: '#d8efff', hemiGround: '#4a4a2a', sun: '#ffefc2', sunI: 2.4,
      wall: '#8a8f9e', particles: 'fireflies',
    },
  },
  otono: {
    name: 'Otoño', icon: '🍂',
    mechanic: 'Montones de hojas secas: más lugares para esconderse.',
    visionMul: 1, itemMul: 1,
    palette: {
      grass: ['#7d7a3a', '#88843f'], grass2d: ['#2c2a1c', '#302d1e'],
      bush: ['#a3a83a', '#b5b745', '#8f9a33', '#c2c254'], blossom: null,
      sky: '#f0a868', fog: '#e8b88a', hemiSky: '#ffd9b0', hemiGround: '#4a3420', sun: '#ffc98a', sunI: 1.9,
      wall: '#7a7268', particles: 'leaves',
    },
  },
  invierno: {
    name: 'Invierno', icon: '❄️',
    mechanic: 'El agua se congela y resbala; la nevada reduce la visión un 10%.',
    visionMul: 0.9, itemMul: 1,
    palette: {
      grass: ['#e8eef6', '#dde5ef'], grass2d: ['#2a3140', '#2e3646'],
      bush: ['#86b08f', '#93bc9b', '#7aa483', '#a0c6a7'], blossom: null, snowCaps: true,
      sky: '#b8c8dc', fog: '#d6e0ec', hemiSky: '#e8f0ff', hemiGround: '#8090a8', sun: '#e8f0ff', sunI: 1.6,
      wall: '#6f7a90', particles: 'snow',
    },
  },
};
export const SEASON_IDS = ['primavera', 'verano', 'otono', 'invierno'];

export const EVENTS = {
  halloween: { name: 'Halloween', icon: '🎃', desc: 'Calabazas iluminadas por todo el mapa.', sky: '#2a1640', fog: '#4a2a5a', light: '#ff8a1a' },
  navidad:   { name: 'Navidad', icon: '🎄', desc: 'Regalos y pinos decorados en el mapa.', sky: null, fog: null, light: '#ffd27a' },
};

/**
 * Temporada astronómica aproximada según la fecha.
 * Hemisferio norte por defecto (República Dominicana, EE. UU., Europa…).
 */
export function seasonForDate(d = new Date(), hemisphere = 'north') {
  const m = d.getMonth() + 1, day = d.getDate(), md = m * 100 + day;
  let s;
  if (md >= 320 && md < 621) s = 'primavera';
  else if (md >= 621 && md < 922) s = 'verano';
  else if (md >= 922 && md < 1221) s = 'otono';
  else s = 'invierno';
  if (hemisphere === 'south') s = { primavera: 'otono', verano: 'invierno', otono: 'primavera', invierno: 'verano' }[s];
  return s;
}

export function eventForDate(d = new Date()) {
  const m = d.getMonth() + 1, day = d.getDate(), md = m * 100 + day;
  if (md >= 1015 && md <= 1102) return 'halloween';
  if (md >= 1210 || md <= 106) return 'navidad';
  return null;
}
