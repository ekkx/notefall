/**
 * What an MP4 says about its AAC track is the encoder's own description of it (an AudioSpecificConfig, a few bytes).
 * Safari's encoder hands out a whole ES descriptor with those bytes inside (WebKit bug 302253). Written as it is, no
 * player can read the track: the video has no sound.
 */

const ES_DESCRIPTOR = 0x03
const DECODER_CONFIG = 0x04
const DECODER_SPECIFIC = 0x05

/** The metadata of an encoded AAC chunk with the plain description in it. Anything else comes back as it is. */
export function withPlainAacConfig(meta: EncodedAudioChunkMetadata | undefined): EncodedAudioChunkMetadata | undefined {
  const config = meta?.decoderConfig
  if (!config?.description) return meta
  const bytes = ArrayBuffer.isView(config.description)
    ? new Uint8Array(config.description.buffer, config.description.byteOffset, config.description.byteLength)
    : new Uint8Array(config.description)
  // (an AudioSpecificConfig never starts with this byte: it would be object type 0)
  if (bytes[0] !== ES_DESCRIPTOR) return meta
  const plain = specificInfo(bytes)
  return plain ? { ...meta, decoderConfig: { ...config, description: plain } } : meta
}

/** The DecoderSpecificInfo of an ES descriptor (ISO/IEC 14496-1, 7.2.6). */
function specificInfo(bytes: Uint8Array): Uint8Array | null {
  const es = descriptor(bytes, 0)
  if (es?.tag !== ES_DESCRIPTOR) return null
  // ES_ID, then flags that announce optional fields
  const flags = bytes[es.start + 2]
  let at = es.start + 3
  if (flags & 0x80) at += 2
  if (flags & 0x40) at += 1 + bytes[at]
  if (flags & 0x20) at += 2
  const decoder = descriptor(bytes, at)
  if (decoder?.tag !== DECODER_CONFIG) return null
  // object type, stream type, buffer size, the two bitrates
  const info = descriptor(bytes, decoder.start + 13)
  if (info?.tag !== DECODER_SPECIFIC || info.end === info.start) return null
  return bytes.slice(info.start, info.end)
}

/** Tag and content of the descriptor at `at`. Its length is written in one to four groups of 7 bits. */
function descriptor(bytes: Uint8Array, at: number): { tag: number; start: number; end: number } | null {
  let length = 0
  for (let i = 1; i <= 4; i++) {
    const byte = bytes[at + i]
    if (byte === undefined) return null
    length = (length << 7) | (byte & 0x7f)
    if (byte & 0x80) continue
    const start = at + i + 1
    return start + length <= bytes.length ? { tag: bytes[at], start, end: start + length } : null
  }
  return null
}
