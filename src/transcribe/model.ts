// The files the transcriber downloads, and their cache. Content-hashed names, immutable on the sample CDN;
// scripts/prepare-transcribe.py makes them. The networks are Transkun V2 (MIT, github.com/Yujia-Yan/Transkun,
// the pip package's checkpoint: note ends are key releases), exported to ONNX.

export type ModelFile = { name: string; bytes: number }

/** featuresBatch [1, T, 229, 6] -> ctx [90, T, 256] */
export const BACKBONE_MODEL: ModelFile = { name: 'transkun-backbone-4bc201b374.onnx', bytes: 27493794 }
/** ctx [1, K, T, 256] -> S [T, T, K] for any K: apart from the backbone so that a few tracks are scored at a time. */
export const SCORER_MODEL: ModelFile = { name: 'transkun-scorer-00bdbd6430.onnx', bytes: 265713 }
export const HEADS_MODEL: ModelFile = { name: 'transkun-heads-5deaf14839.onnx', bytes: 1714989 }
/** onnxruntime-web's WebAssembly (the WebGPU build, which also runs on the CPU). Too large for a Pages asset (25 MiB
 *  limit), so it comes from the CDN too; it must be the one of the installed package (model.test.ts). */
export const ORT_WASM: ModelFile = { name: 'ort-wasm-ca319e9539.wasm', bytes: 28747738 }
export const MODEL_FILES = [ORT_WASM, BACKBONE_MODEL, SCORER_MODEL, HEADS_MODEL] as const

/** `VITE_TRANSCRIBE_URL` (a base URL ending in `/`) overrides, e.g. a local static server for files that are not
 *  uploaded yet; `npm run dev` goes through Vite's `/samples-cdn` proxy (see audio/sampler.ts). */
const BASE_URL =
  (import.meta.env.VITE_TRANSCRIBE_URL as string | undefined) ??
  (import.meta.env.DEV ? '/samples-cdn/transcribe/' : 'https://samples.notefall.app/transcribe/')

/** (audio/sampleCache.ts clears away stores it does not know: it has to know this one) */
export const TRANSCRIBE_CACHE = 'nf-transcribe'

async function download(url: string, file: ModelFile, onBytes: (n: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url)
  if (!response.ok || !response.body) throw new Error(`Could not download ${file.name} (HTTP ${response.status})`)
  const data = new Uint8Array(file.bytes)
  const reader = response.body.getReader()
  let at = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (at + value.length > file.bytes) throw new Error(`Unexpected size of ${file.name}`)
    data.set(value, at)
    at += value.length
    onBytes(value.length)
  }
  if (at !== file.bytes) throw new Error(`Incomplete download of ${file.name}`)
  return data
}

/**
 * The files' contents, from Cache Storage or the network. `onProgress` gets the share (0..1) of the bytes that had to
 * be downloaded, and is not called when all of them were cached.
 */
export async function loadModelFiles(onProgress: (fraction: number) => void): Promise<Uint8Array<ArrayBuffer>[]> {
  const cache = typeof caches === 'undefined' ? null : await caches.open(TRANSCRIBE_CACHE).catch(() => null)
  const urls = MODEL_FILES.map((f) => new URL(BASE_URL + f.name, self.location.href).href)
  const cached = await Promise.all(
    MODEL_FILES.map(async (f, i) => {
      const hit = await cache?.match(urls[i])
      if (!hit) return null
      const data = new Uint8Array(await hit.arrayBuffer())
      return data.length === f.bytes ? data : null
    }),
  )
  const total = MODEL_FILES.reduce((n, f, i) => (cached[i] ? n : n + f.bytes), 0)
  let got = 0
  const out: Uint8Array<ArrayBuffer>[] = []
  for (let i = 0; i < MODEL_FILES.length; i++) {
    let data: Uint8Array<ArrayBuffer> | null = cached[i]
    if (!data) {
      data = await download(urls[i], MODEL_FILES[i], (n) => onProgress((got += n) / total))
      // A full disk only costs a later download.
      await cache?.put(urls[i], new Response(data as BodyInit)).catch(() => {})
    }
    out.push(data)
  }
  if (cache) {
    for (const request of await cache.keys()) if (!urls.includes(request.url)) await cache.delete(request)
  }
  return out
}
