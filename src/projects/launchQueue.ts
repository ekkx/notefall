import i18n from '../i18n'
import { showAlert } from '../ui/confirm'
import { openProjectFromFile } from './actions'

// Minimal typings for the File Handling API (Chromium only; absent from lib.dom).
interface LaunchParams {
  files: readonly FileSystemFileHandle[]
}
interface LaunchQueue {
  setConsumer(consumer: (params: LaunchParams) => void): void
}

/**
 * Files the installed app was launched with (double-click in Finder /
 * Explorer, per the manifest's `file_handlers`). Goes through the same
 * action a drop uses, so the discard-changes prompt and the alert on
 * failure are shared. Only the first file is opened (a project or a MIDI
 * replaces the session / song, so several make no sense). No-op where
 * `launchQueue` doesn't exist (Safari, Firefox, a plain browser tab).
 */
export function installLaunchQueue(): void {
  const queue = (window as unknown as { launchQueue?: LaunchQueue }).launchQueue
  if (!queue) return
  queue.setConsumer(async (params) => {
    const handle = params.files[0]
    if (!handle) return
    let file: File | null = null
    try {
      file = await handle.getFile()
      const result = await openProjectFromFile(file)
      if (result.kind === 'error') throw new Error(result.message)
    } catch (err) {
      const name = file?.name ?? handle.name
      void showAlert({
        title: i18n.t('dialogs:drop.couldNotOpenProjectTitle'),
        message: i18n.t('dialogs:drop.couldNotOpenProjectMessage', {
          name,
          detail: err instanceof Error ? err.message : String(err),
        }),
        tone: 'error',
      })
    }
  })
}
