import { beforeEach, describe, expect, it, vi } from 'vitest'

const posthog = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
}))
vi.mock('posthog-js', () => ({ default: posthog }))

const stored = new Map<string, string>()
const load = async (dnt?: string) => {
  vi.resetModules()
  vi.stubEnv('PROD', true)
  vi.stubEnv('VITE_POSTHOG_KEY', 'test')
  vi.stubGlobal('navigator', { doNotTrack: dnt })
  vi.stubGlobal('window', {})
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) })
  return import('.')
}
const sent = () => posthog.capture.mock.calls.map(([name]) => name)

describe('sending', () => {
  beforeEach(() => {
    stored.clear()
    vi.clearAllMocks()
    posthog.has_opted_out_capturing.mockReturnValue(false)
  })

  it('keeps what happens before the library is there, and sends it with its own time', async () => {
    const usage = await load()
    usage.track('project_new')
    const ready = usage.initAnalytics()
    usage.track('export_opened')
    expect(sent()).toEqual([])
    await ready
    expect(sent()).toEqual(['project_new', 'export_opened'])
    expect(posthog.capture.mock.calls[0][2].timestamp).toBeInstanceOf(Date)
    usage.track('project_new')
    expect(sent()).toHaveLength(3)
  })

  it('opting out drops what was kept and sends nothing more; opting in works at once', async () => {
    const usage = await load()
    usage.track('project_new')
    usage.setAnalyticsOptOut(true)
    await usage.initAnalytics()
    usage.track('project_new')
    expect(posthog.init).not.toHaveBeenCalled()
    usage.setAnalyticsOptOut(false)
    usage.track('export_opened')
    await vi.waitFor(() => expect(sent()).toEqual(['export_opened']))
  })

  it('opting out while the library loads reaches the library too', async () => {
    const usage = await load()
    const ready = usage.initAnalytics()
    usage.setAnalyticsOptOut(true)
    await ready
    expect(posthog.opt_out_capturing).toHaveBeenCalled()
    expect(sent()).toEqual([])
  })

  it('lifts an opt-out the library remembers from an earlier visit', async () => {
    posthog.has_opted_out_capturing.mockReturnValue(true)
    const usage = await load()
    await usage.initAnalytics()
    expect(posthog.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false })
  })

  it('Do Not Track loads and keeps nothing', async () => {
    const usage = await load('1')
    usage.track('project_new')
    await usage.initAnalytics()
    expect(posthog.init).not.toHaveBeenCalled()
  })

  it('`trackOnce` sends each value once in a visit', async () => {
    const usage = await load()
    await usage.initAnalytics()
    usage.markSettingsChanged(['bloom', 'flash'])
    usage.markSettingsChanged(['bloom'])
    expect(posthog.capture.mock.calls.map(([, props]) => props.area)).toEqual(['bloom', 'flash'])
  })
})
