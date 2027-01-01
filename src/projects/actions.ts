import i18n from '../i18n'
import { audioEngine } from '../audio/engine'
import { parseMidi } from '../midi/parse'
import { serializeMidi } from '../midi/serialize'
import { applyNoteHands, collectNoteHands } from '../midi/noteHands'
import { useCustomTexture } from '../notes/customTexture'
import { useStageBackground } from '../scene/stageBackground'
import { isBackgroundVideoMime, useStageBackgroundVideo } from '../scene/stageBackgroundVideo'
import { AUDIO_EXTENSIONS, isAudioName, prepareUserAudio, useUserAudio, type PreparedUserAudio } from '../audio/userAudio'
import { handsForFile, handsFromFile } from '../hands/serverHands'
import { HandVideoError, HandVideoLoadSuperseded, VIDEO_EXTENSIONS, hasVideoTrack, isVideoName, useHandVideo } from '../video/handVideo'
import { autoPlaceHandVideo } from '../video/autoplace'
import { captureHandVideoBaseline, openHandVideoSetup } from '../video/setup'
import { validKeys } from '../video/geometry'
import { recorder } from '../audio/recorder'
import { clampVelocityCurve, type VelocityCurve } from '../audio/velocityCurve'
import { ROOM_KEYS } from '../audio/reverbConfig'
import { FIRST_VISIT_DEMO } from '../demos'
import type { ParsedSong } from '../midi/types'
import { createSteadyProgress, isConverting, useConversionJob, whileSaving } from './conversionJob'
import { discardsWork, identityAfterLanding, landingHeld, savedSessionOpen, type Work } from './landing'
import { raceWithAbort } from '../export/async'
import { firstVisit } from '../firstVisit'
import { handsSoon } from '../hands/handsSoon'
import { isSoundfontName, SOUNDFONT_EXTENSIONS, useSoundfont } from '../audio/soundfont/store'
import { useStore } from '../store'
import { track } from '../usage'
import { convertCause, durationBucket, fileType, lengthBucket, type ConvertCause, type ConvertSource, type SongSource, type UsageEvents } from '../usage/events'
import { noteDemo, songKind } from '../usage/songKind'
import { trackSongOpened } from './songOpened'
import { showAlert, showConfirm } from '../ui/confirm'
import {
  ensureExtension,
  isMidiName,
  isProjectName,
  isSoundName,
  SOUND_ONLY_VIDEO_EXTENSIONS,
  openFromHandle,
  pack,
  pickFile,
  saveTo,
  showOpen,
  showSaveAs,
  stripExtension,
  unpack,
} from './io'
import { addRecent, removeRecent, type RecentEntry } from './recent'
import type { FileRef, Project } from './types'
import { defaultSettings, type Settings } from '../store'
import { carryMasterGain } from '../audio/masterGain'
import { carryHandBrightness } from '../scene/skinAlbedo'

/**
 * Lenient merge of saved partial settings on top of current defaults.
 * Missing keys fill from `defaultSettings`; unknown keys drop silently
 * — that's what makes adding/removing a settings key a free change.
 * Inlined here (rather than living in a separate module) since the
 * project is pre-1.0 with no users, so we don't need a versioned
 * migration system; if a saved key is renamed in the future we'll add
 * one back at that point.
 */
function loadSettings(saved: Partial<Settings> | undefined): Settings {
  // Copy only keys the current build knows: a plain spread would carry
  // removed / renamed keys along in memory and write them back on save.
  const known: Partial<Settings> = {}
  const carried: Partial<Settings> = carryHandBrightness(carryMasterGain(saved ?? {}))
  for (const key of Object.keys(carried) as (keyof Settings)[]) {
    if (key in defaultSettings) (known as Record<string, unknown>)[key] = carried[key]
  }
  // A project saved before the current reverb (no `reverbAmount`) gets the default room: its room keys
  // that kept their names (e.g. `reverbDecayTime`) were set for a different reverb and sound different now.
  if (!saved || !('reverbAmount' in saved)) {
    for (const key of ROOM_KEYS) delete (known as Record<string, unknown>)[key]
  }
  // A hand-edited or damaged curve must not reach the engine as it is.
  if (known.velocityCurve) {
    const c = known.velocityCurve as Partial<VelocityCurve>
    const ok = (['p0', 'p1', 'p2', 'p3', 'p4'] as const).every(
      (k) => Number.isFinite(c[k]?.x) && Number.isFinite(c[k]?.y),
    )
    known.velocityCurve = ok ? clampVelocityCurve(c as VelocityCurve) : defaultSettings.velocityCurve
  }
  return { ...defaultSettings, ...known }
}

/**
 * Top-level project actions used by the Toolbar buttons and global
 * shortcuts (Cmd+S). They orchestrate file I/O, MIDI parse/serialize,
 * the zustand store, and the audio engine in one place so call sites
 * can stay one-liners.
 *
 * Each action returns a `Result` describing what happened — `'ok'` /
 * `'cancelled'` (user dismissed picker) / `'error'` (raised toast). The
 * Toolbar surfaces errors as inline status; the cancel case is silent.
 */

export type ActionResult =
  | { kind: 'ok' }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string; title?: string }

/** The technical detail goes to the console; the screen gets `message`. */
function failed(e: unknown, message = i18n.t('dialogs:actions.tryAgain')): string {
  console.error(e)
  return message
}

function suggestedFilename(): string {
  const s = useStore.getState()
  // Explicit user-edited project name wins so Save As / new-file Save
  // both reflect a recently-typed rename even when an existing
  // currentFile is in play.
  if (s.projectName) return ensureExtension(s.projectName)
  if (s.currentFile) return s.currentFile.name
  // Prefer the loaded MIDI's filename (without .mid) as the seed; otherwise
  // a generic name. The user can rename in the Save As dialog anyway.
  if (s.song?.name) {
    const base = s.song.name.replace(/\.midi?$/i, '')
    return ensureExtension(base || 'Untitled')
  }
  return ensureExtension('Untitled')
}

async function buildProjectFromState(name: string): Promise<Project> {
  const s = useStore.getState()
  const tex = useCustomTexture.getState()
  const background = useStageBackground.getState()
  const audio = useUserAudio.getState()
  const video = useHandVideo.getState()
  const sf = useSoundfont.getState()
  const now = Date.now()
  const videoBytes = video.blob ? new Uint8Array(await video.blob.arrayBuffer()) : null
  const backgroundVideo = useStageBackgroundVideo.getState()
  const backgroundVideoBytes = backgroundVideo.blob ? new Uint8Array(await backgroundVideo.blob.arrayBuffer()) : null
  return {
    // User-edited project name takes precedence over the on-disk
    // filename so a rename without subsequent Save As still persists
    // into manifest.name.
    name: s.projectName || stripExtension(name),
    createdAt: now,
    updatedAt: now,
    settings: s.settings,
    // `preserveTracks` so per-track names (and therefore per-track
    // colours indexed by `NoteEvent.track`) survive the round-trip.
    // The user-facing "Save Song as MIDI…" download still uses the
    // single-track default — those are separate code paths.
    songMidi: s.song ? serializeMidi(s.song, { preserveTracks: true }) : null,
    // Hands / fingers aren't representable in the SMF; they ride in the manifest.
    noteHands: s.song ? collectNoteHands(s.song) : null,
    // (the user's work is saved without them if need be: they can be made again)
    hands: s.song ? await handsForFile(s.songLoadId).catch((e) => { console.error('hands: not saved', e); return null }) : null,
    // Capture the custom texture even if `noteTexture !== 'custom'` —
    // the user may have switched presets temporarily and we don't want
    // to drop their image on save. The noteTexture setting is what
    // controls *display*; the bytes are kept available either way.
    customTexture:
      tex.fileBytes && tex.fileMime && tex.fileName
        ? { bytes: tex.fileBytes, mime: tex.fileMime, fileName: tex.fileName }
        : null,
    stageBackground:
      background.fileBytes && background.fileMime && background.fileName
        ? {
            bytes: background.fileBytes,
            mime: background.fileMime,
            fileName: background.fileName,
          }
        : backgroundVideoBytes && backgroundVideo.mime && backgroundVideo.fileName
          ? { bytes: backgroundVideoBytes, mime: backgroundVideo.mime, fileName: backgroundVideo.fileName }
          : null,
    userAudio:
      audio.fileBytes && audio.fileMime && audio.fileName
        ? {
            bytes: audio.fileBytes,
            mime: audio.fileMime,
            fileName: audio.fileName,
          }
        : null,
    handVideo:
      videoBytes && video.fileName && video.mime
        ? { bytes: videoBytes, mime: video.mime, fileName: video.fileName }
        : null,
    soundfont: sf.fileBytes && sf.fileName ? { bytes: sf.fileBytes, fileName: sf.fileName } : null,
  }
}

// ───────── Open ─────────

async function confirmDiscardIfDirty(messagePrefix: string, confirmLabel: string): Promise<boolean> {
  if (!useStore.getState().dirty) return true
  return showConfirm({
    title: i18n.t('dialogs:actions.discardTitle'),
    message: i18n.t('dialogs:actions.discardMessage', { prefix: messagePrefix }),
    confirmLabel,
    cancelLabel: i18n.t('dialogs:actions.cancel'),
    destructive: true,
  })
}

/**
 * Shared "I have a project's bytes + a FileRef, apply it to the
 * session" path. Used by both `openProject` (file picker) and
 * `openRecent` (handle from the recents list) so the unpack / migrate /
 * audio sync / recent-list update logic stays in one place.
 */
/**
 * Apply a raw MIDI file's bytes — replaces the loaded song while
 * leaving settings and the custom texture alone (the user opened a
 * MIDI, not a whole project). `ref` is recorded so the title bar can
 * show the filename, but `currentFile` stays null since `Save` /
 * `Save As` always produce `.nfz`, never `.mid`.
 */
async function applyOpenedMidi(
  buf: ArrayBuffer,
  name: string,
  source: SongSource,
): Promise<ActionResult> {
  let parsed
  try {
    parsed = await parseMidi(buf, name)
  } catch (e) {
    track('error_surfaced', { context: 'midi_parse' })
    return {
      kind: 'error',
      title: i18n.t('dialogs:actions.couldNotLoadMidiTitle'),
      message: failed(e, i18n.t('dialogs:actions.couldNotLoadMidiMessage', { name })),
    }
  }
  replaceSong(parsed, name, source)
  return { kind: 'ok' }
}

/** The loaded song gives way to `parsed`, from a file called `name`; settings and attached media of the look stay. */
function replaceSong(parsed: ParsedSong, name: string, source: SongSource): void {
  // Name the session after the file (minus extension) so the title
  // and a later Save As show it. A name that
  // only came from the replaced song (a demo's title, the previous MIDI's
  // file name) goes with it; a name the user typed, or the open project
  // file's, is kept: opening a MIDI replaces only the song.
  const { projectName: existing, currentFile, song: previousSong } = useStore.getState()
  const stripMidi = (n: string) => n.replace(/\.midi?$/i, '')
  const keepName =
    !!existing && (currentFile !== null || !previousSong || existing !== stripMidi(previousSong.name))
  const seedName = stripMidi(name) || 'Untitled'
  // Opening a different MIDI: drop the previous song's pins / clip
  // length / speed (they're keyed to the old timeline). Inspector
  // look is kept.
  // Over a project file, `dirty` stays measured against that file: it still holds the old song, and Save overwrites it.
  useStore.getState().setSong(parsed, { resetTimeline: true, sameProject: currentFile !== null })
  if (!keepName) useStore.setState({ projectName: seedName })
  audioEngine.loadSong(parsed)
  useStore.getState().setTransport('stopped')
  trackSongOpened(source)
}

async function applyOpenedProject(
  buf: ArrayBuffer,
  ref: FileRef | null,
  /** null: not the user's doing, so no usage event */
  source: SongSource | null,
): Promise<ActionResult> {
  let project: Project
  try {
    project = await unpack(buf)
  } catch (e) {
    track('error_surfaced', { context: 'project_open' })
    // No file of the user's (`ref` null): a demo that did not arrive whole.
    const message = ref ? i18n.t('dialogs:actions.fileDamaged', { name: ref.name }) : i18n.t('dialogs:actions.couldNotLoadDemo')
    return { kind: 'error', message: failed(e, message) }
  }

  const settings = loadSettings(project.settings)

  let song = null
  if (project.songMidi) {
    try {
      song = applyNoteHands(await parseMidi(project.songMidi, project.name), project.noteHands)
    } catch (e) {
      track('error_surfaced', { context: 'midi_parse' })
      return {
        kind: 'error',
        message: failed(e, i18n.t('dialogs:actions.fileDamaged', { name: ref?.name ?? project.name })),
      }
    }
  }

  useStore.getState().loadProject(settings, song, ref, project.name)
  handsFromFile(project.hands)
  if (song) audioEngine.loadSong(song)
  else audioEngine.unloadSong()
  useStore.getState().setTransport('stopped')

  // Restore (or clear) the custom texture image. Goes through the
  // dedicated `setFromBytes` / `clearFromLoad` paths so it doesn't
  // re-mark the just-loaded project as dirty.
  if (project.customTexture) {
    void useCustomTexture
      .getState()
      .setFromBytes(project.customTexture.bytes, project.customTexture.mime, project.customTexture.fileName)
  } else {
    useCustomTexture.getState().clearFromLoad()
  }

  // Clear first so a corrupt replacement cannot leave the previous
  // project's image visible. Decoding then restores the new asset
  // asynchronously; failure falls back to the solid background colour.
  const backgroundStore = useStageBackground.getState()
  backgroundStore.clearFromLoad()
  if (project.stageBackground) {
    const { bytes, mime, fileName } = project.stageBackground
    const isVideo = isBackgroundVideoMime(mime)
    const blob = isVideo ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }) : null
    void (blob ? backgroundStore.setFromBlob(blob, mime, fileName) : backgroundStore.setFromBytes(bytes as ArrayBuffer, mime, fileName))
      .catch((e) => {
        // A video this browser can't play is kept as it is, so Save still writes it back.
        if (blob) useStageBackgroundVideo.getState().keepUndecodable(blob, fileName, mime)
        track('error_surfaced', { context: 'stage_background' })
        void showAlert({
          title: i18n.t('inspector:backgroundImage.loadErrorTitle'),
          message: failed(e, i18n.t('inspector:backgroundImage.loadErrorMessage', { name: project.stageBackground?.fileName ?? '' })),
          tone: 'error',
        })
      })
  }

  // Same pattern for the user-provided accompaniment audio. The decode
  // is async (non-trivial for MP3s); we fire-and-forget so the rest of
  // the project loads immediately. The Layout-level effect that syncs
  // the AudioBuffer into the engine picks it up once decoding finishes.
  // Every opened project, a bundled demo included, is a different take: the hand video on screen goes with the old one.
  useHandVideo.getState().clear()
  if (project.userAudio) {
    void useUserAudio
      .getState()
      .setFromBytes(project.userAudio.bytes, project.userAudio.mime, project.userAudio.fileName)
  } else {
    useUserAudio.getState().clearFromLoad()
  }
  if (project.handVideo) {
    const { bytes, mime, fileName } = project.handVideo
    void useHandVideo
      .getState()
      .load(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }), fileName, mime)
      .then(() => {
        // A project saved before the keyboard detector has no usable placement: find it again.
        if (validKeys(useStore.getState().settings.handVideoKeys).length === 0) void autoPlaceHandVideo({ keepDirty: true })
      })
      .catch((e) => {
        // Another project was opened meanwhile: this video is no longer wanted.
        if (e instanceof HandVideoLoadSuperseded) return
        // Undecodable here (e.g. HEVC): keep the file so Save still writes it, and say so.
        useHandVideo.getState().keepUndecodable(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }), fileName, mime)
        track('error_surfaced', { context: 'hand_video' })
        void showAlert({
          title: i18n.t('video:error.loadTitle'),
          message: describeHandVideoError(e, fileName),
          tone: 'error',
        })
      })
  }

  // Cleared first so a corrupt SoundFont falls back to the built-in piano, not the previous project's.
  useSoundfont.getState().clearFromLoad()
  if (project.soundfont) {
    void useSoundfont
      .getState()
      .setFromBytes(project.soundfont.bytes, project.soundfont.fileName)
      .catch(() => {
        track('error_surfaced', { context: 'soundfont' })
        void showAlert({
          title: i18n.t('dialogs:actions.couldNotLoadSoundfontTitle'),
          message: i18n.t('dialogs:actions.couldNotLoadSoundfontMessage', {
            name: project.soundfont?.fileName ?? '',
          }),
          tone: 'error',
        })
      })
  }

  // Move-to-top in the recents list. No-op on browsers without FSA
  // (ref.handle === null), see `recent.ts`. Skipped entirely for demo
  // loads (ref === null) — bundled demos aren't user files and
  // shouldn't pollute the recents menu.
  if (ref) void addRecent(ref)

  noteDemo(ref ? null : song)
  if (source) trackSongOpened(source)
  return { kind: 'ok' }
}

/**
 * Show the unified Open picker — accepts both `.nfz` projects and raw
 * MIDI files — and dispatches to the right loader by filename. `.nfz`
 * replaces the whole session (settings + song + texture); `.mid`
 * replaces only the loaded song.
 *
 * Gates on the `dirty` flag via the in-app confirm modal — opening a
 * file is destructive (it discards in-session edits) so we don't
 * proceed silently. Single source of truth so Toolbar + Cmd+O behave
 * identically.
 */
export async function openProject(): Promise<ActionResult> {
  let opened: Awaited<ReturnType<typeof showOpen>>
  try {
    opened = await showOpen()
  } catch (e) {
    return { kind: 'error', message: failed(e) }
  }
  if (!opened) return { kind: 'cancelled' }

  // Audio and video are added to the current song (accompaniment / hand
  // video) rather than replacing the session, so they skip the discard
  // prompt. That prompt therefore runs after the pick (we only know the
  // type then). A SoundFont likewise changes only the piano's sound.
  if (isSoundfontName(opened.ref.name)) return importSoundfont(opened.file)
  if (isSoundName(opened.ref.name)) return openSoundFile(opened.file)

  const proceed = await confirmDiscardIfDirty(
    i18n.t('dialogs:actions.openReplace'),
    i18n.t('dialogs:actions.discardAndOpen'),
  )
  if (!proceed) return { kind: 'cancelled' }

  let buf: ArrayBuffer
  try {
    buf = await opened.file.arrayBuffer()
  } catch (e) {
    return { kind: 'error', message: failed(e) }
  }
  if (isMidiName(opened.ref.name)) {
    return applyOpenedMidi(buf, opened.ref.name, 'midi_file')
  }
  return applyOpenedProject(buf, opened.ref, 'project')
}

/**
 * Apply a file the caller already has in hand (e.g. from a drag-and-drop
 * into the canvas). Dispatches to the project or MIDI loader by
 * filename. Same dirty-confirm + apply pipeline as `openProject`, but
 * skips the picker. `handle` ends up null since dropped files don't
 * carry an FSA write handle — `Save` therefore falls through to
 * `Save As` until the user picks a destination.
 */
export async function openProjectFromFile(file: File): Promise<ActionResult> {
  const proceed = await confirmDiscardIfDirty(
    // A MIDI asks in the words of File > Open, a project names itself.
    isMidiName(file.name) ? i18n.t('dialogs:actions.openReplace') : i18n.t('dialogs:actions.openReplaceNamed', { name: file.name }),
    i18n.t('dialogs:actions.discardAndOpen'),
  )
  if (!proceed) return { kind: 'cancelled' }

  let buf: ArrayBuffer
  try {
    buf = await file.arrayBuffer()
  } catch (e) {
    return { kind: 'error', message: failed(e) }
  }
  if (isMidiName(file.name)) {
    return applyOpenedMidi(buf, file.name, 'drop')
  }
  if (isProjectName(file.name)) {
    return applyOpenedProject(buf, { name: file.name, handle: null }, 'drop')
  }
  return {
    kind: 'error',
    title: i18n.t('dialogs:drop.unsupportedTitle'),
    message: i18n.t('dialogs:drop.unsupportedMessage'),
  }
}

/**
 * Reopen a project from a Recent Files entry. Same flow as `openProject`
 * but skips the picker and the dirty-confirm uses a slightly different
 * label. If the handle is stale (file moved / deleted / permission
 * denied), the entry is dropped from the recents list so the menu
 * doesn't keep showing dead items.
 */
export async function openRecent(entry: RecentEntry): Promise<ActionResult> {
  const proceed = await confirmDiscardIfDirty(
    i18n.t('dialogs:actions.openReplaceNamed', { name: entry.name }),
    i18n.t('dialogs:actions.discardAndOpen'),
  )
  if (!proceed) return { kind: 'cancelled' }

  const opened = await openFromHandle(entry.handle)
  if (!opened) {
    removeRecent(entry.id)
    track('error_surfaced', { context: 'project_open' })
    return {
      kind: 'error',
      message: i18n.t('dialogs:actions.couldNotOpenNamed', { name: entry.name }),
    }
  }

  return applyOpenedProject(opened.buf, opened.ref, 'recent')
}

// ───────── Demo ─────────

/**
 * Load a bundled `.nfz` demo project from a static URL. Same dirty
 * confirm + apply pipeline as `openProjectFromFile`, but the project
 * loads with `currentFile = null` so it doesn't appear "saved" — Save
 * falls through to Save As, letting the user fork the demo into their
 * own file. Demos are not added to the recents list.
 */
export async function loadDemoProject(label: string, url: string): Promise<ActionResult> {
  const proceed = await confirmDiscardIfDirty(
    i18n.t('dialogs:actions.loadDemoReplace', { label }),
    i18n.t('dialogs:actions.discardAndLoad'),
  )
  if (!proceed) return { kind: 'cancelled' }

  let buf: ArrayBuffer
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    buf = await res.arrayBuffer()
  } catch (e) {
    track('error_surfaced', { context: 'demo_load' })
    return {
      kind: 'error',
      message: failed(e, i18n.t('dialogs:actions.couldNotLoadDemo')),
    }
  }
  track('demo_loaded', { demo_label: label })
  return applyOpenedProject(buf, null, 'demo')
}

/**
 * On a first visit the app starts with a demo song instead of empty (not playing, clean, nothing downloaded for it but
 * the project itself). Does nothing if the visitor got to something first; a failure just leaves the app empty.
 */
let firstVisitDemoStarted = false
export async function loadFirstVisitDemo(): Promise<void> {
  if (!firstVisit || !FIRST_VISIT_DEMO || firstVisitDemoStarted) return
  firstVisitDemoStarted = true
  try {
    const res = await fetch(FIRST_VISIT_DEMO.url)
    if (!res.ok) return
    const buf = await res.arrayBuffer()
    const s = useStore.getState()
    const audio = useUserAudio.getState()
    if (audio.loading || audio.fileBytes || s.song || s.dirty || s.currentFile || s.countInBeat > 0 || recorder.getState() !== 'idle' || isConverting()) return
    await applyOpenedProject(buf, null, null)
  } catch {
    /* stays empty */
  }
}

// ───────── Save / Save As ─────────

/**
 * Save to the current file. On FSA browsers this overwrites without a
 * prompt; if there's no `currentFile` (or its handle isn't usable) we
 * fall through to Save As. On non-FSA browsers Save and Save As are the
 * same operation (a fresh download).
 */
export function saveProject(): Promise<ActionResult> {
  return whileSaving(save).catch(saveFailed)
}

function saveFailed(e: unknown): ActionResult {
  track('error_surfaced', { context: 'save' })
  return { kind: 'error', message: failed(e) }
}

async function save(): Promise<ActionResult> {
  const s = useStore.getState()
  if (s.currentFile?.handle) {
    const project = await buildProjectFromState(s.currentFile.name)
    const blob = pack(project)
    const ok = await saveTo(s.currentFile.handle, blob)
    if (ok) {
      // Another song or project may have been opened while the file was written.
      if (savedSessionOpen(s.songLoadId, useStore.getState().songLoadId)) useStore.getState().markClean(s)
      // Bump the recents entry so this just-saved file moves to the top.
      void addRecent(s.currentFile)
      track('project_saved', { mode: 'save' })
      return { kind: 'ok' }
    }
    // Handle stale (file moved, permission denied, etc.) — fall through.
  }
  return saveProjectAs()
}

/**
 * Always show the Save As picker. On FSA browsers this captures a fresh
 * handle for subsequent Save calls; on the fallback path it's a download.
 */
export function saveProjectAs(): Promise<ActionResult> {
  return whileSaving(saveAs).catch(saveFailed)
}

async function saveAs(): Promise<ActionResult> {
  const written = useStore.getState()
  const suggested = suggestedFilename()
  const project = await buildProjectFromState(suggested)
  const blob = pack(project)
  const ref = await showSaveAs(suggested, blob)
  if (!ref) return { kind: 'cancelled' }
  if (savedSessionOpen(written.songLoadId, useStore.getState().songLoadId)) {
    useStore.getState().setCurrentFile(ref)
    useStore.getState().markClean(written)
  }
  void addRecent(ref)
  track('project_saved', { mode: 'save_as' })
  return { kind: 'ok' }
}

// ───────── New ─────────

/**
 * Reset to a blank session — defaults settings, no song, no associated
 * file. Same dirty-confirm contract as `openProject`: prompts before
 * discarding unsaved work so call sites (menu / future shortcut) don't
 * each have to reimplement the gate.
 */
export async function newProject(): Promise<ActionResult> {
  if (useStore.getState().dirty) {
    const ok = await showConfirm({
      title: i18n.t('dialogs:actions.newDiscardTitle'),
      message: i18n.t('dialogs:actions.newDiscardMessage'),
      confirmLabel: i18n.t('dialogs:actions.discardAndNew'),
      cancelLabel: i18n.t('dialogs:actions.cancel'),
      destructive: true,
    })
    if (!ok) return { kind: 'cancelled' }
  }
  useStore.getState().newProject()
  audioEngine.unloadSong()
  useStore.getState().setTransport('stopped')
  // Drop any image carried over from the previous session — a fresh
  // project shouldn't inherit the previous look's texture.
  useCustomTexture.getState().clearFromLoad()
  // Background imagery is project content too — a fresh project must not
  // inherit the previous session's stage.
  useStageBackground.getState().clearFromLoad()
  // Same for accompaniment audio — a fresh project starts with no
  // user audio attached.
  useUserAudio.getState().clearFromLoad()
  useHandVideo.getState().clear()
  useSoundfont.getState().clearFromLoad()
  track('project_new')
  return { kind: 'ok' }
}

// ───────── Import audio ─────────

/**
 * Apply a user-provided audio file to the current session. Unlike Open
 * Project / Open MIDI this does NOT replace the loaded song — it sits on
 * its own lane beside the MIDI, or alone when there is none. Marks the
 * project dirty.
 */
/**
 * Pick an audio file and add it to the timeline.
 * Uses a plain `<input type="file">` (`pickFile`) because callers sit inside
 * react-aria MenuItems / plain buttons where `FileTrigger` doesn't nest.
 */
export async function pickAndImportUserAudio(): Promise<ActionResult> {
  const file = await pickFile(SOUND_FILE_ACCEPT)
  if (!file) return { kind: 'cancelled' }
  // The picker's filter can be switched off: what is neither gets `importUserAudio`'s message.
  return isSoundName(file.name) && (await isVideoFile(file)) ? importVideoSound(file) : importUserAudio(file)
}

/** A video's sound, not its picture, as the accompaniment: copied out, where it lies on the video's timeline. */
async function importVideoSound(file: File): Promise<ActionResult> {
  const loadAtStart = useStore.getState().songLoadId
  const failure = (message: string): ActionResult => ({ kind: 'error', title: i18n.t('dialogs:actions.couldNotLoadAudioTitle'), message })
  let sound
  try {
    const { extractSound } = await import('./extractSound')
    sound = await extractSound(file)
  } catch (e) {
    track('error_surfaced', { context: 'import_audio' })
    const code = (e as { code?: string }).code
    const long = code === 'too-long' || code === 'too-large'
    return failure(failed(e, long ? i18n.t('dialogs:convert.error.tooLongMessage') : i18n.t('dialogs:actions.couldNotLoadAudioMessage', { name: file.name })))
  }
  // Another song or project was opened meanwhile: the sound belonged to the old one.
  if (useStore.getState().songLoadId !== loadAtStart) return { kind: 'cancelled' }
  if (!sound) return failure(i18n.t('dialogs:actions.couldNotLoadAudioMessage', { name: file.name }))
  const result = await importUserAudio(sound.file)
  if (result.kind === 'ok' && sound.startSec > 0) useStore.getState().updateSettings({ userAudioOffsetSec: sound.startSec })
  return result
}

export async function pickAndImportSoundfont(): Promise<ActionResult> {
  const file = await pickFile(SOUNDFONT_EXTENSIONS.join(','))
  if (!file) return { kind: 'cancelled' }
  return importSoundfont(file)
}

export async function importSoundfont(file: File): Promise<ActionResult> {
  if (!isSoundfontName(file.name)) {
    return {
      kind: 'error',
      title: i18n.t('dialogs:actions.couldNotLoadSoundfontTitle'),
      message: i18n.t('dialogs:actions.notSoundfontFile', { name: file.name }),
    }
  }
  try {
    await useSoundfont.getState().setFromFile(file)
  } catch {
    track('error_surfaced', { context: 'import_soundfont' })
    return {
      kind: 'error',
      title: i18n.t('dialogs:actions.couldNotLoadSoundfontTitle'),
      message: i18n.t('dialogs:actions.couldNotLoadSoundfontMessage', { name: file.name }),
    }
  }
  track('soundfont_imported')
  return { kind: 'ok' }
}

export async function importUserAudio(file: File): Promise<ActionResult> {
  // A video container without a picture is audio too.
  if (!isAudioName(file.name) && !isSoundName(file.name)) {
    return {
      kind: 'error',
      title: i18n.t('dialogs:actions.couldNotLoadAudioTitle'),
      message: i18n.t('dialogs:actions.notAudioFile', { name: file.name }),
    }
  }
  try {
    await useUserAudio.getState().setFromFile(file)
  } catch (e) {
    track('error_surfaced', { context: 'import_audio' })
    return {
      kind: 'error',
      title: i18n.t('dialogs:actions.couldNotLoadAudioTitle'),
      message: failed(e, i18n.t('dialogs:actions.couldNotLoadAudioMessage', { name: file.name })),
    }
  }
  track('custom_audio_imported', { song: songKind(useStore.getState().song) })
  return { kind: 'ok' }
}

// ───────── Audio / video file: use it, or convert it to MIDI ─────────

/** One conversion at a time, and none while something else has the app (an export, a take, the hand video setup). */
const conversionBlocked = () =>
  isConverting() ||
  useConversionJob.getState().exporting ||
  useHandVideo.getState().editing !== null ||
  recorder.getState() !== 'idle' ||
  useStore.getState().countInBeat > 0

/**
 * An audio or video file opened or dropped. `use` (the default): a video becomes the hand video, audio the
 * accompaniment (with or without a song). `sound`: a video's sound becomes the accompaniment, as does `use` for a
 * video only its sound is read of. `convert`: its piano becomes the song.
 */
export async function openSoundFile(file: File, intent: 'use' | 'sound' | 'convert' = 'use'): Promise<ActionResult> {
  if (useHandVideo.getState().editing || recorder.getState() !== 'idle') return { kind: 'cancelled' }
  const video = await isVideoFile(file)
  if (intent === 'convert') return convertToMidi(file, video ? 'video' : 'audio')
  if (!video) return importUserAudio(file)
  return intent === 'use' && isVideoName(file.name) ? importHandVideo(file) : importVideoSound(file)
}

/** Whether the file is converted as a video (its sound is copied out) or as audio. */
async function isVideoFile(file: File): Promise<boolean> {
  return isVideoName(file.name) ? isHandVideoFile(file) : !isAudioName(file.name) && hasVideoTrack(file)
}

// Extensions only: `audio/*` also matches MIDI (`audio/midi`).
const SOUND_FILE_ACCEPT = [...new Set([...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS, ...SOUND_ONLY_VIDEO_EXTENSIONS])].join(',')

/** File > Convert audio to MIDI (audio or video). */
export async function pickAndConvertToMidi(): Promise<ActionResult> {
  if (conversionBlocked()) return { kind: 'cancelled' }
  const file = await pickFile(SOUND_FILE_ACCEPT)
  if (!file) return { kind: 'cancelled' }
  // The picker's filter can be switched off.
  if (!isSoundName(file.name)) {
    track('error_surfaced', { context: 'unsupported_file', file_type: fileType(file.name) })
    return conversionError({ code: 'unsupported-format' })
  }
  return convertToMidi(file, (await isVideoFile(file)) ? 'video' : 'audio')
}

/** The share of the progress bar after the engine's own: the sound being made ready for the accompaniment. */
const ENGINE_SHARE = 0.97

/** One title, and a message by what the user can do about it; the console keeps the exact cause. */
function conversionError(error: unknown): ActionResult {
  const code = (error as { code?: string } | null)?.code
  const key =
    code === 'no-audio-track' || code === 'silent' || code === 'no-notes' ? 'noPiano'
    : code === 'unsupported-format' || code === 'unsupported-codec' || code === 'protected' || code === 'corrupt' ? 'unreadable'
    : code === 'too-long' || code === 'too-large' ? 'tooLong'
    : code === 'download' ? 'download'
    : 'failed'
  console.error('convert:', code ?? 'unknown', error)
  return { kind: 'error', title: i18n.t('dialogs:convert.error.title'), message: i18n.t(`dialogs:convert.error.${key}Message`) }
}

/** Sends that a conversion started; the function it returns sends how it ended. */
function countConversion(source: ConvertSource) {
  const startedAt = performance.now()
  track('convert_started', source)
  return (end: Pick<UsageEvents['convert_finished'], 'outcome' | 'cause' | 'length' | 'backend'>) =>
    track('convert_finished', { ...source, ...end, duration: durationBucket((performance.now() - startedAt) / 1000) })
}

/** The original sound, to be attached to the converted song; null when it cannot be. */
async function soundToAttach(file: File, kind: 'audio' | 'video', signal: AbortSignal) {
  const { attachableAudio, extractSound } = await import('./extractSound')
  return (kind === 'audio' ? attachableAudio(file) : extractSound(file, signal)).catch(() => null)
}

type AttachedSound = { audio: PreparedUserAudio; startSec: number }

/**
 * The sound decoded ahead, so that the song and it land in one step; null (and only the console says why) when there
 * is none to attach. Rejects with an AbortError on ×, without waiting for the decoder.
 */
async function readSound(file: File, kind: 'audio' | 'video', signal: AbortSignal): Promise<AttachedSound | null> {
  const abortError = () => new DOMException('Conversion cancelled', 'AbortError')
  const read = async () => {
    const sound = await soundToAttach(file, kind, signal)
    if (!sound) return null
    return { audio: await prepareUserAudio(sound.file), startSec: sound.startSec }
  }
  try {
    const sound = await raceWithAbort(read(), signal, abortError)
    if (!sound) console.warn('convert: no original sound on the accompaniment lane')
    return sound
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    console.warn('convert: the sound could not be attached', e)
    return null
  }
}

/** A clip on the timeline whose sound can be converted where it lies. */
export type ConvertibleClip = 'audio' | 'handVideo'

export async function convertClipToMidi(clip: ConvertibleClip): Promise<ActionResult> {
  if (clip === 'audio') {
    const { fileBytes, fileName, fileMime } = useUserAudio.getState()
    if (!fileBytes || !fileName) return { kind: 'cancelled' }
    return convertToMidi(new File([fileBytes], fileName, { type: fileMime ?? '' }), 'audio', clip)
  }
  const { blob, fileName, mime } = useHandVideo.getState()
  if (!blob || !fileName) return { kind: 'cancelled' }
  return convertToMidi(new File([blob], fileName, { type: mime ?? blob.type }), 'video', clip)
}

const confirmReplaceSong = () =>
  showConfirm({
    title: i18n.t('dialogs:actions.discardTitle'),
    message: i18n.t('dialogs:actions.convertReplaces'),
    confirmLabel: i18n.t('dialogs:actions.discardAndConvert'),
    cancelLabel: i18n.t('dialogs:actions.cancel'),
    destructive: true,
  })

/**
 * The file's piano as a new song, converted while the app stays in use (the loading island shows it).
 *
 * A file from outside replaces the song as opening a MIDI does, and its sound goes to the accompaniment lane, muted, at
 * the same place. A `clip` of the timeline instead gets its notes exactly under it (same offset and trim); the look's
 * keyframes stay, speed changes are reset, and the piano is not doubled by the recording.
 *
 * Cancelled without a word when another project or song is opened, a take is started or the clip goes away. Work done
 * meanwhile that the new song would discard is asked about first (`landing.ts`).
 */
export async function convertToMidi(file: File, kind: 'audio' | 'video', clip?: ConvertibleClip): Promise<ActionResult> {
  if (conversionBlocked()) return { kind: 'cancelled' }
  // Replaced: the song, and by a file from outside the accompaniment too (also when it is all there is).
  const { song: current, dirty } = useStore.getState()
  const replaces = current !== null || (!clip && useUserAudio.getState().fileBytes !== null)
  if (replaces && dirty && !(await confirmReplaceSong())) return { kind: 'cancelled' }
  if (conversionBlocked()) return { kind: 'cancelled' }

  const abort = new AbortController()
  const work = (): Work => {
    const { song, settings } = useStore.getState()
    return { song, settings, audio: useUserAudio.getState().fileBytes }
  }
  let start = work()
  // Audio still being read at the start (a project just opened) is not work done meanwhile.
  let settling = useUserAudio.getState().loading
  const startLoad = useStore.getState().songLoadId
  const clipSource = () =>
    clip === 'audio' ? useUserAudio.getState().fileBytes : clip === 'handVideo' ? useHandVideo.getState().blob : null
  const startSource = clipSource()
  const check = () => {
    if (settling && !useUserAudio.getState().loading) {
      settling = false
      start = work()
    }
    if (useStore.getState().songLoadId !== startLoad || useStore.getState().countInBeat > 0 || recorder.getState() !== 'idle' || clipSource() !== startSource) {
      abort.abort()
    }
  }
  const watching = [useStore.subscribe(check), useUserAudio.subscribe(check), useHandVideo.subscribe(check), recorder.addListener(check)]
  const unwatch = () => watching.splice(0).forEach((stop) => stop())

  const finished = countConversion({ from: kind, clip: clip !== undefined })
  let outcome: 'ok' | 'cancelled' | 'error' = 'cancelled'
  let cause: ConvertCause | undefined
  let seconds: number | undefined
  let backend: 'webgpu' | 'wasm' | undefined

  const bar = createSteadyProgress((progress) => useConversionJob.setState({ progress }))
  useConversionJob.setState({ cancel: () => abort.abort() })
  bar.report(0)
  try {
    const { transcribeAudio } = await import('../transcribe/client')
    const name = file.name.replace(/\.[^.]+$/, '') || 'Untitled'
    // The audio lane's clip is converted from the very samples it plays, so the notes cannot sit beside them.
    const input = (clip === 'audio' && useUserAudio.getState().buffer) || file
    handsSoon()
    const song = await transcribeAudio(input, {
      signal: abort.signal,
      name,
      onSound: (s) => (seconds = s),
      onProgress: (p) => {
        backend = p.backend ?? backend
        bar.report(p.fraction * ENGINE_SHARE)
      },
    })
    if (song.notes.length === 0) throw Object.assign(new Error('No notes in the sound'), { code: 'no-notes' })
    bar.report(ENGINE_SHARE)
    // A video clip brings its sound along only where the timeline has none yet.
    const attach = !clip || (clip === 'handVideo' && !useUserAudio.getState().fileBytes)
    const sound = attach ? await readSound(file, kind, abort.signal) : null
    // The song lands once nothing else is in the way: the hand video setup (a mode of its own), a save, audio being
    // read. Asking takes time too, so it is looked at again afterwards.
    let asked = false
    for (;;) {
      abort.signal.throwIfAborted()
      const held = landingHeld({
        handVideoSetup: useHandVideo.getState().editing !== null,
        saving: useConversionJob.getState().saving,
        audioLoading: useUserAudio.getState().loading,
      })
      if (held) await new Promise((r) => setTimeout(r, 300))
      else if (!asked && discardsWork(start, work(), !!clip)) {
        if (!(await confirmReplaceSong())) return { kind: 'cancelled' }
        asked = true
      } else break
    }
    unwatch()

    // One step, with nothing awaited: the session is either the old one or the new one.
    if (clip) placeUnderClip(song, name, clip, sound)
    else placeAsNewSong(song, name, sound)
    useStore.getState().markDirty()
    outcome = 'ok'
    return { kind: 'ok' }
  } catch (error) {
    if ((error as Error).name === 'AbortError') return { kind: 'cancelled' }
    outcome = 'error'
    cause = convertCause((error as { code?: unknown }).code)
    return conversionError(error)
  } finally {
    finished({ outcome, cause, length: seconds === undefined ? undefined : lengthBucket(seconds), backend })
    unwatch()
    bar.stop()
    useConversionJob.setState({ progress: null })
  }
}

function placeAsNewSong(song: ParsedSong, name: string, sound: AttachedSound | null): void {
  replaceSong(song, name, 'converted')
  const identity = identityAfterLanding(false, name)
  if (identity) useStore.setState(identity)
  // The empty audio lane and its add button say a missing sound; the previous song's recording does not belong here.
  if (!sound) return useUserAudio.getState().clear()
  useUserAudio.getState().setPrepared(sound.audio)
  // Muted, with the piano playing the notes: unmuting the lane compares the two.
  useStore.getState().updateSettings({ userAudioOffsetSec: sound.startSec, userAudioVolume: 0, midiEnabled: true })
}

function placeUnderClip(song: ParsedSong, name: string, clip: ConvertibleClip, sound: AttachedSound | null): void {
  // Read now: the clip may have been moved or trimmed while the conversion ran.
  const s = useStore.getState().settings
  const at =
    clip === 'audio'
      ? { offset: s.userAudioOffsetSec, start: s.userAudioTrimStartSec, end: s.userAudioTrimEndSec }
      : { offset: s.handVideoOffsetSec, start: s.handVideoTrimStartSec, end: s.handVideoTrimEndSec }
  const { projectName, currentFile } = useStore.getState()
  // Not `resetTimeline`: the look's keyframes and the clips stay.
  useStore.getState().setSong(song)
  if (!projectName && !currentFile) useStore.setState({ projectName: name })
  audioEngine.loadSong(song)
  useStore.getState().setTransport('stopped')
  useStore.getState().updateSettings({
    midiOffsetSec: at.offset,
    midiTrimStartSec: at.start,
    midiTrimEndSec: at.end,
    midiSpeedAutomation: defaultSettings.midiSpeedAutomation,
    midiEnabled: true,
    ...(clip === 'audio' ? { userAudioVolume: 0 } : {}),
  })
  // Not where the user added audio while the conversion ran.
  if (sound && !useUserAudio.getState().fileBytes) {
    useUserAudio.getState().setPrepared(sound.audio)
    // The extracted sound starts `startSec` into the video.
    useStore.getState().updateSettings({
      userAudioOffsetSec: at.offset + sound.startSec,
      userAudioTrimStartSec: Math.max(0, at.start - sound.startSec),
      userAudioTrimEndSec: at.end === null ? null : Math.max(0, at.end - sound.startSec),
      userAudioVolume: 0,
      midiEnabled: true,
    })
  }
  trackSongOpened('converted')
}

// ───────── Hand video ─────────

/** A file to treat as a hand video: a video extension, and for `.webm` (also audio) a video track. */
export async function isHandVideoFile(file: File): Promise<boolean> {
  if (!isVideoName(file.name)) return false
  if (!/\.webm$/i.test(file.name)) return true
  return hasVideoTrack(file)
}

function describeHandVideoError(e: unknown, name: string): string {
  if (e instanceof HandVideoError && e.reason === 'noVideoTrack') {
    return i18n.t('video:error.noVideoTrack', { name })
  }
  if (e instanceof HandVideoError && e.reason === 'cannotPlay') {
    return i18n.t('video:error.cannotPlay', { name })
  }
  return failed(e, i18n.t('video:error.loadMessage', { name }))
}

const HAND_VIDEO_KEYBOARD_Y = 0.3

/** Pick a video file and add it as the hand video. */
export async function pickAndImportHandVideo(): Promise<ActionResult> {
  const file = await pickFile(VIDEO_EXTENSIONS.join(','))
  if (!file) return { kind: 'cancelled' }
  return importHandVideo(file)
}

/**
 * Add a video of the player's hands. Works with or without a song (in any
 * order); the video's sound is not used. A new video starts at the
 * timeline's start with a fresh placement (the look carries over) and is
 * laid on the keys by the detector (`video/autoplace.ts`, ≈1 s, in the
 * background): keyboard-wide until it answers, and when it finds nothing.
 * The setup (`ui/HandVideoSetup.tsx`) opens over the scene at once and follows the detection (find, then
 * confirm; or the failure step); Esc there removes the video again.
 */
export async function importHandVideo(file: File): Promise<ActionResult> {
  if (useHandVideo.getState().editing) return { kind: 'cancelled' }
  try {
    await useHandVideo.getState().load(file, file.name, file.type || undefined)
  } catch (e) {
    if (e instanceof HandVideoLoadSuperseded) return { kind: 'cancelled' }
    track('error_surfaced', { context: 'hand_video' })
    return { kind: 'error', title: i18n.t('video:error.loadTitle'), message: describeHandVideoError(e, file.name) }
  }
  const store = useStore.getState()
  // Taken before the import's own edit, so Cancel returns to exactly the state before the video was added.
  const baseline = captureHandVideoBaseline()
  store.beginSettingsEdit()
  store.updateSettings({
    handVideoEnabled: true,
    handVideoOffsetSec: 0,
    handVideoTrimStartSec: 0,
    handVideoTrimEndSec: null,
    handVideoBend: defaultSettings.handVideoBend,
    handVideoKeys: defaultSettings.handVideoKeys,
    handVideoOctaveKnown: defaultSettings.handVideoOctaveKnown,
    handVideoRange: defaultSettings.handVideoRange,
    // Room below the keyboard for the hands and arms (with the keyboard at
    // the bottom edge only the keys' strip of the video shows). Left alone
    // with keyframes, where this key is animated.
    ...(store.settings.settingsKeyframes.length === 0 && store.settings.keyboardScreenY < HAND_VIDEO_KEYBOARD_Y
      ? { keyboardScreenY: HAND_VIDEO_KEYBOARD_Y }
      : {}),
  })
  store.endSettingsEdit({ counted: false })
  track('hand_video_added')
  void autoPlaceHandVideo()
  openHandVideoSetup('confirm', { isNew: true, baseline })
  return { kind: 'ok' }
}
