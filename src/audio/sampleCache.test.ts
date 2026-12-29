import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { TRANSCRIBE_CACHE } from '../transcribe/model'
import { createSampleStorage } from './sampleCache'

afterEach(() => vi.unstubAllGlobals())

/** what is left of the stores `names` once the piano's samples are opened */
async function left(names: string[]): Promise<string[]> {
  const all = new Set(names)
  vi.stubGlobal('caches', { keys: async () => [...all], delete: async (n: string) => all.delete(n), open: async () => ({}) })
  createSampleStorage()
  await new Promise((ok) => setTimeout(ok))
  return [...all]
}

it('stores of earlier versions are cleared away; those in use and other people\'s stay', async () => {
  expect(await left(['notefall-samples-v3', 'notefall-samples-v9', 'nf-anything-old', TRANSCRIBE_CACHE, 'other'])).toEqual(['notefall-samples-v9', TRANSCRIBE_CACHE, 'other'])
})

it('every store the app opens is among those in use', async () => {
  const src = join(import.meta.dirname, '..')
  const text = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => readFileSync(join(src, f), 'utf8')).join('\n')
  const opened = [...text.matchAll(/caches\s*\.open\(([^)]*)\)/g)].map((m) => m[1])
  // (`this.cacheName` is given CACHE_NAME)
  expect(new Set(opened)).toEqual(new Set(['this.cacheName', 'CACHE_NAME', 'TRANSCRIBE_CACHE']))
})
