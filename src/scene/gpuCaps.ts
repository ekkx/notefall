/**
 * Capability probe for the photoreal keyboard + hands (the photoreal look). Pure of the app: it only asks a WebGL2 context what the mode needs
 * and gives a verdict, so it can run before the Canvas exists (on a throwaway context) and be unit-tested with a fake context.
 *
 * What photoreal needs (from the code, see the review in _local/review-real-light/2_performance_devices.md §1):
 *  - WebGL2 (GLSL3, MRT, `WebGL3DRenderTarget`).
 *  - Colour-renderable half float: `EXT_color_buffer_float` or `EXT_color_buffer_half_float` (filmed target, SkinSss MRT RGBA16F x4,
 *    R16F depth maps, composer). Linear filtering of half float is core in WebGL2.
 *  - `MAX_DRAW_BUFFERS` / `MAX_COLOR_ATTACHMENTS` >= 4 (SkinSss prepass writes four attachments).
 *  - `MAX_TEXTURE_IMAGE_UNITS` >= 16 (the skin shader uses 10; the guarantee is 16, so a lower value is a broken context).
 *  - `MAX_3D_TEXTURE_SIZE` >= 1120 (the baked black-key table is 1120 x 96 x 60, `keyVisBake.ts`).
 *  - `MAX_TEXTURE_SIZE` / `MAX_RENDERBUFFER_SIZE` >= 3072 (hand shadow / depth maps are 3072 x 1024).
 *  - `MAX_SAMPLES` >= 4 is wanted (filmed target `samples: 4`, composer 8 clamped by three); less is a warning, not a refusal (three clamps).
 *  - `MAX_FRAGMENT_UNIFORM_VECTORS`: the packed lit-key slots (`keyboard/slotUniforms.ts`: `uLightA[88]` + `uLightB[88]` + `uLightC[88]` (a vec3 array
 *    element takes a whole vec4) = 264 vec4) plus the rest of the program. MEASURED on the real programs (every program of both looks, gl.getActiveUniform
 *    on the fragment stage, WebGL2 packing: arrays one row per element): the largest, the skin's lighting-prepass variant, needs 369 vec4 (264 slots + 105
 *    other: uBlackBounds[36], the sheet / look / skin constants, three's material and light uniforms); the key programs need 275 / 278 / 366-369, the notes /
 *    particles / composer programs 54 or fewer. WebGL2's guarantee is only 224, so a GPU reporting less than 369 cannot hold 88 slots:
 *    `slotBudget` says how many slots fit, and `keyboardLook.supportOf` treats fewer than all as unsupported (no lit key is dropped).
 *  - Not a software rasteriser (SwiftShader, llvmpipe, Microsoft Basic Render, softpipe, "Software"), judged by `WEBGL_debug_renderer_info`
 *    and by a context created with `failIfMajorPerformanceCaveat: true`.
 *
 * Wiring (not done here): see the report; `probeGpu()` once at startup (before the Canvas), keep the result in a module, feed `judgeGpu(caps)` to the
 * look switch and `chooseTier` (qualityTier.ts).
 */

export type GpuCaps = {
  webgl2: boolean
  /** EXT_color_buffer_float present */
  colorBufferFloat: boolean
  /** EXT_color_buffer_half_float present */
  colorBufferHalfFloat: boolean
  maxDrawBuffers: number
  maxColorAttachments: number
  maxSamples: number
  max3DTextureSize: number
  maxTextureSize: number
  maxRenderbufferSize: number
  maxTextureImageUnits: number
  maxFragmentUniformVectors: number
  maxVertexAttribs: number
  /** WEBGL_debug_renderer_info strings, null when hidden (Safari: "Apple GPU" at best; Firefox may mask them) */
  renderer: string | null
  vendor: string | null
  /** the renderer string names a software rasteriser */
  softwareRenderer: boolean
  /** a context with `failIfMajorPerformanceCaveat: true` could not be created (null = not tested) */
  performanceCaveat: boolean | null
}

export type UnsupportedReason =
  | 'no_webgl2'
  | 'software_renderer'
  | 'no_float_targets'
  | 'few_draw_buffers'
  | 'few_texture_units'
  | 'small_3d_texture'
  | 'small_texture'
  | 'few_uniforms'
  /** a photoreal program failed to compile or link on this driver (reported by the canvas after its warm-up) */
  | 'shader_failed'

export type Warning = 'few_samples' | 'few_vertex_attribs' | 'reduced_slots' | 'renderer_hidden'

export type GpuVerdict =
  | { kind: 'supported'; /** how many lit-key slots the programs can hold (88 = all) */ slotBudget: number; warnings: Warning[] }
  | { kind: 'unsupported'; reason: UnsupportedReason; detail: string }

/** Requirements (the numbers above). */
export const NEED = {
  drawBuffers: 4,
  textureUnits: 16,
  /** the baked key table's x extent */
  texture3D: 1120,
  /** the hand shadow / depth maps' longest side */
  texture2D: 3072,
  samples: 4,
  /** vertex attributes: WebGL2 guarantees 16; the notes shader is held to 8 for Firefox's minimal contexts and the skinned hand needs 7 */
  vertexAttribs: 8,
} as const
export const PACKED_SLOT_VECTORS = 3 // uLightA + uLightB + uLightC per slot
export const FULL_SLOTS = 88
export const MIN_SLOTS = 6
/** vec4 of the largest program that are not slots (measured, see the doc comment). */
export const OTHER_FRAGMENT_VECTORS = 105

const SOFTWARE_RE = /swiftshader|llvmpipe|softpipe|lavapipe|microsoft basic render|software/i
/** True when a WEBGL_debug_renderer_info string names a software rasteriser. */
export function isSoftwareRenderer(renderer: string | null | undefined): boolean {
  return !!renderer && SOFTWARE_RE.test(renderer)
}

/** How many packed lit-key slots fit next to the rest of the program in `maxFragmentUniformVectors`. */
export function slotBudgetFor(maxFragmentUniformVectors: number): number {
  const fit = Math.floor((maxFragmentUniformVectors - OTHER_FRAGMENT_VECTORS) / PACKED_SLOT_VECTORS)
  return Math.max(0, Math.min(FULL_SLOTS, fit))
}

/** The slice of a WebGL context that is read; a fake can implement it. */
export type CapsContext = {
  getParameter(p: number): unknown
  getExtension(name: string): unknown
  readonly MAX_DRAW_BUFFERS: number
  readonly MAX_COLOR_ATTACHMENTS: number
  readonly MAX_SAMPLES: number
  readonly MAX_3D_TEXTURE_SIZE: number
  readonly MAX_TEXTURE_SIZE: number
  readonly MAX_RENDERBUFFER_SIZE: number
  readonly MAX_TEXTURE_IMAGE_UNITS: number
  readonly MAX_FRAGMENT_UNIFORM_VECTORS: number
  readonly MAX_VERTEX_ATTRIBS: number
  readonly RENDERER: number
  readonly VENDOR: number
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/**
 * Reads the limits of a WebGL2 context. `gl` may also be a WebGL1 context or null: then `webgl2` is false and the numbers are 0
 * (a WebGL1 context has no MAX_SAMPLES / MAX_3D_TEXTURE_SIZE; `App.tsx` accepts WebGL1 for the whole app, photoreal does not).
 */
export function readCaps(gl: CapsContext | null, isWebGL2: boolean, performanceCaveat: boolean | null = null): GpuCaps {
  const empty: GpuCaps = {
    webgl2: false, colorBufferFloat: false, colorBufferHalfFloat: false, maxDrawBuffers: 0, maxColorAttachments: 0, maxSamples: 0,
    max3DTextureSize: 0, maxTextureSize: 0, maxRenderbufferSize: 0, maxTextureImageUnits: 0, maxFragmentUniformVectors: 0, maxVertexAttribs: 0,
    renderer: null, vendor: null, softwareRenderer: false, performanceCaveat,
  }
  if (!gl || !isWebGL2) return empty
  let renderer: string | null = null
  let vendor: string | null = null
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number; UNMASKED_VENDOR_WEBGL: number } | null
    if (info) {
      const r = gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
      const v = gl.getParameter(info.UNMASKED_VENDOR_WEBGL)
      renderer = typeof r === 'string' ? r : null
      vendor = typeof v === 'string' ? v : null
    }
    // without the extension a browser may still say something through RENDERER ("WebKit WebGL" is the masked answer: not informative)
    if (renderer === null) {
      const r = gl.getParameter(gl.RENDERER)
      if (typeof r === 'string' && !/^webkit webgl$|^mozilla$/i.test(r)) renderer = r
    }
  } catch {
    /* hidden */
  }
  return {
    webgl2: true,
    colorBufferFloat: !!gl.getExtension('EXT_color_buffer_float'),
    colorBufferHalfFloat: !!gl.getExtension('EXT_color_buffer_half_float'),
    maxDrawBuffers: num(gl.getParameter(gl.MAX_DRAW_BUFFERS)),
    maxColorAttachments: num(gl.getParameter(gl.MAX_COLOR_ATTACHMENTS)),
    maxSamples: num(gl.getParameter(gl.MAX_SAMPLES)),
    max3DTextureSize: num(gl.getParameter(gl.MAX_3D_TEXTURE_SIZE)),
    maxTextureSize: num(gl.getParameter(gl.MAX_TEXTURE_SIZE)),
    maxRenderbufferSize: num(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)),
    maxTextureImageUnits: num(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)),
    maxFragmentUniformVectors: num(gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS)),
    maxVertexAttribs: num(gl.getParameter(gl.MAX_VERTEX_ATTRIBS)),
    renderer,
    vendor,
    softwareRenderer: isSoftwareRenderer(renderer),
    performanceCaveat,
  }
}

const no = (reason: UnsupportedReason, detail: string): GpuVerdict => ({ kind: 'unsupported', reason, detail })

/** The verdict. Order = how early a failure is cheapest to explain; the first miss is the reason. */
export function judgeGpu(c: GpuCaps): GpuVerdict {
  if (!c.webgl2) return no('no_webgl2', 'WebGL2 is not available')
  if (c.softwareRenderer || c.performanceCaveat === true) return no('software_renderer', `software rendering (${c.renderer ?? 'major performance caveat'})`)
  if (!c.colorBufferFloat && !c.colorBufferHalfFloat) return no('no_float_targets', 'no half-float colour render targets')
  if (c.maxDrawBuffers < NEED.drawBuffers || c.maxColorAttachments < NEED.drawBuffers) return no('few_draw_buffers', `draw buffers ${c.maxDrawBuffers} / attachments ${c.maxColorAttachments}, need ${NEED.drawBuffers}`)
  if (c.maxTextureImageUnits < NEED.textureUnits) return no('few_texture_units', `texture units ${c.maxTextureImageUnits}, need ${NEED.textureUnits}`)
  if (c.max3DTextureSize < NEED.texture3D) return no('small_3d_texture', `3D texture size ${c.max3DTextureSize}, need ${NEED.texture3D}`)
  if (c.maxTextureSize < NEED.texture2D || c.maxRenderbufferSize < NEED.texture2D) return no('small_texture', `texture size ${c.maxTextureSize} / renderbuffer ${c.maxRenderbufferSize}, need ${NEED.texture2D}`)
  const budget = slotBudgetFor(c.maxFragmentUniformVectors)
  if (budget < MIN_SLOTS) return no('few_uniforms', `fragment uniform vectors ${c.maxFragmentUniformVectors} hold ${budget} lit-key slots, need ${MIN_SLOTS}`)
  const warnings: Warning[] = []
  if (c.maxSamples < NEED.samples) warnings.push('few_samples')
  if (c.maxVertexAttribs < NEED.vertexAttribs) warnings.push('few_vertex_attribs')
  if (budget < FULL_SLOTS) warnings.push('reduced_slots')
  if (c.renderer === null) warnings.push('renderer_hidden')
  return { kind: 'supported', slotBudget: budget, warnings }
}

/**
 * Creates a throwaway WebGL2 context, reads the caps and releases it. A first context with `failIfMajorPerformanceCaveat: true` tells a
 * software fallback (null = the browser would use one); the caps themselves come from a normal context. Returns the caps of a
 * WebGL1-only / no-WebGL browser as `webgl2: false`. Browser only (needs `document`).
 */
export function probeGpu(doc: Pick<Document, 'createElement'> = document): GpuCaps {
  const attrs = { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' } as const
  let caveat: boolean | null = null
  try {
    const t = doc.createElement('canvas') as HTMLCanvasElement
    const g = t.getContext('webgl2', { ...attrs, failIfMajorPerformanceCaveat: true }) as WebGL2RenderingContext | null
    caveat = g === null
    g?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    caveat = null
  }
  const canvas = doc.createElement('canvas') as HTMLCanvasElement
  let gl: WebGL2RenderingContext | null = null
  try {
    gl = canvas.getContext('webgl2', attrs) as WebGL2RenderingContext | null
  } catch {
    gl = null
  }
  if (!gl) return readCaps(null, false, caveat)
  const caps = readCaps(gl as unknown as CapsContext, true, caveat)
  gl.getExtension('WEBGL_lose_context')?.loseContext() // a context left to the GC counts against the page's limit of ~16
  return caps
}

/** One line for logs / the feedback form's device block (no user content). */
export function describeCaps(c: GpuCaps): string {
  return [
    c.webgl2 ? 'webgl2' : 'no-webgl2',
    c.renderer ?? 'renderer hidden',
    `float:${c.colorBufferFloat ? 'F' : ''}${c.colorBufferHalfFloat ? 'H' : ''}`,
    `mrt${c.maxDrawBuffers}`,
    `ms${c.maxSamples}`,
    `3d${c.max3DTextureSize}`,
    `tex${c.maxTextureSize}`,
    `u${c.maxFragmentUniformVectors}`,
  ].join(' ')
}
