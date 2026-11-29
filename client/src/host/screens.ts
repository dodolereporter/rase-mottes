// Écrans (HTML) : menu, salons, hangar, réglages, résultats, HUD. Aucune logique ici.

import {
  MAX_ONLINE,
  MAX_PADS,
  MODE_LABEL,
  MULTI_LABEL,
  MatchConfig,
  PLAYER_COLORS,
  RACE_DISTS,
  RACE_DIST_LABEL,
  ROUND_CHOICES,
  SHIP_IDS,
} from '../../../shared/protocol';
import { parisDateString } from '../../../shared/prng';
import type { Game } from './app';
import { SHIPS } from './game/ships';
import { deviceLabel } from './localInput';
import { UNLOCKS, isUnlocked } from './profile';

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const fmt = (n: number) => Math.floor(n).toLocaleString('fr-FR');
export function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}
export const ordinal = (n: number) => (n === 1 ? '1er' : `${n}e`);
export const shipName = (id: string) => SHIPS.find((s) => s.id === id)?.name ?? 'Fusée';

export interface LeaderEntry {
  name: string;
  score: number;
  distance: number;
  best_combo: number;
}

export interface ResultRow {
  name: string;
  color: string;
  rank: number;
  finished: boolean;
  time: number; // s
  dist: number;
  pts: number;
  total: number;
  me: boolean;
}

function board(title: string, entries: LeaderEntry[], highlight?: { name: string; score: number }) {
  const rows = entries
    .map(
      (e, i) =>
        `<li class="${highlight && e.name === highlight.name && e.score === highlight.score ? 'me' : ''}"><span class="r">${i + 1}</span><span class="n">${esc(e.name)}</span><span class="num">${fmt(e.distance)} m</span><span class="num s">${fmt(e.score)}</span></li>`,
    )
    .join('');
  return `<div class="board panel"><h3>${title}</h3><ol>${rows || '<li class="empty">Aucun score pour l’instant. À toi de jouer.</li>'}</ol></div>`;
}

/** Carte « téléphone = manette » : QR code, code du salon de manettes, manettes connectées. */
function phoneCard(g: Game, compact = false) {
  const pads = g.net.pads
    .map(
      (p) =>
        `<span class="padchip ${p.connected ? 'on' : ''}" style="--c:${g.padColor(p.slot)}">${p.connected ? esc(p.name) : p.reserved ? 'Reconnexion…' : 'libre'}</span>`,
    )
    .join('');
  return `
    <div class="phone panel ${compact ? 'compact' : ''}">
      <div class="qr">${g.qrSvg || ''}</div>
      <div class="phone-txt">
        <h3>Ton téléphone comme manette</h3>
        <div class="code" data-testid="room-code">${g.roomCode || '····'}</div>
        <div class="small">${g.padUrl ? `Scanne le code, ou ouvre <b>${esc(g.padUrl.replace(/^https?:\/\//, ''))}</b>` : 'Connexion au serveur…'}</div>
        <div class="padchips">${pads}</div>
      </div>
    </div>`;
}

function configRow(config: MatchConfig, editable: boolean, act: string) {
  const seg = (key: string, value: string | number, label: string, sel: boolean) =>
    `<button class="seg ${sel ? 'sel' : ''}" data-act="${act}" data-arg="${key}:${value}" ${editable ? '' : 'disabled'}>${label}</button>`;
  return `
    <div class="config">
      <div class="cfg"><label>Mode</label><div class="segs">${(['race', 'survival'] as const).map((m) => seg('mode', m, MULTI_LABEL[m], config.mode === m)).join('')}</div></div>
      <div class="cfg ${config.mode === 'race' ? '' : 'off'}"><label>Parcours</label><div class="segs">${RACE_DISTS.map((d) => seg('dist', d, RACE_DIST_LABEL[d], config.dist === d)).join('')}</div></div>
      <div class="cfg"><label>Manches</label><div class="segs">${ROUND_CHOICES.map((r) => seg('rounds', r, String(r), config.rounds === r)).join('')}</div></div>
      <p class="rules">${
        config.mode === 'race'
          ? 'Premier sur la ligne d’arrivée. Un crash ? Tu repars aussitôt, un peu en arrière : seule la seconde perdue compte.'
          : 'Trois vies chacun. Le dernier en vol, ou celui qui va le plus loin, remporte la manche.'
      }</p>
    </div>`;
}

export function menuHtml(g: Game): string {
  const items: [string, string, string][] = [
    ['solo', 'Solo infini', 'Vole le plus loin possible. Classement mondial.'],
    ['daily', 'Défi du jour', `La même ville pour tous aujourd’hui, contre ton fantôme.`],
    ['local', 'Écran partagé', '2 à 4 joueurs sur cet écran : course ou survie.'],
    ['online', 'En ligne', `Jusqu’à ${MAX_ONLINE} joueurs, chacun sur son écran.`],
  ];
  return `
    <div class="screen menu">
      <div class="col">
        <div class="brand">
          <div class="eyebrow">Arcade · solo, canapé ou en ligne</div>
          <h1 class="title">Rase<br/>Mottes<span class="dot">.</span></h1>
          <p class="tagline">Frôle tout, ne touche rien. Au clavier, à la manette, ou avec ton téléphone comme volant.</p>
        </div>
        <nav class="menu-list">
          ${items
            .map(
              ([id, title, desc], i) =>
                `<button class="item" data-act="${id}" ${i === 0 ? 'data-primary' : ''}><span class="idx">0${i + 1}</span><span class="txt"><b>${title}</b><small>${desc}</small></span><span class="go">→</span></button>`,
            )
            .join('')}
        </nav>
        <div class="foot">
          <button class="chip" data-act="hangar">Hangar</button>
          <button class="chip" data-act="settings">Réglages</button>
          <span class="who"><b>${esc(g.profile.name)}</b> · ${shipName(g.profile.ship)} · <span class="gem">◆</span> ${fmt(g.profile.gems)}</span>
        </div>
      </div>
      <div class="col right">
        ${phoneCard(g)}
        ${board(g.menuMode === 'daily' ? `Défi du jour · ${parisDateString()}` : 'Meilleurs pilotes · solo', g.leaderboard)}
        <div class="keys"><kbd>ZQSD</kbd> ou flèches pour piloter · <kbd>Espace</kbd> boost · <kbd>Maj</kbd> aérofrein · <kbd>P</kbd> pause · <kbd>M</kbd> muet</div>
      </div>
      ${g.audio.started ? '' : '<div class="sound">Clique, touche l’écran ou appuie sur une touche pour activer le son</div>'}
    </div>`;
}

export function localHtml(g: Game): string {
  const seats = Array.from({ length: MAX_PADS }, (_, i) => {
    const s = g.localSeats[i];
    if (!s) return `<div class="seat"><div class="who">Place libre</div><div class="st">Téléphone, manette (bouton A) ou clavier</div></div>`;
    return `<div class="seat on" style="--c:${s.color}"><div class="who">${esc(s.name)}</div><div class="st">${deviceLabel(s.device)}</div></div>`;
  }).join('');
  const has = (set: number) => g.localSeats.some((s) => s.device.kind === 'kb' && s.device.set === set);
  const n = g.localSeats.length;
  return `
    <div class="screen lobby">
      <div class="col">
        <div class="head"><button class="back" data-act="back">← Menu</button><h2>Écran partagé</h2><p class="sub">Tout le monde sur cet écran, chacun sa vue. Les autres fusées apparaissent en silhouette.</p></div>
        <div class="seats">${seats}</div>
        <div class="joiners">
          <button class="chip ${has(0) ? 'sel' : ''}" data-act="kb" data-arg="0">${has(0) ? '✓' : '+'} Clavier ZQSD <small>Espace boost · Maj gauche frein</small></button>
          <button class="chip ${has(1) ? 'sel' : ''}" data-act="kb" data-arg="1">${has(1) ? '✓' : '+'} Clavier flèches <small>Entrée boost · Retour arrière frein</small></button>
        </div>
        ${configRow(g.localConfig, true, 'cfg')}
        <div class="actions">
          <button class="cta" data-act="start" data-primary ${n >= 2 ? '' : 'disabled'}>${n >= 2 ? `Lancer la partie · ${n} joueurs` : 'Il faut au moins 2 joueurs'}</button>
        </div>
      </div>
      <div class="col right">${phoneCard(g)}</div>
    </div>`;
}

export function onlineHtml(g: Game): string {
  return `
    <div class="screen lobby">
      <div class="col">
        <div class="head"><button class="back" data-act="back">← Menu</button><h2>En ligne</h2><p class="sub">Chacun chez soi, chacun son écran. Crée un salon et envoie le lien à tes amis, ou rejoins le leur avec son code.</p></div>
        <div class="form panel">
          <label for="f-name">Ton pseudo</label>
          <input id="f-name" maxlength="12" autocomplete="nickname" spellcheck="false" value="${esc(g.form.name)}" placeholder="3 à 12 caractères" />
          <div class="split">
            <div>
              <button class="cta" data-act="create" data-primary>Créer un salon</button>
            </div>
            <div class="or">ou</div>
            <div class="joinrow">
              <input id="f-code" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(g.form.code)}" placeholder="CODE" />
              <button class="cta alt" data-act="join">Rejoindre</button>
            </div>
          </div>
          <div class="err" id="f-err">${esc(g.form.error)}</div>
        </div>
      </div>
      <div class="col right">${phoneCard(g, true)}</div>
    </div>`;
}

export function olobbyHtml(g: Game): string {
  const l = g.online.lobby;
  if (!l) return onlineHtml(g);
  const owner = l.you === l.owner;
  const link = `${location.origin}/?salon=${l.code}`;
  const players = Array.from({ length: MAX_ONLINE }, (_, i) => {
    const p = l.players.find((x) => x.id === i);
    if (!p) return '';
    return `<div class="seat on ${p.connected ? '' : 'away'}" style="--c:${PLAYER_COLORS[p.id]}"><div class="who">${esc(p.name)}${p.id === l.owner ? ' <span class="crown">hôte</span>' : ''}${p.id === l.you ? ' <span class="you">toi</span>' : ''}</div><div class="st">${p.connected ? shipName(p.ship) : 'Reconnexion…'}${p.wins ? ` · ${p.wins} victoire${p.wins > 1 ? 's' : ''}` : ''}</div></div>`;
  }).join('');
  const racing = l.state === 'racing';
  return `
    <div class="screen lobby">
      <div class="col">
        <div class="head"><button class="back" data-act="oleave">← Quitter</button><h2>Salon <span class="code-inline" data-testid="online-code">${l.code}</span></h2>
          <p class="sub">Envoie ce lien à tes amis : <b class="link">${esc(link.replace(/^https?:\/\//, ''))}</b> <button class="chip" data-act="copy">${g.copied ? 'Copié ✓' : 'Copier le lien'}</button></p></div>
        <div class="seats online">${players}</div>
        ${configRow(l.config, owner && !racing, 'ocfg')}
        <div class="actions">
          ${
            racing
              ? '<div class="wait">Manche en cours… tu joueras la suivante.</div>'
              : owner
                ? `<button class="cta" data-act="ostart" data-primary>Lancer la partie · ${l.players.filter((p) => p.connected).length} joueur${l.players.length > 1 ? 's' : ''}</button>`
                : '<div class="wait">En attente de l’hôte…</div>'
          }
        </div>
      </div>
      <div class="col right">${phoneCard(g, true)}
        <div class="keys">Tu pilotes au clavier, à la manette, au doigt sur mobile, ou avec ton téléphone en manette (QR code). Latence : ${Math.round(g.online.rtt)} ms.</div>
      </div>
    </div>`;
}

export function hangarHtml(g: Game): string {
  const p = g.profile;
  const cards = SHIP_IDS.map((id) => {
    const info = SHIPS.find((s) => s.id === id)!;
    const un = UNLOCKS[id];
    const ok = isUnlocked(p, id);
    const [have, need] = un ? un.progress(p) : [1, 1];
    return `
      <button class="ship ${p.ship === id ? 'sel' : ''} ${ok ? '' : 'locked'} ${g.hangarShip === id ? 'view' : ''}" data-act="ship" data-arg="${id}">
        <b>${info.name}</b>
        <small>${info.blurb}</small>
        ${
          ok
            ? `<span class="tag">${p.ship === id ? 'Sélectionnée' : 'Choisir'}</span>`
            : `<span class="goal">${un!.goal}</span><span class="bar"><i style="width:${Math.min(100, (have / need) * 100)}%"></i></span><span class="prog">${fmt(Math.min(have, need))} / ${fmt(need)}</span>`
        }
      </button>`;
  }).join('');
  return `
    <div class="screen hangar">
      <div class="head"><button class="back" data-act="back">← Menu</button><h2>Hangar</h2></div>
      <div class="statline panel">
        <div><b><span class="gem">◆</span> ${fmt(p.gems)}</b><span>Éclats</span></div>
        <div><b>${fmt(p.bestDist)} m</b><span>Meilleur vol</span></div>
        <div><b>x${p.bestCombo}</b><span>Meilleur combo</span></div>
        <div><b>${fmt(p.runs)}</b><span>Manches</span></div>
        <div><b>${fmt(p.totalDist / 1000)} km</b><span>Distance totale</span></div>
      </div>
      <div class="ships">${cards}</div>
    </div>`;
}

export function settingsHtml(g: Game): string {
  const s = g.profile.settings;
  const q = (v: string, label: string) => `<button class="seg ${s.quality === v ? 'sel' : ''}" data-act="set" data-arg="quality:${v}">${label}</button>`;
  return `
    <div class="screen center">
      <div class="card narrow">
        <h2>Réglages</h2>
        <div class="opt"><label for="s-name">Pseudo</label><input id="s-name" maxlength="12" spellcheck="false" value="${esc(g.profile.name)}" /></div>
        <div class="opt"><label for="s-music">Musique <span id="v-music">${Math.round(s.music * 100)} %</span></label><input type="range" id="s-music" min="0" max="1" step="0.05" value="${s.music}" /></div>
        <div class="opt"><label for="s-sfx">Effets <span id="v-sfx">${Math.round(s.sfx * 100)} %</span></label><input type="range" id="s-sfx" min="0" max="1" step="0.05" value="${s.sfx}" /></div>
        <div class="opt"><label>Qualité graphique</label><div class="segs">${q('auto', 'Auto')}${q('high', 'Haute')}${q('medium', 'Moyenne')}${q('low', 'Basse')}</div></div>
        <div class="opt"><label>Confort visuel</label><div class="segs"><button class="seg ${s.calm ? '' : 'sel'}" data-act="set" data-arg="calm:0">Effets complets</button><button class="seg ${s.calm ? 'sel' : ''}" data-act="set" data-arg="calm:1">Secousses et flou réduits</button></div></div>
        <div class="actions"><button class="cta" data-act="back" data-primary>Fermer</button></div>
      </div>
    </div>`;
}

export function overHtml(g: Game): string {
  const r = g.lastResult;
  if (!r) return '';
  const mode = g.session.kind === 'solo' ? g.session.mode : 'solo';
  const unlocks = g.newUnlocks.map((id) => `<div class="unlock">Nouvelle fusée débloquée : <b>${shipName(id)}</b> — elle t’attend au hangar.</div>`).join('');
  return `
    <div class="screen center">
      <div class="card">
        <div class="over-grid">
          <div>
            <div class="eyebrow">${MODE_LABEL[mode]} · ${esc(r.name)}</div>
            <h2>${r.personalBest ? 'Nouveau record !' : 'Crash !'}</h2>
            <div class="big num">${fmt(r.score)} <small>pts</small>${r.rank ? `<span class="rank">rang #${r.rank}</span>` : ''}</div>
            <div class="stats">
              <div class="stat"><b class="num">${fmt(r.distance)} m</b><span>Distance</span></div>
              <div class="stat"><b>x${r.bestCombo}</b><span>Meilleur combo</span></div>
              <div class="stat"><b class="num">${r.grazes}</b><span>Frôlements</span></div>
              <div class="stat"><b class="num">${fmt(r.maxSpeed * 3.6)} km/h</b><span>Vitesse max</span></div>
              <div class="stat"><b class="num">${r.rings}${r.perfects ? ` <small>(${r.perfects}★)</small>` : ''}</b><span>Anneaux</span></div>
              <div class="stat"><b class="num"><span class="gem">◆</span> ${r.gems}</b><span>Éclats</span></div>
            </div>
            ${unlocks}
            <div class="actions"><button class="cta" data-act="replay" data-primary>Rejouer</button><button class="cta alt" data-act="menu">Menu</button></div>
          </div>
          ${board(mode === 'daily' ? 'Classement du jour' : 'Classement', g.leaderboard, { name: r.name, score: r.score })}
        </div>
      </div>
    </div>`;
}

export function resultsHtml(g: Game): string {
  const r = g.results;
  if (!r) return '';
  const race = r.mode === 'race';
  const rows = r.rows
    .map(
      (x) => `
      <div class="row ${x.rank === 1 ? 'win' : ''} ${x.me ? 'me' : ''}" style="--c:${x.color}">
        <b class="rk">${x.rank}</b>
        <span class="n">${esc(x.name)}</span>
        <span class="num v">${race ? (x.finished ? fmtTime(x.time) : `${fmt(x.dist)} m`) : `${fmt(x.dist)} m`}</span>
        <span class="num p">+${x.pts}</span>
        <span class="num tot">${x.total} pts</span>
      </div>`,
    )
    .join('');
  const champion = [...r.rows].sort((a, b) => b.total - a.total)[0];
  const title = r.final ? (r.rounds > 1 ? `${esc(champion.name)} remporte la partie` : `Victoire de ${esc(r.rows[0].name)}`) : `Manche ${r.round} / ${r.rounds}`;
  let actions: string;
  if (r.online) {
    actions = r.owner
      ? `<button class="cta" data-act="ostart" data-primary>${r.final ? 'Revanche' : 'Manche suivante'}</button><button class="cta alt" data-act="otolobby">Retour au salon</button>`
      : '<div class="wait">L’hôte lance la suite…</div><button class="cta alt" data-act="oleave">Quitter</button>';
  } else {
    actions = `<button class="cta" data-act="next" data-primary>${r.final ? 'Revanche' : 'Manche suivante'}</button><button class="cta alt" data-act="menu">Menu</button>`;
  }
  return `
    <div class="screen center">
      <div class="card">
        <div class="eyebrow">${MULTI_LABEL[r.mode]}${race ? ` · ${RACE_DIST_LABEL[r.dist] ?? ''}` : ''}</div>
        <h2>${title}</h2>
        <div class="standings">${rows}</div>
        <div class="actions">${actions}</div>
      </div>
    </div>`;
}

/** HUD en vol. Les éléments mis à jour à chaque image portent un id « h-… ». */
export function hudHtml(g: Game, debug: boolean): string {
  const multi = g.pilots.length > 1;
  const kind = g.session.kind;
  const common = `
      <div class="banner" id="h-banner"><b id="h-bname"></b><span id="h-btag"></span></div>
      <div class="hud-center" id="h-center"></div>
      <div class="tags" id="h-tags"></div>
      ${debug ? '<div class="debug" id="h-debug"></div>' : ''}`;
  if (multi) {
    const rects = g.renderer.viewRectsCss();
    return `
      <div class="hud split">
        ${rects
          .map(
            (r, i) => `
          <div class="vborder" style="left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;--c:${g.seats[i].color}"></div>
          <div class="vpanel" style="left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;--c:${g.seats[i].color}">
            <div class="mini">
              <div class="name"><span class="pos" id="h-pos${i}">1er</span>${esc(g.seats[i].name)}</div>
              <div class="d num" id="h-d${i}">0 m</div>
              <div class="meta num" id="h-m${i}"></div>
              <div class="boostbar"><div id="h-b${i}"></div></div>
            </div>
            <div class="vmsg hidden" id="h-x${i}"></div>
          </div>`,
          )
          .join('')}
        <div class="track ${rects.length === 2 ? 'low' : 'mid'}" id="h-track"></div>
        ${common}
      </div>`;
  }
  const race = kind !== 'solo';
  return `
    <div class="hud">
      <div class="tl pill">
        ${race ? '<div class="pos num" id="h-pos">1er</div>' : ''}
        <div class="dist num" id="h-dist">0<small> m</small></div>
        <div class="score num" id="h-score"></div>
      </div>
      <div class="combo" id="h-combo"><div class="x" id="h-x">x1</div><div class="bar"><div id="h-cbar"></div></div></div>
      <div class="tr pill"><div class="speed num" id="h-speed">0<small> km/h</small></div><div class="ping num" id="h-ping"></div></div>
      ${race ? '<div class="track" id="h-track"></div><div class="ranks pill" id="h-ranks"></div>' : ''}
      <div class="bottom"><div class="powerups" id="h-pu"></div><div class="lives" id="h-lives"></div><div class="boostbar" id="h-bb"><div id="h-boost"></div></div><div class="boostlbl">BOOST</div></div>
      ${common}
    </div>`;
}
