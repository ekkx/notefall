/**
 * Runtime patch that converts smplr's hard-coded linear release ramp
 * into an exponential decay (Web Audio `setTargetAtTime`).
 *
 * Why this exists:
 *
 *   smplr's `Voice.stop` (1.x) runs this exact sequence to fade a voice:
 *
 *     envelope.gain.cancelScheduledValues(t)
 *     envelope.gain.linearRampToValueAtTime(levelAtT, t)
 *     envelope.gain.linearRampToValueAtTime(0, stopAt)
 *
 *   The linear ramp from 1 → 0 in dB-domain looks abrupt: a linear
 *   amplitude curve drops 6 dB only after half the duration, then
 *   crashes through −∞ near the end. Real piano releases decay
 *   exponentially, so users perceive smplr's release as "snipped".
 *   smplr exposes no hook to change the ramp shape (one hardcoded
 *   call site), and the Voice class is private, so we can't subclass
 *   or wrap it cleanly.
 *
 *   This module patches `AudioParam.prototype.linearRampToValueAtTime`
 *   so that **only when the target is exactly 0 and a non-zero
 *   `setValueAtTime` (or non-zero ramp) happened earlier on the same
 *   param**, the call is rerouted to `setTargetAtTime(0, startTime, duration/5)` — an
 *   exponential approach that hits ~0.7 % gain (effectively silent)
 *   by `endTime` and trails off naturally past that.
 *
 *   The guard "target === 0 AND last set value / ramp > 0" matches smplr's
 *   release pattern, but it matches ANY such ramp on ANY param, so our own
 *   code must not use `linearRampToValueAtTime(0, …)` where the shape
 *   matters (a cross-fade's sum would dip): fades use `setValueCurveAtTime`
 *   (the EQ chain swap in `eq.ts`, the IR swap in `sampler.ts`), which the
 *   patch never touches.
 *
 *   The patch is global and idempotent — calling the module multiple
 *   times reuses the same wrapped methods.
 */

type SetValueAtTime = AudioParam['setValueAtTime']
type LinearRamp = AudioParam['linearRampToValueAtTime']

// Marker so a second import of this module doesn't double-wrap.
const PATCHED_FLAG = Symbol.for('notefall.smoothRelease.patched')

type PatchedProto = AudioParam & { [PATCHED_FLAG]?: boolean }

function install(): void {
  const proto = AudioParam.prototype as PatchedProto
  if (proto[PATCHED_FLAG]) return

  const lastSetValue = new WeakMap<AudioParam, { value: number; time: number }>()
  const origSetValueAtTime: SetValueAtTime = proto.setValueAtTime
  const origLinearRamp: LinearRamp = proto.linearRampToValueAtTime

  proto.setValueAtTime = function (this: AudioParam, value: number, time: number) {
    lastSetValue.set(this, { value, time })
    return origSetValueAtTime.call(this, value, time)
  }

  proto.linearRampToValueAtTime = function (
    this: AudioParam,
    value: number,
    endTime: number,
  ) {
    if (capture?.shaped.has(this)) {
      if (value === 0) capture.params.add(this)
      return this
    }
    if (value > 0) {
      // smplr 1.x sets a release's starting level with a ramp, not setValueAtTime.
      lastSetValue.set(this, { value, time: endTime })
    } else if (value === 0) {
      const last = lastSetValue.get(this)
      if (last && last.value > 0 && endTime > last.time) {
        // Inside `holdRelease`: hand the envelope to the caller instead.
        if (capture) {
          capture.params.add(this)
          return this
        }
        const duration = endTime - last.time
        // tc = duration / 5 → after `duration` seconds, gain ≈ e^-5 ≈
        // 0.0067 (≈ −43 dB), which the listener perceives as silent
        // while preserving the original "release length" envelope.
        const tc = duration / 5
        return this.setTargetAtTime(0, last.time, tc)
      }
    }
    return origLinearRamp.call(this, value, endTime)
  }

  // Where each smplr voice's source is wired, so `holdRelease` can put a
  // damper in front of that one node without knowing the voice's graph.
  const origConnect = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => unknown
  const bufProto = AudioBufferSourceNode.prototype as unknown as { connect: typeof origConnect }
  bufProto.connect = function (this: AudioNode, ...args: unknown[]) {
    if (this instanceof AudioBufferSourceNode && args[0] instanceof AudioNode) {
      // Added at the first connect, before `start`: `ended` listeners run in the order they were added.
      if (!sourceOutput.has(this)) this.addEventListener('ended', () => undamp.get(this as AudioBufferSourceNode)?.())
      sourceOutput.set(this, args[0])
    }
    return origConnect.apply(this, args)
  }

  // Inside `holdRelease`, a param that already carries a scheduled envelope
  // (smplr's ADSR) keeps it: the release's cancel and ramps would delete its
  // remaining attack / decay and freeze the level.
  const origCancel = proto.cancelScheduledValues
  proto.cancelScheduledValues = function (this: AudioParam, time: number) {
    if (capture && lastSetValue.has(this)) {
      capture.shaped.add(this)
      return this
    }
    return origCancel.call(this, time)
  }

  const srcProto = AudioScheduledSourceNode.prototype
  const origStop = srcProto.stop
  srcProto.stop = function (this: AudioScheduledSourceNode, when?: number) {
    // Inside `holdRelease`: keep the source alive (a later `end` call
    // replaces this stop time; only the last stop() call applies).
    if (capture) {
      capture.sources.add(this)
      return origStop.call(this, (when ?? 0) + HOLD_SAFETY_SEC)
    }
    return origStop.call(this, when)
  }

  proto[PATCHED_FLAG] = true
}

install()

/**
 * Half-pedal support. smplr's `Voice.stop` ramps the envelope and stops the
 * source in one go; a damper that only grazes the strings needs the decay
 * rate to follow the pedal instead. `holdRelease` calls a smplr stop fn
 * while capturing that voice's envelope param and source: no release ramp
 * is scheduled, and the caller drives the fade with `decay` (re-targetable
 * at any time; each `setTargetAtTime` starts from the value reached so far)
 * and ends it with `end`. A voice that hadn't started yet is stopped as
 * smplr asked. Works on realtime and offline contexts alike.
 */
export type HeldVoice = {
  /** From `time`, decay exponentially with time constant `tc` seconds. */
  decay(time: number, tc: number): void
  /** From `time`, stay at `level` (1 = not faded at all), reached within about 0.02 s; takes back an `end`. */
  hold(time: number, level: number): void
  /** Stop the source at `time`. */
  end(time: number): void
}

// Upper bound on how long a captured voice can be left running if its
// owner never ends it.
const HOLD_SAFETY_SEC = 600
// A time constant this long is a hold (no audible decay).
const MAX_TC = 1e4
// How fast `hold` takes a voice to its level: short of a click.
const HOLD_TC = 0.004

const sourceOutput = new WeakMap<AudioBufferSourceNode, AudioNode>()
// Takes a voice's damper out again when its source ends.
const undamp = new WeakMap<AudioBufferSourceNode, () => void>()

let capture: {
  params: Set<AudioParam>
  sources: Set<AudioScheduledSourceNode>
  shaped: Set<AudioParam>
} | null = null

/**
 * A voice whose amp envelope has a shape (a SoundFont's attack / decay /
 * sustain) keeps it while held, as a sampler does: the damping goes on a
 * unity gain node in front of the voice, and the envelope param is left
 * alone, so a decaying note keeps decaying to its sustain level and a looped
 * one holds at it. Voices with no envelope shape (the built-in piano) take
 * the envelope param itself, as before.
 */
export function holdRelease(stop: (time?: number) => void, time: number): HeldVoice {
  const c = { params: new Set<AudioParam>(), sources: new Set<AudioScheduledSourceNode>(), shaped: new Set<AudioParam>() }
  capture = c
  try {
    stop(time)
  } finally {
    capture = null
  }
  const damping = new Set<AudioParam>()
  if (c.shaped.size > 0 && c.params.size > 0) {
    for (const s of c.sources) {
      const out = s instanceof AudioBufferSourceNode ? sourceOutput.get(s) : undefined
      if (!out) continue
      const damper = s.context.createGain()
      s.disconnect(out)
      s.connect(damper)
      damper.connect(out)
      // Tone's context wrapper disconnects `out` itself when the source ends, and throws if it is not connected:
      // put it back before that.
      undamp.set(s as AudioBufferSourceNode, () => {
        s.disconnect(damper)
        s.connect(out)
        damper.disconnect()
      })
      damping.add(damper.gain)
    }
    c.params.clear()
  }
  if (c.params.size === 0 && damping.size === 0) {
    for (const s of c.sources) s.stop(time)
    c.sources.clear()
  }
  return {
    decay(t, tc) {
      for (const p of c.params) p.setTargetAtTime(0, t, Math.min(tc, MAX_TC))
      for (const p of damping) p.setTargetAtTime(0, t, Math.min(tc, MAX_TC))
    },
    hold(t, level) {
      for (const p of c.params) p.setTargetAtTime(level, t, HOLD_TC)
      for (const p of damping) p.setTargetAtTime(level, t, HOLD_TC)
      for (const s of c.sources) s.stop(t + HOLD_SAFETY_SEC)
    },
    end(t) {
      for (const s of c.sources) s.stop(t)
    },
  }
}
