// Matériaux procéduraux (aucune texture) : PBR de three.js enrichi par injection de GLSL.

import { BackSide, Color, DoubleSide, MeshStandardMaterial, ShaderMaterial, Vector2, Vector3 } from 'three';

/** Uniformes partagés, mis à jour avant le rendu de chaque vue. */
export const ambient = {
  uTime: { value: 0 },
  uNight: { value: 0 },
  uAccent: { value: new Color('#ff4a26') },
  uNeonA: { value: new Color('#38e8ff') },
  uNeonB: { value: new Color('#ff4fa8') },
  uWindow: { value: new Color('#ffcf8a') },
  fogFar: { value: 700 },
  // lumière de la fusée (éclaire ce qu'elle frôle)
  uLightPos: { value: new Vector3() },
  uLightCol: { value: new Color('#22e8ff') },
};

const NOISE = /* glsl */ `
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + 1.0), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
    return v;
  }
`;

// ---------------------------------------------------------------------------
// Structures : immeubles, décor et obstacles (boîtes instanciées)
// ---------------------------------------------------------------------------

const STRUCT_PROC = /* glsl */ `
  int kind = int(vStyle.x + 0.5);
  vec3 on = normalize(vObjN);
  vec3 dE = (0.5 - abs(vLocal)) * vSize + abs(on) * 1e4;
  float edgeDist = min(dE.x, min(dE.y, dE.z));
  float pxw = max(length(fwidth(vWPos)), 1e-3);
  float rnd = vStyle.y;
  vec2 fc = abs(on.x) > 0.5 ? vWPos.zy : (abs(on.z) > 0.5 ? vWPos.xy : vWPos.xz);
  float grain = vnoise(fc * 1.7) * 0.5 + vnoise(fc * 9.0) * 0.5;
  vec3 alb = vColor;
  float pRough = 0.9;
  float pMetal = 0.0;
  vec3 pEmis = vec3(0.0);
  // graphite des obstacles ; leur énergie (uAccent) est la seule couleur « danger » du jeu
  vec3 INK = vec3(0.055, 0.065, 0.095);
  float pulse = 0.85 + 0.15 * sin(uTime * 5.0 + vWPos.z * 0.2);
  float rim = 1.0 - smoothstep(0.17, 0.17 + pxw * 1.5, edgeDist);

  if (kind == 0) {
    // ---------------- immeubles ----------------
    float bt = fract(rnd * 7.13);
    float bid = floor(rnd * 997.0);
    alb = vColor * (0.9 + 0.12 * grain);
    pRough = 0.88;
    if (abs(on.y) < 0.5) {
      vec2 cs;
      vec2 fill;
      float glassy;
      if (bt < 0.3) { cs = vec2(2.8, 3.4); fill = vec2(0.52, 0.58); glassy = 0.0; }
      else if (bt < 0.55) { cs = vec2(3.6, 3.6); fill = vec2(0.9, 0.84); glassy = 1.0; }
      else if (bt < 0.8) { cs = vec2(1.7, 3.4); fill = vec2(0.5, 0.8); glassy = 0.3; }
      else { cs = vec2(7.0, 3.6); fill = vec2(0.94, 0.48); glassy = 0.6; }
      float upper = step(5.2, vWPos.y);
      vec2 uv = vec2(fc.x, vWPos.y - 5.2) / cs;
      vec2 cell = floor(uv);
      vec2 f = fract(uv) - 0.5;
      vec2 fw = fwidth(uv);
      float wx = 1.0 - smoothstep(fill.x * 0.5 - fw.x, fill.x * 0.5 + fw.x, abs(f.x));
      float wy = 1.0 - smoothstep(fill.y * 0.5 - fw.y, fill.y * 0.5 + fw.y, abs(f.y));
      float far = smoothstep(0.25, 0.8, max(fw.x, fw.y));
      float win = mix(wx * wy, fill.x * fill.y, far) * upper;
      float hWin = hash12(cell + bid * 0.37);
      // vitrage : sombre et réfléchissant (il prend la couleur du ciel)
      vec3 pane = mix(vec3(0.14, 0.17, 0.23), vec3(0.3, 0.4, 0.54), glassy) * (0.8 + 0.4 * hWin);
      float blind = step(0.8, hWin) * step(f.y, 0.08) * (1.0 - far);
      pane = mix(pane, vec3(0.82, 0.8, 0.74), blind * 0.8);
      // fenêtres allumées selon l'heure
      float litP = uNight * (0.22 + 0.45 * fract(bid * 0.173));
      float lit = mix(step(1.0 - litP, fract(hWin * 7.77)), litP, far);
      vec3 litCol = mix(uWindow, mix(uNeonA, uNeonB, step(0.5, fract(hWin * 3.3))), step(0.88, fract(hWin * 13.1)));
      alb = mix(alb, pane, win);
      pRough = mix(pRough, mix(0.3, 0.08, glassy), win);
      pMetal = mix(0.0, mix(0.25, 0.8, glassy), win);
      pEmis += litCol * win * lit * (0.55 + 0.45 * hWin) * mix(1.25, 0.7, uNight);
      // nez de dalle clair à chaque étage
      float slab = 1.0 - smoothstep(0.0, 0.05 + fw.y, abs(f.y + 0.5));
      alb = mix(alb, alb * 1.22 + 0.03, slab * 0.6 * (1.0 - far) * (1.0 - glassy * 0.5) * upper);
      // rez-de-chaussée : vitrines éclairées et auvents rayés
      if (vWPos.y < 5.2) {
        float seg = floor(fc.x / 9.0);
        float sf = fract(fc.x / 9.0);
        float h = hash12(vec2(seg, bid));
        float shopWin = step(0.07, sf) * step(sf, 0.93) * step(0.35, vWPos.y) * step(vWPos.y, 3.7);
        alb = mix(alb * 0.8, vec3(0.16, 0.2, 0.26), shopWin);
        pRough = mix(pRough, 0.1, shopWin);
        pMetal = mix(pMetal, 0.5, shopWin);
        pEmis += mix(uWindow, uNeonA, step(0.7, h)) * shopWin * (0.1 + uNight * 1.3) * (0.6 + 0.4 * h);
        vec3 awnCol = h < 0.33 ? uNeonB : (h < 0.66 ? uNeonA : vec3(0.95, 0.92, 0.86));
        float awn = step(3.9, vWPos.y) * step(vWPos.y, 4.8);
        float stripes = step(0.5, fract(fc.x * 1.1));
        alb = mix(alb, mix(awnCol * 0.75, vec3(0.96), stripes * 0.7), awn);
      }
      // bandeau d'acrotère en haut de la façade
      float crown = step((0.5 - vLocal.y) * vSize.y, 0.9);
      alb = mix(alb, vColor * 1.2, crown * 0.85);
      pEmis *= 1.0 - crown;
      // pied assombri (occlusion), façade qui s'éclaircit en montant
      alb *= 0.66 + 0.34 * smoothstep(0.0, 10.0, vWPos.y);
    } else if (on.y > 0.5) {
      // toit : gravier, relevé clair sur le pourtour
      alb = vColor * 0.5 * (0.85 + 0.3 * grain);
      alb = mix(alb, vColor * 1.1, step(edgeDist, 0.6));
      pRough = 0.95;
    }
  } else if (kind == 18) {
    // ---------------- roche stratifiée (canyon rouge) ----------------
    float n1 = vnoise(fc * 0.07 + rnd * 10.0);
    float strata = fract(vWPos.y * 0.21 + n1 * 1.8 + rnd * 3.0);
    float band = smoothstep(0.0, 0.08, strata) * (1.0 - smoothstep(0.55, 0.7, strata));
    alb = mix(vColor * 0.74, vColor * 1.12, band) * (0.82 + 0.34 * grain);
    float crack = smoothstep(0.6, 0.7, vnoise(vec2(fc.x * 0.33, vWPos.y * 0.045) + rnd * 20.0));
    alb *= 1.0 - crack * 0.32;
    if (on.y > 0.5) alb = vColor * 1.22 * (0.88 + 0.24 * grain);
    alb *= 0.72 + 0.28 * smoothstep(0.0, 9.0, vWPos.y);
    pRough = 0.97;
  } else if (kind == 17) {
    // ---------------- parois du tunnel : carrelage sombre, rampes lumineuses ----------------
    vec2 tg = abs(fract(fc / vec2(2.0, 1.0)) - 0.5);
    alb = vColor * (0.9 + 0.25 * grain) * (1.0 - step(0.47, max(tg.x, tg.y)) * 0.3);
    pRough = 0.4;
    pMetal = 0.25;
    float strip = (1.0 - smoothstep(0.1, 0.2, abs(vWPos.y - 2.6))) + (1.0 - smoothstep(0.1, 0.2, abs(vWPos.y - 13.4)));
    strip *= step(abs(on.y), 0.5);
    float run = step(0.9, fract(vWPos.z * 0.02 + uTime * 0.9));
    pEmis += uNeonA * strip * 1.8 + uNeonB * strip * run * 3.0;
    float rib = step(fract(vWPos.z / 25.0), 0.05);
    alb = mix(alb, INK, rib);
    pEmis *= 1.0 - rib;
  } else if (kind == 1) {
    // plafond du tunnel : dalles sombres, barres lumineuses transversales
    vec2 pg = abs(fract(fc / vec2(3.0, 3.0)) - 0.5);
    alb = vec3(0.1, 0.13, 0.18) * (1.0 - step(0.47, max(pg.x, pg.y)) * 0.4);
    pRough = 0.5;
    pMetal = 0.3;
    float bar = step(0.93, fract(vWPos.z / 12.5)) * step(abs(fract(vWPos.x / 7.0) - 0.5), 0.36);
    pEmis += mix(uNeonA, vec3(1.0), 0.5) * bar * 1.6;
  } else if (kind == 2 || kind == 3 || kind == 14) {
    // ---------------- obstacles : graphite, arêtes d'énergie ----------------
    vec2 pg = abs(fract(fc / 3.0) - 0.5);
    alb = INK * (1.0 + 0.6 * grain) * (1.0 - step(0.475, max(pg.x, pg.y)) * 0.4) + 0.015;
    pRough = 0.42;
    pMetal = 0.55;
    float halo = exp(-edgeDist * 2.2) * 0.22;
    alb = mix(alb, uAccent, rim);
    pEmis += uAccent * (rim * 1.8 + halo) * pulse;
    if (kind == 14) {
      float ring = step(abs(fract(vWPos.y / 8.0) - 0.5), 0.035);
      alb = mix(alb, uAccent, ring);
      pEmis += uAccent * ring * 1.4;
    }
  } else if (kind == 12) {
    // ---------------- mur percé : panneaux graphite, cadre d'énergie épais ----------------
    vec2 pg = abs(fract(fc / vec2(4.0, 3.0)) - 0.5);
    alb = INK * (1.0 + 0.5 * grain) * (1.0 - step(0.48, max(pg.x, pg.y)) * 0.4) + 0.015;
    pRough = 0.45;
    pMetal = 0.5;
    float rimW = 1.0 - smoothstep(0.38, 0.38 + pxw * 2.0, edgeDist);
    float haz = step(0.5, fract((fc.x + fc.y) * 0.45)) * (1.0 - smoothstep(1.3, 1.3 + pxw * 2.0, edgeDist)) * (1.0 - rimW);
    float halo = exp(-edgeDist * 0.55) * 0.3;
    alb = mix(alb, uAccent * 0.55, haz * 0.8);
    alb = mix(alb, uAccent, rimW);
    pEmis += uAccent * (rimW * 2.0 + halo + haz * 0.25) * pulse;
  } else if (kind == 4) {
    // conteneurs : tôle nervurée, arêtes signalées
    float rib = step(0.5, fract(fc.x * 1.6));
    alb = vColor * (0.8 + 0.2 * rib) * (0.9 + 0.15 * grain);
    pRough = 0.55;
    pMetal = 0.4;
    alb = mix(alb, uAccent, rim * 0.9);
    pEmis += uAccent * rim * 1.1 * pulse;
  } else if (kind == 5) {
    // drone : coque sombre, œil et arêtes qui pulsent
    alb = INK;
    pRough = 0.3;
    pMetal = 0.7;
    float eye = step(length(vLocal.xy), 0.24) * step(0.4, abs(vLocal.z));
    float blink = 0.55 + 0.45 * sin(uTime * 10.0 + rnd * 30.0);
    alb = mix(alb, uAccent, rim);
    pEmis += uAccent * (rim * 1.6 + eye * 4.0) * blink;
  } else if (kind == 6) {
    // train : caisse claire, bandeau vitré, nez et liseré d'énergie
    alb = vec3(0.9, 0.9, 0.88);
    pRough = 0.35;
    pMetal = 0.2;
    float band = step(abs(vLocal.y - 0.12), 0.17) * step(abs(on.y), 0.5);
    alb = mix(alb, INK, band);
    pEmis += uWindow * band * step(0.35, fract(fc.x * 0.4)) * (0.2 + uNight);
    float stripe = step(abs(vLocal.y + 0.27), 0.06);
    alb = mix(alb, uAccent, max(stripe, rim));
    pEmis += uAccent * (stripe + rim) * 1.4;
  } else if (kind == 7) {
    // laser : plein feu quand il est actif, filament éteint sinon
    float on1 = vStyle.w;
    alb = vec3(0.0);
    pRough = 1.0;
    pEmis = mix(uAccent * 0.18, uAccent * 7.0, on1) * (0.9 + 0.1 * sin(uTime * 50.0 + vWPos.x * 3.0));
  } else if (kind == 8) {
    // porte / presse : chevrons d'avertissement
    float chev = step(0.5, fract((abs(fc.x - floor(fc.x / 8.0) * 8.0 - 4.0) + fc.y) * 0.3));
    alb = mix(INK * 1.4, uAccent * 0.75, chev);
    pRough = 0.5;
    pMetal = 0.35;
    alb = mix(alb, uAccent, rim);
    pEmis += uAccent * (rim * 2.0 + chev * 0.35) * pulse;
  } else if (kind == 11) {
    // barre tournante : bandes d'énergie qui défilent, embouts brûlants
    float stripe = step(0.6, fract(vLocal.x * vSize.x * 0.22 - uTime * 0.6));
    alb = mix(INK, uAccent, stripe);
    pRough = 0.4;
    pMetal = 0.4;
    float tip = step(0.47, abs(vLocal.x));
    alb = mix(alb, uAccent, max(tip, rim));
    pEmis += uAccent * (tip * 3.0 + stripe * 0.9 + rim * 1.2);
  } else if (kind == 9) {
    // enseigne : aplat lumineux, plus fort la nuit
    float sel = fract(rnd * 5.0);
    vec3 a1 = sel < 0.4 ? uNeonA : (sel < 0.8 ? uNeonB : uWindow);
    float pat = step(0.5, fract((vWPos.y + fc.x * (rnd - 0.5)) * 0.35 + rnd));
    alb = mix(a1 * 0.55, a1, pat);
    pRough = 0.6;
    pEmis += alb * (0.25 + uNight * 1.5) * (0.9 + 0.1 * sin(uTime * 3.0 + rnd * 40.0));
  } else if (kind == 10) {
    // balise de toit
    alb = vec3(0.1);
    pEmis = vec3(1.0, 0.16, 0.1) * 5.0 * step(0.5, fract(uTime * 0.7 + rnd));
  } else if (kind == 13) {
    // lampadaire
    alb = vec3(1.0);
    pEmis = uWindow * (0.5 + uNight * 3.0);
  } else if (kind == 15) {
    // équipements de toit
    alb = vec3(0.6, 0.61, 0.63) * (0.85 + 0.2 * grain) * (0.88 + 0.12 * step(0.5, fract(fc.y * 4.0)));
    pRough = 0.6;
    pMetal = 0.4;
  } else if (kind == 16) {
    // tronc de palmier
    alb = vec3(0.42, 0.32, 0.24) * (0.8 + 0.3 * step(0.5, fract(vWPos.y * 2.5)));
    pRough = 0.95;
  } else if (kind == 19) {
    // passerelle entre deux tours : béton clair, bandeau vitré
    alb = vColor * (0.92 + 0.1 * grain);
    float glassBand = step(abs(vLocal.y), 0.26) * step(abs(on.y), 0.5);
    float mull = step(0.08, abs(fract(fc.x / 2.4) - 0.5));
    alb = mix(alb, vec3(0.2, 0.28, 0.38), glassBand * mull);
    pRough = mix(0.8, 0.1, glassBand * mull);
    pMetal = glassBand * mull * 0.7;
    pEmis += uWindow * glassBand * mull * uNight * 1.2;
  } else if (kind == 20) {
    // feuillage
    alb = vColor * (0.75 + 0.5 * vnoise(fc * 2.5 + rnd * 9.0));
    pRough = 0.95;
  } else if (kind == 21) {
    // mât sombre
    alb = vec3(0.12, 0.13, 0.16);
    pRough = 0.5;
    pMetal = 0.6;
  } else if (kind == 22) {
    // ligne d'arrivée : damier
    vec2 ch = floor(fc / 1.6);
    float chk = mod(ch.x + ch.y, 2.0);
    alb = mix(vec3(0.06), vec3(0.97), chk);
    pRough = 0.5;
    pEmis += alb * (0.35 + uNight * 0.6) + uNeonA * rim * 1.5;
  }
  vec3 lv = uLightPos - vWPos;
  pEmis += uLightCol * alb * 22.0 / (22.0 + dot(lv, lv)) * max(dot(on, normalize(lv)), 0.0);
`;

export function createStructureMaterial(): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, ambient);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aStyle;
        attribute vec3 aColor;
        varying vec4 vStyle;
        varying vec3 vColor;
        varying vec3 vLocal;
        varying vec3 vSize;
        varying vec3 vObjN;
        varying vec3 vWPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vLocal = position;
        vObjN = normal;
        vStyle = aStyle;
        vColor = aColor;
        vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vWPos = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uNight;
        uniform vec3 uAccent;
        uniform vec3 uNeonA;
        uniform vec3 uNeonB;
        uniform vec3 uWindow;
        uniform vec3 uLightPos;
        uniform vec3 uLightCol;
        varying vec4 vStyle;
        varying vec3 vColor;
        varying vec3 vLocal;
        varying vec3 vSize;
        varying vec3 vObjN;
        varying vec3 vWPos;
        ${NOISE}`,
      )
      .replace('#include <color_fragment>', `#include <color_fragment>\n${STRUCT_PROC}\ndiffuseColor.rgb = alb;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = pRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = pMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance = pEmis;');
  };
  return m;
}

// ---------------------------------------------------------------------------
// Sol : route, eau du port, sable du canyon, dalle lumineuse du tunnel
// ---------------------------------------------------------------------------

export const PATH_SAMPLES = 64;
export const PATH_STEP_SHADER = 10;

export function createGroundMaterial(): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0 });
  const uniforms = {
    uPath: { value: Array.from({ length: PATH_SAMPLES }, () => new Vector2(0, 20)) },
    uPathZ0: { value: 0 },
    uGround: { value: 0 },
    uAsphalt: { value: new Color('#2a2b30') },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, ambient, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uNight;
        uniform vec3 uNeonA;
        uniform vec3 uNeonB;
        uniform vec3 uLightPos;
        uniform vec3 uLightCol;
        uniform vec2 uPath[${PATH_SAMPLES}];
        uniform float uPathZ0;
        uniform float uGround;
        uniform vec3 uAsphalt;
        varying vec3 vWPos;
        ${NOISE}
        float gRough = 0.8;
        float gMetal = 0.0;
        vec3 gEmis = vec3(0.0);
        vec3 gWaterN = vec3(0.0, 1.0, 0.0);`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float zg = -vWPos.z;
          float fi = clamp((zg - uPathZ0) / ${PATH_STEP_SHADER}.0, 0.0, ${PATH_SAMPLES - 1}.0 - 0.001);
          int i0 = int(fi);
          vec2 s = mix(uPath[i0], uPath[i0 + 1], fract(fi));
          float lx = vWPos.x - s.x;
          float hw = s.y;
          float px = max(fwidth(vWPos.x), 1e-3);
          float pz = max(fwidth(vWPos.z), 1e-3);
          vec2 wp = vWPos.xz;
          float n1 = vnoise(wp * 0.15);
          float n2 = vnoise(wp * 1.7);
          vec3 alb = uAsphalt * (0.86 + 0.2 * n1 + 0.1 * n2);
          gRough = 0.88;
          float dashZ = step(0.45, fract(zg / 9.0)) * (1.0 - smoothstep(0.02, 0.2, pz / 9.0));
          float lineFade = 1.0 - smoothstep(0.35, 1.4, px);
          if (uGround < 0.5) {
            // --- route : marquages, trottoirs, bitume luisant la nuit ---
            float center = (1.0 - smoothstep(0.1, 0.1 + px * 1.5, abs(abs(lx) - 0.24))) * lineFade;
            float lane = (1.0 - smoothstep(0.09, 0.09 + px * 1.5, abs(abs(lx) - hw * 0.5))) * dashZ * lineFade;
            float edgeL = (1.0 - smoothstep(0.11, 0.11 + px * 1.5, abs(abs(lx) - (hw - 3.6)))) * lineFade;
            // flèches peintes dans le sens de la marche
            float az = fract(zg / 60.0) * 60.0 - 6.0;
            float arrow = step(abs(lx - hw * 0.25 * sign(lx)), max(0.0, 1.1 - abs(az) * 0.5)) * step(abs(az), 2.2) * lineFade;
            alb = mix(alb, vec3(1.0, 0.72, 0.2), center * 0.92);
            alb = mix(alb, vec3(0.94), max(max(lane, edgeL), arrow * 0.8) * 0.9);
            float wet = uNight * smoothstep(0.35, 0.7, n1);
            gRough = mix(0.86, 0.14, wet);
            gMetal = wet * 0.25;
            float side = smoothstep(hw - 3.1, hw - 2.9, abs(lx));
            vec2 tg = abs(fract(wp / 1.5) - 0.5);
            vec3 sw = uAsphalt * 1.75 * (0.94 + 0.08 * n2) * (1.0 - step(0.47, max(tg.x, tg.y)) * 0.12);
            float curb = (1.0 - smoothstep(0.12, 0.12 + px, abs(abs(lx) - (hw - 3.0)))) * lineFade;
            alb = mix(alb, sw, side);
            alb = mix(alb, uAsphalt * 2.4, curb);
            gRough = mix(gRough, 0.8, side);
          } else if (uGround < 1.5) {
            // --- eau du port ---
            float t = uTime;
            float wx = sin(wp.x * 0.35 + t * 1.3) * 0.5 + sin(wp.x * 1.1 - wp.y * 0.4 + t * 2.1) * 0.25 + (vnoise(wp * 0.6 + t * 0.4) - 0.5) * 0.6;
            float wz = sin(wp.y * 0.28 - t * 1.1) * 0.5 + sin(wp.y * 0.9 + wp.x * 0.3 - t * 1.7) * 0.25 + (vnoise(wp * 0.6 - t * 0.3 + 9.0) - 0.5) * 0.6;
            gWaterN = normalize(vec3(-wx * 0.14, 1.0, -wz * 0.14));
            float foam = smoothstep(0.72, 0.9, vnoise(wp * 0.45 + vec2(t * 0.25, 0.0)) * (0.6 + 0.4 * n2));
            alb = mix(vec3(0.05, 0.3, 0.38), vec3(0.12, 0.5, 0.54), n1) + foam * 0.35;
            gRough = 0.06 + foam * 0.5;
            gMetal = 0.3;
          } else if (uGround < 2.5) {
            // --- sable : rides de dunes, piste damée au centre ---
            float ripple = sin(wp.x * 1.4 + vnoise(wp * 0.2) * 6.0 + wp.y * 0.3) * 0.5 + 0.5;
            alb = uAsphalt * (0.86 + 0.12 * n1 + 0.1 * ripple * (1.0 - smoothstep(0.2, 1.0, px)));
            float track = 1.0 - smoothstep(hw * 0.35, hw * 0.75, abs(lx));
            alb *= 1.0 - track * 0.12;
            float ruts = (1.0 - smoothstep(0.25, 0.4, abs(abs(lx) - 1.6))) * lineFade;
            alb *= 1.0 - ruts * 0.14;
            gRough = 1.0;
            // lumière renvoyée par les parois rouges : le sable reste chaud même à l'ombre
            gEmis += alb * vec3(0.3, 0.2, 0.13);
          } else {
            // --- dalle du tunnel : sombre, guidage lumineux ---
            vec2 tg = abs(fract(wp / 3.0) - 0.5);
            alb = uAsphalt * (0.9 + 0.2 * n2) * (1.0 - step(0.485, max(tg.x, tg.y)) * 0.3);
            gRough = 0.3;
            gMetal = 0.3;
            float edgeL = (1.0 - smoothstep(0.14, 0.14 + px * 1.5, abs(abs(lx) - (hw - 1.2)))) * lineFade;
            float mid = (1.0 - smoothstep(0.1, 0.1 + px * 1.5, abs(lx))) * dashZ * lineFade;
            float run = step(0.86, fract(zg * 0.012 - uTime * 0.9));
            gEmis += uNeonA * (edgeL * (1.4 + run * 2.5) + mid * 1.6);
          }
          vec3 lv = uLightPos - vWPos;
          gEmis += uLightCol * alb * 34.0 / (34.0 + dot(lv, lv));
          diffuseColor.rgb = alb;
        }`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = gMetal;')
      .replace(
        '#include <normal_fragment_maps>',
        '#include <normal_fragment_maps>\nif (uGround > 0.5 && uGround < 1.5) normal = normalize((viewMatrix * vec4(gWaterN, 0.0)).xyz);',
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gEmis;');
  };
  return m;
}

// ---------------------------------------------------------------------------
// Ciel : dégradé à trois tons, soleil ou lune, nuages, étoiles, relief lointain
// ---------------------------------------------------------------------------

export function createSkyMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: new Color() },
      uMid: { value: new Color() },
      uHorizon: { value: new Color() },
      uHaze: { value: new Color() },
      uSunDir: { value: new Vector3(0, 0.2, -1).normalize() },
      uSunColor: { value: new Color() },
      uClouds: { value: 0.5 },
      uStars: { value: 0 },
      uTime: ambient.uTime,
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      uniform vec3 uHaze;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uClouds;
      uniform float uStars;
      uniform float uTime;
      varying vec3 vDir;
      ${NOISE}
      void main() {
        vec3 d = normalize(vDir);
        float e = d.y;
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.22, e));
        col = mix(col, uTop, smoothstep(0.12, 0.72, e));
        float sd = max(dot(d, uSunDir), 0.0);
        // halo large, couronne, disque
        col += uSunColor * (pow(sd, 5.0) * 0.22 + pow(sd, 48.0) * 0.4);
        float disc = smoothstep(0.9987, 0.9993, sd);
        col = mix(col, uSunColor * 2.6 + 0.4, disc);
        // étoiles
        if (uStars > 0.0 && e > 0.0) {
          vec2 sp = floor(d.xz / (e + 0.3) * 140.0);
          float st = step(0.992, hash12(sp));
          col += st * (0.5 + 0.5 * sin(uTime * 2.0 + hash12(sp + 3.1) * 40.0)) * smoothstep(0.05, 0.4, e) * uStars * 1.4;
        }
        if (e > 0.0 && uClouds > 0.0) {
          vec2 cp = d.xz / (e + 0.12) * 0.9 + vec2(uTime * 0.006, uTime * 0.002);
          float n = fbm(cp);
          float m = smoothstep(0.66 - uClouds * 0.32, 0.92, n) * smoothstep(0.0, 0.16, e);
          // nuages éclairés à contre-jour près du soleil, ombrés à cœur
          vec3 lit = mix(mix(uHorizon, vec3(1.0), 0.35), uSunColor * 1.25 + uHorizon * 0.25, pow(sd, 2.0) * 0.85 + 0.12);
          vec3 cc = mix(lit, mix(uMid, uTop, 0.5) * 0.8, smoothstep(0.55, 1.0, n) * 0.55);
          col = mix(col, cc, m * 0.92);
        }
        // relief et ville lointaine en silhouettes
        float a = atan(d.x, -d.z);
        float h1 = 0.02 + 0.055 * fbm(vec2(a * 2.2, 1.7));
        float sky2 = floor(a * 46.0);
        float h2 = 0.008 + 0.05 * hash12(vec2(sky2, 3.0)) * step(0.35, hash12(vec2(sky2, 9.0)));
        vec3 far1 = mix(uHaze, uTop, 0.25) * 0.8;
        vec3 far2 = mix(uHaze, uTop, 0.4) * 0.55;
        col = mix(col, far1, step(e, h1) * 0.85);
        float tower = step(e, h2);
        col = mix(col, far2, tower * 0.9);
        col += step(0.8, hash12(vec2(sky2, floor(e * 260.0)))) * tower * uStars * vec3(1.0, 0.8, 0.5) * 0.7;
        col = mix(col, uHaze, smoothstep(0.012, -0.05, e));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------------------

/** Plafond du couloir : grille translucide, visible quand la fusée s'en approche. */
export function createCeilingMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: { ...ambient, uNear: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uNeonA;
      uniform vec3 uLightPos;
      uniform float uNear;
      uniform float fogFar;
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vec2 p = vWorld.xz;
        float aa = max(0.03, vDepth * 0.002);
        vec2 g = abs(fract(p / 6.0 - 0.5) - 0.5) * 6.0;
        float line = 1.0 - smoothstep(0.05, 0.05 + aa * 4.0, min(g.x, g.y));
        float d = length(vWorld.xz - uLightPos.xz);
        float local = exp(-d * d / 420.0);
        float a = (line * 0.75 + 0.07) * uNear * local * (1.0 - smoothstep(fogFar * 0.15, fogFar * 0.4, vDepth));
        gl_FragColor = vec4(uNeonA * 1.6, a);
      }
    `,
  });
}
