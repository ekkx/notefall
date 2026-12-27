import { afterEach, describe, expect, it, vi } from 'vitest'

const rate = vi.hoisted(() => ({ value: null as number | null }))
vi.mock('../audio/engine', () => ({ audioEngine: { contextSampleRate: () => rate.value } }))

import { TAIL_SECONDS, computeExportTimeline } from './timeline'
import { exportSampleRate, preferredExportRate } from './sampleRate'
import type { ParsedSong } from '../midi/types'
import type { Settings } from '../store'
import type { UserAudioTrack } from './synth/types'

const song = (duration: number): ParsedSong => ({ name: 't', duration, notes: [], pedals: [], tracks: [] })
const settings = (o: Partial<Settings> = {}) =>
  ({
    midiOffsetSec: 0,
    midiTrimStartSec: 0,
    midiTrimEndSec: null,
    midiSpeedAutomation: [],
    handVideoEnabled: false,
    handVideoOffsetSec: 0,
    handVideoTrimStartSec: 0,
    handVideoTrimEndSec: null,
    ...o,
  }) as unknown as Settings
const audio = (duration: number, o: Partial<UserAudioTrack> = {}) =>
  ({ buffer: { duration }, offsetSec: 0, trimStartSec: 0, trimEndSec: null, ...o }) as unknown as UserAudioTrack

describe('computeExportTimeline', () => {
  it('is the song plus the 5 s tail', () => {
    expect(TAIL_SECONDS).toBe(5)
    expect(computeExportTimeline(song(20), settings(), null).totalDuration).toBe(25)
  })

  it('shifts the end by the MIDI offset', () => {
    expect(computeExportTimeline(song(20), settings({ midiOffsetSec: 3 }), null).totalDuration).toBe(28)
  })

  it('collapses to the trim end', () => {
    const t = computeExportTimeline(song(20), settings({ midiTrimEndSec: 8 }), null)
    expect(t.totalDuration).toBe(13)
    expect(t.midiTrimEnd).toBe(8)
  })

  it('maps the trim end through the speed automation (half speed doubles it)', () => {
    const t = computeExportTimeline(song(10), settings({ midiSpeedAutomation: [{ time: 0, value: 0.5 }] }), null)
    expect(t.totalDuration).toBeCloseTo(25, 5)
  })

  it('follows a longer accompaniment, trimmed and offset', () => {
    const t = computeExportTimeline(song(10), settings(), audio(30, { offsetSec: 2, trimEndSec: 20 }))
    expect(t.audioTrimEnd).toBe(20)
    expect(t.totalDuration).toBe(22 + 5)
  })

  it('clamps the audio trim end to the buffer and the start to 0', () => {
    const t = computeExportTimeline(song(1), settings(), audio(10, { trimStartSec: -4, trimEndSec: 99 }))
    expect(t.audioTrimStart).toBe(0)
    expect(t.audioTrimEnd).toBe(10)
  })

  it('has no tail and no length without a song, audio or video', () => {
    expect(computeExportTimeline(song(0), settings(), null).totalDuration).toBe(0)
  })

  it('audio alone ends where it ends: offset and trim, no tail', () => {
    expect(computeExportTimeline(song(0), settings(), audio(7)).totalDuration).toBe(7)
    const t = computeExportTimeline(song(0), settings({ midiOffsetSec: 40 }), audio(30, { offsetSec: 2, trimEndSec: 20 }))
    expect(t.totalDuration).toBe(22)
  })
})

describe('export sample rate', () => {
  afterEach(() => {
    rate.value = null
    vi.unstubAllGlobals()
  })

  it('follows a 44.1 / 48 kHz realtime context, otherwise 48 kHz', () => {
    rate.value = 44100
    expect(preferredExportRate('wav')).toBe(44100)
    rate.value = 48000
    expect(preferredExportRate('wav')).toBe(48000)
    for (const r of [16000, 24000, 96000, null]) {
      rate.value = r
      expect(preferredExportRate('wav')).toBe(48000)
    }
  })

  it('Opus is always 48 kHz', () => {
    rate.value = 44100
    expect(preferredExportRate('opus')).toBe(48000)
    expect(preferredExportRate()).toBe(44100)
  })

  it('WAV takes the rate as is without probing', async () => {
    rate.value = 44100
    expect(await exportSampleRate('wav')).toBe(44100)
  })

  it('AAC keeps 44.1 kHz when the encoder supports it, else falls back to 48 kHz', async () => {
    rate.value = 44100
    vi.stubGlobal('AudioEncoder', { isConfigSupported: async () => ({ supported: true }) })
    expect(await exportSampleRate('mp4a.40.2')).toBe(44100)
    vi.stubGlobal('AudioEncoder', { isConfigSupported: async () => ({ supported: false }) })
    expect(await exportSampleRate('mp4a.40.2')).toBe(48000)
    vi.stubGlobal('AudioEncoder', { isConfigSupported: async () => Promise.reject(new Error('x')) })
    expect(await exportSampleRate('mp4a.40.2')).toBe(48000)
  })

  it('AAC without WebCodecs is 48 kHz; at 48 kHz no probe is needed', async () => {
    rate.value = 44100
    vi.stubGlobal('AudioEncoder', undefined)
    expect(await exportSampleRate('mp4a.40.2')).toBe(48000)
    rate.value = 48000
    expect(await exportSampleRate('mp4a.40.2')).toBe(48000)
  })
})
