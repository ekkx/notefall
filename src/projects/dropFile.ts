import i18n from '../i18n'
import { isSoundfontName } from '../audio/soundfont/store'
import type { DropIntent } from '../ui/dropChoice'
import { track } from '../usage'
import { fileType } from '../usage/events'
import { importSoundfont, openProjectFromFile, openSoundFile } from './actions'
import { isMidiName, isProjectName, isSoundName } from './io'

export type DropFailure = { title: string; message: string }

/** What a file dropped on the window does, by its name. Returns what to tell the user when it could not be done. */
export async function openDroppedFile(
  name: string,
  getFile: () => Promise<File>,
  intent: DropIntent | null,
): Promise<DropFailure | null> {
  // A project or a MIDI: the same action the installed app and File > Open lead to, never a loader of its own.
  if (isProjectName(name) || isMidiName(name)) {
    const result = await openProjectFromFile(await getFile())
    return result.kind === 'error'
      ? { title: result.title ?? i18n.t('dialogs:drop.couldNotOpenProjectTitle'), message: result.message }
      : null
  }
  if (isSoundName(name)) {
    const result = await openSoundFile(await getFile(), intent ?? 'use')
    return result.kind === 'error'
      ? { title: result.title ?? i18n.t('dialogs:drop.couldNotLoadAudioTitle'), message: result.message }
      : null
  }
  if (isSoundfontName(name)) {
    const result = await importSoundfont(await getFile())
    return result.kind === 'error'
      ? { title: result.title ?? i18n.t('dialogs:drop.couldNotLoadSoundfontTitle'), message: result.message }
      : null
  }
  // An unsupported file is said so, or the user wonders whether the drop registered.
  track('error_surfaced', { context: 'unsupported_file', file_type: fileType(name) })
  return { title: i18n.t('dialogs:drop.unsupportedTitle'), message: i18n.t('dialogs:drop.unsupportedMessage') }
}
