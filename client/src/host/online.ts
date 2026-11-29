// Client des salons en ligne : chaque joueur simule sa fusée chez lui, le serveur tient
// le salon, donne le départ et relaie les positions des autres.

import {
  MSG_STATE_RELAY,
  OnlineC2S,
  OnlineLobby,
  OnlineResultRow,
  OnlineS2C,
  ShipId,
  StatePacket,
  decodeState,
} from '../../../shared/protocol';
import type { MatchConfig } from '../../../shared/protocol';

export interface OnlineEvents {
  onLobby(lobby: OnlineLobby): void;
  onGo(m: { seed: number; startAt: number; round: number; config: MatchConfig; racers: number[] }): void;
  onDone(m: { id: number; finished: boolean; time: number; dist: number }): void;
  onDeadline(at: number): void;
  onResults(m: { round: number; final: boolean; rows: OnlineResultRow[] }): void;
  onState(p: StatePacket): void;
  onError(code: string): void;
  /** Connexion perdue pour de bon (après les tentatives de reprise). */
  onClosed(): void;
  /** Coupure en cours / rétablie. */
  onLink(up: boolean): void;
}

type Intent = { t: 'create'; name: string; ship: ShipId } | { t: 'join'; code: string; name: string; ship: ShipId };

export class OnlineClient {
  private ws: WebSocket | null = null;
  lobby: OnlineLobby | null = null;
  private token = '';
  private intent: Intent | null = null;
  private pingTimer = 0;
  private retries = 0;
  private closed = true;
  /** serverNow = performance.now() + offset */
  private offset = 0;
  private bestRtt = Infinity;
  rtt = 0;

  constructor(private ev: OnlineEvents) {}

  get connected() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }
  get active() {
    return !this.closed;
  }

  /** Heure du serveur (ms) estimée à partir de l'aller-retour le plus court. */
  serverNow(): number {
    return performance.now() + this.offset;
  }
  /** Instant local (performance.now) correspondant à une heure du serveur. */
  toLocal(serverMs: number): number {
    return serverMs - this.offset;
  }

  create(name: string, ship: ShipId) {
    this.open({ t: 'create', name, ship });
  }
  join(code: string, name: string, ship: ShipId) {
    this.open({ t: 'join', code: code.toUpperCase(), name, ship });
  }

  private open(intent: Intent) {
    this.leave();
    this.intent = intent;
    this.token = '';
    this.closed = false;
    this.retries = 0;
    this.connect();
  }

  private connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?role=player`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws || !this.intent) return;
      this.bestRtt = Infinity;
      // reprise : même salon, même place grâce au jeton
      if (this.token && this.lobby) this.send({ t: 'join', code: this.lobby.code, name: this.intent.name, ship: this.intent.ship, token: this.token });
      else this.send(this.intent);
      for (let i = 0; i < 4; i++) setTimeout(() => this.ping(), i * 180);
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.ping(), 2500);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      if (typeof e.data === 'string') this.onJson(e.data);
      else {
        const p = decodeState(e.data as ArrayBuffer);
        if (p && p.type === MSG_STATE_RELAY) this.ev.onState(p);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      clearInterval(this.pingTimer);
      if (this.closed) return;
      // on tente de reprendre sa place pendant le délai de grâce du serveur
      if (this.lobby && this.token && this.retries < 10) {
        this.retries++;
        this.ev.onLink(false);
        setTimeout(() => !this.closed && this.connect(), 1500);
      } else {
        this.closed = true;
        this.lobby = null;
        this.ev.onClosed();
      }
    };
  }

  private ping() {
    this.send({ t: 'ping', c: performance.now() });
  }

  private onJson(raw: string) {
    let m: OnlineS2C;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    switch (m.t) {
      case 'welcome':
        this.token = m.token;
        if (this.retries) this.ev.onLink(true);
        this.retries = 0;
        break;
      case 'lobby':
        this.lobby = m.lobby;
        this.ev.onLobby(m.lobby);
        break;
      case 'go':
        this.ev.onGo(m);
        break;
      case 'done':
        this.ev.onDone(m);
        break;
      case 'deadline':
        this.ev.onDeadline(m.at);
        break;
      case 'results':
        this.ev.onResults(m);
        break;
      case 'pong': {
        const now = performance.now();
        const rtt = now - m.c;
        this.rtt = this.rtt ? this.rtt * 0.7 + rtt * 0.3 : rtt;
        if (rtt <= this.bestRtt + 5) {
          this.bestRtt = Math.min(this.bestRtt, rtt);
          this.offset = m.s + rtt / 2 - now;
        }
        break;
      }
      case 'error':
        // salon introuvable pendant une reprise : la partie est perdue
        if (this.token && m.code === 'room_not_found') {
          this.closed = true;
          this.lobby = null;
          this.ws?.close();
          this.ev.onClosed();
        } else {
          this.closed = true;
          this.ws?.close();
          this.ev.onError(m.code);
        }
        break;
    }
  }

  send(m: OnlineC2S) {
    if (this.connected) this.ws!.send(JSON.stringify(m));
  }

  sendState(buf: ArrayBuffer) {
    if (this.connected) this.ws!.send(buf);
  }

  leave() {
    if (this.connected) this.send({ t: 'leave' });
    this.closed = true;
    this.lobby = null;
    this.token = '';
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}
