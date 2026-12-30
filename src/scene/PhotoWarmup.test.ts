import { afterEach, describe, expect, it, vi } from 'vitest'

// The module graph reaches the audio engine, which patches Web Audio classes when it loads; Node has none, so empty stand-ins let it load.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  g.AudioParam ??= class {}
  g.AudioScheduledSourceNode ??= class {}
  g.AudioNode ??= class {}
  g.AudioBufferSourceNode ??= class {}
  g.window ??= globalThis // the hold uses window's timers
})
import { holdFirstFrames } from './PhotoWarmup'
import { setExporting } from './previewQuality'

type Fake = { frameloop: string; setFrameloop: (loop: string) => void; internal: { frames: number }; set: ReturnType<typeof vi.fn>; get: () => Fake; invalidate: ReturnType<typeof vi.fn> }
const fake = (frameloop = 'demand'): Fake => {
  const s: Fake = {
    frameloop,
    setFrameloop: (loop) => void (s.frameloop = loop),
    internal: { frames: 3 },
    set: vi.fn((p: Partial<Fake>) => Object.assign(s, p)),
    get: () => s,
    invalidate: vi.fn(),
  }
  return s
}

describe('first-frame hold of the photoreal canvas', () => {
  afterEach(() => {
    vi.useRealTimers()
    setExporting(false)
  })

  it('stops the frame loop and drops the frames the canvas queued', () => {
    vi.useFakeTimers()
    const s = fake('demand')
    holdFirstFrames(s as never)
    expect(s.frameloop).toBe('never')
    expect(s.internal.frames).toBe(0)
  })

  it('lets the frames through on its own when the warm-up never reports', () => {
    vi.useFakeTimers()
    const s = fake('demand')
    holdFirstFrames(s as never)
    vi.advanceTimersByTime(1500 + 2000 + 10)
    expect(s.frameloop).toBe('demand')
    expect(s.invalidate).toHaveBeenCalled()
  })

  it('holds on when the canvas renders meanwhile and is given its frame loop again, and goes on with that one', () => {
    vi.useFakeTimers()
    const s = fake('demand')
    holdFirstFrames(s as never)
    s.setFrameloop('always')
    expect(s.frameloop).toBe('never')
    vi.advanceTimersByTime(1500 + 2000 + 10)
    expect(s.frameloop).toBe('always')
    s.setFrameloop('demand')
    expect(s.frameloop).toBe('demand')
  })

  it('does not hold an export (it owns the frame loop already) or touch a loop that is not running', () => {
    vi.useFakeTimers()
    const exporting = fake('never')
    holdFirstFrames(exporting as never)
    expect(exporting.set).not.toHaveBeenCalled()
    setExporting(true)
    const s = fake('demand')
    holdFirstFrames(s as never)
    expect(s.set).not.toHaveBeenCalled()
  })

  it('keeps holding while an export runs and releases after it', () => {
    vi.useFakeTimers()
    const s = fake('demand')
    holdFirstFrames(s as never)
    setExporting(true)
    vi.advanceTimersByTime(1500 + 2000 + 10) // the safety timer fires during the export: waits
    expect(s.frameloop).toBe('never')
    setExporting(false)
    vi.advanceTimersByTime(250)
    expect(s.frameloop).toBe('demand')
  })
})
