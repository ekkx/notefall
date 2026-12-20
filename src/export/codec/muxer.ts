import { MuxerEmptyOutput } from '../errors'
import type { AudioTrackConfig, VideoCodecConfig } from './types'
import type { ExportSink } from './sink'

export type MuxerLike = {
  addVideoChunk: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => void
  addAudioChunk: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void
  /** The finished file, or `null` when the sink already saved it where the user chose. */
  finalize: () => Promise<Blob | null>
  /** Give up: stop the output and discard what the sink holds. Safe after `finalize` (then a no-op). */
  abort: () => Promise<void>
}

export type MuxerParams = {
  config: VideoCodecConfig
  fps: number
  audio: AudioTrackConfig
  /** Disk-backed sink, or `null` to keep the file in memory. */
  sink: ExportSink | null
  /** The most video packets the encoder can emit (one per frame). */
  maxVideoPackets: number
  /** Length of the audio track in seconds (sizes the MP4 header's reserved space). */
  audioSeconds: number
}

/** Chunks of this size are written to the sink at a time. */
const SINK_CHUNK_BYTES = 8 * 1024 * 1024
/** mediabunny's rule of thumb for the shortest audio packet (512 samples or 10 ms), plus a third of headroom. */
const AUDIO_PACKET_SAMPLES = 512

type FileContainer = VideoCodecConfig['container']
type Mediabunny = typeof import('mediabunny')
type OutputFormat = InstanceType<Mediabunny['OutputFormat']>

export async function createMuxer({ config, fps, audio, sink, maxVideoPackets, audioSeconds }: MuxerParams): Promise<MuxerLike> {
  // Loaded on demand so the muxer stays out of the startup bundle.
  const mediabunny = await import('mediabunny')
  const { BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Output, StreamTarget } =
    mediabunny

  const target = sink
    ? new StreamTarget(sink.writable as WritableStream, { chunked: true, chunkSize: SINK_CHUNK_BYTES })
    : new BufferTarget()
  const output = new Output({ format: chooseOutputFormat(mediabunny, config.container, sink !== null), target })

  const video = new EncodedVideoPacketSource(config.muxVideoCodec)
  output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: maxVideoPackets + 8 })
  const sound = audio ? new EncodedAudioPacketSource(config.muxAudioCodec) : null
  if (sound && audio) {
    const packets = Math.ceil((audioSeconds * audio.sampleRate) / AUDIO_PACKET_SAMPLES)
    output.addAudioTrack(sound, { maximumPacketCount: Math.ceil(packets * 1.33) + 64 })
  }

  const queue = createSerialQueue(output.start())
  let settled = false
  const abort = async () => {
    if (settled) return
    settled = true
    // The sink first: cancelling the output closes its target, and a closed file writable is committed.
    await sink?.discard()
    await queue.drain().catch(() => {})
    await output.cancel().catch(() => {})
  }

  return {
    addVideoChunk: (chunk, meta) => {
      const packet = EncodedPacket.fromEncodedChunk(chunk)
      queue.enqueue(() => video.add(packet, meta))
    },
    addAudioChunk: (chunk, meta) => {
      if (!sound) return
      const packet = EncodedPacket.fromEncodedChunk(chunk)
      queue.enqueue(() => sound.add(packet, meta))
    },
    finalize: async () => {
      try {
        await queue.drain()
        await output.finalize()
      } catch (e) {
        await abort()
        throw e
      }
      settled = true
      if (sink) {
        const file = await sink.finished()
        if (file && file.size === 0) throw new MuxerEmptyOutput()
        return file
      }
      if (!(target instanceof BufferTarget) || !target.buffer) throw new MuxerEmptyOutput()
      return new Blob([target.buffer], { type: config.mime })
    },
    abort,
  }
}

// Mediabunny's `start` / `add` are async but encoder output
// callbacks are sync, so every call is serialised on one chain
// (preserves decode order per track). The first failure poisons the
// chain and resurfaces from `drain`.
function createSerialQueue(first: Promise<void>) {
  let chain = first
  return {
    enqueue: (fn: () => Promise<void>) => {
      chain = chain.then(fn)
      // Keep the rejection on `chain` for drain, but don't report it
      // as unhandled in the meantime.
      chain.catch(() => {})
    },
    drain: () => chain,
  }
}

function chooseOutputFormat(
  { Mp4OutputFormat, WebMOutputFormat }: Mediabunny,
  container: FileContainer,
  streamed: boolean,
): OutputFormat {
  const formats: Record<FileContainer, () => OutputFormat> = {
    // Both keep the header (moov) in front of the media for progressive playback. `reserve` leaves room for it
    // up front (sized from the packet counts given per track) and writes the media straight to the sink;
    // `in-memory` holds every packet until the end, so it is only the fallback for the memory target.
    mp4: () => new Mp4OutputFormat({ fastStart: streamed ? 'reserve' : 'in-memory' }),
    webm: () => new WebMOutputFormat(),
  }
  return formats[container]()
}
