/**
 * "What is this audio / video file for?" — asked from non-React code (`projects/actions.ts`), shown by
 * `<SoundFileDialog />`. Same imperative shape as `confirm.ts`.
 */
export type SoundFileUse = 'accompaniment' | 'handVideo' | 'convert'

export type SoundFileRequest = {
  name: string
  video: boolean
  /** In the order shown; the first is preselected. */
  uses: readonly SoundFileUse[]
  resolve: (use: SoundFileUse | null) => void
}

let current: SoundFileRequest | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

/** Resolves with the chosen use, or null when cancelled. A newer request cancels an open one. */
export function askSoundFileUse(file: Omit<SoundFileRequest, 'resolve'>): Promise<SoundFileUse | null> {
  return new Promise((resolve) => {
    current?.resolve(null)
    current = { ...file, resolve }
    notify()
  })
}

export function answerSoundFileUse(use: SoundFileUse | null): void {
  const request = current
  if (!request) return
  current = null
  notify()
  request.resolve(use)
}

export const getSoundFileRequest = () => current
export function subscribeSoundFileRequest(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
