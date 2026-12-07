import { Scheduler } from 'smplr'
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
 *
 * The custom scheduler is critical: smplr's default Scheduler defers
 * any event scheduled more than ~100 ms ahead to a setInterval-driven
 * dispatcher. That dispatcher never gets a chance to run during
 * OfflineAudioContext.startRendering() (the render is one synchronous
 * microtask burst from the caller's perspective), so the default
 * would dispatch only the first ~100 ms of notes and silently drop
 * everything afterward. A Scheduler with an effectively-infinite
 * lookahead forces every `piano.start()` call to dispatch its voice
 * synchronously, scheduling each AudioBufferSourceNode at the
 * correct absolute time via `source.start(time)` — sample-accurate
 * because Web Audio honours the absolute time even on offline ctx.
 */
export async function loadOfflinePiano(
  ctx: OfflineAudioContext,
  settings: Settings,
  gain: number,
  onProgress?: (p: AudioRenderProgress) => void,
  signal?: AbortSignal,
): Promise<OfflinePiano> {
  onProgress?.({ phase: 'loading', loaded: 0, total: 1 })
  // Race against the abort signal so Cancel is responsive even during
  // the ~60 MB sample fetch — without this, `await createPiano` blocks
  // for the entire load before the next signal check fires.
  const piano = await raceWithAbort(
    createPiano(
      ctx,
      (p) => {
        onProgress?.({ phase: 'loading', loaded: p.loaded, total: p.total })
      },
      {
        scheduler: new Scheduler(ctx, { lookaheadMs: Number.POSITIVE_INFINITY }),
        reuseBuffers: reusableBuffers(ctx.sampleRate),
      },
    ),
    signal,
    () => new AudioRenderAborted(),
  )
  applyPianoSettings(piano, settings, gain)
  return piano
}

/**
 * The realtime piano's decoded buffers that can stand in for a fresh decode
 * (no second copy of ~1-2.5 GB, no second decode), or undefined when the
 * piano isn't loaded (export before any playback, dev no-audio): then the
 * files are fetched and decoded as usual. Only buffers at the export's own
 * sample rate qualify. A buffer plays at any rate (the source node
 * resamples), but a rate mismatch measured ~ -62 dB of resampling residual
 * with up to +0.7 dB at 12-20 kHz against a decode at the export's rate, so a
 * mismatched export decodes its own. Read-only: the realtime engine's buffers
 * are never mutated or disposed here.
 */
function reusableBuffers(sampleRate: number): ReadonlyMap<string, AudioBuffer> | undefined {
  const all = audioEngine.sampleBuffers()
  if (!all) return undefined
  const same = new Map<string, AudioBuffer>()
  for (const [name, buffer] of all) if (buffer.sampleRate === sampleRate) same.set(name, buffer)
  return same.size > 0 ? same : undefined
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
