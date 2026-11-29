import { describe, expect, it } from 'vitest';
import { makeBox, pointBoxDistance, sweptCapsuleBox } from '../../shared/collision';
import { OneEuroFilter } from '../../shared/oneEuro';
import { dailySeed, mulberry32, parisDateString } from '../../shared/prng';
import {
  INPUT_PACKET_SIZE,
  MSG_INPUT,
  MSG_STATE,
  STATE_PACKET_SIZE,
  ST_ALIVE,
  ST_BOOST,
  decodeInput,
  decodeState,
  encodeInput,
  encodeState,
  rankRound,
  sanitizeConfig,
  sanitizeName,
  seqIsNewer,
} from '../../shared/protocol';
import { Pilot, RESPAWN_DELAY, SOLO_RULES, SimEvent, autopilotInput, multiRules } from '../../shared/sim';
import { World } from '../../shared/world';
import { angleDiff, axisAngle, deviceQuat, gravityTiltQ, quatMul, relativePitchRoll, steerAngle, upAngleFromGravity } from '../../client/src/pad/orientation';

describe('protocole binaire', () => {
  it('encode et décode un paquet de 12 octets', () => {
    const buf = encodeInput({ type: MSG_INPUT, seq: 65535, ts: 123456789, pitch: -0.5, roll: 0.25, buttons: 3 });
    expect(buf.byteLength).toBe(INPUT_PACKET_SIZE);
    const p = decodeInput(buf)!;
    expect(p.type).toBe(MSG_INPUT);
    expect(p.seq).toBe(65535);
    expect(p.ts).toBe(123456789);
    expect(p.pitch).toBeCloseTo(-0.5, 4);
    expect(p.roll).toBeCloseTo(0.25, 4);
    expect(p.buttons).toBe(3);
  });
  it('borne les axes et refuse les tailles invalides', () => {
    const p = decodeInput(encodeInput({ type: 1, seq: 1, ts: 0, pitch: 4, roll: -9, buttons: 0 }))!;
    expect(p.pitch).toBe(1);
    expect(p.roll).toBe(-1);
    expect(decodeInput(new ArrayBuffer(11))).toBeNull();
  });
  it('gère le rebouclage des numéros de séquence', () => {
    expect(seqIsNewer(1, 0)).toBe(true);
    expect(seqIsNewer(0, 65535)).toBe(true);
    expect(seqIsNewer(65535, 0)).toBe(false);
    expect(seqIsNewer(5, 5)).toBe(false);
  });
  it('nettoie les pseudos', () => {
    expect(sanitizeName('  Zoé<script>  ')).toBe('Zoéscript');
    expect(sanitizeName('ab')).toBeNull();
    expect(sanitizeName('un pseudo bien trop long')).toBe('un pseudo bi');
  });
});

describe('protocole en ligne', () => {
  it('encode et décode un état de 28 octets', () => {
    const buf = encodeState({ type: MSG_STATE, id: 3, flags: ST_ALIVE | ST_BOOST, lives: 2, x: -12.5, y: 8.25, z: 4321.5, speed: 140, vx: 3, vy: -2 });
    expect(buf.byteLength).toBe(STATE_PACKET_SIZE);
    const p = decodeState(buf)!;
    expect(p).toMatchObject({ type: MSG_STATE, id: 3, flags: ST_ALIVE | ST_BOOST, lives: 2, x: -12.5, y: 8.25, z: 4321.5, speed: 140 });
    expect(decodeState(new ArrayBuffer(27))).toBeNull();
    const bad = encodeState({ type: MSG_STATE, id: 0, flags: 0, lives: 0, x: NaN, y: 0, z: 0, speed: 0, vx: 0, vy: 0 });
    expect(decodeState(bad)).toBeNull();
  });
  it('valide les réglages de partie', () => {
    expect(sanitizeConfig({ mode: 'survival', dist: 6000, rounds: 5 })).toEqual({ mode: 'survival', dist: 6000, rounds: 5 });
    expect(sanitizeConfig({ mode: 'x', dist: 123, rounds: 99 })).toEqual({ mode: 'race', dist: 3000, rounds: 3 });
    expect(sanitizeConfig(null)).toEqual({ mode: 'race', dist: 3000, rounds: 3 });
  });
  it('classe une course : arrivés par temps, puis les autres par distance', () => {
    const rows = [
      { id: 0, finished: false, time: 50_000, dist: 2900 },
      { id: 1, finished: true, time: 41_000, dist: 3000 },
      { id: 2, finished: true, time: 39_500, dist: 3000 },
      { id: 3, finished: false, time: 50_000, dist: 1200 },
    ];
    expect(rankRound(rows, 'race')).toEqual([2, 1, 0, 3]);
    expect(rankRound(rows, 'survival')).toEqual([1, 2, 0, 3]);
  });
});

describe('règles de manche', () => {
  const dive = { x: 0, y: -1, boost: false, brake: false };
  const run = (p: Pilot, input: (p: Pilot) => typeof dive, maxSec: number, stop: (p: Pilot) => boolean) => {
    const all: SimEvent[] = [];
    for (let i = 0; i < 120 * maxSec && !stop(p); i++) {
      const ev: SimEvent[] = [];
      p.step(1 / 120, input(p), i / 120, ev);
      all.push(...ev);
    }
    return all;
  };
  it('solo : le bouclier de départ encaisse le premier choc, le second est fatal', () => {
    const p = new Pilot(new World(11), SOLO_RULES);
    expect(p.shield).toBe(true);
    const ev = run(p, () => dive, 30, (q) => q.out);
    expect(ev.filter((e) => e.type === 'shieldHit')).toHaveLength(1);
    const crash = ev.find((e) => e.type === 'crash');
    expect(crash && crash.type === 'crash' && crash.fatal).toBe(true);
    expect(p.out).toBe(true);
    expect(p.alive).toBe(false);
  });
  it('survie : trois vies, on réapparaît invulnérable sur le tracé', () => {
    const w = new World(12);
    const p = new Pilot(w, multiRules({ mode: 'survival', dist: 3000, rounds: 1 }));
    expect(p.lives).toBe(3);
    const ev = run(p, () => dive, 5, (q) => !q.alive);
    expect(ev.some((e) => e.type === 'crash' && !e.fatal)).toBe(true);
    expect(p.lives).toBe(2);
    expect(p.out).toBe(false);
    const zCrash = p.z;
    const ev2 = run(p, () => ({ x: 0, y: 0, boost: false, brake: false }), RESPAWN_DELAY + 0.2, (q) => q.alive);
    expect(ev2.some((e) => e.type === 'respawn')).toBe(true);
    expect(p.alive).toBe(true);
    expect(p.invulnT).toBeGreaterThan(2);
    expect(p.z).toBeLessThanOrEqual(zCrash);
    const path = w.pathAt(p.z);
    expect(Math.hypot(p.x - path.x, p.y - path.y)).toBeLessThan(1);
    // en piquant sans relâche, on finit éliminé après 3 crashs
    run(p, () => dive, 60, (q) => q.out);
    expect(p.out).toBe(true);
    expect(p.crashes).toBe(3);
  });
  it('course : réapparitions illimitées, et le pilote automatique franchit la ligne', () => {
    for (const seed of [21, 22, 23]) {
      const w = new World(seed, { finishZ: 3000, multi: true });
      const p = new Pilot(w, multiRules({ mode: 'race', dist: 3000, rounds: 1 }));
      const ev = run(p, (q) => autopilotInput(w, q), 240, (q) => q.finished);
      expect(p.finished).toBe(true);
      expect(p.out).toBe(false);
      expect(p.finishTime).toBeGreaterThan(15);
      expect(ev.filter((e) => e.type === 'finish')).toHaveLength(1);
      // après l'arrivée : plus de crash possible, le chrono est figé
      const t = p.time;
      const after = run(p, () => dive, 5, () => false);
      expect(after.some((e) => e.type === 'crash')).toBe(false);
      expect(p.time).toBe(t);
    }
  });
  it('ramasse les éclats posés sur le tracé', () => {
    const w = new World(31);
    const p = new Pilot(w, multiRules({ mode: 'race', dist: 10000, rounds: 1 }));
    run(p, (q) => autopilotInput(w, q), 40, () => false);
    expect(p.gems).toBeGreaterThan(5);
  });
});

describe('PRNG', () => {
  it('mulberry32 est déterministe', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const sa = Array.from({ length: 100 }, a);
    expect(sa).toEqual(Array.from({ length: 100 }, b));
    expect(sa.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(mulberry32(43)()).not.toBe(sa[0]);
  });
  it('la graine du jour suit la date de Paris', () => {
    // 23h30 UTC le 31/12 = 0h30 à Paris le 1/1
    expect(parisDateString(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
    expect(dailySeed(new Date('2026-12-31T23:30:00Z'))).toBe(dailySeed(new Date('2027-01-01T10:00:00Z')));
  });
});

describe('collisions balayées', () => {
  const wall = makeBox(-5, 0, 100, 5, 10, 100.5); // mur fin de 50 cm
  it('ne traverse pas un mur fin à très haute vitesse', () => {
    // 500 m/s à 120 Hz : 4,2 m par pas, bien plus que l'épaisseur du mur
    const t = sweptCapsuleBox({ x: 0, y: 5, z: 98 }, { x: 0, y: 5, z: 102.2 }, 0.7, wall);
    expect(t).toBeGreaterThanOrEqual(0);
    expect(t).toBeLessThan(1);
  });
  it('ne touche pas à côté', () => {
    expect(sweptCapsuleBox({ x: 6, y: 5, z: 98 }, { x: 6, y: 5, z: 102 }, 0.7, wall)).toBe(-1);
    expect(sweptCapsuleBox({ x: 5.6, y: 5, z: 98 }, { x: 5.6, y: 5, z: 102 }, 0.7, wall)).toBeGreaterThanOrEqual(0);
  });
  it('distance point-boîte', () => {
    expect(pointBoxDistance({ x: 8, y: 5, z: 100.2 }, wall)).toBeCloseTo(3);
    expect(pointBoxDistance({ x: 0, y: 5, z: 100.2 }, wall)).toBe(0);
  });
  it('un pilote qui fonce droit dans un mur s’écrase au lieu de le traverser', () => {
    const w = new World(7);
    const p = new Pilot(w);
    p.z = 0;
    let crashed = false;
    for (let i = 0; i < 120 * 60 && !crashed; i++) {
      const ev: { type: string }[] = [];
      p.step(1 / 120, { x: 1, y: 0, boost: true, brake: false }, i / 120, ev as never);
      crashed = !p.alive;
    }
    expect(crashed).toBe(true);
  });
});

describe('orientation du téléphone', () => {
  const ref = deviceQuat(30, 40, 0, 90);
  it('roulis et cap nuls en position de référence', () => {
    const r = relativePitchRoll(ref, ref);
    expect(Math.abs(r.roll) + Math.abs(r.pitch) + Math.abs(r.yaw)).toBeLessThan(1e-6);
  });
  it('tourner le volant de 20° donne un roulis de 20°, sans cap', () => {
    const q = quatMul(ref, axisAngle(0, 0, 1, (-20 * Math.PI) / 180));
    const r = relativePitchRoll(ref, q);
    expect(r.roll).toBeCloseTo(20, 3);
    expect(Math.abs(r.yaw)).toBeLessThan(1e-6);
  });
  it('pointer à droite donne un cap positif, sans roulis', () => {
    const q = quatMul(ref, axisAngle(0, 1, 0, (-15 * Math.PI) / 180));
    const r = relativePitchRoll(ref, q);
    expect(r.yaw).toBeCloseTo(15, 3);
    expect(Math.abs(r.roll)).toBeLessThan(1e-6);
    expect(steerAngle(r, 'both')).toBeGreaterThan(0);
  });
  it('déduit l’orientation de l’écran de la gravité', () => {
    // portrait debout : beta = 90
    expect(upAngleFromGravity(0, 90, 0)).toBe(0);
    // paysage (appareil tourné d'un quart de tour vers la gauche) : gamma = -90 environ
    expect(upAngleFromGravity(0, 0, -80)).toBe(90);
    expect(upAngleFromGravity(0, 0, 80)).toBe(270);
    // à plat : indéterminé
    expect(upAngleFromGravity(0, 2, 3)).toBeNull();
  });
  it('basculer le haut vers l’avant donne un tangage positif', () => {
    const q = quatMul(ref, axisAngle(1, 0, 0, (-10 * Math.PI) / 180));
    expect(relativePitchRoll(ref, q).pitch).toBeCloseTo(10, 3);
  });
});

describe('inclinaison par la gravité (pilotage)', () => {
  const deg = Math.PI / 180;
  for (const [label, base] of [
    ['tenu droit', deviceQuat(37, 0, -85, 90)],
    ['tenu à 45°', deviceQuat(37, 0, -45, 90)],
    ['presque à plat', deviceQuat(37, 0, -15, 90)],
  ] as const) {
    const ref = gravityTiltQ(base);
    it(`${label} : pencher à droite fait tourner à droite`, () => {
      // rotation « volant » horaire (autour de la normale) ...
      const wheel = gravityTiltQ(quatMul(base, axisAngle(0, 0, 1, -20 * deg)));
      // ... ou bord droit vers le bas (autour de l'axe vertical de l'écran)
      const tray = gravityTiltQ(quatMul(base, axisAngle(0, 1, 0, 20 * deg)));
      const both = Math.max(angleDiff(wheel.steer, ref.steer), angleDiff(tray.steer, ref.steer));
      expect(both).toBeGreaterThan(8);
      expect(angleDiff(wheel.steer, ref.steer)).toBeGreaterThan(-0.01);
      expect(angleDiff(tray.steer, ref.steer)).toBeGreaterThan(-0.01);
    });
    it(`${label} : basculer le haut vers l'avant donne un tangage positif`, () => {
      const fwd = gravityTiltQ(quatMul(base, axisAngle(1, 0, 0, -10 * deg)));
      expect(angleDiff(fwd.pitch, ref.pitch)).toBeCloseTo(10, 0);
      expect(Math.abs(angleDiff(fwd.steer, ref.steer))).toBeLessThan(0.5);
    });
  }
  it('ne dépend pas du cap (alpha)', () => {
    const a = gravityTiltQ(deviceQuat(0, 20, -60, 90));
    const b = gravityTiltQ(deviceQuat(170, 20, -60, 90));
    expect(a.steer).toBeCloseTo(b.steer, 6);
    expect(a.pitch).toBeCloseTo(b.pitch, 6);
  });
});

describe('filtre One Euro', () => {
  it('lisse le bruit et suit un échelon', () => {
    const f = new OneEuroFilter(2.2, 0.9, 1);
    let out = 0;
    for (let i = 0; i < 60; i++) out = f.filter(i < 10 ? 0 : 1, 1 / 60);
    expect(out).toBeGreaterThan(0.95);
  });
});
