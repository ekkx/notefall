import { beforeAll, expect, it, vi } from 'vitest'

// (the module graph reaches the audio engine, which patches Web Audio classes when it loads)
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  for (const name of ['AudioParam', 'AudioScheduledSourceNode', 'AudioNode', 'AudioBufferSourceNode']) g[name] ??= class {}
  g.window ??= globalThis
})
let text = ''
beforeAll(async () => {
  const [{ REAL_COMMON }, { realSkinBlock }, { FIT_LIGHT_GLSL }] = await Promise.all([import('./common'), import('./block'), import('../../keyboard/keyAreaLight')])
  text = [REAL_COMMON, FIT_LIGHT_GLSL, realSkinBlock(true)].join('\n').replace(/\/\/[^\n]*/g, '')
})

// Direct3D's compiler puts every call in line: what these rules keep out took it minutes (`.claude/rules/photoreal.md`, "Shaders on Windows").
it('the marches and the sheet each stand in the lighting once', () => {
  const calls = (name: string) => text.match(new RegExp(`(?<!(?:float|vec3|void) )\\b${name}\\(`, 'g'))?.length ?? 0
  expect(calls('nfSkinSlabVisW')).toBe(1)
  expect(calls('nfSkinChord')).toBe(1)
  expect(calls('nfSkinRelief')).toBe(0) // (called where the normal is made, meshHand.ts)
  expect(calls('nfSkinH')).toBe(1)
  expect(calls('nfSheetVis')).toBe(1)
})

it('no part of a vector is written through an index', () => {
  expect(text.match(/\b\w+\[[a-z]\w*\]\s*[-+*/]?=[^=][^\n]*/g)).toBe(null)
})
