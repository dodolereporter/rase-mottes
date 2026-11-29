import { describe, expect, it } from 'vitest';
import { boxesOverlap, makeBox } from '../../shared/collision';
import { CHUNK_LEN, Collider, DISTRICT_COUNT, MISSILE_RADIUS, World, minGap, rotorAngle } from '../../shared/world';

/** À tout instant, il reste dans le tube un point où le missile passe à côté de la barre. */
function rotorPassable(col: Collider, p: { x: number; y: number }, g: number): boolean {
  const r = col.rotor!;
  if (Math.abs(r.cx - p.x) < g + 1.1 && Math.abs(r.cy - p.y) < g + 1.1 && Math.hypot(r.cx - p.x, r.cy - p.y) < g) return false;
  const inner = g - MISSILE_RADIUS;
  for (let k = 0; k < 36; k++) {
    const a = rotorAngle(r, (k / 36) * ((Math.PI * 2) / Math.abs(r.omega)));
    const nx = -Math.sin(a);
    const ny = Math.cos(a);
    let ok = false;
    for (let i = -6; i <= 6 && !ok; i++)
      for (let j = -6; j <= 6 && !ok; j++) {
        const x = p.x + (i / 6) * inner;
        const y = p.y + (j / 6) * inner;
        // distance à la droite de la barre (la barre dépasse toujours du tube)
        if (Math.abs((x - r.cx) * nx + (y - r.cy) * ny) > r.halfThick + MISSILE_RADIUS + 0.2) ok = true;
      }
    if (!ok) return false;
  }
  return true;
}

/** Vérifie qu'en tout point du chemin, le tube libre de largeur minGap n'empiète sur aucun obstacle. */
function checkSeed(seed: number, chunks: number): string | null {
  const w = new World(seed);
  for (let ci = 0; ci < chunks; ci++) {
    const c = w.getChunk(ci);
    for (let z = c.z0; z < c.z1; z += 1) {
      const p = w.pathAt(z);
      const g = minGap(z) / 2 - 1e-6;
      const tube = makeBox(p.x - g, p.y - g, z, p.x + g, p.y + g, z + 1e-3);
      if (tube.minY < 0) return `seed ${seed} z=${z}: tube sous le sol (y=${p.y.toFixed(2)})`;
      for (const col of c.colliders) {
        if (col.rotor) {
          if (z >= col.box.minZ && z <= col.box.maxZ && !rotorPassable(col, p, g)) return `seed ${seed} z=${z}: barre tournante infranchissable`;
          continue;
        }
        if (boxesOverlap(tube, col.swept))
          return `seed ${seed} z=${z}: ${col.kind} bloque le passage (${JSON.stringify(col.swept)}) path=${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      }
    }
  }
  return null;
}

describe('ville procédurale', () => {
  it('est déterministe pour une graine donnée', () => {
    const a = new World(42).getChunk(3);
    const b = new World(42).getChunk(3);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const c = new World(43).getChunk(3);
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(c));
  });

  it('respecte toujours la largeur de passage minimale (1000 graines)', () => {
    const errors: string[] = [];
    for (let s = 1; s <= 1000; s++) {
      // 1000 graines sur 2 km, et une graine sur 20 jusqu'à 12 km (tous les quartiers, difficulté max)
      const err = checkSeed(s * 7919, s % 20 === 0 ? 12000 / CHUNK_LEN : 2000 / CHUNK_LEN);
      if (err) errors.push(err);
      if (errors.length > 5) break;
    }
    expect(errors).toEqual([]);
  });

  it('fait apparaître tous les quartiers', () => {
    const w = new World(99);
    const seen = new Set<number>();
    for (let z = 0; z < 12000; z += 500) seen.add(w.districtIndexAt(z));
    expect(seen.size).toBe(DISTRICT_COUNT);
    expect(w.districtIndexAt(10)).toBe(0);
  });

  it('pose des bonus atteignables, hors des obstacles, avec des identifiants uniques', () => {
    for (const seed of [5, 77, 4242]) {
      const w = new World(seed);
      const ids = new Set<number>();
      let gems = 0;
      for (let ci = 0; ci < 40; ci++) {
        const c = w.getChunk(ci);
        const statics = c.colliders.filter((col) => !col.rotor);
        for (const it of [...c.gems, ...c.rings, ...c.pickups]) {
          expect(ids.has(it.id)).toBe(false);
          ids.add(it.id);
          expect(it.z).toBeGreaterThanOrEqual(c.z0);
          expect(it.z).toBeLessThan(c.z1);
          const p = w.pathAt(it.z);
          expect(Math.abs(it.x - p.x)).toBeLessThanOrEqual(w.districtDef(it.z).halfW - 3);
          expect(it.y).toBeGreaterThan(MISSILE_RADIUS + 1);
          expect(it.y).toBeLessThan(w.ceilingAt(it.z) - 1);
          const pt = makeBox(it.x - 0.5, it.y - 0.5, it.z - 0.5, it.x + 0.5, it.y + 0.5, it.z + 0.5);
          for (const col of statics) expect(boxesOverlap(pt, col.swept)).toBe(false);
        }
        gems += c.gems.length;
      }
      expect(gems).toBeGreaterThan(150);
    }
  });

  it('course : aucun obstacle ni bonus autour de la ligne d’arrivée', () => {
    const w = new World(8, { finishZ: 3000, multi: true });
    for (let ci = 13; ci < 20; ci++) {
      const c = w.getChunk(ci);
      for (const col of c.colliders) {
        if (col.kind === 'wall' || col.kind === 'ceiling') continue;
        expect(col.swept.minZ).toBeLessThan(3000 - 60);
      }
      for (const it of [...c.gems, ...c.rings, ...c.pickups]) expect(it.z).toBeLessThan(3000 - 30);
      for (const pk of c.pickups) expect(['shield', 'magnet', 'turbo']).toContain(pk.type);
    }
    // même graine, mêmes obstacles avant l'arrivée qu'en mode infini
    const a = new World(8, { finishZ: 3000 }).getChunk(5);
    const b = new World(8).getChunk(5);
    expect(JSON.stringify(a.colliders)).toBe(JSON.stringify(b.colliders));
  });

  it('borne la pente du chemin', () => {
    const w = new World(1234);
    let prev = w.pathAt(0);
    for (let z = 1; z < 15000; z++) {
      const p = w.pathAt(z);
      expect(Math.abs(p.x - prev.x)).toBeLessThan(0.4);
      prev = p;
    }
  });
});
