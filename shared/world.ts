// Génération procédurale déterministe de la ville.
// Repère : x = latéral (droite +), y = altitude (haut +), z = distance parcourue (avant +).
//
// Principe d'équité : on trace d'abord un chemin navigable (pente et courbure
// bornées), puis on pose les obstacles autour. Chaque obstacle est « découpé »
// pour ne jamais empiéter sur un tube libre de largeur `minGap(z)` centré sur
// le chemin. Suivre le chemin garantit donc toujours un passage.

import { Box, boxesOverlap, makeBox } from './collision';
import { Rng, hash2 } from './prng';

export const CHUNK_LEN = 200;
export const DISTRICT_LEN = 1500;
export const PATH_STEP = 10;
export const CELL_LEN = 20;
export const CELLS_PER_CHUNK = CHUNK_LEN / CELL_LEN;
export const GROUND_Y = 0;
export const SOFT_CEILING = 60;
/** Hauteur du plafond du couloir au-dessus du chemin : impossible de survoler les obstacles. */
export const CEIL_ABOVE_PATH = 12.5;
export const MISSILE_RADIUS = 0.7;
/** Marge de chemin prise de part et d'autre d'un obstacle pour le tube libre. */
const SAFE_MARGIN_Z = 4;

export enum District {
  Downtown = 0,
  Industrial = 1,
  Canyon = 2,
  Metro = 3,
  Port = 4,
  Night = 5,
  Desert = 6,
}
export const DISTRICT_COUNT = 7;
export const DISTRICT_NAMES = ['Centre-ville', 'La Fonderie', 'Canyon de verre', 'Tunnel express', 'Les Docks', 'Nuit électrique', 'Canyon rouge'];
export const DISTRICT_TAGLINES = [
  'Heure dorée sur les boulevards',
  'Fumées, grues et portiques',
  'Midi entre les tours miroir',
  'Plein gaz sous la ville',
  'Aube sur les conteneurs',
  'Néons, lasers et drones',
  'Les mesas du bout du monde',
];

export interface WorldOptions {
  /** Ligne d'arrivée (course) : plus aucun obstacle au-delà. */
  finishZ?: number;
  /** Multijoueur : pas de bonus « ralenti » ni « score x2 ». */
  multi?: boolean;
}

export interface DistrictDef {
  halfW: number;
  yMin: number;
  yMax: number;
  maxSlope: number;
  wallH: [number, number];
  ceiling?: number;
  density: number;
  weights: Partial<Record<ObstacleTemplate, number>>;
  patterns: Partial<Record<Pattern, number>>;
  /** longueur d'un pâté de maisons (entre deux rues transversales) */
  pitch: number;
}

/** Séquences d'obstacles pensées (level design), enchaînées avec des respirations. */
export type Pattern =
  | 'gates'
  | 'slots'
  | 'overunder'
  | 'columns'
  | 'rotors'
  | 'blockwall'
  | 'lasers'
  | 'trains'
  | 'doors'
  | 'containers'
  | 'drones'
  | 'slalom'
  | 'corridor'
  | 'field'
  | 'cranes'
  | 'gantries'
  | 'crushers';

export interface Segment {
  index: number;
  z0: number;
  z1: number;
  pattern: Pattern | 'breather';
  axis: 'x' | 'y' | 'none';
  amp: number;
  lambda: number;
  baseX: number;
  baseY: number;
  first: number; // z du premier élément
}

export type ObstacleTemplate =
  | 'holeH'
  | 'holeV'
  | 'holeSq'
  | 'rotor'
  | 'cubes'
  | 'beam'
  | 'pillar'
  | 'block'
  | 'slit'
  | 'containers'
  | 'gantry'
  | 'drone'
  | 'train'
  | 'laser'
  | 'crane'
  | 'door';

export const DISTRICTS: DistrictDef[] = [
  {
    // Centre-ville
    halfW: 20,
    yMin: 9,
    yMax: 30,
    maxSlope: 0.36,
    wallH: [28, 90],
    density: 1,
    weights: {},
    patterns: { gates: 3, slalom: 2.5, slots: 2, overunder: 2, rotors: 2, blockwall: 1.5, columns: 1.5, gantries: 1.5, corridor: 1.5, drones: 1 },
    pitch: 90,
  },
  {
    // La Fonderie
    halfW: 22,
    yMin: 8,
    yMax: 26,
    maxSlope: 0.36,
    wallH: [10, 28],
    density: 1,
    weights: {},
    patterns: { overunder: 2.5, cranes: 2.5, gantries: 2.5, columns: 2, trains: 2, crushers: 2, rotors: 1.5, slalom: 1.5, slots: 1 },
    pitch: 120,
  },
  {
    // Canyon de verre
    halfW: 11,
    yMin: 12,
    yMax: 30,
    maxSlope: 0.26,
    wallH: [90, 230],
    density: 0.9,
    weights: {},
    patterns: { gates: 3, slots: 3, overunder: 2, corridor: 2, rotors: 1.5, blockwall: 1.5, field: 1 },
    pitch: 110,
  },
  {
    // Tunnel express
    halfW: 11,
    yMin: 8,
    yMax: 8.6,
    maxSlope: 0.26,
    wallH: [17, 17],
    ceiling: 17,
    density: 1.05,
    weights: {},
    patterns: { doors: 3, lasers: 2.5, crushers: 2, gates: 2, slalom: 2, rotors: 1.5, columns: 1.5 },
    pitch: 200,
  },
  {
    // Les Docks
    halfW: 28,
    yMin: 8,
    yMax: 22,
    maxSlope: 0.36,
    wallH: [4, 11],
    density: 1,
    weights: {},
    patterns: { containers: 3, cranes: 2.5, gantries: 2, trains: 1.5, slalom: 1.5, gates: 1.5, slots: 1.5, rotors: 1.5, overunder: 1 },
    pitch: 100,
  },
  {
    // Nuit électrique
    halfW: 18,
    yMin: 9,
    yMax: 28,
    maxSlope: 0.34,
    wallH: [45, 130],
    density: 1,
    weights: {},
    patterns: { lasers: 2.5, drones: 2.5, gates: 2, rotors: 2, slalom: 2, field: 2, corridor: 1.5, crushers: 1.5, slots: 1 },
    pitch: 95,
  },
  {
    // Canyon rouge
    halfW: 15,
    yMin: 9,
    yMax: 27,
    maxSlope: 0.32,
    wallH: [30, 75],
    density: 1,
    weights: {},
    patterns: { columns: 3, overunder: 2.5, slalom: 2.5, field: 2, corridor: 2, gates: 1.5, rotors: 1.5, slots: 1 },
    pitch: 150,
  },
];

export type ObstacleKind =
  | 'rotor'
  | 'hub'
  | 'cube'
  | 'wall'
  | 'decor'
  | 'ceiling'
  | 'beam'
  | 'pillar'
  | 'block'
  | 'slit'
  | 'container'
  | 'gantry'
  | 'drone'
  | 'train'
  | 'laser'
  | 'crane'
  | 'door';

/** Barre tournante autour de l'axe z (moyeu en cx, cy). */
export interface Rotor {
  cx: number;
  cy: number;
  halfLen: number;
  halfThick: number;
  omega: number; // rad/s
  phase: number;
}

export function rotorAngle(r: Rotor, t: number): number {
  return r.phase + r.omega * t;
}

export type MoveMode = 'sine' | 'loop' | 'blink' | 'door';

export interface Mover {
  axis: 'x' | 'y';
  amp: number; // amplitude (sine/door) ou course totale (loop)
  period: number;
  phase: number;
  mode: MoveMode;
  duty?: number; // blink : fraction de temps active
}

export interface Collider {
  id: number; // unique dans la partie (chunk * 10000 + index)
  kind: ObstacleKind;
  box: Box; // position de repos (statique) ; pour un mobile : position à t = 0 de son mouvement
  swept: Box; // enveloppe de tout le mouvement (= box pour un statique)
  mover?: Mover;
  style: number; // [0, 1) pour la variation visuelle
  rotor?: Rotor;
}

export type PickupType = 'shield' | 'slowmo' | 'magnet' | 'turbo' | 'double';
export const PICKUP_TYPES: PickupType[] = ['shield', 'slowmo', 'magnet', 'turbo', 'double'];
export const PICKUP_LABEL: Record<PickupType, string> = {
  shield: 'Bouclier',
  slowmo: 'Ralenti',
  magnet: 'Aimant',
  turbo: 'Turbo',
  double: 'Score x2',
};

export interface Ring {
  id: number;
  x: number;
  y: number;
  z: number;
  r: number;
}
export interface Pickup {
  id: number;
  type: PickupType;
  x: number;
  y: number;
  z: number;
}
/** Éclat : petit bonus qui balise la trajectoire et sert de monnaie pour le hangar. */
export interface Gem {
  id: number;
  x: number;
  y: number;
  z: number;
}

export interface Chunk {
  index: number;
  z0: number;
  z1: number;
  district: District;
  colliders: Collider[];
  decor: Box[]; // bâtiments d'arrière-plan, sans collision
  rings: Ring[];
  pickups: Pickup[];
  gems: Gem[];
  /** cellules de CELL_LEN mètres -> indices de `colliders` */
  grid: number[][];
}

// ---------------------------------------------------------------------------

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Difficulté de 0 à 1 selon la distance. */
export function difficulty(z: number): number {
  return clamp(z / 9000, 0, 1);
}
/** Largeur minimale de passage garantie (m). */
export function minGap(z: number): number {
  return lerp(15, 6.5, Math.pow(difficulty(z), 0.85));
}
/** Vitesse de croisière (m/s) en fonction de la distance. */
export function baseSpeed(z: number): number {
  // accélère tout au long de la partie (≈ 300 m/s vers 14 km)
  return Math.min(320, 62 + 0.0175 * z);
}

/** Position d'un mobile au temps t (décalage le long de son axe), et actif ou non. */
export function moverOffset(m: Mover, t: number): { off: number; active: boolean } {
  const ph = t / m.period + m.phase;
  switch (m.mode) {
    case 'sine':
      return { off: m.amp * Math.sin(ph * Math.PI * 2), active: true };
    case 'loop': {
      const f = ph - Math.floor(ph);
      return { off: (f - 0.5) * m.amp, active: true };
    }
    case 'blink': {
      const f = ph - Math.floor(ph);
      return { off: 0, active: f < (m.duty ?? 0.5) };
    }
    case 'door': {
      // ouverte -> se ferme -> reste fermée -> se rouvre (0 = ouverte, amp = fermée)
      const f = ph - Math.floor(ph);
      const s = clamp(Math.sin(f * Math.PI * 2) * 1.6 + 0.3, 0, 1);
      return { off: m.amp * s, active: true };
    }
  }
}

/** Boîte courante d'un collider au temps t (null si inactif, ex. laser éteint). */
export function colliderBoxAt(c: Collider, t: number, out?: Box): Box | null {
  if (!c.mover) return c.box;
  const { off, active } = moverOffset(c.mover, t);
  if (!active) return null;
  const b = out ?? { ...c.box };
  b.minX = c.box.minX;
  b.maxX = c.box.maxX;
  b.minY = c.box.minY;
  b.maxY = c.box.maxY;
  b.minZ = c.box.minZ;
  b.maxZ = c.box.maxZ;
  if (c.mover.axis === 'x') {
    b.minX += off;
    b.maxX += off;
  } else {
    b.minY += off;
    b.maxY += off;
  }
  return b;
}

function sweptOf(box: Box, m: Mover): Box {
  let lo: number;
  let hi: number;
  if (m.mode === 'loop') {
    lo = -m.amp / 2;
    hi = m.amp / 2;
  } else if (m.mode === 'door') {
    lo = Math.min(0, m.amp);
    hi = Math.max(0, m.amp);
  } else if (m.mode === 'blink') {
    lo = 0;
    hi = 0;
  } else {
    lo = -Math.abs(m.amp);
    hi = Math.abs(m.amp);
  }
  const s = { ...box };
  if (m.axis === 'x') {
    s.minX += lo;
    s.maxX += hi;
  } else {
    s.minY += lo;
    s.maxY += hi;
  }
  return s;
}

type AddFn = (k: ObstacleKind, b: Box, m?: Mover, r?: Rotor) => void;
/** Quartiers tirés au sort par blocs (le centre-ville ouvre toujours la partie). */
const PERM_LEN = DISTRICT_COUNT - 1;

// ---------------------------------------------------------------------------

export class World {
  readonly seed: number;
  private px: number[] = [];
  private py: number[] = [];
  private vx = 0;
  private vy = 0;
  private chunks = new Map<number, Chunk>();
  private districtCache = new Map<number, District>();

  readonly opts: WorldOptions;
  readonly finishZ: number;

  constructor(seed: number, opts: WorldOptions = {}) {
    this.seed = seed >>> 0;
    this.opts = opts;
    this.finishZ = opts.finishZ ?? Infinity;
    this.px.push(0);
    this.py.push(16);
  }

  // ----- quartiers ---------------------------------------------------------

  districtIndexAt(z: number): District {
    const k = Math.max(0, Math.floor(z / DISTRICT_LEN));
    const cached = this.districtCache.get(k);
    if (cached !== undefined) return cached;
    let d: District;
    if (k === 0) d = District.Downtown;
    else {
      const block = Math.floor((k - 1) / PERM_LEN);
      const perm = this.districtPerm(block);
      d = perm[(k - 1) % PERM_LEN];
    }
    this.districtCache.set(k, d);
    return d;
  }

  private districtPerm(block: number): District[] {
    const rng = new Rng(hash2(this.seed, 7700 + block));
    const arr = [District.Industrial, District.Canyon, District.Metro, District.Port, District.Night, District.Desert];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    // éviter deux fois le même quartier d'affilée entre deux blocs
    const prevLast = block === 0 ? District.Downtown : this.districtPerm(block - 1)[PERM_LEN - 1];
    if (arr[0] === prevLast) [arr[0], arr[1]] = [arr[1], arr[0]];
    return arr;
  }

  districtDef(z: number): DistrictDef {
    return DISTRICTS[this.districtIndexAt(z)];
  }

  // ----- chemin navigable -----------------------------------------------------

  // ----- séquences (level design) -------------------------------------------

  private segs: Segment[] = [];
  private segRng: Rng = new Rng(1);

  /** Séquence couvrant z (générées dans l'ordre, de façon déterministe). */
  segmentAt(z: number): Segment {
    if (!this.segs.length) this.segRng = new Rng(hash2(this.seed, 5));
    while (!this.segs.length || this.segs[this.segs.length - 1].z1 <= z) this.pushSegment();
    let lo = 0;
    let hi = this.segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.segs[mid].z1 <= z) lo = mid + 1;
      else hi = mid;
    }
    return this.segs[lo];
  }

  private pushSegment() {
    const r = this.segRng;
    const prev = this.segs[this.segs.length - 1];
    const z0 = prev ? prev.z1 : 0;
    const index = this.segs.length;
    const def = this.districtDef(z0 + 1);
    const tunnel = def.ceiling !== undefined || this.districtDef(z0 + 400).ceiling !== undefined;
    const baseX = clamp((prev?.baseX ?? 0) + r.range(-14, 14), -45, 45);
    const yLo = Math.max(def.yMin, 9);
    const baseY = tunnel ? 8.3 : r.range(yLo + 2, Math.max(yLo + 2.5, def.yMax - 4));
    const breather = !prev || prev.pattern !== 'breather';
    if (breather) {
      const len = index === 0 ? 260 : r.range(90, 150);
      this.segs.push({ index, z0, z1: z0 + len, pattern: 'breather', axis: 'none', amp: 0, lambda: 100, baseX, baseY, first: z0 });
      return;
    }
    const pattern = r.weighted(def.patterns) as Pattern;
    const diff = difficulty(z0);
    // rythme calé sur le temps : un élément toutes les ~0,8 s au début, ~0,5 s à la fin
    const spacing = clamp(baseSpeed(z0) * lerp(0.85, 0.5, diff), 42, 150);
    const lambda = spacing * 2;
    const slope = Math.min(def.maxSlope, 0.36);
    const maxAmp = ((slope * lambda) / (2 * Math.PI)) * 0.8;
    let axis: Segment['axis'] = 'none';
    let amp = 0;
    if (pattern === 'gates' || pattern === 'blockwall' || pattern === 'containers' || pattern === 'slalom') {
      axis = 'x';
      amp = Math.min(maxAmp, r.range(5, 11));
    } else if (pattern === 'corridor' || pattern === 'gantries' || pattern === 'field') {
      axis = 'x';
      amp = Math.min(maxAmp, r.range(1.5, 4.5));
    } else if ((pattern === 'slots' || pattern === 'overunder') && !tunnel) {
      axis = 'y';
      amp = Math.min(maxAmp * 0.7, r.range(4, 7), (def.yMax - def.yMin) / 2);
    } else if (pattern === 'columns' || pattern === 'rotors') {
      axis = 'x';
      amp = Math.min(maxAmp, r.range(2, 5));
    }
    const count = r.int(4, 7);
    const first = z0 + lambda / 4;
    const z1 = first + (count - 1) * spacing + spacing * 0.6;
    this.segs.push({ index, z0, z1, pattern, axis, amp, lambda, baseX, baseY: tunnel ? 8.3 : clamp(baseY, yLo + amp + 1, def.yMax), first });
  }

  private extendPath(toZ: number): void {
    const need = Math.ceil(toZ / PATH_STEP) + 2;
    while (this.px.length < need) {
      const i = this.px.length;
      const z = i * PATH_STEP;
      const cur = this.districtDef(z);
      const ahead = this.districtDef(z + 320);
      const slope = Math.min(cur.maxSlope, ahead.maxSlope);
      const maxStep = slope * PATH_STEP;
      const gHalf = minGap(z + 320) / 2;
      // cible donnée par la séquence (ondulation calée sur les éléments)
      const zt = z + 12;
      const seg = this.segmentAt(zt);
      const w = seg.axis === 'none' ? 0 : seg.amp * Math.sin(((zt - seg.first) / seg.lambda) * Math.PI * 2 + Math.PI / 2);
      let tx = seg.baseX + (seg.axis === 'x' ? w : 0);
      let ty = seg.baseY + (seg.axis === 'y' ? w : 0);
      const tunnelSoon = ahead.ceiling !== undefined || cur.ceiling !== undefined;
      if (tunnelSoon) ty = 8.3;
      ty = Math.max(ty, gHalf + 1);
      void tx;
      const dvx = clamp((tx - this.px[i - 1]) * 0.45, -maxStep, maxStep);
      this.vx += clamp(dvx - this.vx, -maxStep * 0.4, maxStep * 0.4);
      const maxStepY = maxStep * 0.8;
      const dvy = clamp((ty - this.py[i - 1]) * 0.45, -maxStepY, maxStepY);
      this.vy += clamp(dvy - this.vy, -maxStepY * 0.4, maxStepY * 0.4);
      const x = this.px[i - 1] + this.vx;
      let y = this.py[i - 1] + this.vy;
      y = clamp(y, Math.max(gHalf + 0.6, 4), 60);
      if (cur.ceiling !== undefined) y = Math.min(y, cur.ceiling - minGap(z) / 2 - 0.4);
      this.px.push(x);
      this.py.push(y);
    }
  }

  /** Plafond du couloir (suit le chemin, plafonné). */
  ceilingAt(z: number): number {
    const def = this.districtDef(z);
    return Math.min(def.ceiling ?? SOFT_CEILING, this.pathAt(z).y + CEIL_ABOVE_PATH);
  }

  pathAt(z: number): { x: number; y: number } {
    const zz = Math.max(0, z);
    this.extendPath(zz + PATH_STEP * 2);
    const f = zz / PATH_STEP;
    const i = Math.floor(f);
    const t = f - i;
    return { x: lerp(this.px[i], this.px[i + 1], t), y: lerp(this.py[i], this.py[i + 1], t) };
  }

  /** Min/max du chemin sur [z0, z1]. */
  pathRange(z0: number, z1: number) {
    const a = this.pathAt(z0);
    const b = this.pathAt(z1);
    let minX = Math.min(a.x, b.x);
    let maxX = Math.max(a.x, b.x);
    let minY = Math.min(a.y, b.y);
    let maxY = Math.max(a.y, b.y);
    const i0 = Math.ceil(Math.max(0, z0) / PATH_STEP);
    const i1 = Math.floor(Math.max(0, z1) / PATH_STEP);
    for (let i = i0; i <= i1; i++) {
      minX = Math.min(minX, this.px[i]);
      maxX = Math.max(maxX, this.px[i]);
      minY = Math.min(minY, this.py[i]);
      maxY = Math.max(maxY, this.py[i]);
    }
    return { minX, maxX, minY, maxY };
  }

  /** Tube libre garanti autour du chemin pour un obstacle couvrant [z0, z1]. */
  safeBox(z0: number, z1: number): Box {
    const g = Math.max(minGap(z0), minGap(z1)) / 2;
    const r = this.pathRange(z0 - SAFE_MARGIN_Z, z1 + SAFE_MARGIN_Z);
    return makeBox(r.minX - g, r.minY - g, z0 - SAFE_MARGIN_Z, r.maxX + g, r.maxY + g, z1 + SAFE_MARGIN_Z);
  }

  // ----- tronçons --------------------------------------------------------------

  getChunk(index: number): Chunk {
    let c = this.chunks.get(index);
    if (!c) {
      c = this.generateChunk(index);
      this.chunks.set(index, c);
    }
    return c;
  }

  peekChunk(index: number): Chunk | undefined {
    return this.chunks.get(index);
  }

  /** Libère les tronçons hors de [minIndex, maxIndex]. */
  prune(minIndex: number, maxIndex: number): void {
    for (const k of this.chunks.keys()) if (k < minIndex || k > maxIndex) this.chunks.delete(k);
  }

  private generateChunk(index: number): Chunk {
    const z0 = index * CHUNK_LEN;
    const z1 = z0 + CHUNK_LEN;
    this.extendPath(z1 + 40);
    const rng = new Rng(hash2(this.seed, 100_000 + index));
    const district = this.districtIndexAt(z0 + 1);
    const chunk: Chunk = {
      index,
      z0,
      z1,
      district,
      colliders: [],
      decor: [],
      rings: [],
      pickups: [],
      gems: [],
      grid: Array.from({ length: CELLS_PER_CHUNK }, () => []),
    };
    let nextId = index * 10000;
    const add: AddFn = (kind, box, mover, rotor) => {
      if (box.maxZ > z1) box.maxZ = z1;
      if (box.minZ < z0) box.minZ = z0;
      if (box.maxZ - box.minZ < 0.3) return;
      let swept = mover ? sweptOf(box, mover) : box;
      if (rotor) {
        const r = rotor.halfLen + rotor.halfThick;
        swept = makeBox(rotor.cx - r, rotor.cy - r, box.minZ, rotor.cx + r, rotor.cy + r, box.maxZ);
      }
      chunk.colliders.push({ id: nextId++, kind, box, swept, mover, rotor, style: rng.float() });
    };

    this.buildWalls(chunk, rng, add);
    this.buildObstacles(chunk, rng, add, z0 + (index === 0 ? 260 : 0), Math.min(z1, this.finishZ - 70));
    this.buildCollectables(chunk);

    // grille spatiale
    chunk.colliders.forEach((c, i) => {
      const a = clamp(Math.floor((c.swept.minZ - z0) / CELL_LEN), 0, CELLS_PER_CHUNK - 1);
      const b = clamp(Math.floor((c.swept.maxZ - z0 - 1e-6) / CELL_LEN), 0, CELLS_PER_CHUNK - 1);
      for (let k = a; k <= b; k++) chunk.grid[k].push(i);
    });
    return chunk;
  }

  /** Pâtés de maisons alignés des deux côtés, rues transversales, hauteurs cohérentes par îlot. */
  private buildWalls(chunk: Chunk, _rng: Rng, add: AddFn) {
    let z = chunk.z0;
    while (z < chunk.z1) {
      const def = this.districtDef(z + 0.01);
      const tunnel = def.ceiling !== undefined;
      const boundary = (Math.floor(z / DISTRICT_LEN) + 1) * DISTRICT_LEN;
      const pitch = def.pitch;
      const blk = Math.floor(z / pitch);
      const street = tunnel ? 0 : 11;
      const bz0 = blk * pitch;
      const bz1 = Math.min(bz0 + pitch - street, boundary, chunk.z1);
      const segEnd = Math.min(bz0 + pitch, boundary, chunk.z1);
      if (z < bz1) {
        for (const side of [-1, 1]) {
          const br = new Rng(hash2(this.seed, 300_000 + blk * 2 + (side > 0 ? 1 : 0)));
          const baseH = tunnel ? def.ceiling! + 1 : br.range(def.wallH[0], def.wallH[1]);
          // lots réguliers : 2 à 4 par îlot
          const lots = tunnel ? 1 : br.int(2, 4);
          const lotLen = (pitch - street) / lots;
          for (let li = 0; li < lots; li++) {
            const lz0 = Math.max(z, bz0 + li * lotLen);
            const lz1 = Math.min(bz1, bz0 + (li + 1) * lotLen - (tunnel ? 0 : 0.6));
            const h = tunnel ? baseH : baseH * br.range(0.8, 1.15) * (li === 0 && br.chance(0.4) ? 1.4 : 1);
            const depth = br.range(20, 34);
            if (lz1 - lz0 < 1) continue;
            const prr = this.pathRange(lz0 - 2, lz1 + 2);
            const hw = Math.min(def.halfW, this.districtDef(lz1 - 0.01).halfW);
            if (side < 0) {
              const inner = prr.minX - hw;
              add('wall', makeBox(inner - depth, 0, lz0, inner, h, lz1));
              if (!tunnel) chunk.decor.push(makeBox(inner - depth - br.range(28, 46), 0, lz0, inner - depth - 3, h * br.range(1.1, 2) + 12, lz1));
            } else {
              const inner = prr.maxX + hw;
              add('wall', makeBox(inner, 0, lz0, inner + depth, h, lz1));
              if (!tunnel) chunk.decor.push(makeBox(inner + depth + 3, 0, lz0, inner + depth + br.range(28, 46), h * br.range(1.1, 2) + 12, lz1));
            }
            if (tunnel && side > 0) {
              add('ceiling', makeBox(prr.minX - hw - 2, def.ceiling!, lz0, prr.maxX + hw + 2, def.ceiling! + 4, lz1));
            }
          }
        }
      }
      z = Math.max(segEnd, z + 0.5);
    }
  }

  /** Découpe `box` pour qu'elle n'empiète pas sur `safe`. `axes` : axes de découpe autorisés. */
  private carve(box: Box, safe: Box, axes: 'x' | 'y' | 'xy', minThick = 0.6): Box | null {
    if (!boxesOverlap(box, safe)) return box;
    const options: { b: Box; loss: number }[] = [];
    if (axes !== 'y') {
      if (safe.minX - box.minX >= minThick) options.push({ b: { ...box, maxX: safe.minX }, loss: box.maxX - safe.minX });
      if (box.maxX - safe.maxX >= minThick) options.push({ b: { ...box, minX: safe.maxX }, loss: safe.maxX - box.minX });
    }
    if (axes !== 'x') {
      if (safe.minY - box.minY >= minThick) options.push({ b: { ...box, maxY: safe.minY }, loss: box.maxY - safe.minY });
      if (box.maxY - safe.maxY >= minThick) options.push({ b: { ...box, minY: safe.maxY }, loss: safe.maxY - box.minY });
    }
    if (!options.length) return null;
    options.sort((a, b) => a.loss - b.loss);
    return options[0].b;
  }

  private buildObstacles(chunk: Chunk, _rng: Rng, add: AddFn, zStart: number, zEnd: number) {
    // on parcourt les séquences qui touchent ce tronçon et on pose leurs éléments
    let seg = this.segmentAt(chunk.z0);
    while (seg.z0 < zEnd) {
      if (seg.pattern !== 'breather') {
        const spacing = seg.lambda / 2;
        for (let k = 0; ; k++) {
          const z = seg.first + k * spacing;
          if (z >= seg.z1 - 1) break;
          if (z < Math.max(chunk.z0, zStart) || z >= zEnd - 10 || z >= chunk.z1 - 10) continue;
          const rng = new Rng(hash2(this.seed, seg.index * 131 + k * 7 + 1));
          this.placeElement(seg, k, z, Math.min(zEnd, chunk.z1), rng, add);
        }
      }
      seg = this.segmentAt(seg.z1 + 0.01);
    }
  }

  /** Un élément d'une séquence (k = rang dans la séquence, pour alterner). */
  private placeElement(seg: Segment, k: number, z: number, zMax: number, rng: Rng, add: AddFn) {
    const def = this.districtDef(z);
    const p = this.pathAt(z);
    const halfW = def.halfW;
    const pr = this.pathRange(z - 3, z + 8);
    const L = pr.minX - halfW - 8;
    const R = pr.maxX + halfW + 8;
    const top = this.wallTop(z, def);
    const tpl = (t: ObstacleTemplate) => this.placeTemplate(t, z, zMax, def, rng, add);
    switch (seg.pattern) {
      case 'slalom': {
        // demi-murs en alternance : le tracé ondule, on passe à droite puis à gauche
        const d = 3;
        const safe = this.safeBox(z, z + d);
        if (k % 2 === 0) add('slit', makeBox(L, 0, z, safe.minX - rng.range(0, 1.5), top, z + d));
        else add('slit', makeBox(safe.maxX + rng.range(0, 1.5), 0, z, R, top, z + d));
        break;
      }
      case 'corridor': {
        // tranchée : deux longs blocs qui serrent le tracé (frôlements garantis)
        const len = Math.min(seg.lambda * 0.3, 36, zMax - z);
        if (len < 6) break;
        const safe = this.safeBox(z, z + len);
        const m = rng.range(0.2, 1.6);
        const h = Math.min(top, safe.maxY + rng.range(2, 6));
        add('block', makeBox(L, 0, z, safe.minX - m, h, z + len));
        add('block', makeBox(safe.maxX + m, 0, z, R, h, z + len));
        if (safe.minY > 2.5 && rng.chance(0.5)) add('block', makeBox(safe.minX - m, 0, z, safe.maxX + m, safe.minY - rng.range(0.3, 1.2), z + len));
        break;
      }
      case 'field':
        tpl('cubes');
        break;
      case 'cranes':
        tpl('crane');
        break;
      case 'gantries':
        tpl('gantry');
        break;
      case 'crushers': {
        // presses : une mâchoire monte du sol, l'autre descend, jusqu'au bord du tube libre
        const d = 3;
        const safe = this.safeBox(z, z + d);
        const period = rng.range(2.2, 3.4);
        const phase = rng.float();
        const lo = safe.minY;
        if (lo > 1.2) add('door', makeBox(L, -lo, z, R, 0, z + d), { axis: 'y', amp: lo, period, phase, mode: 'door' });
        const hi = top - safe.maxY;
        if (hi > 1) add('door', makeBox(L, top, z, R, top + hi, z + d), { axis: 'y', amp: -hi, period, phase, mode: 'door' });
        break;
      }
      case 'gates':
        tpl(k % 2 === 0 ? 'holeSq' : 'holeV');
        break;
      case 'slots':
        tpl('holeH');
        break;
      case 'lasers':
        tpl('laser');
        break;
      case 'trains':
        tpl('train');
        break;
      case 'doors':
        tpl('door');
        break;
      case 'drones':
        tpl('drone');
        break;
      case 'rotors':
        this.rotorSide = k % 2;
        tpl('rotor');
        break;
      case 'overunder': {
        // mur bas (passer dessus) ou mur haut (passer dessous), en alternance
        const d = 2.5;
        const safe = this.safeBox(z, z + d);
        if (k % 2 === 0) {
          if (safe.minY > 1) add('slit', makeBox(L, 0, z, R, safe.minY, z + d));
        } else add('slit', makeBox(L, safe.maxY, z, R, top, z + d));
        break;
      }
      case 'columns': {
        // forêt de colonnes en quinconce, alignées sur une grille
        const pitch = 8;
        for (let row = 0; row < 2; row++) {
          const zz = z + row * (seg.lambda / 4);
          if (zz + 3 > zMax) break;
          const off = ((k * 2 + row) % 2) * (pitch / 2);
          const h = def.ceiling ?? 110;
          for (let x = Math.floor((L - p.x) / pitch) * pitch + p.x + off; x < R; x += pitch) {
            const b = makeBox(x - 1.3, 0, zz, x + 1.3, h, zz + 2.6);
            const c = this.carve(b, this.safeBox(b.minZ, b.maxZ), 'x', 0.8);
            if (c) add('pillar', c);
          }
        }
        break;
      }
      case 'blockwall': {
        // mur de blocs avec une ouverture (et quelques blocs manquants)
        const cell = 4.5;
        const d = 3;
        const safe = this.safeBox(z, z + d);
        const yTop = top;
        for (let x = L; x < R; x += cell)
          for (let y = 0; y < yTop; y += cell) {
            const b = makeBox(x + 0.25, y + 0.25, z, x + cell - 0.25, Math.min(yTop, y + cell) - 0.25, z + d);
            if (boxesOverlap(b, safe)) continue;
            if (rng.chance(0.08)) continue;
            add('cube', b);
          }
        break;
      }
      case 'containers': {
        // mur de conteneurs empilés, avec un passage
        const d = 2.5;
        const safe = this.safeBox(z, z + d);
        const layers = rng.int(3, 5);
        for (let l = 0; l < layers; l++) {
          const shift = (l % 2) * 6;
          for (let x = L - shift; x < R; x += 12.4) {
            const b = makeBox(x, l * 2.6, z, x + 12, l * 2.6 + 2.55, z + d);
            const c = this.carve(b, safe, 'x', 2);
            if (c) add('container', c);
          }
        }
        break;
      }
    }
  }

  private rotorSide = 0;

  /** Sommet des murs d'obstacles : juste au-dessus du plafond de vol (inutile de boucher tout le ciel). */
  private wallTop(z: number, def: DistrictDef): number {
    if (def.ceiling !== undefined) return def.ceiling;
    const r = this.pathRange(z - 6, z + 12);
    return Math.min(78, r.maxY + CEIL_ABOVE_PATH + 5);
  }

  /** Pose un gabarit d'obstacle à z. Retourne sa profondeur (m). */
  private placeTemplate(
    tpl: ObstacleTemplate,
    z: number,
    zMax: number,
    def: DistrictDef,
    rng: Rng,
    add: AddFn,
  ): number {
    const p = this.pathAt(z);
    const halfW = def.halfW;
    const L = p.x - halfW - 6;
    const R = p.x + halfW + 6;
    const ceil = def.ceiling ?? 90;
    const put = (kind: ObstacleKind, b: Box, axes: 'x' | 'y' | 'xy') => {
      if (b.maxZ > zMax) b.maxZ = zMax;
      const safe = this.safeBox(b.minZ, b.maxZ);
      const c = this.carve(b, safe, axes);
      if (c) add(kind, c);
    };
    const putMover = (kind: ObstacleKind, b: Box, m: Mover) => {
      if (b.maxZ > zMax) b.maxZ = zMax;
      const safe = this.safeBox(b.minZ, b.maxZ);
      if (boxesOverlap(sweptOf(b, m), safe)) return false;
      add(kind, b, m);
      return true;
    };
    const g = minGap(z);
    const addRotor = (b: Box, r: Rotor) => add('rotor', b, undefined, r);

    switch (tpl) {
      case 'beam': {
        const d = rng.range(3, 9);
        const th = rng.range(1.8, 4);
        // hauteur : tantôt sous le chemin, tantôt dessus, tantôt en plein dedans (sera découpée)
        const y = clamp(p.y + rng.range(-12, 12), 1.5, ceil - th - 0.5);
        put('beam', makeBox(L, y, z, R, y + th, z + d), 'y');
        return d;
      }
      case 'pillar': {
        const d = rng.range(3, 7);
        const w = rng.range(2.5, 7);
        const cx = p.x + rng.range(-halfW * 0.9, halfW * 0.9);
        const h = def.ceiling ?? rng.range(30, 110);
        put('pillar', makeBox(cx - w / 2, 0, z, cx + w / 2, h, z + d), 'x');
        if (rng.chance(0.5)) {
          const cx2 = p.x + rng.range(-halfW * 0.9, halfW * 0.9);
          if (Math.abs(cx2 - cx) > w + 3) put('pillar', makeBox(cx2 - w / 2, 0, z, cx2 + w / 2, h, z + d), 'x');
        }
        return d;
      }
      case 'block': {
        const n = rng.int(1, 3);
        let d = 0;
        for (let i = 0; i < n; i++) {
          const w = rng.range(4, 11);
          const h = rng.range(2.5, 7);
          const dd = rng.range(2, 6);
          const cx = p.x + rng.range(-halfW, halfW);
          const top = def.ceiling !== undefined && rng.chance(0.6);
          const cy = top ? ceil - h / 2 : clamp(p.y + rng.range(-10, 10), h / 2 + 1, ceil - h / 2 - 1);
          const zz = z + rng.range(0, 6);
          put('block', makeBox(cx - w / 2, cy - h / 2, zz, cx + w / 2, cy + h / 2, zz + dd), 'xy');
          d = Math.max(d, zz + dd - z);
        }
        return d;
      }
      case 'holeH':
      case 'holeV':
      case 'holeSq': {
        // mur plein, percé d'un trou qui contient toujours le tube libre
        const d = rng.range(1.5, 3);
        const safe = this.safeBox(z, z + d);
        const pr = this.pathRange(z - 2, z + d + 2);
        const WL = pr.minX - halfW - 8;
        const WR = pr.maxX + halfW + 8;
        const top = this.wallTop(z, def);
        let ex0: number, ex1: number, ey0: number, ey1: number;
        if (tpl === 'holeH') {
          ex0 = rng.range(4, 14);
          ex1 = rng.range(4, 14);
          ey0 = rng.range(0, 0.8);
          ey1 = rng.range(0, 0.8);
        } else if (tpl === 'holeV') {
          ex0 = rng.range(0, 0.8);
          ex1 = rng.range(0, 0.8);
          ey0 = rng.range(3, 12);
          ey1 = rng.range(3, 12);
        } else {
          ex0 = rng.range(0, 1.2);
          ex1 = rng.range(0, 1.2);
          ey0 = rng.range(0, 1.2);
          ey1 = rng.range(0, 1.2);
        }
        const hx0 = safe.minX - ex0;
        const hx1 = safe.maxX + ex1;
        const hy0 = Math.max(0, safe.minY - ey0);
        const hy1 = Math.min(top, safe.maxY + ey1);
        add('slit', makeBox(WL, 0, z, hx0, top, z + d));
        add('slit', makeBox(hx1, 0, z, WR, top, z + d));
        if (hy0 > 0.4) add('slit', makeBox(hx0, 0, z, hx1, hy0, z + d));
        if (top - hy1 > 0.4) add('slit', makeBox(hx0, hy1, z, hx1, top, z + d));
        return d + 6;
      }
      case 'rotor': {
        const n = 1;
        let zz = z;
        for (let i = 0; i < n; i++) {
          const dz = 1.4;
          const safe = this.safeBox(zz, zz + dz);
          const pc = { x: (safe.minX + safe.maxX) / 2, y: (safe.minY + safe.maxY) / 2 };
          const gh = Math.max(safe.maxX - safe.minX, safe.maxY - safe.minY) / 2;
          // moyeu hors du tube libre ; la barre balaie tout le tube
          const ang = this.rotorSide === 0 ? rng.range(0.25, 0.6) : Math.PI - rng.range(0.25, 0.6);
          const dist = gh * 1.42 + 1.6 + rng.range(0, 3);
          const cx = pc.x + Math.cos(ang) * dist;
          let cy = pc.y + Math.sin(ang) * dist;
          if (cy > ceil - 1.5) cy = ceil - 1.5;
          const halfLen = dist + gh + rng.range(2, 6);
          const rotor: Rotor = {
            cx,
            cy,
            halfLen,
            halfThick: 0.5,
            omega: (rng.chance(0.5) ? 1 : -1) * lerp(1.1, 2.3, difficulty(z)) * rng.range(0.85, 1.15),
            phase: rng.float() * Math.PI * 2,
          };
          const hub = makeBox(cx - 1.1, cy - 1.1, zz - 0.3, cx + 1.1, cy + 1.1, zz + dz + 0.3);
          if (boxesOverlap(hub, safe)) continue;
          add('hub', hub);
          const bar = makeBox(cx - halfLen, cy - rotor.halfThick, zz, cx + halfLen, cy + rotor.halfThick, zz + dz);
          addRotor(bar, rotor);
          zz += rng.range(10, 18);
        }
        return zz - z + 2;
      }
      case 'cubes': {
        const n = rng.int(3, 7);
        let dmax = 0;
        for (let i = 0; i < n; i++) {
          const sz = rng.range(2.5, 6);
          const cx = p.x + rng.range(-halfW * 0.9, halfW * 0.9);
          const cy = clamp(p.y + rng.range(-9, 9), sz / 2 + 0.5, ceil - sz / 2 - 0.5);
          const zz = z + rng.range(0, 22);
          put('cube', makeBox(cx - sz / 2, cy - sz / 2, zz, cx + sz / 2, cy + sz / 2, zz + sz), 'xy');
          dmax = Math.max(dmax, zz + sz - z);
        }
        return dmax;
      }
      case 'slit': {
        // mur percé d'une ouverture qui contient le tube libre
        const d = rng.range(2, 4);
        const safe = this.safeBox(z, z + d);
        const extraX = rng.range(0, 5);
        const extraY = rng.range(0, 4);
        const hx0 = safe.minX - extraX * rng.float();
        const hx1 = safe.maxX + extraX * rng.float();
        const hy0 = Math.max(0, safe.minY - extraY * rng.float());
        const hy1 = safe.maxY + extraY * rng.float();
        const top = Math.min(ceil, hy1 + rng.range(4, 14));
        add('slit', makeBox(L, 0, z, hx0, top, z + d));
        add('slit', makeBox(hx1, 0, z, R, top, z + d));
        if (hy0 > 0.6) add('slit', makeBox(hx0, 0, z, hx1, hy0, z + d));
        if (top - hy1 > 0.6) add('slit', makeBox(hx0, hy1, z, hx1, top, z + d));
        return d;
      }
      case 'containers': {
        let d = 0;
        const rows = rng.int(2, 5);
        for (let i = 0; i < rows; i++) {
          const long = rng.chance(0.5);
          const w = long ? 2.5 : rng.chance(0.5) ? 6 : 12;
          const dd = long ? rng.chance(0.5) ? 6 : 12 : 2.5;
          const stack = rng.int(1, 4);
          const cx = p.x + rng.range(-halfW, halfW);
          const zz = z + rng.range(0, 14);
          put('container', makeBox(cx - w / 2, 0, zz, cx + w / 2, stack * 2.6, zz + dd), 'xy');
          d = Math.max(d, zz + dd - z);
        }
        return d;
      }
      case 'gantry': {
        // portique : deux jambes, une traverse au ras du tube, parfois un seuil au sol
        const d = rng.range(3, 4.5);
        const safe = this.safeBox(z, z + d);
        const legW = rng.range(2.4, 4);
        const x0 = safe.minX - rng.range(0.3, 5);
        const x1 = safe.maxX + rng.range(0.3, 5);
        const top = this.wallTop(z, def);
        const beamY = Math.min(top - 1, safe.maxY + rng.range(0.2, 2.5));
        add('gantry', makeBox(x0 - legW, 0, z, x0, top, z + d));
        add('gantry', makeBox(x1, 0, z, x1 + legW, top, z + d));
        if (top - beamY > 1) add('gantry', makeBox(x0, beamY, z, x1, top, z + d));
        if (safe.minY > 2.2 && rng.chance(0.6)) add('gantry', makeBox(x0, 0, z, x1, safe.minY - rng.range(0.2, 1.2), z + d));
        // les bas-côtés restent ouverts ou se ferment selon la difficulté
        if (rng.chance(0.25 + 0.5 * difficulty(z))) {
          add('slit', makeBox(L, 0, z + 0.4, x0 - legW, top * rng.range(0.35, 0.8), z + d - 0.4));
          add('slit', makeBox(x1 + legW, 0, z + 0.4, R, top * rng.range(0.35, 0.8), z + d - 0.4));
        }
        return d;
      }
      case 'drone': {
        const n = rng.int(1, 3);
        for (let i = 0; i < n; i++) {
          const s = rng.range(1.6, 2.6);
          const zz = z + i * rng.range(6, 14);
          const safe = this.safeBox(zz, zz + s);
          const axis = rng.chance(0.5) ? 'x' : 'y';
          const amp = rng.range(2, 6);
          // on place le drone d'un côté du tube libre, hors de son enveloppe
          let b: Box;
          if (axis === 'x') {
            const left = rng.chance(0.5);
            const cy = clamp(p.y + rng.range(-6, 6), s + 1, ceil - s - 1);
            const cx = left ? safe.minX - amp - s / 2 - 0.2 : safe.maxX + amp + s / 2 + 0.2;
            b = makeBox(cx - s / 2, cy - s / 2, zz, cx + s / 2, cy + s / 2, zz + s);
          } else {
            const below = rng.chance(0.4) && safe.minY > amp * 2 + s + 1;
            const cx = p.x + rng.range(-g, g);
            const cy = below ? safe.minY - amp - s / 2 - 0.2 : safe.maxY + amp + s / 2 + 0.2;
            b = makeBox(cx - s / 2, cy - s / 2, zz, cx + s / 2, cy + s / 2, zz + s);
          }
          if (b.maxY < ceil) putMover('drone', b, { axis, amp, period: rng.range(1.6, 3.2), phase: rng.float(), mode: 'sine' });
        }
        return n * 8;
      }
      case 'train': {
        const d = rng.range(3.2, 4);
        const h = 3.4;
        const safe = this.safeBox(z, z + d);
        let y0: number;
        if (safe.minY > h + 1.2) y0 = rng.range(0.8, safe.minY - h - 0.2);
        else y0 = safe.maxY + 1 + rng.range(0, 6);
        if (y0 + h > ceil) return 4;
        const len = rng.range(30, 60);
        const travel = (R - L) + len + 80;
        // rail aérien
        put('beam', makeBox(L - 20, y0 - 0.9, z + 0.6, R + 20, y0 - 0.3, z + d - 0.6), 'y');
        putMover('train', makeBox(p.x - len / 2, y0, z, p.x + len / 2, y0 + h, z + d), {
          axis: 'x',
          amp: travel,
          period: rng.range(2.5, 4.5),
          phase: rng.float(),
          mode: 'loop',
        });
        return d;
      }
      case 'laser': {
        const d = 0.5;
        const safe = this.safeBox(z, z + d);
        const levels = rng.int(3, 6);
        const step = rng.range(2.2, 3.4);
        const base = rng.range(1, 3);
        const period = rng.range(1.4, 2.2);
        for (let i = 0; i < levels; i++) {
          const y = base + i * step;
          if (y + 0.3 > ceil) break;
          const b = makeBox(L, y, z, R, y + 0.3, z + d);
          const phase = (i % 2) * 0.5;
          // les segments hors du tube libre : on coupe le laser autour du tube
          if (boxesOverlap(b, safe)) {
            const lb = makeBox(L, y, z, safe.minX, y + 0.3, z + d);
            const rb = makeBox(safe.maxX, y, z, R, y + 0.3, z + d);
            if (lb.maxX - lb.minX > 1) putMover('laser', lb, { axis: 'x', amp: 0, period, phase, mode: 'blink', duty: 0.5 });
            if (rb.maxX - rb.minX > 1) putMover('laser', rb, { axis: 'x', amp: 0, period, phase, mode: 'blink', duty: 0.5 });
          } else putMover('laser', b, { axis: 'x', amp: 0, period, phase, mode: 'blink', duty: 0.5 });
        }
        return d + 2;
      }
      case 'crane': {
        // grue : tour sur un bas-côté, flèche fixe au ras du tube, charge qui va et vient à côté du tube
        const d = 3;
        const tw = 3;
        const side = rng.chance(0.5) ? -1 : 1;
        const safe = this.safeBox(z - 2, z + d + 2);
        const top = this.wallTop(z, def);
        const jibY = Math.min(top - 2.4, safe.maxY + rng.range(0.4, 3));
        if (jibY < safe.maxY + 0.2) return d;
        const tx = side < 0 ? L + 4 : R - 4;
        add('crane', makeBox(tx - tw / 2, 0, z, tx + tw / 2, jibY + 7, z + d));
        add('crane', makeBox(Math.min(tx, side < 0 ? safe.maxX + 6 : safe.minX - 6), jibY, z, Math.max(tx, side < 0 ? safe.maxX + 6 : safe.minX - 6), jibY + 2.2, z + d));
        // charge suspendue : elle balaie le bas-côté jusqu'au bord du tube libre
        const w = rng.range(3.5, 5.5);
        const amp = rng.range(2.5, 6);
        const cx = side < 0 ? safe.minX - amp - w / 2 - 0.3 : safe.maxX + amp + w / 2 + 0.3;
        const low = Math.max(0.8, safe.minY - rng.range(1, 6));
        putMover('crane', makeBox(cx - w / 2, low, z - 0.5, cx + w / 2, jibY, z + d + 0.5), {
          axis: 'x',
          amp,
          period: rng.range(2.6, 4.2),
          phase: rng.float(),
          mode: 'sine',
        });
        return d + 2;
      }
      case 'door': {
        const d = rng.range(1.5, 3);
        const safe = this.safeBox(z, z + d);
        const top = ceil;
        const period = rng.range(2.4, 3.6);
        const phase = rng.float();
        // panneau gauche : ouvert = rentré dans le mur, fermé = bord au tube libre
        const lw = halfW + 6;
        const leftClosedEdge = safe.minX;
        const lOpen = makeBox(leftClosedEdge - lw - (leftClosedEdge - L), 0, z, L, top, z + d);
        putMover('door', lOpen, { axis: 'x', amp: leftClosedEdge - L, period, phase, mode: 'door' });
        const rightClosedEdge = safe.maxX;
        const rOpen = makeBox(R, 0, z, R + lw + (R - rightClosedEdge), top, z + d);
        putMover('door', rOpen, { axis: 'x', amp: -(R - rightClosedEdge), period, phase, mode: 'door' });
        return d + 3;
      }
    }
  }

  /**
   * Anneaux, éclats et bonus, posés séquence par séquence (donc identiques quel que soit
   * le tronçon généré en premier). Les éclats balisent la trajectoire sûre dans les
   * séquences d'obstacles ; dans les respirations ils dessinent des vagues à suivre.
   */
  private buildCollectables(chunk: Chunk) {
    let seg = this.segmentAt(chunk.z0);
    while (seg.z0 < chunk.z1) {
      this.segmentItems(seg, chunk);
      seg = this.segmentAt(seg.z1 + 0.01);
    }
  }

  private segmentItems(seg: Segment, chunk: Chunk) {
    const rng = new Rng(hash2(this.seed, 40_000 + seg.index));
    let n = seg.index * 256;
    const here = (z: number) => z >= chunk.z0 && z < chunk.z1 && z > 90 && z < this.finishZ - 40;
    const gem = (x: number, y: number, z: number) => {
      const id = n++;
      if (here(z)) chunk.gems.push({ id, x, y, z });
    };
    const lateral = (z: number) => Math.max(0, Math.min(this.districtDef(z).halfW, this.districtDef(z + 60).halfW) - 5);
    const tunnel = (z: number) => this.districtDef(z).ceiling !== undefined || this.districtDef(z + 40).ceiling !== undefined;

    if (seg.pattern !== 'breather') {
      // fil d'éclats entre les éléments : toujours au début de partie, souvent ensuite
      if (seg.z0 < 2500 || rng.chance(0.65)) {
        const spacing = seg.lambda / 2;
        for (let k = 0; ; k++) {
          const zc = seg.first + (k + 0.5) * spacing;
          if (zc >= seg.z1 - spacing * 0.4) break;
          for (const dz of [-7, 0, 7]) {
            const p = this.pathAt(zc + dz);
            gem(p.x, p.y, zc + dz);
          }
        }
      }
      return;
    }

    const len = seg.z1 - seg.z0;
    const zA = seg.z0 + 22;
    const roll = rng.float();
    if (roll < 0.42) {
      // rangée d'anneaux, légèrement en zigzag
      const count = rng.int(3, 5);
      const amp = Math.min(lateral(zA), rng.range(0, 6));
      for (let i = 0; i < count; i++) {
        const z = zA + i * 17;
        if (z > seg.z1 - 12) break;
        const p = this.pathAt(z);
        const id = n++;
        if (here(z)) chunk.rings.push({ id, x: p.x + amp * Math.sin(i * 1.7), y: p.y, z, r: 3.2 });
      }
    } else if (roll < 0.86) {
      // vague d'éclats : latérale, verticale, ou plongeon au ras du sol
      const count = Math.min(14, Math.floor((len - 40) / 8));
      const kind = tunnel(zA) ? 0 : rng.int(0, 2);
      const ampX = Math.min(lateral(zA), rng.range(4, 8));
      const side = rng.chance(0.5) ? 1 : -1;
      for (let i = 0; i < count; i++) {
        const z = zA + i * 8;
        const p = this.pathAt(z);
        const f = count > 1 ? i / (count - 1) : 0;
        let x = p.x;
        let y = p.y;
        if (kind === 0) x += side * ampX * Math.sin(f * Math.PI * 2);
        else if (kind === 1) y = clamp(p.y + 5 * Math.sin(f * Math.PI * 2), 2.4, p.y + 8);
        else y = Math.max(2.3, p.y - (p.y - 2.3) * Math.sin(f * Math.PI));
        gem(x, y, z);
      }
    }
    // bonus en fin de respiration
    if (seg.index > 0 && rng.chance(0.38)) {
      const z = seg.z1 - 14;
      const p = this.pathAt(z);
      const pool: PickupType[] = this.opts.multi ? ['shield', 'magnet', 'turbo', 'turbo'] : ['shield', 'slowmo', 'magnet', 'turbo', 'double'];
      const type = rng.pick(pool);
      const id = n++;
      if (here(z)) chunk.pickups.push({ id, type, x: p.x, y: p.y, z });
    }
  }
}
