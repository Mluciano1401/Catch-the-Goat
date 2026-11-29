import { MATCH, TEAM_NAMES } from '/shared/constants.js';
import { audio } from './audio.js';

// Pantalla que muestra el rol asignado antes de entrar al escenario.
// Dura lo que dura la fase de presentación del servidor (MATCH.intro).

const COL = { red: '#f05252', blue: '#4c8dff', target: '#ffc53d' };
const SHUFFLE_MS = 1300;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class RoleReveal {
  constructor(root, { you, roster, theme, settings }) {
    this.el = root.querySelector('#role-reveal');
    this.$ = (s) => this.el.querySelector(s);
    this.you = you; this.roster = roster; this.theme = theme; this.settings = settings;
    this.me = roster.get(you);
    this.done = false;
    this.started = performance.now();
    this.el.classList.remove('hidden', 'out', 'landed');
    this.fill();
    this.shuffle();
    this.initModel();
  }

  fill() {
    const me = this.me, isTarget = me.role === 'target';
    const { L, S, E } = this.theme;
    // Contenido que se revela al terminar el sorteo
    for (const s of ['.reveal-team', '.reveal-body', '.reveal-level']) this.$(s).classList.add('hide-until-land');
    const goals = isTarget ? [
      'Escóndete en los arbustos 🌿 y <b>sobrevive</b> hasta que se acabe el tiempo.',
      `Tienes <b>${MATCH.targetHeadStart} s de ventaja</b> antes de que salgan los cazadores.`,
      'Si te atrapan, pulsa <kbd>Espacio</kbd> muchas veces para liberarte.',
      'Los objetos (<kbd>1</kbd> <kbd>2</kbd>) te ayudan a esconderte y escapar.',
    ] : [
      'Encuentra a la <b>oveja</b> 🐑 y tócala para capturarla.',
      `Llévala hasta el <b style="color:${COL[me.team]}">fuerte ${TEAM_NAMES[me.team]}</b> para ganar.`,
      'Con <kbd>Espacio</kbd> derribas a un rival y le quitas la oveja.',
      'Tu equipo comparte la visión: coordínense.',
    ];
    if (isTarget && this.settings.escapesToWin) goals.push(`También ganas si escapas <b>${this.settings.escapesToWin} veces</b>.`);
    this.$('.reveal-goals').innerHTML = goals.map((g) => `<li>${g}</li>`).join('');

    const all = [...this.roster.values()];
    const names = (list) => list.map((p) => esc(p.name) + (p.id === this.you ? ' (tú)' : '')).join(', ') || '—';
    const red = all.filter((p) => p.team === 'red'), blue = all.filter((p) => p.team === 'blue');
    const sheep = all.find((p) => p.role === 'target');
    this.$('.reveal-squad').innerHTML = isTarget
      ? `<b style="color:${COL.red}">Te cazan (Rojo):</b> ${names(red)}<br /><b style="color:${COL.blue}">Te cazan (Azul):</b> ${names(blue)}`
      : `<b style="color:${COL[me.team]}">Tu equipo:</b> ${names(me.team === 'red' ? red : blue)}<br />
         <b style="color:${COL[me.team === 'red' ? 'blue' : 'red']}">Rivales:</b> ${names(me.team === 'red' ? blue : red)}<br />
         <b style="color:${COL.target}">La oveja:</b> ${esc(sheep ? sheep.name : '?')}`;

    this.$('.reveal-level').innerHTML = `${L.icon} <b>${L.name}</b> · ${S.icon} ${S.name}${E ? ` · ${E.icon} ${E.name}` : ''} — ${L.mechanic}`;
    const team = this.$('.reveal-team');
    if (isTarget) { team.textContent = 'El Objetivo'; team.style.background = 'rgba(255,197,61,.18)'; team.style.color = COL.target; }
    else { team.textContent = `Equipo ${TEAM_NAMES[me.team]}`; team.style.background = COL[me.team]; team.style.color = '#fff'; }
  }

  // Animación de sorteo: alterna entre los roles posibles y "aterriza" en el tuyo
  shuffle() {
    const title = this.$('.reveal-title');
    const options = [['🐑 OVEJA', COL.target], ['🎯 CAZADOR ROJO', COL.red], ['🎯 CAZADOR AZUL', COL.blue]];
    let i = 0;
    title.className = 'reveal-title spin';
    const step = () => { const [txt, col] = options[i++ % options.length]; title.textContent = txt; title.style.color = col; audio.sfx('spin'); };
    step();
    this.spinTimer = setInterval(step, 110);
    this.landTimer = setTimeout(() => this.land(), SHUFFLE_MS);
  }

  land() {
    clearInterval(this.spinTimer);
    const title = this.$('.reveal-title'), me = this.me;
    title.className = 'reveal-title land';
    if (me.role === 'target') { title.textContent = '🐑 ¡Eres la OVEJA!'; title.style.color = COL.target; }
    else { title.textContent = '🎯 Eres CAZADOR'; title.style.color = COL[me.team]; }
    this.el.classList.add('landed');
    this.landed = true;
    if (!this.done) audio.sfx(me.role === 'target' ? 'reveal_sheep' : 'reveal_hunter');
  }

  async initModel() {
    const canvas = this.$('.reveal-model');
    try {
      const THREE = await import('three');
      const { buildHunter, buildSheep, animateCharacter, disposeCharacter } = await import('./models.js');
      if (this.done) return;
      const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      r.outputColorSpace = THREE.SRGBColorSpace;
      r.shadowMap.enabled = true;
      const scene = new THREE.Scene();
      const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
      cam.position.set(0, 1.35, 4.3); cam.lookAt(0, 0.78, 0);
      scene.add(new THREE.HemisphereLight('#d6e2ff', '#2a2a40', 1.3));
      const sun = new THREE.DirectionalLight('#ffffff', 1.8); sun.position.set(2, 4, 3); sun.castShadow = true; scene.add(sun);
      const floor = new THREE.Mesh(new THREE.CircleGeometry(1.3, 40), new THREE.MeshStandardMaterial({ color: '#1b2a46' }));
      floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
      const me = this.me, custom = me.custom || {};
      const ch = me.role === 'target' ? buildSheep(custom) : buildHunter(custom, COL[me.team]);
      if (me.role === 'target') ch.group.scale.setScalar(1.35);
      ch.group.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      ch.group.visible = false;
      scene.add(ch.group);
      // Mientras se sortea, el modelo queda oculto; al aterrizar aparece con un salto
      const loop = (ts) => {
        if (this.done) { disposeCharacter(ch); r.dispose(); return; }
        this.raf = requestAnimationFrame(loop);
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (canvas.width !== Math.round(w * r.getPixelRatio())) { r.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
        const t = ts / 1000;
        if (this.landed) {
          if (!ch.group.visible) { ch.group.visible = true; this.landAt = t; }
          const k = Math.min(1, (t - this.landAt) / 0.35);
          ch.group.position.y = Math.sin(k * Math.PI) * 0.35;
          ch.group.rotation.y = Math.sin(t * 0.9) * 0.7;
          animateCharacter(ch, t, me.role === 'target');
          if (me.role !== 'target') { ch.arms[1].rotation.x = -2.2 + Math.sin(t * 4) * 0.25; } // saluda con la herramienta
        }
        r.render(scene, cam);
      };
      this.raf = requestAnimationFrame(loop);
    } catch {
      canvas.replaceWith(Object.assign(document.createElement('div'), {
        className: 'reveal-model', textContent: this.me.role === 'target' ? '🐑' : '🎯',
        style: 'display:grid;place-items:center;font-size:96px',
      }));
    }
  }

  // secondsLeft: tiempo que falta para entrar al escenario
  update(secondsLeft) {
    if (this.done) return;
    const k = 1 - Math.max(0, Math.min(1, secondsLeft / MATCH.intro));
    this.$('.reveal-bar span').style.width = `${k * 100}%`;
    this.$('.reveal-count').textContent = `Entrando al escenario en ${Math.ceil(secondsLeft)} s…`;
    if (secondsLeft <= 0.05) this.hide();
  }

  hide() {
    if (this.done) return;
    this.done = true;
    if (!this.landed) this.land();
    this.el.classList.add('out');
    setTimeout(() => this.el.classList.add('hidden'), 480);
    this.cleanup();
  }

  cleanup() {
    clearInterval(this.spinTimer); clearTimeout(this.landTimer);
    cancelAnimationFrame(this.raf);
    this.renderer?.dispose();
  }

  destroy() { this.done = true; this.cleanup(); this.el.classList.add('hidden'); }
}
