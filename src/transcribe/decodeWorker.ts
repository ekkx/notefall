// Module worker: streams a file's audio track through mediabunny (or the small PCM reader) into the assembler, so the
// file is read in pieces and only the decoded sound at the model's rate is kept.
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, MP3, MPEG_TS, UnsupportedInputFormatError } from 'mediabunny'
import { mp3Delay, mp4AudioIsEncrypted } from './containerChecks'
import { decodePcm, readPcmHeader, type PcmLayout } from './pcmFiles'
import { MAX_SECONDS, STEREO_SECONDS, SoundError, createAssembler, type Sound, type SoundErrorCode } from './sound'

export type DecodeReply =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; sound: Sound }
  /** An audio file the app itself would play through decodeAudioData: decode it there, so the times are the same. */
  | { type: 'use-webaudio' }
  | { type: 'error'; code: SoundErrorCode; message: string }

export type DecodeJob = { file: Blob; mayUseWebAudio: boolean }

/** Longer audio files are streamed: decodeAudioData would hold all of their sound at once. */
const WEB_AUDIO_MAX_SECONDS = 30 * 60

const post = (m: DecodeReply, transfer: Transferable[] = []) => self.postMessage(m, { transfer })

const channelsFor = (seconds: number): 1 | 2 => {
  if (seconds > MAX_SECONDS) throw new SoundError('too-long')
  return seconds > STEREO_SECONDS ? 1 : 2
}

async function decodePcmFile(file: Blob, layout: PcmLayout): Promise<Sound> {
  const seconds = layout.frames / layout.sampleRate
  const assembler = createAssembler(channelsFor(seconds))
  const frameBytes = layout.bytes * layout.channels
  const step = 1 << 18
  for (let frame = 0; frame < layout.frames; frame += step) {
    const from = layout.dataStart + frame * frameBytes
    const data = await file.slice(from, from + Math.min(step, layout.frames - frame) * frameBytes).arrayBuffer()
    assembler.push(decodePcm(new DataView(data), layout), layout.sampleRate, frame / layout.sampleRate)
    post({ type: 'progress', fraction: frame / layout.frames })
  }
  return assembler.finish()
}

async function decode({ file, mayUseWebAudio }: DecodeJob): Promise<Sound | null> {
  const pcm = await readPcmHeader(file)
  if (pcm) return decodePcmFile(file, pcm)
  if (await mp4AudioIsEncrypted(file)) throw new SoundError('protected')
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  try {
    const duration = await input.getDurationFromMetadata(undefined, { skipLiveWait: true }).catch(() => null)
    if (mayUseWebAudio && !(await input.getPrimaryVideoTrack()) && (await input.getPrimaryAudioTrack())) {
      if ((duration ?? (await input.computeDuration())) <= WEB_AUDIO_MAX_SECONDS) return null
    }
    // By the file's "default" flag first.
    const track = await input.getPrimaryAudioTrack()
    if (!track) throw new SoundError('no-audio-track')
    if (!(await track.getCodec()) || !(await track.canDecode())) throw new SoundError('unsupported-codec', (await track.getCodecParameterString().catch(() => null)) ?? 'unknown codec')
    const length = duration ?? (await track.computeDuration())
    const assembler = createAssembler(channelsFor(length))
    let reported = 0
    let first = true
    let trimmed = 0
    // Where the player's time 0 lies on the demuxer's clock. A transport stream's clock starts anywhere (players count
    // from the file's first sample); an MP3's stated encoder delay is not part of its sound.
    const format = await input.getFormat()
    const zero = format === MPEG_TS ? await input.getFirstTimestamp() : format === MP3 ? await mp3Delay(file) : 0
    for await (const sample of new AudioSampleSink(track).samples()) {
      const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
        const plane = new Float32Array(sample.numberOfFrames)
        sample.copyTo(plane, { planeIndex, format: 'f32-planar' })
        return plane
      })
      const { sampleRate, timestamp, numberOfFrames } = sample
      // Some MP3 decoders cut their own delay off the first frame (WebKit's does), which is part of mp3Delay.
      if (first && format === MP3 && numberOfFrames < 1152) trimmed = (1152 - numberOfFrames) / sampleRate
      first = false
      sample.close()
      assembler.push(planes, sampleRate, timestamp - (zero ? zero - trimmed : 0))
      const fraction = Math.min(1, timestamp / length)
      if (fraction - reported >= 0.01) post({ type: 'progress', fraction: (reported = fraction) })
    }
    return assembler.finish()
  } finally {
    input.dispose()
  }
}

self.onmessage = (e: MessageEvent<DecodeJob>) => {
  decode(e.data).then(
    (sound) => (sound ? post({ type: 'done', sound }, sound.channels.map((c) => c.buffer as ArrayBuffer)) : post({ type: 'use-webaudio' })),
    (error: unknown) => {
      const code: SoundErrorCode = error instanceof SoundError ? error.code : error instanceof UnsupportedInputFormatError ? 'unsupported-format' : 'corrupt'
      post({ type: 'error', code, message: error instanceof Error ? error.message : String(error) })
    },
  )
}
