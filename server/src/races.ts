// Salons en ligne : chaque joueur a son propre écran et simule sa propre fusée.
// Le serveur tient le salon (joueurs, réglages, départ synchronisé, classement des manches)
// et relaie les positions. La logique (RaceRoom) est séparée du transport pour être testée.

import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_MATCH,
  FINISH_GRACE_MS,
  MAX_MESSAGE_BYTES,
  MAX_ONLINE,
  MSG_STATE,
  MSG_STATE_RELAY,
  MatchConfig,
  ONLINE_COUNTDOWN_MS,
  ONLINE_GRACE_MS,
  ONLINE_ROUND_MAX_MS,
  OnlineC2S,
  OnlineLobby,
  OnlineResultRow,
  OnlineS2C,
  OnlineState,
  RANK_POINTS,
  ROOM_ALPHABET,
  ROOM_CODE_LEN,
  STATE_PACKET_SIZE,
  ShipId,
  isRoomCode,
  isShipId,
  rankRound,
  sanitizeConfig,
  sanitizeName,
} from '../../shared/protocol';

interface Member {
  id: number;
  token: string;
  name: string;
  ship: ShipId;
  connected: boolean;
  leftAt: number;
  racing: boolean;
  points: number;
  wins: number;
  lastZ: number;
  result: { finished: boolean; time: number; dist: number } | null;
}

/** Délai entre le dernier résultat reçu et l'écran des résultats (le temps de voir l'arrivée ou le crash). */
const RESULTS_DELAY_MS = 1600;

export class RaceRoom {
  members: (Member | null)[] = Array(MAX_ONLINE).fill(null);
  owner = -1;
  state: OnlineState = 'lobby';
  config: MatchConfig = { ...DEFAULT_MATCH };
  round = 0;
  seed = 0;
  startAt = 0;
  deadline = 0;
  resultsAt = 0;
  lastResults: { round: number; final: boolean; rows: OnlineResultRow[] } | null = null;
  emptySince = 0;

  constructor(
    readonly code: string,
    private out: (id: number, msg: OnlineS2C) => void,
    private rand: () => number = () => randomBytes(4).readUInt32LE(0),
  ) {}

  get count() {
    return this.members.filter(Boolean).length;
  }
  get connectedCount() {
    return this.members.filter((m) => m?.connected).length;
  }

  private list() {
    return this.members.filter((m): m is Member => !!m);
  }

  join(name: string, ship: ShipId): Member | null {
    const id = this.members.findIndex((m) => m === null);
    if (id < 0) return null;
    const m: Member = {
      id,
      token: randomBytes(12).toString('base64url'),
      name,
      ship,
      connected: true,
      leftAt: 0,
      racing: false,
      points: 0,
      wins: 0,
      lastZ: 0,
      result: null,
    };
    this.members[id] = m;
    if (this.owner < 0) this.owner = id;
    return m;
  }

  rejoin(token: string): Member | null {
    const m = token ? this.list().find((x) => x.token === token) : undefined;
    if (!m) return null;
    m.connected = true;
    m.leftAt = 0;
    return m;
  }

  /** Envoie à un joueur tout ce qu'il faut pour reprendre (après une connexion ou reconnexion). */
  sync(id: number, now: number) {
    this.out(id, { t: 'lobby', lobby: this.snapshot(id) });
    const m = this.members[id];
    if (!m) return;
    if (this.state === 'racing' && m.racing && !m.result) {
      this.out(id, { t: 'go', seed: this.seed, startAt: this.startAt, round: this.round, config: this.config, racers: this.racerIds() });
      if (this.deadline) this.out(id, { t: 'deadline', at: this.deadline });
    } else if (this.state === 'results' && this.lastResults) this.out(id, { t: 'results', ...this.lastResults });
    void now;
  }

  private racerIds() {
    return this.list()
      .filter((m) => m.racing)
      .map((m) => m.id);
  }

  snapshot(you: number): OnlineLobby {
    return {
      code: this.code,
      you,
      owner: this.owner,
      state: this.state,
      config: this.config,
      round: this.round,
      players: this.list().map((m) => ({
        id: m.id,
        name: m.name,
        ship: m.ship,
        connected: m.connected,
        racing: m.racing,
        points: m.points,
        wins: m.wins,
      })),
    };
  }

  broadcastLobby() {
    for (const m of this.list()) if (m.connected) this.out(m.id, { t: 'lobby', lobby: this.snapshot(m.id) });
  }

  private broadcast(msg: OnlineS2C) {
    for (const m of this.list()) if (m.connected) this.out(m.id, msg);
  }

  private pickOwner() {
    const cur = this.members[this.owner];
    if (cur?.connected) return;
    const next = this.list().find((m) => m.connected) ?? this.list()[0];
    this.owner = next ? next.id : -1;
  }

  disconnect(id: number, now: number) {
    const m = this.members[id];
    if (!m) return;
    m.connected = false;
    m.leftAt = now;
    this.pickOwner();
    this.broadcastLobby();
    this.checkRoundEnd(now);
  }

  remove(id: number, now: number) {
    if (!this.members[id]) return;
    this.members[id] = null;
    this.pickOwner();
    this.broadcastLobby();
    this.checkRoundEnd(now);
  }

  noteState(id: number, z: number) {
    const m = this.members[id];
    if (m && m.racing && !m.result && Number.isFinite(z)) m.lastZ = Math.max(0, Math.min(z, 1e6));
  }

  handle(id: number, msg: OnlineC2S, now: number) {
    const m = this.members[id];
    if (!m) return;
    switch (msg.t) {
      case 'profile': {
        const name = sanitizeName(msg.name);
        if (name) m.name = name;
        if (isShipId(msg.ship)) m.ship = msg.ship;
        this.broadcastLobby();
        break;
      }
      case 'config':
        if (id !== this.owner || this.state !== 'lobby') return;
        this.config = sanitizeConfig(msg.config, this.config);
        this.broadcastLobby();
        break;
      case 'start':
        if (id !== this.owner || this.state === 'racing') return;
        this.startRound(now);
        break;
      case 'toLobby':
        if (id !== this.owner || this.state !== 'results') return;
        this.resetMatch();
        this.state = 'lobby';
        this.broadcastLobby();
        break;
      case 'finish': {
        if (this.state !== 'racing' || !m.racing || m.result) return;
        const elapsed = Math.max(0, now - this.startAt);
        let time = Number(msg.time);
        if (!Number.isFinite(time) || time < 0 || Math.abs(time - elapsed) > 3000) time = elapsed;
        let dist = Number(msg.dist);
        if (!Number.isFinite(dist) || dist < 0) dist = m.lastZ;
        dist = Math.min(dist, 1e6);
        // course : ligne franchie ; survie : dernier pilote en vol (simple mention, le classement se fait à la distance)
        const finished = msg.finished === true && (this.config.mode === 'survival' || dist >= this.config.dist - 20);
        if (finished && this.config.mode === 'race') dist = this.config.dist;
        m.result = { finished, time, dist };
        this.broadcast({ t: 'done', id, finished, time, dist });
        if (finished && this.config.mode === 'race' && !this.deadline) {
          this.deadline = now + FINISH_GRACE_MS;
          this.broadcast({ t: 'deadline', at: this.deadline });
        }
        this.checkRoundEnd(now);
        break;
      }
      case 'ping':
        this.out(id, { t: 'pong', c: Number(msg.c) || 0, s: now });
        break;
      case 'leave':
        this.remove(id, now);
        break;
    }
  }

  private resetMatch() {
    this.round = 0;
    this.lastResults = null;
    for (const m of this.list()) {
      m.points = 0;
      m.wins = 0;
      m.racing = false;
      m.result = null;
    }
  }

  private startRound(now: number) {
    const racers = this.list().filter((m) => m.connected);
    if (!racers.length) return;
    if (this.state === 'lobby' || this.round >= this.config.rounds) this.resetMatch();
    this.round++;
    this.seed = this.rand() >>> 0;
    this.startAt = now + ONLINE_COUNTDOWN_MS;
    this.deadline = 0;
    this.resultsAt = 0;
    this.state = 'racing';
    for (const m of this.list()) {
      m.racing = m.connected;
      m.result = null;
      m.lastZ = 0;
    }
    this.broadcastLobby();
    this.broadcast({ t: 'go', seed: this.seed, startAt: this.startAt, round: this.round, config: this.config, racers: this.racerIds() });
  }

  /** Tous les coureurs encore connectés ont rendu leur résultat : on programme l'écran des résultats. */
  private checkRoundEnd(now: number) {
    if (this.state !== 'racing' || this.resultsAt) return;
    const pending = this.list().filter((m) => m.racing && m.connected && !m.result);
    if (!pending.length) this.resultsAt = now + RESULTS_DELAY_MS;
  }

  tick(now: number) {
    // places libérées après le délai de reconnexion
    for (const m of this.list()) if (!m.connected && now - m.leftAt > ONLINE_GRACE_MS) this.remove(m.id, now);
    if (this.state !== 'racing') return;
    if (this.resultsAt && now >= this.resultsAt) this.endRound(now);
    else if (this.deadline && now >= this.deadline) this.endRound(now);
    else if (now - this.startAt > ONLINE_ROUND_MAX_MS) this.endRound(now);
  }

  private endRound(now: number) {
    const racers = this.list().filter((m) => m.racing);
    const rows = racers.map((m) => {
      const r = m.result ?? { finished: false, time: Math.max(0, now - this.startAt), dist: m.lastZ };
      return { id: m.id, ...r };
    });
    const order = rankRound(rows, this.config.mode);
    const final = this.round >= this.config.rounds;
    const out: OnlineResultRow[] = order.map((id, i) => {
      const m = this.members[id]!;
      const r = rows.find((x) => x.id === id)!;
      const pts = RANK_POINTS[Math.min(i, RANK_POINTS.length - 1)];
      m.points += pts;
      if (i === 0) m.wins++;
      return { id, rank: i + 1, finished: r.finished, time: Math.round(r.time), dist: Math.round(r.dist), pts, total: m.points };
    });
    this.state = 'results';
    this.deadline = 0;
    this.resultsAt = 0;
    for (const m of racers) m.racing = false;
    this.lastResults = { round: this.round, final, rows: out };
    this.broadcastLobby();
    this.broadcast({ t: 'results', ...this.lastResults });
  }
}

// ---------------------------------------------------------------------------
// Transport WebSocket
// ---------------------------------------------------------------------------

export interface RaceOptions {
  maxRooms: number;
  allowedOrigins: (origin: string | undefined, host: string | undefined) => boolean;
  log: (msg: string) => void;
}

interface Meta {
  alive: boolean;
  tokens: number;
  lastRefill: number;
  room?: RaceRoom;
  id?: number;
}

const RATE_PER_SEC = 60; // 15 Hz d'états + contrôle
const RATE_BURST = 120;

export class RaceManager {
  readonly wss: WebSocketServer;
  private rooms = new Map<string, RaceRoom>();
  private sockets = new Map<RaceRoom, (WebSocket | null)[]>();
  private meta = new WeakMap<WebSocket, Meta>();
  private timer: NodeJS.Timeout;
  private beat = 0;

  constructor(private opts: RaceOptions) {
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: MAX_MESSAGE_BYTES });
    this.wss.on('connection', (ws) => this.onConnection(ws));
    this.timer = setInterval(() => this.tick(), 250);
    this.timer.unref();
  }

  get roomCount() {
    return this.rooms.size;
  }

  close() {
    clearInterval(this.timer);
    for (const c of this.wss.clients) c.terminate();
    this.wss.close();
  }

  handleUpgrade(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) {
    if (!this.opts.allowedOrigins(req.headers.origin, req.headers.host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
  }

  private newCode(): string {
    for (let attempt = 0; attempt < 100; attempt++) {
      const bytes = randomBytes(ROOM_CODE_LEN);
      let code = '';
      for (let i = 0; i < ROOM_CODE_LEN; i++) code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('no room code available');
  }

  private send(ws: WebSocket | null | undefined, msg: OnlineS2C) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private onConnection(ws: WebSocket) {
    const meta: Meta = { alive: true, tokens: RATE_BURST, lastRefill: Date.now() };
    this.meta.set(ws, meta);
    ws.on('pong', () => (meta.alive = true));
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, isBinary) => {
      const now = Date.now();
      meta.tokens = Math.min(RATE_BURST, meta.tokens + ((now - meta.lastRefill) / 1000) * RATE_PER_SEC);
      meta.lastRefill = now;
      meta.tokens -= 1;
      if (meta.tokens < 0) {
        if (meta.tokens < -RATE_BURST) ws.close(1008, 'rate limited');
        return;
      }
      if (isBinary) this.onBinary(meta, data as Buffer);
      else this.onJson(ws, meta, data as Buffer, now);
    });
    ws.on('close', () => {
      const room = meta.room;
      if (!room || meta.id === undefined) return;
      const socks = this.sockets.get(room);
      if (socks && socks[meta.id] === ws) {
        socks[meta.id] = null;
        room.disconnect(meta.id, Date.now());
      }
    });
  }

  private onBinary(meta: Meta, data: Buffer) {
    const room = meta.room;
    if (!room || meta.id === undefined || room.state !== 'racing') return;
    if (data.length !== STATE_PACKET_SIZE || data[0] !== MSG_STATE) return;
    data[0] = MSG_STATE_RELAY;
    data[1] = meta.id;
    room.noteState(meta.id, data.readFloatLE(12));
    const socks = this.sockets.get(room);
    if (!socks) return;
    for (let i = 0; i < socks.length; i++) {
      const s = socks[i];
      if (i !== meta.id && s && s.readyState === WebSocket.OPEN) s.send(data, { binary: true });
    }
  }

  private onJson(ws: WebSocket, meta: Meta, data: Buffer, now: number) {
    let msg: OnlineC2S;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;

    if (!meta.room) {
      if (msg.t === 'ping') return this.send(ws, { t: 'pong', c: Number(msg.c) || 0, s: now });
      if (msg.t !== 'create' && msg.t !== 'join') return;
      const name = sanitizeName(msg.name);
      if (!name) return this.send(ws, { t: 'error', code: 'bad_name' });
      const ship: ShipId = isShipId(msg.ship) ? msg.ship : 'fusee';
      let room: RaceRoom | undefined;
      if (msg.t === 'create') {
        if (this.rooms.size >= this.opts.maxRooms) return this.send(ws, { t: 'error', code: 'server_full' });
        const code = this.newCode();
        const socks: (WebSocket | null)[] = Array(MAX_ONLINE).fill(null);
        room = new RaceRoom(code, (id, m) => this.send(socks[id], m));
        this.rooms.set(code, room);
        this.sockets.set(room, socks);
        this.opts.log(`online room ${code} created (${this.rooms.size} rooms)`);
      } else {
        const code = String(msg.code ?? '').toUpperCase();
        room = isRoomCode(code) ? this.rooms.get(code) : undefined;
        if (!room) return this.send(ws, { t: 'error', code: 'room_not_found' });
      }
      const socks = this.sockets.get(room)!;
      let member = msg.t === 'join' && typeof msg.token === 'string' ? room.rejoin(msg.token) : null;
      if (member) {
        const old = socks[member.id];
        if (old && old !== ws) {
          const om = this.meta.get(old);
          if (om) om.room = undefined; // l'ancien socket ne libère pas la place en se fermant
          old.close(4000, 'replaced');
        }
        member.name = name;
        member.ship = ship;
      } else {
        member = room.join(name, ship);
        if (!member) return this.send(ws, { t: 'error', code: 'room_full' });
      }
      socks[member.id] = ws;
      meta.room = room;
      meta.id = member.id;
      this.send(ws, { t: 'welcome', token: member.token });
      room.sync(member.id, now);
      room.broadcastLobby();
      return;
    }
    if (meta.id === undefined) return;
    const room = meta.room;
    const id = meta.id;
    room.handle(id, msg, now);
    if (msg.t === 'leave') {
      const socks = this.sockets.get(room);
      if (socks) socks[id] = null;
      meta.room = undefined;
      meta.id = undefined;
    }
  }

  private tick() {
    const now = Date.now();
    // battement de cœur toutes les 5 s
    if (++this.beat % 20 === 0) {
      for (const ws of this.wss.clients) {
        const m = this.meta.get(ws);
        if (!m) continue;
        if (!m.alive) {
          ws.terminate();
          continue;
        }
        m.alive = false;
        ws.ping();
      }
    }
    for (const room of this.rooms.values()) {
      room.tick(now);
      if (room.count === 0) {
        this.rooms.delete(room.code);
        this.sockets.delete(room);
        this.opts.log(`online room ${room.code} closed (${this.rooms.size} rooms)`);
      }
    }
  }
}
