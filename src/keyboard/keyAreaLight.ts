import * as THREE from 'three'
import { KEYBOARD_LAYOUT, KEYBOARD_Y, NOTE_HIT_Y } from './layout'
import { MODEL_BLACK_TOP_Z } from './modelLayout'
import { perf } from '../scene/perfFlags'
import { skinAlbedoU } from '../scene/skinAlbedo'

/**
 * The photoreal look's lit keys (dev: `?keylight=area` and `?keysheen=1` turn the terms on in the standard look): the keys' hit lights as physically shaped emitters instead of
 * painted blobs. Everything is evaluated in WORLD space (the keys' own world position + normal), so the white keys, the
 * black keys (tops and sides) and every tilt of a pressed key are lit by the same functions.
 *
 *  - Each lit key (the six strongest `uLightXYs` slots) is a short horizontal segment emitter, one key wide, hanging over
 *    the hit line at `SLOT_H * hit-light width`. Irradiance by the representative-point method with three points on the
 *    segment: E = (h / |d|)^2 * max(N.d^, 0) (inverse square, with the receiver's cosine, normalised so a horizontal
 *    surface directly below gets 1). The spread (half at 0.77 h, about 1.3 keys at the default) and its long 1/r^3 tail
 *    reach the neighbouring keys and the black keys' sides that face the source, which the old Gaussian never did.
 *    Reach (`uFalloffY`) stretches the distance along the keyboard's length.
 *  - The hit line is an infinite line emitter (its colour along x is looked up at the fragment, as before): the exact
 *    Lambert line integral is E = h (N.r) / |r|^2 with r the vector to the line (the along-line part integrates out).
 *    `uHitReach` (white-key lengths) scales its height, so "Light on keys / Reach" keeps its meaning.
 *  - Specular (keysheen / black keys): GGX with a representative point (closest point on the line / segment to the
 *    reflection ray) and Schlick Fresnel, from those emitters only. From the overhead camera a key top mirrors what is in
 *    front of the keyboard, so the line only glints on the back stretch of the keys, where the half vector turns toward it.
 */

export const KEYLIGHT_SLOT_H = 0.5 // wu: height of a lit key's emitter over the keys at width 1
export const KEYLIGHT_LINE_H = 0.3 // wu: height of the hit-line emitter at reach 0.8 (the default)
const SLOT_HALF_W = 0.11
const SOFT = 0.004

export const AREA_LIGHT_GLSL = /* glsl */ `
varying vec3 vAlW;
float nfAlSlotH() { return ${KEYLIGHT_SLOT_H.toFixed(3)} * sqrt(1.5 / uFalloffX); }
// irradiance of the lit key in slot L (keyboard-local x; the emitter hangs over the hit line), 1 = directly below
float nfAlSlot(vec3 P, vec3 N, vec2 L) {
  float h = nfAlSlotH();
  float ry = sqrt(uFalloffY);
  float e = 0.0;
  for (int i = 0; i < 3; i++) {
    vec3 d = vec3(L.x + (float(i) - 1.0) * ${SLOT_HALF_W.toFixed(3)}, ${NOTE_HIT_Y.toFixed(4)}, h) - P;
    d.y *= ry;
    float d2 = dot(d, d) + ${SOFT};
    e += max(dot(N, d) * inversesqrt(d2), 0.0) * h * h / d2;
  }
  return e * 0.3333;
}
float nfAlLineH() { return ${KEYLIGHT_LINE_H.toFixed(3)} * max(uHitReach, 0.05) / 0.8; }
float nfAlLine(vec3 P, vec3 N) {
  float h = nfAlLineH();
  vec3 r = vec3(0.0, ${NOTE_HIT_Y.toFixed(4)} - P.y, h - P.z);
  return h * max(dot(N, r), 0.0) / (dot(r, r) + ${SOFT});
}
// GGX glint of an emitter point Q seen from P (normal N, view V), no shadowing term beyond a cheap visibility
float nfAlGgx(vec3 P, vec3 N, vec3 V, vec3 Q, float alpha) {
  vec3 Ld = Q - P;
  float dist = length(Ld);
  vec3 L = Ld / max(dist, 1e-4);
  float nl = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float nh = max(dot(N, H), 0.0);
  float vh = max(dot(V, H), 0.0);
  float a2 = alpha * alpha;
  float dd = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159265 * dd * dd);
  float F = 0.04 + 0.96 * pow(1.0 - vh, 5.0);
  return D * F * 0.25 * nl;
}
// the hit line seen as a reflection: Q = the point of the line nearest the reflection ray
float nfAlLineSpec(vec3 P, vec3 N, vec3 V, float alpha) {
  float h = nfAlLineH();
  vec3 R = reflect(-V, N);
  vec3 w0 = vec3(0.0, ${NOTE_HIT_Y.toFixed(4)}, h) - P;
  float b = R.x;
  float d = w0.x;
  float e = dot(R, w0);
  float u = (e - b * d) / max(1.0 - b * b, 1e-3);
  float s = u * b - d;
  vec3 Q = vec3(P.x + clamp(s, -0.6, 0.6), ${NOTE_HIT_Y.toFixed(4)}, h);
  return nfAlGgx(P, N, V, Q, alpha);
}
`

/**
 * `?real=1` (also `&flashsrc=fit`): the lit key's light as ONE physical emitter, the same for the keys, the black keys' glints and
 * the hands. A lit key is a vertical Lambertian light sheet standing on the keys' back edge (at the hit line), one key wide
 * (`w`, half width) and `He` tall, emitting toward the player with radiance `Le` (times the slot's glow, in the note's colour).
 * Irradiance is the EXACT form factor of that rectangle (Lambert's polygon edge integral, `nfRectS`, a vector `S` so any number of
 * normals cost one dot each): inverse square, the receiver's cosine and the emitter's cosine all follow from the geometry, there is
 * no fall-off exponent. A tall sheet is why the beams run to the keys' front edge: a receiver at depth y below a sheet of height H
 * still sees most of it while y < ~H (the irradiance halves over ~0.75 H), where a low point source loses a factor (h/r)^3 over the
 * key. Its width and height also put light on the neighbouring keys and into the gaps beside a lit key (the wash a camera shows
 * around it), with no extra glow term. Occlusion is geometric: the black keys' boxes are tested exactly against the segment from the
 * surface point to the sheet's edge at two heights (slices of the sheet, `SL`); the low slice carries the shadows' dark
 * core, the upper slices see over the black keys, so shadows are long wedges whose penumbra grows with the distance from the key and
 * whose contrast fades with it. Light from several keys simply adds.
 *
 * Room: one infinite line lamp over the front of the keys (`uRoom`: offset in front of the key front, height, radiance), the same
 * emitter type as the hit line; it gives the keys their front-to-back gradient. Console: `__nfFit.uWall` / `uRoom` / `uFit4`
 * (room colour). URL `&fit=dy,He,w,Le`.
 */
export { FLASHSRC_FIT } from '../scene/contactShading'
/** Where the sheet's light is skipped as invisible, along the keyboard (wu): the default of the `uCull.x` uniform; `?farcut=` overrides it (dev) */
const FAR_CUT = import.meta.env.DEV && typeof location !== 'undefined' && new URLSearchParams(location.search).get('farcut') ? Number(new URLSearchParams(location.search).get('farcut')) : 2.0
/** Bit mask of the keys' lit-slot shader savings (`__nfPerf.keyOpt`, dev URL `?kopt=n` before load; read when the shader is built): 1 = the three slices' black-key walk in one loop with exact bounds, 2 = the fallboard band once per pixel. 0 = the earlier code. */
const KOPT_DYN = import.meta.env.DEV && typeof location !== 'undefined' && new URLSearchParams(location.search).get('koptdyn') === '1'
const KOPT = (() => {
  if (import.meta.env.DEV && typeof location !== 'undefined') {
    const v = new URLSearchParams(location.search).get('kopt')
    if (v !== null) perf.keyOpt = Number(v)
  }
  return perf.keyOpt
})()
/** dev ablation bit (only with `?koptdyn=1`): 8 = no black-key walk, 16 = no hand shadow, 32 = one slice only, 64 = no slot at all, 128 = constant slot, 256 = only nfWallPre */
export const kdbg = (bit: number) => (KOPT_DYN ? `((int(uKoptV) / ${bit}) % 2 == 1)` : 'false')
/** GLSL condition of one saving: a constant (the other path is not compiled) unless `?koptdyn=1` (dev: `__nfPerf.keyOpt` switches per frame, for paired timing) */
const kopt = (bit: number) => (KOPT_DYN ? `((int(uKoptV) / ${bit}) % 2 == 1)` : KOPT & bit ? 'true' : 'false')
// dev only (`?fit=dy,h,w,Le` overrides the sheet's first numbers): behind a literal DEV so the production bundle has no such switch
const q = import.meta.env.DEV && typeof location !== 'undefined' ? new URLSearchParams(location.search).get('fit') : null
const qv = q ? q.split(',').map(Number) : []
const D = [0.3, 0.6, 0.115, 875]
export const fitUniforms = {
  // x offset behind the hit line, y height, z half width, w radiance
  uWall: { value: new THREE.Vector4(qv[0] ?? D[0], qv[1] ?? D[1], qv[2] ?? D[2], qv[3] ?? D[3]) },
  // height of the sheet's bottom edge over the key plane (wu): the sheet spans uWallB .. uWallB + uWall.y
  uWallB: { value: 0 },
  // the sheet's VERTICAL emission lobe: x = m (radiant intensity ~ cos^m of the angle between the direction to the receiver and an axis tilted down by y radians, in the vertical plane; 0 = Lambertian), unused z / w
  uWallV: { value: new THREE.Vector4(0, 0, 0, 0) },
  // the piano case's fallboard over the gap between the sheet and the keys: x = on (1) / off (0), y = its height (wu), z = its front edge's world y (the board spans from the sheet to it)
  uCase: { value: new THREE.Vector4(0, 0.44, NOTE_HIT_Y, 0) },
  // room line lamp: x offset in front of the keys' front edge (wu), y height, z radiance, w = the dim room environment the black plastic reflects
  uRoom: { value: new THREE.Vector4(0.3, 0.9, 0, 0) },
  // the sheet's shadows and emission: x half width of the source as the black keys' shadows see it (penumbra = source width, wu), y the black keys' plastic roughness (GGX), z emission
  // directionality (radiant intensity ~ cos^n of the sideways angle to the sheet's normal; 0 = Lambertian), w the emitter's sideways offset from its key (wu, + = toward +x)
  uShadow: { value: new THREE.Vector4(0.115, 0, 0, 0) },
  // room light colour (the white keys' light before the room level)
  uFit4: { value: new THREE.Vector4(0.82, 0.9, 1.21, 0) },
  // dev paired timing (`?koptdyn=1`): the `__nfPerf.keyOpt` mask as a uniform
  uKoptV: { get value() { return perf.keyOpt } } as { value: number },
  // the skin albedo multiplier of the photoreal look (scene/skinAlbedo.ts)
  uSkinAlb: skinAlbedoU,
  // x = where a slot's light is cut off along the keyboard (wu; the smoothstep runs to 1.4x), y = 1: a key's draw skips a slot whose reach cannot touch it (a uniform branch,
  // the per-pixel cut skips nothing on this GPU), z = the same for a hand's draw (uHandX = its range in x)
  uCull: { value: new THREE.Vector4(FAR_CUT, 1, 1, 0) },
  // a lit key's light on a pixel is skipped where the sheet's sideways lobe (its upper bound: the form factor is under 1 and the black keys' and the hands' shade only lower it) is under this
  // (0 = never = exact; the live preview raises it with the quality level, `SHADOW_QUALITY[].lobeMin`; an export keeps 0)
  uLobeMin: { value: 0 },
}
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__nfFit = fitUniforms

// Black keys are all one box in y / z (same front, back and top), so those slabs are constants; only x differs per key.
const BLACK_KEYS = KEYBOARD_LAYOUT.keys.filter((k) => k.isBlack)
const BK_Y0 = KEYBOARD_Y + BLACK_KEYS[0].yLocal - BLACK_KEYS[0].length / 2
const BK_Y1 = KEYBOARD_Y + BLACK_KEYS[0].yLocal + BLACK_KEYS[0].length / 2
// Keys are sorted by x; their index is nearly linear in x, so a fragment only walks the few keys between receiver and source
// (index guess = (x - BK_X0) * BK_INV, off by at most BK_MARGIN - 1 keys, measured here).
const BK_X0 = BLACK_KEYS[0].x
const BK_INV = (BLACK_KEYS.length - 1) / (BLACK_KEYS[BLACK_KEYS.length - 1].x - BK_X0)
const BK_DEV = Math.max(...BLACK_KEYS.map((k, i) => Math.abs((k.x - BK_X0) * BK_INV - i)))
const BK_MARGIN = Math.ceil(BK_DEV) + 1
/** Slices of the sheet (shares of its height): the low one carries what the black keys block, the high one sees over them. */
/** the lit sheet's three slices, as shares of its height (the occlusion walk, the form factors and the ring's march all use these) */
export const SL = [0, 0.2, 0.45, 1]
export const FIT_LIGHT_GLSL = /* glsl */ `
uniform vec4 uWall;
uniform float uWallB;
uniform vec4 uWallV;
uniform vec4 uCase;
uniform vec4 uRoom;
uniform vec4 uFit4;
uniform vec4 uShadow;
uniform vec4 uCull;
uniform float uLobeMin;
uniform vec3 uSkinAlb;
${KOPT_DYN ? 'uniform float uKoptV;' : ''}
float nfSlotNoHand = 0.0;
// the share of the sheet the black keys leave visible at the last receiver (the glint's occlusion)
float nfSlotV = 1.0;
vec3 nfDbgV = vec3(0.0);
// the last nfWallSv's three slices, each after the black keys' occlusion, the emission directionality and the far skip (their sum is the returned S)
vec3 nfSl0 = vec3(0.0), nfSl1 = vec3(0.0), nfSl2 = vec3(0.0);
#ifdef NF_BAKE
vec3 nfSun = vec3(0.0); // (bake) the same three slices' light before the black keys' occlusion
#endif
// Vector form factor of a planar rectangle (centre c, half extents ex / ey) seen from p: S = 1/(2 pi) sum angle_i * unit(v_i x v_i+1).
// The irradiance fraction at normal n is max(dot(S, n), 0).
vec3 nfEdgeS(vec3 u, vec3 w) {
  vec3 cr = cross(u, w);
  float l = length(cr);
  return l > 1e-6 ? cr / l * acos(clamp(dot(u, w), -1.0, 1.0)) : vec3(0.0);
}
vec3 nfRectS(vec3 p, vec3 c, vec3 ex, vec3 ey) {
  vec3 v0 = normalize(c - ex - ey - p), v1 = normalize(c + ex - ey - p), v2 = normalize(c + ex + ey - p), v3 = normalize(c - ex + ey - p);
  vec3 s = (nfEdgeS(v0, v1) + nfEdgeS(v1, v2) + nfEdgeS(v2, v3) + nfEdgeS(v3, v0)) * 0.15915494;
  return dot(s, normalize(c - p)) < 0.0 ? -s : s;
}
// Share of a horizontal slice of the sheet (half length w along x at s.x, heights za..zb at s.y) that p sees past the black keys' boxes.
// Exact in x, continuous in height: the segment p -> source crosses a box exactly when the parameter t along it is inside the box's y and
// z slabs and p.x + t (s.x + u - p.x) is inside its x range. The y slab is the same for every point of the slice, so the heights that are
// blocked form one range zs <= zcut (the ray is lowest at one end of the slab): the slice's blocked share in height is
// clamp((zcut - za) / (zb - za)), no height threshold shows as an edge. The blocked u of one box is one interval,
// [min over t of (x0 - p.x) / t, max over t of (x1 - p.x) / t] - (s.x - p.x), taken for the rays through the slice's lowest height; both
// ends rise with the key's x, so the keys' intervals come out sorted and their union is a running sweep. Smooth penumbra, no noise.
float nfWallVisOld(vec3 p, vec3 n, vec3 s, float za, float zb) {
  vec3 pp = p + n * 0.004;
  float dy = s.y - pp.y;
  float ta = 0.0, tb = 1.0;
  if (abs(dy) < 1e-6) {
    if (pp.y < ${BK_Y0.toFixed(5)} || pp.y > ${BK_Y1.toFixed(5)}) return 1.0;
  } else {
    float t1 = (${BK_Y0.toFixed(5)} - pp.y) / dy, t2 = (${BK_Y1.toFixed(5)} - pp.y) / dy;
    ta = max(ta, min(t1, t2)); tb = min(tb, max(t1, t2));
  }
  if (tb <= ta) return 1.0;
  ta = max(ta, 1e-4);
  // the heights that pass under the black keys' top somewhere in the slab: zs <= zcut
  float top = ${MODEL_BLACK_TOP_Z.toFixed(5)};
  float zcut = max(pp.z + (top - pp.z) / ta, pp.z + (top - pp.z) / tb);
  float frac = clamp((zcut - za) / max(zb - za, 1e-4), 0.0, 1.0);
  if (frac <= 0.0) return 1.0;
  vec3 d = vec3(s.x - pp.x, dy, za - pp.z);
  if (abs(d.z) < 1e-6) {
    if (pp.z < -1.0 || pp.z > top) return 1.0;
  } else {
    float t1 = (-1.0 - pp.z) / d.z, t2 = (top - pp.z) / d.z;
    ta = max(ta, min(t1, t2)); tb = min(tb, max(t1, t2));
  }
  if (tb <= ta) return 1.0;
  float w = max(uShadow.x, 1e-4);
  float a = s.x - pp.x;
  float xl = min(pp.x, s.x - w) - 0.01, xh = max(pp.x, s.x + w) + 0.01;
  int i0 = clamp(int(floor((xl - ${BK_X0.toFixed(5)}) * ${BK_INV.toFixed(5)})) - ${BK_MARGIN}, 0, BLACK_KEY_COUNT - 1);
  int i1 = clamp(int(ceil((xh - ${BK_X0.toFixed(5)}) * ${BK_INV.toFixed(5)})) + ${BK_MARGIN}, 0, BLACK_KEY_COUNT - 1);
  float blocked = 0.0, covered = -w;
  for (int nfN = 0; nfN < BLACK_KEY_COUNT; nfN++) {
    int i = i0 + nfN; if (i > i1) break;
    vec4 b = uBlackBounds[i];
    float x0 = b.x - pp.x, x1 = b.y - pp.x;
    float lo = max((x0 > 0.0 ? x0 / tb : x0 / ta) - a, covered);
    float hi = min((x1 > 0.0 ? x1 / ta : x1 / tb) - a, w);
    if (hi > lo) { blocked += hi - lo; covered = hi; }
  }
  return 1.0 - frac * blocked / (2.0 * w);
}
// the sheet's vertical emission lobe toward a receiver p from a point of the sheet at height zc: cos^m of the angle from the axis (aimed toward the player, tilted down by uWallV.y)
float nfEmitV(vec3 p, float zc) {
  if (uWallV.x < 0.001) return 1.0;
  vec3 d = vec3(p.x, p.y - (${NOTE_HIT_Y.toFixed(4)} + uWall.x), p.z - zc);
  float len = length(d);
  float lh = length(d.xy);
  float c = (lh * cos(uWallV.y) - d.z * sin(uWallV.y)) / max(len, 1e-5); // cos(elevation + tilt)
  return pow(clamp(c, 0.0, 1.0), uWallV.x);
}
// The sheet's SIDEWAYS emission lobe toward p: radiant intensity ~ cos^n of the angle off the sheet's normal (toward the player). uCull.w = 0: the angle to the sheet's
// middle (a fan whose edges widen with the distance from the sheet); 1: to the NEAREST point of the sheet (each point of a sheet that is as wide as the key
// emits the same lobe, so the lit strip is the sheet's width plus a thin cone: its edges run straight)
float nfLobe(float dx, float r) {
#ifdef NF_BAKE
  return 1.0; // the baked visibility ratio leaves the lobe out (the runtime multiplies it back)
#endif
  if (uCull.w > 0.5) dx = sign(dx) * max(abs(dx) - uWall.z, 0.0);
  vec2 toP = vec2(dx, r);
  return pow(clamp(toP.y * inversesqrt(dot(toP, toP) + 1e-6), 0.0, 1.0), uShadow.z);
}
// The piano case's fallboard: a horizontal, infinitely thin board at height uCase.y spanning the whole keyboard from the sheet toward the player to the
// edge uCase.z. It blocks a ray exactly when the ray crosses that height between the edge and the sheet. For a receiver p the sheet heights it hides are
// one band: above the board's height p loses the sheet below the ray that grazes the edge (z_g .. caseH); under it p loses the part above caseH up to that
// ray (caseH .. z_g). The same rule for every receiver (keys, black keys, hands, the key tops' bounce). Returns (lo, hi); empty = (1, -1).
float nfWallY();
vec2 nfCaseBand(vec3 p) {
  if (uCase.x < 0.5 || p.y >= nfWallY()) return vec2(1.0, -1.0);
  float tau = max((uCase.z - p.y) / max(nfWallY() - p.y, 1e-4), 1e-4);
  float zg = p.z + (uCase.y - p.z) / tau;
  return p.z > uCase.y ? vec2(zg, uCase.y) : vec2(uCase.y, zg);
}
// share of the sheet's height p sees past the board
float nfCaseVisShare(vec3 p) {
  vec2 b = nfCaseBand(p);
  float lo = max(b.x, uWallB), hi = min(b.y, uWallB + uWall.y);
  return 1.0 - max(hi - lo, 0.0) / max(uWall.y, 1e-4);
}
// a height z of the sheet moved out of the hidden band (to the nearer edge of the visible part), for the glint's representative point
float nfCaseSnap(float z, vec2 b) {
  if (z <= b.x || z >= b.y) return z;
  return (z - b.x < b.y - z) ? b.x : b.y;
}
vec3 nfSheetPart(vec3 p, float x, float y0, float z1, float z2) {
  if (z2 - z1 < 1e-5) return vec3(0.0);
  return nfRectS(p, vec3(x, y0, 0.5 * (z1 + z2)), vec3(uWall.z, 0.0, 0.0), vec3(0.0, 0.0, 0.5 * (z2 - z1)));
}
// vector form factor of the sheet heights [za, zb] minus the hidden band b
vec3 nfSheetVis(vec3 p, float x, float y0, float za, float zb, vec2 b) {
  if (b.y <= b.x) return nfSheetPart(p, x, y0, za, zb);
  return nfSheetPart(p, x, y0, za, min(zb, b.x)) + nfSheetPart(p, x, y0, max(za, b.y), zb);
}
float nfWallY() { return ${NOTE_HIT_Y.toFixed(4)} + uWall.x; }
// ---- the same light with the per-pixel work shared: everything in the occlusion test that does not depend on the slot (the slabs of the black
// keys' boxes the segment to the sheet crosses, the blocked share in height) is worked out once per pixel for the three slices, and the
// three slices' form factors share their corner directions and their horizontal / vertical edge terms (10 edge integrals, 8 normalisations,
// not 12 and 12).
bool nfPreDone = false;
vec3 nfPreOk = vec3(0.0), nfPreTa = vec3(0.0), nfPreTb = vec3(1.0), nfPreFr = vec3(0.0);
vec3 nfPreRa = vec3(0.0), nfPreRb = vec3(0.0);
float nfPrePx = 0.0;
void nfWallPre(vec3 p, vec3 n) {
  nfPreDone = true;
  vec3 pp = p + n * 0.004;
  nfPrePx = pp.x;
  float y0 = nfWallY();
  float dy = y0 - pp.y;
  float ta0 = 0.0, tb0 = 1.0;
  if (abs(dy) < 1e-6) {
    if (pp.y < ${BK_Y0.toFixed(5)} || pp.y > ${BK_Y1.toFixed(5)}) return;
  } else {
    float t1 = (${BK_Y0.toFixed(5)} - pp.y) / dy, t2 = (${BK_Y1.toFixed(5)} - pp.y) / dy;
    ta0 = max(ta0, min(t1, t2)); tb0 = min(tb0, max(t1, t2));
  }
  if (tb0 <= ta0) return;
  ta0 = max(ta0, 1e-4);
  float top = ${MODEL_BLACK_TOP_Z.toFixed(5)};
  float zcut = max(pp.z + (top - pp.z) / ta0, pp.z + (top - pp.z) / tb0);
  float H = uWall.y;
  float zs[4] = float[4](${SL.map((v) => v.toFixed(3)).join(', ')});
  for (int k = 0; k < 3; k++) {
    float za = uWallB + H * zs[k], zb = uWallB + H * zs[k + 1];
    float frac = clamp((zcut - za) / max(zb - za, 1e-4), 0.0, 1.0);
    if (frac <= 0.0) continue;
    float ta = ta0, tb = tb0;
    float dz = za - pp.z;
    if (abs(dz) < 1e-6) {
      if (pp.z < -1.0 || pp.z > top) continue;
    } else {
      float t1 = (-1.0 - pp.z) / dz, t2 = (top - pp.z) / dz;
      ta = max(ta, min(t1, t2)); tb = min(tb, max(t1, t2));
    }
    if (tb <= ta) continue;
    nfPreOk[k] = 1.0; nfPreTa[k] = ta; nfPreTb[k] = tb; nfPreFr[k] = frac;
    nfPreRa[k] = 1.0 / ta; nfPreRb[k] = 1.0 / tb;
  }
}
float nfWallVisK(int k, float sx) {
  if (nfPreOk[k] < 0.5) return 1.0;
  float ta = nfPreTa[k], tb = nfPreTb[k];
  float w = max(uShadow.x, 1e-4);
  float a = sx - nfPrePx;
  float xl = min(nfPrePx, sx - w) - 0.01, xh = max(nfPrePx, sx + w) + 0.01;
  int i0 = clamp(int(floor((xl - ${BK_X0.toFixed(5)}) * ${BK_INV.toFixed(5)})) - ${BK_MARGIN}, 0, BLACK_KEY_COUNT - 1);
  int i1 = clamp(int(ceil((xh - ${BK_X0.toFixed(5)}) * ${BK_INV.toFixed(5)})) + ${BK_MARGIN}, 0, BLACK_KEY_COUNT - 1);
  float blocked = 0.0, covered = -w;
  for (int nfN = 0; nfN < BLACK_KEY_COUNT; nfN++) {
    int i = i0 + nfN; if (i > i1) break;
    vec4 b = uBlackBounds[i];
    float x0 = b.x - nfPrePx, x1 = b.y - nfPrePx;
    float lo = max((x0 > 0.0 ? x0 / tb : x0 / ta) - a, covered);
    float hi = min((x1 > 0.0 ? x1 / ta : x1 / tb) - a, w);
    if (hi > lo) { blocked += hi - lo; covered = hi; }
  }
  return 1.0 - nfPreFr[k] * blocked / (2.0 * w);
}

// The three slices' visibility in ONE walk over the black keys (same numbers as nfWallVisK per slice): the keys' bounds are read once, the divisions by
// the slice's t range are multiplications by the reciprocals worked out in nfWallPre, and the loop covers exactly the keys whose box can reach
// the segment (a black key's index is within ${BK_DEV.toFixed(3)} of the linear guess, so no whole-key margin). A slice with nothing to block (nfPreFr = 0) comes out 1.
vec3 nfWallVis3(float sx) {
  float w = max(uShadow.x, 1e-4);
  float a = sx - nfPrePx;
  float xl = min(nfPrePx, sx - w) - 0.01, xh = max(nfPrePx, sx + w) + 0.01;
  int i0 = clamp(int(floor((xl - ${BK_X0.toFixed(5)}) * ${BK_INV.toFixed(5)} - ${(BK_DEV + 0.02).toFixed(3)})), 0, BLACK_KEY_COUNT - 1);
  int i1 = clamp(int(ceil((xh - ${BK_X0.toFixed(5)}) * ${BK_INV.toFixed(5)} + ${(BK_DEV + 0.02).toFixed(3)})), 0, BLACK_KEY_COUNT - 1);
  vec3 blocked = vec3(0.0), covered = vec3(-w);
  for (int nfN = 0; nfN < BLACK_KEY_COUNT; nfN++) {
    int i = i0 + nfN; if (i > i1) break;
    vec4 b = uBlackBounds[i];
    float x0 = b.x - nfPrePx, x1 = b.y - nfPrePx;
    vec3 lo = max(x0 * (x0 > 0.0 ? nfPreRb : nfPreRa) - a, covered);
    vec3 hi = min(x1 * (x1 > 0.0 ? nfPreRa : nfPreRb) - a, vec3(w));
    bvec3 m = greaterThan(hi, lo);
    blocked += mix(vec3(0.0), hi - lo, m);
    covered = mix(covered, hi, m);
  }
  return vec3(1.0) - nfPreFr * blocked / (2.0 * w);
}
vec3 nfWallSv(vec3 p, vec3 n, vec2 L) {
  nfSl0 = vec3(0.0); nfSl1 = vec3(0.0); nfSl2 = vec3(0.0);
  float y0 = nfWallY();
#ifdef NF_BAKE
  float nfFar = 1.0;
#else
  float nfFar = 1.0 - smoothstep(uCull.x, uCull.x * 1.4, abs(p.x - L.x));
#endif
  if (p.y > y0 - 0.002 || nfFar <= 0.0) return vec3(0.0);
  if (!nfPreDone) nfWallPre(p, n);
  float H = uWall.y;
  float zs[4] = float[4](${SL.map((v) => v.toFixed(3)).join(', ')});
  float zA0 = uWallB + H * zs[0], zA1 = uWallB + H * zs[1], zA2 = uWallB + H * zs[2], zA3 = uWallB + H * zs[3];
  vec2 band = nfCaseBand(p);
  bool clipped = band.y > band.x && band.x < zA3 && band.y > zA0;
  vec3 s0, s1, s2;
  if (clipped) {
    // the fallboard hides part of the sheet from p: each slice's visible part(s), exact rectangles
    s0 = nfSheetVis(p, L.x, y0, zA0, zA1, band); s1 = nfSheetVis(p, L.x, y0, zA1, zA2, band); s2 = nfSheetVis(p, L.x, y0, zA2, zA3, band);
  } else {
    if (${kopt(2)}) {
      // the same edge integrals worked out for an axis-aligned rectangle: a horizontal edge at height z (x from xl to xr) has the direction (0, z, -ya) / r with
      // the angle atan2(2 w r, xl xr + r^2), r^2 = z^2 + ya^2; a vertical edge at x (z from za to zb > za) the direction (ya, -x, 0) / rho with the angle
      // atan2((zb - za) rho, rho^2 + za zb), rho^2 = x^2 + ya^2 (the left one runs the other way, so its direction is (-ya, xl, 0) / rho). No corner direction is normalised
      // and no cross product is taken: the same vectors as nfEdgeS gives, from 4 + 6 arctangents.
      float ya = y0 - p.y;
      float xl = L.x - uWall.z - p.x, xr = L.x + uWall.z - p.x;
      float zq0 = zA0 - p.z, zq1 = zA1 - p.z, zq2 = zA2 - p.z, zq3 = zA3 - p.z;
      float rr0 = max(sqrt(zq0 * zq0 + ya * ya), 1e-6), rr1 = max(sqrt(zq1 * zq1 + ya * ya), 1e-6), rr2 = max(sqrt(zq2 * zq2 + ya * ya), 1e-6), rr3 = max(sqrt(zq3 * zq3 + ya * ya), 1e-6);
      float w2 = 2.0 * uWall.z, xx = xl * xr;
      vec3 h0 = vec3(0.0, zq0, -ya) * (atan(w2 * rr0, xx + rr0 * rr0) / rr0);
      vec3 h1 = vec3(0.0, zq1, -ya) * (atan(w2 * rr1, xx + rr1 * rr1) / rr1);
      vec3 h2 = vec3(0.0, zq2, -ya) * (atan(w2 * rr2, xx + rr2 * rr2) / rr2);
      vec3 h3 = vec3(0.0, zq3, -ya) * (atan(w2 * rr3, xx + rr3 * rr3) / rr3);
      float rhoR = max(sqrt(xr * xr + ya * ya), 1e-6), rhoL = max(sqrt(xl * xl + ya * ya), 1e-6);
      vec3 dR = vec3(ya, -xr, 0.0) / rhoR, dL = vec3(-ya, xl, 0.0) / rhoL;
      float rr2R = rhoR * rhoR, rr2L = rhoL * rhoL;
      s0 = (h0 - h1 + dR * atan((zq1 - zq0) * rhoR, rr2R + zq0 * zq1) + dL * atan((zq1 - zq0) * rhoL, rr2L + zq0 * zq1)) * 0.15915494;
      s1 = (h1 - h2 + dR * atan((zq2 - zq1) * rhoR, rr2R + zq1 * zq2) + dL * atan((zq2 - zq1) * rhoL, rr2L + zq1 * zq2)) * 0.15915494;
      s2 = (h2 - h3 + dR * atan((zq3 - zq2) * rhoR, rr2R + zq2 * zq3) + dL * atan((zq3 - zq2) * rhoL, rr2L + zq2 * zq3)) * 0.15915494;
    } else {
    // corner directions of the slices' rectangles (left / right edge at each of the four heights)
    float ya = y0 - p.y;
    vec3 vl0 = normalize(vec3(L.x - uWall.z - p.x, ya, zA0 - p.z)), vr0 = normalize(vec3(L.x + uWall.z - p.x, ya, zA0 - p.z));
    vec3 vl1 = normalize(vec3(L.x - uWall.z - p.x, ya, zA1 - p.z)), vr1 = normalize(vec3(L.x + uWall.z - p.x, ya, zA1 - p.z));
    vec3 vl2 = normalize(vec3(L.x - uWall.z - p.x, ya, zA2 - p.z)), vr2 = normalize(vec3(L.x + uWall.z - p.x, ya, zA2 - p.z));
    vec3 vl3 = normalize(vec3(L.x - uWall.z - p.x, ya, zA3 - p.z)), vr3 = normalize(vec3(L.x + uWall.z - p.x, ya, zA3 - p.z));
    vec3 h0 = nfEdgeS(vl0, vr0), h1 = nfEdgeS(vl1, vr1), h2 = nfEdgeS(vl2, vr2), h3 = nfEdgeS(vl3, vr3);
    s0 = (h0 - h1 + nfEdgeS(vr0, vr1) + nfEdgeS(vl1, vl0)) * 0.15915494;
    s1 = (h1 - h2 + nfEdgeS(vr1, vr2) + nfEdgeS(vl2, vl1)) * 0.15915494;
    s2 = (h2 - h3 + nfEdgeS(vr2, vr3) + nfEdgeS(vl3, vl2)) * 0.15915494;
  }
    }
  vec3 S = vec3(0.0);
  nfDbgV = vec3(0.0);
  if (${kopt(1)}) {
    vec3 Sk3[3];
    vec3 act = vec3(0.0);
    for (int k = 0; k < (${kdbg(32)} ? 1 : 3); k++) {
      vec3 Sk = k == 0 ? s0 : (k == 1 ? s1 : s2);
      float zc = 0.5 * (k == 0 ? zA0 + zA1 : (k == 1 ? zA1 + zA2 : zA2 + zA3));
      Sk3[k] = vec3(0.0);
      if (dot(Sk, Sk) < 1e-14) continue;
      if (dot(Sk, vec3(L.x, y0, zc) - p) < 0.0) Sk = -Sk; // (the sign only: no need to normalise)
      Sk *= nfEmitV(p - vec3(L.x, 0.0, 0.0), zc);
      if (dot(Sk, n) * uWall.w < 0.0005 && dot(Sk, n) < 0.0005) continue;
      Sk3[k] = Sk; act[k] = 1.0;
#ifdef NF_BAKE
      nfSun += Sk;
#endif
    }
    vec3 vis3 = ((act.x + act.y + act.z) > 0.5 && !${kdbg(8)}) ? nfWallVis3(L.x) : vec3(1.0);
    for (int k = 0; k < 3; k++) {
      float vk = vis3[k];
      nfDbgV[k] = act[k] > 0.5 ? vk : 0.0;
      S += Sk3[k] * vk;
      if (k == 0) nfSl0 = Sk3[k] * vk; else if (k == 1) nfSl1 = Sk3[k] * vk; else nfSl2 = Sk3[k] * vk;
    }
  } else {
    for (int k = 0; k < 3; k++) {
      vec3 Sk = k == 0 ? s0 : (k == 1 ? s1 : s2);
      float zc = 0.5 * (k == 0 ? zA0 + zA1 : (k == 1 ? zA1 + zA2 : zA2 + zA3));
      if (dot(Sk, Sk) < 1e-14) continue;
      if (dot(Sk, vec3(L.x, y0, zc) - p) < 0.0) Sk = -Sk; // (the sign only: no need to normalise)
      Sk *= nfEmitV(p - vec3(L.x, 0.0, 0.0), zc);
      if (dot(Sk, n) * uWall.w < 0.0005 && dot(Sk, n) < 0.0005) continue;
      float vk = nfWallVisK(k, L.x);
#ifdef NF_BAKE
      nfSun += Sk;
#endif
      nfDbgV[k] = vk;
      S += Sk * vk;
      if (k == 0) nfSl0 = Sk * vk; else if (k == 1) nfSl1 = Sk * vk; else nfSl2 = Sk * vk;
    }
  }
  float emitK = 1.0;
  if (uShadow.z > 0.001) {
    emitK = nfLobe(p.x - L.x, y0 - p.y);
    S *= emitK;
  }
  nfSl0 *= emitK * nfFar; nfSl1 *= emitK * nfFar; nfSl2 *= emitK * nfFar;
  return S * nfFar;
}
// the lit key's irradiance on a surface point with normal n, with the hands' shadow (sets nfSlotNoHand = without it)
float nfWallE(vec3 p, vec3 n, vec2 L) {
  if (${kdbg(64)}) { nfSlotNoHand = 0.0; return 0.0; }
  if (${kdbg(128)}) { nfSlotNoHand = 0.02; return 0.02; }
  if (${kdbg(256)}) { if (!nfPreDone) nfWallPre(p, n); nfSlotNoHand = 0.02 + nfPreFr.x * 1e-6; return nfSlotNoHand; }
  float e = max(dot(nfWallSv(p, n, L), n), 0.0);
  nfSlotNoHand = e;
  nfSlotV = dot(nfDbgV, vec3(0.2, 0.25, 0.55));
#ifdef NF_HAND_VIS
  if (e > 1e-4 && !${kdbg(16)}) e *= nfHandVis(p, n, vec3(L.x, nfWallY(), uWallB + 0.25 * uWall.y));
#endif
  return e;
}
// the room lamp (an infinite line, like the hit line): irradiance fraction at p
float nfRoomE(vec3 p, vec3 n) {
  vec3 r = vec3(0.0, ${KEYBOARD_Y.toFixed(4)} - uRoom.x - p.y, uRoom.y - p.z);
  return uRoom.y * max(dot(n, r), 0.0) / (dot(r, r) + 0.004);
}
// the sheet's own emission seen from p: radiant intensity ~ cos^n of the sideways angle from its normal toward p (the factor the diffuse sum
// carries) and the diffuse's far cut, so a reflection or glint cannot reach where the light itself does not
float nfWallEmit(vec3 p, vec2 L) {
  float emit = 1.0;
  if (uShadow.z > 0.001) {
    emit = nfLobe(p.x - L.x, nfWallY() - p.y);
  }
  emit *= nfEmitV(p - vec3(L.x, 0.0, 0.0), uWallB + 0.5 * uWall.y) * nfCaseVisShare(p);
  return emit * (1.0 - smoothstep(uCull.x, uCull.x * 1.4, abs(p.x - L.x)));
}
// GGX of the sheet seen as a reflection (representative point: where the reflection ray meets the sheet's plane, clamped to the
// rectangle), with the lobe widened by the emitter's size, Schlick Fresnel; the radiance carries the solid angle it covers
float nfWallSpec(vec3 p, vec3 n, vec3 v, vec2 L, float rough, float f0) {
  float y0 = nfWallY();
  vec3 r = reflect(-v, n);
  float t = r.y > 0.02 ? (y0 - p.y) / r.y : 6.0;
  vec3 hp = p + r * max(t, 0.0);
  vec3 q = vec3(clamp(hp.x, L.x - uWall.z, L.x + uWall.z), y0, nfCaseSnap(clamp(hp.z, uWallB, uWallB + uWall.y), nfCaseBand(p)));
  vec3 toQ = q - p;
  float d2 = dot(toQ, toQ);
  vec3 l = toQ * inversesqrt(max(d2, 1e-4));
  float nl = clamp(dot(n, l), 0.0, 1.0);
  float area = 4.0 * uWall.z * 0.5 * uWall.y;
  float omega = min(area * abs(l.y) / (d2 + 0.02), 1.0);
  float a = rough * rough;
  float a2 = clamp(a + sqrt(area) * 0.5 / (sqrt(d2) + 0.1), a, 1.0);
  vec3 hv = normalize(l + v);
  float nh = clamp(dot(n, hv), 0.0, 1.0), vh = clamp(dot(v, hv), 0.0, 1.0);
  float dd = nh * nh * (a2 * a2 - 1.0) + 1.0;
  float D = a * a / (3.14159265 * dd * dd);
  float F = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
  return D * F * 0.25 * nl * omega * (p.y < y0 - 0.002 ? 1.0 : 0.0) * nfEmitV(p - vec3(L.x, 0.0, 0.0), q.z);
}
`
