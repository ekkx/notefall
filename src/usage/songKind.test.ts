import { expect, it } from 'vitest'
import type { ParsedSong } from '../midi/types'
import { noteDemo, songKind } from './songKind'

const song = (): ParsedSong => ({ name: 's', duration: 10, notes: [], pedals: [], tracks: [] })

it('a bundled song stays one through edits; any other song is the user’s own', () => {
  const demo = song()
  noteDemo(demo)
  expect(songKind(demo)).toBe('demo')
  expect(songKind({ ...demo, notes: [], duration: 12 })).toBe('demo')
  expect(songKind(song())).toBe('own')
  expect(songKind(null)).toBe('none')
  noteDemo(null)
  expect(songKind(demo)).toBe('own')
})
