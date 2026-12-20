import { LEAN } from '../../scene/contactShading'
import { WHITE_KEY_WIDTH } from '../../keyboard/layout'
import { REAL, SKIN_RAYS_MAX, WK_X0 } from './consts'

export const REAL_COMMON = /* glsl */ `
uniform vec4 uSkinDbg;
uniform vec4 uSkinDbg2;
uniform vec4 uSkinDbg3;
${LEAN ? 'const float uSkinView = 0.0;' : 'uniform float uSkinView;'}
${LEAN ? 'const vec4 uSkinOnly = vec4(-999.0, 0.0, 0.0, 0.0);' : 'uniform vec4 uSkinOnly;'}
vec3 nfRamp(float t) { t = clamp(t, 0.0, 1.0) * 6.0; vec3 a = vec3(0.0), b = vec3(0.1, 0.0, 0.5); if (t > 5.0) { a = vec3(1.0, 0.2, 0.0); b = vec3(1.0); t -= 5.0; } else if (t > 4.0) { a = vec3(1.0, 0.9, 0.0); b = vec3(1.0, 0.2, 0.0); t -= 4.0; } else if (t > 3.0) { a = vec3(0.2, 0.85, 0.3); b = vec3(1.0, 0.9, 0.0); t -= 3.0; } else if (t > 2.0) { a = vec3(0.0, 0.6, 0.9); b = vec3(0.2, 0.85, 0.3); t -= 2.0; } else if (t > 1.0) { a = b; b = vec3(0.0, 0.6, 0.9); t -= 1.0; } return mix(a, b, t); }
uniform vec4 uSkinMapQ;
uniform vec4 uSkinSw;
uniform vec4 uSkinCav;
uniform vec4 uSkinQ2;
uniform vec4 uSkinSss;
uniform vec4 uSkinQ3;
uniform vec4 uSkinSlab;
uniform vec4 uSkinSlab2;
uniform vec4 uSkinTerm;
uniform vec4 uSkinTr;
uniform vec4 uSkinTrSp;
uniform vec4 uSkinTrY;
${LEAN ? 'const float uSkinMarch = 1.0;' : 'uniform float uSkinMarch;'}
uniform float uSkinTaps;
uniform float uSkinTapsS;
uniform float uSkinTapsC;
uniform float uSkinTapsL;
uniform float uSkinRays;
uniform float uSkinFast;
uniform vec4 uSkinApprox;
uniform vec3 uSkinFF;
uniform vec3 uSkinApx;
uniform vec3 uSkinTrA;
#ifdef NF_SSS
layout(location = 1) out highp vec4 nfOut1;
uniform float uSssMode;
uniform sampler2D uSssE;
uniform sampler2D uSssO;
uniform float uSssHalf;
uniform float uSssSkipFull;
uniform vec2 uSssSize;
uniform float uSssDiv;
uniform float uSssRing;
uniform sampler2D uSssE2;
uniform sampler2D uSssO2;
// the silhouette ring's own pass: 1 = light with the cheap, sharp terms only (what the marches take away is read from the half-size prepass as shares)
uniform float uSssCheap;
// size and step (full-size pixels per texel) of the target the cheap pass reads the marches' shares from
uniform vec2 uSssRSize;
uniform float uSssRDiv;
uniform sampler2D uSssR1;
uniform sampler2D uSssR2;
layout(location = 2) out highp vec4 nfOut2;
layout(location = 3) out highp vec4 nfOut3;
#else
const float uSssSkipFull = 0.0;
const float uSssCheap = 0.0;
#endif
${LEAN ? 'const float uSkinSoft = 1.0;' : 'uniform float uSkinSoft;'}
${LEAN ? 'const float uSkinLat = 0.0;' : 'uniform float uSkinLat;'}
${LEAN ? 'const vec4 uSkinSkip = vec4(0.0);' : 'uniform vec4 uSkinSkip;'}
uniform vec4 uSkinSh;
// this hand's range along the keyboard (min / max x of its bones, wu): a slot whose reach cannot touch it is skipped by a uniform branch
uniform vec2 uHandX;
// thickness (wu) of the hand along the overhead light's axis at p: the back faces' depth minus the front faces' (both seen from the light camera)
float nfSkinThick(vec3 p) {
  vec3 sc = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || uNfShadowP.x <= 0.0) return 0.0;
  float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r, zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
  if (zf > 0.999 || zb > 0.999) return 0.0;
  return max(zb - zf, 0.0) * uNfShadowP.z;
}
// Skin below the key tops' plane (a finger that presses a key sinks into its slot): the neighbouring white keys' bodies are its walls. A ray from p to
// the source s leaves the slot only if it crosses the key-top plane within the slot's own width; otherwise it ends in a neighbour key.
float nfSlotOpen(vec3 p, vec3 s) {
  if (p.z >= -0.002 || uSkinOnly.z > 0.5) return 1.0;
  if (s.z <= p.z + 1e-3) return 0.0;
  float xc = ${WK_X0.toFixed(5)} + floor((p.x - ${WK_X0.toFixed(5)}) / ${WHITE_KEY_WIDTH.toFixed(4)} + 0.5) * ${WHITE_KEY_WIDTH.toFixed(4)};
  float xe = p.x + (0.0 - p.z) / (s.z - p.z) * (s.x - p.x);
  return smoothstep(-0.008, 0.008, 0.1135 - abs(xe - xc));
}
// the share of the sky the slot leaves open to a point sunk into it (the opening's width against its depth)
// the length (wu) of tissue the straight path from p toward the light passes through within its first centimetre: the hand's front / back depth
// maps from the overhead light read as a slab, the path marched through it (a surface facing the light has none: it is lit directly)
float nfSkinChord(vec3 p, vec3 dir) {
  if (uNfShadowP.x <= 0.0) return 0.0;
  float range = uNfShadowP.z;
  float j = nfStrat();
  const float LEN = 0.10;
  vec3 sc0 = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  vec3 sc1 = (uNfShadowMat * vec4(p + dir * LEN, 1.0)).xyz * 0.5 + 0.5;
  float len = 0.0;
  float nC = uSkinTapsC;
  for (int k = 0; k < 48; k++) {
    if (float(k) >= nC) break;
    vec3 sc = mix(sc0, sc1, (float(k) + j) / nC);
    if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
    float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r, zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
    if (zf > 0.999) continue;
    zb = zb > 0.999 ? zf + uSkinSlab.z / range : max(zb, zf + uSkinSlab.z / range); // a texel with no back face, or a back face no deeper than the front (a steep side wall): a thin slab, not a hole
    float e = 0.004 / range;
    len += smoothstep(zf - e, zf + e, sc.z) * (1.0 - smoothstep(zb - e, zb + e, sc.z)) * (LEN / nC);
  }
  return len;
}
// transmittance of a chord of L mm: Beer-Lambert per colour times the entry cosine (the light enters the lit side of the tissue at the angle that side faces
// it: for a convex part a chord L long enters at cos = L / diameter, so a sliver at the edge takes in little light)
vec3 nfSkinTrT(float L) {
  float ent = uSkinTrY.x > 0.0 ? clamp(L / uSkinTrY.x, 0.0, 1.0) * uSkinTrY.y : smoothstep(0.3, 1.5, L);
  return exp(-uSkinTr.yzw * L) * ent;
}
// The same chord from ONE read of the hands' depth difference (front / back depth maps, the column through a point inside the body): the body's thickness along the
// overhead axis there, times the cosine between the surface normal and the way to the sheet (a round part's chord from a surface point is its diameter x that cosine).
// Replaces the marched chord (7 taps x 2 fetches) by 2 fetches.
float nfSkinChordApx(vec3 p, vec3 n, float nd) {
  if (uNfShadowP.x <= 0.0) return 0.0;
  float range = uNfShadowP.z;
  vec3 sc = (uNfShadowMat * vec4(p - n * uSkinTrA.x, 1.0)).xyz * 0.5 + 0.5;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) return 0.0;
  float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r, zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
  if (zf > 0.999) return 0.0;
  zb = zb > 0.999 ? zf + uSkinSlab.z / range : max(zb, zf + uSkinSlab.z / range);
  return min((zb - zf) * range * nd * uSkinTrA.y, uSkinTrA.z);
}
// the tissue (wu) on the rest of the way to the source, past the chord's first centimetre (other fingers in the path): the same slab march, from there out to
// at most 40 cm, with the taps spread over that span
float nfSkinFarLen(vec3 p, vec3 dir, float D) {
  if (uNfShadowP.x <= 0.0) return 0.0;
  float range = uNfShadowP.z;
  float j = nfStrat();
  float d1 = min(D, 0.40), d0 = 0.10;
  if (d1 <= d0) return 0.0;
  vec3 sc0 = (uNfShadowMat * vec4(p + dir * d0, 1.0)).xyz * 0.5 + 0.5;
  vec3 sc1 = (uNfShadowMat * vec4(p + dir * d1, 1.0)).xyz * 0.5 + 0.5;
  float nF = 12.0, e = 0.004 / range, len = 0.0, seg = (d1 - d0) / nF;
  for (int k = 0; k < 12; k++) {
    vec3 sc = mix(sc0, sc1, (float(k) + j) / nF);
    if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
    float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r, zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
    if (zf > 0.999) continue;
    zb = zb > 0.999 ? zf + uSkinSlab.z / range : max(zb, zf + uSkinSlab.z / range); // a texel with no back face, or a back face no deeper than the front (a steep side wall): a thin slab, not a hole
    len += smoothstep(zf - e, zf + e, sc.z) * (1.0 - smoothstep(zb - e, zb + e, sc.z)) * seg;
  }
  return len;
}
// Visibility of the point p (already lifted off the surface) to the target s past the hand's own tissue: the path is marched through the hand's
// front / back depth maps (a slab seen from the overhead light), any tissue on it blocks (a finger lower than p counts; a point whose surface turns
// away from s is inside its own body along the path and sees nothing). The slab is entered only past a margin below the front surface, so a path
// skimming a surface is not taken for one inside it.
float nfSkinSlabLen(vec3 p, vec3 s) {
  if (uNfShadowP.x <= 0.0) return 0.0;
  float range = uNfShadowP.z;
  float j = nfStrat();
  vec3 sc0 = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  vec3 sc1 = (uNfShadowMat * vec4(s, 1.0)).xyz * 0.5 + 0.5;
  float nT = uSkinTaps;
  float seg = length(s - p) / nT, len = 0.0;
  float e = 0.004 / range, m = 0.007 / range;
  for (int k = 0; k < 96; k++) {
    if (float(k) >= nT) break;
    vec3 sc = mix(sc0, sc1, (float(k) + 0.2 + 0.6 * j) / nT);
    if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
    float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r, zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
    if (zf > 0.999) continue;
    zb = zb > 0.999 ? zf + uSkinSlab.z / range : max(zb, zf + uSkinSlab.z / range); // a texel with no back face, or a back face no deeper than the front (a steep side wall): a thin slab, not a hole
    len += smoothstep(zf + m - e, zf + m + e, sc.z) * (1.0 - smoothstep(zb - e, zb + e, sc.z)) * seg;
  }
  return len;
}
// The same with the sheet's real width: a blocker at the fraction t of the way to the source hides only the part of the source its shadow cone
// (width halfW x t at that tap, the PCSS ratio) overlaps, so the path is marched at three lateral offsets across the cone (-1, 0, +1 x 0.6 halfW,
// the same rays as uSkinLat), all taps of the three slices reading the depth maps together. The three rays' tissue lengths give a visibility each;
// the share of the source that sees the point is their mean (a finger beside the path hides a part of it instead of switching it).
// one ray of the three-slice march at one tap: the tissue length it adds toward each slice (the tap's fetches, the slab test)
vec3 nfSlabRay(vec3 sc, vec3 z, vec3 seg, float mK, float eK, float e, float range) {
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) return vec3(0.0);
  float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r;
  if (zf > 0.999) return vec3(0.0);
  float zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
  zb = zb > 0.999 ? zf + uSkinSlab.z / range : max(zb, zf + uSkinSlab.z / range);
  return (smoothstep(vec3(zf + mK - eK), vec3(zf + mK + eK), z) * (uSkinSkip.w > 0.5 ? vec3(1.0) : 1.0 - smoothstep(vec3(zb - e * uSkinSlab2.x), vec3(zb + e * uSkinSlab2.x), z))) * seg;
}
vec3 nfSkinSlabVisW(vec3 p, vec3 sA, vec3 sB, vec3 sC, float halfW) {
  if (uNfShadowP.x <= 0.0) return vec3(1.0);
  float range = uNfShadowP.z;
  // Tap phases. A tap is ~1 cm of path and a ray is blocked by a few mm of tissue, so whether a ray is blocked is decided by whether one tap lands in the thin
  // slab a finger's edge makes. A per-pixel jitter of the taps turned that into a pixel-to-pixel dither (a zippered edge and dark dots along a finger's shadow
  // edge, a 2 x 2 checker). The phase is instead fixed per RAY (the ray index's share of the tap spacing, the same for every pixel), so a pixel's neighbours
  // read the path alike and the rays together sample it nR times as densely as one ray: the edge is a clean curve, the share of the source that sees the point
  // steps by 1 / nR across it.
  vec3 sc0 = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  vec3 scA = (uNfShadowMat * vec4(sA, 1.0)).xyz * 0.5 + 0.5;
  vec3 scB = (uNfShadowMat * vec4(sB, 1.0)).xyz * 0.5 + 0.5;
  vec3 scC = (uNfShadowMat * vec4(sC, 1.0)).xyz * 0.5 + 0.5;
  vec3 lat = (uNfShadowMat * vec4(0.6 * halfW, 0.0, 0.0, 0.0)).xyz * 0.5;
  float nT = uSkinTapsL;
  // the rays across the cone: 3 (-1, 0, +1) while playing; an export uses more (uSkinRays), so the share of the source that sees the point has
  // more than four levels along a shadow edge (three binary rays drew it as a staircase)
  float nR = uSkinRays;
  float e = 0.004 / range, m = 0.007 * uSkinSlab.y / range;
  if (uSkinFast > 0.5 && nR < 3.5 && nR > 0.5 && uSkinSlab.x == 1.0) {
    // the live case (3 rays, even tap spacing) without the array and the generic loops: the same sums, unrolled
    vec3 l0 = vec3(0.0), l1 = vec3(0.0), l2 = vec3(0.0);
    vec3 segL = vec3(length(sA - p), length(sB - p), length(sC - p));
    vec3 segU = segL / nT;
    float sz = uSkinSlab2.y / range;
    // each ray reads the path at its own phase, the ray index's share of the tap spacing (the same for every pixel, see the note at the top of the function)
    float jA = 0.5;
    float jB = fract(0.5 + (nR < 1.5 ? 0.0 : (nR < 2.5 ? 0.5 : 1.0 / 3.0)));
    float jC = fract(0.5 + (nR < 1.5 ? 0.0 : (nR < 2.5 ? 0.5 : 2.0 / 3.0)));
    for (int k = 0; k < 48; k++) {
      if (float(k) >= nT) break;
      // 3 rays = (-1, 0, +1); 2 = (-1, +1); 1 = the centre (the perf knob's lower values take the same unrolled path, with the missing rays skipped)
      if (nR > 1.5) {
        float t = (float(k) + 0.2 + 0.6 * jA) / nT;
        vec3 base = mix(sc0, scB, t);
        float dd = t * segL.y / range;
        float mK = m + uSkinSlab2.w * dd, eK = e + uSkinSlab2.z * dd;
        vec3 z0 = vec3(mix(sc0.z, scA.z, t), base.z, mix(sc0.z, scC.z, t));
        vec3 o = lat * t;
        l0 += nfSlabRay(base - o, z0 - vec3(o.z + sz * t), segU, mK, eK, e, range);
      }
      if (nR < 1.5 || nR > 2.5) {
        float t = (float(k) + 0.2 + 0.6 * jB) / nT;
        vec3 base = mix(sc0, scB, t);
        float dd = t * segL.y / range;
        float mK = m + uSkinSlab2.w * dd, eK = e + uSkinSlab2.z * dd;
        vec3 z0 = vec3(mix(sc0.z, scA.z, t), base.z, mix(sc0.z, scC.z, t));
        l1 += nfSlabRay(base, z0, segU, mK, eK, e, range);
      }
      if (nR > 1.5) {
        float t = (float(k) + 0.2 + 0.6 * jC) / nT;
        vec3 base = mix(sc0, scB, t);
        float dd = t * segL.y / range;
        float mK = m + uSkinSlab2.w * dd, eK = e + uSkinSlab2.z * dd;
        vec3 z0 = vec3(mix(sc0.z, scA.z, t), base.z, mix(sc0.z, scC.z, t));
        vec3 o = lat * t;
        l2 += nfSlabRay(base + o, z0 + vec3(o.z + sz * t), segU, mK, eK, e, range);
      }
      // every ray of every slice already blocked (the visibility below saturates at 0.010 of tissue): the remaining taps cannot change it
      if (uSkinApprox.x > 0.5 && nR > 2.5 && min(min(min(l0.x, l0.y), min(l0.z, l1.x)), min(min(l1.y, l1.z), min(min(l2.x, l2.y), l2.z))) >= 0.010) break;
    }
    vec3 occ3 = vec3(0.0);
    if (nR > 1.5) occ3 += smoothstep(vec3(0.002), vec3(0.010), l0) + smoothstep(vec3(0.002), vec3(0.010), l2);
    if (nR < 1.5 || nR > 2.5) occ3 += smoothstep(vec3(0.002), vec3(0.010), l1);
    return vec3(1.0) - occ3 / (nR < 1.5 ? 1.0 : (nR < 2.5 ? 2.0 : 3.0));
  }
  vec3 lenR[${SKIN_RAYS_MAX}];
  for (int l = 0; l < ${SKIN_RAYS_MAX}; l++) lenR[l] = vec3(0.0);
  vec3 segL = vec3(length(sA - p), length(sB - p), length(sC - p));
  float pw = uSkinSlab.x;
  for (int k = 0; k < 48; k++) {
    if (float(k) >= nT) break;
    for (int l = 0; l < ${SKIN_RAYS_MAX}; l++) {
      if (float(l) >= nR) break;
      float jl = fract(0.5 + float(l) / nR);
      float u = (float(k) + 0.2 + 0.6 * jl) / nT;
      float t = pow(u, pw);
      vec3 seg = segL * (pw * pow(u, pw - 1.0) / nT);
      vec3 base = mix(sc0, scB, t);
      float dd = t * segL.y / range; // the distance travelled, in depth units: the tolerance on the surface's slope grows with it
      float mK = m + uSkinSlab2.w * dd, eK = e + uSkinSlab2.z * dd;
      vec3 z0 = vec3(mix(sc0.z, scA.z, t), base.z, mix(sc0.z, scC.z, t));
      float fl = nR < 1.5 ? 0.0 : (float(l) / (nR - 1.0) - 0.5) * 2.0;
      vec3 off = lat * (fl * t);
      vec3 sc = base + off;
      if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
      float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r;
      if (zf > 0.999) continue;
      float zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
      zb = zb > 0.999 ? zf + uSkinSlab.z / range : max(zb, zf + uSkinSlab.z / range); // a texel with no back face, or a back face no deeper than the front (a steep side wall): a thin slab, not a hole
      vec3 z = z0 + vec3(off.z) + vec3(fl * uSkinSlab2.y / range * t);
      lenR[l] += (smoothstep(vec3(zf + mK - eK), vec3(zf + mK + eK), z) * (uSkinSkip.w > 0.5 ? vec3(1.0) : 1.0 - smoothstep(vec3(zb - e * uSkinSlab2.x), vec3(zb + e * uSkinSlab2.x), z))) * seg;
    }
  }
  vec3 occ = vec3(0.0);
  for (int l = 0; l < ${SKIN_RAYS_MAX}; l++) {
    if (float(l) >= nR) break;
    occ += smoothstep(vec3(0.002), vec3(0.010), lenR[l]);
  }
  return vec3(1.0) - occ / nR;
}
float nfSkinSlabVis(vec3 p, vec3 s) { return 1.0 - smoothstep(0.002, 0.010, nfSkinSlabLen(p, s)); }
// The same toward the sheet's three slices at once (they sit within a few centimetres of each other, so the path crosses the same texels): the
// depth maps are read once per tap, each slice keeps its own height along the path. With the maps' fetches shared, the taps can be dense enough
// (uSkinTapsS) that a path grazing a finger is hit by several of them: with ten, one tap in a thin slab was the whole difference between lit and
// shadowed, and the per-pixel offsets of that undersampling were a 2 x 2 checkerboard along every shadow edge.
vec3 nfSkinSlabVis3(vec3 p, vec3 sA, vec3 sB, vec3 sC) {
  if (uNfShadowP.x <= 0.0) return vec3(1.0);
  float range = uNfShadowP.z;
  float j = nfStrat();
  vec3 sc0 = (uNfShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  vec3 scA = (uNfShadowMat * vec4(sA, 1.0)).xyz * 0.5 + 0.5;
  vec3 scB = (uNfShadowMat * vec4(sB, 1.0)).xyz * 0.5 + 0.5;
  vec3 scC = (uNfShadowMat * vec4(sC, 1.0)).xyz * 0.5 + 0.5;
  float nT = uSkinTapsS;
  float e = 0.004 / range, m = 0.007 / range;
  vec3 len = vec3(0.0);
  vec3 seg = vec3(length(sA - p), length(sB - p), length(sC - p)) / nT;
  for (int k = 0; k < 64; k++) {
    if (float(k) >= nT) break;
    float t = (float(k) + 0.2 + 0.6 * j) / nT;
    vec3 sc = mix(sc0, scB, t);
    if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0) continue;
    float zf = 1.0 - textureLod(uNfShadowMap, sc.xy, 0.0).r, zb = 1.0 - textureLod(uNfBackMap, sc.xy, 0.0).r;
    if (zf > 0.999) continue;
    zb = zb > 0.999 ? zf + uSkinSlab.z / range : max(zb, zf + uSkinSlab.z / range); // a texel with no back face, or a back face no deeper than the front (a steep side wall): a thin slab, not a hole
    vec3 z = vec3(mix(sc0.z, scA.z, t), sc.z, mix(sc0.z, scC.z, t));
    len += (smoothstep(vec3(zf + m - e), vec3(zf + m + e), z) * (1.0 - smoothstep(vec3(zb - e), vec3(zb + e), z))) * seg;
  }
  return vec3(1.0) - smoothstep(vec3(0.002), vec3(0.010), len);
}
float nfSkinVis(vec3 p, vec3 n, vec3 s) { return uSkinMarch > 0.5 ? nfSkinSlabVis(p, s) : nfHandVis(p, n, s); }
// the same toward a source of the sheet's width: three rays spread across it
float nfSkinVisW(vec3 p, vec3 n, vec3 s, float halfW) {
  if (uSkinLat < 0.5 || uSkinMarch < 0.5) return nfSkinVis(p, n, s);
  float w = 0.6 * halfW;
  return (nfSkinVis(p, n, s - vec3(w, 0.0, 0.0)) + nfSkinVis(p, n, s) + nfSkinVis(p, n, s + vec3(w, 0.0, 0.0))) * 0.33333;
}
float nfH21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 nfH22(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
float nfVN(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(nfH21(i), nfH21(i + vec2(1, 0)), u.x), mix(nfH21(i + vec2(0, 1)), nfH21(i + vec2(1, 1)), u.x), u.y);
}
// skin relief in units of the feature size: a lattice of fine creases (ridged noise in two directions, the skin lines) and pores (cellular dips)
float nfSkinH(vec2 q) {
  vec2 a = vec2(q.x * 0.8 + q.y * 0.6, -q.x * 0.6 + q.y * 0.8);
  vec2 b = vec2(q.x * 0.5 - q.y * 0.87, q.x * 0.87 + q.y * 0.5) * 1.3;
  float l1 = 1.0 - abs(2.0 * nfVN(a * 0.9 + 3.1) - 1.0);
  float l2 = 1.0 - abs(2.0 * nfVN(b * 0.9 + 7.7) - 1.0);
  float lines = -(pow(l1, 4.0) + 0.8 * pow(l2, 4.0));
  vec2 c = q * 2.1, ci = floor(c), cf = fract(c);
  float dm = 1.0;
  for (int j = -1; j <= 1; j++) for (int k = -1; k <= 1; k++) {
    vec2 o = vec2(float(k), float(j));
    vec2 d = o + nfH22(ci + o) - cf;
    dm = min(dm, dot(d, d));
  }
  float pores = -(1.0 - smoothstep(0.0, 0.09, dm));
  return lines * 0.6 + pores * 0.12;
}
// the model's tangent normal with the micro-relief's slope added, faded out as the relief gets finer than a pixel
vec3 nfSkinMicroK(vec3 n, vec2 uv, float keep, float uvFw) {
  float mm = uSkinMapQ.z;
  vec2 q = uv / (uSkinMapQ.w * mm);
  float fp = uvFw / (uSkinMapQ.w * mm); // pixel footprint in feature sizes (uvFw = length(fwidth(uv)), taken by the caller in uniform flow)
  float fade = 1.0 - smoothstep(0.25, 0.7, fp);
  if (fade <= 0.0) return n;
  const float e = 0.06;
  vec2 g = vec2(nfSkinH(q + vec2(e, 0.0)) - nfSkinH(q - vec2(e, 0.0)), nfSkinH(q + vec2(0.0, e)) - nfSkinH(q - vec2(0.0, e))) / (2.0 * e);
  n.xy -= g * (uSkinMapQ.y * fade * keep);
  return normalize(n);
}
vec3 nfSkinMicro(vec3 n, vec2 uv) { return nfSkinMicroK(n, uv, 1.0, length(fwidth(uv))); }
// share of light arriving at cosine c to the surface normal that enters the skin (1 - Fresnel), relative to normal incidence
float nfSkinT(float c, float on) {
  c = clamp(c, 0.0, 1.0);
  float f = ${REAL.F0.toFixed(4)} + (1.0 - ${REAL.F0.toFixed(4)}) * pow(1.0 - c, 5.0);
  return mix(1.0, (1.0 - f) / (1.0 - ${REAL.F0.toFixed(4)}), on);
}
float nfSkinTin(float c) { return nfSkinT(c, uSkinQ3.y); }
// Charlie sheen (Estevez & Kulla): grazing fuzz of the skin's surface hairs
float nfCharlie(float nh, float r) {
  float inv = 1.0 / r;
  float s2 = max(1.0 - nh * nh, 1e-3);
  return (2.0 + inv) * pow(s2, 0.5 * inv) * 0.15915494;
}
`
