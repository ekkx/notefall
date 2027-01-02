import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { AUDIO_EXTENSIONS, isAudioName } from '../audio/userAudio'
import { VIDEO_EXTENSIONS, isVideoName } from '../video/handVideo'
import { isSoundfontName, SOUNDFONT_EXTENSIONS } from '../audio/soundfont/store'
import { checkedSongMap } from '../midi/readSong'
import {
  PROJECT_FILE_DESCRIPTION,
  PROJECT_FILE_EXTENSION,
  PROJECT_MIME_TYPE,
  type FileRef,
  type Project,
  type ProjectManifest,
} from './types'

/**
 * `.nfz` zip pack/unpack + the OS file dialog plumbing on top.
 *
 * Two browser tiers:
 *   - **File System Access API** (Chrome / Edge) → `showOpenFilePicker`,
 *     `showSaveFilePicker`, `FileSystemFileHandle.createWritable()`. Save
 *     overwrites the same file in place; the handle persists in JS memory
 *     so Cmd+S works after the first Save As.
 *   - **Fallback** (Safari / Firefox) → `<input type="file">` for Open and
 *     a Blob URL + `<a download>` for Save. In this tier `Save` and
 *     `Save As` are the same operation (a fresh download every time);
 *     callers should label the affordance "Save As / Download" so the
 *     user isn't surprised.
 *
 * All picker functions return `null` on user-cancel and throw on real
 * errors so callers can pattern-match on `result === null` for the
 * common case.
 */

// ───────── Pack / Unpack ─────────

/** MIME → conventional file extension. Keep in sync with `customTexture.ts`'s
 * `guessMimeFromName` so round-trips don't accidentally drop information. */
function extFromImageMime(mime: string): string {
  switch (mime) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/gif':
      return '.gif'
    case 'image/webp':
      return '.webp'
    case 'image/avif':
      return '.avif'
    default:
      return '.bin'
  }
}

/** MIME → conventional file extension for user audio. Keep in sync with
 * `userAudio.ts`'s `guessAudioMimeFromName`. */
function extFromAudioMime(mime: string): string {
  switch (mime) {
    case 'audio/mpeg':
    case 'audio/mp3':
      return '.mp3'
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return '.wav'
    case 'audio/ogg':
      return '.ogg'
    case 'audio/aac':
    case 'audio/mp4':
      return '.m4a'
    case 'audio/flac':
    case 'audio/x-flac':
      return '.flac'
    case 'audio/webm':
      return '.webm'
    case 'audio/aiff':
    case 'audio/x-aiff':
      return '.aiff'
    case 'audio/x-caf':
      return '.caf'
    case 'audio/x-m4a':
      return '.m4a'
    default:
      return '.bin'
  }
}

function extFromVideoMime(mime: string): string {
  if (mime === 'video/quicktime') return '.mov'
  if (mime === 'video/webm') return '.webm'
  return '.mp4'
}

export function pack(project: Project): Blob {
  const customTextureRef = project.customTexture
    ? `note-texture${extFromImageMime(project.customTexture.mime)}`
    : null
  const stageBackgroundRef = project.stageBackground
    ? `stage-background${
        project.stageBackground.mime.startsWith('video/')
          ? extFromVideoMime(project.stageBackground.mime)
          : extFromImageMime(project.stageBackground.mime)
      }`
    : null
  const userAudioRef = project.userAudio
    ? `user-audio${extFromAudioMime(project.userAudio.mime)}`
    : null
  const handVideoRef = project.handVideo
    ? `hand-video${extFromVideoMime(project.handVideo.mime)}`
    : null
  const soundfontRef = project.soundfont ? 'soundfont.sf2' : null
  const handsRef = project.hands ? 'hands.bin' : null
  const manifest: ProjectManifest = {
    appVersion: __APP_VERSION__,
    name: project.name,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    settings: project.settings,
    songRef: project.songMidi ? 'song.mid' : null,
    customTexture:
      project.customTexture && customTextureRef
        ? {
            ref: customTextureRef,
            mime: project.customTexture.mime,
            fileName: project.customTexture.fileName,
          }
        : null,
    stageBackground:
      project.stageBackground && stageBackgroundRef
        ? {
            ref: stageBackgroundRef,
            mime: project.stageBackground.mime,
            fileName: project.stageBackground.fileName,
          }
        : null,
    userAudio:
      project.userAudio && userAudioRef
        ? {
            ref: userAudioRef,
            mime: project.userAudio.mime,
            fileName: project.userAudio.fileName,
          }
        : null,
    handVideo:
      project.handVideo && handVideoRef
        ? { ref: handVideoRef, mime: project.handVideo.mime, fileName: project.handVideo.fileName }
        : null,
    soundfont:
      project.soundfont && soundfontRef
        ? { ref: soundfontRef, mime: 'audio/x-soundfont', fileName: project.soundfont.fileName }
        : null,
    ...(handsRef ? { handsRef } : {}),
    ...(project.noteHands && project.noteHands.length > 0 ? { noteHands: project.noteHands } : {}),
    ...(project.songMap ? { songMap: project.songMap } : {}),
  }
  const files: Zippable = {
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
  }
  if (project.songMidi) {
    files['assets/song.mid'] = new Uint8Array(project.songMidi)
  }
  if (project.customTexture && customTextureRef) {
    files[`assets/${customTextureRef}`] = new Uint8Array(project.customTexture.bytes)
  }
  if (project.stageBackground && stageBackgroundRef) {
    const { bytes, mime } = project.stageBackground
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    // A video is stored, not deflated (see the hand video below).
    files[`assets/${stageBackgroundRef}`] = mime.startsWith('video/') ? [view, { level: 0 }] : view
  }
  if (project.userAudio && userAudioRef) {
    files[`assets/${userAudioRef}`] = new Uint8Array(project.userAudio.bytes)
  }
  if (project.handVideo && handVideoRef) {
    // Stored, not deflated: video is already compressed, and deflating
    // hundreds of MB on the main thread would freeze the save.
    files[`assets/${handVideoRef}`] = [project.handVideo.bytes, { level: 0 }]
  }
  if (project.soundfont && soundfontRef) {
    // Stored as is, like the hand video: deflating a large .sf2 on the main thread would freeze the save.
    files[`assets/${soundfontRef}`] = [new Uint8Array(project.soundfont.bytes), { level: 0 }]
  }
  if (project.hands && handsRef) files[`assets/${handsRef}`] = [project.hands, { level: 0 }] // (compressed already)
  const zipped = zipSync(files)
  // Copy into a fresh ArrayBuffer so Blob's typing is satisfied regardless
  // of fflate's `Uint8Array<ArrayBufferLike>` return type.
  const buf = new ArrayBuffer(zipped.length)
  new Uint8Array(buf).set(zipped)
  return new Blob([buf], { type: PROJECT_MIME_TYPE })
}

export async function unpack(buf: ArrayBuffer): Promise<Project> {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(new Uint8Array(buf))
  } catch {
    throw new Error('Not a valid notefall project (zip read failed)')
  }
  const manifestBytes = files['manifest.json']
  if (!manifestBytes) {
    throw new Error('Not a valid notefall project (missing manifest.json)')
  }
  let raw: unknown
  try {
    raw = JSON.parse(strFromU8(manifestBytes))
  } catch {
    throw new Error('Not a valid notefall project (manifest.json is not JSON)')
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('Not a valid notefall project (manifest.json is not an object)')
  }
  const manifest = raw as ProjectManifest

  // Helper for asset bytes — copies into a fresh ArrayBuffer so the
  // rest of the unzipped tree can be GC'd while only the asset is kept,
  // AND so the result is typed as a plain ArrayBuffer (not ArrayBufferLike)
  // for downstream consumers like `parseMidi` and `Blob`.
  const detach = (bytes: Uint8Array): ArrayBuffer => {
    const buf = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(buf).set(bytes)
    return buf
  }

  let songMidi: ArrayBuffer | null = null
  if (manifest.songRef) {
    const songBytes = files[`assets/${manifest.songRef}`]
    if (!songBytes) {
      throw new Error(`Project asset missing: ${manifest.songRef}`)
    }
    songMidi = detach(songBytes)
  }

  let customTexture: Project['customTexture'] = null
  if (manifest.customTexture) {
    const texBytes = files[`assets/${manifest.customTexture.ref}`]
    if (texBytes) {
      customTexture = {
        bytes: detach(texBytes),
        mime: manifest.customTexture.mime,
        fileName: manifest.customTexture.fileName,
      }
    }
    // Missing texture asset is treated as "no custom texture" rather
    // than an error — the rest of the project is still usable, and the
    // user can re-pick an image via the Inspector.
  }

  let stageBackground: Project['stageBackground'] = null
  if (manifest.stageBackground) {
    const imageBytes = files[`assets/${manifest.stageBackground.ref}`]
    if (imageBytes) {
      stageBackground = {
        // A video stays a view into the unzipped bytes (the loader wraps it in a Blob, which copies once).
        bytes: manifest.stageBackground.mime.startsWith('video/') ? imageBytes : detach(imageBytes),
        mime: manifest.stageBackground.mime,
        fileName: manifest.stageBackground.fileName,
      }
    }
    // Missing background assets follow the same lenient policy as the
    // note texture: the project remains usable with the solid colour.
  }

  let userAudio: Project['userAudio'] = null
  if (manifest.userAudio) {
    const audioBytes = files[`assets/${manifest.userAudio.ref}`]
    if (audioBytes) {
      userAudio = {
        bytes: detach(audioBytes),
        mime: manifest.userAudio.mime,
        fileName: manifest.userAudio.fileName,
      }
    }
    // Same lenient policy as customTexture — a missing audio asset
    // doesn't fail the whole project, the user can re-import via the
    // timeline.
  }

  // Kept as a view into the unzipped bytes (no copy): the loader wraps
  // it in a Blob, which copies once, and the rest is GC'd.
  let handVideo: Project['handVideo'] = null
  if (manifest.handVideo) {
    const videoBytes = files[`assets/${manifest.handVideo.ref}`]
    if (videoBytes) {
      handVideo = { bytes: videoBytes, mime: manifest.handVideo.mime, fileName: manifest.handVideo.fileName }
    }
  }

  let soundfont: Project['soundfont'] = null
  if (manifest.soundfont) {
    const sfBytes = files[`assets/${manifest.soundfont.ref}`]
    if (sfBytes) {
      soundfont = { bytes: detach(sfBytes), fileName: manifest.soundfont.fileName }
    }
    // A missing SoundFont falls back to the built-in piano, like the other assets.
  }

  return {
    name: manifest.name,
    createdAt: manifest.createdAt,
    updatedAt: manifest.updatedAt,
    settings: manifest.settings,
    songMidi,
    customTexture,
    stageBackground,
    userAudio,
    handVideo,
    soundfont,
    noteHands: Array.isArray(manifest.noteHands) ? manifest.noteHands : null,
    // Missing: they are made again when they are looked at.
    hands: (manifest.handsRef && files[`assets/${manifest.handsRef}`]) || null,
    songMap: checkedSongMap(manifest.songMap),
  }
}

// ───────── Browser capability detection ─────────

export function hasFileSystemAccess(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as any).showOpenFilePicker === 'function' &&
    typeof (window as any).showSaveFilePicker === 'function'
  )
}

// FSA accept map. The key is technically a MIME type, but the picker
// only uses the extension list to filter visible files — so we pin a
// neutral `application/octet-stream` instead of `application/zip` to
// avoid the picker offering a generic "Zip Archive" filter that would
// let unrelated .zip files through. Same reason `<input accept>` below
// holds only the extension and not `application/zip`.
const PICKER_MIME = 'application/octet-stream'
const ACCEPT_TYPES = [
  {
    description: PROJECT_FILE_DESCRIPTION,
    accept: { [PICKER_MIME]: [PROJECT_FILE_EXTENSION] },
  },
]
/** Video containers whose sound can be converted but which are no hand video. */
export const SOUND_ONLY_VIDEO_EXTENSIONS = ['.mkv', '.ts', '.3gp']

/** A file whose sound the app can take: audio, a hand video, or another video it can read the sound of. */
export function isSoundName(name: string): boolean {
  return isAudioName(name) || isVideoName(name) || SOUND_ONLY_VIDEO_EXTENSIONS.some((e) => name.toLowerCase().endsWith(e))
}

// Accept list for the unified Open dialog: notefall projects (`.nfz`),
// raw MIDI files and accompaniment audio combined into a single group. Splitting them into
// two entries (one per MIME) makes the picker render two filters and
// — on macOS — grays out whichever isn't currently selected. A single
// entry with all extensions keeps both file types selectable at once.
// MIME stays neutral (`application/octet-stream`) so the picker filters
// purely by the extension list.
const OPEN_ACCEPT_TYPES = [
  {
    description: 'notefall project, MIDI, audio, video or SoundFont',
    accept: {
      [PICKER_MIME]: [
        PROJECT_FILE_EXTENSION,
        '.mid',
        '.midi',
        ...AUDIO_EXTENSIONS,
        ...VIDEO_EXTENSIONS.filter((e) => !AUDIO_EXTENSIONS.includes(e)),
        ...SOUND_ONLY_VIDEO_EXTENSIONS,
        ...SOUNDFONT_EXTENSIONS,
      ],
    },
  },
]

// ───────── Open ─────────

/**
 * The picked file + its ref. Read the bytes with `file.arrayBuffer()` when
 * needed: a hand video is kept as the (disk-backed) File instead.
 */
export async function showOpen(): Promise<{ file: File; ref: FileRef } | null> {
  if (hasFileSystemAccess()) {
    let handles: FileSystemFileHandle[]
    try {
      handles = await (window as any).showOpenFilePicker({
        types: OPEN_ACCEPT_TYPES,
        multiple: false,
        excludeAcceptAllOption: false,
      })
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null
      throw e
    }
    const handle = handles[0]
    const file = await handle.getFile()
    // MIDI / audio files don't get a write handle stored — there's no
    // Save path back to them, so a handle would be misleading. Project
    // files keep theirs for in-place Cmd+S.
    const isProject =
      !isMidiName(file.name) &&
      !isSoundName(file.name) &&
      !isSoundfontName(file.name)
    return {
      file,
      ref: { name: file.name, handle: isProject ? handle : null },
    }
  }

  // Fallback: <input type="file">.
  const file = await pickFile(
    `${PROJECT_FILE_EXTENSION},.mid,.midi,audio/midi,audio/x-midi,${[...new Set([...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS, ...SOUND_ONLY_VIDEO_EXTENSIONS])].join(',')},${SOUNDFONT_EXTENSIONS.join(',')}`,
  )
  return file ? { file, ref: { name: file.name, handle: null } } : null
}

/**
 * Show the browser's file dialog through a hidden `<input type="file">` and
 * resolve with the picked file. The input is put in the document while the
 * dialog is open: Safari opened the dialog for a detached input but the
 * picked file never arrived (drag-and-drop of the same file worked). Resolves
 * null on cancel where the browser sends `cancel`; where it does not, it never
 * resolves, which callers treat as a no-op.
 */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.style.display = 'none'
    const finish = (file: File | null) => {
      input.remove()
      resolve(file)
    }
    input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => finish(null), { once: true })
    document.body.appendChild(input)
    input.click()
  })
}

/** True for filenames ending in .mid / .midi (case-insensitive). */
export function isMidiName(name: string): boolean {
  return /\.midi?$/i.test(name)
}

/** True for filenames ending in `.nfz` (case-insensitive). */
export function isProjectName(name: string): boolean {
  return name.toLowerCase().endsWith(PROJECT_FILE_EXTENSION)
}

/**
 * Open a project directly from a previously-stored `FileSystemFileHandle`
 * (e.g. a Recent Files entry). Re-checks read permission — handles
 * carried across sessions are usually allowed transparently, but the
 * browser can require a fresh user-gesture grant on first reuse.
 *
 * Returns `null` when permission is denied OR the file is no longer
 * reachable (moved, deleted, drive ejected). Caller should drop the
 * stale entry from its recents list in that case.
 */
export async function openFromHandle(
  handle: FileSystemFileHandle,
): Promise<{ buf: ArrayBuffer; ref: FileRef } | null> {
  try {
    const queryFn = (handle as any).queryPermission as
      | ((opts: { mode: 'read' }) => Promise<PermissionState>)
      | undefined
    const requestFn = (handle as any).requestPermission as
      | ((opts: { mode: 'read' }) => Promise<PermissionState>)
      | undefined
    if (queryFn) {
      let perm = await queryFn.call(handle, { mode: 'read' })
      if (perm !== 'granted' && requestFn) {
        perm = await requestFn.call(handle, { mode: 'read' })
      }
      if (perm !== 'granted') return null
    }
    const file = await handle.getFile()
    return { buf: await file.arrayBuffer(), ref: { name: file.name, handle } }
  } catch {
    return null
  }
}

// ───────── Save ─────────

/**
 * Overwrite an existing file via its FSA handle. Returns false when the
 * handle isn't usable (permission denied, file moved/deleted, no FSA
 * support) so the caller can fall back to `showSaveAs`.
 */
export async function saveTo(handle: FileSystemFileHandle, blob: Blob): Promise<boolean> {
  try {
    const queryFn = (handle as any).queryPermission as
      | ((opts: { mode: 'readwrite' }) => Promise<PermissionState>)
      | undefined
    const requestFn = (handle as any).requestPermission as
      | ((opts: { mode: 'readwrite' }) => Promise<PermissionState>)
      | undefined
    if (queryFn) {
      let perm = await queryFn.call(handle, { mode: 'readwrite' })
      if (perm !== 'granted' && requestFn) {
        perm = await requestFn.call(handle, { mode: 'readwrite' })
      }
      if (perm !== 'granted') return false
    }
    const writable = await handle.createWritable()
    await writable.write(blob)
    await writable.close()
    return true
  } catch {
    return false
  }
}

/**
 * Open the Save As dialog (FSA) or trigger a browser download (fallback).
 * Returns the resulting `FileRef` so the store can adopt it as the new
 * `currentFile`. `null` on user-cancel (FSA only — the fallback always
 * "succeeds" by handing the file off to the browser's download manager).
 */
export async function showSaveAs(
  suggestedName: string,
  blob: Blob,
): Promise<FileRef | null> {
  if (hasFileSystemAccess()) {
    let handle: FileSystemFileHandle
    try {
      handle = await (window as any).showSaveFilePicker({
        suggestedName,
        types: ACCEPT_TYPES,
      })
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null
      throw e
    }
    const writable = await handle.createWritable()
    await writable.write(blob)
    await writable.close()
    const file = await handle.getFile()
    return { name: file.name, handle }
  }

  // Fallback: download.
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = suggestedName
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  } finally {
    // Defer revoke so the browser has time to consume the URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return { name: suggestedName, handle: null }
}

// ───────── Filename helpers ─────────

/** Strip the .nfz extension for display as a project name. */
export function stripExtension(filename: string): string {
  if (filename.toLowerCase().endsWith(PROJECT_FILE_EXTENSION)) {
    return filename.slice(0, -PROJECT_FILE_EXTENSION.length)
  }
  return filename
}

/** Append .nfz if missing. */
export function ensureExtension(filename: string): string {
  return filename.toLowerCase().endsWith(PROJECT_FILE_EXTENSION)
    ? filename
    : filename + PROJECT_FILE_EXTENSION
}
