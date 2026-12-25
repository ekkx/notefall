/**
 * How many samples an AAC encoder puts in front of the sound (its priming). It differs between encoders (2112 on macOS
 * Chrome) and no API reports it, so it is measured: encode a burst with the export's own config, decode the packets
 * and see how late the burst comes out. `null` = could not tell; the file is then left as the muxer wrote it.
 */

const CHUNK = 1024
const LENGTH = 16 * CHUNK
const BURST_START = 4 * CHUNK
const BURST_LENGTH = 4 * CHUNK
// AAC cannot start its sound less than one frame late. A result below that means the decoder trimmed something itself,
// so it says nothing about the encoder.
const MIN_PRIMING = CHUNK
const MAX_PRIMING = 5 * CHUNK
const MIN_CORRELATION = 0.8
const TIMEOUT_MS = 5000

const cache = new Map<string, number>()

export async function measureAacPriming(config: AudioEncoderConfig): Promise<number | null> {
  const key = `${config.codec}/${config.sampleRate}/${config.numberOfChannels}/${config.bitrate}`
  const known = cache.get(key)
  if (known !== undefined) return known
  let timer: ReturnType<typeof setTimeout> | undefined
  const priming = await Promise.race([
    measure(config).catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TIMEOUT_MS)
    }),
  ])
  clearTimeout(timer)
  if (priming !== null) cache.set(key, priming)
  return priming
}

async function measure(config: AudioEncoderConfig): Promise<number | null> {
  if (typeof AudioDecoder === 'undefined') return null
  const { sampleRate, numberOfChannels } = config
  // Seeded noise: its correlation has one sharp peak, unlike a tone's.
  const signal = new Float32Array(LENGTH)
  let seed = 1
  for (let i = BURST_START; i < BURST_START + BURST_LENGTH; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    signal[i] = seed / 0x1_0000_0000 - 0.5
  }

  const chunks: EncodedAudioChunk[] = []
  let decoderConfig: AudioDecoderConfig | undefined
  let failure: unknown
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      chunks.push(chunk)
      decoderConfig ??= meta?.decoderConfig
    },
    error: (e) => (failure = e),
  })
  const decoded: Float32Array[] = []
  const decoder = new AudioDecoder({
    output: (data) => {
      const plane = new Float32Array(data.numberOfFrames)
      data.copyTo(plane, { planeIndex: 0, format: 'f32-planar' })
      data.close()
      decoded.push(plane)
    },
    error: (e) => (failure = e),
  })
  try {
    encoder.configure(config)
    for (let off = 0; off < LENGTH; off += CHUNK) {
      const planar = new Float32Array(CHUNK * numberOfChannels)
      for (let c = 0; c < numberOfChannels; c++) planar.set(signal.subarray(off, off + CHUNK), c * CHUNK)
      const data = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: CHUNK,
        numberOfChannels,
        timestamp: Math.round((off / sampleRate) * 1_000_000),
        data: planar,
      })
      encoder.encode(data)
      data.close()
    }
    await encoder.flush()
    if (failure || !decoderConfig) return null
    decoder.configure(decoderConfig)
    for (const chunk of chunks) decoder.decode(chunk)
    await decoder.flush()
    if (failure) return null
  } finally {
    if (encoder.state !== 'closed') encoder.close()
    if (decoder.state !== 'closed') decoder.close()
  }

  const out = new Float32Array(decoded.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const plane of decoded) {
    out.set(plane, at)
    at += plane.length
  }
  return delayOfBurst(signal, out)
}

/** The lag at which `out` matches the burst best, if it matches it at all and the lag is one an encoder can have. */
function delayOfBurst(signal: Float32Array, out: Float32Array): number | null {
  let best = 0
  let bestScore = 0
  for (let lag = 0; lag <= MAX_PRIMING + CHUNK; lag++) {
    let dot = 0
    let own = 0
    let other = 0
    for (let i = BURST_START; i < BURST_START + BURST_LENGTH; i++) {
      const a = signal[i]
      const b = out[i + lag] ?? 0
      dot += a * b
      own += a * a
      other += b * b
    }
    const score = dot / Math.sqrt(own * other || 1)
    if (score > bestScore) {
      best = lag
      bestScore = score
    }
  }
  return bestScore >= MIN_CORRELATION && best >= MIN_PRIMING && best <= MAX_PRIMING ? best : null
}
