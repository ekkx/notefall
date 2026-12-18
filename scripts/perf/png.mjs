// Tiny PNG encoder / decoder (8-bit RGB / RGBA, non-interlaced) on node:zlib, so the parity tools need no packages.
import { deflateSync, inflateSync } from 'node:zlib'

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** rgba: Uint8Array(width*height*4), top row first. */
export function encodePng(width, height, rgba) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export function decodePng(buf) {
  let pos = 8
  let width = 0
  let height = 0
  let ctype = 0
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('latin1', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8 || data[12] !== 0) throw new Error('only 8-bit non-interlaced PNG supported')
      ctype = data[9]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (ctype !== 6 && ctype !== 2) throw new Error('only RGB / RGBA PNG supported')
  const bpp = ctype === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const out = new Uint8Array(width * height * 4)
  let prev = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const line = new Uint8Array(raw.buffer, raw.byteOffset + y * (stride + 1) + 1, stride).slice()
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0
      const b = prev[i]
      const c = i >= bpp ? prev[i - bpp] : 0
      let add = 0
      if (f === 1) add = a
      else if (f === 2) add = b
      else if (f === 3) add = (a + b) >> 1
      else if (f === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      line[i] = (line[i] + add) & 255
    }
    for (let x = 0; x < width; x++) {
      out[(y * width + x) * 4] = line[x * bpp]
      out[(y * width + x) * 4 + 1] = line[x * bpp + 1]
      out[(y * width + x) * 4 + 2] = line[x * bpp + 2]
      out[(y * width + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3] : 255
    }
    prev = line
  }
  return { width, height, rgba: out }
}

/** Compare two decoded images: max / mean abs channel difference (0..255), count of pixels with any channel > 1. */
export function diffImages(a, b, { image = false } = {}) {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`size mismatch ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  let max = 0
  let sum = 0
  let over1 = 0
  let differing = 0
  const n = a.width * a.height
  const img = image ? new Uint8Array(n * 4) : null
  for (let p = 0; p < n; p++) {
    let pm = 0
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a.rgba[p * 4 + c] - b.rgba[p * 4 + c])
      sum += d
      if (d > pm) pm = d
    }
    if (pm > max) max = pm
    if (pm > 1) over1++
    if (pm > 0) differing++
    if (img) {
      const v = Math.min(255, pm * 16) // amplified x16 so a 1/255 difference shows
      img[p * 4] = v
      img[p * 4 + 1] = v
      img[p * 4 + 2] = v
      img[p * 4 + 3] = 255
    }
  }
  return { width: a.width, height: a.height, maxAbsDiff: max, meanAbsDiff: sum / (n * 3), pixelsOver1: over1, pixelsDiffering: differing, identical: differing === 0, diffImage: img }
}
