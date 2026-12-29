import { describe, expect, it } from 'vitest'
import { buildSpeedMap } from '../midi/speedMap'
import type { ParsedSong } from '../midi/types'
import { mapSongNotes } from './songNotes'
import { effectiveHand, songWithTrackHands, useAutoHands, usesTrackHands } from './effectiveHands'
import { trackHandsOf } from './trackHands'

const song = (names: string[], notes: [number, number][]): ParsedSong =>
  ({
    notes: notes.map(([track, midi], id) => ({ id, midi, time: id * 0.1, duration: 0.1, velocity: 0.5, track, finger: 3 as const })),
    tracks: names.map((name) => ({ name, hasNotes: true })),
    duration: 10,
  }) as unknown as ParsedSong

const map = { speedMap: buildSpeedMap([]), midiOffsetSec: 0, trimStartSec: 0, trimEndSec: 10, transpose: 0 }

describe('trackHandsOf', () => {
  it('lower mean pitch = left hand', () => {
    expect(trackHandsOf(song(['a', 'b'], [[0, 40], [0, 50], [1, 70], [1, 80]]))).toEqual({ left: 0, right: 1 })
    expect(trackHandsOf(song(['a', 'b'], [[0, 70], [1, 40]]))).toEqual({ left: 1, right: 0 })
  })
  it('clear names win over pitch', () => {
    expect(trackHandsOf(song(['Right', 'Left'], [[0, 40], [1, 80]]))).toEqual({ left: 1, right: 0 })
    expect(trackHandsOf(song(['LH', 'x'], [[0, 90], [1, 20]]))).toEqual({ left: 0, right: 1 })
    expect(trackHandsOf(song(['右手', '左手'], [[0, 40], [1, 80]]))).toEqual({ left: 1, right: 0 })
    expect(trackHandsOf(song(['up:rechts', 'down:links'], [[0, 40], [1, 80]]))).toEqual({ left: 1, right: 0 })
    expect(trackHandsOf(song(['Soprano', 'Bass'], [[0, 80], [1, 40]]))).toEqual({ left: 1, right: 0 })
  })
  it('only with exactly two tracks that hold notes', () => {
    expect((trackHandsOf(song(['a'], [[0, 60]])) !== null)).toBe(false)
    expect((trackHandsOf(song(['a', 'b', 'c'], [[0, 60], [1, 50], [2, 40]])) !== null)).toBe(false)
    expect((trackHandsOf(song(['t', 'a', 'b'], [[1, 60], [2, 50]])) !== null)).toBe(true)
    expect((trackHandsOf(null) !== null)).toBe(false)
  })
})

const none = { tracks: null, hands: null }

describe('effective hand', () => {
  it('a note\'s own hand wins over either source', () => {
    const s = song(['a', 'b'], [[0, 40], [1, 70]])
    s.notes[0] = { ...s.notes[0], hand: 'R' }
    expect(effectiveHand(s, s.notes[0], 'tracks', none)).toBe('R')
    expect(effectiveHand(s, s.notes[0], 'auto', none)).toBe('R')
  })
  it('tracks source: the note\'s track hand, only with exactly two note tracks', () => {
    const s = song(['a', 'b'], [[0, 40], [1, 70]])
    expect(s.notes.map((n) => effectiveHand(s, n, 'tracks', none))).toEqual(['L', 'R'])
    const three = song(['a', 'b', 'c'], [[0, 40], [1, 70], [2, 60]])
    expect(usesTrackHands(three, 'tracks')).toBe(false)
    expect(three.notes.map((n) => effectiveHand(three, n, 'tracks', none))).toEqual([undefined, undefined, undefined])
  })
  it('auto source: the plan for this song, nothing before it is ready or for another song', () => {
    const s = song(['a', 'b'], [[0, 40], [1, 70]])
    const plan = { tracks: s.tracks, hands: new Map([[0, 'R' as const], [1, 'L' as const]]) }
    expect(s.notes.map((n) => effectiveHand(s, n, 'auto', plan))).toEqual(['R', 'L'])
    expect(effectiveHand({ ...s, tracks: [...s.tracks] }, s.notes[0], 'auto', plan)).toBeUndefined()
    expect(effectiveHand(s, s.notes[0], 'auto', none)).toBeUndefined()
    expect(useAutoHands.getState().hands).toBeNull()
  })
  it('songWithTrackHands fills only the notes without a hand and leaves the song alone', () => {
    const s = song(['a', 'b'], [[0, 40], [1, 70]])
    s.notes[1] = { ...s.notes[1], hand: 'L' }
    const out = songWithTrackHands(s)
    expect(out.notes.map((n) => n.hand)).toEqual(['L', 'L'])
    expect(s.notes[0].hand).toBeUndefined()
    expect(out.notes.map((n) => n.finger)).toEqual([3, 3])
    expect(songWithTrackHands(s)).toBe(out)
  })
})

describe('tracks are not passed to the hands by default', () => {
  it('mapSongNotes carries no track, only the note\'s own hand / finger', () => {
    const s = song(['a', 'b'], [[0, 40], [1, 70]])
    s.notes[0] = { ...s.notes[0], hand: 'L' }
    const hn = mapSongNotes(s, map).map((e) => e.hn)
    for (const h of hn) expect('track' in h && h.track != null).toBe(false)
    expect(hn.map((h) => h.hand)).toEqual(['L', undefined])
    expect(hn.map((h) => h.finger)).toEqual([3, 3])
  })
})

describe('trackHandsOf cache', () => {
  it('answers the same for the same song object, and fresh for a new one', () => {
    const s = song(['a', 'b'], [[0, 40], [1, 70]])
    expect(trackHandsOf(s)).toBe(trackHandsOf(s))
    expect(trackHandsOf({ ...s, notes: s.notes.slice(0, 1) })).toBeNull()
  })
})
