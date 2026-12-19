import i18n from '../../i18n'
import { useStore } from '../../store'
import { showAlert } from '../../ui/confirm'
import { track } from '../../usage'
import { audioEngine } from '../engine'
import { BUILTIN_PIANO_SOURCE, type PianoSource } from '../pianoSource'
import { useSoundfont } from './store'
import { defaultPresetKey } from './toPreset'
import type { SoundfontFile } from './types'

export function chosenPresetKey(file: SoundfontFile, chosen: string | null): string {
  return chosen !== null && file.presets.some((p) => p.key === chosen)
    ? chosen
    : defaultPresetKey(file.presets)
}

export function currentPianoSource(): PianoSource {
  const { file } = useSoundfont.getState()
  if (!file) return BUILTIN_PIANO_SOURCE
  return {
    kind: 'sf2',
    file,
    presetKey: chosenPresetKey(file, useStore.getState().settings.soundfontPreset),
  }
}

/** Nothing is built before the piano's first load (first play or key press); afterwards a change rebuilds it. */
export function startSoundfontSync(): () => void {
  let lastFile: SoundfontFile | null = null
  let lastKey: string | null = null
  let rebuildsInFlight = 0

  const rebuild = async (source: PianoSource) => {
    const store = useStore.getState()
    rebuildsInFlight++
    store.setLoadStatus({ state: 'loading', loaded: 0, total: 1 })
    try {
      await audioEngine.setInstrument(source, (p) =>
        store.setLoadStatus({ state: 'loading', loaded: p.loaded, total: p.total }),
      )
    } catch (e) {
      // Dropping the file sends the piano back to the built-in one through the subscription below.
      const detail = e instanceof Error ? e.message : String(e)
      const name = useSoundfont.getState().fileName ?? ''
      track('error_surfaced', { context: 'soundfont' })
      useSoundfont.getState().clearFromLoad()
      void showAlert({
        title: i18n.t('dialogs:actions.couldNotLoadSoundfontTitle'),
        message: i18n.t('dialogs:actions.couldNotLoadSoundfontMessage', { name, detail }),
        tone: 'error',
      })
    } finally {
      if (--rebuildsInFlight === 0) {
        useStore
          .getState()
          .setLoadStatus(audioEngine.hasSampler() ? { state: 'ready' } : { state: 'idle' })
      }
    }
  }

  const apply = () => {
    const { file } = useSoundfont.getState()
    const key = file
      ? chosenPresetKey(file, useStore.getState().settings.soundfontPreset)
      : null
    if (file === lastFile && key === lastKey) return
    lastFile = file
    lastKey = key
    const source: PianoSource = file
      ? { kind: 'sf2', file, presetKey: key as string }
      : BUILTIN_PIANO_SOURCE
    if (audioEngine.hasSampler()) void rebuild(source)
    else void audioEngine.setInstrument(source)
  }

  const offFile = useSoundfont.subscribe(apply)
  const offSettings = useStore.subscribe(apply)
  return () => {
    offFile()
    offSettings()
  }
}
