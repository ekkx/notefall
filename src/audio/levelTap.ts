// Reads the level of the master bus (`masterBus.ts`) for the on-screen meter. Realtime only: the offline export
// never opens one. Nothing is connected until a tap is opened, and `close()` removes it again.

export type LevelReading = {
  /** Highest absolute sample (linear, 1 = 0 dBFS) of either channel in the last window. */
  peak: number
  /** The output limiter's current gain reduction in dB (0 or negative). */
  reductionDb: number
}

export type LevelTap = {
  readonly context: BaseAudioContext
  read(): LevelReading
  close(): void
}

/** Window per read (~43 ms at 48 kHz): longer than a frame, so no peak falls between two reads. */
const WINDOW = 2048

export function openLevelTap(
  context: BaseAudioContext,
  source: AudioNode,
  limiter: DynamicsCompressorNode,
): LevelTap {
  // One analyser per channel: a single one downmixes to mono and under-reads the peaks.
  const split = context.createChannelSplitter(2)
  const analysers = [context.createAnalyser(), context.createAnalyser()]
  source.connect(split)
  analysers.forEach((a, i) => {
    a.fftSize = WINDOW
    split.connect(a, i)
  })
  const data = new Float32Array(WINDOW)
  let open = true
  return {
    context,
    read() {
      let peak = 0
      for (const a of analysers) {
        a.getFloatTimeDomainData(data)
        for (let i = 0; i < data.length; i++) {
          const v = Math.abs(data[i])
          if (v > peak) peak = v
        }
      }
      return { peak, reductionDb: limiter.reduction }
    },
    close() {
      if (!open) return
      open = false
      try {
        source.disconnect(split)
        split.disconnect()
      } catch {
        /* already disconnected */
      }
    },
  }
}
