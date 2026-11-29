// Profil local (localStorage) : pseudo, fusée choisie, statistiques, déblocages, réglages.

import { SHIP_IDS, ShipId, isShipId, sanitizeName } from '../../../shared/protocol';
import type { QualityPref } from './game/renderer';

export interface Settings {
  music: number; // 0..1
  sfx: number; // 0..1
  quality: QualityPref;
  calm: boolean; // moins de secousses et de flashs
}

export interface Profile {
  name: string;
  ship: ShipId;
  gems: number;
  bestDist: number;
  bestCombo: number;
  bestScore: number;
  runs: number;
  totalDist: number;
  wins: number;
  settings: Settings;
}

const KEY = 'rm_profile_v2';

export const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* quota / navigation privée */
    }
  },
};

const DEFAULTS: Profile = {
  name: 'Pilote',
  ship: 'fusee',
  gems: 0,
  bestDist: 0,
  bestCombo: 1,
  bestScore: 0,
  runs: 0,
  totalDist: 0,
  wins: 0,
  settings: { music: 0.7, sfx: 0.9, quality: 'auto', calm: false },
};

export function loadProfile(): Profile {
  const p: Profile = { ...DEFAULTS, settings: { ...DEFAULTS.settings } };
  try {
    const raw = JSON.parse(store.get(KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      for (const k of ['gems', 'bestDist', 'bestCombo', 'bestScore', 'runs', 'totalDist', 'wins'] as const)
        if (Number.isFinite(raw[k]) && raw[k] >= 0) p[k] = raw[k];
      p.name = sanitizeName(raw.name) ?? p.name;
      if (isShipId(raw.ship)) p.ship = raw.ship;
      const s = raw.settings ?? {};
      if (Number.isFinite(s.music)) p.settings.music = Math.max(0, Math.min(1, s.music));
      if (Number.isFinite(s.sfx)) p.settings.sfx = Math.max(0, Math.min(1, s.sfx));
      if (['auto', 'high', 'medium', 'low'].includes(s.quality)) p.settings.quality = s.quality;
      p.settings.calm = s.calm === true;
    }
  } catch {
    /* profil illisible : valeurs par défaut */
  }
  // reprise de l'ancien record solo
  const old = Number(store.get('rm_best_solo') ?? 0);
  if (old > p.bestScore) p.bestScore = old;
  if (!isUnlocked(p, p.ship)) p.ship = 'fusee';
  return p;
}

export function saveProfile(p: Profile) {
  store.set(KEY, JSON.stringify(p));
}

export interface Unlock {
  goal: string;
  /** [acquis, objectif] */
  progress: (p: Profile) => [number, number];
}

export const UNLOCKS: Record<ShipId, Unlock | null> = {
  fusee: null,
  dard: { goal: 'Ramasse 150 éclats', progress: (p) => [p.gems, 150] },
  comete: { goal: 'Parcours 3 km en solo', progress: (p) => [p.bestDist, 3000] },
  raie: { goal: 'Atteins un combo x12', progress: (p) => [p.bestCombo, 12] },
  frelon: { goal: 'Ramasse 800 éclats', progress: (p) => [p.gems, 800] },
};

export function isUnlocked(p: Profile, id: ShipId): boolean {
  const u = UNLOCKS[id];
  if (!u) return true;
  const [have, need] = u.progress(p);
  return have >= need;
}

export function unlockedShips(p: Profile): ShipId[] {
  return SHIP_IDS.filter((id) => isUnlocked(p, id));
}

/** Enregistre une manche ; renvoie les fusées débloquées à cette occasion. */
export function recordRun(p: Profile, r: { solo: boolean; dist: number; combo: number; gems: number; score: number; won?: boolean }): ShipId[] {
  const before = unlockedShips(p);
  p.runs++;
  p.gems += Math.max(0, Math.floor(r.gems));
  p.totalDist += Math.max(0, r.dist);
  p.bestCombo = Math.max(p.bestCombo, r.combo);
  if (r.solo) {
    p.bestDist = Math.max(p.bestDist, r.dist);
    p.bestScore = Math.max(p.bestScore, r.score);
  }
  if (r.won) p.wins++;
  saveProfile(p);
  return unlockedShips(p).filter((id) => !before.includes(id));
}
