import { describe, expect, it } from 'vitest'
import { withPlainAacConfig } from './aacConfig'

const bytes = (hex: string) => new Uint8Array(hex.split(' ').map((b) => parseInt(b, 16)))
const meta = (description?: AllowSharedBufferSource) => ({ decoderConfig: { codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2, description } })
/** AAC-LC, 44.1 kHz, stereo. */
const PLAIN = bytes('12 10')
/** What Safari 26.3 hands out for it. */
const SAFARI = bytes('03 80 80 80 22 00 00 00 04 80 80 80 14 40 14 00 18 00 00 00 00 00 00 00 00 00 05 80 80 80 02 12 10 06 80 80 80 01 02')

describe('the description of an AAC track', () => {
  it('is taken out of what Safari hands out', () => {
    expect(withPlainAacConfig(meta(SAFARI))).toEqual(meta(PLAIN))
    expect(withPlainAacConfig(meta(SAFARI.buffer))).toEqual(meta(PLAIN))
    // a view into a larger buffer, short lengths, the optional fields there
    expect(withPlainAacConfig(meta(new Uint8Array([9, ...SAFARI]).subarray(1)))).toEqual(meta(PLAIN))
    const full = bytes('03 1d 00 00 e0 00 01 02 41 42 00 03 04 11 40 14 00 18 00 00 00 00 00 00 00 00 00 05 02 12 10')
    expect(withPlainAacConfig(meta(full))).toEqual(meta(PLAIN))
  })

  it('stays what it is when it is plain, missing, or cannot be read', () => {
    for (const m of [meta(PLAIN), meta(PLAIN.buffer), meta(), meta(SAFARI.subarray(0, 20)), meta(bytes('03 02 00 00')), undefined, {}]) {
      expect(withPlainAacConfig(m)).toBe(m)
    }
  })
})
