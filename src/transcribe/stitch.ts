// The 16 s segments with an 8 s hop and how their events are joined, after ModelTransformer.transcribe
// and Data.resolveOverlapping.
import { FS, HOP, SEGMENT_HOP_SECONDS, SEGMENT_SECONDS } from './consts'
import { compareEvents, type ModelEvent } from './decode'

const PAD_SECONDS = SEGMENT_SECONDS - SEGMENT_HOP_SECONDS
const PAD = Math.ceil(PAD_SECONDS * FS)
export const SEGMENT_SAMPLES = Math.ceil(SEGMENT_SECONDS * FS)
/** The hop, rounded up to a whole number of frames. */
export const STEP_SAMPLES = Math.ceil((SEGMENT_HOP_SECONDS * FS) / HOP) * HOP
export const STEP_FRAMES = STEP_SAMPLES / HOP
export const LAST_FRAME = Math.round(SEGMENT_SAMPLES / HOP)
/** Where the first segment is read from: the frame the audio starts at (before it is padding). */
export const FIRST_START_FRAME = Math.floor((PAD_SECONDS * FS) / HOP)

export const segmentCount = (samples: number) => Math.ceil((samples + 2 * PAD) / STEP_SAMPLES)

/** Segment `index` of the audio (zero padded on both sides) and the time of its first sample. */
export function segmentAt(channels: Float32Array[], index: number): { audio: Float32Array[]; beginTime: number } {
  const start = index * STEP_SAMPLES - PAD // in the unpadded audio
  const audio = channels.map((x) => {
    const out = new Float32Array(SEGMENT_SAMPLES)
    const from = Math.max(0, start)
    const to = Math.min(x.length, start + SEGMENT_SAMPLES)
    if (to > from) out.set(x.subarray(from, to), from - start)
    return out
  })
  return { audio, beginTime: (index * STEP_SAMPLES) / FS - PAD_SECONDS }
}

export function createStitcher() {
  const byPitch = new Map<number, ModelEvent[]>()
  return {
    /** Adds one segment's events (times relative to the segment, sorted). */
    add(events: ModelEvent[], beginTime: number): void {
      for (const source of events) {
        const e = { ...source }
        e.start = Math.max(source.start + beginTime, 0)
        e.end = Math.max(source.end + beginTime, e.start)
        let list = byPitch.get(e.pitch)
        if (!list) byPitch.set(e.pitch, (list = []))
        const last = list[list.length - 1]
        if (last && e.start < last.end) {
          if (e.hasOnset) list[list.length - 1] = e
          else {
            last.hasOffset = e.hasOffset
            last.end = Math.max(e.end, last.end)
          }
          continue
        }
        if (e.hasOnset) list.push(e)
      }
    },
    /** All events, with no two of the same pitch overlapping. */
    finish(): ModelEvent[] {
      for (const list of byPitch.values()) if (list.length) list[list.length - 1].hasOffset = true
      return resolveOverlapping([...byPitch.values()].flat().filter((e) => e.hasOffset))
    },
  }
}

/** A later event of a pitch cuts the earlier one off; events left without a length are dropped. */
export function resolveOverlapping(events: ModelEvent[]): ModelEvent[] {
  const sorted = events.map((e) => ({ ...e })).sort(compareEvents)
  const previous = new Map<number, ModelEvent>()
  for (const e of sorted) {
    const p = previous.get(e.pitch)
    if (p && p.end > e.start) p.end = e.start
    previous.set(e.pitch, e)
  }
  return sorted.sort(compareEvents).filter((e) => e.start < e.end)
}
