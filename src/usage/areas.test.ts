import { describe, expect, it, vi } from 'vitest'
import { defaultSettings, useStore, type Settings } from '../store'
import { NOTE_LOOK_PRESETS } from '../notes/looks/noteLook'
import { areaOf, changedAreas } from './areas'

// The engine needs Web Audio.
vi.mock('../audio/engine', () => ({ audioEngine: {} }))

const edited = (patch: Partial<Settings>) => changedAreas(defaultSettings, { ...defaultSettings, ...patch })

describe('settings areas', () => {
  it('every setting is sorted: a new one needs a line in `AREAS`', () => {
    const unsorted = Object.keys(defaultSettings).filter((key) => areaOf(key) === undefined)
    expect(unsorted).toEqual([])
  })

  it('names the area of an edit', () => {
    expect(edited({ bloomGlowSize: 0.9 })).toEqual(['bloom'])
    expect(edited({ ...NOTE_LOOK_PRESETS.pool })).toEqual(['note_style'])
    expect(edited({ volume: 0.1, midiVolume: 0.2 })).toEqual([])
    expect(edited({})).toEqual([])
  })

  it('leaves out what the edit only moved along', () => {
    expect(edited({ handsEnabled: true, keyGlowEnabled: false, keyGlowHands: 'offByHands' })).toEqual(['hands'])
    expect(edited({ videoAspect: '9:16', cameraFollowEnabled: true })).toEqual(['shape'])
    expect(edited({ keyGlowEnabled: false, keyGlowHands: 'manual' })).toEqual(['key_glow'])
  })

  it('looks into the keyframe that was edited, and ignores one added or moved', () => {
    const pin = { time: 1, settings: { flashIntensity: 1 } }
    const before = { ...defaultSettings, settingsKeyframes: [pin] }
    const after = (settingsKeyframes: Settings['settingsKeyframes']) => changedAreas(before, { ...before, settingsKeyframes })
    expect(after([{ ...pin, settings: { flashIntensity: 2 } }])).toEqual(['flash'])
    expect(after([{ ...pin, time: 2 }])).toEqual([])
    expect(after([pin, { ...pin, time: 3 }])).toEqual([])
  })
})

describe('the store', () => {
  it('Reset is not an edit of every section', async () => {
    const usage = await import('.')
    const mark = vi.spyOn(usage, 'markSettingsChanged')
    const s = useStore.getState()
    s.beginSettingsEdit()
    s.updateSettings({ bloomGlowSize: 0.9 })
    s.endSettingsEdit()
    expect(mark).toHaveBeenLastCalledWith(['bloom'])
    s.resetSettings()
    expect(mark).toHaveBeenCalledTimes(1)
  })
})
