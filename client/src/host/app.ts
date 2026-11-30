// Application côté écran de jeu : états, boucle, modes (solo, écran partagé, en ligne), HUD.

import './host.css';
import QRCode from 'qrcode';
import {
  DEFAULT_MATCH,
  FINISH_GRACE_MS,
  GameMode,
  HostToPad,
  MODE_LABEL,
  MSG_STATE,
  MULTI_LABEL,
  MatchConfig,
  MultiMode,
  OnlineLobby,
  OnlineResultRow,
  PLAYER_COLORS,
  PadButton,
  PadToHost,
  RANK_POINTS,
  ST_ALIVE,
  ST_BOOST,
  ST_FINISHED,
  ST_INVULN,
  ST_OUT,
  ST_SHIELD,
  ShipId,
  StatePacket,
  encodeState,
  isRoomCode,
  isShipId,
  rankRound,
  sanitizeConfig,
  sanitizeName,
} from '../../../shared/protocol';
import { dailySeed } from '../../../shared/prng';
import { Pilot, PilotInput, SIM_DT, SOLO_RULES, SimEvent, autopilotInput, multiRules } from '../../../shared/sim';
import { DISTRICT_LEN, DISTRICT_NAMES, DISTRICT_TAGLINES, PICKUP_LABEL, World, clamp } from '../../../shared/world';
import { AudioEngine } from './audio';
import { PICKUP_COLOR } from './game/city';
import { GameRenderer, RemoteShip } from './game/renderer';
import { Device, LocalInput, NavAction, deviceKey } from './localInput';
import { HostNet } from './net';
import { OnlineClient } from './online';
import { Profile, isUnlocked, loadProfile, recordRun, saveProfile, store } from './profile';
import {
  LeaderEntry,
  ResultRow,
  esc,
  fmt,
  fmtTime,
  hangarHtml,
  hudHtml,
  localHtml,
  menuHtml,
  olobbyHtml,
  onlineHtml,
  ordinal,
  overHtml,
  resultsHtml,
  settingsHtml,
} from './screens';

const params = new URLSearchParams(location.search);
const DEBUG = params.get('debug') === '1';

const ui = document.getElementById('ui')!;
const canvas = document.getElementById('gl') as HTMLCanvasElement;

export type Screen = 'menu' | 'local' | 'online' | 'olobby' | 'hangar' | 'settings' | 'game' | 'over' | 'results';
type Play = 'countdown' | 'playing' | 'paused';

export interface Seat {
  device: Device;
  name: string;
  color: string;
  ship: ShipId;
  points: number;
  wins: number;
}

export type Session =
  | { kind: 'demo' }
  | { kind: 'solo'; mode: GameMode; padSlot: number }
  | { kind: 'local'; config: MatchConfig; round: number }
  | { kind: 'online'; config: MatchConfig; round: number };

interface RunResult {
  distance: number;
  score: number;
  bestCombo: number;
  grazes: number;
  maxSpeed: number;
  rings: number;
  perfects: number;
  gems: number;
  duration: number;
  rank?: number;
  personalBest: boolean;
  name: string;
}

interface Remote {
  id: number;
  name: string;
  color: string;
  view: RemoteShip;
  pkt: StatePacket | null;
  at: number;
  x: number;
  y: number;
  z: number;
  out: boolean;
  finished: boolean;
  done: boolean;
  doneTime: number;
  doneDist: number;
}

interface Standing {
  name: string;
  color: string;
  z: number;
  finished: boolean;
  out: boolean;
  time: number;
  me: boolean;
  lives: number;
}

const ZERO: PilotInput = { x: 0, y: 0, boost: false, brake: false };
const SCREEN_TITLE: Record<Screen, string> = {
  menu: 'Menu',
  local: 'Écran partagé',
  online: 'En ligne',
  olobby: 'Salon en ligne',
  hangar: 'Hangar',
  settings: 'Réglages',
  game: 'En vol',
  over: 'Crash !',
  results: 'Résultats',
};

export class Game {
  net: HostNet;
  online: OnlineClient;
  audio = new AudioEngine();
  input = new LocalInput();
  renderer: GameRenderer;
  profile: Profile = loadProfile();

  screen: Screen = 'menu';
  play: Play = 'countdown';
  session: Session = { kind: 'demo' };
  world = new World(1);
  pilots: Pilot[] = [];
  seats: Seat[] = [];
  simTime = 0;
  private acc = 0;
  private seed = 1;

  // écran partagé
  localSeats: Seat[] = [];
  localConfig: MatchConfig = { ...DEFAULT_MATCH };

  // interface
  menuMode: GameMode = 'solo';
  leaderboard: LeaderEntry[] = [];
  lastResult: RunResult | null = null;
  newUnlocks: ShipId[] = [];
  results: {
    rows: ResultRow[];
    final: boolean;
    round: number;
    rounds: number;
    mode: MultiMode;
    dist: number;
    online: boolean;
    owner: boolean;
  } | null = null;
  form = { name: this.profile.name === 'Pilote' ? '' : this.profile.name, code: '', error: '' };
  hangarShip: ShipId = this.profile.ship;
  copied = false;
  qrSvg = '';
  roomCode = '';
  padUrl = '';
  private dirty = true;
  private lastScreen: Screen | null = null;
  private hud: Record<string, HTMLElement> = {};

  // manche en cours
  private countdownT = 0;
  private lastCountBeep = -1;
  private crashSlowmo = 0;
  private endTimer = -1;
  private deadline = -1; // course locale : temps de simulation limite
  private autoPaused = false;
  private pauseInfo = '';
  private quitPrompt = false;
  private lastDistrict = -1;
  private runToken: Promise<string | null> = Promise.resolve(null);
  private ghostRec: number[] = [];
  private ghostLoaded: number[] | null = null;
  private lastFrame = performance.now();
  private boostTimer = 0;
  /** test : pilotage automatique des joueurs */
  debugAuto = false;

  // en ligne
  private remotes = new Map<number, Remote>();
  private startLocal = 0; // performance.now() du départ
  private sentFinish = false;
  private myFinal: { time: number; dist: number; finished: boolean } | null = null;
  private onlineDeadline = 0; // heure serveur
  private stateTimer = 0;
  private linkDown = false;
  private stateBuf = new ArrayBuffer(28);

  constructor() {
    this.renderer = new GameRenderer(canvas, this.world, DEBUG);
    this.applySettings();
    this.net = new HostNet({
      onRoom: async (code, url) => {
        this.roomCode = code;
        this.padUrl = url;
        this.qrSvg = await QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#0b0d14', light: '#ffffff' } });
        this.invalidate();
      },
      onPadJoin: (slot) => {
        this.audio.blip([660, 990], 'triangle', 0.07, 0.12);
        if (this.screen === 'local') this.addLocalSeat({ kind: 'pad', slot });
        this.invalidate();
      },
      onPadLeave: (slot, final) => {
        if (final && this.screen === 'local') this.removeLocalSeat({ kind: 'pad', slot });
        this.invalidate();
      },
      onPadMessage: (slot, m) => this.onPadMessage(slot, m),
      onDisconnect: () => {
        this.roomCode = '';
        this.qrSvg = '';
        this.localSeats = this.localSeats.filter((s) => s.device.kind !== 'pad');
        this.invalidate();
      },
    });
    this.net.connect();
    this.online = new OnlineClient({
      onLobby: (l) => this.onOnlineLobby(l),
      onGo: (m) => this.startOnlineRound(m),
      onDone: (m) => {
        const r = this.remotes.get(m.id);
        if (!r) return;
        r.done = true;
        r.finished = m.finished;
        r.out = !m.finished;
        r.doneTime = m.time / 1000;
        r.doneDist = m.dist;
        const survival = this.session.kind === 'online' && this.session.config.mode === 'survival';
        if (survival && m.finished) r.out = false;
        if (this.screen === 'game' && !(survival && m.finished)) this.toast(m.finished ? `${r.name} a franchi la ligne` : `${r.name} est éliminé`, r.color);
      },
      onDeadline: (at) => (this.onlineDeadline = at),
      onResults: (m) => this.showOnlineResults(m),
      onState: (p) => {
        const r = this.remotes.get(p.id);
        if (!r) return;
        r.pkt = p;
        r.at = performance.now();
        if (!r.done) {
          r.out = (p.flags & ST_OUT) !== 0;
          r.finished = (p.flags & ST_FINISHED) !== 0;
        }
      },
      onError: (code) => {
        this.form.error =
          code === 'room_not_found' ? 'Salon introuvable. Vérifie le code.' : code === 'room_full' ? 'Salon complet (8 joueurs).' : code === 'bad_name' ? 'Pseudo : 3 à 12 caractères.' : 'Connexion impossible. Réessaie.';
        if (this.screen !== 'online') this.go('online');
        else this.invalidate();
      },
      onClosed: () => {
        this.toast('Connexion au salon perdue');
        this.linkDown = false;
        if (this.session.kind === 'online' || this.screen === 'olobby' || this.screen === 'results') this.toMenu();
      },
      onLink: (up) => {
        this.linkDown = !up;
        this.toast(up ? 'Connexion rétablie' : 'Connexion perdue, reprise…');
      },
    });

    this.setupDemo();
    this.bindInput();
    void this.fetchLeaderboard();
    const invite = (params.get('salon') ?? '').toUpperCase();
    if (isRoomCode(invite)) {
      this.form.code = invite;
      this.screen = 'online';
    }
    this.renderScreen();
    requestAnimationFrame((t) => this.frame(t));
    (window as unknown as Record<string, unknown>).__game = this;
  }

  // ------------------------------------------------------------------------
  // Réglages, navigation entre écrans
  // ------------------------------------------------------------------------

  private applySettings() {
    const s = this.profile.settings;
    this.audio.setVolumes(s.music, s.sfx);
    this.renderer.setQuality(s.quality);
    this.renderer.calm = s.calm;
  }

  private invalidate() {
    this.dirty = true;
  }

  go(screen: Screen) {
    this.screen = screen;
    this.renderer.showcase = screen === 'hangar';
    this.copied = false;
    this.invalidate();
  }

  /** Retour au menu : on quitte la partie en cours et on relance le vol de démonstration. */
  toMenu() {
    if (this.online.active) this.online.leave();
    this.remotes.clear();
    this.renderer.setRemotes([]);
    this.session = { kind: 'demo' };
    this.results = null;
    this.setupDemo();
    void this.fetchLeaderboard();
    this.go('menu');
  }

  padColor(slot: number): string {
    const seat = [...this.seats, ...this.localSeats].find((s) => s.device.kind === 'pad' && s.device.slot === slot);
    return seat?.color ?? PLAYER_COLORS[slot];
  }

  private toast(text: string, color?: string) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    if (color) el.style.setProperty('--c', color);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  // ------------------------------------------------------------------------
  // Actions : clics, clavier, manettes et téléphones passent tous par ici
  // ------------------------------------------------------------------------

  act(id: string, arg = '', fromPad = -1) {
    this.audio.unlock();
    const s = this.screen;
    switch (id) {
      case 'solo':
      case 'daily':
        if (s === 'menu') this.startSolo(id, fromPad);
        break;
      case 'local':
        if (s !== 'menu') break;
        this.localSeats = [];
        for (const p of this.net.pads) if (p.connected) this.addLocalSeat({ kind: 'pad', slot: p.slot });
        this.go('local');
        break;
      case 'online':
        if (s !== 'menu') break;
        this.form.error = '';
        this.go('online');
        break;
      case 'hangar':
        if (s !== 'menu') break;
        this.hangarShip = this.profile.ship;
        this.go('hangar');
        break;
      case 'settings':
        if (s === 'menu') this.go('settings');
        break;
      case 'back':
        if (s === 'game') this.act('pause');
        else if (s === 'olobby') this.act('oleave');
        else if (s === 'results' && this.results?.online) this.act('oleave');
        else if (s !== 'menu') {
          if (s === 'hangar' && this.session.kind === 'demo') this.setDemoShip(this.profile.ship);
          this.audio.ui('back');
          if (s === 'over' || s === 'results') this.toMenu();
          else this.go('menu');
        }
        break;
      case 'menu':
        this.audio.ui('back');
        this.toMenu();
        break;

      // ----- écran partagé
      case 'kb': {
        if (s !== 'local') break;
        const d: Device = { kind: 'kb', set: arg === '1' ? 1 : 0 };
        if (this.localSeats.some((x) => deviceKey(x.device) === deviceKey(d))) this.removeLocalSeat(d);
        else this.addLocalSeat(d);
        this.invalidate();
        break;
      }
      case 'cfg':
        if (s !== 'local') break;
        this.localConfig = sanitizeConfig(this.parseCfg(arg), this.localConfig);
        this.invalidate();
        break;
      case 'start':
        if (s === 'local' && this.localSeats.length >= 2) this.startLocalMatch();
        else if (s === 'olobby') this.act('ostart');
        break;
      case 'next':
        if (s !== 'results' || this.session.kind !== 'local') break;
        if (this.results?.final) this.startLocalMatch();
        else this.startLocalRound();
        break;

      // ----- en ligne
      case 'create':
      case 'join': {
        if (s !== 'online') break;
        const name = sanitizeName(this.form.name);
        if (!name) {
          this.form.error = 'Choisis un pseudo de 3 à 12 caractères.';
          this.invalidate();
          break;
        }
        this.profile.name = name;
        saveProfile(this.profile);
        if (id === 'join') {
          const code = this.form.code.trim().toUpperCase();
          if (!isRoomCode(code)) {
            this.form.error = 'Le code du salon fait 4 lettres.';
            this.invalidate();
            break;
          }
          this.form.error = '';
          this.online.join(code, name, this.profile.ship);
        } else {
          this.form.error = '';
          this.online.create(name, this.profile.ship);
        }
        break;
      }
      case 'ocfg':
        if (s === 'olobby') this.online.send({ t: 'config', config: this.parseCfg(arg) });
        break;
      case 'ostart':
        if (this.online.lobby && this.online.lobby.you === this.online.lobby.owner) this.online.send({ t: 'start' });
        break;
      case 'otolobby':
        this.online.send({ t: 'toLobby' });
        break;
      case 'oleave':
        this.audio.ui('back');
        this.toMenu();
        break;
      case 'copy':
        if (this.online.lobby) {
          void navigator.clipboard?.writeText(`${location.origin}/?salon=${this.online.lobby.code}`).catch(() => {});
          this.copied = true;
          this.invalidate();
        }
        break;

      // ----- en vol / fin de manche
      case 'pause':
        this.togglePause();
        break;
      case 'resume':
        if (this.quitPrompt) {
          this.quitPrompt = false;
          this.renderCenter();
        } else if (this.play === 'paused') this.togglePause();
        break;
      case 'replay':
        if (s === 'over' && this.session.kind === 'solo') this.startSolo(this.session.mode, this.session.padSlot, true);
        break;

      // ----- hangar / réglages
      case 'ship':
        if (s !== 'hangar' || !isShipId(arg)) break;
        this.hangarShip = arg;
        if (isUnlocked(this.profile, arg)) {
          this.profile.ship = arg;
          saveProfile(this.profile);
          this.audio.ui('ok');
        } else this.audio.ui('move');
        this.setDemoShip(arg);
        this.invalidate();
        break;
      case 'set': {
        const [k, v] = arg.split(':');
        const st = this.profile.settings;
        if (k === 'quality' && ['auto', 'high', 'medium', 'low'].includes(v)) st.quality = v as typeof st.quality;
        if (k === 'calm') st.calm = v === '1';
        saveProfile(this.profile);
        this.applySettings();
        this.invalidate();
        break;
      }
    }
  }

  private parseCfg(arg: string): Partial<MatchConfig> {
    const [k, v] = arg.split(':');
    if (k === 'mode') return { mode: v as MultiMode };
    if (k === 'dist') return { dist: Number(v) };
    if (k === 'rounds') return { rounds: Number(v) };
    return {};
  }

  // ------------------------------------------------------------------------
  // Téléphones (manettes et télécommandes)
  // ------------------------------------------------------------------------

  private onPadMessage(slot: number, m: PadToHost) {
    switch (m.t) {
      case 'hello':
      case 'name': {
        const seat = this.localSeats.find((s) => s.device.kind === 'pad' && s.device.slot === slot);
        if (seat) seat.name = this.net.pads[slot].name;
        if (this.screen === 'local' && !seat) this.addLocalSeat({ kind: 'pad', slot });
        this.invalidate();
        break;
      }
      case 'act':
        if (typeof m.id === 'string' && m.id.length < 24) this.act(m.id, '', slot);
        break;
    }
  }

  private padPilots(slot: number): boolean {
    if (this.screen !== 'game') return false;
    return this.seats.some((s) => s.device.kind === 'all' || (s.device.kind === 'pad' && s.device.slot === slot));
  }

  private padButtons(): PadButton[] {
    const b = (id: string, label: string, primary = false): PadButton => ({ id, label, primary });
    switch (this.screen) {
      case 'menu':
        return [b('solo', 'Solo infini', true), b('daily', 'Défi du jour'), b('local', 'Écran partagé'), b('online', 'En ligne')];
      case 'local':
        return [b('start', this.localSeats.length >= 2 ? 'Lancer la partie' : 'En attente de joueurs…', true), b('back', 'Menu')];
      case 'online':
        return [b('back', 'Menu')];
      case 'olobby':
        return this.online.lobby && this.online.lobby.you === this.online.lobby.owner ? [b('ostart', 'Lancer la partie', true), b('oleave', 'Quitter')] : [b('oleave', 'Quitter')];
      case 'game':
        if (this.play === 'paused') return [b('resume', 'Reprendre', true), b('menu', 'Menu')];
        return [];
      case 'over':
        return [b('replay', 'Rejouer', true), b('menu', 'Menu')];
      case 'results':
        if (this.results?.online) return this.results.owner ? [b('ostart', this.results.final ? 'Revanche' : 'Manche suivante', true), b('oleave', 'Quitter')] : [b('oleave', 'Quitter')];
        return [b('next', this.results?.final ? 'Revanche' : 'Manche suivante', true), b('menu', 'Menu')];
      default:
        return [b('back', 'Retour')];
    }
  }

  private padInfo(): string | undefined {
    if (this.screen === 'game' && this.play === 'paused') return this.pauseInfo;
    if (this.screen === 'local') return 'Chaque joueur rejoint avec son téléphone, une manette ou le clavier.';
    if (this.screen === 'online') return 'Crée ou rejoins un salon sur l’écran de jeu.';
    if (this.screen === 'olobby') return 'Ton téléphone sert de manette pendant la course.';
    if (this.screen === 'menu') return 'Tiens le téléphone comme un volant. Calibrage automatique au départ.';
    return undefined;
  }

  broadcastPads() {
    const buttons = this.padButtons();
    const info = this.padInfo();
    const title = this.screen === 'game' ? this.sessionTitle() : SCREEN_TITLE[this.screen];
    for (const p of this.net.pads) {
      if (!p.connected) continue;
      this.net.send(p.slot, { t: 'state', title, inGame: this.screen === 'game', pilot: this.padPilots(p.slot), color: this.padColor(p.slot), info, buttons });
    }
  }

  private sessionTitle(): string {
    const s = this.session;
    if (s.kind === 'solo') return MODE_LABEL[s.mode];
    if (s.kind === 'local' || s.kind === 'online') return `${MULTI_LABEL[s.config.mode]} · manche ${s.round}/${s.config.rounds}`;
    return 'Menu';
  }

  private haptic(i: number, p: Extract<HostToPad, { t: 'haptic' }>['p']) {
    const d = this.seats[i]?.device;
    if (!d) return;
    if (d.kind === 'pad') this.net.send(d.slot, { t: 'haptic', p });
    else if (d.kind === 'all') for (const pad of this.net.pads) if (pad.connected) this.net.send(pad.slot, { t: 'haptic', p });
  }

  // ------------------------------------------------------------------------
  // Écran partagé : places
  // ------------------------------------------------------------------------

  private addLocalSeat(device: Device) {
    if (this.localSeats.length >= 4 || this.localSeats.some((s) => deviceKey(s.device) === deviceKey(device))) return;
    const n = this.localSeats.length;
    let name = this.profile.name;
    if (device.kind === 'pad') name = this.net.pads[device.slot].name;
    else if (device.kind === 'kb') name = device.set === 0 ? this.profile.name : 'Flèches';
    else if (device.kind === 'gp') name = `Manette ${device.index + 1}`;
    this.localSeats.push({ device, name, color: PLAYER_COLORS[n], ship: this.profile.ship, points: 0, wins: 0 });
    this.recolorSeats();
    this.audio.ui('ok');
  }

  private removeLocalSeat(device: Device) {
    this.localSeats = this.localSeats.filter((s) => deviceKey(s.device) !== deviceKey(device));
    this.recolorSeats();
  }

  private recolorSeats() {
    this.localSeats.forEach((s, i) => (s.color = PLAYER_COLORS[i]));
  }

  // ------------------------------------------------------------------------
  // Démarrage des manches
  // ------------------------------------------------------------------------

  /** Vol de démonstration derrière les menus : une fusée en pilote automatique. */
  private setupDemo() {
    this.world = new World((Math.random() * 2 ** 32) >>> 0);
    this.renderer.setWorld(this.world);
    const p = new Pilot(this.world, { lives: Infinity, finishZ: Infinity, startShield: false });
    p.invulnT = 1e9;
    this.pilots = [p];
    this.seats = [];
    this.renderer.setPilots([{ pilot: p, color: PLAYER_COLORS[0], ship: this.screen === 'hangar' ? this.hangarShip : this.profile.ship }]);
    this.simTime = 0;
    this.acc = 0;
  }

  private setDemoShip(ship: ShipId) {
    const p = this.pilots[0];
    if (this.session.kind === 'demo' && p) this.renderer.setPilots([{ pilot: p, color: PLAYER_COLORS[0], ship }]);
  }

  private newWorld(seed: number, finishZ?: number, multi = false) {
    this.seed = seed >>> 0;
    this.world = new World(this.seed, { finishZ, multi });
    this.renderer.setWorld(this.world);
    this.simTime = 0;
    this.acc = 0;
  }

  private resetRound() {
    this.endTimer = -1;
    this.deadline = -1;
    this.crashSlowmo = 0;
    this.autoPaused = false;
    this.quitPrompt = false;
    this.lastDistrict = -1;
    this.lastCountBeep = -1;
    this.sentFinish = false;
    this.myFinal = null;
    this.onlineDeadline = 0;
    this.results = null;
    this.hud = {};
    ui.innerHTML = '';
  }

  startSolo(mode: GameMode, padSlot = -1, replay = false) {
    this.audio.unlock();
    this.session = { kind: 'solo', mode, padSlot };
    this.newWorld(mode === 'daily' ? dailySeed() : (Math.random() * 2 ** 32) >>> 0);
    const p = new Pilot(this.world, SOLO_RULES);
    this.pilots = [p];
    const name = padSlot >= 0 && this.net.pads[padSlot]?.connected ? this.net.pads[padSlot].name : this.profile.name;
    this.seats = [{ device: { kind: 'all' }, name, color: PLAYER_COLORS[0], ship: this.profile.ship, points: 0, wins: 0 }];
    this.renderer.setRemotes([]);
    this.renderer.setPilots([{ pilot: p, color: PLAYER_COLORS[0], ship: this.profile.ship }], mode === 'daily');
    this.ghostRec = [];
    this.ghostLoaded = null;
    if (mode === 'daily') {
      try {
        const g = JSON.parse(store.get(`rm_ghost_${this.seed}`) ?? 'null');
        if (g && Array.isArray(g.f)) this.ghostLoaded = g.f;
      } catch {
        /* pas de fantôme */
      }
    }
    this.runToken = fetch('/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode, seed: this.seed }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j?.token ?? null)
      .catch(() => null);
    this.resetRound();
    this.startCountdown(replay ? 1.2 : 3);
  }

  private startLocalMatch() {
    this.audio.unlock();
    const seats = this.localSeats.map((s) => ({ ...s, points: 0, wins: 0 }));
    if (seats.length < 2) return;
    this.localSeats = seats;
    this.seats = seats;
    this.session = { kind: 'local', config: { ...this.localConfig }, round: 0 };
    this.startLocalRound();
  }

  private startLocalRound() {
    const s = this.session;
    if (s.kind !== 'local') return;
    s.round++;
    const cfg = s.config;
    this.newWorld((Math.random() * 2 ** 32) >>> 0, cfg.mode === 'race' ? cfg.dist : undefined, true);
    const rules = multiRules(cfg);
    this.pilots = this.seats.map((_, i) => {
      const p = new Pilot(this.world, rules);
      // grille de départ : chacun sa file
      p.setStartOffset((i - (this.seats.length - 1) / 2) * 5);
      return p;
    });
    this.renderer.setRemotes([]);
    this.renderer.setPilots(this.pilots.map((pilot, i) => ({ pilot, color: this.seats[i].color, ship: this.seats[i].ship })));
    this.resetRound();
    this.startCountdown(3);
  }

  private startOnlineRound(m: { seed: number; startAt: number; round: number; config: MatchConfig; racers: number[] }) {
    const lobby = this.online.lobby;
    if (!lobby || !m.racers.includes(lobby.you)) return;
    this.audio.unlock();
    this.session = { kind: 'online', config: m.config, round: m.round };
    this.newWorld(m.seed, m.config.mode === 'race' ? m.config.dist : undefined, true);
    const me = lobby.players.find((p) => p.id === lobby.you);
    const p = new Pilot(this.world, multiRules(m.config));
    // grille de départ : chacun sa file, selon l'ordre des coureurs
    p.setStartOffset((m.racers.indexOf(lobby.you) - (m.racers.length - 1) / 2) * 3.5);
    this.pilots = [p];
    this.seats = [{ device: { kind: 'all' }, name: me?.name ?? this.profile.name, color: PLAYER_COLORS[lobby.you], ship: this.profile.ship, points: 0, wins: 0 }];
    this.renderer.setPilots([{ pilot: p, color: PLAYER_COLORS[lobby.you], ship: this.profile.ship }]);
    const others = m.racers.filter((id) => id !== lobby.you);
    const views = this.renderer.setRemotes(others.map((id) => ({ id, color: PLAYER_COLORS[id], ship: lobby.players.find((x) => x.id === id)?.ship ?? 'fusee' })));
    this.remotes.clear();
    const start = this.world.pathAt(0);
    others.forEach((id, k) => {
      const pl = lobby.players.find((x) => x.id === id);
      this.remotes.set(id, {
        id,
        name: pl?.name ?? `Joueur ${id + 1}`,
        color: PLAYER_COLORS[id],
        view: views[k],
        pkt: null,
        at: 0,
        x: start.x,
        y: start.y,
        z: 0,
        out: false,
        finished: false,
        done: false,
        doneTime: 0,
        doneDist: 0,
      });
    });
    this.resetRound();
    this.startLocal = this.online.toLocal(m.startAt);
    this.screen = 'game';
    this.renderer.showcase = false;
    this.play = 'countdown';
    this.countdownT = (this.startLocal - performance.now()) / 1000;
    for (const pad of this.net.pads) if (pad.connected) this.net.send(pad.slot, { t: 'calibrate' });
    this.invalidate();
  }

  private startCountdown(sec: number) {
    this.screen = 'game';
    this.renderer.showcase = false;
    this.play = 'countdown';
    this.countdownT = sec;
    this.lastCountBeep = -1;
    this.autoPaused = false;
    for (const p of this.net.pads) if (p.connected && this.padPilots(p.slot)) this.net.send(p.slot, { t: 'calibrate' });
    this.invalidate();
  }

  togglePause() {
    if (this.screen !== 'game') return;
    if (this.session.kind === 'online') {
      // en ligne, la course continue : on propose seulement de quitter
      this.quitPrompt = !this.quitPrompt;
      this.renderCenter();
      return;
    }
    if (this.play === 'playing') this.pause(false, 'Pause');
    else if (this.play === 'paused') this.startCountdown(1.2);
  }

  private pause(auto: boolean, info: string) {
    if (this.play !== 'playing') return;
    this.play = 'paused';
    this.autoPaused = auto;
    this.pauseInfo = info;
    this.invalidate();
  }

  // ------------------------------------------------------------------------
  // Fin des manches
  // ------------------------------------------------------------------------

  private async finishSolo() {
    const s = this.session;
    if (s.kind !== 'solo') return;
    const p = this.pilots[0];
    const name = this.seats[0].name;
    const key = s.mode === 'daily' ? `rm_best_daily_${this.seed}` : 'rm_best_solo';
    const prevBest = Number(store.get(key) ?? 0);
    const score = p.totalScore;
    const res: RunResult = {
      distance: p.z,
      score,
      bestCombo: p.bestCombo,
      grazes: p.grazes,
      maxSpeed: p.maxSpeed,
      rings: p.rings,
      perfects: p.perfects,
      gems: p.gems,
      duration: p.time,
      personalBest: score > prevBest && prevBest > 0,
      name,
    };
    if (score > prevBest) store.set(key, String(score));
    if (s.mode === 'daily') {
      try {
        const g = JSON.parse(store.get(`rm_ghost_${this.seed}`) ?? 'null');
        if (!g || g.d < p.z) store.set(`rm_ghost_${this.seed}`, JSON.stringify({ d: p.z, f: this.ghostRec }));
      } catch {
        /* stockage plein */
      }
    }
    this.newUnlocks = recordRun(this.profile, { solo: true, dist: p.z, combo: p.bestCombo, gems: p.gems, score });
    this.lastResult = res;
    this.menuMode = s.mode;
    this.go('over');
    const lines = [`${fmt(res.distance)} m`, `Score ${fmt(res.score)}`];
    const tell = () => {
      for (const pad of this.net.pads) if (pad.connected) this.net.send(pad.slot, { t: 'result', title: res.personalBest ? 'Nouveau record !' : 'Crash !', lines: [...lines, ...(res.rank ? [`Rang #${res.rank}`] : [])] });
    };
    tell();
    // envoi au classement
    const token = await this.runToken;
    if (token) {
      try {
        const r = await fetch('/api/scores', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, name, distance: p.z, score, bestCombo: p.bestCombo, duration: p.time }),
        });
        if (r.ok) {
          res.rank = (await r.json()).rank;
          tell();
        }
      } catch {
        /* hors ligne : pas de classement */
      }
    }
    await this.fetchLeaderboard();
    if (this.screen === 'over' && this.lastResult === res) this.invalidate();
  }

  private finishLocalRound() {
    const s = this.session;
    if (s.kind !== 'local') return;
    const raw = this.pilots.map((p, i) => ({ id: i, finished: p.finished, time: (p.finished ? p.finishTime : p.time) * 1000, dist: p.z }));
    const order = rankRound(raw, s.config.mode);
    const final = s.round >= s.config.rounds;
    const rows: ResultRow[] = order.map((i, k) => {
      const seat = this.seats[i];
      const pts = RANK_POINTS[Math.min(k, RANK_POINTS.length - 1)];
      seat.points += pts;
      if (k === 0) seat.wins++;
      return { name: seat.name, color: seat.color, rank: k + 1, finished: raw[i].finished, time: raw[i].time / 1000, dist: raw[i].dist, pts, total: seat.points, me: false };
    });
    const gems = this.pilots.reduce((a, p) => a + p.gems, 0);
    recordRun(this.profile, { solo: false, dist: Math.max(...this.pilots.map((p) => p.z)), combo: Math.max(...this.pilots.map((p) => p.bestCombo)), gems, score: 0 });
    this.results = { rows, final, round: s.round, rounds: s.config.rounds, mode: s.config.mode, dist: s.config.dist, online: false, owner: true };
    this.audio.fanfare(final);
    this.seats.forEach((seat) => {
      if (seat.device.kind !== 'pad') return;
      const row = rows.find((r) => r.name === seat.name && r.color === seat.color);
      if (row) this.net.send(seat.device.slot, { t: 'result', title: final ? 'Fin de la partie' : `Manche ${s.round}/${s.config.rounds}`, lines: [`${ordinal(row.rank)} · +${row.pts} pts`, `Total ${row.total} pts`] });
    });
    this.go('results');
  }

  private showOnlineResults(m: { round: number; final: boolean; rows: OnlineResultRow[] }) {
    const lobby = this.online.lobby;
    if (!lobby) return;
    const rows: ResultRow[] = m.rows.map((r) => ({
      name: lobby.players.find((p) => p.id === r.id)?.name ?? `Joueur ${r.id + 1}`,
      color: PLAYER_COLORS[r.id],
      rank: r.rank,
      finished: r.finished,
      time: r.time / 1000,
      dist: r.dist,
      pts: r.pts,
      total: r.total,
      me: r.id === lobby.you,
    }));
    const mine = m.rows.find((r) => r.id === lobby.you);
    if (mine && this.session.kind === 'online') {
      const p = this.pilots[0];
      recordRun(this.profile, { solo: false, dist: mine.dist, combo: p?.bestCombo ?? 1, gems: p?.gems ?? 0, score: 0, won: mine.rank === 1 && m.rows.length > 1 });
      this.audio.fanfare(mine.rank === 1);
      for (const pad of this.net.pads)
        if (pad.connected) this.net.send(pad.slot, { t: 'result', title: m.final ? 'Fin de la partie' : `Manche ${m.round}`, lines: [`${ordinal(mine.rank)} · +${mine.pts} pts`, `Total ${mine.total} pts`] });
    }
    this.results = { rows, final: m.final, round: m.round, rounds: lobby.config.rounds, mode: lobby.config.mode, dist: lobby.config.dist, online: true, owner: lobby.you === lobby.owner };
    // spectateur arrivé en cours de manche : il reste dans le salon
    if (this.session.kind === 'online' || this.screen === 'olobby') this.go('results');
  }

  private onOnlineLobby(l: OnlineLobby) {
    if (this.screen === 'online') this.go('olobby');
    else if (this.screen === 'results' && this.results?.online) {
      this.results.owner = l.you === l.owner;
      const racing = l.state === 'racing' && !!l.players.find((p) => p.id === l.you)?.racing;
      if (l.state === 'lobby' || (l.state === 'racing' && !racing)) {
        // l'hôte est revenu au salon (ou a relancé sans moi) : retour au salon
        this.session = { kind: 'demo' };
        this.setupDemo();
        this.go('olobby');
      } else this.invalidate();
    } else if (this.screen === 'olobby') this.invalidate();
  }

  async fetchLeaderboard() {
    try {
      const q = this.menuMode === 'daily' ? `mode=daily&seed=${dailySeed()}` : `mode=solo`;
      const r = await fetch(`/api/leaderboard?${q}&limit=8`);
      if (r.ok) this.leaderboard = (await r.json()).entries;
    } catch {
      this.leaderboard = [];
    }
    if (this.screen === 'menu' || this.screen === 'over') this.invalidate();
  }

  // ------------------------------------------------------------------------
  // Boucle principale
  // ------------------------------------------------------------------------

  private inputFor(i: number): PilotInput {
    const p = this.pilots[i];
    if (p.finished || this.debugAuto) return autopilotInput(this.world, p);
    const d = this.seats[i]?.device;
    if (!d) return ZERO;
    if (d.kind === 'pad') {
      // manette perdue : la fusée vole droit
      const pad = this.net.pads[d.slot];
      if (!this.net.isFresh(d.slot, 250)) return ZERO;
      return { x: pad.x, y: pad.y, boost: pad.boost, brake: pad.brake };
    }
    const inp = this.input.read(d);
    if (d.kind !== 'all') return inp;
    let { x, y, boost, brake } = inp;
    for (const pad of this.net.pads) {
      if (!this.net.isFresh(pad.slot, 250)) continue;
      x += pad.x;
      y += pad.y;
      boost ||= pad.boost;
      brake ||= pad.brake;
    }
    return { x: clamp(x, -1, 1), y: clamp(y, -1, 1), boost, brake };
  }

  private frame(now: number) {
    requestAnimationFrame((t) => this.frame(t));
    const realDt = Math.min(0.1, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    this.input.update(realDt);
    this.pollGamepads();

    let alpha = 1;
    const p0 = this.pilots[0];
    if (this.session.kind === 'demo') {
      // démo en arrière-plan
      if (p0) {
        this.acc += realDt;
        let steps = 0;
        while (this.acc >= SIM_DT && steps++ < 12) {
          p0.step(SIM_DT, autopilotInput(this.world, p0), this.simTime, []);
          this.simTime += SIM_DT;
          this.acc -= SIM_DT;
        }
        if (steps >= 12) this.acc = 0;
        if (p0.z > 9000) this.setupDemo();
        alpha = this.acc / SIM_DT;
      }
    } else if (this.screen === 'game') {
      if (this.play === 'countdown') this.stepCountdown(realDt);
      else if (this.play === 'playing') {
        this.stepPlaying(realDt);
        alpha = this.acc / SIM_DT;
      } else if (this.autoPaused && this.session.kind === 'solo' && this.session.padSlot >= 0 && this.net.isFresh(this.session.padSlot, 120)) this.startCountdown(1.2);
    }
    if (this.session.kind === 'online') this.updateOnline(realDt);

    // jauge de boost vers les téléphones (10 Hz)
    this.boostTimer -= realDt;
    if (this.boostTimer <= 0 && this.screen === 'game') {
      this.boostTimer = 0.1;
      this.pilots.forEach((p, i) => {
        const d = this.seats[i]?.device;
        const v = Math.round(p.boost * 100) / 100;
        if (d?.kind === 'pad') this.net.send(d.slot, { t: 'boost', v });
        else if (d?.kind === 'all') for (const pad of this.net.pads) if (pad.connected) this.net.send(pad.slot, { t: 'boost', v });
      });
    }

    const lead = this.pilots[0];
    const playing = this.screen === 'game' && this.play === 'playing';
    const flying = (playing && !!lead && lead.alive) || this.session.kind === 'demo';
    const solo = this.session.kind === 'solo';
    const ts = playing ? (this.crashSlowmo > 0 ? 0.3 : 1) * (solo && lead ? lead.timeScale : 1) : 1;
    this.audio.update(lead ? clamp((lead.speed - 60) / 220, 0, 1) * (this.session.kind === 'demo' ? 0.35 : 1) : 0, playing && !!lead?.boosting, flying, ts);

    this.input.touch.setVisible(this.screen === 'game' && this.input.touch.seen && this.seats.some((s) => s.device.kind === 'all'));
    if (this.dirty) this.renderScreen();
    const daily = this.session.kind === 'solo' && this.session.mode === 'daily';
    this.renderer.render(Math.min(1, alpha), realDt * ts, this.simTime, daily ? (i) => this.ghostAt(i) : undefined);
    this.updateHud();
  }

  private stepCountdown(realDt: number) {
    if (this.session.kind === 'online') this.countdownT = (this.startLocal - performance.now()) / 1000;
    else this.countdownT -= realDt;
    const n = Math.ceil(this.countdownT);
    if (n !== this.lastCountBeep && n >= 0 && n <= 3) {
      this.lastCountBeep = n;
      this.audio.countdown(n === 0);
      this.renderCenter();
    }
    if (this.countdownT <= 0) {
      this.play = 'playing';
      this.acc = 0;
      if (this.session.kind !== 'online') this.startLocal = performance.now();
      for (const p of this.net.pads) if (p.connected && this.padPilots(p.slot)) this.net.send(p.slot, { t: 'calibrate' });
      this.invalidate();
    }
    for (const p of this.pilots) {
      p.prev.x = p.x;
      p.prev.y = p.y;
      p.prev.z = p.z;
    }
  }

  private stepPlaying(realDt: number) {
    const sess = this.session;
    const solo = sess.kind === 'solo';
    const p0 = this.pilots[0];
    if (solo && sess.padSlot >= 0 && p0.alive) {
      // parti du téléphone : pause automatique si la manette ne répond plus et que personne ne pilote ici
      if (!this.net.isFresh(sess.padSlot, 600) && performance.now() - this.input.lastActive > 600) {
        this.pause(true, this.net.pads[sess.padSlot].connected ? 'Manette inactive…' : 'Manette déconnectée, reconnexion…');
        return;
      }
    }
    if (document.visibilityState !== 'visible' && sess.kind !== 'online') {
      this.pause(false, 'Pause');
      return;
    }
    if (this.crashSlowmo > 0) this.crashSlowmo -= realDt;
    const ts = (this.crashSlowmo > 0 ? 0.3 : 1) * (solo ? p0.timeScale : 1);
    this.acc += realDt * ts;
    let steps = 0;
    const events: SimEvent[] = [];
    while (this.acc >= SIM_DT && steps++ < 14) {
      this.pilots.forEach((p, i) => {
        if (p.out) return;
        events.length = 0;
        p.step(solo ? SIM_DT : SIM_DT * p.timeScale, this.inputFor(i), this.simTime, events);
        for (const e of events) this.onSimEvent(i, e);
      });
      this.simTime += SIM_DT;
      this.acc -= SIM_DT;
      // fantôme : positions à 20 Hz
      if (solo && sess.mode === 'daily' && p0.alive && this.ghostRec.length / 3 < p0.time * 20) {
        this.ghostRec.push(Math.round(p0.x * 10) / 10, Math.round(p0.y * 10) / 10, Math.round(p0.z * 10) / 10);
      }
    }
    if (steps >= 14) this.acc = 0;

    // changement de quartier (vue unique)
    if (this.pilots.length === 1) {
      const k = Math.floor(p0.z / DISTRICT_LEN);
      if (k !== this.lastDistrict && p0.alive) {
        this.lastDistrict = k;
        const d = this.world.districtIndexAt(p0.z);
        this.showBanner(DISTRICT_NAMES[d], DISTRICT_TAGLINES[d]);
      }
    }

    let ended = false;
    if (solo) ended = p0.out;
    else if (sess.kind === 'local') {
      if (sess.config.mode === 'race') {
        if (this.deadline < 0 && this.pilots.some((p) => p.finished)) this.deadline = this.simTime + FINISH_GRACE_MS / 1000;
        ended = this.pilots.every((p) => p.finished) || (this.deadline >= 0 && this.simTime >= this.deadline);
      } else {
        const flying = this.pilots.filter((p) => !p.out);
        const bestOut = Math.max(0, ...this.pilots.filter((p) => p.out).map((p) => p.z));
        ended = flying.length === 0 || (flying.length === 1 && flying[0].z > bestOut + 1);
      }
    }
    if (ended) {
      if (this.endTimer < 0) this.endTimer = solo ? 1.5 : 2;
      this.endTimer -= realDt;
      if (this.endTimer <= 0) {
        this.endTimer = -1;
        if (solo) void this.finishSolo();
        else this.finishLocalRound();
      }
    }
  }

  /** En ligne : envoi de mon état, lissage des autres, fin de manche, mode spectateur. */
  private updateOnline(realDt: number) {
    const sess = this.session;
    if (sess.kind !== 'online') return;
    const me = this.pilots[0];
    const lobby = this.online.lobby;
    const now = performance.now();
    // les autres : extrapolation courte puis lissage
    for (const r of this.remotes.values()) {
      const pk = r.pkt;
      if (pk) {
        const age = Math.min(0.4, (now - r.at) / 1000);
        const moving = (pk.flags & ST_ALIVE) !== 0;
        const tz = pk.z + (moving ? pk.speed * age : 0);
        const tx = pk.x + (moving ? pk.vx * age : 0);
        const ty = pk.y + (moving ? pk.vy * age : 0);
        if (Math.abs(tz - r.z) > 80) {
          r.x = tx;
          r.y = ty;
          r.z = tz;
        } else {
          const k = 1 - Math.exp(-realDt * 14);
          r.x += (tx - r.x) * k;
          r.y += (ty - r.y) * k;
          r.z += (tz - r.z) * k;
        }
        r.view.vx = pk.vx;
        r.view.speed = pk.speed;
      }
      const gone = lobby ? !lobby.players.find((p) => p.id === r.id)?.connected : false;
      r.view.x = r.x;
      r.view.y = r.y;
      r.view.z = r.z;
      r.view.visible = this.screen === 'game' && !!pk && (pk.flags & ST_ALIVE) !== 0 && !gone;
      if (gone && !r.done) r.out = true;
    }
    if (this.screen !== 'game' || this.play !== 'playing' || !me) return;

    // état à 15 Hz
    this.stateTimer -= realDt;
    if (this.stateTimer <= 0) {
      this.stateTimer = 1 / 15;
      const flags =
        (me.alive ? ST_ALIVE : 0) | (me.boosting ? ST_BOOST : 0) | (me.shield ? ST_SHIELD : 0) | (me.finished ? ST_FINISHED : 0) | (me.out ? ST_OUT : 0) | (me.invulnT > 0 ? ST_INVULN : 0);
      // éliminé, ma caméra suit un autre joueur : je n'envoie que ma position finale
      const z = me.out && this.myFinal ? this.myFinal.dist : me.z;
      this.online.sendState(
        encodeState({ type: MSG_STATE, id: 0, flags, lives: Number.isFinite(me.lives) ? me.lives : 0, x: me.x, y: me.y, z, speed: me.speed, vx: me.vx, vy: me.vy }, this.stateBuf),
      );
    }

    if (!this.sentFinish) {
      let done = me.done;
      if (sess.config.mode === 'survival' && !done) {
        // dernier en vol et déjà plus loin que tous les autres : victoire
        const others = [...this.remotes.values()];
        if (others.length && others.every((r) => r.out) && me.z > Math.max(...others.map((r) => (r.done ? r.doneDist : r.z))) + 1) {
          done = true;
          me.finished = true;
          me.invulnT = 1e9;
          this.renderer.confetti(0);
          this.audio.fanfare(true);
        }
      }
      if (done) {
        this.sentFinish = true;
        const finished = sess.config.mode === 'race' && me.finished;
        this.myFinal = { time: (now - this.startLocal) / 1000, dist: me.z, finished };
        this.online.send({ t: 'finish', finished: me.finished, time: Math.round(now - this.startLocal), dist: me.z });
        this.renderCenter();
      }
    } else if (me.out) {
      // éliminé : on suit le meilleur joueur encore en vol
      const target = [...this.remotes.values()].filter((r) => !r.out && r.pkt).sort((a, b) => b.z - a.z)[0];
      if (target) {
        me.prev.x = me.x;
        me.prev.y = me.y;
        me.prev.z = me.z;
        me.x = target.x;
        me.y = target.y;
        me.z = target.z;
        me.speed = target.view.speed;
      }
    }
  }

  private ghostAt(i: number) {
    if (i !== 0 || !this.ghostLoaded || !this.pilots[0]) return null;
    const g = this.ghostLoaded;
    const f = this.pilots[0].time * 20;
    const k = Math.floor(f);
    if ((k + 1) * 3 + 2 >= g.length) return null;
    const t = f - k;
    const lerp = (j: number) => g[k * 3 + j] + (g[(k + 1) * 3 + j] - g[k * 3 + j]) * t;
    return { x: lerp(0), y: lerp(1), z: lerp(2) };
  }

  private onSimEvent(i: number, e: SimEvent) {
    const view = this.renderer.viewRectsCss()[i];
    const p = this.pilots[i];
    switch (e.type) {
      case 'graze':
        this.audio.graze(e.side);
        if (!e.ground) this.renderer.sparks(i, e.side);
        this.renderer.kick(i, 0.35, 0.08, [1, 0.85, 0.3]);
        this.haptic(i, 'graze');
        this.popup(view, e.ground ? `RASE-MOTTES +${e.pts}` : `FRÔLÉ +${e.pts}`, e.ground ? '#7ee08a' : '#ffb347', e.side);
        break;
      case 'ring':
        this.audio.ring(e.perfect);
        this.renderer.kick(i, 0.1, e.perfect ? 0.2 : 0.08, [1, 0.9, 0.4]);
        this.renderer.puff(i, '#ffc83a', e.perfect ? 60 : 30, 22);
        this.haptic(i, 'ring');
        this.popup(view, e.perfect ? `PARFAIT +${e.pts}` : `ANNEAU +${e.pts}`, '#ffd23c', 0);
        break;
      case 'gem':
        this.audio.gem(p.combo);
        this.renderer.puff(i, '#5fe8ff', 8, 12, 0.35);
        break;
      case 'pickup':
        if (e.kind === 'turbo') this.audio.turbo();
        else this.audio.pickup();
        this.renderer.puff(i, PICKUP_COLOR[e.kind], 50, 26);
        this.renderer.kick(i, 0.15, 0.2, [0.6, 0.9, 1]);
        this.haptic(i, 'bonus');
        this.popup(view, PICKUP_LABEL[e.kind].toUpperCase(), PICKUP_COLOR[e.kind], 0);
        break;
      case 'shieldHit':
        this.audio.shieldHit();
        this.renderer.kick(i, 1, 0.5, [0.3, 0.8, 1]);
        this.renderer.puff(i, '#5ad6ff', 80, 30);
        this.haptic(i, 'crash');
        this.popup(view, 'BOUCLIER BRISÉ', '#5ad6ff', 0);
        break;
      case 'brake':
        this.audio.brake();
        break;
      case 'respawn':
        this.audio.respawn();
        this.renderer.puff(i, this.seats[i]?.color ?? '#ffffff', 40, 18);
        break;
      case 'finish':
        this.audio.fanfare(true);
        this.renderer.confetti(i);
        this.haptic(i, 'bonus');
        break;
      case 'crash':
        this.audio.crash();
        this.renderer.explode(i);
        this.haptic(i, 'crash');
        if (this.session.kind === 'solo') this.crashSlowmo = 0.3;
        break;
    }
  }

  // ------------------------------------------------------------------------
  // Entrées de l'interface
  // ------------------------------------------------------------------------

  private focusables(): HTMLElement[] {
    return [...ui.querySelectorAll<HTMLElement>('button[data-act]:not([disabled]), input')];
  }

  private nav(a: NavAction) {
    const list = this.focusables();
    if (!list.length) return;
    const cur = list.indexOf(document.activeElement as HTMLElement);
    if (a === 'ok' || a === 'start') {
      const el = a === 'ok' && cur >= 0 ? list[cur] : ui.querySelector<HTMLElement>('[data-primary]:not([disabled])');
      if (el instanceof HTMLButtonElement) el.click();
      return;
    }
    if (a === 'back') return this.act('back');
    const step = a === 'up' || a === 'left' ? -1 : 1;
    const next = list[cur < 0 ? 0 : (cur + step + list.length) % list.length];
    next.focus();
    this.audio.ui('move');
  }

  private pollGamepads() {
    for (const { index, action } of this.input.pollGamepads()) {
      this.audio.unlock();
      if (this.screen === 'game' && this.play !== 'paused' && !this.quitPrompt) {
        if (action === 'start') this.act('pause');
        continue;
      }
      if (this.screen === 'local') {
        const d: Device = { kind: 'gp', index };
        const seated = this.localSeats.some((s) => deviceKey(s.device) === deviceKey(d));
        if (action === 'ok' && !seated) {
          this.addLocalSeat(d);
          this.invalidate();
          continue;
        }
        if (action === 'back' && seated) {
          this.removeLocalSeat(d);
          this.invalidate();
          continue;
        }
      }
      this.nav(action);
    }
  }

  private bindInput() {
    window.addEventListener('pointerdown', () => {
      const was = this.audio.started;
      this.audio.unlock();
      if (!was && this.screen === 'menu') this.invalidate();
    });
    ui.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!el || (el as HTMLButtonElement).disabled) return;
      const id = el.dataset.act!;
      if (!['ship', 'set', 'cfg', 'ocfg', 'kb', 'copy', 'back', 'menu', 'oleave'].includes(id)) this.audio.ui('ok');
      this.act(id, el.dataset.arg ?? '');
    });
    ui.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      if (el.id === 'f-name') this.form.name = el.value;
      else if (el.id === 'f-code') {
        el.value = el.value.toUpperCase().replace(/[^A-Z]/g, '');
        this.form.code = el.value;
      } else if (el.id === 's-name') {
        const n = sanitizeName(el.value);
        if (n) {
          this.profile.name = n;
          this.form.name = n;
          saveProfile(this.profile);
        }
      } else if (el.id === 's-music' || el.id === 's-sfx') {
        const v = Number(el.value);
        if (el.id === 's-music') this.profile.settings.music = v;
        else this.profile.settings.sfx = v;
        const out = document.getElementById(el.id === 's-music' ? 'v-music' : 'v-sfx');
        if (out) out.textContent = `${Math.round(v * 100)} %`;
        saveProfile(this.profile);
        this.applySettings();
        if (el.id === 's-sfx') this.audio.ui('move');
      }
    });
    // survol / focus des modes solo : le classement affiché suit
    ui.addEventListener('focusin', (e) => {
      const id = (e.target as HTMLElement).dataset?.act;
      if (this.screen === 'menu' && (id === 'solo' || id === 'daily') && id !== this.menuMode) {
        this.menuMode = id;
        void this.fetchLeaderboard();
      }
    });
    window.addEventListener('keydown', (e) => {
      const was = this.audio.started;
      this.audio.unlock();
      if (!was && this.screen === 'menu') this.invalidate();
      const t = e.target as HTMLElement;
      const inInput = t?.tagName === 'INPUT';
      if (this.screen === 'game') {
        if (e.code === 'KeyP' || e.code === 'Escape') this.act('pause');
        else if (e.code === 'KeyM') this.audio.setMuted(!this.audio.muted);
        if (this.play !== 'paused' && !this.quitPrompt && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Backspace'].includes(e.code)) e.preventDefault();
        if (this.play === 'paused' || this.quitPrompt) this.menuKey(e);
        return;
      }
      if (inInput) {
        if (e.code === 'Enter' || e.code === 'NumpadEnter') {
          e.preventDefault();
          if (this.screen === 'online') this.act(t.id === 'f-code' || this.form.code.length === 4 ? 'join' : 'create');
        } else if (e.code === 'Escape') (t as HTMLInputElement).blur();
        else if ((t as HTMLInputElement).type !== 'range' && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
          e.preventDefault();
          this.nav(e.code === 'ArrowUp' ? 'up' : 'down');
        }
        return;
      }
      if (e.code === 'KeyM') this.audio.setMuted(!this.audio.muted);
      this.menuKey(e);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' && this.screen === 'game' && this.play === 'playing' && this.session.kind !== 'online') this.pause(false, 'Pause');
    });
    window.addEventListener('resize', () => {
      // les vues de l'écran partagé changent de taille : on reconstruit le HUD
      if (this.screen === 'game') {
        this.hud = {};
        this.invalidate();
      }
    });
    this.input.touch.onPause = () => this.act('pause');
  }

  private menuKey(e: KeyboardEvent) {
    const map: Record<string, NavAction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    if (map[e.code]) {
      e.preventDefault();
      this.nav(map[e.code]);
    } else if (e.code === 'Escape' && this.screen !== 'game') this.act('back');
    else if ((e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') && !(document.activeElement instanceof HTMLButtonElement)) {
      e.preventDefault();
      this.nav('start');
    }
  }

  // ------------------------------------------------------------------------
  // Rendu des écrans
  // ------------------------------------------------------------------------

  renderScreen() {
    this.dirty = false;
    const s = this.screen;
    document.body.dataset.screen = s;
    if (s === 'game') {
      if (!this.hud.center || this.lastScreen !== 'game') {
        ui.innerHTML = hudHtml(this, DEBUG);
        this.hud = {};
        ui.querySelectorAll<HTMLElement>('[id]').forEach((el) => (this.hud[el.id.replace(/^h-/, '')] = el));
      }
      this.renderCenter();
    } else {
      this.hud = {};
      // on garde le focus et la saisie en cours d'un rendu à l'autre
      const act = document.activeElement as HTMLElement | null;
      const keepId = act?.id || '';
      const keepKey = act?.dataset?.act ? `${act.dataset.act}|${act.dataset.arg ?? ''}` : '';
      const sel = act instanceof HTMLInputElement && act.type !== 'range' ? [act.selectionStart, act.selectionEnd] : null;
      const html =
        s === 'menu' ? menuHtml(this) : s === 'local' ? localHtml(this) : s === 'online' ? onlineHtml(this) : s === 'olobby' ? olobbyHtml(this) : s === 'hangar' ? hangarHtml(this) : s === 'settings' ? settingsHtml(this) : s === 'over' ? overHtml(this) : resultsHtml(this);
      ui.innerHTML = html;
      let target: HTMLElement | null = null;
      if (this.lastScreen === s) {
        if (keepId) target = document.getElementById(keepId);
        else if (keepKey) target = [...ui.querySelectorAll<HTMLElement>('[data-act]')].find((el) => `${el.dataset.act}|${el.dataset.arg ?? ''}` === keepKey && !(el as HTMLButtonElement).disabled) ?? null;
      }
      if (!target && this.lastScreen !== s) target = s === 'online' && !this.form.name ? document.getElementById('f-name') : ui.querySelector<HTMLElement>('[data-primary]:not([disabled])');
      target?.focus({ preventScroll: true });
      if (sel && target instanceof HTMLInputElement) {
        try {
          target.setSelectionRange(sel[0], sel[1]);
        } catch {
          /* type sans sélection */
        }
      }
    }
    this.lastScreen = s;
    this.broadcastPads();
  }

  /** Zone centrale du HUD : décompte, pause, attente des autres joueurs. */
  private renderCenter() {
    const c = this.hud.center;
    if (!c) return;
    let html = '';
    if (this.quitPrompt) {
      html = `<div class="card small"><h2>Quitter la course ?</h2><p class="sub">La manche continue pour les autres.</p><div class="actions"><button class="cta" data-act="resume" data-primary>Reprendre</button><button class="cta alt" data-act="oleave">Quitter le salon</button></div></div>`;
    } else if (this.play === 'countdown') {
      const n = Math.ceil(this.countdownT);
      const s = this.session;
      const sub = s.kind === 'solo' ? MODE_LABEL[s.mode] : s.kind === 'demo' ? '' : `${MULTI_LABEL[s.config.mode]} · manche ${s.round}/${s.config.rounds}`;
      html = `<div class="countdown"><b>${n > 3 ? '' : n > 0 ? n : 'GO'}</b><span>${n > 3 ? 'Prépare-toi…' : sub}</span></div>`;
    } else if (this.play === 'paused') {
      html = `<div class="card small"><h2>${esc(this.pauseInfo || 'Pause')}</h2><div class="actions"><button class="cta" data-act="resume" data-primary>Reprendre</button><button class="cta alt" data-act="menu">Menu</button></div></div>`;
    } else if (this.session.kind === 'online' && this.myFinal) {
      const f = this.myFinal;
      html = `<div class="waitcard"><b>${f.finished ? `Arrivé en ${fmtTime(f.time)}` : this.pilots[0]?.finished ? 'Dernier en vol : victoire !' : `Éliminé à ${fmt(f.dist)} m`}</b><span id="h-wait">En attente des autres pilotes…</span></div>`;
    }
    c.innerHTML = html;
    c.classList.toggle('modal', this.quitPrompt || this.play === 'paused');
    if (this.quitPrompt || this.play === 'paused') c.querySelector<HTMLElement>('[data-primary]')?.focus();
    this.hud.wait = document.getElementById('h-wait') as HTMLElement;
    if (!this.hud.wait) delete this.hud.wait;
  }

  private bannerTimer = 0;
  private showBanner(name: string, tag: string) {
    const b = this.hud.banner;
    if (!b) return;
    this.hud.bname.textContent = name;
    this.hud.btag.textContent = tag;
    b.classList.add('show');
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => b.classList.remove('show'), 2600);
  }

  private popups = 0;
  private popup(rect: { left: number; top: number; width: number; height: number } | undefined, text: string, color: string, side: number) {
    if (!rect || this.popups > 8) return;
    const el = document.createElement('div');
    el.className = 'popup';
    el.textContent = text;
    el.style.color = color;
    el.style.left = `${rect.left + rect.width * (0.5 + side * 0.17)}px`;
    el.style.top = `${rect.top + rect.height * (0.4 - (this.popups % 3) * 0.045)}px`;
    if (this.pilots.length > 1) el.classList.add('sm');
    ui.appendChild(el);
    this.popups++;
    setTimeout(() => {
      el.remove();
      this.popups--;
    }, 900);
  }

  /** Classement en direct (course : arrivés puis distance ; survie : distance). */
  private standings(): Standing[] {
    const list: Standing[] = [];
    if (this.session.kind === 'online') {
      const me = this.pilots[0];
      const f = this.myFinal;
      list.push({ name: this.seats[0]?.name ?? 'Moi', color: this.seats[0]?.color ?? '#fff', z: f ? f.dist : me.z, finished: !!f?.finished, out: me.out, time: f ? f.time : 0, me: true, lives: me.lives });
      for (const r of this.remotes.values())
        list.push({ name: r.name, color: r.color, z: r.done ? r.doneDist : r.z, finished: r.done && r.finished, out: r.out, time: r.doneTime, me: false, lives: r.pkt?.lives ?? 0 });
    } else {
      this.pilots.forEach((p, i) => list.push({ name: this.seats[i].name, color: this.seats[i].color, z: p.z, finished: p.finished, out: p.out, time: p.finishTime, me: false, lives: p.lives }));
    }
    return list.sort((a, b) => {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished) return a.time - b.time;
      return b.z - a.z;
    });
  }

  private hudTick = 0;
  private updateHud() {
    const h = this.hud;
    if (!h.center || this.screen !== 'game') return;
    const sess = this.session;
    if (sess.kind === 'demo') return;
    const multi = this.pilots.length > 1;
    const cfg = sess.kind === 'solo' ? null : sess.config;
    const race = cfg?.mode === 'race';
    const finishZ = cfg && race ? cfg.dist : 0;
    const hearts = (n: number) => (Number.isFinite(n) ? '♥'.repeat(Math.max(0, n)) : '');
    const slow = this.hudTick++ % 6 === 0;
    const st = sess.kind !== 'solo' && slow ? this.standings() : null;

    if (!multi) {
      const p = this.pilots[0];
      if (!p) return;
      const f = this.myFinal;
      h.dist.innerHTML = `${fmt(f ? f.dist : p.z)}<small> m</small>`;
      if (sess.kind === 'solo') h.score.textContent = `${fmt(p.totalScore)} pts · ◆ ${p.gems}`;
      else h.score.textContent = race ? fmtTime(f ? f.time : this.play === 'playing' ? (performance.now() - this.startLocal) / 1000 : 0) : `◆ ${p.gems}`;
      h.speed.innerHTML = `${fmt(p.speed * 3.6)}<small> km/h</small>`;
      h.x.textContent = `x${p.combo}`;
      h.combo.classList.toggle('on', p.combo > 1);
      h.cbar.style.width = `${clamp(p.comboT / 3.5, 0, 1) * 100}%`;
      h.boost.style.width = `${p.boost * 100}%`;
      h.bb.classList.toggle('on', p.boosting);
      if (slow) {
        const pu: string[] = [];
        if (p.shield) pu.push(`<span style="--c:${PICKUP_COLOR.shield}">Bouclier</span>`);
        if (p.turboT > 0) pu.push(`<span style="--c:${PICKUP_COLOR.turbo}">Turbo</span>`);
        if (p.slowmoT > 0) pu.push(`<span style="--c:${PICKUP_COLOR.slowmo}">Ralenti ${p.slowmoT.toFixed(0)} s</span>`);
        if (p.magnetT > 0) pu.push(`<span style="--c:${PICKUP_COLOR.magnet}">Aimant ${p.magnetT.toFixed(0)} s</span>`);
        if (p.doubleT > 0) pu.push(`<span style="--c:${PICKUP_COLOR.double}">Score x2 ${p.doubleT.toFixed(0)} s</span>`);
        if (p.brakeCd > 0) pu.push(`<span class="dim">Frein ${p.brakeCd.toFixed(0)} s</span>`);
        if (!p.alive && !p.out && this.play === 'playing') pu.push(`<span style="--c:#ffb347">Retour en piste…</span>`);
        h.pu.innerHTML = pu.join('');
        // les cœurs n'ont de sens qu'en survie (une seule vie en solo, illimitées en course)
        h.lives.textContent = sess.kind === 'solo' ? '' : hearts(p.lives);
        const pad = this.net.pads.find((x) => x.connected);
        const lag = sess.kind === 'online' ? this.online.rtt : pad ? pad.rtt : 0;
        h.ping.textContent = this.linkDown ? 'reconnexion…' : sess.kind === 'online' ? `${Math.round(lag)} ms` : pad ? `téléphone ${Math.round(lag)} ms` : '';
        h.ping.classList.toggle('warn', lag > 140 || this.linkDown);
      }
      if (st) {
        const rank = st.findIndex((x) => x.me) + 1;
        if (h.pos) h.pos.innerHTML = `${ordinal(rank)}<small> / ${st.length}</small>`;
        if (h.ranks) {
          const lead = st[0];
          h.ranks.innerHTML = st
            .slice(0, 6)
            .map(
              (x, i) =>
                `<div class="${x.me ? 'me' : ''} ${x.out ? 'out' : ''}" style="--c:${x.color}"><i>${i + 1}</i><span>${esc(x.name)}</span><em>${x.finished ? fmtTime(x.time) : x.out ? 'éliminé' : i === 0 ? `${fmt(x.z)} m` : `-${fmt(lead.z - x.z)} m`}</em></div>`,
            )
            .join('');
        }
        if (h.track) h.track.innerHTML = race ? this.trackHtml(st, finishZ) : '';
        h.track?.classList.toggle('hidden', !race);
        if (h.wait && this.onlineDeadline) h.wait.textContent = `Fin de la manche dans ${Math.max(0, Math.ceil((this.onlineDeadline - this.online.serverNow()) / 1000))} s`;
      }
      // étiquettes des autres joueurs
      if (sess.kind === 'online' && h.tags) {
        let html = '';
        for (const r of this.remotes.values()) {
          if (!r.view.visible) continue;
          const dz = r.z - p.z;
          if (dz < -4 || dz > 500) continue;
          const pos = this.renderer.project(r.x, r.y + 2.4, r.z);
          if (!pos || pos.behind) continue;
          html += `<div class="tag" style="left:${pos.x.toFixed(0)}px;top:${pos.y.toFixed(0)}px;--c:${r.color};opacity:${clamp(1.15 - dz / 400, 0.35, 1).toFixed(2)}">${esc(r.name)}</div>`;
        }
        h.tags.innerHTML = html;
      }
    } else {
      const order = st ?? null;
      this.pilots.forEach((p, i) => {
        h[`d${i}`].textContent = `${fmt(p.z)} m`;
        h[`b${i}`].style.width = `${p.boost * 100}%`;
        if (!slow) return;
        h[`m${i}`].textContent = `${fmt(p.speed * 3.6)} km/h · x${p.combo}${Number.isFinite(p.lives) ? ` · ${hearts(p.lives)}` : ''}`;
        if (order) h[`pos${i}`].textContent = ordinal(order.findIndex((x) => x.color === this.seats[i].color) + 1);
        const msg = p.finished ? `ARRIVÉ · ${fmtTime(p.finishTime)}` : p.out ? 'ÉLIMINÉ' : !p.alive ? 'CRASH' : '';
        const el = h[`x${i}`];
        el.textContent = msg;
        el.classList.toggle('hidden', !msg);
        el.classList.toggle('good', p.finished);
      });
      if (order && h.track) {
        const left = race && this.deadline >= 0 ? ` <span class="left">${Math.max(0, Math.ceil(this.deadline - this.simTime))} s</span>` : '';
        h.track.innerHTML = race ? this.trackHtml(order, finishZ) + left : '';
        h.track.classList.toggle('hidden', !race);
      }
    }
    if (h.debug) {
      const lines = [
        `fps ${this.renderer.fps.toFixed(0)}  qualité ${this.renderer.quality}  pixelRatio ${this.renderer.renderer.getPixelRatio().toFixed(2)}  bloom ${this.renderer.post.bloom.enabled}`,
        `tronçons ${this.renderer.city.chunkCount}  graine ${this.seed}  t ${this.simTime.toFixed(1)}`,
        ...this.net.pads
          .filter((p) => p.connected)
          .map((p) => `manette ${p.slot + 1}: ${Math.round(p.rtt)} ms  ${p.rateWindow.length} pkt/s  perdus ${p.lost}  retard ${p.late}  x ${p.x.toFixed(2)} y ${p.y.toFixed(2)}`),
      ];
      h.debug.textContent = lines.join('\n');
    }
  }

  private trackHtml(st: Standing[], finishZ: number): string {
    return `<div class="line"><i class="flag"></i>${st
      .slice()
      .reverse()
      .map((x) => `<b class="${x.me ? 'me' : ''}" style="left:${(clamp(x.z / finishZ, 0, 1) * 100).toFixed(1)}%;--c:${x.color}"></b>`)
      .join('')}</div>`;
  }
}
