import { create } from 'zustand'
import { registerSoundfontBridge, useStore, type SoundfontSnapshot } from '../../store'
import { parseSoundfont } from './parser'
import type { SoundfontFile } from './types'

/**
 * The loaded `.sf2`. Same entry points as `useUserAudio`: `setFromFile` / `clear` are user gestures (one undo
 * entry, dirty), `setFromBytes` / `clearFromLoad` are project loads. Whether the file plays is the setting
 * `soundfontActive`; loading a file turns it on, removing it turns it off.
 */
type SoundfontStore = {
  fileName: string | null
  fileBytes: ArrayBuffer | null
  file: SoundfontFile | null
  loading: boolean

  setFromFile: (file: File) => Promise<void>
  setFromBytes: (bytes: ArrayBuffer, fileName: string) => Promise<void>
  clearFromLoad: () => void
  clear: () => void
}

export const SOUNDFONT_EXTENSIONS = ['.sf2']

export function isSoundfontName(name: string): boolean {
  return /\.sf2$/i.test(name)
}

export const useSoundfont = create<SoundfontStore>((set, get) => {
  const reset = () => set({ fileName: null, fileBytes: null, file: null, loading: false })

  const snapshot = (): SoundfontSnapshot => {
    const { settings } = useStore.getState()
    return {
      bytes: get().fileBytes,
      fileName: get().fileName,
      active: settings.soundfontActive,
      preset: settings.soundfontPreset,
    }
  }

  const load = async (bytes: ArrayBuffer, fileName: string) => {
    set({ loading: true })
    try {
      const file = await parseSoundfont(new Uint8Array(bytes))
      set({ fileName, fileBytes: bytes, file, loading: false })
    } catch (e) {
      // A file that can't be read leaves the current one (and its preset) as they were.
      set({ loading: false })
      throw e
    }
  }

  /** One undo entry for a user change of the file: the state before it, pushed once the change is in place. */
  const commit = (before: SoundfontSnapshot, active: boolean) => {
    const store = useStore.getState()
    store.updateSettings({ soundfontActive: active, soundfontPreset: null })
    store.pushSoundfontSnapshot(before)
    store.markDirty()
  }

  return {
    fileName: null,
    fileBytes: null,
    file: null,
    loading: false,
    setFromFile: async (file) => {
      const bytes = await file.arrayBuffer()
      const before = snapshot()
      await load(bytes, file.name)
      commit(before, true)
    },
    setFromBytes: async (bytes, fileName) => {
      await load(bytes, fileName)
    },
    clearFromLoad: () => {
      reset()
    },
    clear: () => {
      if (get().file === null && get().fileBytes === null) return
      const before = snapshot()
      reset()
      commit(before, false)
    },
  }
})

let restoreGeneration = 0

// Undo / redo of loading, replacing and removing the file (see `EditEntry`).
registerSoundfontBridge(
  () => {
    const s = useSoundfont.getState()
    const { settings } = useStore.getState()
    return {
      bytes: s.fileBytes,
      fileName: s.fileName,
      active: settings.soundfontActive,
      preset: settings.soundfontPreset,
    }
  },
  (snap) => {
    const mine = ++restoreGeneration
    const settle = (hasFile: boolean) =>
      useStore.getState().updateSettings({ soundfontActive: snap.active && hasFile, soundfontPreset: snap.preset })
    if (snap.bytes && snap.fileName) {
      const { fileName } = snap
      void parseSoundfont(new Uint8Array(snap.bytes)).then(
        (file) => {
          if (mine !== restoreGeneration) return
          useSoundfont.setState({ fileName, fileBytes: snap.bytes, file, loading: false })
          settle(true)
        },
        () => {
          if (mine !== restoreGeneration) return
          useSoundfont.getState().clearFromLoad()
          settle(false)
        },
      )
    } else {
      useSoundfont.getState().clearFromLoad()
      settle(false)
    }
  },
)
