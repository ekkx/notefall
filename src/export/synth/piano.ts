import type { PianoSource } from '../../audio/pianoSource'
import type { Settings } from '../../store'
import { audioEngine } from '../../audio/engine'
import { createPiano } from '../../audio/sampler'
import { reverbConfigOf } from '../../audio/reverbConfig'
import { raceWithAbort } from '../async'
import { AudioRenderAborted } from '../errors'
import type { AudioRenderProgress, OfflinePiano } from './types'

/**
 * Bring the piano up against the offline context. Reuses the
 * realtime-engine's effect-chain wiring (master → parametric EQ → split →
 * dry / pre-delay → reverb → wet) verbatim — same setters, same IR
 * synthesis — so render parity with live playback is "free".
 */
export async function loadOfflinePiano(
  ctx: OfflineAudioContext,
  settings: Settings,
  gain: number,
  onProgress?: (p: AudioRenderProgress) => void,
  signal?: AbortSignal,
  source?: PianoSource,
): Promise<OfflinePiano> {
  onProgress?.({ phase: 'loading', loaded: 0, total: 1 })
  const live = audioEngine.soundfontBuffers()
  // Race against the abort signal so Cancel is responsive even during
  // the ~50 MB sample fetch — without this, `await createPiano` blocks
  // for the entire load before the next signal check fires.
  const piano = await raceWithAbort(
    createPiano(
      ctx,
      (p) => {
        onProgress?.({ phase: 'loading', loaded: p.loaded, total: p.total })
      },
      {
        // The realtime piano's store lends its encoded files and its resident buffers at this rate (see `createPiano`).
        donor: audioEngine.sampleStore() ?? undefined,
        // Dev builds only: `window.__nfExportBudget` (bytes) forces a tiny budget to test eviction mid-export.
        budgetBytes: import.meta.env.DEV ? (globalThis as { __nfExportBudget?: number }).__nfExportBudget : undefined,
        source,
        // The same file and preset already decoded for the realtime piano: share its buffers.
        soundfontBuffers:
          source?.kind === 'sf2' && live?.file === source.file && live.presetKey === source.presetKey
            ? live.buffers
            : undefined,
      },
    ),
    signal,
    () => new AudioRenderAborted(),
  )
  applyPianoSettings(piano, settings, gain)
  return piano
}

/**
 * Apply settings BEFORE scheduling any notes so the render pass sees
 * them at currentTime=0. On an offline context the sampler sets every
 * value outright (no ramp from the nodes' defaults), so notes scheduled at
 * t=LOOKAHEAD already hear the final values.
 */
function applyPianoSettings(piano: OfflinePiano, settings: Settings, gain: number): void {
  piano.setVolume(gain)
  piano.setGain(settings.pianoGainDb)
  piano.setReverb(reverbConfigOf(settings))
  piano.setReleaseTime(settings.releaseTime)
  piano.setDetune(settings.samplerDetune)
  piano.setVelocityCompensation(settings.velocityLayerBalance)
  piano.setEq(settings.eqEnabled ? settings.eqNodes : [])
  piano.setPedalNoise(settings.pedalNoiseVolume)
}
