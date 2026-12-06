import { audioEngine } from '../audio/engine'

/** Which audio the export is writing; decides what rates its encoder takes. */
export type ExportAudioCodec = 'wav' | 'mp4a.40.2' | 'opus'

/** Rate used when the realtime rate is not a usable one (or no context exists yet). */
const FALLBACK_RATE = 48_000

/** The realtime context's rate when it is one the export can follow, else null. */
function realtimeRate(): 44_100 | 48_000 | null {
  const r = audioEngine.contextSampleRate()
  return r === 44_100 || r === 48_000 ? r : null
}

/**
 * The export's sample rate, synchronously, for readouts: the realtime
 * context's rate when it is 44.1 or 48 kHz (so the piano's decoded buffers
 * can be shared, see `synth/piano.ts`), else 48 kHz. Opus only takes 48 kHz.
 */
export function preferredExportRate(audioCodec: ExportAudioCodec = 'wav'): number {
  if (audioCodec === 'opus') return FALLBACK_RATE
  return realtimeRate() ?? FALLBACK_RATE
}

/**
 * The single source of the export's sample rate: `preferredExportRate`,
 * except that AAC is probed at that rate first and falls back to 48 kHz when
 * the encoder rejects it. WAV takes any rate.
 */
export async function exportSampleRate(audioCodec: ExportAudioCodec): Promise<number> {
  const rate = preferredExportRate(audioCodec)
  if (audioCodec !== 'mp4a.40.2' || rate === FALLBACK_RATE) return rate
  if (typeof AudioEncoder === 'undefined') return FALLBACK_RATE
  const { supported } = await AudioEncoder.isConfigSupported({
    codec: audioCodec,
    sampleRate: rate,
    numberOfChannels: 2,
    bitrate: 192_000,
  }).catch(() => ({ supported: false }))
  return supported === true ? rate : FALLBACK_RATE
}
