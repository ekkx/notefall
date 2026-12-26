// Uncompressed AIFF / AIFC and CAF, which mediabunny cannot demux and only Safari's decodeAudioData takes.
import { SoundError } from './sound'

export type PcmLayout = {
  channels: number
  sampleRate: number
  bytes: 1 | 2 | 3 | 4 | 8
  float: boolean
  littleEndian: boolean
  /** 8-bit samples stored as 0..255. */
  unsigned: boolean
  dataStart: number
  frames: number
}

const fourcc = (v: DataView, at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3))
const view = async (file: Blob, from: number, length: number) => new DataView(await file.slice(from, from + length).arrayBuffer())

/** null: not one of these containers. Throws for a compressed one. */
export async function readPcmHeader(file: Blob): Promise<PcmLayout | null> {
  const head = await view(file, 0, 12)
  if (head.byteLength < 12) return null
  if (fourcc(head, 0) === 'FORM' && (fourcc(head, 8) === 'AIFF' || fourcc(head, 8) === 'AIFC')) return aiff(file)
  if (fourcc(head, 0) === 'caff') return caf(file)
  return null
}

async function aiff(file: Blob): Promise<PcmLayout> {
  let comm: Omit<PcmLayout, 'dataStart'> | null = null
  let dataStart = 0
  for (let at = 12; at + 8 <= file.size; ) {
    const chunk = await view(file, at, 8 + 22)
    const id = fourcc(chunk, 0)
    const size = chunk.getUint32(4)
    if (id === 'COMM') {
      const bits = chunk.getInt16(14)
      // The sample rate is an 80-bit extended float.
      const exponent = chunk.getUint16(16) & 0x7fff
      const sampleRate = Math.round(Number(chunk.getBigUint64(18)) * 2 ** (exponent - 16383 - 63))
      const type = size >= 22 ? fourcc(chunk, 26) : 'NONE'
      const float = type.toLowerCase() === 'fl32' || type.toLowerCase() === 'fl64'
      if (!float && !['NONE', 'twos', 'sowt', 'in24', 'in32', 'raw '].includes(type)) throw new SoundError('unsupported-codec', `AIFF-C "${type}"`)
      const bytes = type.toLowerCase() === 'fl64' ? 8 : float ? 4 : (Math.ceil(bits / 8) as 1 | 2 | 3 | 4)
      comm = { channels: chunk.getInt16(8), frames: chunk.getUint32(10), bytes, float, sampleRate, littleEndian: type === 'sowt', unsigned: type === 'raw ' }
    } else if (id === 'SSND') dataStart = at + 16 + chunk.getUint32(8)
    at += 8 + size + (size & 1)
  }
  if (!comm || !dataStart) throw new SoundError('corrupt', 'AIFF without sound')
  return { ...comm, dataStart }
}

async function caf(file: Blob): Promise<PcmLayout> {
  let desc: Pick<PcmLayout, 'channels' | 'sampleRate' | 'bytes' | 'float' | 'littleEndian' | 'unsigned'> | null = null
  for (let at = 8; at + 12 <= file.size; ) {
    const chunk = await view(file, at, 12 + 32)
    const id = fourcc(chunk, 0)
    const size = Number(chunk.getBigInt64(4))
    if (id === 'desc') {
      const format = fourcc(chunk, 20)
      if (format !== 'lpcm') throw new SoundError('unsupported-codec', `CAF "${format}"`)
      const flags = chunk.getUint32(24)
      const channels = chunk.getUint32(36)
      desc = {
        sampleRate: chunk.getFloat64(12),
        channels,
        bytes: (chunk.getUint32(28) / channels) as PcmLayout['bytes'],
        float: (flags & 1) !== 0,
        littleEndian: (flags & 2) !== 0,
        unsigned: false,
      }
    } else if (id === 'data' && desc) {
      // A 4-byte edit count comes first; size -1 = the rest of the file.
      const length = size < 0 ? file.size - at - 16 : Math.min(size - 4, file.size - at - 16)
      return { ...desc, dataStart: at + 16, frames: Math.floor(length / (desc.bytes * desc.channels)) }
    }
    if (size < 0) break
    at += 12 + size
  }
  throw new SoundError('corrupt', 'CAF without sound')
}

/** Interleaved sample frames -> one array per channel. */
export function decodePcm(data: DataView, layout: PcmLayout): Float32Array[] {
  const { channels, bytes, float, littleEndian: le, unsigned } = layout
  const frames = Math.floor(data.byteLength / (bytes * channels))
  const read: (at: number) => number =
    float && bytes === 8
      ? (at) => data.getFloat64(at, le)
      : float
        ? (at) => data.getFloat32(at, le)
        : bytes === 1
          ? (at) => (unsigned ? data.getUint8(at) - 128 : data.getInt8(at)) / 128
          : bytes === 2
            ? (at) => data.getInt16(at, le) / 32768
            : bytes === 3
              ? (at) => ((data.getInt8(at + (le ? 2 : 0)) << 16) | (data.getUint8(at + 1) << 8) | data.getUint8(at + (le ? 0 : 2))) / 8388608
              : (at) => data.getInt32(at, le) / 2147483648
  return Array.from({ length: channels }, (_, c) => Float32Array.from({ length: frames }, (_, i) => read((i * channels + c) * bytes)))
}
