// The silver of a ring: a polished metal lit by the SAME scene as the keys and the skin, nothing painted.
//
//  - base reflectance F0 of silver (below), Schlick Fresnel through three's own LTC fit (`fresnel = F0 t2.x + (1 - F0) t2.y`)
//  - it reflects, as a GGX rectangle light (LTC, three's tables), (a) the lit keys' emitter sheets, one per lit key (every lit key: the packed slot
//    arrays the keys and the skin loop over), each sheet in its three slices with the black keys' visibility of that slice (the keys' own
//    `nfWallVis3`) and the fallboard's hidden band cut out of the rectangle, scaled by the sheet's emission lobe; (b) the lit white keys' tops,
//    three strips each, a Lambertian emitter of the light the sheet puts on it (albedo x the sheet's form factor at the strip, the skin's own
//    bounce model), reflected as rectangles; (c) the room as a uniform environment: the scene's ambient light x the keys' room scalars
//    (`keySceneK.x`, exposure, tint), split-sum with three's DFG fit, plus the scene's directional light through three's own direct GGX x `keySceneK.y`
//  - occlusion: the hands' AO map (the skin's `nfAo`) as a specular occlusion on every term, the overhead light's hand shadow on the room lamp
//  - colour pipeline: a MeshStandardMaterial patched at `opaque_fragment`, so three's tone mapping / colour space and the camera look
//    (`patchFilmGrain`) apply as for the hands; Bloom on / off match for the same reason
import * as THREE from 'three'
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js'
import { flashLights } from '../../keyboard/flashLights'
import { FIT_LIGHT_GLSL, FLASHSRC_FIT, SL, fitUniforms } from '../../keyboard/keyAreaLight'
import { SLOT_GLSL_SKIN, slotU } from '../../keyboard/slotUniforms'
import { BLACK_KEY_BOUNDS, BLACK_KEY_COUNT, BLACK_ROOM } from '../../keyboard/whiteKeyShader'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y, WHITE_KEY_LENGTH, WHITE_KEY_WIDTH } from '../../keyboard/layout'
import { MODEL_BLACK_TOP_Z } from '../../keyboard/modelLayout'
import { patchFilmGrain } from '../../scene/cameraLook'
import { REAL, SKIN_CONTACT, contactUniforms, keyGrade, keySceneK } from '../../scene/contactShading'
import { skinTune } from '../skinReal'
import { ringState } from './state'

/**
 * Normal-incidence reflectance of silver, linear RGB. Filament's table of metals ("Filament", Romain Guy / Mathias Agopian, section
 * "Specular color", Table "f0 for common metals", google.github.io/filament/Filament.md.html, opened for this): silver 0.97, 0.96, 0.91.
 * Cross-check with Johnson & Christy's measured Ag optical constants (Phys. Rev. B 6, 4370, 1972, via refractiveindex.info's data file
 * Ag/nk/Johnson.yml): R = ((n-1)^2 + k^2) / ((n+1)^2 + k^2) is 0.968 at 413 nm, 0.980 at 451 nm, 0.983 at 549 nm, 0.987 at 617 nm, 0.991 at 660 nm,
 * i.e. a 0.97-0.99 metal across the visible; the table's blue is lower because the colour-matching function's blue lobe also reaches the
 * metal's UV edge (320 nm). The table's numbers are used.
 */
export const SILVER_F0 = new THREE.Color(0.97, 0.96, 0.91)

/** the sheet's slices, shares of its height (keyAreaLight.ts `SL`: nfWallVis3's three slices are these) */
const SLICES = SL
const f = (n: number) => n.toFixed(5)

let ltc: { a: THREE.Texture; b: THREE.Texture } | null = null
/** three's LTC tables (the rect-area-light fit), float or half-float to match what the context can filter. */
function ltcTables(gl: THREE.WebGLRenderer) {
  if (!ltc) {
    RectAreaLightUniformsLib.init()
    const lib = THREE.UniformsLib as unknown as Record<string, THREE.Texture>
    const full = gl.extensions.has('OES_texture_float_linear')
    ltc = full ? { a: lib.LTC_FLOAT_1, b: lib.LTC_FLOAT_2 } : { a: lib.LTC_HALF_1, b: lib.LTC_HALF_2 }
  }
  return ltc
}

/** x: the emitters' scale (flash strength x boost: what the skin multiplies the sheet's radiance by), y: the key tops' albedo, z / w: roughness and its variation */
const ringP = { value: new THREE.Vector4(0, 0.9, 0.2, 0.06) }
const ringLamp = { value: 1 }
const ringDbg = { value: 0 }
const ringF0 = { value: new THREE.Vector3(SILVER_F0.r, SILVER_F0.g, SILVER_F0.b) }

const realPath = () => REAL && FLASHSRC_FIT
/** A white key top's albedo (the keys' own), the skin's mean albedo (linear RGB, luminance 0.334: the skin map's median 0.34, NIST human-skin set median 0.375), and how far toward the reflected direction the hand can be in the way (wu: neighbouring fingers and the palm are within ~3 cm) */
const KEY_ALBEDO = '0.9'
const SKIN_ALBEDO = '0.44, 0.31, 0.26'
const HAND_REACH = '0.3'
/** tan of the room lamp's angular radius: the key shadows' source (ContactPasses.tsx `KEY_SOURCE_TAN`) */
const KEY_SOURCE_TAN = 0.55

const commonReal = () => /* glsl */ `
varying vec3 vRingW;
varying vec3 vRingL;
uniform sampler2D nfLtc1;
uniform sampler2D nfLtc2;
uniform vec3 uRingF0;
uniform vec4 uRingP;
uniform float uRingLamp;
uniform float uRingDbg;
uniform vec2 uKeySceneK;
uniform vec4 uKeyGrade;
${SKIN_CONTACT.common}
#define BLACK_KEY_COUNT ${BLACK_KEY_COUNT}
uniform vec4 uBlackBounds[BLACK_KEY_COUNT];
${SLOT_GLSL_SKIN}
${FIT_LIGHT_GLSL}
`

const COMMON_SIMPLE = /* glsl */ `
varying vec3 vRingW;
varying vec3 vRingL;
uniform vec3 uRingF0;
uniform vec4 uRingP;
uniform float uRingLamp;
`

// after three's physical lighting chunk: LTC_Uv / LTC_Evaluate / DFGApprox exist from here on
const FUNCS = /* glsl */ `
float nfRingH(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float nfRingN(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(nfRingH(i), nfRingH(i + vec3(1, 0, 0)), f.x), mix(nfRingH(i + vec3(0, 1, 0)), nfRingH(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(nfRingH(i + vec3(0, 0, 1)), nfRingH(i + vec3(1, 0, 1)), f.x), mix(nfRingH(i + vec3(0, 1, 1)), nfRingH(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
// one rectangle (centre c, half vectors hw / hh; three's corner order, the light shines along -(hw x hh)): its GGX reflection share at P
float nfRingRect(vec3 N, vec3 V, vec3 P, mat3 mInv, vec3 c, vec3 hw, vec3 hh) {
  vec3 rc[4];
  rc[0] = c + hw - hh; rc[1] = c - hw - hh; rc[2] = c - hw + hh; rc[3] = c + hw + hh;
  return LTC_Evaluate(N, V, P, mInv, rc).x;
}
`

const FUNCS_REAL = /* glsl */ `
// the hands' occlusion of the direction a ring point mirrors: the same march as the skin's (nfHandVis: the segment from p to s through the hand depth map read as a
// height field, an occluder only where it lies outside p's tangent plane), but with FIXED taps: the band is a few pixels wide, so the per-pixel dither the skin
// uses would show as streaks along it
float nfRingHandVis(vec3 p, vec3 n, vec3 s) {
  if (uNfShadowP.x <= 0.0) return 1.0;
  float range = uNfShadowP.z;
  float occ = 0.0;
  vec3 sc0 = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  vec3 sc1 = (uNfShadowMat * vec4(s, 1.0)).xyz * 0.5 + 0.5;
  for (int k = 0; k < 12; k++) {
    float tk = (float(k) + 0.5) / 12.0;
    vec3 q = mix(p, s, tk);
    vec3 sc = mix(sc0, sc1, tk);
    if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
    float zb = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r;
    vec3 O = q + uNfLightDir * (sc.z - zb) * range;
    float outside = smoothstep(0.004, 0.03, dot(O - p, n));
    occ += smoothstep(zb + 0.01 / range, zb + 0.07 / range, sc.z) * step(zb, 0.999) * outside;
  }
  return 1.0 - clamp(occ * 0.16, 0.0, 1.0);
}
// the mirrored direction is a lobe, not a ray: four rays on a cone around it (half angle ~ 0.3 rad, wider than the polish's own lobe so the map's texel steps average out)
float nfRingCone(vec3 p, vec3 n, vec3 d, float reach) {
  vec3 t1 = normalize(cross(d, abs(d.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
  vec3 t2 = cross(d, t1);
  float v = 0.0;
  v += nfRingHandVis(p, n, p + normalize(d + 0.3 * (t1 + t2)) * reach);
  v += nfRingHandVis(p, n, p + normalize(d + 0.3 * (t1 - t2)) * reach);
  v += nfRingHandVis(p, n, p + normalize(d - 0.3 * (t1 + t2)) * reach);
  v += nfRingHandVis(p, n, p + normalize(d - 0.3 * (t1 - t2)) * reach);
  return 0.25 * v;
}

// What a reflected ray from p along d (unit) meets, as radiance. Down: the keyboard's top plane, traced analytically (the layout is known): a white top
// (the room's ambient and the lamp's diffuse on it: Lw), the slot between two whites (deep, near black), a black key (dark, glossy: it reflects only
// the dim room), the case behind and the front below the keys. Up or sideways: the underside of the case's board where it overhangs the keys, else the dim room.
vec3 nfRingEnv(vec3 p, vec3 d, vec3 Lw, vec3 Lroom) {
  if (d.z > -0.02) {
    if (uCase.x > 0.5 && d.z > 0.001 && p.z < uCase.y) {
      float tb = (uCase.y - p.z) / d.z;
      float yb = p.y + d.y * tb;
      if (yb > uCase.z && yb < nfWallY()) return Lw * 0.04;
    }
    return Lroom;
  }
  float t = max(-p.z / d.z, 0.0);
  vec3 q = p + d * t;
  if (q.y < ${f(KEYBOARD_Y)}) return Lw * 0.04;
  if (q.y > ${f(NOTE_HIT_Y)}) return Lw * 0.04;
  float kx = (q.x - ${f(KEYBOARD_LAYOUT.keys[0].x)}) / ${f(WHITE_KEY_WIDTH)} + 0.5;
  if (kx < 0.0 || kx > ${KEYBOARD_LAYOUT.whiteCount}.0) return Lroom;
  float fx = fract(kx);
  float gap = 1.0 - smoothstep(0.0, 0.05, min(fx, 1.0 - fx)); // the slot between two white keys, ~1 mm of 23.5
  float qb = ${f(MODEL_BLACK_TOP_Z)};
  vec3 qh = p + d * max((qb - p.z) / d.z, 0.0); // the black keys' top is a little higher than the white ones'
  for (int i = 0; i < BLACK_KEY_COUNT; i++) {
    vec4 b = uBlackBounds[i];
    if (qh.x > b.x && qh.x < b.y && qh.y > b.z + ${f(KEYBOARD_Y)} && qh.y < b.w + ${f(KEYBOARD_Y)}) return Lw * 0.03 + Lroom * 0.04;
  }
  return Lw * ${KEY_ALBEDO} * (1.0 - 0.95 * gap);
}
// the environment as seen along a lobe: the centre ray and eight around it (fixed taps, no per-pixel noise: the band is a few pixels wide), the cone as wide
// as the larger of the polish and what one pixel spans (so a stripe pattern finer than a pixel averages instead of aliasing)
vec3 nfRingEnvLobe(vec3 p, vec3 d, float spread, vec3 Lw, vec3 Lroom) {
  vec3 t1 = normalize(cross(d, abs(d.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
  vec3 t2 = cross(d, t1);
  vec3 a = nfRingEnv(p, d, Lw, Lroom) * 2.0;
  a += nfRingEnv(p, normalize(d + spread * t1), Lw, Lroom);
  a += nfRingEnv(p, normalize(d - spread * t1), Lw, Lroom);
  a += nfRingEnv(p, normalize(d + spread * t2), Lw, Lroom);
  a += nfRingEnv(p, normalize(d - spread * t2), Lw, Lroom);
  a += nfRingEnv(p, normalize(d + 0.7 * spread * (t1 + t2)), Lw, Lroom);
  a += nfRingEnv(p, normalize(d + 0.7 * spread * (t1 - t2)), Lw, Lroom);
  a += nfRingEnv(p, normalize(d - 0.7 * spread * (t1 + t2)), Lw, Lroom);
  a += nfRingEnv(p, normalize(d - 0.7 * spread * (t1 - t2)), Lw, Lroom);
  return a / 10.0;
}
// the sheet of the key at x between heights za and zb (it faces -y, toward the player), without the fallboard's hidden band b
float nfRingSheet(vec3 N, vec3 V, vec3 P, mat3 mInv, float x, float y0, float za, float zb, vec2 b) {
  float r = 0.0;
  float za1 = za, zb1 = zb, za2 = za, zb2 = zb;
  if (b.y > b.x) { zb1 = min(zb, b.x); za2 = max(za, b.y); } else { zb2 = za2; }
  if (zb1 - za1 > 1e-5) r += nfRingRect(N, V, P, mInv, vec3(x, y0, 0.5 * (za1 + zb1)), vec3(0.0, 0.0, 0.5 * (zb1 - za1)), vec3(uWall.z, 0.0, 0.0));
  if (zb2 - za2 > 1e-5) r += nfRingRect(N, V, P, mInv, vec3(x, y0, 0.5 * (za2 + zb2)), vec3(0.0, 0.0, 0.5 * (zb2 - za2)), vec3(uWall.z, 0.0, 0.0));
  return r;
}
`

const BLOCK_SIMPLE = /* glsl */ `
{
  vec3 nW = normalize(inverseTransformDirection(normal, viewMatrix));
  vec3 vW = normalize(cameraPosition - vRingW);
  float rgh = clamp(uRingP.z + uRingP.w * (2.0 * nfRingN(vRingL * 60.0) - 1.0), 0.05, 1.0);
  vec2 dfg = DFGApprox(nW, vW, rgh);
  vec3 Lenv = irradiance * RECIPROCAL_PI;
  outgoingLight = Lenv * (uRingF0 * dfg.x + dfg.y) + reflectedLight.directSpecular * uRingLamp;
}
`

const BLOCK_REAL = /* glsl */ `
{
  vec3 nW = normalize(inverseTransformDirection(normal, viewMatrix));
  vec3 vW = normalize(cameraPosition - vRingW);
  float noV = clamp(dot(nW, vW), 0.001, 1.0);
  float rgh = clamp(uRingP.z + uRingP.w * (2.0 * nfRingN(vRingL * 60.0) - 1.0), 0.05, 1.0);
  vec2 ltcUv = LTC_Uv(nW, vW, rgh);
  vec4 t1 = textureLod(nfLtc1, ltcUv, 0.0), t2 = textureLod(nfLtc2, ltcUv, 0.0);
  mat3 mInv = mat3(vec3(t1.x, 0.0, t1.y), vec3(0.0, 1.0, 0.0), vec3(t1.z, 0.0, t1.w));
  vec3 fres = uRingF0 * t2.x + (vec3(1.0) - uRingF0) * t2.y;
  // the hands' AO map as a specular occlusion (Lagarde), for the sheets' light below: a ring on a finger's shaded side stays as dark as the skin there
  float aoR = mix(1.0, nfAo(vNfClip, 1.0), uNfAoP.x);
  float so = clamp(pow(noV + aoR, exp2(-16.0 * rgh - 1.0)) - 1.0 + aoR, 0.0, 1.0);
  float contact = nfContact(vRingW, nW, 0.0);
  // the room, as the SURROUNDINGS the band mirrors (a mirror shows one direction, not the hemisphere's average):
  //  - open above the keys: the dim room the black keys' plastic mirrors (BLACK_ROOM x blackRoom, neutral), not the white keys' diffuse level
  //  - toward the keys: a white key's radiance in the room's ambient (albedo 0.9 x the white-surface level the keys and the skin share)
  //  - where the hand is in the way (neighbouring fingers, the palm: a march through the hand depth map toward the reflected direction):
  //    the hand's own radiance (skin albedo x the same room level), not the room
  vec3 roomTint = uFit4.rgb * uKeyGrade.x;
  vec2 dfg = DFGApprox(nW, vW, rgh);
  vec3 Lw = irradiance * RECIPROCAL_PI * uKeySceneK.x * roomTint;
  vec3 rD = reflect(-vW, nW);
  rD = normalize(mix(nW, rD, (1.0 - rgh) * (sqrt(1.0 - rgh) + rgh)));
  // the lamp's diffuse light on a white top adds to the room's ambient there (the keys' own: E cos / pi x the same scalars)
  vec3 lampE = vec3(0.0);
  #if NUM_DIR_LIGHTS > 0
  lampE = directionalLights[0].color;
  #endif
  vec3 Ld = normalize(uNfLightDir);
  vec3 LwTop = Lw + lampE * uKeySceneK.y * roomTint * (max(Ld.z, 0.0) * RECIPROCAL_PI);
  vec3 Lroom = vec3(${BLACK_ROOM.toFixed(4)}) * uRoom.w;
  float spread = clamp(max(length(fwidth(rD)) * 1.5, 0.1), 0.1, 0.5);
  vec3 Lbg = nfRingEnvLobe(vRingW, rD, spread, LwTop, Lroom);
  float visH = nfRingCone(vRingW, nW, rD, ${HAND_REACH});
  vec3 Lr = Lbg * visH + Lw * vec3(${SKIN_ALBEDO}) * (1.0 - visH);
  vec3 room = Lr * (uRingF0 * dfg.x + dfg.y);
  // the room's lamp as the broad source the keys' own shadows assume (a disc of tan ${KEY_SOURCE_TAN}, an area-equal square here): radiance = its illuminance / its solid angle
  {
    float ah = ${KEY_SOURCE_TAN} * 0.886227;
    float omega = 4.0 * atan(ah * ah / sqrt(1.0 + 2.0 * ah * ah));
    vec3 u = normalize(cross(vec3(0.0, 0.0, 1.0), Ld));
    vec3 w = cross(Ld, u);
    float ff = nfRingRect(nW, vW, vRingW, mInv, vRingW + Ld, u * ah, w * ah);
    room += lampE * (uKeySceneK.y * uRingLamp) * roomTint * (ff / omega) * fres * contact * so;
  }
  // the lit keys
  vec3 emit = vec3(0.0);
  if (uRingP.x > 0.001 && uLightN > 0) {
    float y0 = nfWallY();
    float H = uWall.y;
    float zs[4] = float[4](${SLICES.map(f).join(', ')});
    float reach = uCull.x * 1.4 + 0.1;
    nfWallPre(vRingW, nW);
    vec2 band = nfCaseBand(vRingW);
    // the key tops' form factors from the sheet (the same for every key: a strip's centre sits right in front of its own sheet)
    float ffv[3];
    for (int i = 0; i < 3; i++) {
      vec3 kc = vec3(0.0, ${f(NOTE_HIT_Y)} - (float(i) + 0.5) * ${f(WHITE_KEY_LENGTH / 3)}, 0.0);
      ffv[i] = max(nfSheetVis(kc, 0.0, y0, uWallB, uWallB + H, nfCaseBand(kc)).z, 0.0) * uRingP.y;
    }
    for (int fi = 0; fi < NF_LN; fi++) {
      float fInt = NF_LH(fi);
      if (fInt < 0.005) continue;
      vec2 Lk = NF_LXY(fi) + vec2(uShadow.w, 0.0);
      if (abs(Lk.x - vRingW.x) > reach) continue;
      vec3 cF = NF_LC(fi) * fInt;
      if (vRingW.y < y0 - 0.002) {
        float lobe = (uShadow.z > 0.001 ? nfLobe(vRingW.x - Lk.x, y0 - vRingW.y) : 1.0) * nfEmitV(vRingW - vec3(Lk.x, 0.0, 0.0), uWallB + 0.5 * H)
                   * (1.0 - smoothstep(uCull.x, uCull.x * 1.4, abs(vRingW.x - Lk.x)));
        if (lobe > 1e-4) {
          vec3 vis3 = nfWallVis3(Lk.x);
          float sh = 0.0;
          for (int k = 0; k < 3; k++) sh += vis3[k] * nfRingSheet(nW, vW, vRingW, mInv, Lk.x, y0, uWallB + H * zs[k], uWallB + H * zs[k + 1], band);
          emit += cF * (sh * lobe);
        }
      }
      // the key's top (white keys only): three strips, each a Lambertian emitter of the light the sheet puts on it
      float pc = uLightA[fi].z;
      bool black = abs(pc - 1.0) < 0.5 || abs(pc - 3.0) < 0.5 || abs(pc - 6.0) < 0.5 || abs(pc - 8.0) < 0.5 || abs(pc - 10.0) < 0.5;
      if (!black && vRingW.z > 0.0) {
        for (int i = 0; i < 3; i++) {
          float yc = ${f(NOTE_HIT_Y)} - (float(i) + 0.5) * ${f(WHITE_KEY_LENGTH / 3)};
          emit += cF * (ffv[i] * nfRingRect(nW, vW, vRingW, mInv, vec3(Lk.x, yc, 0.0), vec3(0.0, ${f(WHITE_KEY_LENGTH / 6)}, 0.0), vec3(0.1175, 0.0, 0.0)));
        }
      }
    }
  }
  // (the sheets' radiance and the strength are what the skin multiplies its emitter terms by)
  vec3 lit = emit * (uWall.w * uRingP.x) * fres * so;
  outgoingLight = room + lit;
  if (uRingDbg > 0.5) outgoingLight = uRingDbg < 1.5 ? vec3(1.0, 0.0, 0.0) : nW * 0.5 + 0.5;
}
`

export type RingMaterial = THREE.MeshStandardMaterial

export function createRingMaterial(gl: THREE.WebGLRenderer): RingMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: SILVER_F0, metalness: 1, roughness: 0.35, side: THREE.FrontSide })
  const tables = realPath() ? ltcTables(gl) : null
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uRingF0 = ringF0
    sh.uniforms.uRingP = ringP
    sh.uniforms.uRingLamp = ringLamp
    sh.uniforms.uRingDbg = ringDbg
    if (realPath() && tables) {
      Object.assign(sh.uniforms, fitUniforms, contactUniforms, slotU)
      sh.uniforms.nfLtc1 = { value: tables.a }
      sh.uniforms.nfLtc2 = { value: tables.b }
      sh.uniforms.uBlackBounds = { value: BLACK_KEY_BOUNDS }
      sh.uniforms.uKeySceneK = keySceneK
      sh.uniforms.uKeyGrade = keyGrade
    }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vRingW;\nvarying vec3 vRingL;${realPath() ? '\nvarying vec4 vNfClip;' : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\nvRingW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvRingL = position;\n${realPath() ? SKIN_CONTACT.vertex : ''}`)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${realPath() ? commonReal() : COMMON_SIMPLE}`)
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${FUNCS}${realPath() ? FUNCS_REAL : ''}`)
      .replace('#include <opaque_fragment>', `${realPath() ? BLOCK_REAL : BLOCK_SIMPLE}\n#include <opaque_fragment>`)
  }
  mat.customProgramCacheKey = () => (realPath() ? 'nf-ring-real' : 'nf-ring-simple')
  patchFilmGrain(mat)
  return mat
}

/** Per draw: the strength the skin's emitter terms use, the key tops' albedo (the skin's bounce strength x its 0.9), the polish. */
export function refreshRingUniforms(): void {
  ringP.value.set(flashLights.strength * flashLights.boost * ringState.keyLight, 0.9 * (skinTune.uSkinDbg2.value.x as number), ringState.roughness, ringState.roughnessVar)
  ringLamp.value = ringState.roomLamp
  ringDbg.value = ringState.debug
}
