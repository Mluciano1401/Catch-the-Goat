import * as THREE from 'three';
import { CUSTOM_OPTIONS, HUNTER_KEYS, SHEEP_KEYS, randomCustom } from '/shared/constants.js';
import { buildHunter, buildSheep, animateCharacter, disposeCharacter } from './models.js';

/**
 * Panel de personalización con vista previa 3D giratoria del cazador y la oveja.
 * getCustom() devuelve la selección actual; onChange(custom) se llama al modificarla.
 */
export class Customizer {
  constructor({ root, canvas, getCustom, onChange }) {
    this.root = root; this.canvas = canvas; this.getCustom = getCustom; this.onChange = onChange;
    this.renderControls();
    this.initPreview();
  }

  renderControls() {
    const c = this.getCustom();
    this.tab = this.tab || 'hunter';
    const row = (key) => {
      const o = CUSTOM_OPTIONS[key];
      const opts = o.values.map((v) => o.type === 'color'
        ? `<button class="swatch ${c[key] === v ? 'on' : ''}" data-k="${key}" data-v="${v}" style="background:${v}" title="${v}" aria-label="${o.label} ${v}"></button>`
        : `<button class="chip ${c[key] === v ? 'on' : ''}" data-k="${key}" data-v="${v}">${o.names[v]}</button>`).join('');
      return `<div class="opt-row"><span>${o.label}</span><div class="opts">${opts}</div></div>`;
    };
    const keys = this.tab === 'hunter' ? HUNTER_KEYS : SHEEP_KEYS;
    const sections = [];
    for (const k of keys) {
      const sec = CUSTOM_OPTIONS[k].section;
      let s = sections.find((x) => x.name === sec);
      if (!s) sections.push(s = { name: sec, keys: [] });
      s.keys.push(k);
    }
    this.root.innerHTML = `
      <div class="tabs" role="tablist">
        <button role="tab" class="${this.tab === 'hunter' ? 'on' : ''}" data-tab="hunter">🎯 Cazador</button>
        <button role="tab" class="${this.tab === 'sheep' ? 'on' : ''}" data-tab="sheep">🐑 Oveja</button>
      </div>
      ${sections.map((s) => `<div class="opt-group"><h3>${s.name}</h3>${s.keys.map(row).join('')}</div>`).join('')}
      <p class="hint">${this.tab === 'hunter' ? 'El chaleco toma el color de tu equipo (Rojo o Azul).' : 'Este aspecto se usa si te toca ser el Objetivo.'}</p>
      <button class="btn ghost small" id="btn-random-look">🎲 Aleatorio</button>`;
    for (const b of this.root.querySelectorAll('[data-k]')) {
      b.onclick = () => this.onChange({ ...this.getCustom(), [b.dataset.k]: b.dataset.v });
    }
    for (const b of this.root.querySelectorAll('[data-tab]')) {
      b.onclick = () => { this.tab = b.dataset.tab; this.renderControls(); this.placeModels(); };
    }
    this.root.querySelector('#btn-random-look').onclick = () => this.onChange(randomCustom());
  }

  // El personaje de la pestaña activa va al centro y más grande
  placeModels() {
    if (!this.hunter) return;
    const h = this.tab !== 'sheep';
    this.hunter.group.position.set(h ? -0.2 : -1.25, 0, h ? 0.3 : -0.3);
    this.hunter.group.scale.setScalar(h ? 1.35 : 0.85);
    this.sheep.group.position.set(h ? 1.15 : 0.15, 0, h ? -0.3 : 0.3);
    this.sheep.group.scale.setScalar((h ? 1.0 : 1.7) * (this.sheep.kindScale || 1));
  }

  // Llamar cuando cambia la selección
  refresh() {
    this.renderControls();
    this.rebuildModels();
  }

  initPreview() {
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    } catch {
      this.canvas.style.display = 'none';
      return;
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 2, 0.1, 50);
    this.camera.position.set(0, 1.65, 5.3);
    this.camera.lookAt(0, 0.8, 0);
    this.scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x30304a, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(2, 4, 3); sun.castShadow = true; sun.shadow.mapSize.set(512, 512);
    this.scene.add(sun);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(2.4, 40), new THREE.MeshStandardMaterial({ color: 0x1b2a46, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; this.scene.add(floor);
    this.stage = new THREE.Group(); this.scene.add(this.stage);
    this.rebuildModels();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  rebuildModels() {
    if (!this.stage) return;
    for (const ch of [this.hunter, this.sheep]) if (ch) { this.stage.remove(ch.group); disposeCharacter(ch); }
    const c = this.getCustom();
    this.hunter = buildHunter(c, '#f05252');
    this.sheep = buildSheep(c);
    this.sheep.kindScale = this.sheep.group.scale.x;
    this.stage.add(this.hunter.group, this.sheep.group);
    this.placeModels();
  }

  loop(ts) {
    this.raf = requestAnimationFrame(this.loop);
    if (!this.canvas.offsetParent) return; // sala no visible: no dibujar
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * this.renderer.getPixelRatio())) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    }
    const t = ts / 1000;
    animateCharacter(this.hunter, t, false);
    this.hunter.group.rotation.y = Math.sin(t * 0.7) * 0.6 + 0.3;
    this.sheep.group.rotation.y = Math.sin(t * 0.7 + 1) * 0.6 - 0.4;
    animateCharacter(this.hunter, t, false);
    animateCharacter(this.sheep, t, false);
    this.renderer.render(this.scene, this.camera);
  }
}
