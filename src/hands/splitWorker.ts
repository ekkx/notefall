// The Worker of splitClient.ts.
import type { Hand } from '../midi/types'
import wasmUrl from './runtime/split.wasm?url'
import { splitNotes, type SplitModule, type SplitNote } from './splitModule'

export type SplitRequest = { id: number; notes: SplitNote[] }
export type SplitReply = { id: number; hands: (Hand | null)[] } | { id: number; error: string }

const loaded = WebAssembly.instantiateStreaming(fetch(wasmUrl)).then((r) => r.instance.exports as SplitModule)
const reply = (r: SplitReply) => self.postMessage(r)

self.onmessage = ({ data: { id, notes } }: MessageEvent<SplitRequest>) => {
  loaded.then((module) => reply({ id, hands: splitNotes(module, notes) })).catch((e) => reply({ id, error: String(e) }))
}
