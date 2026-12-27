import { describe, expect, it } from 'vitest'
import { attachableAudio, withinLimit } from './extractSound'

/** A silent 16-bit mono WAV's header claiming `seconds` at 8 kHz, with the data to match. */
function wav(seconds: number): File {
  const rate = 8000
  const data = seconds * rate * 2
  const b = new DataView(new ArrayBuffer(44))
  const text = (at: number, s: string) => [...s].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); b.setUint32(4, 36 + data, true); text(8, 'WAVEfmt '); b.setUint32(16, 16, true)
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true)
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); text(36, 'data'); b.setUint32(40, data, true)
  return new File([b.buffer, new Uint8Array(data)], 'a.wav')
}

describe('the sound kept with a converted song', () => {
  it('has a limit in length and in bytes', () => {
    expect(withinLimit(1, 30 * 60)).toBe(true)
    expect(withinLimit(1, 30 * 60 + 1)).toBe(false)
    expect(withinLimit(200 * 1024 * 1024 + 1, 1)).toBe(false)
  })

  it('reads an audio file\'s length from the file', async () => {
    expect(await attachableAudio(wav(10))).not.toBeNull()
    expect(await attachableAudio(wav(31 * 60))).toBeNull()
  })
})
