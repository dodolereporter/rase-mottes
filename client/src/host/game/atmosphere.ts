// Ambiance de chaque quartier : heure du jour, soleil, ciel, brume, teintes, type de sol.
import { Color, Vector3 } from 'three';
import { District } from '../../../../shared/world';

export interface Atmosphere {
  skyTop: Color;
  skyMid: Color;
  skyHorizon: Color;
  haze: Color; // couleur de la brume / perspective aérienne
  sunColor: Color;
  sunIntensity: number;
  sunDir: Vector3; // vers le soleil (repère three : -z = vers l'avant)
  hemiSky: Color;
  hemiGround: Color;
  hemiIntensity: number;
  envIntensity: number;
  fogDensity: number;
  exposure: number;
  night: number; // 0 = jour (fenêtres éteintes), 1 = nuit (fenêtres et néons allumés)
  accent: Color; // énergie des obstacles : toujours chaude, c'est LE signal de danger
  neonA: Color;
  neonB: Color;
  window: Color;
  tints: Color[]; // teintes de façades
  clouds: number;
  stars: number;
  ground: number; // 0 route, 1 eau, 2 sable, 3 dalle de tunnel
  asphalt: Color;
  grade: Color; // teinte d'étalonnage (multiplicatif léger)
  bloom: number;
}

const c = (h: string) => new Color(h);
const sun = (azDeg: number, elDeg: number) => {
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  return new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
};

const DANGER = '#ff4a26';

// Direction artistique « ciné-arcade » : une heure du jour franche par quartier, des ombres
// colorées, des ciels saturés. Trois familles de couleurs ne se mélangent jamais :
// le danger (orange vif, émissif), les bonus (or et cyan) et le décor (tout le reste).
export const ATMOS: Record<District, Atmosphere> = {
  // Heure dorée : soleil rasant, ombres bleu-violet
  [District.Downtown]: {
    skyTop: c('#2f55a8'),
    skyMid: c('#e78a6a'),
    skyHorizon: c('#ffd08a'),
    haze: c('#f0a37c'),
    sunColor: c('#ffb46a'),
    sunIntensity: 3.6,
    sunDir: sun(-22, 13),
    hemiSky: c('#8ea4e6'),
    hemiGround: c('#5b4257'),
    hemiIntensity: 1.15,
    envIntensity: 0.75,
    fogDensity: 0.00185,
    exposure: 1.02,
    night: 0.22,
    accent: c(DANGER),
    neonA: c('#ff8a3c'),
    neonB: c('#ffd27a'),
    window: c('#ffd9a0'),
    tints: [c('#d9b89c'), c('#c79a86'), c('#e6d3b4'), c('#a58c96'), c('#b9c0c8'), c('#e9dfcf')],
    clouds: 0.5,
    stars: 0,
    ground: 0,
    asphalt: c('#4a4753'),
    grade: c('#fff6ee'),
    bloom: 0.34,
  },
  // Fonderie : smog ambré, brique et rouille
  [District.Industrial]: {
    skyTop: c('#5a6a7c'),
    skyMid: c('#c9a27a'),
    skyHorizon: c('#f2c283'),
    haze: c('#d8a56c'),
    sunColor: c('#ffd29a'),
    sunIntensity: 2.9,
    sunDir: sun(28, 26),
    hemiSky: c('#b8c2cc'),
    hemiGround: c('#6a4a38'),
    hemiIntensity: 1.1,
    envIntensity: 0.55,
    fogDensity: 0.003,
    exposure: 1.0,
    night: 0.12,
    accent: c(DANGER),
    neonA: c('#ffb000'),
    neonB: c('#ff7a3c'),
    window: c('#ffe2b0'),
    tints: [c('#a8644a'), c('#bf7d56'), c('#8a8078'), c('#b3a694'), c('#6f7f88'), c('#c9966c')],
    clouds: 0.75,
    stars: 0,
    ground: 0,
    asphalt: c('#4d4640'),
    grade: c('#fff4e6'),
    bloom: 0.3,
  },
  // Canyon de verre : midi limpide, tours miroir
  [District.Canyon]: {
    skyTop: c('#1458c8'),
    skyMid: c('#5fa6ee'),
    skyHorizon: c('#cfeaff'),
    haze: c('#bfdcf6'),
    sunColor: c('#fffaf0'),
    sunIntensity: 3.8,
    sunDir: sun(18, 58),
    hemiSky: c('#d9e8fb'),
    hemiGround: c('#a69f94'),
    hemiIntensity: 1.1,
    envIntensity: 1.25,
    fogDensity: 0.0015,
    exposure: 0.98,
    night: 0,
    accent: c(DANGER),
    neonA: c('#3cc8ff'),
    neonB: c('#ffffff'),
    window: c('#ffffff'),
    tints: [c('#f4f2ee'), c('#8fb6e0'), c('#e9e2d6'), c('#dbe6f0'), c('#4a78b4'), c('#c9d6e2')],
    clouds: 0.35,
    stars: 0,
    ground: 0,
    asphalt: c('#4b4d55'),
    grade: c('#f4f9ff'),
    bloom: 0.26,
  },
  // Tunnel : sombre, rampes lumineuses, tout ce qui brille ressort
  [District.Metro]: {
    skyTop: c('#05080f'),
    skyMid: c('#0a1220'),
    skyHorizon: c('#132238'),
    haze: c('#0d1826'),
    sunColor: c('#000000'),
    sunIntensity: 0,
    sunDir: sun(0, 70),
    hemiSky: c('#6f9ad0'),
    hemiGround: c('#1c2a3c'),
    hemiIntensity: 1.0,
    envIntensity: 0.35,
    fogDensity: 0.0042,
    exposure: 1.12,
    night: 1,
    accent: c(DANGER),
    neonA: c('#3ce0ff'),
    neonB: c('#7a8cff'),
    window: c('#cfe6ff'),
    tints: [c('#27384c'), c('#22323f'), c('#2e4258')],
    clouds: 0,
    stars: 0,
    ground: 3,
    asphalt: c('#1c2430'),
    grade: c('#f2f8ff'),
    bloom: 0.5,
  },
  // Docks : aube rose et turquoise, eau miroir
  [District.Port]: {
    skyTop: c('#3f72b8'),
    skyMid: c('#f0a6a6'),
    skyHorizon: c('#ffd9b8'),
    haze: c('#e9bdb8'),
    sunColor: c('#ffc9a4'),
    sunIntensity: 3.0,
    sunDir: sun(-38, 11),
    hemiSky: c('#a8c4ea'),
    hemiGround: c('#4a6878'),
    hemiIntensity: 1.2,
    envIntensity: 1.0,
    fogDensity: 0.002,
    exposure: 1.0,
    night: 0.15,
    accent: c(DANGER),
    neonA: c('#3cd6c8'),
    neonB: c('#ffb199'),
    window: c('#ffe6c8'),
    tints: [c('#e2d8c6'), c('#5f93a6'), c('#c8704e'), c('#efe7d8'), c('#3f6078'), c('#d8b25a')],
    clouds: 0.55,
    stars: 0,
    ground: 1,
    asphalt: c('#4f5560'),
    grade: c('#fff7f4'),
    bloom: 0.32,
  },
  // Nuit électrique : néons, fenêtres allumées, bitume mouillé
  [District.Night]: {
    skyTop: c('#04051a'),
    skyMid: c('#1a1048'),
    skyHorizon: c('#5a2476'),
    haze: c('#241238'),
    sunColor: c('#8fa4ff'),
    sunIntensity: 0.9,
    sunDir: sun(-30, 42),
    hemiSky: c('#6a5ac8'),
    hemiGround: c('#2a1430'),
    hemiIntensity: 1.05,
    envIntensity: 0.9,
    fogDensity: 0.0021,
    exposure: 1.05,
    night: 1,
    accent: c(DANGER),
    neonA: c('#19e3ff'),
    neonB: c('#ff3fb4'),
    window: c('#ffc978'),
    tints: [c('#2a2c48'), c('#34284a'), c('#1f3050'), c('#3a2f44'), c('#24364a')],
    clouds: 0.25,
    stars: 1,
    ground: 0,
    asphalt: c('#1a1b26'),
    grade: c('#f6f2ff'),
    bloom: 0.48,
  },
  // Canyon rouge : mesas, sable, soleil blanc
  [District.Desert]: {
    skyTop: c('#1f6fd0'),
    skyMid: c('#7fbcf0'),
    skyHorizon: c('#ffe6b8'),
    haze: c('#f2c79c'),
    sunColor: c('#fff2d6'),
    sunIntensity: 3.9,
    sunDir: sun(-35, 38),
    hemiSky: c('#a8cdf6'),
    hemiGround: c('#b06a3c'),
    hemiIntensity: 1.15,
    envIntensity: 0.6,
    fogDensity: 0.0016,
    exposure: 0.98,
    night: 0,
    accent: c(DANGER),
    neonA: c('#ffb000'),
    neonB: c('#ffffff'),
    window: c('#ffffff'),
    tints: [c('#c8643c'), c('#b5532f'), c('#d98250'), c('#a34a2a'), c('#e09a66')],
    clouds: 0.2,
    stars: 0,
    ground: 2,
    asphalt: c('#d9a066'),
    grade: c('#fff8ee'),
    bloom: 0.26,
  },
};

const COLORS = ['skyTop', 'skyMid', 'skyHorizon', 'haze', 'sunColor', 'hemiSky', 'hemiGround', 'accent', 'neonA', 'neonB', 'window', 'asphalt', 'grade'] as const;
const NUMBERS = ['sunIntensity', 'hemiIntensity', 'envIntensity', 'fogDensity', 'exposure', 'night', 'clouds', 'stars', 'bloom'] as const;

export function cloneAtmos(a: Atmosphere): Atmosphere {
  const out = { ...a, sunDir: a.sunDir.clone(), tints: a.tints.map((t) => t.clone()) };
  for (const k of COLORS) out[k] = a[k].clone();
  return out;
}

/** Mélange a -> b dans out (transition entre quartiers). */
export function mixAtmos(a: Atmosphere, b: Atmosphere, t: number, out: Atmosphere): Atmosphere {
  for (const k of COLORS) out[k].copy(a[k]).lerp(b[k], t);
  out.sunDir.copy(a.sunDir).lerp(b.sunDir, t).normalize();
  for (const k of NUMBERS) out[k] = a[k] + (b[k] - a[k]) * t;
  out.tints = t < 0.5 ? a.tints : b.tints;
  out.ground = t < 0.5 ? a.ground : b.ground;
  return out;
}

/** Code de style par type d'objet (lu par le shader des structures). */
export const KIND_CODE: Record<string, number> = {
  wall: 0,
  decor: 0,
  ceiling: 1,
  beam: 2,
  pillar: 14,
  block: 3,
  cube: 3,
  slit: 12,
  rotor: 11,
  hub: 2,
  sign: 9,
  beacon: 10,
  lamp: 13,
  container: 4,
  gantry: 2,
  drone: 5,
  train: 6,
  laser: 7,
  crane: 2,
  door: 8,
  roofbox: 15,
  palm: 16,
  tunnelwall: 17,
  rock: 18,
  bridge: 19,
  foliage: 20,
  pole: 21,
  finish: 22,
};
