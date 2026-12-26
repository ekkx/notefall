// Module worker: one transcription per worker (the client terminates it when done or cancelled, which frees the
// networks' memory and stops the work).
import * as ort from 'onnxruntime-web/webgpu'
import glueUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import { CTX_DIM, FS, N_MELS, N_SYMBOLS, N_WINDOWS } from './consts'
import { loadModelFiles } from './model'
import { transcribeSamples, type Networks } from './pipeline'
import type { Backend, TranscribeReply, TranscribeRequest } from './protocol'
import { resample } from './resample'
import { EXPECTED, checkValues, matches } from './selfCheck'

const post = (m: TranscribeReply, transfer: Transferable[] = []) => self.postMessage(m, { transfer })

/** The share of the progress bar the download takes when there is one, and the sessions' share. */
const DOWNLOAD_SHARE = 0.3
const LOAD_SHARE = 0.03

async function createNetworks(backend: Backend, files: Uint8Array[], timings: { network: number }) {
  // NCHW: with ORT 1.31.1's default layout for WebGPU (NHWC) this network's outputs are wrong (relative error up to
  // 0.25 against WebAssembly, notes go missing); in NCHW they agree to 1e-4.
  const provider = backend === 'webgpu' ? { name: 'webgpu' as const, preferredLayout: 'NCHW' as const } : backend
  const options: ort.InferenceSession.SessionOptions = {
    executionProviders: [provider],
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3,
    // How many dispatches are submitted together. Few: freed GPU buffers are reused sooner (less memory). Too few
    // (1, 4): the app's own frames stall for up to half a second while it plays during a conversion. 16 keeps both
    // small (measured with 1, 4, 16, 64).
    extra: { ep: { webgpuexecutionprovider: { maxNumPendingDispatches: '16' } } },
  }
  const sessions: ort.InferenceSession[] = []
  for (const file of files) sessions.push(await ort.InferenceSession.create(file, options))
  const [backboneSession, scorerSession, headSession] = sessions
  const run = async (session: ort.InferenceSession, feeds: Record<string, ort.Tensor>) => {
    const t = performance.now()
    const out = await session.run(feeds)
    timings.network += performance.now() - t
    return out
  }
  const networks: Networks = {
    async backbone(features, frames) {
      const out = await run(backboneSession, { featuresBatch: new ort.Tensor('float32', features, [1, frames, N_MELS, N_WINDOWS]) })
      const ctx = out.ctx.data as Float32Array
      if (ctx.length !== N_SYMBOLS * frames * CTX_DIM) throw new Error(`Unexpected model output size ${ctx.length}`)
      return ctx
    },
    async score(ctx, tracks, frames) {
      const out = await run(scorerSession, { ctx: new ort.Tensor('float32', ctx, [1, tracks, frames, CTX_DIM]) })
      const score = out.S.data as Float32Array
      if (score.length !== frames * frames * tracks) throw new Error(`Unexpected score size ${score.length}`)
      return score
    },
    async heads(attr, count) {
      const out = await run(headSession, { attr: new ort.Tensor('float32', attr, [count, CTX_DIM * 3]) })
      return { velLogits: out.velLogits.data as Float32Array, ofRaw: out.ofRaw.data as Float32Array }
    },
  }
  return networks
}

async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
  return !!gpu && !!(await gpu.requestAdapter().catch(() => null))
}

async function transcribe(request: TranscribeRequest): Promise<void> {
  let shown = 0
  const progress = (stage: 'download' | 'load' | 'transcribe', fraction: number, backend?: Backend) => {
    shown = Math.max(shown, Math.min(1, fraction))
    post({ type: 'progress', stage, fraction: shown, backend })
  }

  const t0 = performance.now()
  let downloaded = 0
  const files = await loadModelFiles((f) => {
    downloaded = DOWNLOAD_SHARE
    progress('download', f * DOWNLOAD_SHARE)
  }).catch((error: unknown) => {
    console.error(error)
    post({ type: 'error', code: 'download', message: error instanceof Error ? error.message : String(error) })
    return null
  })
  if (!files) return
  const [wasm, ...models] = files
  const t1 = performance.now()

  // The JavaScript glue is a small asset of the app; the binary is handed over, so ORT fetches nothing itself.
  ort.env.wasm.wasmPaths = { mjs: new URL(glueUrl, self.location.href).href }
  ort.env.wasm.wasmBinary = wasm.buffer as ArrayBuffer
  // Threads need SharedArrayBuffer, which needs headers the site does not send.
  if (!self.crossOriginIsolated) ort.env.wasm.numThreads = 1

  const backend: Backend = request.backend ?? ((await hasWebGpu()) ? 'webgpu' : 'wasm')
  const timings = { files: t1 - t0, load: 0, transcribe: 0, network: 0 }
  try {
    progress('load', downloaded, backend)
    const t2 = performance.now()
    const networks = await createNetworks(backend, models, timings)
    if (backend === 'webgpu' && (!matches(await checkValues(networks), EXPECTED) || request.failSelfCheck)) {
      throw new Error('WebGPU computes this network wrongly here')
    }
    const t3 = performance.now()
    timings.load = t3 - t2
    const from = downloaded + LOAD_SHARE
    progress('transcribe', from, backend)
    const channels = request.channels.map((x) => resample(x, request.sampleRate, FS))
    const events = await transcribeSamples(channels, networks, (done, total) => progress('transcribe', from + ((1 - from) * done) / total, backend))
    timings.transcribe = performance.now() - t3
    post({ type: 'done', events, backend, timings })
  } catch (error) {
    if (backend !== 'webgpu' || request.backend) throw error
    console.warn('transcribe: WebGPU failed, using WebAssembly', error)
    // The sound goes back: the client starts over in a new worker, which also drops everything WebGPU holds.
    post({ type: 'fallback', channels: request.channels }, request.channels.map((c) => c.buffer as ArrayBuffer))
  }
}

self.onmessage = (e: MessageEvent<TranscribeRequest>) => {
  transcribe(e.data).catch((error: unknown) => {
    console.error(error)
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  })
}
