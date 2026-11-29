// Moteur de rendu : scène, lumière, ombres, reflets, vues (1 à 4), caméras, effets, qualité adaptative.

import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  FogExp2,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Points,
  PointsMaterial,
  RingGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { Box } from '../../../../shared/collision';
import type { ShipId } from '../../../../shared/protocol';
import { Pilot } from '../../../../shared/sim';
import { CHUNK_LEN, DISTRICT_COUNT, DISTRICT_LEN, World, clamp } from '../../../../shared/world';
import { ATMOS, Atmosphere, cloneAtmos, mixAtmos } from './atmosphere';
import { CityRenderer } from './city';
import { PATH_SAMPLES, PATH_STEP_SHADER, ambient, createCeilingMaterial, createGroundMaterial, createSkyMaterial } from './materials';
import { Particles } from './particles';
import { PostFX, View } from './post';
import { createShip, disposeObject } from './ships';
import { Trail } from './trail';

export interface ShipSpec {
  pilot: Pilot;
  color: string;
  ship: ShipId;
}

export interface PilotView {
  pilot: Pilot;
  color: string;
  ship: Group;
  /** silhouette montrée dans les vues des autres joueurs (écran partagé) */
  shadowShip: Group;
  shipShown: boolean;
  camera: PerspectiveCamera;
  camX: number;
  camY: number;
  lookX: number;
  lookY: number;
  bank: number;
  shake: number;
  shakeT: number;
  flash: number;
  flashColor: [number, number, number];
  fov: number;
  atmos: Atmosphere;
  crashT: number;
  trails: Trail[];
  blob: Mesh;
  reticle: Mesh;
  ghost?: Group;
  ghostPos?: { x: number; y: number; z: number } | null;
  wasAlive: boolean;
}

/** Autre joueur en ligne : silhouette pilotée par les positions reçues du réseau. */
export interface RemoteShip {
  id: number;
  group: Group;
  color: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  speed: number;
  visible: boolean;
}

export type QualityPref = 'auto' | 'high' | 'medium' | 'low';

const QUALITY_LEVELS = [
  { pr: 2, bloom: true, shadows: 2048 },
  { pr: 1.5, bloom: true, shadows: 2048 },
  { pr: 1.25, bloom: true, shadows: 2048 },
  { pr: 1, bloom: true, shadows: 2048 },
  { pr: 1, bloom: true, shadows: 1024 },
  { pr: 0.85, bloom: true, shadows: 0 },
  { pr: 0.75, bloom: false, shadows: 0 },
  { pr: 0.6, bloom: false, shadows: 0 },
];
const FIXED_QUALITY: Record<Exclude<QualityPref, 'auto'>, number> = { high: 0, medium: 3, low: 6 };

/** Caméra posée sur le décor : elle suit l'axe de la rue, la fusée se déplace dans l'écran. */
const CAM_BACK = 14;
const CAM_UP = 4.0;
const CAM_FOLLOW_X = 0.62; // part du déplacement latéral de la fusée suivie par la caméra
const CAM_FOLLOW_Y = 0.55;

/** Circulation aérienne lointaine : files de feux entre les tours (décor). */
class Traffic {
  readonly points: Points;
  private n = 360;
  private lane = new Float32Array(this.n * 4);
  private pos = new Float32Array(this.n * 3);
  private col = new Float32Array(this.n * 3);
  constructor() {
    for (let i = 0; i < this.n; i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const dir = Math.random() < 0.5 ? -1 : 1;
      this.lane[i * 4] = side * (45 + Math.floor(Math.random() * 5) * 22);
      this.lane[i * 4 + 1] = 40 + Math.floor(Math.random() * 5) * 16;
      this.lane[i * 4 + 2] = dir * (40 + Math.random() * 25);
      this.lane[i * 4 + 3] = Math.random() * 1200;
      const c = dir > 0 ? new Color('#ff3a30').multiplyScalar(3) : new Color('#fff2d0').multiplyScalar(4);
      this.col.set([c.r, c.g, c.b], i * 3);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new BufferAttribute(this.col, 3));
    this.points = new Points(
      geo,
      new PointsMaterial({ size: 1.6, vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false }),
    );
    this.points.frustumCulled = false;
  }
  update(dt: number, baseZ: number, world: World) {
    for (let i = 0; i < this.n; i++) {
      let rz = this.lane[i * 4 + 3] + this.lane[i * 4 + 2] * dt;
      rz = ((rz % 1200) + 1200) % 1200;
      this.lane[i * 4 + 3] = rz;
      const z = baseZ - 100 + rz;
      const p = world.pathAt(Math.max(0, z));
      this.pos[i * 3] = p.x + this.lane[i * 4];
      this.pos[i * 3 + 1] = this.lane[i * 4 + 1];
      this.pos[i * 3 + 2] = -z;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
  }
}

const tmpV = new Vector3();
const tmpV2 = new Vector3();
const blobMat = new ShaderMaterial({
  transparent: true,
  depthWrite: false,
  uniforms: { uOpacity: { value: 0.5 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader:
    'uniform float uOpacity; varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(0.02, 0.02, 0.05, uOpacity * (1.0 - smoothstep(0.2, 1.0, d))); }',
});
const tmpC = new Color();
const WHITE = new Color('#ffffff');

export class GameRenderer {
  renderer: WebGLRenderer;
  scene = new Scene();
  city: CityRenderer;
  post: PostFX;
  particles = new Particles();
  views: PilotView[] = [];
  remotes: RemoteShip[] = [];
  /** Caméra de présentation (hangar) : tourne autour de la fusée. */
  showcase = false;
  /** Atténue les secousses et les flashs (réglage d'accessibilité). */
  calm = false;
  private sky: Mesh;
  private skyMat = createSkyMaterial();
  private ground: Mesh;
  private groundMat = createGroundMaterial();
  private ceiling: Mesh;
  private ceilingMat = createCeilingMaterial();
  private traffic = new Traffic();
  private sun = new DirectionalLight(0xffffff, 3);
  private hemi = new HemisphereLight(0xffffff, 0x444444, 1);
  private fog = new FogExp2(0x888888, 0.002);
  private envMaps: Texture[] = [];
  private debugLines: LineSegments | null = null;
  private width = 1;
  private height = 1;
  quality = 0;
  private qualityPref: QualityPref = 'auto';
  private frameTimes: number[] = [];
  private lastQualityChange = 0;
  private orbit = 0;
  fps = 60;

  constructor(
    private canvas: HTMLCanvasElement,
    private world: World,
    debug: boolean,
  ) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    const maxPr = Math.min(window.devicePixelRatio || 1, 2);
    this.quality = Math.max(0, QUALITY_LEVELS.findIndex((q) => q.pr <= maxPr + 0.01));

    this.scene.fog = this.fog;

    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = -95;
    sc.right = 95;
    sc.top = 95;
    sc.bottom = -95;
    sc.near = 1;
    sc.far = 700;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    this.scene.add(this.sun, this.sun.target, this.hemi);

    this.city = new CityRenderer(world);
    this.scene.add(this.city.group);

    this.sky = new Mesh(new SphereGeometry(50, 32, 16), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.scene.add(this.sky);

    this.ground = new Mesh(new PlaneGeometry(3000, 3000), this.groundMat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.frustumCulled = false;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
    this.scene.add(this.particles.points);
    this.scene.add(this.traffic.points);

    this.ceiling = new Mesh(new PlaneGeometry(300, 1400), this.ceilingMat);
    this.ceiling.rotation.x = -Math.PI / 2;
    this.ceiling.frustumCulled = false;
    this.ceiling.renderOrder = 5;
    this.scene.add(this.ceiling);

    if (debug) {
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(new Float32Array(400 * 24 * 3), 3));
      this.debugLines = new LineSegments(geo, new LineBasicMaterial({ color: '#00ff88', fog: false }));
      this.debugLines.frustumCulled = false;
      this.scene.add(this.debugLines);
    }

    this.buildEnvMaps();
    this.post = new PostFX(this.renderer, this.scene);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  /** Cartes d'environnement (reflets du ciel) précalculées pour chaque quartier. */
  private buildEnvMaps() {
    const pmrem = new PMREMGenerator(this.renderer);
    for (let d = 0; d < DISTRICT_COUNT; d++) {
      const mat = createSkyMaterial();
      this.applySky(mat, ATMOS[d as 0]);
      const s = new Scene();
      s.add(new Mesh(new SphereGeometry(50, 32, 16), mat));
      this.envMaps.push(pmrem.fromScene(s, 0, 0.1, 200).texture);
      mat.dispose();
    }
    pmrem.dispose();
  }

  private applySky(mat: ShaderMaterial, a: Atmosphere) {
    const u = mat.uniforms;
    u.uTop.value.copy(a.skyTop);
    u.uMid.value.copy(a.skyMid);
    u.uHorizon.value.copy(a.skyHorizon);
    u.uHaze.value.copy(a.haze);
    u.uSunDir.value.copy(a.sunDir);
    u.uSunColor.value.copy(a.sunColor).multiplyScalar(a.sunIntensity > 0 ? 1 : 0);
    u.uClouds.value = a.clouds;
    u.uStars.value = a.stars;
  }

  setQuality(pref: QualityPref) {
    this.qualityPref = pref;
    if (pref !== 'auto') {
      const maxPr = Math.min(window.devicePixelRatio || 1, 2);
      const floor = Math.max(0, QUALITY_LEVELS.findIndex((q) => q.pr <= maxPr + 0.01));
      this.quality = Math.max(floor, FIXED_QUALITY[pref]);
      this.resize();
    }
  }

  setWorld(world: World) {
    this.world = world;
    this.city.setWorld(world);
    this.particles.clear();
    for (const v of this.views) for (const t of v.trails) t.reset();
  }

  resize() {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    const q = QUALITY_LEVELS[this.quality];
    const pr = Math.min(q.pr, window.devicePixelRatio > 1 ? 2 : 1.25);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.width, this.height, false);
    this.post?.setSize(this.width, this.height, pr);
    if (this.post) this.post.bloom.enabled = q.bloom;
    this.applyShadowQuality();
    this.particles.setViewportHeight(this.height * pr);
    this.particles.scale = this.quality >= 6 ? 0.5 : 1;
    this.layoutViews();
  }

  private applyShadowQuality() {
    const size = QUALITY_LEVELS[this.quality].shadows;
    const on = size > 0 && this.views.length <= 2;
    this.sun.castShadow = on;
    if (on && this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      (this.sun.shadow as unknown as { map: null }).map = null;
    }
  }

  setPilots(list: ShipSpec[], ghost = false) {
    for (const v of this.views) {
      const gone = [v.ship, v.shadowShip, v.blob, v.reticle, ...v.trails.map((t) => t.mesh), ...(v.ghost ? [v.ghost] : [])];
      this.scene.remove(...gone);
      gone.forEach(disposeObject);
    }
    const multi = list.length > 1;
    const scale = multi ? 1.5 : 1.3;
    this.views = list.map(({ pilot, color, ship: shipId }) => {
      const ship = createShip(shipId, color);
      ship.scale.setScalar(scale);
      const shadowShip = createShip(shipId, color, true);
      shadowShip.scale.setScalar(scale);
      shadowShip.visible = false;
      const engines = (ship.userData.engines as [number, number, number][]).slice(0, 2);
      const trailColor = new Color(color).lerp(WHITE, 0.25).multiplyScalar(1.7);
      const trails = engines.map(() => new Trail(trailColor));
      // ombre portée douce au sol (lecture de la hauteur) et réticule de visée
      const blob = new Mesh(new CircleGeometry(1.9, 24), blobMat.clone());
      blob.rotation.x = -Math.PI / 2;
      blob.renderOrder = 2;
      const reticle = new Mesh(
        new RingGeometry(0.95, 1.18, 40),
        new MeshBasicMaterial({ color: new Color(color).lerp(WHITE, 0.35), transparent: true, opacity: 0.8, depthWrite: false, depthTest: false, fog: false }),
      );
      reticle.renderOrder = 6;
      this.scene.add(ship, shadowShip, blob, reticle, ...trails.map((t) => t.mesh));
      const camera = new PerspectiveCamera(62, 1, 0.3, 3000);
      const pp = this.world.pathAt(Math.max(0, pilot.z - CAM_BACK));
      const v: PilotView = {
        pilot,
        color,
        ship,
        shadowShip,
        shipShown: true,
        camera,
        camX: pp.x,
        camY: pp.y + CAM_UP,
        lookX: pp.x,
        lookY: pp.y,
        bank: 0,
        shake: 0,
        shakeT: 0,
        flash: 0,
        flashColor: [1, 1, 1],
        fov: 62,
        atmos: cloneAtmos(ATMOS[0]),
        crashT: 0,
        trails,
        blob,
        reticle,
        wasAlive: true,
      };
      if (ghost) {
        v.ghost = createShip(shipId, '#ffffff', true);
        v.ghost.scale.setScalar(scale);
        v.ghost.visible = false;
        this.scene.add(v.ghost);
      }
      return v;
    });
    this.applyShadowQuality();
    this.layoutViews();
  }

  /** Autres joueurs en ligne (silhouettes). L'application met à jour x, y, z et visible. */
  setRemotes(list: { id: number; color: string; ship: ShipId }[]): RemoteShip[] {
    for (const r of this.remotes) {
      this.scene.remove(r.group);
      disposeObject(r.group);
    }
    this.remotes = list.map(({ id, color, ship }) => {
      const group = createShip(ship, color, true);
      group.scale.setScalar(1.3);
      group.visible = false;
      this.scene.add(group);
      return { id, group, color, x: 0, y: 16, z: 0, vx: 0, speed: 60, visible: false };
    });
    return this.remotes;
  }

  /** Position à l'écran (pixels CSS) d'un point du monde, pour les étiquettes de nom. */
  project(x: number, y: number, z: number): { x: number; y: number; behind: boolean } | null {
    const v = this.views[0];
    if (!v) return null;
    tmpV.set(x, y, -z).project(v.camera);
    return { x: (tmpV.x * 0.5 + 0.5) * this.width, y: (-tmpV.y * 0.5 + 0.5) * this.height, behind: tmpV.z > 1 };
  }

  private rects: View['rect'][] = [];
  private layoutViews() {
    const n = this.views.length;
    if (n <= 1) this.rects = [{ x: 0, y: 0, w: 1, h: 1 }];
    else if (n === 2)
      this.rects = [
        { x: 0, y: 0, w: 0.5, h: 1 },
        { x: 0.5, y: 0, w: 0.5, h: 1 },
      ];
    else
      this.rects = [
        { x: 0, y: 0.5, w: 0.5, h: 0.5 },
        { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
        { x: 0, y: 0, w: 0.5, h: 0.5 },
        { x: 0.5, y: 0, w: 0.5, h: 0.5 },
      ];
    this.views.forEach((v, i) => {
      const r = this.rects[i];
      v.camera.aspect = (r.w * this.width) / (r.h * this.height);
      v.camera.updateProjectionMatrix();
    });
  }

  viewRectsCss() {
    return this.rects.slice(0, this.views.length).map((r) => ({
      left: r.x * this.width,
      top: (1 - r.y - r.h) * this.height,
      width: r.w * this.width,
      height: r.h * this.height,
    }));
  }

  private atmosAt(z: number, out: Atmosphere) {
    const k = Math.floor(z / DISTRICT_LEN);
    const into = z - k * DISTRICT_LEN;
    const cur = ATMOS[this.world.districtIndexAt(z)];
    if (into < 220 && k > 0) mixAtmos(ATMOS[this.world.districtIndexAt(z - 230)], cur, into / 220, out);
    else mixAtmos(cur, cur, 0, out);
  }

  kick(i: number, shake: number, flash = 0, color: [number, number, number] = [1, 1, 1]) {
    const v = this.views[i];
    if (!v) return;
    if (this.calm) {
      shake *= 0.3;
      flash *= 0.3;
    }
    v.shake = Math.max(v.shake, shake);
    if (flash > v.flash) {
      v.flash = flash;
      v.flashColor = color;
    }
  }

  explode(i: number) {
    const v = this.views[i];
    if (!v) return;
    const p = v.pilot;
    const c = new Color(v.color);
    this.particles.burst(p.x, p.y, -p.z, 260, 45, new Color('#ffb347').multiplyScalar(4), 1.8, 1.2);
    this.particles.burst(p.x, p.y, -p.z, 160, 70, c.clone().multiplyScalar(4), 1.0, 0.9);
    this.particles.burst(p.x, p.y, -p.z, 80, 20, new Color('#ffffff').multiplyScalar(3), 2.6, 0.5);
    v.crashT = 0.001;
    this.kick(i, 1.4, 0.8, [1, 0.6, 0.35]);
  }

  sparks(i: number, side: number) {
    const v = this.views[i];
    if (!v) return;
    const p = v.pilot;
    const c = new Color('#ffd27a').multiplyScalar(5);
    for (let k = 0; k < 18 * this.particles.scale; k++)
      this.particles.emit(p.x + side * 0.8, p.y, -p.z, side * (8 + Math.random() * 15), (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 10, c, 0.35, 0.3, 2);
  }

  /** Gerbe de particules devant la fusée (anneau, éclat, bonus, réapparition...). */
  puff(i: number, color: string, n: number, speed: number, size = 0.5) {
    const v = this.views[i];
    if (!v) return;
    const p = v.pilot;
    this.particles.burst(p.x, p.y, -(p.z + 2), n, speed, tmpC.set(color).multiplyScalar(3.5).clone(), size, 0.5);
  }

  /** Confettis de l'arrivée. */
  confetti(i: number) {
    const v = this.views[i];
    if (!v) return;
    const p = v.pilot;
    for (const col of ['#ffd23c', '#ff5a36', '#2f8bff', '#35d07f', '#ffffff'])
      this.particles.burst(p.x, p.y + 2, -(p.z + 12), 70, 38, new Color(col).multiplyScalar(3), 0.9, 1.6);
    this.kick(i, 0.3, 0.35, [1, 0.95, 0.7]);
  }

  render(alpha: number, realDt: number, t: number, ghostFrame?: (i: number) => { x: number; y: number; z: number } | null) {
    // qualité adaptative
    this.frameTimes.push(realDt);
    if (this.frameTimes.length > 90) this.frameTimes.shift();
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.fps = 1 / Math.max(avg, 1e-3);
    const now = performance.now();
    if (this.qualityPref === 'auto' && this.frameTimes.length >= 90 && now - this.lastQualityChange > 2500 && document.visibilityState === 'visible') {
      if (this.fps < 55 && this.quality < QUALITY_LEVELS.length - 1) {
        this.quality++;
        this.lastQualityChange = now;
        this.frameTimes = [];
        this.resize();
      } else if (this.fps > 59.5 && avg < 1 / 75 && this.quality > 0 && now - this.lastQualityChange > 15000) {
        this.quality--;
        this.lastQualityChange = now;
        this.frameTimes = [];
        this.resize();
      }
    }

    ambient.uTime.value = t;
    const ranges: [number, number][] = this.views.map((v) => {
      const c = Math.floor(v.pilot.z / CHUNK_LEN);
      return [c - 1, c + 5];
    });
    this.city.update(ranges, t);
    this.orbit += realDt;
    const multi = this.views.length > 1;

    const views: View[] = [];
    this.views.forEach((v, i) => {
      const p = v.pilot;
      const x = p.prev.x + (p.x - p.prev.x) * alpha;
      const y = p.prev.y + (p.y - p.prev.y) * alpha;
      const z = p.prev.z + (p.z - p.prev.z) * alpha;
      const lm = p.latMax || 1;
      const fwd = Math.max(p.speed, 1);
      const smooth = (rate: number) => 1 - Math.exp(-realDt * rate);

      // ---- fusée : cap et assiette = direction de vol, roulis dans les virages
      const headYaw = Math.atan2(p.vx, fwd);
      const headPitch = Math.atan2(p.vy, fwd);
      v.bank += (-clamp(p.vx / lm, -1, 1) * 0.95 - v.bank) * smooth(10);
      v.ship.position.set(x, y, -z);
      v.ship.rotation.set(headPitch * 1.5, -headYaw * 1.5, v.bank, 'YXZ');
      v.ship.updateMatrixWorld();
      v.shadowShip.position.copy(v.ship.position);
      v.shadowShip.quaternion.copy(v.ship.quaternion);
      // clignote pendant l'invulnérabilité d'une réapparition
      const blink = p.invulnT > 0 && p.invulnT < 5 && Math.sin(t * 34) < -0.2;
      v.shipShown = p.alive && !blink;
      const power = p.boosting ? 1 : 0;
      for (const f of v.ship.userData.flames as Mesh[]) {
        f.scale.z = (p.boosting ? 4.2 : 2.3) * (0.9 + Math.sin(t * 90) * 0.1);
        (f.material as ShaderMaterial).uniforms.uPower.value = power * 1.5;
      }
      const sh = v.ship.userData.shield as Mesh | undefined;
      if (sh) sh.visible = p.shield;
      if (p.alive && !v.wasAlive) {
        for (const tr of v.trails) tr.reset();
        v.crashT = 0;
      }
      v.wasAlive = p.alive;

      // ---- ombre au sol + réticule (où la fusée sera dans ~0,45 s)
      v.blob.visible = p.alive;
      v.blob.position.set(x, 0.05, -z);
      const hgt = Math.max(0, y);
      v.blob.scale.setScalar(0.7 + hgt * 0.03);
      (v.blob.material as ShaderMaterial).uniforms.uOpacity.value = clamp(0.6 - hgt * 0.012, 0.14, 0.6);
      v.reticle.visible = p.alive && !p.finished && !this.showcase;
      const la = 0.45;
      v.reticle.position.set(x + p.vx * la, y + p.vy * la, -(z + p.speed * la));
      v.reticle.scale.setScalar(1 + p.speed * la * 0.012);

      // ---- traînées : rubans continus + étincelles chaudes près des tuyères
      if (p.alive) {
        const engines = v.ship.userData.engines as [number, number, number][];
        v.trails.forEach((tr, k) => {
          const e = engines[k];
          const tail = v.ship.localToWorld(tmpV.set(e[0], e[1], e[2] + 0.2));
          tr.width = (p.boosting ? 0.62 : 0.4) * (engines.length > 1 ? 0.75 : 1);
          tr.push(tail);
          if (Math.random() < (p.boosting ? 0.9 : 0.4)) {
            const hot = tmpC.set(v.color).lerp(WHITE, 0.5).multiplyScalar(3);
            this.particles.emit(tail.x, tail.y, tail.z, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, 4 + Math.random() * 4, hot, 0.35, 0.2, 4);
          }
        });
      } else if (v.crashT > 0) {
        v.crashT += realDt;
        if (v.crashT < 2.5 && Math.random() < 0.7)
          this.particles.emit(x + (Math.random() - 0.5) * 3, y, -z, (Math.random() - 0.5) * 3, 6 + Math.random() * 6, (Math.random() - 0.5) * 3, new Color('#ff8a40').multiplyScalar(2.5), 2.5, 1.2, 1);
      }

      // ---- caméra
      const speed01 = clamp((p.speed - 60) / 240, 0, 1);
      const cam = v.camera;
      v.shake = Math.max(0, v.shake - realDt * 2.5);
      v.shakeT += realDt;
      v.flash = Math.max(0, v.flash - realDt * 2.5);
      if (this.showcase && !multi) {
        // présentation : la caméra tourne lentement autour de la fusée
        const a = this.orbit * 0.45;
        cam.position.set(x + Math.sin(a) * 9.5, y + 2.6 + Math.sin(a * 0.7) * 1.2, -z + Math.cos(a) * 9.5);
        cam.up.set(0, 1, 0);
        cam.lookAt(x, y + 0.3, -z);
        v.fov += (46 - v.fov) * smooth(4);
        v.camX = cam.position.x;
        v.camY = cam.position.y;
        v.lookX = x;
        v.lookY = y;
      } else {
        // posée sur le décor : elle suit l'axe de la rue, la fusée se balade dans l'image
        const camBack = multi ? CAM_BACK + 5 : CAM_BACK;
        const axis = this.world.pathAt(Math.max(0, z - camBack));
        const ahead = this.world.pathAt(z + 70);
        // la caméra suit juste assez pour que la fusée reste dans l'image, même en écran partagé
        const visHalfW = Math.tan(((v.fov * Math.PI) / 180) / 2) * cam.aspect * camBack * 0.7;
        const maxOff = this.world.districtDef(z).halfW + 1.5;
        const followX = clamp(1 - visHalfW / maxOff, CAM_FOLLOW_X, 0.9);
        const tx = axis.x + (x - axis.x) * followX;
        const ty = Math.max(3, axis.y + (multi ? CAM_UP + 1.5 : CAM_UP) + (y - axis.y) * (multi ? 0.5 : CAM_FOLLOW_Y));
        const k = smooth(p.alive ? 7 : 2.5);
        v.camX += (tx - v.camX) * k;
        v.camY += (ty - v.camY) * k;
        v.lookX += (ahead.x + (x - ahead.x) * followX - v.lookX) * smooth(4);
        v.lookY += (ahead.y + (y - ahead.y) * CAM_FOLLOW_Y * 0.5 - v.lookY) * smooth(4);
        const sk = v.shake * v.shake * 0.6;
        const shx = (Math.sin(v.shakeT * 37) + Math.sin(v.shakeT * 61) * 0.5) * sk;
        const shy = (Math.sin(v.shakeT * 43 + 1) + Math.sin(v.shakeT * 71) * 0.5) * sk;
        cam.position.set(v.camX + shx, v.camY + shy, -(z - camBack));
        // légère inclinaison de l'horizon dans les virages
        cam.up.set(Math.sin(v.bank * (this.calm ? 0.04 : 0.1)), 1, 0);
        cam.lookAt(v.lookX, v.lookY, -(z + 70));
        const fovTarget = 60 + speed01 * 14 + (p.boosting ? 7 : 0) - (p.brakeT > 0 ? 4 : 0);
        v.fov += (fovTarget - v.fov) * smooth(4);
      }
      cam.fov = v.fov;
      cam.updateProjectionMatrix();

      this.atmosAt(z, v.atmos);

      if (v.ghost && ghostFrame) {
        const gp = ghostFrame(i);
        v.ghostPos = gp;
        if (gp) v.ghost.position.set(gp.x, gp.y, -gp.z);
      }

      const fast = p.alive && !this.showcase ? 1 : 0;
      views.push({
        camera: cam,
        rect: this.rects[i],
        speed: fast * (speed01 * 0.6 + (p.boosting ? 0.4 : 0)),
        aberration: p.boosting ? 1 : p.slowmoT > 0 ? 0.4 : 0,
        flash: v.flash,
        flashColor: v.flashColor,
        blur: this.calm ? 0 : fast * (speed01 * 0.16 + (p.boosting ? 0.4 : 0)),
        before: () => this.beforeView(v, t),
      });
    });

    // autres joueurs en ligne
    for (const r of this.remotes) {
      r.group.visible = r.visible;
      if (!r.visible) continue;
      r.group.position.set(r.x, r.y, -r.z);
      r.group.rotation.set(0, 0, -clamp(r.vx / Math.max(1, 0.6 * r.speed), -1, 1) * 0.9, 'YXZ');
    }

    this.particles.update(realDt);
    const v0 = this.views[0];
    if (v0) {
      this.traffic.update(realDt, v0.pilot.z, this.world);
      const d0 = this.world.districtDef(v0.pilot.z);
      this.traffic.points.visible = d0.ceiling === undefined && v0.atmos.ground !== 2;
      this.renderer.toneMappingExposure = v0.atmos.exposure;
      this.post.setGrade(v0.atmos.grade, v0.atmos.bloom);
    }
    if (this.debugLines && v0) this.updateDebug(v0.pilot, t);
    this.post.render(views, t);
  }

  private beforeView(v: PilotView, t: number) {
    const a = v.atmos;
    const pz = v.pilot.z;
    this.fog.color.copy(a.haze);
    this.fog.density = a.fogDensity;
    ambient.fogFar.value = 2.5 / a.fogDensity;
    this.sun.color.copy(a.sunColor);
    this.sun.intensity = a.sunIntensity;
    this.hemi.color.copy(a.hemiSky);
    this.hemi.groundColor.copy(a.hemiGround);
    this.hemi.intensity = a.hemiIntensity;
    const focus = tmpV2.set(v.pilot.x, 0, -(pz + 60));
    this.sun.target.position.copy(focus);
    this.sun.position.copy(focus).addScaledVector(a.sunDir, 300);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
    if (this.sun.castShadow) this.renderer.shadowMap.needsUpdate = true;
    this.scene.environment = this.envMaps[this.world.districtIndexAt(pz)];
    this.scene.environmentIntensity = a.envIntensity;
    this.applySky(this.skyMat, a);
    this.sky.position.copy(v.camera.position);
    ambient.uNight.value = a.night;
    ambient.uAccent.value.copy(a.accent);
    ambient.uNeonA.value.copy(a.neonA);
    ambient.uNeonB.value.copy(a.neonB);
    ambient.uWindow.value.copy(a.window);
    const gu = this.groundMat.userData.uniforms;
    const z0 = Math.floor(pz / PATH_STEP_SHADER) * PATH_STEP_SHADER - 60;
    gu.uPathZ0.value = z0;
    for (let k = 0; k < PATH_SAMPLES; k++) {
      const zz = Math.max(0, z0 + k * PATH_STEP_SHADER);
      gu.uPath.value[k].set(this.world.pathAt(zz).x, this.world.districtDef(zz).halfW);
    }
    gu.uGround.value = a.ground;
    gu.uAsphalt.value.copy(a.asphalt);
    this.ground.position.set(Math.round(v.camera.position.x / 10) * 10, 0, Math.round(v.camera.position.z / 10) * 10);
    this.city.prepareView(t, (id) => v.pilot.isTaken(id));
    ambient.uLightPos.value.copy(v.ship.position);
    ambient.uLightPos.value.z += 1.5;
    ambient.uLightCol.value.set(v.color).multiplyScalar(v.pilot.alive ? (v.pilot.boosting ? 1.0 : 0.5) : 0);
    const tunnel = this.world.districtDef(pz).ceiling !== undefined;
    this.ceiling.visible = !tunnel && !this.showcase;
    if (!tunnel) {
      const cy = this.world.ceilingAt(pz + 20);
      this.ceiling.position.set(v.pilot.x, cy, -(pz + 600));
      this.ceilingMat.uniforms.uNear.value = clamp(1 - (cy - v.pilot.y) / 8, 0, 1);
    }
    // dans chaque vue : sa propre fusée pleine, les autres en silhouette
    for (const o of this.views) {
      const own = o === v;
      o.ship.visible = own && o.shipShown;
      o.shadowShip.visible = !own && o.pilot.alive;
      o.blob.visible = own && o.pilot.alive;
      o.reticle.visible = own && o.pilot.alive && !o.pilot.finished && !this.showcase;
      for (const tr of o.trails) {
        tr.mesh.visible = o.pilot.alive;
        tr.orient(v.camera);
      }
      if (o.ghost) o.ghost.visible = own && !!o.ghostPos;
    }
  }

  private updateDebug(p: Pilot, t: number) {
    const lines = this.debugLines!;
    const pos = lines.geometry.getAttribute('position') as BufferAttribute;
    const arr = pos.array as Float32Array;
    let n = 0;
    const pushBox = (b: Box) => {
      if (n >= 400) return;
      const xs = [b.minX, b.maxX];
      const ys = [b.minY, b.maxY];
      const zs = [-b.minZ, -b.maxZ];
      const corners: number[][] = [];
      for (const X of xs) for (const Y of ys) for (const Z of zs) corners.push([X, Y, Z]);
      const edges = [
        [0, 1], [2, 3], [4, 5], [6, 7],
        [0, 2], [1, 3], [4, 6], [5, 7],
        [0, 4], [1, 5], [2, 6], [3, 7],
      ];
      let o = n * 72;
      for (const [a, b2] of edges) {
        arr.set(corners[a], o);
        arr.set(corners[b2], o + 3);
        o += 6;
      }
      n++;
    };
    for (const { box } of p.candidates(p.z - 5, p.z + 120, t)) pushBox({ ...box });
    lines.geometry.setDrawRange(0, n * 24);
    pos.needsUpdate = true;
  }
}
