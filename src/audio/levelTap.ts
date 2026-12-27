// Reads the level of the master bus (`masterBus.ts`) for the on-screen meter. Realtime only: the offline
// export never opens one. Nothing is connected until a tap is opened, and `close()` removes it again.

import { ceiling } from './ceiling'

/**
 * A limiter's cut counts only while its branch is this loud: holding a loud sound keeps it near the
 * ceiling, and Chrome reports a large reduction for the first sound after silence, however quiet.
 */
const LIMITER_ACTIVE = Math.pow(10, -6 / 20)

export type BranchReading = {
  /** Highest absolute sample (linear, 1 = 0 dBFS) after the branch's limiter. */
  peak: number
  /** The limiter's current gain reduction in dB (0 or negative). */
  reductionDb: number
}

export type LevelReading = {
  /** Highest absolute sample (linear, 1 = 0 dBFS) of either channel at the output, in the last window. */
  peak: number
  /** How many dB are being held back: the largest of the two limiters' and the ceiling's cuts (>= 0). */
  heldBackDb: number
}

/** `sumPeak` = the peak going into the ceiling; the output's peak follows from it (the curve rises). */
export function levelReading(piano: BranchReading, accompaniment: BranchReading, sumPeak: number): LevelReading {
  const peak = ceiling(sumPeak)
  const limited = (b: BranchReading) => (b.peak > LIMITER_ACTIVE ? -b.reductionDb : 0)
  const shaved = sumPeak > peak ? 20 * Math.log10(sumPeak / peak) : 0
  return { peak, heldBackDb: Math.max(limited(piano), limited(accompaniment), shaved) }
}

export type LevelTap = {
  readonly context: BaseAudioContext
  read(): LevelReading
  close(): void
}

type Branch = { output: AudioNode; limiter: DynamicsCompressorNode }

/** Window per read (~43 ms at 48 kHz): longer than a frame, so no peak falls between two reads. */
const WINDOW = 2048

export function openLevelTap(
  context: BaseAudioContext,
  bus: { piano: Branch; accompaniment: Branch; sum: AudioNode; sumScale: number },
): LevelTap {
  const data = new Float32Array(WINDOW)
  const probe = (source: AudioNode) => {
    // One analyser per channel: a single one downmixes to mono and under-reads the peaks.
    const split = context.createChannelSplitter(2)
    const analysers = [context.createAnalyser(), context.createAnalyser()]
    source.connect(split)
    analysers.forEach((a, i) => {
      a.fftSize = WINDOW
      split.connect(a, i)
    })
    return {
      peak() {
        let peak = 0
        for (const a of analysers) {
          a.getFloatTimeDomainData(data)
          for (let i = 0; i < data.length; i++) {
            const v = Math.abs(data[i])
            if (v > peak) peak = v
          }
        }
        return peak
      },
      close() {
        try {
          source.disconnect(split)
          split.disconnect()
        } catch {
          /* already disconnected */
        }
      },
    }
  }
  const piano = probe(bus.piano.output)
  const accompaniment = probe(bus.accompaniment.output)
  const sum = probe(bus.sum)
  let open = true
  return {
    context,
    read() {
      return levelReading(
        { peak: piano.peak(), reductionDb: bus.piano.limiter.reduction },
        { peak: accompaniment.peak(), reductionDb: bus.accompaniment.limiter.reduction },
        // The sum node's output is already scaled into the ceiling's range.
        sum.peak() * bus.sumScale,
      )
    },
    close() {
      if (!open) return
      open = false
      for (const p of [piano, accompaniment, sum]) p.close()
    },
  }
}
