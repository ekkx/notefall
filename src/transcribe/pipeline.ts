// The whole transcription of 44.1 kHz audio, with the two networks passed in.
import { CTX_DIM, N_SYMBOLS, SCORE_TRACKS } from './consts'
import { headInputs, segmentEvents, viterbiBackward, type Interval, type ModelEvent } from './decode'
import { createFrontend } from './frontend'
import { FIRST_START_FRAME, LAST_FRAME, STEP_FRAMES, createStitcher, segmentAt, segmentCount } from './stitch'

export type Networks = {
  /** featuresBatch [1, T, 229, 6] -> ctx [90, T, 256] */
  backbone(features: Float32Array, frames: number): Promise<Float32Array>
  /** ctx of `tracks` tracks [K, T, 256] -> their scores S [T, T, K] */
  score(ctx: Float32Array, tracks: number, frames: number): Promise<Float32Array>
  /** attr [count, 768] -> velLogits [count, 128] and ofRaw [count, 4] */
  heads(attr: Float32Array, count: number): Promise<{ velLogits: Float32Array; ofRaw: Float32Array }>
}

export async function transcribeSamples(
  channels: Float32Array[],
  networks: Networks,
  onSegment?: (done: number, total: number) => void,
): Promise<ModelEvent[]> {
  const frontend = createFrontend()
  const stitcher = createStitcher()
  const total = segmentCount(channels[0].length)
  let start: number[] = new Array(N_SYMBOLS).fill(FIRST_START_FRAME)
  const prepare = (i: number) => {
    const { audio, beginTime } = segmentAt(channels, i)
    return { ...frontend.features(audio), beginTime }
  }
  let current = prepare(0)
  for (let i = 0; i < total; i++) {
    const running = networks.backbone(current.data, current.frames)
    // The next segment's features are made while the network runs (on the GPU) on this one.
    const next = i + 1 < total ? prepare(i + 1) : null
    const ctx = await running
    const { frames, beginTime } = current
    if (ctx.length !== N_SYMBOLS * frames * CTX_DIM) throw new Error(`Unexpected model output size ${ctx.length}`)
    const paths: Interval[][] = []
    for (let first = 0; first < N_SYMBOLS; first += SCORE_TRACKS) {
      const tracks = Math.min(SCORE_TRACKS, N_SYMBOLS - first)
      const row = frames * CTX_DIM
      const score = await networks.score(ctx.subarray(first * row, (first + tracks) * row), tracks, frames)
      paths.push(...viterbiBackward(score, frames, tracks, start.slice(first, first + tracks)))
    }
    const attr = headInputs(ctx, frames, paths)
    let lastEnd: number[] = new Array(N_SYMBOLS).fill(0)
    if (attr.count > 0) {
      const { velLogits, ofRaw } = await networks.heads(attr.data, attr.count)
      const result = segmentEvents(paths, velLogits, ofRaw, LAST_FRAME)
      stitcher.add(result.events, beginTime)
      lastEnd = result.lastEnd
    }
    start = lastEnd.map((f) => Math.max(f - STEP_FRAMES, 0))
    onSegment?.(i + 1, total)
    if (next) current = next
  }
  return stitcher.finish()
}
