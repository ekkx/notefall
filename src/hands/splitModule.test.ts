import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { splitNotes, type SplitModule, type SplitNote } from './splitModule'

const file = readFileSync(new URL('./runtime/split.wasm', import.meta.url))
const module = (await WebAssembly.instantiate(file)).instance.exports as SplitModule

/** a bass and a melody, two octaves apart and more */
const song: SplitNote[] = Array.from({ length: 400 }, (_, i) => ({ midi: i % 2 ? 72 + (i % 7) : 40 + (i % 5), on: i * 0.15, off: i * 0.15 + 0.2 }))

it('the file is the one its README names', () => {
  const readme = readFileSync(new URL('./runtime/README.md', import.meta.url), 'utf8')
  expect(readme).toContain(createHash('sha256').update(file).digest('hex').slice(0, 12))
})

it('gives every note a hand, the same ones each time', () => {
  const hands = splitNotes(module, song)
  expect(hands).toEqual(song.map((n) => (n.midi < 60 ? 'L' : 'R')))
  expect(splitNotes(module, [])).toEqual([])
  expect(splitNotes(module, [{ midi: 60, on: 0, off: 1 }])).toHaveLength(1)
  expect(splitNotes(module, song)).toEqual(hands)
})

it('a known hand stays, whatever stands around it', () => {
  const crossed = song.map((n, i) => (i % 10 ? n : { ...n, hand: n.midi < 60 ? ('R' as const) : ('L' as const) }))
  const hands = splitNotes(module, crossed)
  crossed.forEach((n, i) => { if (n.hand) expect(hands[i]).toBe(n.hand) })
})

it('keys no two hands can hold at once are left without a hand', () => {
  const hands = splitNotes(module, Array.from({ length: 30 }, (_, i) => ({ midi: 30 + 2 * i, on: 0, off: 1 })))
  expect(hands.filter((h) => h === null).length).toBeGreaterThanOrEqual(20)
})
