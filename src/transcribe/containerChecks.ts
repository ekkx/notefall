// Two things read straight from the file, which mediabunny does not report.

const bytes = async (file: Blob, from: number, length: number) => new Uint8Array(await file.slice(from, from + length).arrayBuffer())
const text = (b: Uint8Array, from: number, length: number) => String.fromCharCode(...b.subarray(from, from + length))

/**
 * Seconds of encoder delay an MP3 states in its Xing / Info header (LAME's layout, which ffmpeg writes too). Players and
 * decodeAudioData cut it off; mediabunny keeps it. 0 without such a header: then they keep it as well.
 */
export async function mp3Delay(file: Blob): Promise<number> {
  const id3 = await bytes(file, 0, 10)
  const start = text(id3, 0, 3) === 'ID3' ? 10 + ((id3[6] << 21) | (id3[7] << 14) | (id3[8] << 7) | id3[9]) + (id3[5] & 0x10 ? 10 : 0) : 0
  const b = await bytes(file, start, 4096)
  for (let i = 0; i + 200 < b.length; i++) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe6) !== 0xe2) continue // a Layer III frame header
    const mpeg1 = (b[i + 1] & 0x18) === 0x18
    const rate = [44100, 48000, 32000][(b[i + 2] >> 2) & 3] / (mpeg1 ? 1 : (b[i + 1] & 0x18) === 0 ? 4 : 2)
    if (!rate) continue
    const mono = b[i + 3] >> 6 === 3
    let at = i + 4 + (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17)
    if (text(b, at, 4) !== 'Xing' && text(b, at, 4) !== 'Info') return 0
    const flags = b[at + 7]
    at += 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0)
    if (!['LAME', 'Lavf', 'Lavc'].includes(text(b, at, 4))) return 0
    const delay = (b[at + 21] << 4) | (b[at + 22] >> 4)
    // 529: the decoder's own delay.
    return (delay + 529) / rate
  }
  return 0
}

/** Whether an MP4 / MOV declares an encrypted audio track (a `enca` sample entry in its `moov`). */
export async function mp4AudioIsEncrypted(file: Blob): Promise<boolean> {
  for (let at = 0; at + 16 <= file.size; ) {
    const head = await bytes(file, at, 16)
    const view = new DataView(head.buffer)
    let size = view.getUint32(0)
    if (size === 1) size = Number(view.getBigUint64(8))
    else if (size === 0) size = file.size - at
    if (size < 8) return false
    if (text(head, 4, 4) === 'moov') {
      const moov = await bytes(file, at, Math.min(size, 64 * 1024 * 1024))
      for (let i = 0; i + 4 <= moov.length; i++) if (moov[i] === 0x65 && moov[i + 1] === 0x6e && moov[i + 2] === 0x63 && moov[i + 3] === 0x61) return true
      return false
    }
    at += size
  }
  return false
}
