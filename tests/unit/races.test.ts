import { describe, expect, it } from 'vitest';
import { FINISH_GRACE_MS, ONLINE_COUNTDOWN_MS, ONLINE_GRACE_MS, OnlineS2C } from '../../shared/protocol';
import { RaceRoom } from '../../server/src/races';

function setup() {
  const sent: { id: number; msg: OnlineS2C }[] = [];
  const room = new RaceRoom('ABCD', (id, msg) => sent.push({ id, msg }), () => 1234);
  const last = <T extends OnlineS2C['t']>(id: number, t: T) =>
    [...sent].reverse().find((s) => s.id === id && s.msg.t === t)?.msg as Extract<OnlineS2C, { t: T }> | undefined;
  return { room, sent, last };
}

describe('salon en ligne', () => {
  it('le créateur est propriétaire, lui seul règle et lance la partie', () => {
    const { room, last } = setup();
    const a = room.join('Alice', 'fusee')!;
    const b = room.join('Bob', 'dard')!;
    expect(room.owner).toBe(a.id);
    room.handle(b.id, { t: 'config', config: { mode: 'survival' } }, 0);
    expect(room.config.mode).toBe('race');
    room.handle(a.id, { t: 'config', config: { mode: 'survival', rounds: 1, dist: 42 } }, 0);
    expect(room.config).toEqual({ mode: 'survival', dist: 3000, rounds: 1 });
    room.handle(b.id, { t: 'start' }, 1000);
    expect(room.state).toBe('lobby');
    room.handle(a.id, { t: 'start' }, 1000);
    expect(room.state).toBe('racing');
    const go = last(b.id, 'go')!;
    expect(go.seed).toBe(1234);
    expect(go.startAt).toBe(1000 + ONLINE_COUNTDOWN_MS);
    expect(go.racers).toEqual([a.id, b.id]);
  });

  it('course : points par rang, délai après le premier arrivé, vainqueur final', () => {
    const { room, last } = setup();
    const a = room.join('Alice', 'fusee')!;
    const b = room.join('Bob', 'fusee')!;
    const c = room.join('Chloé', 'fusee')!;
    room.config = { mode: 'race', dist: 3000, rounds: 3 };
    room.handle(a.id, { t: 'config', config: { rounds: 1 } }, 0);
    room.handle(a.id, { t: 'start' }, 0);
    const t0 = room.startAt;
    // Bob arrive le premier : les autres ont 30 s
    room.handle(b.id, { t: 'finish', finished: true, time: 40_000, dist: 3000 }, t0 + 40_000);
    expect(last(a.id, 'deadline')!.at).toBe(t0 + 40_000 + FINISH_GRACE_MS);
    room.noteState(a.id, 2500);
    room.noteState(c.id, 1800);
    room.handle(c.id, { t: 'finish', finished: true, time: 45_000, dist: 100 }, t0 + 45_000); // triche : pas à la ligne
    room.tick(t0 + 50_000);
    expect(room.state).toBe('racing');
    room.tick(t0 + 40_000 + FINISH_GRACE_MS + 1);
    expect(room.state).toBe('results');
    const res = last(a.id, 'results')!;
    expect(res.final).toBe(true);
    expect(res.rows.map((r) => r.id)).toEqual([b.id, a.id, c.id]);
    expect(res.rows.map((r) => r.pts)).toEqual([10, 7, 5]);
    expect(res.rows[0].finished).toBe(true);
    expect(res.rows[2].finished).toBe(false);
    expect(room.members[b.id]!.wins).toBe(1);
    // relancer après la finale remet les compteurs à zéro
    room.handle(a.id, { t: 'start' }, t0 + 100_000);
    expect(room.round).toBe(1);
    expect(room.members[b.id]!.points).toBe(0);
  });

  it('survie : classement à la distance dès que tout le monde a fini', () => {
    const { room, last } = setup();
    const a = room.join('Alice', 'fusee')!;
    const b = room.join('Bob', 'fusee')!;
    room.handle(a.id, { t: 'config', config: { mode: 'survival', rounds: 3 } }, 0);
    room.handle(a.id, { t: 'start' }, 0);
    const t0 = room.startAt;
    room.handle(a.id, { t: 'finish', finished: false, time: 20_000, dist: 1500 }, t0 + 20_000);
    room.tick(t0 + 25_000);
    expect(room.state).toBe('racing');
    room.handle(b.id, { t: 'finish', finished: true, time: 30_000, dist: 2600 }, t0 + 30_000); // dernier en vol
    expect(room.deadline).toBe(0);
    room.tick(t0 + 30_100);
    expect(room.state).toBe('racing'); // court délai pour voir le dernier crash
    room.tick(t0 + 32_000);
    const res = last(b.id, 'results')!;
    expect(res.final).toBe(false);
    expect(res.rows.map((r) => r.id)).toEqual([b.id, a.id]);
    expect(res.rows[0].total).toBe(10);
    room.handle(a.id, { t: 'start' }, t0 + 40_000);
    expect(room.round).toBe(2);
    expect(room.members[b.id]!.points).toBe(10);
  });

  it('déconnexion : place gardée, propriété transmise, puis libérée', () => {
    const { room } = setup();
    const a = room.join('Alice', 'fusee')!;
    const b = room.join('Bob', 'fusee')!;
    room.disconnect(a.id, 1000);
    expect(room.owner).toBe(b.id);
    expect(room.rejoin(a.token)?.id).toBe(a.id);
    expect(room.members[a.id]!.connected).toBe(true);
    room.disconnect(a.id, 2000);
    room.tick(2000 + ONLINE_GRACE_MS + 1);
    expect(room.members[a.id]).toBeNull();
    expect(room.count).toBe(1);
    // un coureur qui part n'empêche pas la manche de se terminer
    const c = room.join('Chloé', 'fusee')!;
    room.handle(b.id, { t: 'start' }, 50_000);
    room.handle(b.id, { t: 'finish', finished: false, time: 5000, dist: 300 }, room.startAt + 5000);
    room.disconnect(c.id, room.startAt + 6000);
    room.tick(room.startAt + 9000);
    expect(room.state).toBe('results');
  });

  it('refuse un 9e joueur', () => {
    const { room } = setup();
    for (let i = 0; i < 8; i++) expect(room.join(`Joueur${i}`, 'fusee')).not.toBeNull();
    expect(room.join('Trop', 'fusee')).toBeNull();
  });
});
