// Protocole commun : écran de jeu / manette / serveur (salons de manettes et salons en ligne).

export const MAX_PADS = 4;
export const ROOM_CODE_LEN = 4;
/** Lettres sans ambiguïté visuelle (pas de I, O, L, 0, 1...). */
export const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';
export const RECONNECT_GRACE_MS = 30_000;
export const MAX_MESSAGE_BYTES = 1024;

/** Couleurs des joueurs : 4 en local, 8 en ligne. Saturées et bien distinctes. */
export const PLAYER_COLORS = ['#ff5a36', '#2f8bff', '#ffc02e', '#35d07f', '#c264ff', '#ff5fa2', '#2ed3d3', '#f4f1ea'] as const;
export const PLAYER_COLOR_NAMES = ['Corail', 'Azur', 'Soleil', 'Menthe', 'Violet', 'Rose', 'Lagon', 'Ivoire'] as const;

// ---------------------------------------------------------------------------
// Modes de jeu
// ---------------------------------------------------------------------------

/** Modes solo classés. */
export type GameMode = 'solo' | 'daily';
export const GAME_MODES: GameMode[] = ['solo', 'daily'];
export const MODE_LABEL: Record<GameMode, string> = {
  solo: 'Solo infini',
  daily: 'Défi du jour',
};

/** Modes multijoueur (écran partagé et en ligne). */
export type MultiMode = 'race' | 'survival';
export const MULTI_LABEL: Record<MultiMode, string> = {
  race: 'Course',
  survival: 'Survie',
};
export const RACE_DISTS = [3000, 6000, 10000] as const;
export const RACE_DIST_LABEL: Record<number, string> = { 3000: 'Sprint 3 km', 6000: 'Classique 6 km', 10000: 'Marathon 10 km' };
export const ROUND_CHOICES = [1, 3, 5] as const;
export const SURVIVAL_LIVES = 3;
/** Points par manche selon le rang. */
export const RANK_POINTS = [10, 7, 5, 4, 3, 2, 1, 1] as const;
/** Une fois le premier arrivé, les autres ont ce délai pour finir. */
export const FINISH_GRACE_MS = 30_000;

export interface MatchConfig {
  mode: MultiMode;
  dist: number;
  rounds: number;
}
export const DEFAULT_MATCH: MatchConfig = { mode: 'race', dist: 3000, rounds: 3 };

export function sanitizeConfig(raw: unknown, base: MatchConfig = DEFAULT_MATCH): MatchConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    mode: r.mode === 'race' || r.mode === 'survival' ? r.mode : base.mode,
    dist: (RACE_DISTS as readonly number[]).includes(r.dist as number) ? (r.dist as number) : base.dist,
    rounds: (ROUND_CHOICES as readonly number[]).includes(r.rounds as number) ? (r.rounds as number) : base.rounds,
  };
}

/** Fusées disponibles (le serveur ne valide que l'identifiant). */
export const SHIP_IDS = ['fusee', 'dard', 'comete', 'raie', 'frelon'] as const;
export type ShipId = (typeof SHIP_IDS)[number];
export const isShipId = (v: unknown): v is ShipId => (SHIP_IDS as readonly unknown[]).includes(v);

// ---------------------------------------------------------------------------
// Entrées binaires des manettes (12 octets, little-endian)
//   0  u8   type (pad -> serveur : MSG_INPUT ; serveur -> écran : MSG_INPUT_SLOT_BASE + slot)
//   1  u16  séquence
//   3  u32  horodatage (ms, horloge manette)
//   7  i16  tangage  [-32767, 32767] <=> [-1, 1]
//   9  i16  roulis   [-32767, 32767] <=> [-1, 1]
//   11 u8   boutons
// ---------------------------------------------------------------------------
export const INPUT_PACKET_SIZE = 12;
export const MSG_INPUT = 0x01;
export const MSG_INPUT_SLOT_BASE = 0x10; // 0x10..0x13 : relayé par le serveur, slot dans le quartet bas

export const BTN_BOOST = 1 << 0;
export const BTN_BRAKE = 1 << 1;

export interface InputPacket {
  type: number;
  seq: number;
  ts: number;
  pitch: number; // [-1, 1]
  roll: number; // [-1, 1]
  buttons: number;
}

const clamp1 = (v: number) => (v > 1 ? 1 : v < -1 ? -1 : v);

export function encodeInput(p: InputPacket, out?: ArrayBuffer): ArrayBuffer {
  const buf = out ?? new ArrayBuffer(INPUT_PACKET_SIZE);
  const dv = new DataView(buf);
  dv.setUint8(0, p.type & 0xff);
  dv.setUint16(1, p.seq & 0xffff, true);
  dv.setUint32(3, p.ts >>> 0, true);
  dv.setInt16(7, Math.round(clamp1(p.pitch) * 32767), true);
  dv.setInt16(9, Math.round(clamp1(p.roll) * 32767), true);
  dv.setUint8(11, p.buttons & 0xff);
  return buf;
}

export function decodeInput(data: ArrayBuffer | ArrayBufferView): InputPacket | null {
  const view =
    data instanceof ArrayBuffer
      ? new DataView(data)
      : new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.byteLength !== INPUT_PACKET_SIZE) return null;
  return {
    type: view.getUint8(0),
    seq: view.getUint16(1, true),
    ts: view.getUint32(3, true),
    pitch: view.getInt16(7, true) / 32767,
    roll: view.getInt16(9, true) / 32767,
    buttons: view.getUint8(11),
  };
}

/** Vrai si `seq` est plus récent que `last` (compteur u16 qui reboucle). */
export function seqIsNewer(seq: number, last: number): boolean {
  const diff = (seq - last) & 0xffff;
  return diff !== 0 && diff < 0x8000;
}

// ---------------------------------------------------------------------------
// Manette <-> écran de jeu (JSON, relayé par le serveur)
// ---------------------------------------------------------------------------

/** Bouton affiché sur le téléphone : la manette sert aussi de télécommande. */
export interface PadButton {
  id: string;
  label: string;
  primary?: boolean;
  sel?: boolean;
}

/** Messages écran -> manette (encapsulés par le serveur). */
export type HostToPad =
  | {
      t: 'state';
      title: string; // titre de l'écran en cours (« Menu », « Course », ...)
      inGame: boolean; // manche en cours : l'orientation est figée, le menu masqué
      pilot: boolean; // cette manette pilote-t-elle ?
      color: string;
      info?: string;
      buttons: PadButton[];
    }
  | { t: 'calibrate' }
  | { t: 'boost'; v: number }
  | { t: 'haptic'; p: 'graze' | 'bonus' | 'crash' | 'ring' }
  | { t: 'ping'; ts: number }
  | { t: 'net'; rtt: number }
  | { t: 'result'; title: string; lines: string[] };

/** Messages manette -> écran. */
export type PadToHost =
  | { t: 'hello'; name: string }
  | { t: 'pong'; ts: number }
  | { t: 'name'; name: string }
  | { t: 'act'; id: string };

/** Serveur -> écran */
export type ServerToHost =
  | { t: 'room'; code: string; padUrl: string }
  | { t: 'padJoin'; slot: number; resumed: boolean }
  | { t: 'padLeave'; slot: number; final: boolean }
  | { t: 'from'; slot: number; m: PadToHost }
  | { t: 'error'; code: string };

/** Écran -> serveur */
export type HostToServer = { t: 'to'; slot: number; m: HostToPad }; // slot -1 = toutes les manettes

/** Serveur -> manette */
export type ServerToPad =
  | { t: 'joined'; slot: number; color: string; token: string; code: string }
  | { t: 'hostLeft' }
  | { t: 'error'; code: 'room_not_found' | 'room_full' | 'bad_request' | 'rate_limited' }
  | HostToPad;

// ---------------------------------------------------------------------------
// Salons en ligne : chaque joueur a son propre écran
// ---------------------------------------------------------------------------

export const MAX_ONLINE = 8;
export const ONLINE_GRACE_MS = 20_000;
/** Délai entre « lancer » et le départ (décompte synchronisé). */
export const ONLINE_COUNTDOWN_MS = 4500;
/** Durée maximale d'une manche en ligne (garde-fou). */
export const ONLINE_ROUND_MAX_MS = 8 * 60_000;

export type OnlineState = 'lobby' | 'racing' | 'results';

export interface OnlinePlayer {
  id: number;
  name: string;
  ship: ShipId;
  connected: boolean;
  racing: boolean; // participe à la manche en cours
  points: number;
  wins: number;
}

export interface OnlineResultRow {
  id: number;
  rank: number;
  finished: boolean;
  time: number; // ms depuis le départ (arrivée ou élimination)
  dist: number;
  pts: number;
  total: number;
}

export interface OnlineLobby {
  code: string;
  you: number;
  owner: number;
  state: OnlineState;
  config: MatchConfig;
  round: number;
  players: OnlinePlayer[];
}

/** Client -> serveur */
export type OnlineC2S =
  | { t: 'create'; name: string; ship?: string }
  | { t: 'join'; code: string; name: string; ship?: string; token?: string }
  | { t: 'profile'; name?: string; ship?: string }
  | { t: 'config'; config: Partial<MatchConfig> }
  | { t: 'start' }
  | { t: 'toLobby' }
  | { t: 'finish'; finished: boolean; time: number; dist: number }
  | { t: 'ping'; c: number }
  | { t: 'leave' };

/** Serveur -> client */
export type OnlineS2C =
  | { t: 'welcome'; token: string }
  | { t: 'lobby'; lobby: OnlineLobby }
  | { t: 'go'; seed: number; startAt: number; round: number; config: MatchConfig; racers: number[] }
  | { t: 'done'; id: number; finished: boolean; time: number; dist: number }
  | { t: 'deadline'; at: number }
  | { t: 'results'; round: number; final: boolean; rows: OnlineResultRow[] }
  | { t: 'pong'; c: number; s: number }
  | { t: 'error'; code: 'room_not_found' | 'room_full' | 'bad_request' | 'server_full' | 'bad_name' };

// État d'un joueur en course (28 octets, little-endian), ~15 Hz
//   0  u8   type (client -> serveur : MSG_STATE ; serveur -> clients : MSG_STATE_RELAY)
//   1  u8   identifiant du joueur (inscrit par le serveur)
//   2  u8   drapeaux
//   3  u8   vies
//   4  f32  x      8  f32  y     12  f32  z
//   16 f32  vitesse    20 f32 vx    24 f32 vy
export const STATE_PACKET_SIZE = 28;
export const MSG_STATE = 0x20;
export const MSG_STATE_RELAY = 0x21;
export const ST_ALIVE = 1;
export const ST_BOOST = 2;
export const ST_SHIELD = 4;
export const ST_FINISHED = 8;
export const ST_OUT = 16;
export const ST_INVULN = 32;

export interface StatePacket {
  type: number;
  id: number;
  flags: number;
  lives: number;
  x: number;
  y: number;
  z: number;
  speed: number;
  vx: number;
  vy: number;
}

export function encodeState(p: StatePacket, out?: ArrayBuffer): ArrayBuffer {
  const buf = out ?? new ArrayBuffer(STATE_PACKET_SIZE);
  const dv = new DataView(buf);
  dv.setUint8(0, p.type & 0xff);
  dv.setUint8(1, p.id & 0xff);
  dv.setUint8(2, p.flags & 0xff);
  dv.setUint8(3, Math.max(0, Math.min(255, p.lives)) | 0);
  dv.setFloat32(4, p.x, true);
  dv.setFloat32(8, p.y, true);
  dv.setFloat32(12, p.z, true);
  dv.setFloat32(16, p.speed, true);
  dv.setFloat32(20, p.vx, true);
  dv.setFloat32(24, p.vy, true);
  return buf;
}

export function decodeState(data: ArrayBuffer | ArrayBufferView): StatePacket | null {
  const view =
    data instanceof ArrayBuffer
      ? new DataView(data)
      : new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.byteLength !== STATE_PACKET_SIZE) return null;
  const p: StatePacket = {
    type: view.getUint8(0),
    id: view.getUint8(1),
    flags: view.getUint8(2),
    lives: view.getUint8(3),
    x: view.getFloat32(4, true),
    y: view.getFloat32(8, true),
    z: view.getFloat32(12, true),
    speed: view.getFloat32(16, true),
    vx: view.getFloat32(20, true),
    vy: view.getFloat32(24, true),
  };
  for (const k of ['x', 'y', 'z', 'speed', 'vx', 'vy'] as const) if (!Number.isFinite(p[k])) return null;
  return p;
}

// ---------------------------------------------------------------------------

export function sanitizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} _\-.]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 12)
    .trim();
  return cleaned.length >= 3 ? cleaned : null;
}

export function isRoomCode(code: unknown): code is string {
  return (
    typeof code === 'string' &&
    code.length === ROOM_CODE_LEN &&
    [...code].every((c) => ROOM_ALPHABET.includes(c))
  );
}

/** Classement d'une manche : arrivés par temps, puis les autres par distance. */
export function rankRound(rows: { id: number; finished: boolean; time: number; dist: number }[], mode: MultiMode): number[] {
  const sorted = [...rows].sort((a, b) => {
    if (mode === 'race') {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished) return a.time - b.time || a.id - b.id;
    }
    return b.dist - a.dist || a.id - b.id;
  });
  return sorted.map((r) => r.id);
}
