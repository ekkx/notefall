import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ aborted: vi.fn(async () => {}) }))
vi.mock('../usage', () => ({ track: vi.fn(), markSettingsChanged: vi.fn() }))
vi.mock('../audio/engine', () => ({ audioEngine: {} }))
vi.mock('./renderAudio', () => ({ renderSongAudio: async () => {} }))
vi.mock('./codec/preflight', () => ({ assertEncodersSupported: async () => {} }))
vi.mock('./codec/muxer', () => ({ createMuxer: async () => ({ abort: mocks.aborted }) }))
vi.mock('../scene/keyboardLook', () => ({ settleKeyboardLook: async () => {}, lookToDraw: () => 'standard' }))
vi.mock('../keyboard/modelKeys', () => ({ modelKeysSettled: async () => {} }))
// (there is no scene here: an export that goes on ends at that)
vi.mock('../scene/exportBridge', () => ({ getR3FState: () => null, setExportFps: () => {} }))

import { setHandsStatus, setHandsUndrawn, trackHandsWork } from '../hands/handsStatus'
import { defaultSettings } from '../store'
import { VideoRenderAborted } from './errors'
import { renderSongVideo } from './renderVideo'

const song = { name: 'x', duration: 1, notes: [], pedals: [], tracks: [] }
const run = (withoutHands: () => Promise<boolean>, handsEnabled = true) =>
  renderSongVideo(song, { ...defaultSettings, handsEnabled }, { codec: 'h264', width: 640, height: 360, fps: 30, videoBitrateKbps: 1000, audio: null, withoutHands })
const goesOn = /not mounted/

beforeEach(() => { mocks.aborted.mockClear(); setHandsStatus({ state: 'error', why: 'too_long' }) })

describe('an export whose hands could not be made', () => {
  it('asks, and ends when the answer is no', async () => {
    const ask = vi.fn(async () => false)
    await expect(run(ask)).rejects.toBeInstanceOf(VideoRenderAborted)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mocks.aborted).toHaveBeenCalled()
  })
  it('goes on without them when the answer is yes', async () => {
    const ask = vi.fn(async () => true)
    await expect(run(ask)).rejects.toThrow(goesOn)
    expect(ask).toHaveBeenCalledTimes(1)
  })
  it('asks as well when the hands are made but their models did not load', async () => {
    setHandsStatus({ state: 'ready' })
    trackHandsWork(new Promise<void>((ok) => setTimeout(() => { setHandsUndrawn('failed'); ok() }, 20)))
    const ask = vi.fn(async () => false)
    await expect(run(ask)).rejects.toBeInstanceOf(VideoRenderAborted)
    expect(ask).toHaveBeenCalledTimes(1)
    setHandsUndrawn(null)
  })
  it('asks only once it is known, and only while hands are on', async () => {
    const ask = vi.fn(async () => true)
    await expect(run(ask, false)).rejects.toThrow(goesOn)
    setHandsStatus({ state: 'working', fraction: 0 })
    trackHandsWork(new Promise<void>((ok) => setTimeout(() => { setHandsStatus({ state: 'ready' }); ok() }, 20)))
    await expect(run(ask)).rejects.toThrow(goesOn)
    expect(ask).not.toHaveBeenCalled()
    setHandsStatus({ state: 'working', fraction: 0 })
    trackHandsWork(new Promise<void>((ok) => setTimeout(() => { setHandsStatus({ state: 'error', why: 'closed' }); ok() }, 20)))
    await expect(run(ask)).rejects.toThrow(goesOn)
    expect(ask).toHaveBeenCalledTimes(1)
  })
})
