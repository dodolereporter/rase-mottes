// Rendu de la ville : un pool de tronçons recyclés, chacun avec des InstancedMesh.

import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Material,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Box } from '../../../../shared/collision';
import { Rng, hash2 } from '../../../../shared/prng';
import { CEIL_ABOVE_PATH, Chunk, Collider, District, PICKUP_TYPES, PickupType, World, moverOffset, rotorAngle } from '../../../../shared/world';
import { ATMOS, KIND_CODE } from './atmosphere';
import { createStructureMaterial } from './materials';

const STATIC_CAP = 1300;
const MOVER_CAP = 80;
const RING_CAP = 40;
const GEM_CAP = 96;
const PICKUP_CAP = 8;
const PLANT_CAP = 40;

const boxGeo = new BoxGeometry(1, 1, 1);

/** Couronne de palmier : palmes fines qui retombent (géométrie fusionnée). */
const palmCrownGeo = (() => {
  const parts: BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const g = new BoxGeometry(0.5, 0.06, 3.6);
    g.translate(0, 0, 1.8);
    g.rotateX(0.35 + (i % 2) * 0.25);
    g.rotateY((i / 9) * Math.PI * 2);
    parts.push(g);
  }
  return mergeGeometries(parts)!;
})();
/** Cactus saguaro : un fût et deux bras coudés. */
const cactusGeo = (() => {
  const parts: BufferGeometry[] = [];
  const cyl = (r: number, h: number, x: number, y: number, rotZ = 0) => {
    const g = new CylinderGeometry(r, r, h, 8);
    g.rotateZ(rotZ);
    g.translate(x, y, 0);
    parts.push(g);
    const cap = new SphereGeometry(r, 8, 6);
    cap.translate(x + (rotZ ? 0 : 0), y + (rotZ ? 0 : h / 2), 0);
    if (!rotZ) parts.push(cap);
  };
  cyl(0.55, 6.4, 0, 3.2);
  cyl(0.36, 1.5, 0.95, 2.6, Math.PI / 2);
  cyl(0.36, 2.2, 1.6, 3.7);
  cyl(0.36, 1.3, -0.85, 3.6, Math.PI / 2);
  cyl(0.36, 1.7, -1.4, 4.45);
  return mergeGeometries(parts.map((g) => g.toNonIndexed()))!;
})();
/** Arbre de ville : houppier en boule (posé sur un tronc en boîte). */
const treeGeo = (() => {
  const a = new SphereGeometry(2.3, 9, 7);
  a.scale(1, 0.85, 1);
  const b = new SphereGeometry(1.6, 8, 6);
  b.translate(1.3, 0.9, 0.5);
  const c = new SphereGeometry(1.5, 8, 6);
  c.translate(-1.1, 0.6, -0.7);
  return mergeGeometries([a, b, c])!;
})();

const ringGeo = new TorusGeometry(3.2, 0.24, 10, 48);
const gemGeo = new OctahedronGeometry(0.62, 0);
const pickupShellGeo = new TorusGeometry(1.75, 0.16, 8, 36);
const iconGeo = new PlaneGeometry(1, 1);

const m4 = new Matrix4();
const q = new Quaternion();
const q2 = new Quaternion();
const v = new Vector3();
const s = new Vector3();
const tmpColor = new Color();
const zAxis = new Vector3(0, 0, 1);
const yAxis = new Vector3(0, 1, 0);
const xAxis = new Vector3(1, 0, 0);

const CONTAINER_COLORS = ['#2a5fa8', '#2f8a5c', '#b8433c', '#59606b', '#d8962a', '#1f7f8f'].map((h) => new Color(h));
const FOLIAGE = ['#5e8f4a', '#4f7f52', '#7aa04a'].map((h) => new Color(h));

export const PICKUP_COLOR: Record<PickupType, string> = {
  shield: '#4db8ff',
  slowmo: '#b08cff',
  magnet: '#ff6fb0',
  turbo: '#ffd23c',
  double: '#5ee08a',
};

/** Atlas d'icônes des bonus, dessiné au canvas (aucun fichier externe). */
function makeIconAtlas(): CanvasTexture {
  const S = 128;
  const cv = document.createElement('canvas');
  cv.width = S * PICKUP_TYPES.length;
  cv.height = S;
  const g = cv.getContext('2d')!;
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  PICKUP_TYPES.forEach((type, i) => {
    g.save();
    g.translate(i * S + S / 2, S / 2);
    g.lineWidth = 11;
    if (type === 'shield') {
      g.beginPath();
      g.moveTo(0, -42);
      g.lineTo(34, -28);
      g.lineTo(34, 2);
      g.quadraticCurveTo(30, 34, 0, 46);
      g.quadraticCurveTo(-30, 34, -34, 2);
      g.lineTo(-34, -28);
      g.closePath();
      g.stroke();
    } else if (type === 'slowmo') {
      g.beginPath();
      g.arc(0, 0, 38, 0, Math.PI * 2);
      g.stroke();
      g.beginPath();
      g.moveTo(0, -22);
      g.lineTo(0, 0);
      g.lineTo(16, 12);
      g.stroke();
    } else if (type === 'magnet') {
      g.lineWidth = 20;
      g.lineCap = 'butt';
      g.beginPath();
      g.moveTo(-26, -38);
      g.lineTo(-26, 4);
      g.arc(0, 4, 26, Math.PI, 0, true);
      g.lineTo(26, -38);
      g.stroke();
    } else if (type === 'turbo') {
      g.beginPath();
      g.moveTo(10, -46);
      g.lineTo(-24, 6);
      g.lineTo(-2, 6);
      g.lineTo(-10, 46);
      g.lineTo(24, -8);
      g.lineTo(2, -8);
      g.closePath();
      g.fill();
    } else {
      g.font = '900 68px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('×2', 0, 4);
    }
    g.restore();
  });
  const tex = new CanvasTexture(cv);
  tex.anisotropy = 4;
  return tex;
}

/** Conversion repère du jeu (z avant) -> repère three (z vers la caméra). */
export function setBoxMatrix(mat: Matrix4, b: Box, offX = 0, offY = 0) {
  v.set((b.minX + b.maxX) / 2 + offX, (b.minY + b.maxY) / 2 + offY, -(b.minZ + b.maxZ) / 2);
  s.set(Math.max(0.01, b.maxX - b.minX), Math.max(0.01, b.maxY - b.minY), Math.max(0.01, b.maxZ - b.minZ));
  q.identity();
  mat.compose(v, q, s);
}

function makeInstanced(cap: number, material: Material, dynamic: boolean): InstancedMesh {
  const geo = boxGeo.clone();
  geo.setAttribute('aStyle', new InstancedBufferAttribute(new Float32Array(cap * 4), 4));
  geo.setAttribute('aColor', new InstancedBufferAttribute(new Float32Array(cap * 3), 3));
  const mesh = new InstancedMesh(geo, material, cap);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  if (dynamic) {
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    (geo.getAttribute('aStyle') as InstancedBufferAttribute).setUsage(DynamicDrawUsage);
  }
  return mesh;
}

function dynInstanced(geo: BufferGeometry, mat: Material, cap: number): InstancedMesh {
  const im = new InstancedMesh(geo, mat, cap);
  im.instanceMatrix.setUsage(DynamicDrawUsage);
  im.frustumCulled = false;
  im.count = 0;
  return im;
}

interface SharedMats {
  structure: Material;
  ring: Material;
  gem: Material;
  shell: Material;
  icon: ShaderMaterial;
  palm: Material;
  cactus: Material;
  tree: Material;
}

class ChunkView {
  group = new Group();
  statics: InstancedMesh;
  movers: InstancedMesh;
  rings: InstancedMesh;
  gems: InstancedMesh;
  shells: InstancedMesh;
  icons: InstancedMesh;
  palms: InstancedMesh;
  cacti: InstancedMesh;
  trees: InstancedMesh;
  chunk: Chunk | null = null;
  moverList: Collider[] = [];

  constructor(mats: SharedMats, public world: World) {
    this.statics = makeInstanced(STATIC_CAP, mats.structure, false);
    this.movers = makeInstanced(MOVER_CAP, mats.structure, true);
    this.rings = dynInstanced(ringGeo, mats.ring, RING_CAP);
    this.gems = dynInstanced(gemGeo, mats.gem, GEM_CAP);
    this.shells = dynInstanced(pickupShellGeo, mats.shell, PICKUP_CAP);
    const ig = iconGeo.clone();
    ig.setAttribute('aIcon', new InstancedBufferAttribute(new Float32Array(PICKUP_CAP * 4), 4));
    this.icons = dynInstanced(ig, mats.icon, PICKUP_CAP);
    (ig.getAttribute('aIcon') as InstancedBufferAttribute).setUsage(DynamicDrawUsage);
    const plant = (geo: BufferGeometry, mat: Material) => {
      const im = new InstancedMesh(geo, mat, PLANT_CAP);
      im.count = 0;
      im.frustumCulled = false;
      im.castShadow = true;
      return im;
    };
    this.palms = plant(palmCrownGeo, mats.palm);
    this.cacti = plant(cactusGeo, mats.cactus);
    this.trees = plant(treeGeo, mats.tree);
    this.group.add(this.statics, this.movers, this.rings, this.gems, this.shells, this.icons, this.palms, this.cacti, this.trees);
  }

  assign(chunk: Chunk) {
    this.chunk = chunk;
    const world = this.world;
    const district = chunk.district;
    const atm = ATMOS[district];
    const tunnel = district === District.Metro;
    const desert = district === District.Desert;
    const style = this.statics.geometry.getAttribute('aStyle') as InstancedBufferAttribute;
    const color = this.statics.geometry.getAttribute('aColor') as InstancedBufferAttribute;
    let n = 0;
    const put = (b: Box, kind: string, rnd: number, tint?: Color) => {
      if (n >= STATIC_CAP) return;
      setBoxMatrix(m4, b);
      this.statics.setMatrixAt(n, m4);
      const code = KIND_CODE[kind] ?? 2;
      style.setXYZW(n, code, rnd, 1, 1);
      if (tint) tmpColor.copy(tint);
      else if (code === 0 || code === 17 || code === 18 || code === 19)
        tmpColor.copy(atm.tints[Math.floor(rnd * 997) % atm.tints.length]).multiplyScalar(0.82 + ((rnd * 13.7) % 1) * 0.3);
      else if (code === 4) tmpColor.copy(CONTAINER_COLORS[Math.floor(rnd * CONTAINER_COLORS.length)]);
      else tmpColor.setRGB(0.5, 0.5, 0.5);
      color.setXYZ(n, tmpColor.r, tmpColor.g, tmpColor.b);
      n++;
    };
    const wallKind = tunnel ? 'tunnelwall' : desert ? 'rock' : 'wall';
    this.moverList = [];
    for (const c of chunk.colliders) {
      if (c.mover || c.rotor) this.moverList.push(c);
      else put(c.box, c.kind === 'wall' ? wallKind : c.kind, c.style);
    }
    chunk.decor.forEach((b, i) => put(b, desert ? 'rock' : 'wall', ((i * 0.618) % 1) * 0.9 + 0.05));

    // ---- habillage purement visuel ----
    const rng = new Rng(hash2(world.seed, 900_000 + chunk.index));
    const walls = chunk.colliders.filter((c) => c.kind === 'wall').map((c) => c.box);
    const isLeft = (b: Box) => (b.minX + b.maxX) / 2 < world.pathAt((b.minZ + b.maxZ) / 2).x;

    const dressBuilding = (b: Box, facade: boolean) => {
      const h = b.maxY - b.minY;
      const w = b.maxX - b.minX;
      const d = b.maxZ - b.minZ;
      let top = b.maxY;
      // étages en retrait
      if (h > 14 && rng.chance(0.55)) {
        const ix = w * rng.range(0.12, 0.3);
        const iz = d * rng.range(0.12, 0.3);
        const th = h * rng.range(0.2, 0.6);
        put({ minX: b.minX + ix, maxX: b.maxX - ix, minZ: b.minZ + iz, maxZ: b.maxZ - iz, minY: top, maxY: top + th }, 'wall', rng.float());
        top += th;
        if (rng.chance(0.4)) {
          put({ minX: b.minX + ix * 2, maxX: b.maxX - ix * 2, minZ: b.minZ + iz * 2, maxZ: b.maxZ - iz * 2, minY: top, maxY: top + th * 0.5 }, 'wall', rng.float());
          top += th * 0.5;
        }
      } else if (w > 8 && d > 8 && rng.chance(0.3)) {
        // toit-jardin
        put({ minX: b.minX + 1.2, maxX: b.maxX - 1.2, minZ: b.minZ + 1.2, maxZ: b.maxZ - 1.2, minY: top, maxY: top + 0.5 }, 'foliage', rng.float(), FOLIAGE[rng.int(0, 2)]);
      }
      // équipements de toit : climatiseurs, réservoirs
      if (w > 6 && d > 6) {
        const nb = rng.int(1, 4);
        for (let k = 0; k < nb; k++) {
          const ew = rng.range(1.5, 4);
          const ed = rng.range(1.5, 4);
          const eh = rng.range(1, 3.5);
          const ex = rng.range(b.minX + ew, Math.max(b.minX + ew + 0.1, b.maxX - ew));
          const ez = rng.range(b.minZ + ed, Math.max(b.minZ + ed + 0.1, b.maxZ - ed));
          put({ minX: ex - ew / 2, maxX: ex + ew / 2, minZ: ez - ed / 2, maxZ: ez + ed / 2, minY: b.maxY, maxY: b.maxY + eh }, 'roofbox', rng.float());
        }
      }
      // antenne et balise
      if (h > 12 && rng.chance(0.45)) {
        const cx = (b.minX + b.maxX) / 2;
        const cz = (b.minZ + b.maxZ) / 2;
        const ah = rng.range(5, 14);
        put({ minX: cx - 0.15, maxX: cx + 0.15, minZ: cz - 0.15, maxZ: cz + 0.15, minY: top, maxY: top + ah }, 'pole', 0.2);
        put({ minX: cx - 0.45, maxX: cx + 0.45, minZ: cz - 0.45, maxZ: cz + 0.45, minY: top + ah, maxY: top + ah + 0.9 }, 'beacon', rng.float());
      }
      // cheminée d'usine
      if (district === District.Industrial && !facade && rng.chance(0.5)) {
        const cx = rng.range(b.minX + 3, b.maxX - 3);
        const cz = rng.range(b.minZ + 3, b.maxZ - 3);
        const ch = rng.range(18, 40);
        put({ minX: cx - 1.6, maxX: cx + 1.6, minZ: cz - 1.6, maxZ: cz + 1.6, minY: top, maxY: top + ch }, 'roofbox', rng.float());
        put({ minX: cx - 1.8, maxX: cx + 1.8, minZ: cz - 1.8, maxZ: cz + 1.8, minY: top + ch - 2.4, maxY: top + ch - 1.2 }, 'beacon', rng.float());
      }
      if (!facade || h < 9) return;
      const left = isLeft(b);
      const fx = left ? b.maxX : b.minX;
      const dir = left ? 1 : -1;
      // lampadaires le long du trottoir
      for (let zz = b.minZ + 4; zz < b.maxZ - 2; zz += 24) {
        put({ minX: Math.min(fx, fx + dir * 0.3), maxX: Math.max(fx, fx + dir * 0.3), minY: 0, maxY: 7, minZ: zz - 0.12, maxZ: zz + 0.12 }, 'pole', 0.1);
        put({ minX: Math.min(fx, fx + dir * 1.8), maxX: Math.max(fx, fx + dir * 1.8), minY: 6.8, maxY: 7.1, minZ: zz - 0.3, maxZ: zz + 0.3 }, 'lamp', 0.5);
      }
      // enseignes sur la façade côté couloir
      const x0 = Math.min(fx, fx + dir * 0.3);
      const x1 = Math.max(fx, fx + dir * 0.3);
      const signs = district === District.Night ? 2 : 1;
      for (let k = 0; k < signs; k++) {
        if (rng.chance(0.5)) {
          const sz = rng.range(1.6, 3.2);
          const sh = rng.range(5, Math.min(18, h - 3));
          const sy = rng.range(6, Math.max(6.5, h - sh - 1));
          const zc = rng.range(b.minZ + 2, Math.max(b.minZ + 2.5, b.maxZ - 2));
          // enseigne en drapeau : elle dépasse de la façade, visible dans l'axe de la rue
          put({ minX: Math.min(fx, fx + dir * sz), maxX: Math.max(fx, fx + dir * sz), minY: sy, maxY: sy + sh, minZ: zc - 0.2, maxZ: zc + 0.2 }, 'sign', rng.float());
        } else if (rng.chance(0.6)) {
          const sy = rng.range(6, Math.max(6.5, h - 3));
          put({ minX: x0, maxX: x1, minY: sy, maxY: sy + rng.range(0.9, 2.2), minZ: b.minZ + 1, maxZ: b.maxZ - 1 }, 'sign', rng.float());
        }
      }
    };

    if (!tunnel && !desert) {
      for (const b of walls) dressBuilding(b, true);
      for (const b of chunk.decor) dressBuilding(b, false);
    }

    // passerelles entre tours, au-dessus du plafond de vol : repères de vitesse qui défilent au-dessus de la tête
    if (district === District.Downtown || district === District.Canyon || district === District.Night) {
      const lefts = walls.filter((b) => isLeft(b));
      const rights = walls.filter((b) => !isLeft(b));
      let made = 0;
      for (const L of lefts) {
        if (made >= 2 || !rng.chance(0.4)) continue;
        const zc = rng.range(L.minZ + 4, L.maxZ - 4);
        const R = rights.find((b) => b.minZ < zc - 3 && b.maxZ > zc + 3);
        if (!R) continue;
        const y = world.pathRange(zc - 10, zc + 10).maxY + CEIL_ABOVE_PATH + rng.range(7, 22);
        if (y + 4 > Math.min(L.maxY, R.maxY) - 2) continue;
        put({ minX: L.maxX, maxX: R.minX, minY: y, maxY: y + 3.6, minZ: zc - 2.6, maxZ: zc + 2.6 }, 'bridge', rng.float());
        made++;
      }
    }

    // végétation dans les rues transversales (hors du couloir de vol)
    let np = 0;
    let nc = 0;
    let nt = 0;
    for (const side of [-1, 1]) {
      const list = walls.filter((b) => (isLeft(b) ? -1 : 1) === side).sort((a, b) => a.minZ - b.minZ);
      for (let i = 0; i + 1 < list.length; i++) {
        const gap = list[i + 1].minZ - list[i].maxZ;
        if (gap < 6 || tunnel) continue;
        const face = side < 0 ? list[i].maxX : list[i].minX;
        for (const dz of [2.5, gap - 2.5]) {
          const pz = list[i].maxZ + dz;
          const px = face - side * 2.8;
          if (desert) {
            if (nc >= PLANT_CAP) continue;
            v.set(px - side * rng.range(0, 6), 0, -pz);
            q.setFromAxisAngle(yAxis, rng.range(0, 6.28));
            s.setScalar(rng.range(0.8, 1.5));
            m4.compose(v, q, s);
            this.cacti.setMatrixAt(nc++, m4);
          } else if (district === District.Port || district === District.Downtown) {
            if (np >= PLANT_CAP || list[i].maxY < 8) continue;
            const ph = rng.range(9, 13);
            put({ minX: px - 0.22, maxX: px + 0.22, minZ: pz - 0.22, maxZ: pz + 0.22, minY: 0, maxY: ph }, 'palm', 0.5);
            v.set(px, ph, -pz);
            q.setFromAxisAngle(yAxis, rng.range(0, 6.28));
            s.setScalar(rng.range(0.9, 1.15));
            m4.compose(v, q, s);
            this.palms.setMatrixAt(np++, m4);
          } else {
            if (nt >= PLANT_CAP) continue;
            const th = rng.range(3.2, 5);
            put({ minX: px - 0.25, maxX: px + 0.25, minZ: pz - 0.25, maxZ: pz + 0.25, minY: 0, maxY: th }, 'palm', 0.5);
            v.set(px, th + 1.2, -pz);
            q.setFromAxisAngle(yAxis, rng.range(0, 6.28));
            s.setScalar(rng.range(0.8, 1.2));
            m4.compose(v, q, s);
            this.trees.setMatrixAt(nt++, m4);
          }
        }
      }
    }
    for (const [im, count] of [
      [this.palms, np],
      [this.cacti, nc],
      [this.trees, nt],
    ] as const) {
      im.count = count;
      im.instanceMatrix.needsUpdate = true;
    }

    this.statics.count = n;
    this.statics.instanceMatrix.needsUpdate = true;
    style.needsUpdate = true;
    color.needsUpdate = true;

    // mobiles : couleur fixe, matrices mises à jour à chaque image
    const mstyle = this.movers.geometry.getAttribute('aStyle') as InstancedBufferAttribute;
    const mcolor = this.movers.geometry.getAttribute('aColor') as InstancedBufferAttribute;
    this.moverList = this.moverList.slice(0, MOVER_CAP);
    this.moverList.forEach((c, i) => {
      mstyle.setXYZW(i, KIND_CODE[c.kind] ?? 2, c.style, 1, 1);
      mcolor.setXYZ(i, 0.5, 0.5, 0.5);
    });
    this.movers.count = this.moverList.length;
    mstyle.needsUpdate = true;
    mcolor.needsUpdate = true;
    this.group.visible = true;
  }

  updateMovers(t: number) {
    if (!this.moverList.length) return;
    const mstyle = this.movers.geometry.getAttribute('aStyle') as InstancedBufferAttribute;
    this.moverList.forEach((c, i) => {
      if (c.rotor) {
        const r = c.rotor;
        v.set(r.cx, r.cy, -(c.box.minZ + c.box.maxZ) / 2);
        q.setFromAxisAngle(zAxis, rotorAngle(r, t));
        s.set(r.halfLen * 2, r.halfThick * 2, c.box.maxZ - c.box.minZ);
        m4.compose(v, q, s);
        this.movers.setMatrixAt(i, m4);
        return;
      }
      const { off, active } = moverOffset(c.mover!, t);
      setBoxMatrix(m4, c.box, c.mover!.axis === 'x' ? off : 0, c.mover!.axis === 'y' ? off : 0);
      this.movers.setMatrixAt(i, m4);
      mstyle.setW(i, active ? 1 : 0);
    });
    this.movers.instanceMatrix.needsUpdate = true;
    mstyle.needsUpdate = true;
  }

  /** Anneaux, éclats et bonus visibles pour un pilote donné (ceux qu'il a pris disparaissent). */
  updateCollectables(t: number, isTaken: (id: number) => boolean) {
    const chunk = this.chunk!;
    let n = 0;
    for (const r of chunk.rings) {
      if (isTaken(r.id) || n >= RING_CAP) continue;
      v.set(r.x, r.y, -r.z);
      s.setScalar((r.r / 3.2) * (1 + 0.05 * Math.sin(t * 5 + r.z * 0.3)));
      q.setFromAxisAngle(zAxis, t * 0.6 + r.z);
      m4.compose(v, q, s);
      this.rings.setMatrixAt(n++, m4);
    }
    this.rings.count = n;
    this.rings.instanceMatrix.needsUpdate = true;

    n = 0;
    for (const g of chunk.gems) {
      if (isTaken(g.id) || n >= GEM_CAP) continue;
      v.set(g.x, g.y + Math.sin(t * 3 + g.z * 0.4) * 0.18, -g.z);
      q.setFromAxisAngle(yAxis, t * 2.4 + g.z * 0.5);
      s.set(1, 1.35, 1);
      m4.compose(v, q, s);
      this.gems.setMatrixAt(n++, m4);
    }
    this.gems.count = n;
    this.gems.instanceMatrix.needsUpdate = true;

    n = 0;
    const icon = this.icons.geometry.getAttribute('aIcon') as InstancedBufferAttribute;
    for (const p of chunk.pickups) {
      if (isTaken(p.id) || n >= PICKUP_CAP) continue;
      const y = p.y + Math.sin(t * 3 + p.z) * 0.35;
      tmpColor.set(PICKUP_COLOR[p.type]);
      v.set(p.x, y, -p.z);
      q.setFromAxisAngle(yAxis, t * 1.8 + p.z).multiply(q2.setFromAxisAngle(xAxis, t * 1.1));
      s.setScalar(1);
      m4.compose(v, q, s);
      this.shells.setMatrixAt(n, m4);
      this.shells.setColorAt(n, tmpColor.clone().multiplyScalar(2.6));
      q.identity();
      m4.compose(v, q, s);
      this.icons.setMatrixAt(n, m4);
      icon.setXYZW(n, PICKUP_TYPES.indexOf(p.type), tmpColor.r, tmpColor.g, tmpColor.b);
      n++;
    }
    this.shells.count = n;
    this.icons.count = n;
    if (n) {
      this.shells.instanceMatrix.needsUpdate = true;
      if (this.shells.instanceColor) this.shells.instanceColor.needsUpdate = true;
      this.icons.instanceMatrix.needsUpdate = true;
      icon.needsUpdate = true;
    }
  }
}

export class CityRenderer {
  readonly group = new Group();
  readonly material = createStructureMaterial();
  private mats: SharedMats;
  private pool: ChunkView[] = [];
  private active = new Map<number, ChunkView>();
  private finish: InstancedMesh;

  constructor(private world: World) {
    const atlas = makeIconAtlas();
    this.mats = {
      structure: this.material,
      ring: new MeshStandardMaterial({ color: '#ffc83a', emissive: '#ffa400', emissiveIntensity: 1.5, metalness: 0.6, roughness: 0.25 }),
      gem: new MeshStandardMaterial({ color: '#7ff2ff', emissive: '#22d8ff', emissiveIntensity: 2.2, metalness: 0.3, roughness: 0.15, flatShading: true }),
      shell: new MeshBasicMaterial({ color: '#ffffff', fog: false }),
      icon: new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        fog: false,
        uniforms: { uMap: { value: atlas }, uCount: { value: PICKUP_TYPES.length } },
        vertexShader: /* glsl */ `
          attribute vec4 aIcon;
          varying vec2 vUv;
          varying vec3 vCol;
          varying float vIdx;
          void main() {
            vUv = uv;
            vCol = aIcon.yzw;
            vIdx = aIcon.x;
            vec4 mv = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            mv.xy += position.xy * 2.5;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D uMap;
          uniform float uCount;
          varying vec2 vUv;
          varying vec3 vCol;
          varying float vIdx;
          void main() {
            float a = texture2D(uMap, vec2((vIdx + vUv.x) / uCount, vUv.y)).a;
            float halo = (1.0 - smoothstep(0.0, 0.5, length(vUv - 0.5))) * 0.35;
            gl_FragColor = vec4(mix(vCol, vec3(1.0), 0.55) * a * 2.4 + vCol * halo, 1.0);
          }
        `,
      }),
      palm: new MeshStandardMaterial({ color: '#5f8f52', roughness: 0.85 }),
      cactus: new MeshStandardMaterial({ color: '#4f8a52', roughness: 0.8, flatShading: true }),
      tree: new MeshStandardMaterial({ color: '#5a8a48', roughness: 0.9, flatShading: true }),
    };
    this.finish = makeInstanced(8, this.material, false);
    this.group.add(this.finish);
    this.buildFinish();
  }

  setWorld(world: World) {
    this.world = world;
    for (const view of this.active.values()) this.release(view);
    this.active.clear();
    this.buildFinish();
  }

  /** Portique d'arrivée (course) : deux pylônes et une bannière en damier. */
  private buildFinish() {
    const fz = this.world.finishZ;
    if (!Number.isFinite(fz)) {
      this.finish.count = 0;
      return;
    }
    const style = this.finish.geometry.getAttribute('aStyle') as InstancedBufferAttribute;
    const color = this.finish.geometry.getAttribute('aColor') as InstancedBufferAttribute;
    const p = this.world.pathAt(fz);
    const hw = this.world.districtDef(fz).halfW;
    const top = Math.min(this.world.ceilingAt(fz) + 3, 60);
    const boxes: [Box, string][] = [
      [{ minX: p.x - hw - 2, maxX: p.x - hw + 1, minY: 0, maxY: top + 6, minZ: fz - 1, maxZ: fz + 1 }, 'finish'],
      [{ minX: p.x + hw - 1, maxX: p.x + hw + 2, minY: 0, maxY: top + 6, minZ: fz - 1, maxZ: fz + 1 }, 'finish'],
      [{ minX: p.x - hw - 2, maxX: p.x + hw + 2, minY: top, maxY: top + 6, minZ: fz - 0.5, maxZ: fz + 0.5 }, 'finish'],
      // damier peint au sol
      [{ minX: p.x - hw, maxX: p.x + hw, minY: 0.02, maxY: 0.08, minZ: fz - 4.8, maxZ: fz + 4.8 }, 'finish'],
    ];
    boxes.forEach(([b], i) => {
      setBoxMatrix(m4, b);
      this.finish.setMatrixAt(i, m4);
      style.setXYZW(i, 22, 0.5, 1, 1);
      color.setXYZ(i, 1, 1, 1);
    });
    this.finish.count = boxes.length;
    this.finish.instanceMatrix.needsUpdate = true;
    style.needsUpdate = true;
    color.needsUpdate = true;
  }

  private acquire(): ChunkView {
    const view = this.pool.pop() ?? new ChunkView(this.mats, this.world);
    view.world = this.world;
    if (!view.group.parent) this.group.add(view.group);
    return view;
  }

  private release(view: ChunkView) {
    view.group.visible = false;
    view.chunk = null;
    this.pool.push(view);
  }

  /** Garde affichés les tronçons couvrant les intervalles demandés (un par pilote). */
  update(ranges: [number, number][], t: number) {
    const needed = new Set<number>();
    for (const [a, b] of ranges) for (let i = Math.max(0, a); i <= b; i++) needed.add(i);
    for (const [idx, view] of this.active) {
      if (!needed.has(idx)) {
        this.release(view);
        this.active.delete(idx);
      }
    }
    // au plus 2 nouveaux tronçons par image pour lisser le coût de génération
    let budget = 2;
    const sorted = [...needed].sort((a, b) => a - b);
    for (const idx of sorted) {
      if (this.active.has(idx)) continue;
      if (budget-- <= 0 && this.world.peekChunk(idx) === undefined) continue;
      const view = this.acquire();
      view.assign(this.world.getChunk(idx));
      this.active.set(idx, view);
    }
    for (const view of this.active.values()) view.updateMovers(t);
  }

  prepareView(t: number, isTaken: (id: number) => boolean) {
    for (const view of this.active.values()) view.updateCollectables(t, isTaken);
  }

  get chunkCount() {
    return this.active.size;
  }
}
