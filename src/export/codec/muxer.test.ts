import { beforeAll, expect, it, vi } from 'vitest'
import { createMuxer } from './muxer'
import type { ExportSink } from './sink'

const PACKET = 3 * 1024 * 1024
class Chunk {
  readonly byteLength = PACKET
  readonly duration = 33333
  constructor(
    readonly type: 'key' | 'delta',
    readonly timestamp: number,
  ) {}
  copyTo(out: Uint8Array) {
    out[4] = 0x65
  }
}
beforeAll(() => void vi.stubGlobal('EncodedVideoChunk', Chunk))

/** Eight packets of 3 MB, one a second, into a disk that takes `room` bytes. */
async function write(room: number) {
  let left = room
  const sink: ExportSink = {
    kind: 'temp',
    fileName: 'x.mp4',
    writable: new WritableStream<{ data: Uint8Array }>({
      write: ({ data }) => {
        if ((left -= data.length) < 0) throw new DOMException('no space', 'QuotaExceededError')
      },
    }) as unknown as WritableStream<never>,
    finished: async () => null,
    discard: async () => {},
    release: () => {},
  }
  const muxer = await createMuxer({
    config: { container: 'mp4', ext: 'mp4', mime: 'video/mp4', audioCodec: 'mp4a.40.2', muxVideoCodec: 'avc', muxAudioCodec: 'aac' },
    fps: 30,
    audio: null,
    sink,
    maxVideoPackets: 30,
    audioSeconds: 0,
  })
  const description = new Uint8Array([1, 0x42, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0, 0x1f, 1, 0, 2, 0x68, 0xce])
  for (let i = 0; i < 8; i++) {
    const chunk = new Chunk(i ? 'delta' : 'key', i * 1_000_000) as unknown as EncodedVideoChunk
    muxer.addVideoChunk(chunk, i ? undefined : { decoderConfig: { codec: 'avc1.42001f', codedWidth: 64, codedHeight: 64, description } })
  }
  await new Promise((r) => setTimeout(r, 50))
  return muxer
}

it('a write that failed is known at once, not only at the end of the export', async () => {
  const full = await write(1024 * 1024)
  expect(() => full.check()).toThrow(expect.objectContaining({ name: 'QuotaExceededError' }))
  await full.abort()
  const fine = await write(Infinity)
  expect(() => fine.check()).not.toThrow()
  await fine.finalize()
})
