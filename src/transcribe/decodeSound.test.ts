import { describe, expect, it } from 'vitest'
import { mp3Delay, mp4AudioIsEncrypted } from './containerChecks'
import { decodePcm, readPcmHeader } from './pcmFiles'
import { createResampler, resample } from './resample'
import { SoundError, createAssembler, downmix } from './sound'

const tone = (n: number, rate: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate))

describe('streaming resampler', () => {
  it('gives the same output whatever the pieces are', () => {
    for (const rate of [48000, 22050, 8000]) {
      const x = tone(20000, rate)
      const whole = resample(x, rate, 44100)
      const r = createResampler(rate, 44100)
      const pieces: number[] = []
      for (let at = 0, n = 1; at < x.length; at += n, n = (n * 7) % 3001) pieces.push(...r.push(x.subarray(at, at + n)))
      pieces.push(...r.end())
      expect(pieces.length).toBe(whole.length)
      expect(pieces.every((v, i) => v === whole[i])).toBe(true)
    }
  })
})

describe('assembler', () => {
  const click = Float32Array.from({ length: 100 }, (_, i) => (i === 0 ? 1 : 0))

  it('places pieces on the file timeline and drops what lies before it', () => {
    const a = createAssembler(2)
    // priming: the first 1024 samples lie before time 0
    a.push([new Float32Array(1024).fill(0.1)], 44100, -1024 / 44100)
    a.push([click], 44100, 0)
    const [x] = a.finish().channels
    expect(x.length).toBe(100)
    expect(x[0]).toBe(1)
  })

  it('pads a late start, ignores timestamp rounding and follows real gaps', () => {
    const a = createAssembler(2)
    a.push([click], 44100, 0.5)
    a.push([click], 44100, 0.5 + 100 / 44100 + 0.001)
    a.push([click], 44100, 1)
    const [x] = a.finish().channels
    expect([x[22050], x[22150], x[44100]]).toEqual([1, 1, 1])
    expect(x.length).toBe(44200)
  })

  it('tells silence apart', () => {
    const a = createAssembler(2)
    a.push([new Float32Array(1000)], 44100, 0)
    expect(() => a.finish()).toThrow(SoundError)
  })

  it('folds 5.1 into two channels and mixes to one when asked', () => {
    const planes = [1, 0, 1, 0, 0, 0].map((v) => Float32Array.of(v))
    const [l, r] = downmix(planes, 2)
    expect(l[0]).toBeGreaterThan(r[0])
    expect(r[0]).toBeGreaterThan(0)
    expect(downmix([Float32Array.of(1), Float32Array.of(0)], 1)[0][0]).toBe(0.5)
  })
})

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0))
const be = (v: number, n: number) => Array.from({ length: n }, (_, i) => Math.floor(v / 256 ** (n - 1 - i)) % 256)
const chunk = (id: string, body: number[]) => [...ascii(id), ...be(body.length, 4), ...body, ...(body.length & 1 ? [0] : [])]

describe('AIFF and CAF', () => {
  const decodeAll = async (bytes: number[]) => {
    const file = new Blob([new Uint8Array(bytes)])
    const layout = (await readPcmHeader(file))!
    const data = await file.slice(layout.dataStart, layout.dataStart + layout.frames * layout.bytes * layout.channels).arrayBuffer()
    return { layout, planes: decodePcm(new DataView(data), layout) }
  }
  // 44100 as an 80-bit float
  const rate = [0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0]

  it('reads big-endian 24-bit AIFF', async () => {
    const comm = [...be(1, 2), ...be(2, 4), ...be(24, 2), ...rate]
    const ssnd = [...be(0, 4), ...be(0, 4), 0x40, 0, 0, 0xc0, 0, 0]
    const body = [...ascii('AIFF'), ...chunk('COMM', comm), ...chunk('SSND', ssnd)]
    const { layout, planes } = await decodeAll([...ascii('FORM'), ...be(body.length, 4), ...body])
    expect(layout.sampleRate).toBe(44100)
    expect([...planes[0]]).toEqual([0.5, -0.5])
  })

  it('reads little-endian AIFF-C and CAF, and refuses compressed ones', async () => {
    const aifc = (type: string) => {
      const comm = [...be(2, 2), ...be(1, 4), ...be(16, 2), ...rate, ...ascii(type), 0, 0]
      const body = [...ascii('AIFC'), ...chunk('COMM', comm), ...chunk('SSND', [...be(0, 4), ...be(0, 4), 0, 0x40, 0, 0xc0])]
      return [...ascii('FORM'), ...be(body.length, 4), ...body]
    }
    expect((await decodeAll(aifc('sowt'))).planes.map((p) => p[0])).toEqual([0.5, -0.5])
    await expect(decodeAll(aifc('ima4'))).rejects.toMatchObject({ code: 'unsupported-codec' })
    const rate64 = new DataView(new ArrayBuffer(8))
    rate64.setFloat64(0, 48000)
    const desc = [...new Uint8Array(rate64.buffer), ...ascii('lpcm'), ...be(2, 4), ...be(2, 4), ...be(1, 4), ...be(1, 4), ...be(16, 4)]
    const cafChunk = (id: string, body: number[]) => [...ascii(id), ...be(body.length, 8), ...body]
    const caf = [...ascii('caff'), 0, 1, 0, 0, ...cafChunk('desc', desc), ...cafChunk('data', [0, 0, 0, 0, 0, 0x40])]
    const { layout, planes } = await decodeAll(caf)
    expect(layout.sampleRate).toBe(48000)
    expect([...planes[0]]).toEqual([0.5])
  })
})

describe('container checks', () => {
  it('reads an MP3 encoder delay from the Info header', async () => {
    const frame = new Uint8Array(417)
    frame.set([0xff, 0xfb, 0x90, 0x00])
    frame.set(ascii('Info'), 36)
    frame.set(ascii('LAME'), 44)
    frame.set([576 >> 4, (576 & 15) << 4, 0], 44 + 21)
    expect(await mp3Delay(new Blob([frame]))).toBeCloseTo((576 + 529) / 44100, 9)
    expect(await mp3Delay(new Blob([new Uint8Array(417)]))).toBe(0)
  })

  it('finds an encrypted audio sample entry in moov', async () => {
    const box = (type: string, body: number[]) => [...be(body.length + 8, 4), ...ascii(type), ...body]
    const file = (entry: string) => new Blob([new Uint8Array([...box('ftyp', ascii('isom')), ...box('mdat', [1, 2, 3]), ...box('moov', box(entry, [0, 0, 0, 0]))])])
    expect(await mp4AudioIsEncrypted(file('enca'))).toBe(true)
    expect(await mp4AudioIsEncrypted(file('mp4a'))).toBe(false)
  })
})
