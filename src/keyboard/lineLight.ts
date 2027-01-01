// The hit line as a real light on the keys, for every camera but the one straight above, whose picture has its glow laid over them instead (`glowU`, scene/noteSheet.ts). The black keys' polish mirrors it,
// thin and crisp, a little under it on their flat tops, farther from their rear ends the lower one looks. The white keys take a soft light from it, which falls off within a few centimeters.
import * as THREE from 'three'
import { LINE_Z } from '../scene/footLine'
import { standU } from '../scene/noteSheet'
import { room } from '../scene/roomLight'
import type { Settings } from '../store'
import { NOTE_HIT_Y } from './layout'
import { HIT_LINE_COLOR_GLSL, hitLightUniforms } from './whiteKeyShader'

/** `mirrored`: the light of the line as the black keys mirror it. `white`: the light on a white key right under it, against the same white at full. */
const LINE = { mirrored: 4, white: 0.12 }
/** A line of half-width 1 spreads like a Gaussian of this width in linear light (notes/HitLine.tsx). */
const SIGMA = 0.275
/** A line that strays from its place by more than this (wu: its wobble and blur) is not mirrored: what is as soft as that comes out as a stain. */
const STRAIGHT = [0.005, 0.03] as const

/** uLineLight: how strong it is (0 = it is not there). uLineSeen = (how strong its mirror image is, its width, its world y, how white it is) */
export const lineLightU = { uLineLight: { value: 0 }, uLineSeen: { value: new THREE.Vector4() } }

type LineSettings = Pick<Settings, 'hitLineEnabled' | 'hitLineStyle' | 'hitLineBrightness' | 'hitLineWhiten' | 'hitLineY' | 'hitLineLineEnabled' | 'hitLineLine' | 'hitLineLineWidth' | 'hitLineLineBlur' | 'hitLineWobble'
  | 'hitLine2LineEnabled' | 'hitLine2Line' | 'hitLine2LineWidth' | 'hitLine2LineBlur' | 'hitLine2Wobble'>
/** Once a frame. `there`: how far it is a real light for this camera. */
export function setLineLight(s: LineSettings, there: number): void {
  // (a bar is no light)
  const on = s.hitLineEnabled && s.hitLineStyle === 'line' ? there * s.hitLineBrightness : 0, seen = lineLightU.uLineSeen.value.set(0, 0.01, NOTE_HIT_Y + s.hitLineY, s.hitLineWhiten)
  lineLightU.uLineLight.value = on
  // (the line is laid over the picture, so the camera does not close on it in a lit room: nor on its mirror image)
  const over = on / room.exposure
  for (const [shown, strength, width, blur, wobble] of [
    [s.hitLineLineEnabled, s.hitLineLine, s.hitLineLineWidth, s.hitLineLineBlur, s.hitLineWobble],
    [s.hitLine2LineEnabled, s.hitLine2Line, s.hitLine2LineWidth, s.hitLine2LineBlur, s.hitLine2Wobble],
  ] as const) {
    const k = shown ? over * strength * (1 - THREE.MathUtils.smoothstep(wobble + blur, ...STRAIGHT)) : 0
    if (k > seen.x) seen.set(k, SIGMA * Math.max(width, 0.002), seen.z, seen.w)
  }
}

const f = (v: number) => v.toFixed(5)
const BLACK = /* glsl */ `
  // (the line runs along x: how far the mirrored ray passes by it is told in the plane across it)
  vec3 V = normalize(cameraPosition - P), R = reflect(-V, N);
  vec2 to = vec2(uLineSeen.z, ${f(LINE_Z)}) - P.yz, r = R.yz / max(length(R.yz), 1e-4);
  float way = dot(to, r), off = to.x * r.y - to.y * r.x, px = length(vec2(dFdx(off), dFdy(off)));
  // (the line is a ribbon that lies on the keys below and on the notes' sheet above: seen flat it is thinner, here as on the screen)
  float own = uLineSeen.y * 0.5 * (abs(r.y) + abs(r.y * uStand.x - r.x * uStand.y));
  // never sharper than a pixel, and the weaker for it: where the key's edge turns, or stands too flat for a pixel, it goes out
  float wide = sqrt(own * own + 0.3 * px * px);
  c = pow(mix(pow(hitLineColorAt(P.x + R.x * way), vec3(1.0 / 2.2)), vec3(1.0), uLineSeen.w), vec3(2.2)) * (step(0.0, way) * uLineSeen.x * ${f(LINE.mirrored)} * own / wide * exp(-0.5 * off * off / (wide * wide))
    * smoothstep(0.7, 0.98, N.z) * (0.045 + 0.955 * pow(1.0 - max(dot(N, V), 0.05), 5.0)));`
const WHITE = /* glsl */ `
  vec2 to = vec2(${f(NOTE_HIT_Y)}, ${f(LINE_Z)}) - P.yz;
  c = hitLineColorAt(P.x) * diffuseColor.rgb * (uLineLight * ${f(LINE.white)} * max(dot(N.yz, to), 0.0) * ${f(LINE_Z)} / dot(to, to));`

/** After every other patch of a key's material. */
export function patchLineLight(material: THREE.MeshStandardMaterial, black: boolean): void {
  const prev = material.onBeforeCompile, prevKey = material.customProgramCacheKey.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prev.call(material, shader, renderer)
    Object.assign(shader.uniforms, lineLightU, standU, hitLightUniforms)
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `uniform float uLineLight;\nuniform vec4 uLineSeen;\n${shader.fragmentShader.includes('uniform vec2 uStand') ? '' : 'uniform vec2 uStand;'}\n${shader.fragmentShader.includes('hitLineColorAt(float') ? '' : HIT_LINE_COLOR_GLSL}\nvoid main() {`)
      .replace('#include <tonemapping_fragment>', `
        if (uLineLight > 0.0) {
          vec3 P = cameraPosition - (vec4(vViewPosition, 0.0) * viewMatrix).xyz, N = inverseTransformDirection(normal, viewMatrix), c;
          ${black ? BLACK : WHITE}
          gl_FragColor.rgb += c;
        }
        #include <tonemapping_fragment>`)
  }
  material.customProgramCacheKey = () => `${prevKey()}-line${black ? 'b' : 'w'}`
}
