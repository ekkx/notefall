import { create } from 'zustand'
import { useStore } from '../../store'
import { parseSoundfont } from './parser'
import type { SoundfontFile } from './types'

/** Same entry points as `useUserAudio`: `setFromFile` / `clear` are user gestures (dirty), the others project loads. */
type SoundfontStore = {
  fileName: string | null
  fileBytes: ArrayBuffer | null
  file: SoundfontFile | null
  loading: boolean
  error: string | null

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
  const reset = () =>
    set({ fileName: null, fileBytes: null, file: null, loading: false, error: null })

  const load = async (bytes: ArrayBuffer, fileName: string) => {
    set({ loading: true, error: null })
    try {
      const file = await parseSoundfont(new Uint8Array(bytes))
      set({ fileName, fileBytes: bytes, file, loading: false, error: null })
    } catch (e) {
      set({
        fileName: null,
        fileBytes: null,
        file: null,
        loading: false,
        error: e instanceof Error ? e.message : 'Could not read the SoundFont',
      })
      throw e
    }
  }

  return {
    fileName: null,
    fileBytes: null,
    file: null,
    loading: false,
    error: null,
    setFromFile: async (file) => {
      await load(await file.arrayBuffer(), file.name)
      useStore.getState().updateSettings({ soundfontPreset: null })
      useStore.getState().markDirty()
    },
    setFromBytes: async (bytes, fileName) => {
      await load(bytes, fileName)
    },
    clearFromLoad: () => reset(),
    clear: () => {
      if (get().file === null && get().fileBytes === null) return
      reset()
      useStore.getState().updateSettings({ soundfontPreset: null })
      useStore.getState().markDirty()
    },
  }
})
