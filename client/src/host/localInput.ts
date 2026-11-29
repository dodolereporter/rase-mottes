import type { PilotInput } from '../../../shared/sim';

/** Périphérique d'un joueur local. 'all' : tout ce qui est branché sur cet écran (solo, en ligne). */
export type Device =
  | { kind: 'all' }
  | { kind: 'kb'; set: 0 | 1 }
  | { kind: 'gp'; index: number }
  | { kind: 'pad'; slot: number };

export const deviceKey = (d: Device) => (d.kind === 'all' ? 'all' : d.kind === 'kb' ? `kb${d.set}` : d.kind === 'gp' ? `gp${d.index}` : `pad${d.slot}`);
export const deviceLabel = (d: Device) =>
  d.kind === 'kb' ? (d.set === 0 ? 'Clavier ZQSD' : 'Clavier flèches') : d.kind === 'gp' ? `Manette ${d.index + 1}` : d.kind === 'pad' ? 'Téléphone' : 'Cet écran';

export type NavAction = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back' | 'start';

const KEYS = [
  // jeu 0 : ZQSD / WASD
  { left: ['KeyA', 'KeyQ'], right: ['KeyD'], up: ['KeyW', 'KeyZ'], down: ['KeyS'], boost: ['Space'], brake: ['ShiftLeft', 'KeyB'] },
  // jeu 1 : flèches
  { left: ['ArrowLeft'], right: ['ArrowRight'], up: ['ArrowUp'], down: ['ArrowDown'], boost: ['ShiftRight', 'Enter', 'Numpad0'], brake: ['ControlRight', 'Backspace', 'NumpadDecimal'] },
];

const NONE: PilotInput = { x: 0, y: 0, boost: false, brake: false };

/** Clavier (deux jeux de touches), manettes Gamepad API et commandes tactiles. */
export class LocalInput {
  private keys = new Set<string>();
  private sx = [0, 0];
  private sy = [0, 0];
  private prevButtons: boolean[][] = [];
  private prevAxis: number[][] = [];
  lastActive = 0;
  readonly touch = new TouchControls();

  constructor() {
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT') return;
      this.keys.add(e.code);
      this.lastActive = performance.now();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private k(codes: string[]) {
    return codes.some((c) => this.keys.has(c));
  }

  /** À appeler une fois par image : lisse les axes du clavier (sinon trop binaires). */
  update(dt: number) {
    const r = 1 - Math.exp(-dt / 0.07);
    for (let s = 0; s < 2; s++) {
      const m = KEYS[s];
      const tx = (this.k(m.right) ? 1 : 0) - (this.k(m.left) ? 1 : 0);
      const ty = (this.k(m.up) ? 1 : 0) - (this.k(m.down) ? 1 : 0);
      this.sx[s] += (tx - this.sx[s]) * r;
      this.sy[s] += (ty - this.sy[s]) * r;
    }
  }

  private kb(set: 0 | 1): PilotInput {
    const m = KEYS[set];
    return { x: this.sx[set], y: this.sy[set], boost: this.k(m.boost), brake: this.k(m.brake) };
  }

  private gp(index: number): PilotInput {
    const g = navigator.getGamepads?.()[index];
    if (!g) return NONE;
    const dz = (v: number) => (Math.abs(v) < 0.14 ? 0 : (v - Math.sign(v) * 0.14) / 0.86);
    let x = dz(g.axes[0] ?? 0);
    let y = -dz(g.axes[1] ?? 0);
    if (g.buttons[14]?.pressed) x = -1;
    if (g.buttons[15]?.pressed) x = 1;
    if (g.buttons[12]?.pressed) y = 1;
    if (g.buttons[13]?.pressed) y = -1;
    const boost = !!(g.buttons[0]?.pressed || g.buttons[7]?.pressed || g.buttons[5]?.pressed);
    const brake = !!(g.buttons[1]?.pressed || g.buttons[6]?.pressed || g.buttons[4]?.pressed);
    if (x || y || boost || brake) this.lastActive = performance.now();
    return { x, y, boost, brake };
  }

  /** Entrée d'un périphérique local (les téléphones sont lus côté réseau). */
  read(d: Device): PilotInput {
    if (d.kind === 'kb') return this.kb(d.set);
    if (d.kind === 'gp') return this.gp(d.index);
    if (d.kind !== 'all') return NONE;
    // tout cumulé : les deux jeux de touches, toutes les manettes, le tactile
    const a = this.kb(0);
    const b = this.kb(1);
    let x = a.x + b.x;
    let y = a.y + b.y;
    // un seul pilote sur cet écran : Espace booste, n'importe quelle touche Maj freine
    let boost = a.boost;
    let brake = a.brake || this.keys.has('ShiftRight') || this.keys.has('ControlRight') || this.keys.has('ControlLeft');
    const pads = navigator.getGamepads?.() ?? [];
    for (let i = 0; i < pads.length; i++) {
      if (!pads[i]) continue;
      const g = this.gp(i);
      x += g.x;
      y += g.y;
      boost ||= g.boost;
      brake ||= g.brake;
    }
    const t = this.touch.read();
    if (t.x || t.y || t.boost || t.brake) this.lastActive = performance.now();
    x += t.x;
    y += t.y;
    boost ||= t.boost;
    brake ||= t.brake;
    return { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)), boost, brake };
  }

  /** Appuis de manette depuis la dernière image (navigation dans les menus, arrivée d'un joueur). */
  pollGamepads(): { index: number; action: NavAction }[] {
    const out: { index: number; action: NavAction }[] = [];
    const pads = navigator.getGamepads?.() ?? [];
    for (let i = 0; i < pads.length; i++) {
      const g = pads[i];
      if (!g) continue;
      const prev = (this.prevButtons[i] ??= []);
      const map: [number, NavAction][] = [
        [0, 'ok'],
        [1, 'back'],
        [9, 'start'],
        [12, 'up'],
        [13, 'down'],
        [14, 'left'],
        [15, 'right'],
      ];
      for (const [b, action] of map) {
        const down = !!g.buttons[b]?.pressed;
        if (down && !prev[b]) out.push({ index: i, action });
        prev[b] = down;
      }
      // le stick sert aussi à naviguer
      const pa = (this.prevAxis[i] ??= [0, 0]);
      const ax = Math.abs(g.axes[0] ?? 0) > 0.6 ? Math.sign(g.axes[0]) : 0;
      const ay = Math.abs(g.axes[1] ?? 0) > 0.6 ? Math.sign(g.axes[1]) : 0;
      if (ax && ax !== pa[0]) out.push({ index: i, action: ax > 0 ? 'right' : 'left' });
      if (ay && ay !== pa[1]) out.push({ index: i, action: ay > 0 ? 'down' : 'up' });
      pa[0] = ax;
      pa[1] = ay;
    }
    return out;
  }
}

/**
 * Commandes tactiles pour jouer directement sur un téléphone ou une tablette :
 * un stick qui apparaît sous le pouce gauche, boost et frein sous le pouce droit.
 */
export class TouchControls {
  private el: HTMLDivElement | null = null;
  private stickId = -1;
  private ox = 0;
  private oy = 0;
  private x = 0;
  private y = 0;
  private boost = false;
  private brake = false;
  /** Vrai dès qu'un doigt a touché l'écran (on affiche alors les commandes en jeu). */
  seen = false;
  onPause: () => void = () => {};

  constructor() {
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'touch') this.seen = true;
      },
      { passive: true },
    );
  }

  read(): PilotInput {
    return this.el ? { x: this.x, y: this.y, boost: this.boost, brake: this.brake } : NONE;
  }

  setVisible(on: boolean) {
    if (on === !!this.el) return;
    if (!on) {
      this.el!.remove();
      this.el = null;
      this.x = this.y = 0;
      this.boost = this.brake = false;
      this.stickId = -1;
      return;
    }
    const el = document.createElement('div');
    el.className = 'touch';
    el.innerHTML =
      '<div class="t-stick" data-t="stick"><div class="t-base"><div class="t-knob"></div></div></div><div class="t-pause" data-t="pause">II</div><div class="t-btns"><div class="t-btn t-brake" data-t="brake">FREIN</div><div class="t-btn t-boost" data-t="boost">BOOST</div></div>';
    document.body.appendChild(el);
    this.el = el;
    const zone = el.querySelector<HTMLElement>('[data-t="stick"]')!;
    const base = el.querySelector<HTMLElement>('.t-base')!;
    const knob = el.querySelector<HTMLElement>('.t-knob')!;
    const R = 64;
    const move = (e: PointerEvent) => {
      const dx = Math.max(-1, Math.min(1, (e.clientX - this.ox) / R));
      const dy = Math.max(-1, Math.min(1, (e.clientY - this.oy) / R));
      this.x = dx;
      this.y = -dy;
      knob.style.transform = `translate(${dx * R * 0.7}px, ${dy * R * 0.7}px)`;
    };
    zone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.stickId = e.pointerId;
      this.ox = e.clientX;
      this.oy = e.clientY;
      base.style.left = `${e.clientX}px`;
      base.style.top = `${e.clientY}px`;
      base.classList.add('on');
      try {
        zone.setPointerCapture(e.pointerId);
      } catch {
        /* */
      }
    });
    zone.addEventListener('pointermove', (e) => e.pointerId === this.stickId && move(e));
    const release = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return;
      this.stickId = -1;
      this.x = this.y = 0;
      knob.style.transform = '';
      base.classList.remove('on');
    };
    zone.addEventListener('pointerup', release);
    zone.addEventListener('pointercancel', release);
    el.querySelector<HTMLElement>('[data-t="pause"]')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.onPause();
    });
    for (const name of ['boost', 'brake'] as const) {
      const b = el.querySelector<HTMLElement>(`[data-t="${name}"]`)!;
      const set = (on: boolean) => {
        this[name] = on;
        b.classList.toggle('on', on);
      };
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        set(true);
        try {
          b.setPointerCapture(e.pointerId);
        } catch {
          /* */
        }
      });
      b.addEventListener('pointerup', () => set(false));
      b.addEventListener('pointercancel', () => set(false));
    }
  }
}
