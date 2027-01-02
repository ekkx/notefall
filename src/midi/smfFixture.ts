/** Small MIDI files for tests, byte by byte. */

export const varLen = (n: number): number[] => (n < 128 ? [n] : [...varLen(Math.floor(n / 128)).map((b) => b | 0x80), n % 128])

const u32 = (n: number): number[] => [24, 16, 8, 0].map((s) => (n >>> s) & 0xff)

/** An event as [ticks since the event before, ...its bytes]. */
export type Raw = [delta: number, ...bytes: number[]]

export const chunk = (id: string, data: number[], length = data.length): number[] => [...[...id].map((c) => c.charCodeAt(0)), ...u32(length), ...data]

export const track = (...events: Raw[]): number[] => chunk('MTrk', events.flatMap(([delta, ...bytes]) => [...varLen(delta), ...bytes]))

export const header = (format: number, tracks: number, division = 480): number[] =>
  chunk('MThd', [0, format, 0, tracks, division >> 8, division & 0xff])

export const smf = (format: number, tracks: number[][], division = 480): ArrayBuffer => fileOf(header(format, tracks.length, division), ...tracks)

export const fileOf = (...parts: number[][]): ArrayBuffer => Uint8Array.from(parts.flat()).buffer

export const meta = (type: number, ...data: number[]): number[] => [0xff, type, ...varLen(data.length), ...data]
export const text = (type: number, s: string): number[] => meta(type, ...[...s].map((c) => c.charCodeAt(0)))
export const tempo = (bpm: number): number[] => {
  const micros = Math.round(60000000 / bpm)
  return meta(0x51, micros >> 16, (micros >> 8) & 0xff, micros & 0xff)
}
export const END: Raw = [0, 0xff, 0x2f, 0]

/** Numbers from 0 to 1 that are the same in every run. */
export function seeded(seed: number): () => number {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A valid but nasty file: stray note events, programs in the middle, several channels, late tempos, any order at a tick. */
export function nasty(seed: number): ArrayBuffer {
  const r = seeded(seed)
  const n = (max: number) => Math.floor(r() * max)
  const tracks = Array.from({ length: 1 + n(4) }, () => {
    const events: Raw[] = []
    let running = -1
    for (let i = n(60); i > 0; i--) {
      const delta = r() < 0.4 ? 0 : n(200)
      const channel = n(3)
      const kind = r()
      if (kind < 0.08) events.push([delta, ...[tempo(40 + n(200)), text(3, `T${n(9)} `), text(1, 'x'), meta(0x7f, 1)][n(4)]])
      else if (kind < 0.11) events.push([delta, 0xf0, 2, 1, 0xf7])
      else {
        const status = kind < 0.45 ? 0x90 : kind < 0.8 ? [0x80, 0x90][n(2)] : [0xb0, 0xc0, 0xe0, 0xd0, 0xa0][n(5)]
        const data = status === 0x90 || status === 0x80 ? [60 + n(4), kind < 0.45 ? 1 + n(127) : status === 0x90 ? 0 : n(128)] : status === 0xb0 ? [[64, 66, 67, 7][n(4)], n(128)] : status === 0xc0 || status === 0xd0 ? [n(3)] : [n(128), n(128)]
        events.push(running === (status | channel) && r() < 0.7 ? [delta, ...data] : [delta, status | channel, ...data])
        running = status | channel
      }
    }
    if (r() < 0.9) events.push([n(500), 0xff, 0x2f, 0])
    return track(...events)
  })
  return smf(n(3), tracks, [96, 480, 960][n(3)])
}
