import { describe, expect, it } from 'vitest'
import type { Settings } from '../store'
import { discardsWork, identityAfterLanding, landingHeld, savedSessionOpen, type Work } from './landing'

const idle = { handVideoSetup: false, saving: 0, audioLoading: false }
const song = () => ({ name: 's', notes: [], tracks: [] }) as unknown as Work['song']
const defaultSettings = { midiOffsetSec: 0, userAudioOffsetSec: 0, handVideoTrimStartSec: 0, midiSpeedAutomation: [], settingsKeyframes: [], noteColor: '#fff', bloomStart: 0.5 } as unknown as Settings
const base: Work = { song: song(), settings: defaultSettings, audio: null }
const with_ = (settings: Partial<Work['settings']>): Work => ({ ...base, settings: { ...defaultSettings, ...settings } })

describe('landing a conversion', () => {
  it('waits for a save, the hand video setup and audio being read', () => {
    expect(landingHeld(idle)).toBe(false)
    expect(landingHeld({ ...idle, saving: 1 })).toBe(true)
    expect(landingHeld({ ...idle, handVideoSetup: true })).toBe(true)
    expect(landingHeld({ ...idle, audioLoading: true })).toBe(true)
  })

  it('knows a save that outlived its session', () => {
    expect(savedSessionOpen(3, 3)).toBe(true)
    expect(savedSessionOpen(3, 4)).toBe(false)
  })

  it('asks about work it would discard', () => {
    expect(discardsWork(base, base, false)).toBe(false)
    expect(discardsWork(base, { ...base, song: song() }, false)).toBe(true)
    expect(discardsWork(base, { ...base, audio: new ArrayBuffer(1) }, false)).toBe(true)
    expect(discardsWork(base, with_({ settingsKeyframes: [{ time: 1, settings: {} }] }), false)).toBe(true)
    expect(discardsWork(base, with_({ midiSpeedAutomation: [{ time: 1, speed: 2 }] as never }), false)).toBe(true)
    expect(discardsWork(base, with_({ userAudioOffsetSec: 1 }), false)).toBe(true)
    expect(discardsWork(base, with_({ handVideoTrimStartSec: 1 }), false)).toBe(true)
  })

  it('does not ask about a look change, which stays', () => {
    expect(discardsWork(base, with_({ noteColor: '#123456', bloomStart: 0.9 }), false)).toBe(false)
  })

  it('under a clip keeps keyframes and audio', () => {
    expect(discardsWork(base, with_({ settingsKeyframes: [{ time: 1, settings: {} }] }), true)).toBe(false)
    expect(discardsWork(base, { ...base, audio: new ArrayBuffer(1) }, true)).toBe(false)
    expect(discardsWork(base, with_({ midiOffsetSec: 2 }), true)).toBe(true)
  })

  it('starts a new project for a file from outside', () => {
    expect(identityAfterLanding(false, 'take')).toEqual({ currentFile: null, projectName: 'take' })
    expect(identityAfterLanding(true, 'take')).toBeNull()
  })
})
