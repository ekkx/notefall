// Before WebGPU is trusted: one tiny input through the two networks, compared with what they give on WebAssembly.
// (A wrong layout in ORT 1.31.1 made WebGPU compute wrong notes without any error.) The expected values belong to the
// model files in model.ts; `checkValues` on the WebAssembly networks makes them again.
import { N_MELS, N_WINDOWS } from './consts'
import type { Networks } from './pipeline'

const FRAMES = 24
const TRACKS = 4
const SAMPLES = 24
/** As a share of the largest sampled value. WebGPU is within 1e-3 of WebAssembly; the layout bug was off by 0.25. */
const TOLERANCE = 0.02

/** Samples of ctx, then of the scores of the first tracks. */
export async function checkValues(networks: Networks): Promise<number[]> {
  let seed = 7
  const features = Float32Array.from({ length: FRAMES * N_MELS * N_WINDOWS }, () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 0.8)
  const ctx = await networks.backbone(features, FRAMES)
  const scores = await networks.score(ctx.subarray(0, (ctx.length / 90) * TRACKS), TRACKS, FRAMES)
  const sample = (x: Float32Array) => Array.from({ length: SAMPLES }, (_, i) => x[Math.floor(((i + 0.5) / SAMPLES) * x.length) + (i % 7)])
  return [...sample(ctx), ...sample(scores)]
}

export function matches(got: number[], expected: readonly number[]): boolean {
  if (got.length !== expected.length) return false
  // ctx and scores have their own scales.
  return [0, SAMPLES].every((from) => {
    const want = expected.slice(from, from + SAMPLES)
    const scale = Math.max(...want.map(Math.abs))
    return want.every((v, i) => Math.abs(got[from + i] - v) <= TOLERANCE * scale)
  })
}

/** Made with transkun-backbone-4bc201b374 / transkun-scorer-00bdbd6430. */
export const EXPECTED: readonly number[] = [
  0.14333, 0.94107, 0.37759, -0.52609, -1.9377, -0.35926, 0.12594, -0.72979,
  1.4863, -0.096525, -0.7972, -0.04538, -0.40824, -1.1881, -0.083275, 1.1351,
  0.16849, -0.77115, 0.68652, 0.073026, 1.0246, 0.040046, 0.45553, -0.43635,
  -14.58, -13.522, -21.209, -23.956, -40.768, -54.609, -115.9, -32.33,
  -20.028, -13.393, -7.5557, -6.063, -3.2357, -18.685, -10.736, -11.763,
  -18.196, -18.465, -11.927, -15.285, -21.63, -41.001, -30.348, -48.183,
]
