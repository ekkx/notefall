import chimeUrl from './exportComplete.mp3'

/**
 * "Task complete" sound played when an export finishes successfully.
 *
 * The sound is "GASP_UI_Notification_1" by Rob_Marion (Freesound 542043,
 * CC0), cut to its 0.9 s ring-out and encoded to MP3. Its loudness
 * (about -19 LUFS) matches the synthesised chime it replaced, so it
 * plays at unity gain.
 *
 * The file is fetched once and kept as bytes. Each play decodes a copy
 * in a fresh `AudioContext` rather than the engine's Tone.js context,
 * so it works with no song loaded or piano initialised, can't collide
 * with a piano voice still tailing off, and is closed right after so
 * it doesn't keep the audio device awake. Fails silently: a fetch,
 * autoplay or decode error isn't worth surfacing from a notification.
 */
let bytes: Promise<ArrayBuffer> | null = null

const loadBytes = (): Promise<ArrayBuffer> => {
  bytes ??= fetch(chimeUrl)
    .then((r) => {
      if (!r.ok) throw new Error(`export chime: HTTP ${r.status}`)
      return r.arrayBuffer()
    })
    .catch((e: unknown) => {
      bytes = null // let a later play try again
      throw e
    })
  return bytes
}

export function playExportCompleteChime(): void {
  void (async () => {
    let ctx: AudioContext | null = null
    try {
      ctx = new AudioContext()
      // decodeAudioData detaches its input, so decode a copy.
      const buffer = await ctx.decodeAudioData((await loadBytes()).slice(0))
      const src = ctx.createBufferSource()
      src.buffer = buffer
      src.connect(ctx.destination)
      const done = ctx
      src.onended = () => void done.close().catch(() => undefined)
      src.start()
    } catch {
      void ctx?.close().catch(() => undefined)
    }
  })()
}
