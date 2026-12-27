// A video file's sound on its own, packets copied as they are (no re-encoding), for the accompaniment lane.
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  FlacOutputFormat,
  Input,
  MPEG_TS,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  WavOutputFormat,
  type AudioCodec,
  type OutputFormat,
} from 'mediabunny'
import { readPcmHeader } from '../transcribe/pcmFiles'
import { SoundError } from '../transcribe/sound'

export type ExtractedSound = {
  file: File
  /** Where the sound's first sample lies on the video's timeline (a sound track may start late). */
  startSec: number
}

/** Longer or larger sound is not attached: the accompaniment holds all of it decoded, and the project all of its bytes. */
const MAX_SECONDS = 30 * 60
const MAX_BYTES = 200 * 1024 * 1024

export const withinLimit = (bytes: number, seconds: number) => bytes <= MAX_BYTES && seconds <= MAX_SECONDS

/** An audio file within the same limit, else null. Its length is read from the container, never by decoding it. */
export async function attachableAudio(file: File): Promise<ExtractedSound | null> {
  if (!withinLimit(file.size, 0)) return null
  const pcm = await readPcmHeader(file)
  let seconds = pcm ? pcm.frames / pcm.sampleRate : 0
  if (!pcm) {
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
    try {
      seconds = await input.computeDuration()
    } finally {
      input.dispose()
    }
  }
  return withinLimit(file.size, seconds) ? { file, startSec: 0 } : null
}

function containerFor(codec: AudioCodec): { format: OutputFormat; ext: string; mime: string } | null {
  if (codec === 'aac') return { format: new Mp4OutputFormat(), ext: 'm4a', mime: 'audio/mp4' }
  if (codec === 'mp3') return { format: new Mp3OutputFormat(), ext: 'mp3', mime: 'audio/mpeg' }
  if (codec === 'opus' || codec === 'vorbis') return { format: new OggOutputFormat(), ext: 'ogg', mime: 'audio/ogg' }
  if (codec === 'flac') return { format: new FlacOutputFormat(), ext: 'flac', mime: 'audio/flac' }
  if (codec.startsWith('pcm-') || codec === 'ulaw' || codec === 'alaw') return { format: new WavOutputFormat(), ext: 'wav', mime: 'audio/wav' }
  return null
}

/** null: there is nothing to attach (no sound track, unknown codec). Throws `SoundError` when it is too long / large. */
export async function extractSound(video: File, signal?: AbortSignal): Promise<ExtractedSound | null> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(video) })
  try {
    const track = await input.getPrimaryAudioTrack()
    const codec = await track?.getCodec()
    const container = codec ? containerFor(codec) : null
    if (!track || !container) return null
    if ((await track.computeDuration()) > MAX_SECONDS) throw new SoundError('too-long')
    const target = new BufferTarget()
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: container.format, target }),
      video: { discard: true },
      audio: (t) => ({ discard: t.id !== track.id }),
      tags: {},
      showWarnings: false,
    })
    if (!conversion.isValid) return null
    const cancel = () => void conversion.cancel()
    signal?.addEventListener('abort', cancel)
    try {
      await conversion.execute()
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
    signal?.throwIfAborted()
    if (!target.buffer) return null
    if (target.buffer.byteLength > MAX_BYTES) throw new SoundError('too-large')
    const name = `${video.name.replace(/\.[^.]+$/, '')}.${container.ext}`
    // A transport stream's clock starts anywhere; its timeline begins at the file's first sample.
    const zero = (await input.getFormat()) === MPEG_TS ? await input.getFirstTimestamp() : 0
    return { file: new File([target.buffer], name, { type: container.mime }), startSec: Math.max(0, (await track.getFirstTimestamp()) - zero) }
  } finally {
    input.dispose()
  }
}
