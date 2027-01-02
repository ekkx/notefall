import { META, META_TEMPO, metaData, type Smf } from './smf'

/** Ticks of a MIDI file <-> seconds, through the file's tempo changes. */
export type TimeMap = {
  secondsAt: (tick: number) => number
  /**
   * The tick nearest to a time. `near` wins when it is as good up to float noise: a note moved away and back returns to
   * exactly where it was, also where two ticks share a time.
   */
  tickAt: (seconds: number, near?: number) => number
}

/** Far below one tick of any file, far above the error that edits add to a time. */
export const TIME_NOISE_SEC = 1e-9

export function readTimeMap(smf: Smf): TimeMap {
  const { division } = smf
  if (division & 0x8000) {
    // Ticks per SMPTE frame: real time, the tempo has no say.
    const rate = 0x100 - (division >> 8)
    const ticksPerSec = (rate === 29 ? 30000 / 1001 : rate) * (division & 0xff)
    if (ticksPerSec === 0) throw new Error('MIDI: no time division')
    return withInverse((tick) => tick / ticksPerSec, (seconds) => [seconds * ticksPerSec])
  }
  if (division === 0) throw new Error('MIDI: no time division')

  // The order of these operations gives the same floats as @tonejs/midi, including its reading of a first tempo that
  // comes late: 120 bpm until there, but the clock then goes on as if that tempo had been running from the start.
  const tempos: { tick: number; beatSec: number; time: number }[] = []
  for (const { events } of smf.tracks) {
    for (const e of events) {
      if (e.status !== META || e.a !== META_TEMPO) continue
      const data = metaData(smf.bytes, e)
      if (data.length !== 3) continue
      const micros = (data[0] << 16) | (data[1] << 8) | data[2]
      tempos.push({ tick: e.tick, beatSec: 60 / (60000000 / micros), time: 0 })
    }
  }
  tempos.sort((a, b) => a.tick - b.tick)
  let beatsBefore = 0
  for (const [i, t] of tempos.entries()) {
    const before = tempos[Math.max(0, i - 1)]
    const beats = t.tick / division - beatsBefore
    t.time = before.beatSec * beats + (i > 0 ? before.time : 0)
    beatsBefore += beats
  }
  const firstTick = tempos[0]?.tick ?? Infinity

  const secondsAt = (tick: number): number => {
    const t = tempos[lastAtOrBefore(tempos, 'tick', tick)]
    if (!t) return (60 / 120) * (tick / division)
    return t.time + t.beatSec * ((tick - t.tick) / division)
  }
  return withInverse(secondsAt, (seconds) => {
    const found: number[] = []
    if (firstTick > 0) found.push(Math.min(firstTick - 1, (seconds * division) / (60 / 120)))
    const i = lastAtOrBefore(tempos, 'time', seconds)
    if (i >= 0) {
      const t = tempos[i]
      const ticks = t.beatSec === 0 ? 0 : ((seconds - t.time) / t.beatSec) * division
      found.push(Math.min(tempos[i + 1]?.tick ?? Infinity, t.tick + ticks))
    } else if (tempos.length > 0) found.push(firstTick)
    return found
  })
}

function withInverse(secondsAt: (tick: number) => number, candidates: (seconds: number) => number[]): TimeMap {
  const tickAt = (seconds: number, near?: number): number => {
    const miss = (tick: number) => Math.abs(secondsAt(tick) - seconds)
    let best = 0
    let bestMiss = Infinity
    for (const c of candidates(seconds)) {
      const tick = Math.max(0, Math.round(c))
      if (miss(tick) < bestMiss) {
        best = tick
        bestMiss = miss(tick)
      }
    }
    return near !== undefined && miss(near) <= bestMiss + TIME_NOISE_SEC ? near : best
  }
  return { secondsAt, tickAt }
}

/** Index of the last entry whose `key` is at or before `value`; -1 when all come later. */
function lastAtOrBefore<K extends string>(sorted: readonly Record<K, number>[], key: K, value: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid][key] <= value) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
