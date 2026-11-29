// Fusées procédurales (aucun fichier externe). Toutes pointent vers -z (sens d'avancée dans three).

import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  ShaderMaterial,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
} from 'three';
import type { ShipId } from '../../../../shared/protocol';
import { ambient } from './materials';

export interface ShipInfo {
  id: ShipId;
  name: string;
  blurb: string;
}

export const SHIPS: ShipInfo[] = [
  { id: 'fusee', name: 'Fusée', blurb: 'La classique. Fine, nerveuse, increvable.' },
  { id: 'dard', name: 'Dard', blurb: 'Aile delta taillée pour les couloirs étroits.' },
  { id: 'comete', name: 'Comète', blurb: 'Rétro, joufflue, trois ailerons et un hublot.' },
  { id: 'raie', name: 'Raie', blurb: 'Aile volante qui plane au ras du bitume.' },
  { id: 'frelon', name: 'Frelon', blurb: 'Bipoutre de course, deux réacteurs rageurs.' },
];

interface Mats {
  hull: Material;
  white: Material;
  dark: Material;
  glass: Material;
  ghost: boolean;
}

function makeMats(color: string, ghost: boolean): Mats {
  if (ghost) {
    const m = new MeshBasicMaterial({ color: new Color(color), transparent: true, opacity: 0.34, depthWrite: false, fog: false });
    return { hull: m, white: m, dark: m, glass: m, ghost };
  }
  const c = new Color(color);
  return {
    hull: new MeshStandardMaterial({ color: c, metalness: 0.25, roughness: 0.32, emissive: c, emissiveIntensity: 0.38 }),
    white: new MeshStandardMaterial({ color: '#f6f3ee', metalness: 0.15, roughness: 0.3, emissive: '#f6f3ee', emissiveIntensity: 0.12 }),
    dark: new MeshStandardMaterial({ color: '#1c2029', metalness: 0.8, roughness: 0.35 }),
    glass: new MeshStandardMaterial({ color: '#0d1420', metalness: 0.9, roughness: 0.06, emissive: '#1b3a66', emissiveIntensity: 0.5 }),
    ghost,
  };
}

/** Solide de révolution le long de z : profil [rayon, position] de l'arrière (z > 0) vers le nez (z < 0). */
function lathe(profile: [number, number][], seg = 26): BufferGeometry {
  // points à y croissant : normales vers l'extérieur
  const g = new LatheGeometry(
    profile.map(([r, y]) => new Vector2(Math.max(r, 0.0001), y)),
    seg,
  );
  g.rotateX(-Math.PI / 2); // +y du profil -> -z (nez vers l'avant)
  return g;
}

/** Plaque découpée dans le plan (x, z), d'épaisseur e, centrée en y. */
function plate(pts: [number, number][], e: number, bevel = 0): BufferGeometry {
  const s = new Shape();
  pts.forEach(([x, z], i) => (i ? s.lineTo(x, -z) : s.moveTo(x, -z)));
  s.closePath();
  const g = new ExtrudeGeometry(s, { depth: e, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, steps: 1 });
  g.translate(0, 0, -e / 2);
  g.rotateX(-Math.PI / 2); // (x, y, z) -> (x, z, -y) : la forme passe dans le plan (x, z)
  return g;
}

const outlineMat = new MeshBasicMaterial({ color: '#0a0d14', side: BackSide, fog: false });

function flameMaterial(color: string): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    fog: false,
    uniforms: { uColor: { value: new Color(color) }, uTime: ambient.uTime, uPower: { value: 1 } },
    vertexShader: /* glsl */ `
      varying float vT;
      varying vec3 vP;
      void main() {
        vT = position.z;
        vP = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uPower;
      varying float vT;
      varying vec3 vP;
      void main() {
        float t = clamp(vT, 0.0, 1.0);
        float flick = 0.82 + 0.18 * sin(uTime * 70.0 + vP.z * 22.0) * sin(uTime * 43.0 + vP.x * 31.0);
        float a = pow(1.0 - t, 1.6) * flick;
        vec3 col = mix(vec3(1.0, 0.95, 0.85), uColor, smoothstep(0.0, 0.45, t));
        gl_FragColor = vec4(col * a * (2.2 + uPower), 1.0);
      }
    `,
  });
}

/** Réacteur : tuyère + flamme (longueur animée par le rendu). */
function engine(g: Group, m: Mats, color: string, x: number, y: number, z: number, r: number) {
  const nozzle = new Mesh(new CylinderGeometry(r * 0.82, r, r * 1.3, 18, 1, true), m.dark);
  nozzle.rotation.x = Math.PI / 2;
  nozzle.position.set(x, y, z);
  g.add(nozzle);
  if (m.ghost) return;
  const geo = new ConeGeometry(r * 0.9, 1, 14, 4, true);
  geo.rotateX(Math.PI / 2); // pointe vers +z
  geo.translate(0, 0, 0.5); // base en z = 0, pointe en z = 1
  const flame = new Mesh(geo, flameMaterial(color));
  flame.position.set(x, y, z + r * 0.4);
  flame.scale.set(1, 1, 2.2);
  flame.frustumCulled = false;
  g.add(flame);
  const core = new Mesh(
    new SphereGeometry(r * 0.75, 12, 8),
    new MeshBasicMaterial({ color: new Color('#fff1dc').multiplyScalar(4), transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false }),
  );
  core.position.set(x, y, z + r * 0.5);
  g.add(core);
  (g.userData.flames as Mesh[]).push(flame);
  (g.userData.engines as [number, number, number][]).push([x, y, z + r]);
}

function add(g: Group, geo: BufferGeometry, mat: Material, shadow = true): Mesh {
  const mesh = new Mesh(geo, mat);
  mesh.castShadow = shadow;
  g.add(mesh);
  return mesh;
}

function withOutline(g: Group, geo: BufferGeometry, m: Mats, k = 1.07) {
  if (m.ghost) return;
  const o = new Mesh(geo, outlineMat);
  o.scale.setScalar(k);
  g.add(o);
}

function buildFusee(g: Group, m: Mats, color: string) {
  const body = lathe([
    [0.22, -1.72],
    [0.3, -1.58],
    [0.36, -1.2],
    [0.37, 0.4],
    [0.35, 0.85],
    [0.29, 1.25],
    [0.2, 1.6],
    [0.1, 1.86],
    [0.0, 1.98],
  ]);
  add(g, body, m.hull);
  withOutline(g, body, m);
  // coiffe et bandes blanches
  add(g, lathe([[0.292, 1.25], [0.2, 1.6], [0.1, 1.86], [0.0, 1.985]]).scale(1.02, 1.02, 1.0), m.white);
  for (const [z, w] of [[0.55, 0.26], [-0.55, 0.12]] as const) {
    const band = add(g, new CylinderGeometry(0.378, 0.378, w, 26), m.white, false);
    band.rotation.x = Math.PI / 2;
    band.position.z = z;
  }
  // quatre ailerons en X, en flèche
  const fin = plate([[0, 0.55], [0.72, 1.55], [0.72, 1.82], [0, 1.6]], 0.06);
  fin.rotateZ(-Math.PI / 2); // la plaque (x, z) se dresse : x -> y
  for (let i = 0; i < 4; i++) {
    const f = add(g, fin, i % 2 ? m.white : m.dark);
    f.rotation.z = (i * Math.PI) / 2 + Math.PI / 4;
  }
  const canard = plate([[0, -1.0], [0.3, -0.78], [0.3, -0.66], [0, -0.7]], 0.04);
  canard.rotateZ(-Math.PI / 2);
  for (let i = 0; i < 4; i++) add(g, canard, m.dark, false).rotation.z = (i * Math.PI) / 2 + Math.PI / 4;
  engine(g, m, color, 0, 0, 1.78, 0.27);
}

function buildDard(g: Group, m: Mats, color: string) {
  const body = lathe([
    [0.18, -1.8],
    [0.3, -1.5],
    [0.34, -0.8],
    [0.33, 0.2],
    [0.27, 0.9],
    [0.17, 1.5],
    [0.07, 1.95],
    [0.0, 2.15],
  ]);
  body.scale(1.15, 0.72, 1);
  add(g, body, m.white);
  withOutline(g, body, m);
  // aile delta
  const wing = plate([[0.18, -0.9], [1.75, 1.35], [1.75, 1.62], [0.9, 1.5], [0.2, 1.72], [-0.2, 1.72], [-0.9, 1.5], [-1.75, 1.62], [-1.75, 1.35], [-0.18, -0.9]], 0.07, 0.015);
  add(g, wing, m.hull).position.y = -0.06;
  withOutline(g, wing, m, 1.04);
  // saumons d'aile blancs
  for (const sx of [-1, 1]) {
    const tip = add(g, new BoxGeometry(0.1, 0.12, 0.62), m.white);
    tip.position.set(sx * 1.72, -0.04, 1.42);
  }
  // dérives inclinées
  const tail = plate([[0, 0.9], [0.6, 1.5], [0.6, 1.74], [0, 1.6]], 0.05);
  tail.rotateZ(-Math.PI / 2);
  for (const sx of [-1, 1]) {
    const t = add(g, tail, m.white);
    t.position.set(sx * 0.42, 0.08, 0);
    t.rotation.z = Math.PI - sx * 0.32;
  }
  const canopy = add(g, new SphereGeometry(1, 16, 10), m.glass, false);
  canopy.scale.set(0.2, 0.17, 0.62);
  canopy.position.set(0, 0.2, -0.75);
  engine(g, m, color, -0.2, 0, 1.78, 0.19);
  engine(g, m, color, 0.2, 0, 1.78, 0.19);
}

function buildComete(g: Group, m: Mats, color: string) {
  const body = lathe([
    [0.2, -1.5],
    [0.36, -1.32],
    [0.52, -0.9],
    [0.58, -0.3],
    [0.56, 0.35],
    [0.46, 0.95],
    [0.3, 1.45],
    [0.14, 1.78],
    [0.0, 1.92],
  ]);
  add(g, body, m.hull);
  withOutline(g, body, m, 1.06);
  add(g, lathe([[0.462, 0.95], [0.3, 1.45], [0.14, 1.78], [0.0, 1.925]]).scale(1.015, 1.015, 1), m.white);
  // trois grands ailerons arrondis
  const fin = plate([[0, 0.1], [0.5, 0.75], [0.95, 1.5], [1.0, 1.95], [0.55, 1.6], [0, 1.35]], 0.09, 0.02);
  fin.rotateZ(-Math.PI / 2);
  for (let i = 0; i < 3; i++) {
    const f = add(g, fin, m.white);
    f.rotation.z = (i * Math.PI * 2) / 3 + Math.PI;
  }
  // hublots
  for (const sx of [-1, 1]) {
    const ring = add(g, new TorusGeometry(0.2, 0.05, 8, 20), m.white, false);
    ring.position.set(sx * 0.53, 0.12, -0.1);
    ring.rotation.y = Math.PI / 2;
    const pane = add(g, new SphereGeometry(0.19, 12, 8), m.glass, false);
    pane.scale.x = 0.3;
    pane.position.set(sx * 0.5, 0.12, -0.1);
  }
  const top = add(g, new TorusGeometry(0.2, 0.05, 8, 20), m.white, false);
  top.position.set(0, 0.55, -0.1);
  top.rotation.x = Math.PI / 2;
  const tp = add(g, new SphereGeometry(0.19, 12, 8), m.glass, false);
  tp.scale.y = 0.3;
  tp.position.set(0, 0.52, -0.1);
  engine(g, m, color, 0, 0, 1.6, 0.36);
}

function buildRaie(g: Group, m: Mats, color: string) {
  const half: [number, number][] = [[0, -1.7], [0.45, -0.9], [2.2, 0.7], [2.3, 1.15], [1.5, 0.95], [0.75, 1.3], [0.3, 1.1]];
  const pts = [...half, [0, 1.25] as [number, number], ...half.slice(1).reverse().map(([x, z]) => [-x, z] as [number, number])];
  const wing = plate(pts, 0.14, 0.04);
  add(g, wing, m.hull);
  withOutline(g, wing, m, 1.04);
  // bosse centrale et verrière
  const hump = add(g, new SphereGeometry(1, 20, 12), m.white);
  hump.scale.set(0.42, 0.26, 1.25);
  hump.position.set(0, 0.08, -0.15);
  const canopy = add(g, new SphereGeometry(1, 16, 10), m.glass, false);
  canopy.scale.set(0.24, 0.2, 0.55);
  canopy.position.set(0, 0.2, -0.7);
  // ailettes de bout d'aile
  const let1 = plate([[0, 0.55], [0.42, 1.0], [0.42, 1.2], [0, 1.1]], 0.05);
  let1.rotateZ(-Math.PI / 2);
  for (const sx of [-1, 1]) {
    const w = add(g, let1, m.white);
    w.position.set(sx * 2.18, 0.02, 0);
    w.rotation.z = Math.PI - sx * 0.25;
  }
  // liserés sombres
  for (const sx of [-1, 1]) {
    const s = add(g, new BoxGeometry(1.1, 0.02, 0.1), m.dark, false);
    s.position.set(sx * 1.25, 0.09, 0.55);
    s.rotation.y = sx * -0.75;
  }
  engine(g, m, color, -0.52, 0.02, 1.2, 0.17);
  engine(g, m, color, 0.52, 0.02, 1.2, 0.17);
}

function buildFrelon(g: Group, m: Mats, color: string) {
  const pod = lathe([
    [0.15, -1.45],
    [0.24, -1.25],
    [0.27, -0.5],
    [0.25, 0.4],
    [0.18, 1.0],
    [0.07, 1.45],
    [0.0, 1.6],
  ]);
  for (const sx of [-1, 1]) {
    const p = add(g, pod, m.hull);
    p.position.set(sx * 0.82, 0, 0.25);
    if (!m.ghost) {
      const o = new Mesh(pod, outlineMat);
      o.scale.setScalar(1.09);
      o.position.copy(p.position);
      g.add(o);
    }
    // entrées d'air
    const intake = add(g, new TorusGeometry(0.2, 0.05, 8, 18), m.dark, false);
    intake.position.set(sx * 0.82, 0, -1.05);
  }
  const cockpit = lathe([
    [0.14, -0.9],
    [0.3, -0.6],
    [0.34, 0.0],
    [0.3, 0.7],
    [0.2, 1.3],
    [0.08, 1.75],
    [0.0, 1.9],
  ]);
  cockpit.scale(1, 0.85, 1);
  add(g, cockpit, m.white).position.z = -0.35;
  if (!m.ghost) {
    const o = new Mesh(cockpit, outlineMat);
    o.scale.setScalar(1.07);
    o.position.z = -0.35;
    g.add(o);
  }
  const canopy = add(g, new SphereGeometry(1, 16, 10), m.glass, false);
  canopy.scale.set(0.2, 0.2, 0.5);
  canopy.position.set(0, 0.2, -0.95);
  // plan porteur et empennage
  const bridge = plate([[-0.82, -0.35], [0.82, -0.35], [0.82, 0.45], [-0.82, 0.45]], 0.07, 0.015);
  add(g, bridge, m.dark).position.y = -0.02;
  const tailp = plate([[-0.9, 1.25], [0.9, 1.25], [0.82, 1.62], [-0.82, 1.62]], 0.06, 0.012);
  add(g, tailp, m.hull).position.y = 0.3;
  const fin = plate([[0, 0.95], [0.4, 1.3], [0.4, 1.64], [0, 1.55]], 0.05);
  fin.rotateZ(-Math.PI / 2);
  for (const sx of [-1, 1]) {
    const f = add(g, fin, m.white);
    f.position.set(sx * 0.82, 0.1, 0);
    f.rotation.z = Math.PI;
  }
  engine(g, m, color, -0.82, 0, 1.72, 0.2);
  engine(g, m, color, 0.82, 0, 1.72, 0.2);
}

/** Libère la mémoire vidéo d'un objet retiré de la scène (les fusées sont recréées à chaque manche). */
export function disposeObject(root: { traverse: (cb: (o: unknown) => void) => void }) {
  root.traverse((o) => {
    const mesh = o as Mesh;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of mats) if (m !== outlineMat) m.dispose();
  });
}

const BUILDERS: Record<ShipId, (g: Group, m: Mats, color: string) => void> = {
  fusee: buildFusee,
  dard: buildDard,
  comete: buildComete,
  raie: buildRaie,
  frelon: buildFrelon,
};

/**
 * Crée une fusée. `ghost` : silhouette translucide (autres joueurs, fantôme du défi du jour).
 * userData : flames (maillages à étirer), engines (positions des tuyères), shield (bulle).
 */
export function createShip(id: ShipId, color: string, ghost = false): Group {
  const g = new Group();
  g.userData.flames = [] as Mesh[];
  g.userData.engines = [] as [number, number, number][];
  const m = makeMats(color, ghost);
  (BUILDERS[id] ?? buildFusee)(g, m, color);
  if (ghost) {
    // un point lumineux pour repérer la silhouette de loin
    const glow = new Mesh(
      new SphereGeometry(0.28, 10, 8),
      new MeshBasicMaterial({ color: new Color(color).multiplyScalar(2.5), transparent: true, opacity: 0.9, blending: AdditiveBlending, depthWrite: false, fog: false }),
    );
    glow.position.z = 1.7;
    g.add(glow);
    g.traverse((o) => ((o as Mesh).castShadow = false));
  } else {
    const shield = new Mesh(
      new SphereGeometry(1.5, 28, 18),
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        fog: false,
        uniforms: { uTime: ambient.uTime, uColor: { value: new Color('#5ad6ff') } },
        vertexShader: /* glsl */ `
          varying vec3 vN;
          varying vec3 vV;
          varying vec3 vP;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vN = normalize(normalMatrix * normal);
            vV = normalize(-mv.xyz);
            vP = position;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform vec3 uColor;
          varying vec3 vN;
          varying vec3 vV;
          varying vec3 vP;
          void main() {
            float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 4.0);
            float wave = 0.75 + 0.25 * sin(vP.y * 7.0 + uTime * 4.0);
            gl_FragColor = vec4(uColor * (f * 0.85 + 0.004) * wave, 1.0);
          }
        `,
      }),
    );
    shield.visible = false;
    g.add(shield);
    g.userData.shield = shield;
  }
  return g;
}
