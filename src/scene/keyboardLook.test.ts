import { describe, expect, it, vi } from 'vitest'

// the store pulls in the audio engine, whose sampler patches the Web Audio prototypes when it loads (no Web Audio here)
vi.mock('../audio/smoothRelease', () => ({ holdRelease: () => null }))

import { resolveLook, supportOf, setKeyboardLook, type PhotorealSupport } from './keyboardLook'
import { REAL } from './contactShading'
import { setExporting } from './previewQuality'
import { useStore, defaultSettings } from '../store'
import { isAnimatableKey } from '../midi/settingsKeyframes'
import { FULL_SLOTS, type GpuVerdict } from './gpuCaps'

const ok: PhotorealSupport = { ok: true, slotBudget: FULL_SLOTS }
const no: PhotorealSupport = { ok: false, reason: 'software_renderer', detail: 'x' }

describe('keyboard look gate', () => {
  it('draws photoreal only when it is asked for and the GPU allows it', () => {
    expect(resolveLook('photoreal', ok)).toBe('photoreal')
    expect(resolveLook('photoreal', no)).toBe('standard')
    expect(resolveLook('standard', ok)).toBe('standard')
    expect(resolveLook(undefined, ok)).toBe('standard')
    expect(resolveLook('nonsense', ok)).toBe('standard')
  })
  it('a dev override wins over the setting and the gate', () => {
    expect(resolveLook('standard', no, 'photoreal')).toBe('photoreal')
    expect(resolveLook('photoreal', ok, 'standard')).toBe('standard')
  })
  it('a GPU that cannot hold every lit-key slot is unsupported (no lit key is ever dropped)', () => {
    const v = (slotBudget: number): GpuVerdict => ({ kind: 'supported', slotBudget, warnings: [] })
    expect(supportOf(v(FULL_SLOTS)).ok).toBe(true)
    const small = supportOf(v(FULL_SLOTS - 1))
    expect(small.ok).toBe(false)
    expect(!small.ok && small.reason).toBe('few_slots')
    const un = supportOf({ kind: 'unsupported', reason: 'no_webgl2', detail: 'd' })
    expect(!un.ok && un.reason).toBe('no_webgl2')
  })
})

describe('keyboardLook setting', () => {
  it('defaults to standard, is saved with the settings and is not animatable', () => {
    expect(defaultSettings.keyboardLook).toBe('standard')
    expect(isAnimatableKey('keyboardLook')).toBe(false)
  })
  it('the render state follows the setting; a GPU-less test environment keeps the saved value but draws standard', () => {
    expect(REAL).toBe(false)
    useStore.getState().updateSettings({ keyboardLook: 'photoreal' })
    // no document here: unsupported, so the picture stays standard and the setting is untouched
    expect(useStore.getState().settings.keyboardLook).toBe('photoreal')
    expect(REAL).toBe(false)
    useStore.getState().updateSettings({ keyboardLook: 'standard' })
  })
  it('the switch refuses to photoreal on an unsupported GPU, and during an export', () => {
    expect(setKeyboardLook('photoreal')).toBe(false)
    expect(useStore.getState().settings.keyboardLook).toBe('standard')
    setExporting(true)
    expect(setKeyboardLook('photoreal')).toBe(false)
    setExporting(false)
  })
  it('Reset returns to the standard look', () => {
    useStore.getState().updateSettings({ keyboardLook: 'photoreal' })
    useStore.getState().resetSettings()
    expect(useStore.getState().settings.keyboardLook).toBe('standard')
  })
})
