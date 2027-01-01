import { clockJumped } from './seekDetect'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { isLinearTarget } from '../scene/linearTarget'
import { useFrame } from '@react-three/fiber'
import { useSettingsSlice, useStore } from '../store'
import { buildSpeedMap } from '../midi/speedMap'
import { mapSongNotes } from '../hands/songNotes'
import { indexNotes, rebuildHitEffects, toRebuildNotes, type ActiveVoice } from './rebuild'

/** A forward jump of the playhead while playing, larger than this (s), is a seek. */
const SEEK_JUMP_FORWARD = 0.75
/** Rebuilds closer together than this (ms) are a drag of the playhead. */
const SCRUB_GAP_MS = 250
/** A full rebuild that takes longer than this (ms) is replaced by a coarser one while the playhead is dragged. */
const REBUILD_BUDGET_MS = 8
const REBUILD_STEP_FINE = 1 / 60
const REBUILD_STEP_COARSE = 1 / 15
const NOTE_MAP_KEYS = ['midiOffsetSec', 'midiSpeedAutomation', 'midiTrimStartSec', 'midiTrimEndSec', 'transpose'] as const
const HIT_PARTICLES_KEYS = [
  'particleColorFollowNote',
  'fallDurationSec',
  'noteColor',
  'noteMinLength',
  'noteLabelsEnabled',
  'noteLabelContent',
  'noteLabelFormat',
  'noteLabelAccidental',
  'particleAirFriction',
  'particleBlending',
  'particleDotBrightness',
  'particleDotCount',
  'particleDotOpacity',
  'particleDotSize',
  'particleEmitterWidth',
  'particleFlowEvolution',
  'particleFlowFollow',
  'particleFlowFrequency',
  'particleFlowOctaveGain',
  'particleFlowOctaveScale',
  'particleFlowOctaves',
  'particleFlowStrength',
  'particleFlowX',
  'particleFlowY',
  'particleFlowZ',
  'particleFogCount',
  'particleFogEnabled',
  'particleFogOpacity',
  'particleGravityCurl',
  'particleLaunchSpeed',
  'particleLife',
  'particleMotionTrail',
  'particleRandomDirection',
  'particleRandomSpeed',
  'particleRayAngle',
  'particleRayLength',
  'particleRayOpacity',
  'particleRaySpread',
  'particleRaysEnabled',
  'particleRise',
  'particleSpread',
  'particleTwirl',
  'particleTwirlVariance',
  'particleWispsEnabled',
  'particleStarsEnabled',
  'particleStarRays',
  'particlesEnabled',
  'trackColors',
] as const
import { audioEngine } from '../audio/engine'
import { clockEpoch, now } from '../audio/clock'
import { ambientFrozen, keepAnimating, onFreezeChange, pausedAt } from '../scene/frameDemand'
import { fallDistance } from './positions'
import { getResolvedSettings } from '../scene/automatedSettings'
import { KEYBOARD_LAYOUT, KEY_COUNT, MIDI_MIN, NOTE_HIT_Y } from '../keyboard/layout'
import { GRADIENT_AREA_HEIGHT, NoteColorResolver } from './noteColor'
import { noteDeathFx, type DyingNote } from './noteDeathFx'
import { getLensWindow } from '../scene/framing'
import { UNDER_LINE_GLSL } from '../scene/footLine'
import { onSheetZ, SHEET_GLSL, sheetU } from '../scene/noteSheet'
import { cameraIsClassic, noteArea } from '../scene/freeCamera'
import { noteLabelMinLengthAt } from './pitchLabels'
import {
  DOT_SIZE_SCALE,
  RAY_SIZE_SCALE,
  RISE_SCALE,
  KEY_EMITTER_HALF_WIDTH,
  KEY_SPAWN_Y,
  ParticleSim,
  particleVoice,
  type ParticleVoice,
  SIM_KEYBOARD_WIDTH,
  SIM_TO_WORLD,
  type EmitSource,
  type ParticleParams,
} from './particleSim'
import { SparkleSet, type SparkleParams } from './sparkles'
import { WispPool, type WispParams, type WispVoice } from './wisps'

// How long a single death event keeps emitting particles. Spreading
// emission over a window — instead of dumping everything in one frame —
// reproduces the "particles streaming out of a held key" look exactly,
// because we're literally running the same per-frame emit logic the
// held-key path uses, just at the death position.
const DEATH_EMIT_DURATION = 0.35

// Keyboard particles: soft dots rising from held keys, a share of them
// drawn as thin tilted rays, plus a few large faint fog puffs behind.
// Motion lives in `particleSim.ts` (CPU, sim units); this component
// wires key / death events and settings into it and uploads the live
// particles as two instanced quad batches each frame (fog first, so
// the dots and rays sit on top).
//
// Colour is computed in sRGB and alpha-blended. Bloom off, that blends
// straight onto the sRGB canvas. Bloom on, the scene renders into a
// linear target that is encoded to sRGB at the end, which makes the many
// overlapping faint halos read several times brighter; the fragment then
// converts its colour to linear and raises alpha to 1.5. That exponent
// was matched by measuring a held key's plume against the bloom-off
// render (2.2 would be exact for a single layer over black, but
// under-shoots once dozens of halos overlap).

const VERTEX_SHADER = /* glsl */ `
  attribute vec3 iPos;     // world position
  attribute vec4 iShape;   // size (sim units), rotation (deg), age (0..1), lifetime (s)
  attribute vec3 iColor;   // sRGB
  attribute vec3 iExtra;   // ray flag, phase, speed (sim units/s)

  uniform float uSimToWorld;
  uniform float uPlaneZ;   // sheet z of the plume (scene/footLine.ts)
  ${SHEET_GLSL}

  varying vec2  vUv;
  varying vec3 vSheetP;
  varying vec3  vColor;
  varying vec4  vShape;
  varying vec3  vExtra;

  void main() {
    float t = iShape.z;
  #ifdef FOG
    float grow = mix(0.59, 1.0, smoothstep(0.0, 0.1, t)) * (1.0 - 0.25 * smoothstep(0.41, 1.0, t));
  #else
    float grow = mix(0.483, 1.0, smoothstep(0.0, 0.1, t));
  #endif
    float a = -radians(iShape.y);
    vec2 c = position.xy * iShape.x * grow * uSimToWorld;
    vec2 r = vec2(c.x * cos(a) - c.y * sin(a), c.x * sin(a) + c.y * cos(a));
    // Camera-aligned billboard, rotated in the view plane.
    mat3 invViewRot = transpose(mat3(viewMatrix * uSheet));
    vec3 wp = iPos + vec3(0.0, 0.0, uPlaneZ) + invViewRot[0] * r.x + invViewRot[1] * r.y;
    vUv = position.xy + 0.5;
    vSheetP = wp;
    vColor = iColor;
    vShape = iShape;
    vExtra = iExtra;
    gl_Position = projectionMatrix * viewMatrix * uSheet * vec4(wp, 1.0);
  }
`

const OUTPUT_GLSL = /* glsl */ `
  uniform float uLinearTarget;
  vec4 particleOutput(vec3 rgb, float a) {
    // Low brightness pushes channels below 0; pow() of a negative is NaN,
    // which the bloom blur would then smear across the whole frame.
    rgb = max(rgb, vec3(0.0));
    if (uLinearTarget > 0.5) return vec4(pow(rgb, vec3(2.2)), pow(a, 1.5));
    return vec4(rgb, a);
  }
`

const DOT_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  varying vec2  vUv;
  varying vec3 vSheetP;
  varying vec3  vColor;
  varying vec4  vShape;
  varying vec3  vExtra;

  ${UNDER_LINE_GLSL}
  uniform float uDotSize;
  uniform float uRaySize;
  uniform float uRayWidth;
  uniform float uBrightness;
  uniform float uOpacity;
  uniform float uRayOpacity;
  uniform float uAdditive;
  uniform float uMotionTrail;
  uniform float uRise;
  ${OUTPUT_GLSL}

  // Soft glow with a slightly dimmer rim tint; fades to 0 at the quad edge.
  vec4 dotSprite(vec2 uv) {
    float r = length(uv - 0.5) * 2.0;
    float a = 0.9 * exp(-r * r * 4.5) * (1.0 - smoothstep(0.8, 1.0, r));
    return vec4(vec3(mix(0.66, 1.0, exp(-r * r * 4.0))), a);
  }

  // Thin filament: exponential cross-section, starting at the particle
  // and thinning toward its far end.
  float raySprite(vec2 uv) {
    float w = exp(-abs(uv.x - 0.5) / 0.03);
    float rise = smoothstep(0.44, 0.5, uv.y);
    float fall = mix(1.0, 0.3, smoothstep(0.55, 0.95, uv.y)) * (1.0 - smoothstep(0.93, 1.0, uv.y));
    return 0.624 * w * rise * fall;
  }

  void main() {
    if (underLine(vSheetP)) discard;
    float age = vShape.z;
    float size = vShape.x;
    float rayFlag = vExtra.x;
    float phase = vExtra.y;

    // The dot shrinks inside its quad after a quarter of its life and
    // fades out over the last 40 %.
    vec2 p = vUv - 0.5;
    vec2 q = p * (size / uDotSize);
    float env = 1.0;
    if (age > 0.25) q /= 1.0 - (age - 0.25) * 1.1111111;
    if (age > 0.6) env = 2.5 - 2.5 * age;
    vec2 tuv = q + 0.5;
    if (uMotionTrail > 0.5) {
      // Stretch the dot along its (pre-rotated) travel direction with speed.
      float travel = vExtra.z + uRise;
      if (travel > 0.5) {
        float s = min(2.0 * travel, 3.5);
        tuv = vec2(q.x * ((s - 1.0) * 0.12 + 1.0), q.y / s) + 0.5;
      }
    }
    vec4 dot = (tuv.x < 0.0 || tuv.y < 0.0 || tuv.x > 1.0 || tuv.y > 1.0) ? vec4(0.0) : dotSprite(tuv);
    float pa = env * dot.a * uOpacity;

    float ra = 0.0;
    if (rayFlag > 0.0 && uRaySize > 0.0) {
      // Ray length pulses with a per-particle phase.
      float f = fract(abs((age * 0.7 + phase) * 0.5));
      float tri = f > 0.5 ? 2.0 - f * 2.0 : f * 2.0;
      float len = tri * 0.66 + 0.33;
      vec2 ruv = vec2(clamp(p.x * (size / uRayWidth) + 0.5, 0.0, 1.0),
                      clamp(p.y * (size / (len * uRaySize)) + 0.5, 0.0, 1.0));
      ra = raySprite(ruv) * 2.0 * uRayOpacity * len * env;
      if (p.y < 0.0) ra *= max((vUv.y - 0.45) * 20.0, 0.0);
    }

    float a = pa + ra;
    if (a <= 0.0) discard;
    vec3 dotRgb = dot.rgb * (vColor + (1.0 - vColor) * uBrightness);
    if (uAdditive > 0.5) dotRgb *= 1.4;
    vec3 rgb = dotRgb * (pa / a) + vColor * (ra / a);
    gl_FragColor = particleOutput(rgb, max(pa, ra));
  }
`

const FOG_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  varying vec2  vUv;
  varying vec3 vSheetP;
  varying vec3  vColor;
  varying vec4  vShape;
  varying vec3  vExtra;

  ${UNDER_LINE_GLSL}
  uniform float uOpacity;
  uniform float uEnv; // 1 = the puff's own fade-in / out is vExtra.x (the star haze)
  ${OUTPUT_GLSL}

  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise3(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float fbm3(vec3 p) { return 0.55 * noise3(p) + 0.28 * noise3(p * 2.03) + 0.17 * noise3(p * 4.01); }

  void main() {
    if (underLine(vSheetP)) discard;
    float age = vShape.z;
    float elapsed = age * vShape.w;
    float seed = vExtra.y;
    // Round blob broken up by slowly churning fbm; fades over the last 10 %.
    float blob = 1.0 - smoothstep(0.05, 0.5, length(vUv - 0.5));
    float n = fbm3(vec3(vUv * 3.0, elapsed * 0.35 + seed * 7.0));
    float density = 1.15 * blob * smoothstep(0.35, 0.9, n * 0.75 + blob * 0.35);
    float fade = age > 0.9 ? 1.0 - (age - 0.9) * 10.0 : 1.0;
    float a = density * uOpacity * fade * 0.63 * (uEnv > 0.5 ? vExtra.x : 1.0);
    if (a <= 0.0) discard;
    gl_FragColor = particleOutput(vColor * 0.95, a);
  }
`

// Wisps (notes/wisps.ts): one ribbon per wisp, laid out in sim units on the
// CPU. A round glow is spread over the whole ribbon (dense in the middle,
// faint tips), added on top of everything else in the plume.
/** Sheet z of all of it: 0 in the picture from above. */
const planeU = { uPlaneZ: { value: 0 } }
/** Sim units per pixel at the reference scale (1280 px across the keyboard). */
const REF_SIM_PER_PX = SIM_KEYBOARD_WIDTH / 1280

const WISP_VERTEX_SHADER = /* glsl */ `
  attribute vec4 aColor;   // sRGB + alpha (life × trail)
  attribute vec2 aUv;      // along (0 = head .. 1 = tail), across (-1..1)
  uniform float uSimToWorld;
  uniform float uPlaneZ;   // sheet z of the plume (scene/footLine.ts)
  ${SHEET_GLSL}
  uniform float uHitY;
  varying vec2  vUv;
  varying vec4  vColor;
  varying vec3 vSheetP;
  varying vec2  vSim;
  void main() {
    vec3 wp = vec3(position.xy * uSimToWorld + vec2(0.0, uHitY), uPlaneZ);
    vUv = aUv;
    vSim = position.xy;
    vColor = aColor;
    vSheetP = wp;
    gl_Position = projectionMatrix * viewMatrix * uSheet * vec4(wp, 1.0);
  }
`

const WISP_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  varying vec2  vUv;
  varying vec4  vColor;
  varying vec3 vSheetP;
  varying vec2  vSim;
  ${UNDER_LINE_GLSL}
  uniform float uOpacity;
  ${OUTPUT_GLSL}
  // The glow spread over the whole ribbon (q = u, v from its centre, each
  // -0.5..0.5): a sharp exponential core plus a flatter shoulder, faded out at
  // the edge.
  float glow(vec2 q) {
    float r = length(q);
    float prof = 0.678 * exp(-r / 0.1396) + 0.2755 * exp(-pow(r / 0.1787, 4.0));
    return prof * (1.0 - smoothstep(0.42, 0.5, r));
  }
  // The same glow as a texture seen at mip level "lod" (the texture is 64 px;
  // a level averages 2^lod px blocks, plus the bilinear tent): 3x3 taps
  // with that standard deviation.
  float glowMip(vec2 q, float lod) {
    float d = 0.612 * exp2(lod) / 64.0;
    float acc = 0.0;
    for (int i = -1; i <= 1; i++)
      for (int j = -1; j <= 1; j++) acc += glow(q + vec2(float(i), float(j)) * d);
    return acc / 9.0;
  }
  void main() {
    if (underLine(vSheetP)) discard;
    vec2 q = vec2(vUv.x - 0.5, vUv.y * 0.5);
    // A ribbon a few pixels wide shows the texture heavily minified: the
    // filtering level follows the texel footprint of a pixel, measured at a
    // fixed reference scale (1280 px across the keyboard) so a preview and an
    // export at any resolution look the same.
    vec2 dx = dFdx(q);
    vec2 dy = dFdy(q);
    float texelsPerPx = 64.0 * max(length(dx), length(dy));
    float simPerPx = max(length(dFdx(vSim)), length(dFdy(vSim)));
    float lod = log2(max(texelsPerPx * (REF_SIM_PER_PX / max(simPerPx, 1e-6)), 1.0));
    lod = min(lod, 6.0);
    float lo = floor(lod);
    float g = mix(glowMip(q, lo), glowMip(q, lo + 1.0), lod - lo);
    float a = g * vColor.a * uOpacity;
    if (a <= 0.0) discard;
    gl_FragColor = particleOutput(vColor.rgb, min(a, 1.0));
  }
`

// Stars and their trail grains: camera-facing quads, one instance each.
// iPosSize = sim xy, quad size (the grain's core diameter for a grain), seed;
// iColor = sRGB + fade; iAux = (a star's twinkle phase or a grain's age, a
// star's closeness to burnout). Flicker is a pure function of those and the seed.
const SPECK_VERTEX_SHADER = /* glsl */ `
  attribute vec4 iPosSize;
  attribute vec4 iColor;
  attribute vec2 iAux;
  uniform float uSimToWorld;
  uniform float uPlaneZ;   // sheet z of the plume (scene/footLine.ts)
  ${SHEET_GLSL}
  uniform float uHitY;
  uniform float uMinPx;    // smallest core, in screen pixels
  uniform float uQuad;     // quad size as a multiple of the core
  uniform float uViewH;    // drawing height in pixels
  varying vec2  vUv;
  varying vec4  vColor;
  varying float vSeed;
  varying float vPhase;
  varying float vWarn;
  varying vec3 vSheetP;
  void main() {
    vec3 c = vec3(iPosSize.xy * uSimToWorld + vec2(0.0, uHitY), uPlaneZ);
    vec4 cc = projectionMatrix * viewMatrix * uSheet * vec4(c, 1.0);
    float px = 2.0 * cc.w / (projectionMatrix[1][1] * uViewH);
    float side = max(iPosSize.z * uSimToWorld, uMinPx * px) * uQuad;
    mat3 invViewRot = transpose(mat3(viewMatrix * uSheet));
    vec3 wp = c + invViewRot[0] * position.x * side + invViewRot[1] * position.y * side;
    vUv = position.xy * 2.0;
    vColor = iColor;
    vSeed = iPosSize.w;
    vPhase = iAux.x;
    vWarn = iAux.y;
    vSheetP = wp;
    gl_Position = projectionMatrix * viewMatrix * uSheet * vec4(wp, 1.0);
  }
`

const SPECK_COMMON_GLSL = /* glsl */ `
  precision highp float;
  varying vec2  vUv;
  varying vec4  vColor;
  varying float vSeed;
  varying float vPhase; // a star's twinkle phase (s), a grain's age (s)
  varying float vWarn; // 0..1: a star close to its burnout
  varying vec3 vSheetP;
  ${UNDER_LINE_GLSL}
  uniform float uTwinkle;
  uniform float uBrightness;
  uniform float uOpacity;
  ${OUTPUT_GLSL}
  float hash11(float n) {
    return fract(sin(n * 127.1 + 311.7) * 43758.5453);
  }
`

// A star: a small bright core, four long thin rays in a cross and four shorter
// ones on the diagonals, and a faint small halo (the soft glow around it is the haze puffs, see `SparklePool`). The quad is sized for the
// rays (about three core radii each way), the rays are drawn as thin
// gaussians whose width never drops below half a pixel sigma (`fwidth` of the
// quad's own coordinates), so they stay one anti-aliased pixel wide at any size
// instead of aliasing away. The twinkle is a slow smooth intensity signal that
// also moves the rays' lengths (see main).
const STAR_FRAGMENT_SHADER = /* glsl */ `
  ${SPECK_COMMON_GLSL}
  uniform float uCore;      // core radius multiplier
  uniform float uRays;      // ray count (evenly spaced, the first points up)
  uniform float uRayRandom; // 0..1 spread of each ray's own length
  // Smooth noise in [-1, 1], a new random value per unit of x.
  float noise1(float x) {
    float i = floor(x);
    float f = x - i;
    return mix(hash11(i), hash11(i + 1.0), f * f * (3.0 - 2.0 * f)) * 2.0 - 1.0;
  }
  // One ray: thin gaussian across, tapering to a point along, on the +dir side only.
  float rayOne(vec2 p, vec2 dir, float len, float sigma) {
    float along = dot(p, dir);
    float across = dot(p, vec2(-dir.y, dir.x));
    float t = max(along, 0.0) / max(len, 1e-3);
    return exp(-0.5 * across * across / (sigma * sigma)) * pow(max(0.0, 1.0 - t), 1.2) * step(0.0, along);
  }
  void main() {
    if (underLine(vSheetP)) discard;
    // Smooth, irregular per-star intensity: three layers of value noise (about 1, 2.7 and 6 new values a
    // second at speed 1, so no rhythm), shaped so it hovers, dips low (almost out for a moment, always a
    // smooth curve) and now and then flares. Close to its burnout the dips deepen and quicken.
    // Pure function of the star's phase (integrated by the pool, so a change of rate never jumps) and its seed.
    float t = vPhase;
    float sd = vSeed;
    float n1 = noise1(t * 1.1 + sd * 61.0);
    float n2 = noise1(t * 2.7 + sd * 23.0);
    float n3 = noise1(t * 6.1 + sd * 77.0);
    float b = clamp(0.5 + 0.56 * (0.5 * n1 + 0.32 * n2 + 0.18 * n3), 0.0, 1.0);
    float flare = pow(max(0.0, noise1(t * 0.8 + sd * 50.0)), 6.0);
    float lvl = 2.0 * pow(b, 2.4) + 0.5 * flare;
    float depth = clamp(uTwinkle * (1.0 + 0.6 * vWarn), 0.0, 1.0);
    float tw = max(0.0, mix(1.0, lvl, depth));
    // The rays' length follows it more than the core's brightness does.
    float rayK = mix(1.0, clamp(0.25 + 0.8 * lvl, 0.2, 1.3), depth);
    // A fading star (its alpha falls) loses its rays before its core.
    rayK *= smoothstep(0.0, 0.7, vColor.a);
    vec2 q = vUv;
    float r2 = dot(q, q);
    float px = max(fwidth(q.x), 1e-4); // quad units per screen pixel
    float cr = max(0.135 * uCore, 0.6 * px); // never below ~1 px, so a tiny core stays a visible, anti-aliased point
    float core = exp(-pow(sqrt(r2) / cr, 3.0));
    float sigma = max(0.032, 0.55 * px);
    // Evenly spaced rays; with an even count they alternate long / short (8 = four long on the
    // axes and four shorter diagonals), an odd count has them all long. A long ray is a little
    // longer pointing up than sideways. Each ray has its own seeded length factor (uRayRandom) that
    // also drifts slowly, and all follow the twinkle.
    float rays = 0.0;
    float whiteRays = 0.0;
    int n = int(clamp(uRays + 0.5, 0.0, 16.0));
    bool alt = (n - (n / 2) * 2) == 0 && n > 4;
    for (int k = 0; k < 16; k++) {
      if (k >= n) break;
      float ang = 1.5707963 - 6.2831853 * float(k) / float(n);
      vec2 dir = vec2(cos(ang), sin(ang));
      bool short_ = alt && (k - (k / 2) * 2) == 1;
      float len = mix(0.78, 0.95, abs(dir.y)) * (short_ ? 0.62 : 1.0);
      float h1 = hash11(float(k) * 7.31 + sd * 131.0);
      float h2 = hash11(float(k) * 3.17 + sd * 57.0);
      float rnd = 1.0 + uRayRandom * ((h1 - 0.5) * 1.4 + 0.25 * sin(t * (0.5 + 1.2 * h2) + 6.2831853 * h1));
      float wob = rayK + 0.08 * (n2 - n1) * uTwinkle * (h2 - 0.5) * 2.0;
      float r = rayOne(q, dir, len * clamp(wob, 0.2, 1.3) * max(rnd, 0.15), sigma) * (short_ ? 1.0 : 1.1);
      rays += r;
      whiteRays += r * (short_ ? 0.4 : 0.7);
    }
    float a = 1.0 * core + (0.1 * exp(-r2 / 0.03) + 0.04 * exp(-r2 / 0.1)) * uCore * uCore + rays;
    float white = clamp(core + whiteRays, 0.0, 1.0);
    a *= tw * uBrightness * vColor.a * uOpacity;
    if (a <= 0.002) discard;
    vec3 rgb = mix(vColor.rgb, vec3(1.0), 0.15 + 0.5 * white);
    gl_FragColor = particleOutput(rgb, min(a, 1.0));
  }
`

// A trail grain: a tiny bright dot that flashes on and off in steps of its own length
// (1/36 to 1/20 s; on for a frame or two, a quarter of the time at full twinkle), a few of them
// with a little cross.
const GRAIN_FRAGMENT_SHADER = /* glsl */ `
  ${SPECK_COMMON_GLSL}
  uniform float uQuad;
  void main() {
    if (underLine(vSheetP)) discard;
    vec2 q = vUv;
    float len = length(q);
    float rr = len * 0.5 * uQuad; // in core diameters
    float core = exp(-rr * rr * 14.0);
    float halo = 0.1 * exp(-rr * rr * 1.5);
    float on = step(1.0 - mix(1.0, 0.28, uTwinkle), hash11(floor(vPhase * mix(20.0, 36.0, fract(vSeed * 7.3)) + vSeed * 9.1) + vSeed * 131.0));
    float glint = step(0.78, fract(vSeed * 13.7));
    float cross = (exp(-abs(q.y) * 22.0) * pow(max(0.0, 1.0 - abs(q.x)), 1.6) + exp(-abs(q.x) * 22.0) * pow(max(0.0, 1.0 - abs(q.y)), 1.6)) * glint * 0.9;
    float a = (1.0 * (core + halo) + cross) * on;
    a *= (1.0 - smoothstep(0.8, 1.0, max(abs(q.x), abs(q.y)))) * vColor.a * uOpacity * uBrightness;
    if (a <= 0.002) discard;
    vec3 rgb = mix(vColor.rgb, vec3(1.0), 0.35 * core + 0.7 * cross);
    gl_FragColor = particleOutput(rgb, min(a, 1.0));
  }
`

const ADDITIVE_BLEND = {
  transparent: true,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.SrcAlphaFactor,
  blendDst: THREE.OneFactor,
  // Additive light: leave the destination alpha alone (see createBatch).
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
  toneMapped: false,
} as const

const tmpSize = new THREE.Vector2()
/** Pixel height of whatever the renderer is drawing into right now. */
function targetHeight(renderer: THREE.WebGLRenderer) {
  return renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(tmpSize).y
}

const topV = new THREE.Vector3()
const topDir = new THREE.Vector3()
/** Height of the picture over the hit line on the note plane (x = 0), as if the notes lay in the plane of the keys: their angle changes no size. */
function heightOverLine(camera: THREE.Camera): number {
  if (!cameraIsClassic()) return noteArea()
  topV.set(0, 1, 0.5).unproject(camera)
  topDir.copy(topV).sub(camera.position)
  const k = Math.abs(topDir.z) < 1e-6 ? 1 : -camera.position.z / topDir.z
  return camera.position.y + topDir.y * k - NOTE_HIT_Y
}

/** Smallest ribbon buffer set, in vertices (grown by doubling as wisps need). */
const WISP_MIN_VERTS = 4096
/**
 * How many buffer sets the ribbons rotate through. They are rewritten every frame, and writing a
 * buffer the GPU may still be reading makes the driver (ANGLE / Metal) stall the draw (30-40 ms for
 * a handful of triangles at a retina size); each frame writes the set the GPU finished with before.
 */
const WISP_BUFFER_SETS = 3

function createWispMesh(pool: WispPool) {
  const maxVerts = pool.capacity * pool.maxPoints * 2
  const makeBuffers = (verts: number) => {
    const geometry = new THREE.BufferGeometry()
    const attr = (itemSize: number) =>
      new THREE.BufferAttribute(new Float32Array(verts * itemSize), itemSize).setUsage(THREE.DynamicDrawUsage)
    const pos = attr(2)
    const uv = attr(2)
    const color = attr(4)
    // Two triangles per segment, one segment per vertex pair: under 3 indices per vertex.
    const index = new THREE.BufferAttribute(new Uint32Array(verts * 3), 1).setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('position', pos)
    geometry.setAttribute('aUv', uv)
    geometry.setAttribute('aColor', color)
    geometry.setIndex(index)
    geometry.setDrawRange(0, 0)
    // xy-only positions: pin the bounds (three's own would read a missing z as NaN).
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1000)
    return { geometry, pos, uv, color, index }
  }
  let capacity = WISP_MIN_VERTS
  let sets = Array.from({ length: WISP_BUFFER_SETS }, () => makeBuffers(capacity))
  let turn = 0
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSimToWorld: { value: SIM_TO_WORLD },
      ...sheetU,
      ...planeU,
      uHitY: { value: NOTE_HIT_Y },
      uOpacity: { value: 0 },
      uLinearTarget: { value: 0 },
    },
    vertexShader: WISP_VERTEX_SHADER,
    fragmentShader: WISP_FRAGMENT_SHADER.replace('REF_SIM_PER_PX', REF_SIM_PER_PX.toFixed(8)),
    side: THREE.DoubleSide,
    ...ADDITIVE_BLEND,
  })
  const mesh = new THREE.Mesh(sets[0].geometry, material)
  mesh.frustumCulled = false
  mesh.raycast = () => {}
  mesh.onBeforeRender = (renderer) => {
    material.uniforms.uLinearTarget.value = isLinearTarget(renderer.getRenderTarget()) ? 1 : 0
  }
  /** Rebuild the ribbons from the pool into the next buffer set and flag what changed for upload. */
  const update = (p: WispParams | null) => {
    // Grow before filling (a ribbon has at most maxPoints * 2 vertices), so no wisp is dropped.
    const need = p ? Math.min(maxVerts, pool.count * pool.maxPoints * 2) : 0
    if (need > capacity) {
      while (capacity < need) capacity *= 2
      capacity = Math.min(capacity, maxVerts)
      for (const s of sets) s.geometry.dispose()
      sets = Array.from({ length: WISP_BUFFER_SETS }, () => makeBuffers(capacity))
    }
    turn = (turn + 1) % WISP_BUFFER_SETS
    const { geometry, pos, uv, color, index } = sets[turn]
    mesh.geometry = geometry
    const idx = index.array as Uint32Array
    const n =
      p && pool.count > 0
        ? pool.fillRibbons(p, pos.array as Float32Array, uv.array as Float32Array, color.array as Float32Array, idx)
        : 0
    geometry.setDrawRange(0, n)
    if (n === 0) return
    let maxIndex = 0
    for (let i = 0; i < n; i++) if (idx[i] > maxIndex) maxIndex = idx[i]
    const nv = maxIndex + 1
    for (const a of [pos, uv, color]) {
      a.clearUpdateRanges()
      a.addUpdateRange(0, nv * a.itemSize)
      a.needsUpdate = true
    }
    index.clearUpdateRanges()
    index.addUpdateRange(0, n)
    index.needsUpdate = true
  }
  return {
    mesh,
    material,
    update,
    dispose: () => {
      for (const s of sets) s.geometry.dispose()
      material.dispose()
    },
  }
}

/** Instanced camera-facing quads for the stars or trail grains (see SPECK_VERTEX_SHADER). */
function createSpeckBatch(capacity: number, fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
  const base = new THREE.PlaneGeometry(1, 1)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = base.index
  geometry.setAttribute('position', base.getAttribute('position'))
  base.dispose()
  const attr = () =>
    new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.DynamicDrawUsage)
  const pos = attr()
  const col = attr()
  const aux = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('iPosSize', pos)
  geometry.setAttribute('iColor', col)
  geometry.setAttribute('iAux', aux)
  geometry.instanceCount = 0
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSimToWorld: { value: SIM_TO_WORLD },
      ...sheetU,
      ...planeU,
      uHitY: { value: NOTE_HIT_Y },
      uLinearTarget: { value: 0 },
      uTwinkle: { value: 0 },
      uBrightness: { value: 1 },
      uOpacity: { value: 0 },
      uMinPx: { value: 0 },
      uQuad: { value: 1 },
      uViewH: { value: 1080 },
      ...uniforms,
    },
    vertexShader: SPECK_VERTEX_SHADER,
    fragmentShader,
    ...ADDITIVE_BLEND,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  mesh.raycast = () => {}
  mesh.onBeforeRender = (renderer) => {
    material.uniforms.uLinearTarget.value = isLinearTarget(renderer.getRenderTarget()) ? 1 : 0
    material.uniforms.uViewH.value = targetHeight(renderer)
  }
  const commit = (n: number) => {
    geometry.instanceCount = n
    for (const a of [pos, col, aux]) {
      a.clearUpdateRanges()
      if (n > 0) {
        a.addUpdateRange(0, n * a.itemSize)
        a.needsUpdate = true
      }
    }
  }
  return {
    mesh,
    material,
    pos: pos.array as Float32Array,
    col: col.array as Float32Array,
    aux: aux.array as Float32Array,
    commit,
    dispose: () => {
      geometry.dispose()
      material.dispose()
    },
  }
}

/** Instanced quad batch mirroring one sim pool on the GPU. */
function createBatch(capacity: number, fragmentShader: string, uniforms: Record<string, THREE.IUniform>, fog: boolean) {
  const base = new THREE.PlaneGeometry(1, 1)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = base.index
  geometry.setAttribute('position', base.getAttribute('position'))
  base.dispose()
  const attr = (itemSize: number) =>
    new THREE.InstancedBufferAttribute(new Float32Array(capacity * itemSize), itemSize).setUsage(THREE.DynamicDrawUsage)
  const pos = attr(3)
  const shape = attr(4)
  const color = attr(3)
  const extra = attr(3)
  geometry.setAttribute('iPos', pos)
  geometry.setAttribute('iShape', shape)
  geometry.setAttribute('iColor', color)
  geometry.setAttribute('iExtra', extra)
  geometry.instanceCount = 0
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSimToWorld: { value: SIM_TO_WORLD },
      ...sheetU,
      ...planeU,
      uHitY: { value: NOTE_HIT_Y },
      uLinearTarget: { value: 0 },
      ...uniforms,
    },
    defines: fog ? { FOG: '' } : {},
    vertexShader: VERTEX_SHADER,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    // Destination alpha must stay opaque: with SrcAlpha here the bloom
    // composer's target ends up translucent under every particle and the
    // canvas composites them darker against the page.
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    toneMapped: false,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  // Bloom renders the scene into a linear target, bloom off straight onto
  // the sRGB canvas — pick the matching output transform per draw.
  mesh.onBeforeRender = (renderer) => {
    material.uniforms.uLinearTarget.value = isLinearTarget(renderer.getRenderTarget()) ? 1 : 0
  }
  const attrs = [pos, shape, color, extra]
  /** Flag the first `n` instances for upload (the rest of the buffer is stale and not drawn). */
  const commit = (n: number) => {
    geometry.instanceCount = n
    for (const a of attrs) {
      a.clearUpdateRanges()
      if (n > 0) {
        a.addUpdateRange(0, n * a.itemSize)
        a.needsUpdate = true
      }
    }
  }
  return {
    mesh,
    material,
    pos: pos.array as Float32Array,
    shape: shape.array as Float32Array,
    color: color.array as Float32Array,
    extra: extra.array as Float32Array,
    commit,
    dispose: () => {
      geometry.dispose()
      material.dispose()
    },
  }
}

type Batch = ReturnType<typeof createBatch>

/** Copy a sim pool into its batch's instance buffers (sim units → world). */
function upload(pool: ParticleSim['dots'], batch: Batch, hitY: number) {
  const n = pool.count
  const { pos, shape, color, extra } = batch
  for (let i = 0; i < n; i++) {
    const i3 = i * 3, i4 = i * 4
    pos[i3] = pool.x[i] * SIM_TO_WORLD
    pos[i3 + 1] = hitY + pool.y[i] * SIM_TO_WORLD
    pos[i3 + 2] = pool.z[i] * SIM_TO_WORLD
    shape[i4] = pool.size[i]
    shape[i4 + 1] = pool.rot[i]
    shape[i4 + 2] = pool.age[i] / pool.life[i]
    shape[i4 + 3] = pool.life[i]
    color[i3] = pool.r[i]
    color[i3 + 1] = pool.g[i]
    color[i3 + 2] = pool.b[i]
    extra[i3] = pool.ray[i]
    extra[i3 + 1] = pool.phase[i]
    extra[i3 + 2] = Math.hypot(pool.vx[i], pool.vy[i], pool.vz[i])
  }
  batch.commit(n)
}

export function HitParticles() {
  const settings = useSettingsSlice(HIT_PARTICLES_KEYS)

  const sim = useMemo(() => new ParticleSim(), [])
  const fogBatch = useMemo(
    () => createBatch(sim.fog.capacity, FOG_FRAGMENT_SHADER, { uOpacity: { value: 0 }, uEnv: { value: 0 } }, true),
    [sim],
  )
  const dotBatch = useMemo(
    () =>
      createBatch(
        sim.dots.capacity,
        DOT_FRAGMENT_SHADER,
        {
          uDotSize: { value: 0 },
          uRaySize: { value: 0 },
          uRayWidth: { value: 0 },
          uBrightness: { value: 0 },
          uOpacity: { value: 0 },
          uRayOpacity: { value: 0 },
          uAdditive: { value: 0 },
          uMotionTrail: { value: 0 },
          uRise: { value: 0 },
        },
        false,
      ),
    [sim],
  )
  const wisps = useMemo(() => new WispPool(), [])
  const sparkles = useMemo(() => {
    const w = new SparkleSet()
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__nfSparkles = w
    return w
  }, [])
  // A real pause freezes what is in flight where it is; what the user starts while paused moves normally.
  useEffect(
    () =>
      onFreezeChange((frozen) => {
        if (frozen) {
          sim.freeze()
          wisps.freeze()
          sparkles.freeze()
        } else {
          sim.thaw()
          wisps.thaw()
          sparkles.thaw()
        }
      }),
    [sim, wisps, sparkles],
  )
  const wispMesh = useMemo(() => createWispMesh(wisps), [wisps])
  const starBatch = useMemo(
    () => createSpeckBatch(sparkles.starCapacity, STAR_FRAGMENT_SHADER, { uMinPx: { value: 24 }, uCore: { value: 1 }, uRays: { value: 8 }, uRayRandom: { value: 0 } }),
    [sparkles],
  )
  // The stars' haze: a second instance of the fog batch (same shader), fed by the sparkle pool.
  const hazeBatch = useMemo(
    () => createBatch(sparkles.hazeCapacity, FOG_FRAGMENT_SHADER, { uOpacity: { value: 0 }, uEnv: { value: 1 } }, true),
    [sparkles],
  )
  const grainBatch = useMemo(
    () => createSpeckBatch(sparkles.grainCapacity, GRAIN_FRAGMENT_SHADER, { uMinPx: { value: 1.5 }, uQuad: { value: 5 } }),
    [sparkles],
  )
  const wispParams = useMemo<WispParams>(
    () => ({ count: 0, speed: 1, life: 1, length: 1, width: 1, wobble: 1 }),
    [],
  )
  const sparkleParams = useMemo<SparkleParams>(
    () => ({ h: 5, starChance: 0, starSpeed: 1, starSideways: 0, starWander: 1, starBurnout: 1, starBurnoutVariation: 1, starSpeedSpread: 0, starSpeedChange: 0, starSpeedChangeRate: 1, starTwinkleSpeed: 1, haze: 0, trail: 0, trailLife: 1, trailDrift: 1 }),
    [],
  )
  useEffect(
    () => () => {
      wispMesh.dispose()
      starBatch.dispose()
      grainBatch.dispose()
    },
    [wispMesh, starBatch, grainBatch],
  )
  useEffect(() => () => fogBatch.dispose(), [fogBatch])
  useEffect(() => () => hazeBatch.dispose(), [hazeBatch])
  useEffect(() => () => dotBatch.dispose(), [dotBatch])

  const group = useMemo(() => {
    const g = new THREE.Group()
    // Drawn after the falling notes (renderOrder 2) so the plume stays
    // visible over them, but before the landing flashes (3).
    fogBatch.mesh.renderOrder = 2.5
    dotBatch.mesh.renderOrder = 2.5
    wispMesh.mesh.renderOrder = 2.5
    starBatch.mesh.renderOrder = 2.5
    grainBatch.mesh.renderOrder = 2.5
    hazeBatch.mesh.renderOrder = 2.5
    // Same renderOrder, same object position → three falls back to
    // creation order, so adding fog first keeps it underneath.
    g.add(fogBatch.mesh, hazeBatch.mesh, dotBatch.mesh, wispMesh.mesh, grainBatch.mesh, starBatch.mesh)
    return g
  }, [fogBatch, hazeBatch, dotBatch, wispMesh, grainBatch, starBatch])

  const heldCount = useMemo(() => new Uint8Array(KEY_COUNT), [])
  // Track index of the most recent note-on per key (-1 = no track /
  // live input). Read at emission time to look up the per-track tint
  // — gives the particle plume the same colour as the falling note
  // that triggered it.
  const lastTrack = useMemo(() => {
    const a = new Int32Array(KEY_COUNT)
    a.fill(-1)
    return a
  }, [])
  // Song note id of that note-on (-1 = live input), for per-note random colours.
  const lastNoteId = useMemo(() => {
    const a = new Int32Array(KEY_COUNT)
    a.fill(-1)
    return a
  }, [])
  const colorResolver = useMemo(() => new NoteColorResolver(), [])
  // Song time of that note-on (the wisps' sway field runs on it).
  const noteSongTime = useMemo(() => new Float64Array(KEY_COUNT), [])
  // The wisp voice of each key being emitted from.
  const wispVoices = useMemo<(WispVoice | null)[]>(() => new Array(KEY_COUNT).fill(null), [])
  // The same press's hit-particle voice.
  const particleVoices = useMemo<(ParticleVoice | null)[]>(() => new Array(KEY_COUNT).fill(null), [])
  // The song's notes on the timeline clock, per key: what a rebuild after a seek plays into the pools.
  const song = useStore((s) => s.song)
  const mapSettings = useSettingsSlice(NOTE_MAP_KEYS)
  const keyNotes = useMemo(() => {
    if (!song) return null
    const mapped = mapSongNotes(song, {
      speedMap: buildSpeedMap(mapSettings.midiSpeedAutomation),
      midiOffsetSec: mapSettings.midiOffsetSec,
      trimStartSec: mapSettings.midiTrimStartSec,
      trimEndSec: mapSettings.midiTrimEndSec ?? song.duration,
      transpose: mapSettings.transpose,
    })
    return indexNotes(toRebuildNotes(mapped))
  }, [song, mapSettings])
  const keyNotesRef = useRef(keyNotes)
  keyNotesRef.current = keyNotes
  // Seek tracking (see the rebuild in the frame): the song time last frame, whether a rebuild is due, and the cost of one.
  const seekState = useRef({ lastT: null as number | null, wasPlaying: false, force: true, lastRebuildMs: -1e9, fineMs: 0, fineDueMs: 0 })
  // Set on note-on; the next emission for that key is the press burst.
  const pendingBurst = useMemo(() => new Uint8Array(KEY_COUNT), [])
  // Per-key timestamp of the most recent note-on, used to enforce a
  // minimum sustained emission window matching the falling-note
  // `noteMinLength` — staccato notes still spawn particles for as long
  // as the visual bar is on screen, so the key glow, the bar, and the
  // particles all have synchronised durations. -Infinity = no past note.
  const noteOnTime = useMemo(() => {
    const a = new Float32Array(KEY_COUNT)
    a.fill(-Infinity)
    return a
  }, [])
  const lastFrame = useRef(now())
  const lastEpoch = useRef(clockEpoch())
  const colorVec = useMemo(() => new THREE.Color(), [])
  const source = useMemo<EmitSource>(() => ({ x: 0, halfWidth: 0, y: 0, halfHeight: 0, r: 0, g: 0, b: 0 }), [])

  const liveHeld = useMemo(() => new Uint8Array(KEY_COUNT), [])
  useEffect(
    () =>
      audioEngine.addLiveListener((ev) => {
        if (ev.type !== 'noteOn' && ev.type !== 'noteOff') return
        const idx = ev.midi - MIDI_MIN
        if (idx < 0 || idx >= KEY_COUNT) return
        liveHeld[idx] = ev.type === 'noteOn' ? liveHeld[idx] + 1 : Math.max(0, liveHeld[idx] - 1)
      }),
    [liveHeld],
  )

  useEffect(() => {
    const off = audioEngine.addKeyListener((ev) => {
      const idx = ev.midi - MIDI_MIN
      if (idx < 0 || idx >= KEY_COUNT) return
      if (ev.type === 'on') {
        heldCount[idx]++
        lastTrack[idx] = ev.track ?? -1
        lastNoteId[idx] = ev.id ?? -1
        noteSongTime[idx] = ev.songTime
        pendingBurst[idx] = 1
        noteOnTime[idx] = now()
      } else {
        heldCount[idx] = Math.max(0, heldCount[idx] - 1)
      }
    })
    return off
  }, [heldCount, lastTrack, lastNoteId, noteSongTime, pendingBurst, noteOnTime])

  // Active "death emitters" — each death event spawns one of these and it
  // emits particles for DEATH_EMIT_DURATION using the same per-frame rate
  // a held key would, scattered over the deleted note's rectangle.
  type DeathEmitter = {
    note: DyingNote
    startTime: number
    wisps?: WispVoice
    puff?: ParticleVoice
  }
  const deathEmittersRef = useRef<DeathEmitter[]>([])
  useEffect(() => {
    const off = noteDeathFx.subscribe((d) => {
      deathEmittersRef.current.push({ note: d, startTime: now() })
    })
    return off
  }, [])

  useFrame(({ camera }) => {
    const nowSec = now()

    // The offline exporter swaps `now()` for a virtual clock that
    // restarts at 0 (see `clockEpoch`). Every timestamp below is from
    // the previous epoch, so drop the pool and re-anchor instead of
    // integrating across the discontinuity, and so keys played live
    // right before Export don't read as "just struck" in the render.
    const epoch = clockEpoch()
    if (epoch !== lastEpoch.current) {
      lastEpoch.current = epoch
      lastFrame.current = nowSec
      sim.clear()
      wisps.clear()
      sparkles.clear()
      wispVoices.fill(null)
      particleVoices.fill(null)
      seekState.current.force = true
      seekState.current.lastT = null
      noteOnTime.fill(-Infinity)
      pendingBurst.fill(0)
      deathEmittersRef.current.length = 0
    }

    // Clamped at both ends: the upper bound absorbs backgrounded-tab
    // gaps, the lower one is a guard against any other source of
    // backwards time (the epoch reset above already handles the
    // exporter's handoff).
    const dt = Math.min(0.05, Math.max(0, nowSec - lastFrame.current))
    lastFrame.current = nowSec

    // Pin-resolved settings for every animatable particle parameter;
    // the on/off switches are non-animatable and read the React slice.
    // Zero pins ⇒ `rs` is the live settings object by reference.
    const rs = getResolvedSettings()
    const wispsEnabled = settings.particleWispsEnabled && settings.particlesEnabled
    const wispsOn = wispsEnabled && rs.particleWispOpacity > 0 && rs.particleWispCount > 0
    wispParams.count = rs.particleWispCount
    wispParams.speed = rs.particleWispSpeed
    wispParams.life = Math.max(0.05, rs.particleWispLife)
    wispParams.length = Math.max(0.05, rs.particleWispLength)
    wispParams.width = rs.particleWispWidth
    wispParams.wobble = rs.particleWispWobble
    // Stars and their trail: speeds and heights are in note-area heights (hit line to
    // the picture's top), so they follow the framing like the floating lights.
    const starsOn =
      settings.particlesEnabled && settings.particleStarsEnabled && rs.particleStarChance > 0
    camera.updateMatrixWorld()
    planeU.uPlaneZ.value = onSheetZ(0)
    sparkleParams.h = Math.max(0.5, heightOverLine(camera)) / SIM_TO_WORLD
    sparkleParams.starChance = starsOn ? rs.particleStarChance : 0
    sparkleParams.starSpeed = Math.max(0.05, rs.particleStarSpeed)
    sparkleParams.starSideways = rs.particleStarSideways
    sparkleParams.starWander = Math.max(0, rs.particleStarWander)
    sparkleParams.starBurnout = Math.max(0, rs.particleStarBurnout)
    sparkleParams.starBurnoutVariation = Math.max(0, rs.particleStarBurnoutVariation)
    sparkleParams.starSpeedSpread = Math.max(0, rs.particleStarSpeedSpread)
    sparkleParams.starSpeedChange = Math.min(1, Math.max(0, rs.particleStarSpeedChange))
    sparkleParams.starSpeedChangeRate = Math.max(0.05, rs.particleStarSpeedChangeRate)
    sparkleParams.starTwinkleSpeed = Math.max(0.05, rs.particleStarTwinkleSpeed)
    sparkleParams.haze = starsOn ? Math.max(0, rs.particleStarHaze) : 0
    sparkleParams.trail = Math.max(0, rs.particleStarTrail)
    sparkleParams.trailLife = Math.max(0.05, rs.particleStarTrailLife)
    sparkleParams.trailDrift = Math.max(0, rs.particleStarTrailDrift)
    // Draw every wisp layer from its pool (each a no-op when it is off or empty).
    const drawWisps = () => {
      const wu = wispMesh.material.uniforms
      wu.uOpacity.value = rs.particleWispOpacity
      wu.uHitY.value = NOTE_HIT_Y
      wispMesh.update(wispsEnabled ? wispParams : null)
      const whiten = rs.particleSparkleWhiten
      const su = starBatch.material.uniforms
      su.uOpacity.value = 1
      su.uBrightness.value = rs.particleStarBrightness
      su.uTwinkle.value = rs.particleStarTwinkle
      su.uCore.value = Math.max(0.01, rs.particleStarCore)
      su.uRays.value = settings.particleStarRays
      su.uRayRandom.value = Math.min(1, Math.max(0, rs.particleStarRayRandom))
      su.uHitY.value = NOTE_HIT_Y
      starBatch.commit(
        starsOn
          ? sparkles.fillStars(Math.max(0.05, rs.particleStarSize), whiten, starBatch.pos, starBatch.col, starBatch.aux)
          : 0,
      )
      const hu = hazeBatch.material.uniforms
      hu.uOpacity.value = starsOn ? rs.particleStarHaze : 0
      hu.uHitY.value = NOTE_HIT_Y
      const hz = hazeBatch
      const nh = starsOn && rs.particleStarHaze > 0 ? sparkles.fillHaze(whiten, hz.pos, hz.shape, hz.color, hz.extra) : 0
      for (let i = 0; i < nh; i++) {
        hz.pos[i * 3] *= SIM_TO_WORLD
        hz.pos[i * 3 + 1] = NOTE_HIT_Y + hz.pos[i * 3 + 1] * SIM_TO_WORLD
      }
      hz.commit(nh)
      const du = grainBatch.material.uniforms
      du.uOpacity.value = 1
      du.uTwinkle.value = rs.particleStarTrailTwinkle
      du.uHitY.value = NOTE_HIT_Y
      grainBatch.commit(sparkles.fillTrail(Math.max(0.05, rs.particleStarTrailSize), whiten, grainBatch.pos, grainBatch.col, grainBatch.aux))
    }

    if (!settings.particlesEnabled) {
      if (sim.alive > 0) sim.clear()
      if (wisps.count > 0) wisps.clear()
      if (!sparkles.idle) sparkles.clear()
      deathEmittersRef.current.length = 0
      fogBatch.commit(0)
      dotBatch.commit(0)
      drawWisps()
      return
    }
    if (!wispsEnabled && wisps.count > 0) wisps.clear()

    const params: ParticleParams = {
      dotCount: rs.particleDotCount,
      dotSize: rs.particleDotSize,
      life: Math.max(0.01, rs.particleLife),
      rise: rs.particleRise,
      spread: rs.particleSpread,
      emitterWidth: rs.particleEmitterWidth,
      flowStrength: rs.particleFlowStrength,
      flowX: rs.particleFlowX,
      flowY: rs.particleFlowY,
      flowZ: rs.particleFlowZ,
      flowOctaves: settings.particleFlowOctaves,
      flowOctaveScale: rs.particleFlowOctaveScale,
      flowOctaveGain: rs.particleFlowOctaveGain,
      flowFrequency: rs.particleFlowFrequency,
      flowEvolution: rs.particleFlowEvolution,
      flowFollow: rs.particleFlowFollow,
      launchSpeed: rs.particleLaunchSpeed,
      randomDirection: rs.particleRandomDirection,
      randomSpeed: rs.particleRandomSpeed,
      airFriction: rs.particleAirFriction,
      gravityCurl: rs.particleGravityCurl,
      twirl: rs.particleTwirl,
      twirlVariance: rs.particleTwirlVariance,
      motionTrail: settings.particleMotionTrail,
      raysEnabled: settings.particleRaysEnabled,
      rayLength: rs.particleRayLength,
      rayAngle: rs.particleRayAngle,
      raySpread: rs.particleRaySpread,
      fogEnabled: settings.particleFogEnabled && rs.particleFogOpacity > 0,
      fogCount: rs.particleFogCount,
    }

    const additive = settings.particleBlending === 'additive'
    const dotSize = params.dotSize * DOT_SIZE_SCALE
    const rayLength = Math.max(params.rayLength, 1)
    const dotMaterial = dotBatch.material
    const du = dotMaterial.uniforms
    du.uDotSize.value = Math.max(dotSize, 1e-6)
    du.uRaySize.value = params.raysEnabled && params.rayLength > 0 ? params.rayLength * RAY_SIZE_SCALE : 0
    du.uRayWidth.value = Math.max(2 * dotSize, 0.8) * ((rayLength - 1) * 0.2 + 1)
    // Additive blending already brightens overlaps, so the alpha mode
    // gets a fixed lift toward white instead.
    du.uBrightness.value = rs.particleDotBrightness - (additive ? 1 : 0.7)
    du.uOpacity.value = rs.particleDotOpacity
    du.uRayOpacity.value = params.raysEnabled ? rs.particleRayOpacity : 0
    du.uAdditive.value = additive ? 1 : 0
    du.uMotionTrail.value = params.motionTrail ? 1 : 0
    du.uRise.value = params.rise * RISE_SCALE
    const blendDst = additive ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor
    if (dotMaterial.blendDst !== blendDst) {
      dotMaterial.blendDst = blendDst
      dotMaterial.needsUpdate = true
    }
    du.uHitY.value = NOTE_HIT_Y
    fogBatch.material.uniforms.uOpacity.value = settings.particleFogEnabled ? rs.particleFogOpacity : 0
    fogBatch.material.uniforms.uHitY.value = NOTE_HIT_Y

    const hitY = NOTE_HIT_Y
    // Minimum emission duration in seconds, derived from the falling-note
    // `noteMinLength` (world units) using the same fall-distance ↔ time
    // conversion FallingNotes uses. Recomputed per frame so changes to
    // camera / keyboard / fall duration take effect immediately, including
    // for notes already in their min-emit window.
    const minEmitPerLength = rs.fallDurationSec / fallDistance()
    const minLength = Math.max(0, rs.noteMinLength)
    // labelled notes are drawn at least as long as their label
    const labelSettings = {
      noteLabelsEnabled: settings.noteLabelsEnabled,
      noteLabelContent: settings.noteLabelContent,
      noteLabelFormat: settings.noteLabelFormat,
      noteLabelAccidental: settings.noteLabelAccidental,
      noteLabelSize: rs.noteLabelSize,
      noteLabelOutlineWidth: rs.noteLabelOutlineWidth,
    }

    // Particles take their note's colour, resolved exactly like
    // FallingNotes (notes/noteColor.ts; live input has no track / id).
    // sRGB — see the blending note at the top.
    // Or the explicit particleColor when not following.
    const follow = settings.particleColorFollowNote
    if (follow) colorResolver.update(rs)
    else colorVec.set(rs.particleColor)
    const fixed = [colorVec.r, colorVec.g, colorVec.b] as const
    const setSourceColor = (rgb: readonly [number, number, number]) => {
      colorVec.setRGB(rgb[0], rgb[1], rgb[2]).convertLinearToSRGB()
      source.r = colorVec.r
      source.g = colorVec.g
      source.b = colorVec.b
    }

    // The playhead jumped (a seek, a scrub, a loop, an export starting): what is on screen has to be what playback would show
    // at the new time, so the pools are rebuilt from the song's notes (rebuild.ts). Nothing of this runs while time just
    // advances.
    {
      const sk = seekState.current
      const songT = audioEngine.currentSongTime()
      const playing = audioEngine.isPlaying()
      let due = sk.force
      if (sk.lastT !== null) {
        if (clockJumped(songT, sk.lastT, playing, sk.wasPlaying, SEEK_JUMP_FORWARD)) due = true
      }
      sk.lastT = songT
      sk.wasPlaying = playing
      const ms = performance.now()
      // A drag of the playhead rebuilds once per frame; when one rebuild costs more than the budget it uses a coarser step
      // and a full one follows when the playhead rests.
      const scrubbing = ms - sk.lastRebuildMs < SCRUB_GAP_MS
      let step = 0
      if (due) {
        step = scrubbing && sk.fineMs > REBUILD_BUDGET_MS ? REBUILD_STEP_COARSE : REBUILD_STEP_FINE
        sk.fineDueMs = step === REBUILD_STEP_COARSE ? ms + SCRUB_GAP_MS : 0
      } else if (sk.fineDueMs > 0) {
        if (ms >= sk.fineDueMs) {
          step = REBUILD_STEP_FINE
          sk.fineDueMs = 0
        } else keepAnimating()
      }
      if (step > 0) {
        sk.force = false
        sk.lastRebuildMs = ms
        const notes = keyNotesRef.current
        const frozenNow = ambientFrozen()
        const active: ActiveVoice[] = notes
          ? rebuildHitEffects(
              {
                sim,
                wisps,
                sparkles,
                params,
                wispParams: wispsOn ? wispParams : null,
                sparkleParams,
                starsOn,
                particlesOn: settings.particlesEnabled,
                minEmit: (k) => Math.max(minLength, noteLabelMinLengthAt(labelSettings, rs.noteWidthScale, k)) * minEmitPerLength,
                colour: (n, src) => {
                  const rgb = follow ? colorResolver.rgb(n.key + MIDI_MIN, n.track < 0 ? undefined : n.track, n.id < 0 ? undefined : n.id) : fixed
                  colorVec.setRGB(rgb[0], rgb[1], rgb[2]).convertLinearToSRGB()
                  src.r = colorVec.r
                  src.g = colorVec.g
                  src.b = colorVec.b
                },
              },
              notes,
              songT,
              step,
            )
          : (sim.clear(), wisps.clear(), sparkles.clear(), [])
        wispVoices.fill(null)
        particleVoices.fill(null)
        pendingBurst.fill(0)
        noteOnTime.fill(-Infinity)
        deathEmittersRef.current.length = 0
        for (const av of active) {
          const k = av.note.key
          wispVoices[k] = av.wv
          particleVoices[k] = av.pv
          lastTrack[k] = av.note.track
          lastNoteId[k] = av.note.id
          noteSongTime[k] = av.note.on
          if (!frozenNow) noteOnTime[k] = nowSec - (songT - av.note.on)
        }
        if (frozenNow) {
          sim.freeze()
          wisps.freeze()
          sparkles.freeze()
        }
        if (step === REBUILD_STEP_FINE) sk.fineMs = performance.now() - ms
      }
    }

    for (let i = 0; i < KEY_COUNT; i++) {
      // Effective "still emitting" = key physically held OR within the
      // min-emission window since the last note-on. Lets staccato notes
      // produce a particle plume that lasts as long as the falling-note
      // visual bar (which is also extended to noteMinLength).
      const minEmitDurationSec =
        Math.max(minLength, noteLabelMinLengthAt(labelSettings, rs.noteWidthScale, i)) * minEmitPerLength
      // Paused: a key the song still holds at the pause stops emitting (the picture is a still moment); keys the user
      // plays (live) and the min-emission window after a note-on keep emitting.
      // (a note-on from before the pause does not finish its emission window while paused.)
      const frozenNow = ambientFrozen()
      const effectiveHeld = frozenNow
        ? liveHeld[i] > 0 || (noteOnTime[i] > pausedAt() && nowSec < noteOnTime[i] + minEmitDurationSec)
        : heldCount[i] > 0 || nowSec < noteOnTime[i] + minEmitDurationSec
      if (!effectiveHeld) {
        pendingBurst[i] = 0
        wispVoices[i] = null
        particleVoices[i] = null
        continue
      }
      keepAnimating()
      source.x = KEYBOARD_LAYOUT.keys[i].x / SIM_TO_WORLD
      source.halfWidth = KEY_EMITTER_HALF_WIDTH
      source.y = KEY_SPAWN_Y
      source.halfHeight = KEY_SPAWN_Y
      const track = lastTrack[i]
      const id = lastNoteId[i]
      setSourceColor(follow ? colorResolver.rgb(i + MIDI_MIN, track < 0 ? undefined : track, id < 0 ? undefined : id) : fixed)
      let voice = wispVoices[i]
      if (!voice || pendingBurst[i] === 1) {
        voice = wispVoices[i] = wisps.press(i, lastNoteId[i], noteSongTime[i], pendingBurst[i] === 1)
        particleVoices[i] = particleVoice(voice.seed, pendingBurst[i] === 1)
      }
      sim.emitVoice(particleVoices[i] ?? (particleVoices[i] = particleVoice(voice.seed, false)), source, dt, params)
      wisps.emit(voice, source, dt, wispsOn ? wispParams : null)
      if (pendingBurst[i] === 1 && starsOn) sparkles.noteOn(source, sparkleParams, i, lastNoteId[i])
      pendingBurst[i] = 0
    }

    // Death emitters: a "phantom hit" running the held-key emission for
    // DEATH_EMIT_DURATION over the deleted note's rectangle, so every
    // setting that shapes the hit column shapes the puff identically.
    const deathEmitters = deathEmittersRef.current
    for (let e = deathEmitters.length - 1; e >= 0; e--) {
      const em = deathEmitters[e]
      if (nowSec - em.startTime >= DEATH_EMIT_DURATION) {
        deathEmitters.splice(e, 1)
        continue
      }
      const d = em.note
      source.x = d.x / SIM_TO_WORLD
      source.halfWidth = d.width / 2 / SIM_TO_WORLD
      source.y = (d.centerY - hitY) / SIM_TO_WORLD
      source.halfHeight = d.length / 2 / SIM_TO_WORLD
      setSourceColor(follow ? colorResolver.rgbAt(d, d.x, d.centerY - hitY, GRADIENT_AREA_HEIGHT * getLensWindow().fall) : fixed)
      em.wisps ??= wisps.press(null, -1, 0)
      em.puff ??= particleVoice(em.wisps.seed, true)
      sim.emitVoice(em.puff, source, dt, params)
      wisps.emit(em.wisps, source, dt, wispsOn ? wispParams : null)
    }

    sim.step(dt, params)
    wisps.step(dt, wispParams)
    sparkles.step(dt, sparkleParams)
    upload(sim.fog, fogBatch, hitY)
    upload(sim.dots, dotBatch, hitY)
    drawWisps()
    // Paused rendering: frames keep coming until every pool has drained.
    if (sim.moving > 0 || wisps.moving > 0 || !sparkles.settled || deathEmitters.length > 0) keepAnimating()
  })

  return <primitive object={group} />
}
