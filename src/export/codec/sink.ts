/**
 * Where an exported video file is written while it is muxed.
 *
 * The muxer never holds the finished file in memory when a disk-backed sink is available:
 *  1. `file`: a File System Access save picker (Chrome / Edge). The user picks the place first, the muxer
 *     streams into that file and nothing is downloaded afterwards.
 *  2. `temp`: a temporary file in the origin-private file system (OPFS). After finalize the disk-backed
 *     `File` is handed to the download and the temp file is deleted a little later.
 *  3. no sink (`null`): the muxer keeps the file in a `BufferTarget` and the caller downloads the Blob.
 */

export type ExportSinkKind = 'file' | 'temp'

export type ExportSink = {
  kind: ExportSinkKind
  /** The name the file ends up with (the picker lets the user change the suggestion). */
  fileName: string
  /** Receives mediabunny's positioned `write` chunks. */
  writable: WritableStream<never>
  /** After a successful finalize: the written file to download (`temp`), or `null` (`file`: already saved). */
  finished: () => Promise<File | null>
  /** Throw the partial output away (cancel / error). Never rejects. */
  discard: () => Promise<void>
  /** After the download of a `temp` file has been handed to the browser: delete it later. Never rejects. */
  release: () => void
}

type SaveFilePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<FileSystemFileHandle>

type WritableHandle = FileSystemFileHandle & {
  createWritable: () => Promise<FileSystemWritableFileStream>
  remove?: () => Promise<void>
}

const TEMP_PREFIX = 'nf-export-'
/** Temp files older than this belong to an export that never finished (crash / closed tab). */
const STALE_AFTER_MS = 60 * 60 * 1000
/** How long a downloaded temp file stays on disk: the browser reads it lazily after the click. */
export const TEMP_RELEASE_DELAY_MS = 10 * 60 * 1000

export type OpenExportSinkOptions = {
  fileName: string
  ext: string
  mime: string
  /** Label of the picker's file type (e.g. "MP4 video"). */
  description: string
}

/**
 * A pass-through stream onto `stream`'s writer that can be told to throw its data away. mediabunny closes its
 * target on cancel, and closing a file writable COMMITS it (an overwritten file would end up empty), so after
 * `discard()` the close becomes a no-op while the writer itself is aborted.
 */
function guardedWritable(stream: FileSystemWritableFileStream) {
  const writer = stream.getWriter()
  let discarded = false
  const writable = new WritableStream<unknown>({
    write: (chunk) => (discarded ? undefined : writer.write(chunk as never)),
    close: () => (discarded ? undefined : writer.close()),
    abort: (reason) => writer.abort(reason),
  })
  const discard = async () => {
    discarded = true
    await writer.abort().catch(() => {})
  }
  return { writable: writable as unknown as WritableStream<never>, discard }
}

/**
 * A pass-through onto `target` that writes `last()` (if anything) after everything else, just before the target is
 * closed and so committed. After a discard of the sink behind it that write goes nowhere like any other; if it fails,
 * the close fails.
 */
export function writeBeforeClose<T>(target: WritableStream<T>, last: () => T | null): WritableStream<T> {
  const writer = target.getWriter()
  return new WritableStream<T>({
    write: (chunk) => writer.write(chunk),
    close: async () => {
      const chunk = last()
      if (chunk !== null) await writer.write(chunk)
      await writer.close()
    },
    abort: (reason) => writer.abort(reason),
  })
}

/**
 * Open the sink for one export. MUST be the first thing the Export press handler does: the save picker needs
 * the click's user activation, which an earlier `await` can lose.
 * Returns `null` when no disk-backed sink exists (use memory), and `'cancelled'` when the user closed the picker.
 */
export async function openExportSink(options: OpenExportSinkOptions): Promise<ExportSink | null | 'cancelled'> {
  const picker = (globalThis as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  if (typeof picker === 'function') {
    let handle: FileSystemFileHandle
    try {
      // Called synchronously from the press handler (no await before it).
      handle = await picker.call(globalThis, {
        suggestedName: options.fileName,
        types: [{ description: options.description, accept: { [options.mime]: [`.${options.ext}`] } }],
      })
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
      // Blocked or unsupported here (e.g. an iframe): fall through to the other sinks.
      return openTempSink(options)
    }
    try {
      return await fileSink(handle as WritableHandle)
    } catch {
      return openTempSink(options)
    }
  }
  return openTempSink(options)
}

async function fileSink(handle: WritableHandle): Promise<ExportSink> {
  // A file the user chose to overwrite keeps its old content until the writable closes, so an abort must not remove it.
  const existed = (await handle.getFile()).size > 0
  const { writable, discard } = guardedWritable(await handle.createWritable())
  return {
    kind: 'file',
    fileName: handle.name,
    writable,
    finished: async () => null,
    discard: async () => {
      await discard()
      if (!existed) await handle.remove?.().catch(() => {})
    },
    release: () => {},
  }
}

async function openTempSink(options: OpenExportSinkOptions): Promise<ExportSink | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null
  let root: FileSystemDirectoryHandle
  try {
    root = await navigator.storage.getDirectory()
  } catch {
    return null
  }
  await removeStaleTemps(root)
  const name = `${TEMP_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${options.ext}`
  let handle: WritableHandle
  let stream: ReturnType<typeof guardedWritable>
  try {
    if (typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype)) return null
    handle = (await root.getFileHandle(name, { create: true })) as WritableHandle
    stream = guardedWritable(await handle.createWritable())
  } catch {
    await root.removeEntry(name).catch(() => {})
    return null
  }
  const remove = () => root.removeEntry(name).catch(() => {})
  return {
    kind: 'temp',
    fileName: options.fileName,
    writable: stream.writable,
    finished: () => handle.getFile(),
    discard: async () => {
      await stream.discard()
      await remove()
    },
    release: () => {
      setTimeout(() => void remove(), TEMP_RELEASE_DELAY_MS)
    },
  }
}

async function removeStaleTemps(root: FileSystemDirectoryHandle): Promise<void> {
  try {
    const names: string[] = []
    for await (const key of (root as unknown as { keys: () => AsyncIterable<string> }).keys()) names.push(key)
    const now = Date.now()
    for (const name of names) {
      if (!name.startsWith(TEMP_PREFIX)) continue
      const made = Number(name.slice(TEMP_PREFIX.length).split('-')[0])
      if (!Number.isFinite(made) || now - made > STALE_AFTER_MS) await root.removeEntry(name).catch(() => {})
    }
  } catch {
    /* best effort */
  }
}
