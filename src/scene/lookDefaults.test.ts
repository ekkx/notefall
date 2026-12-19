import { describe, expect, it, vi } from 'vitest'

vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))

import { LOOK_VALUES, retuneLookValues, settingsForLook, standardValuesOf } from './lookDefaults'
import { defaultSettings, useStore, type Settings } from '../store'
import { reportPhotorealFailure } from './keyboardLook'
import { getResolvedSettings, updateResolvedSettings } from './automatedSettings'

const withKfs = (): Settings => ({
  ...defaultSettings,
  settingsKeyframes: [
    { time: 5, settings: { hitLight: 1, hitLightWhiten: 0.3, bloomGlowStrength: 0.4 } },
    { time: 10, settings: { hitLight: 1.4, hitLightWhiten: 0.3 } }, // hit light moved by the user
    { time: 15, settings: { bloomGlowStrength: 0.2 } }, // carries nothing of these
  ],
})

describe('values that follow the keyboard look', () => {
  it('standard -> photoreal moves the untouched values in the base and in every keyframe snapshot that holds them, and back', () => {
    const p = settingsForLook(withKfs(), 'photoreal')
    expect(p.keyboardLook).toBe('photoreal')
    expect([p.hitLight, p.hitLightWhiten]).toEqual([0.8, 0])
    expect(p.settingsKeyframes[0].settings).toEqual({ hitLight: 0.8, hitLightWhiten: 0, bloomGlowStrength: 0.4 })
    expect(p.settingsKeyframes[1].settings).toEqual({ hitLight: 1.4, hitLightWhiten: 0 }) // the moved value stays
    expect(p.settingsKeyframes[2].settings).toEqual({ bloomGlowStrength: 0.2 })
    const back = settingsForLook(p, 'standard')
    expect(back.keyboardLook).toBe('standard')
    expect([back.hitLight, back.hitLightWhiten]).toEqual([1, 0.3])
    expect(back.settingsKeyframes[0].settings).toEqual({ hitLight: 1, hitLightWhiten: 0.3, bloomGlowStrength: 0.4 })
    expect(back.settingsKeyframes[1].settings.hitLight).toBe(1.4)
  })
  it('a value the user moved is not touched in either direction', () => {
    const s = { ...defaultSettings, hitLight: 0.5, hitLightWhiten: 0.6 }
    const p = settingsForLook(s, 'photoreal')
    expect([p.hitLight, p.hitLightWhiten]).toEqual([0.5, 0.6])
  })
  it('nothing to rewrite = the same object', () => {
    const s = { ...defaultSettings, hitLight: 0.5, hitLightWhiten: 0.6 }
    expect(retuneLookValues(s, 'standard', 'photoreal')).toBe(s)
  })
  it('the store switches the look as ONE undo entry covering the keyframes, and undo restores both', () => {
    const st = useStore.getState()
    useStore.setState({ settings: withKfs(), editHistory: [], editFuture: [], editingKeyframeTime: 10 }) // a keyframe is targeted
    st.beginSettingsEdit()
    useStore.getState().setLookSettings('photoreal')
    useStore.getState().endSettingsEdit()
    const s = useStore.getState()
    expect(s.editHistory.length).toBe(1)
    expect(s.settings.hitLight).toBe(0.8)
    expect(s.settings.settingsKeyframes[0].settings.hitLight).toBe(0.8)
    expect(s.settings.settingsKeyframes[1].settings.hitLightWhiten).toBe(0)
    s.undoEdit()
    const u = useStore.getState().settings
    expect(u.keyboardLook).toBe('standard')
    expect(u.hitLight).toBe(1)
    expect(u.settingsKeyframes[0].settings.hitLight).toBe(1)
    useStore.setState({ settings: defaultSettings, editHistory: [], editFuture: [], editingKeyframeTime: null })
  })
  it('resetting a targeted keyframe of a photoreal project gives photoreal\'s own values', () => {
    useStore.setState({
      settings: { ...settingsForLook(withKfs(), 'photoreal') },
      editHistory: [], editFuture: [], editingKeyframeTime: 5,
    })
    useStore.getState().resetSettings()
    const kf = useStore.getState().settings.settingsKeyframes[0].settings
    expect([kf.hitLight, kf.hitLightWhiten]).toEqual([LOOK_VALUES.photoreal.hitLight, LOOK_VALUES.photoreal.hitLightWhiten])
    useStore.setState({ settings: defaultSettings, editHistory: [], editFuture: [], editingKeyframeTime: null })
  })
  it('downgraded photoreal (asked for, standard drawn): the resolved settings read the standard values; the saved ones stay', () => {
    const saved = settingsForLook(withKfs(), 'photoreal')
    const std = standardValuesOf(saved)
    expect([std.hitLight, std.hitLightWhiten]).toEqual([1, 0.3])
    expect(std.settingsKeyframes[0].settings.hitLight).toBe(1)
    expect(saved.hitLight).toBe(0.8) // untouched
    expect(standardValuesOf(saved)).toBe(std) // cached on the object
    useStore.setState({ settings: saved })
    reportPhotorealFailure('x') // support is now 'shader_failed': photoreal asked for, standard drawn
    updateResolvedSettings()
    expect(getResolvedSettings().hitLight).toBe(1)
    expect(useStore.getState().settings.hitLight).toBe(0.8)
    useStore.setState({ settings: defaultSettings })
  })
})
