// Música y efectos de sonido generados en tiempo real con Web Audio (sin archivos externos).
//
// La música es un secuenciador de 16 pasos por compás con bajo, acordes, arpegio, melodía y
// batería. Cada "ánimo" (menú, partida, tensión) cambia tempo y arreglo; cada temporada o
// evento cambia la tonalidad y los timbres (Halloween en menor con órgano, Navidad con
// cascabeles, invierno con campanitas…).

const STORE_KEY = 'ato-audio';
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// Escalas (semitonos desde la tónica)
const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11],
};

// Temas por temporada/evento: tónica (MIDI), escala, progresión (grados), timbres
const THEMES = {
  primavera: { root: 60, scale: 'major', prog: [0, 4, 5, 3], lead: 'triangle', arp: 'sine', pad: 'triangle', bright: 2600 },
  verano:    { root: 67, scale: 'mixolydian', prog: [0, 6, 3, 0], lead: 'square', arp: 'triangle', pad: 'sawtooth', bright: 3200 },
  otono:     { root: 57, scale: 'minor', prog: [0, 5, 2, 6], lead: 'sawtooth', arp: 'triangle', pad: 'sawtooth', bright: 1800 },
  invierno:  { root: 62, scale: 'dorian', prog: [0, 3, 6, 4], lead: 'sine', arp: 'bell', pad: 'triangle', bright: 2200 },
  halloween: { root: 52, scale: 'harmonic', prog: [0, 5, 3, 4], lead: 'organ', arp: 'square', pad: 'sawtooth', bright: 1400, spooky: true },
  navidad:   { root: 65, scale: 'major', prog: [0, 3, 4, 0], lead: 'bell', arp: 'bell', pad: 'triangle', bright: 2600, sleigh: true },
};

const MOODS = {
  menu:    { bpm: 92, drums: 'soft', lead: 0.5, arp: 1, bass: 0.7 },
  intro:   { bpm: 100, drums: 'roll', lead: 0, arp: 0.6, bass: 0.6 },
  game:    { bpm: 122, drums: 'full', lead: 1, arp: 0.7, bass: 1 },
  tension: { bpm: 140, drums: 'fast', lead: 1, arp: 1, bass: 1.1 },
  silent:  null,
};

// PRNG para que las melodías sean siempre las mismas para cada tema (suenan a "canción")
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.settings = { music: 0.45, sfx: 0.8, muted: false };
    try { Object.assign(this.settings, JSON.parse(localStorage.getItem(STORE_KEY)) || {}); } catch { /* sin almacenamiento */ }
    this.mood = 'silent'; this.themeId = 'verano';
    this.step = 0; this.nextTime = 0; this.timer = null;
    this.listeners = new Set();
  }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  // Debe llamarse desde un gesto del usuario (clic/tecla): los navegadores bloquean el audio antes.
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      const c = this.ctx;
      this.master = c.createGain();
      this.comp = c.createDynamicsCompressor();
      this.comp.threshold.value = -14; this.comp.ratio.value = 3;
      this.master.connect(this.comp).connect(c.destination);
      this.musicBus = c.createGain(); this.musicBus.connect(this.master);
      this.sfxBus = c.createGain(); this.sfxBus.connect(this.master);
      // Eco suave para la música
      this.delay = c.createDelay(1); this.delay.delayTime.value = 0.3;
      const fb = c.createGain(); fb.gain.value = 0.28;
      this.delayOut = c.createGain(); this.delayOut.gain.value = 0.18;
      this.delay.connect(fb).connect(this.delay); this.delay.connect(this.delayOut).connect(this.musicBus);
      // Ruido blanco reutilizable
      const len = c.sampleRate;
      this.noise = c.createBuffer(1, len, c.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.applyVolumes();
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.ctx.suspend(); else this.ctx.resume();
      });
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (!this.timer) this.timer = setInterval(() => this.schedule(), 25);
  }

  // ---------- volumen ----------
  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, st = this.settings;
    this.master.gain.setTargetAtTime(st.muted ? 0 : 1, t, 0.05);
    this.musicBus.gain.setTargetAtTime(st.music * 0.55, t, 0.1);
    this.sfxBus.gain.setTargetAtTime(st.sfx, t, 0.05);
  }
  save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(this.settings)); } catch { /* ignorar */ } }
  set(key, value) { this.settings[key] = value; this.applyVolumes(); this.save(); for (const f of this.listeners) f(this.settings); }
  toggleMute() { this.set('muted', !this.settings.muted); }
  onChange(f) { this.listeners.add(f); }

  // ---------- música ----------
  setMood(mood, themeId) {
    if (themeId && THEMES[themeId] && themeId !== this.themeId) { this.themeId = themeId; this.song = null; }
    if (mood === this.mood) return;
    this.mood = mood;
    if (this.ctx && mood !== 'silent' && this.nextTime < this.ctx.currentTime) { this.nextTime = this.ctx.currentTime + 0.05; this.step = 0; }
  }

  // Compone (una vez por tema) la melodía de 4 compases y el patrón de arpegio
  compose() {
    const th = THEMES[this.themeId];
    const r = rng([...this.themeId].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7));
    const scale = SCALES[th.scale];
    const deg = (d, oct = 0) => th.root + scale[((d % 7) + 7) % 7] + 12 * (Math.floor(d / 7) + oct);
    const rhythms = [
      [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0],
      [1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0],
      [1, 0, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0],
      [0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    ];
    const motif = rhythms[Math.floor(r() * rhythms.length)];
    const answer = rhythms[Math.floor(r() * rhythms.length)];
    const melody = [];
    let cur = 2 + Math.floor(r() * 3);
    for (let bar = 0; bar < 4; bar++) {
      const chord = th.prog[bar];
      const rh = bar % 2 === 0 ? motif : answer;
      for (let s = 0; s < 16; s++) {
        if (!rh[s]) { melody.push(null); continue; }
        if (s % 4 === 0) { const tones = [chord, chord + 2, chord + 4]; cur = tones[Math.floor(r() * 3)] + (r() < 0.3 ? 7 : 0); }
        else cur += r() < 0.5 ? (r() < 0.5 ? 1 : -1) : (r() < 0.5 ? 2 : -2);
        cur = Math.max(-1, Math.min(10, cur));
        melody.push({ note: deg(cur, 1), len: rh[s + 1] || rh[s + 2] ? 1 : 2 });
      }
    }
    this.song = { th, deg, melody };
  }

  schedule() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const M = MOODS[this.mood];
    if (!M) return;
    if (!this.song) this.compose();
    const spb = 60 / M.bpm / 4; // segundos por semicorchea
    while (this.nextTime < this.ctx.currentTime + 0.12) {
      this.playStep(this.step, this.nextTime, M, spb);
      this.nextTime += spb;
      this.step = (this.step + 1) % 64;
    }
  }

  playStep(step, t, M, spb) {
    const { th, deg, melody } = this.song;
    const bar = Math.floor(step / 16), s = step % 16, chord = th.prog[bar];
    // Acordes (pad) al inicio de cada compás
    if (s === 0) for (const d of [chord, chord + 2, chord + 4]) this.voice(th.pad, deg(d), t, spb * 15, 0.05, { cutoff: th.bright * 0.5, attack: 0.25, detune: 7 });
    // Bajo
    if (s === 0 || s === 8 || (M.drums !== 'soft' && (s === 6 || s === 14))) this.voice('triangle', deg(chord, -2), t, spb * (s % 8 === 0 ? 3 : 1.5), 0.22 * M.bass, { cutoff: 900 });
    // Arpegio
    if (M.arp && s % 2 === 0) {
      const tones = [chord, chord + 2, chord + 4, chord + 7];
      const n = deg(tones[(s / 2) % 4], 0);
      this.voice(th.arp, n, t, spb * 1.2, 0.055 * M.arp, { cutoff: th.bright, delay: true });
    }
    // Melodía
    const mnote = melody[step];
    if (M.lead && mnote) this.voice(th.lead, mnote.note, t, spb * (mnote.len + 0.6), 0.08 * M.lead, { cutoff: th.bright * 1.2, vibrato: true, delay: true });
    // Batería
    const dr = M.drums;
    if (dr === 'roll') { if (s % 2 === 0) this.drum('snare', t, 0.05 + (s / 16) * 0.12); return; }
    if (s % 8 === 0 || (dr !== 'soft' && s === 10)) this.drum('kick', t, dr === 'soft' ? 0.35 : 0.6);
    if (dr !== 'soft' && (s === 4 || s === 12)) this.drum('snare', t, 0.28);
    if (dr === 'soft' && s === 12) this.drum('snare', t, 0.1);
    if (dr === 'fast' || (dr === 'full' && s % 2 === 0) || (dr === 'soft' && s % 4 === 2)) this.drum('hat', t, dr === 'soft' ? 0.05 : 0.09);
    if (th.sleigh && s % 2 === 0) this.drum('sleigh', t, 0.07);
    if (th.spooky && s === 0 && bar === 0) this.voice('sine', deg(chord, -1), t, spb * 60, 0.04, { attack: 1.5, cutoff: 600 });
  }

  // ---------- instrumentos ----------
  voice(type, midi, t, dur, vol, o = {}) {
    const c = this.ctx, out = c.createGain();
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.cutoff || 3000;
    const hz = midiHz(midi), atk = o.attack || 0.01;
    const oscs = [];
    const mk = (wave, freq, gain = 1, det = 0) => {
      const osc = c.createOscillator(); osc.type = wave; osc.frequency.value = freq; osc.detune.value = det;
      const g = c.createGain(); g.gain.value = gain; osc.connect(g).connect(f); oscs.push(osc); return osc;
    };
    if (type === 'organ') { mk('square', hz, 0.5); mk('sine', hz * 2, 0.4); mk('sine', hz * 0.5, 0.5); }
    else if (type === 'bell') { mk('sine', hz, 1); mk('sine', hz * 2.76, 0.35); mk('sine', hz * 5.4, 0.12); }
    else { mk(type, hz, 1, 0); if (o.detune) mk(type, hz, 0.7, o.detune); }
    if (o.vibrato) {
      const lfo = c.createOscillator(), lg = c.createGain(); lfo.frequency.value = 5.5; lg.gain.value = 6;
      lfo.connect(lg); for (const osc of oscs) lg.connect(osc.detune); lfo.start(t); lfo.stop(t + dur + 0.3);
    }
    f.connect(out); out.connect(this.musicBus);
    if (o.delay) out.connect(this.delay);
    const g = out.gain, rel = type === 'bell' ? dur * 1.5 : Math.min(0.25, dur * 0.5);
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(vol, t + atk);
    g.setTargetAtTime(0.0001, t + Math.max(atk, dur - rel * 0.3), rel / 3);
    for (const osc of oscs) { osc.start(t); osc.stop(t + dur + rel + 0.2); }
  }

  drum(kind, t, vol, bus = this.musicBus) {
    vol = Math.max(vol, 0.0002);
    const c = this.ctx;
    if (kind === 'kick') {
      const o = c.createOscillator(), g = c.createGain();
      o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      o.connect(g).connect(bus); o.start(t); o.stop(t + 0.25);
      return;
    }
    const n = c.createBufferSource(); n.buffer = this.noise;
    const f = c.createBiquadFilter(), g = c.createGain();
    const len = { snare: 0.14, hat: 0.04, sleigh: 0.07 }[kind] || 0.1;
    if (kind === 'snare') { f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.7; }
    else { f.type = 'highpass'; f.frequency.value = kind === 'sleigh' ? 7000 : 8000; }
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    n.connect(f).connect(g).connect(bus);
    n.start(t, Math.random() * 0.5); n.stop(t + len + 0.02);
    if (kind === 'snare') { const o = c.createOscillator(), og = c.createGain(); o.frequency.value = 190; og.gain.setValueAtTime(vol * 0.5, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.08); o.connect(og).connect(bus); o.start(t); o.stop(t + 0.1); }
  }

  // ---------- efectos ----------
  // Tono con barrido de frecuencia
  tone(type, f0, f1, dur, vol, t = this.ctx.currentTime, o = {}) {
    vol = Math.max(vol, 0.0002);
    const c = this.ctx, osc = c.createOscillator(), g = c.createGain();
    osc.type = type; osc.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + (o.attack || 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc.connect(g);
    if (o.filter) { const f = c.createBiquadFilter(); f.type = o.filter; f.frequency.value = o.freq || 1200; f.Q.value = o.q || 1; node = node.connect(f); }
    node.connect(o.panNode || this.sfxBus);
    osc.start(t); osc.stop(t + dur + 0.05);
  }

  noiseBurst(dur, vol, type, freq, t = this.ctx.currentTime, sweepTo = null, out = this.sfxBus) {
    vol = Math.max(vol, 0.0002);
    const c = this.ctx, n = c.createBufferSource(); n.buffer = this.noise;
    const f = c.createBiquadFilter(), g = c.createGain();
    f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = 1.2;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.loop = true; // el ruido dura 1 s: en bucle sirve para ráfagas más largas (truenos)
    n.connect(f).connect(g).connect(out); n.start(t, Math.random() * 0.4); n.stop(t + dur + 0.02);
  }

  // Lluvia continua (ruido filtrado) mientras dura una tormenta; level de 0 a 1
  rain(level) {
    if (!this.ready || level === (this.rainLevel || 0)) return;
    const c = this.ctx, t = c.currentTime;
    this.rainLevel = level;
    if (level <= 0) {
      if (this.rainSrc) { this.rainGain.gain.setTargetAtTime(0, t, 0.6); this.rainSrc.stop(t + 3); this.rainSrc = this.rainGain = null; }
      return;
    }
    if (!this.rainSrc) {
      const n = c.createBufferSource(); n.buffer = this.noise; n.loop = true;
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 800;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7000;
      this.rainGain = c.createGain(); this.rainGain.gain.value = 0;
      n.connect(hp).connect(lp).connect(this.rainGain).connect(this.sfxBus);
      n.start();
      this.rainSrc = n;
    }
    this.rainGain.gain.setTargetAtTime(level * 0.09, t, 0.8);
  }

  // Balido sintetizado: sierra con vibrato rápido y formantes de vocal "a"
  baa(t = this.ctx.currentTime, pitch = 1, vol = 0.35) {
    vol = Math.max(vol, 0.0002);
    const c = this.ctx, osc = c.createOscillator(); osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(330 * pitch, t); osc.frequency.linearRampToValueAtTime(300 * pitch, t + 0.15);
    osc.frequency.linearRampToValueAtTime(270 * pitch, t + 0.6);
    const lfo = c.createOscillator(), lg = c.createGain(); lfo.frequency.value = 22; lg.gain.value = 18 * pitch;
    lfo.connect(lg).connect(osc.frequency);
    const amp = c.createGain(); amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(vol, t + 0.05); amp.gain.setValueAtTime(vol, t + 0.4); amp.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    const trem = c.createGain(); const tl = c.createOscillator(), tg = c.createGain(); tl.frequency.value = 18; tg.gain.value = 0.35;
    tl.connect(tg).connect(trem.gain); trem.gain.value = 0.65;
    const mix = c.createGain(); mix.gain.value = 1;
    for (const [fr, q, gv] of [[750, 6, 1], [1250, 8, 0.6], [2600, 10, 0.25]]) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fr * (0.9 + pitch * 0.1); bp.Q.value = q;
      const g = c.createGain(); g.gain.value = gv * 2.2; osc.connect(bp).connect(g).connect(mix);
    }
    mix.connect(trem).connect(amp).connect(this.sfxBus);
    for (const o of [osc, lfo, tl]) { o.start(t); o.stop(t + 0.75); }
  }

  arpeggio(notes, step, type, vol, t = this.ctx.currentTime, len = 0.18) {
    notes.forEach((m, i) => this.tone(type, midiHz(m), midiHz(m), len, vol, t + i * step));
  }

  /**
   * Reproduce un efecto. `o.vol` escala el volumen (por distancia, por ejemplo).
   */
  sfx(name, o = {}) {
    if (!this.ready) return;
    const t = this.ctx.currentTime, v = o.vol ?? 1;
    switch (name) {
      case 'click': this.tone('triangle', 900, 1300, 0.06, 0.15 * v); break;
      case 'select': this.tone('sine', 700, 1050, 0.08, 0.13 * v); break;
      case 'start': this.noiseBurst(0.5, 0.25 * v, 'bandpass', 400, t, 4000); this.arpeggio([72, 76, 79, 84], 0.06, 'triangle', 0.16 * v, t + 0.1); break;
      case 'tick': this.tone('square', 880, 880, 0.08, 0.12 * v, t, { filter: 'lowpass', freq: 2500 }); break;
      case 'tick_low': this.tone('triangle', 520, 520, 0.12, 0.14 * v); break;
      case 'go': this.arpeggio([72, 76, 79], 0, 'square', 0.1 * v, t, 0.35); this.tone('triangle', 1046, 1046, 0.5, 0.14 * v); break;
      case 'spin': this.tone('square', 600 + Math.random() * 500, 600, 0.04, 0.05 * v, t, { filter: 'lowpass', freq: 3000 }); break;
      case 'reveal_sheep': this.arpeggio([67, 72, 76, 79], 0.08, 'triangle', 0.16 * v); this.baa(t + 0.35, 1.1, 0.3 * v); break;
      case 'reveal_hunter': this.arpeggio([60, 64, 67, 72, 76], 0.07, 'square', 0.09 * v, t, 0.22); this.drum('snare', t + 0.35, 0.25 * v, this.sfxBus); break;
      case 'pickup': this.arpeggio([76, 83, 88], 0.055, 'square', 0.09 * v, t, 0.12); break;
      case 'item_speed': this.tone('sawtooth', 200, 1400, 0.35, 0.1 * v, t, { filter: 'lowpass', freq: 3000 }); break;
      case 'item_invis': this.arpeggio([88, 84, 79, 76, 72], 0.04, 'sine', 0.12 * v, t, 0.25); break;
      case 'item_radar': for (let i = 0; i < 3; i++) this.tone('sine', 1400, 1350, 0.4, 0.13 * v * (1 - i * 0.25), t + i * 0.28); break;
      case 'item_trap': this.tone('square', 300, 120, 0.12, 0.12 * v); this.noiseBurst(0.08, 0.2 * v, 'highpass', 3000, t + 0.02); break;
      case 'item_smoke': this.noiseBurst(0.7, 0.35 * v, 'lowpass', 2500, t, 300); break;
      case 'item_ice': case 'freeze': this.arpeggio([96, 91, 100, 95], 0.035, 'sine', 0.1 * v, t, 0.4); this.noiseBurst(0.3, 0.1 * v, 'highpass', 6000); break;
      case 'item_shield': this.tone('sine', 300, 900, 0.4, 0.13 * v); this.tone('triangle', 450, 1350, 0.4, 0.06 * v); break;
      case 'tackle': this.noiseBurst(0.18, 0.25 * v, 'bandpass', 700, t, 2400); break;
      case 'hit': case 'hit_other': this.tone('sine', 160, 50, 0.25, 0.45 * v); this.noiseBurst(0.12, 0.3 * v, 'lowpass', 1800); if (name === 'hit') this.arpeggio([84, 88, 84, 88], 0.07, 'triangle', 0.05 * v, t + 0.15, 0.08); break;
      case 'block': this.tone('triangle', 1200, 1200, 0.25, 0.14 * v); this.tone('sine', 1800, 1800, 0.3, 0.08 * v); break;
      case 'trap': case 'trap_other': this.tone('square', 220, 90, 0.15, 0.14 * v); this.noiseBurst(0.1, 0.25 * v, 'highpass', 2500); break;
      case 'capture': this.baa(t, 1.2, 0.4 * v); this.arpeggio([67, 63, 60], 0.1, 'square', 0.08 * v, t + 0.1, 0.2); break;
      case 'drop': this.tone('sine', 200, 60, 0.3, 0.4 * v); this.baa(t + 0.1, 1.3, 0.2 * v); break;
      case 'escape': this.tone('triangle', 300, 1500, 0.4, 0.14 * v); this.arpeggio([72, 79, 84], 0.07, 'square', 0.08 * v, t + 0.25, 0.15); break;
      case 'struggle': this.tone('square', 260 + Math.random() * 80, 420, 0.07, 0.07 * v, t, { filter: 'lowpass', freq: 1500 }); break;
      case 'reveal': this.tone('sine', 1567, 1567, 0.6, 0.14 * v); this.tone('sine', 2093, 2093, 0.9, 0.08 * v, t + 0.12); break;
      case 'release': this.tone('sawtooth', 220, 220, 0.5, 0.08 * v, t, { filter: 'lowpass', freq: 1200 }); this.tone('sawtooth', 330, 330, 0.5, 0.06 * v, t + 0.05, { filter: 'lowpass', freq: 1200 }); break;
      case 'step': this.noiseBurst(0.05, 0.05 * v, 'lowpass', 900 + Math.random() * 300); break;
      case 'step_water': this.noiseBurst(0.18, 0.08 * v, 'bandpass', 1200, t, 400); break;
      case 'step_mud': this.tone('sine', 120, 80, 0.12, 0.08 * v); this.noiseBurst(0.08, 0.04 * v, 'lowpass', 500); break;
      case 'step_ice': this.noiseBurst(0.12, 0.04 * v, 'highpass', 5000, t, 3000); break;
      case 'win': this.arpeggio([60, 64, 67, 72, 76, 79, 84], 0.09, 'square', 0.1 * v, t, 0.3); this.tone('triangle', 1046, 1046, 1.2, 0.12 * v, t + 0.65); break;
      case 'lose': this.arpeggio([67, 66, 65, 64], 0.22, 'triangle', 0.14 * v, t, 0.35); this.tone('sawtooth', 164, 150, 0.9, 0.07 * v, t + 0.9, { filter: 'lowpass', freq: 800 }); break;
      case 'warning': this.tone('square', 990, 990, 0.09, 0.07 * v, t, { filter: 'lowpass', freq: 2000 }); break;
      case 'baa': this.baa(t, o.pitch || 1, 0.3 * v); break;
      case 'thunder':
        if (o.near) this.noiseBurst(0.14, 0.5 * v, 'highpass', 1800, t); // chasquido del rayo cercano
        this.noiseBurst(1.8, 0.55 * v, 'lowpass', 520, t + (o.near ? 0.03 : 0.2), 60);
        this.tone('sine', 70, 35, 1.3, 0.25 * v, t + 0.05);
        break;
      case 'storm_warn': this.noiseBurst(2.6, 0.32 * v, 'lowpass', 260, t, 50); this.tone('sine', 55, 40, 2.2, 0.16 * v, t); break;
      case 'storm_start': this.noiseBurst(1.5, 0.4 * v, 'lowpass', 600, t, 80); this.noiseBurst(1.2, 0.16 * v, 'highpass', 2500, t + 0.1, 5000); break;
    }
  }
}

export const audio = new AudioEngine();

// Botón con ventana de volumen. Se monta en cualquier contenedor.
export function mountAudioControls(container) {
  const wrap = document.createElement('div');
  wrap.className = 'audio-ctl';
  wrap.innerHTML = `
    <button class="btn ghost small audio-btn" aria-label="Sonido"></button>
    <div class="audio-pop hidden">
      <label>🎵 Música <input type="range" min="0" max="1" step="0.05" data-k="music" /></label>
      <label>🔊 Efectos <input type="range" min="0" max="1" step="0.05" data-k="sfx" /></label>
      <label class="mute"><input type="checkbox" data-k="muted" /> Silenciar todo <kbd>M</kbd></label>
    </div>`;
  container.appendChild(wrap);
  const btn = wrap.querySelector('.audio-btn'), pop = wrap.querySelector('.audio-pop');
  const sync = (st) => {
    btn.textContent = st.muted ? '🔇' : st.music + st.sfx === 0 ? '🔈' : '🔊';
    for (const i of wrap.querySelectorAll('input[type=range]')) i.value = st[i.dataset.k];
    wrap.querySelector('input[type=checkbox]').checked = st.muted;
  };
  btn.onclick = (e) => { e.stopPropagation(); audio.unlock(); pop.classList.toggle('hidden'); };
  pop.onclick = (e) => e.stopPropagation();
  for (const i of wrap.querySelectorAll('input[type=range]')) {
    i.oninput = () => { audio.set(i.dataset.k, Number(i.value)); if (i.dataset.k === 'sfx') audio.sfx('select'); };
  }
  wrap.querySelector('input[type=checkbox]').onchange = (e) => audio.set('muted', e.target.checked);
  document.addEventListener('click', () => pop.classList.add('hidden'));
  audio.onChange(sync); sync(audio.settings);
  return wrap;
}
