import { describe, expect, it } from 'vitest'
import { describeCaps, isSoftwareRenderer, judgeGpu, readCaps, slotBudgetFor, type CapsContext, type GpuCaps } from './gpuCaps'

const P = { MAX_DRAW_BUFFERS: 1, MAX_COLOR_ATTACHMENTS: 2, MAX_SAMPLES: 3, MAX_3D_TEXTURE_SIZE: 4, MAX_TEXTURE_SIZE: 5, MAX_RENDERBUFFER_SIZE: 6, MAX_TEXTURE_IMAGE_UNITS: 7, MAX_FRAGMENT_UNIFORM_VECTORS: 8, MAX_VERTEX_ATTRIBS: 9, RENDERER: 10, VENDOR: 11 } as const

function fake(values: Partial<Record<keyof typeof P, unknown>>, exts: Record<string, unknown> = {}): CapsContext {
  const byId = new Map<number, unknown>()
  for (const k of Object.keys(P) as (keyof typeof P)[]) byId.set(P[k], values[k])
  byId.set(100, 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)')
  byId.set(101, 'Google Inc. (Apple)')
  return {
    ...P,
    getParameter: (p: number) => byId.get(p),
    getExtension: (n: string) => (n === 'WEBGL_debug_renderer_info' && !('WEBGL_debug_renderer_info' in exts) ? null : exts[n] ?? null),
  }
}
const good = { MAX_DRAW_BUFFERS: 8, MAX_COLOR_ATTACHMENTS: 8, MAX_SAMPLES: 4, MAX_3D_TEXTURE_SIZE: 2048, MAX_TEXTURE_SIZE: 16384, MAX_RENDERBUFFER_SIZE: 16384, MAX_TEXTURE_IMAGE_UNITS: 16, MAX_FRAGMENT_UNIFORM_VECTORS: 1024, MAX_VERTEX_ATTRIBS: 16 }
const goodExts = { EXT_color_buffer_float: {}, WEBGL_debug_renderer_info: { UNMASKED_RENDERER_WEBGL: 100, UNMASKED_VENDOR_WEBGL: 101 } }
const caps = (over: Partial<GpuCaps> = {}): GpuCaps => ({ ...readCaps(fake(good, goodExts), true, false), ...over })

describe('isSoftwareRenderer', () => {
  it.each(['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 'llvmpipe (LLVM 15.0.7, 256 bits)', 'Microsoft Basic Render Driver', 'Mesa softpipe', 'Software Rasterizer'])('%s', (r) => {
    expect(isSoftwareRenderer(r)).toBe(true)
  })
  it.each(['ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)', 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'NVIDIA GeForce RTX 4070', 'Apple GPU', null, undefined])('%s', (r) => {
    expect(isSoftwareRenderer(r)).toBe(false)
  })
})

describe('readCaps', () => {
  it('reads the limits and the unmasked renderer', () => {
    const c = readCaps(fake(good, goodExts), true, false)
    expect(c).toMatchObject({ webgl2: true, colorBufferFloat: true, colorBufferHalfFloat: false, maxDrawBuffers: 8, maxSamples: 4, max3DTextureSize: 2048, maxFragmentUniformVectors: 1024, softwareRenderer: false, performanceCaveat: false })
    expect(c.renderer).toContain('Apple M4')
  })
  it('null context or WebGL1 = webgl2 false, all zero', () => {
    expect(readCaps(null, false).webgl2).toBe(false)
    expect(readCaps(fake(good), false)).toMatchObject({ webgl2: false, maxDrawBuffers: 0 })
  })
  it('hidden renderer stays null; a masked RENDERER string is not taken as the name', () => {
    const g = fake(good, { EXT_color_buffer_float: {} })
    expect(readCaps(g, true).renderer).toBeNull()
  })
  it('non-numeric parameters read as 0', () => {
    expect(readCaps(fake({ ...good, MAX_SAMPLES: undefined }, goodExts), true).maxSamples).toBe(0)
  })
  it('describeCaps is one line', () => {
    expect(describeCaps(caps())).not.toContain('\n')
  })
})

describe('slotBudgetFor', () => {
  it('88 slots need 264 + 105 = 369 vectors (measured on the real programs)', () => {
    expect(slotBudgetFor(369)).toBe(88)
    expect(slotBudgetFor(1024)).toBe(88)
    expect(slotBudgetFor(368)).toBe(87)
  })
  it('the WebGL2 guarantee (224) holds 39 slots, nothing below the overhead', () => {
    expect(slotBudgetFor(224)).toBe(39)
    expect(slotBudgetFor(100)).toBe(0)
  })
})

describe('judgeGpu', () => {
  it('a good GPU is supported with every slot and no warnings', () => {
    expect(judgeGpu(caps())).toEqual({ kind: 'supported', slotBudget: 88, warnings: [] })
  })
  it.each<[string, Partial<GpuCaps>, string]>([
    ['webgl1', { webgl2: false }, 'no_webgl2'],
    ['software', { softwareRenderer: true, renderer: 'llvmpipe' }, 'software_renderer'],
    ['caveat', { performanceCaveat: true }, 'software_renderer'],
    ['no float', { colorBufferFloat: false, colorBufferHalfFloat: false }, 'no_float_targets'],
    ['3 draw buffers', { maxDrawBuffers: 3 }, 'few_draw_buffers'],
    ['3 attachments', { maxColorAttachments: 3 }, 'few_draw_buffers'],
    ['8 units', { maxTextureImageUnits: 8 }, 'few_texture_units'],
    ['3d 256', { max3DTextureSize: 256 }, 'small_3d_texture'],
    ['tex 2048', { maxTextureSize: 2048 }, 'small_texture'],
    ['rb 2048', { maxRenderbufferSize: 2048 }, 'small_texture'],
    ['uniforms 120', { maxFragmentUniformVectors: 120 }, 'few_uniforms'],
  ])('%s -> %s', (_n, over, reason) => {
    const v = judgeGpu(caps(over))
    expect(v.kind).toBe('unsupported')
    if (v.kind === 'unsupported') expect(v.reason).toBe(reason)
  })
  it('either half-float extension is enough', () => {
    expect(judgeGpu(caps({ colorBufferFloat: false, colorBufferHalfFloat: true })).kind).toBe('supported')
  })
  it('few samples, hidden renderer and 224 uniforms are warnings with a reduced slot budget', () => {
    const v = judgeGpu(caps({ maxSamples: 2, renderer: null, maxFragmentUniformVectors: 224, maxVertexAttribs: 8 }))
    expect(v).toEqual({ kind: 'supported', slotBudget: 39, warnings: ['few_samples', 'reduced_slots', 'renderer_hidden'] })
  })
  it('the first failing check names the reason (webgl2 before software)', () => {
    const v = judgeGpu(caps({ webgl2: false, softwareRenderer: true }))
    expect(v.kind === 'unsupported' && v.reason).toBe('no_webgl2')
  })
})
