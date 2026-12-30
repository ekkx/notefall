import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ look: 'photoreal', stops: 0, prepare: async () => {}, gl: null as unknown }))
vi.mock('../usage', () => ({ track: vi.fn(), trackOnce: vi.fn(), markSettingsChanged: vi.fn() }))
vi.mock('../audio/engine', () => ({ audioEngine: { beginExportPlayback: () => {}, endExportPlayback: () => {} } }))
vi.mock('./renderAudio', () => ({ renderSongAudio: async () => {} }))
vi.mock('./codec/preflight', () => ({ assertEncodersSupported: async () => {} }))
vi.mock('./codec/encoderChoice', () => ({ workingVideoConfig: async (c: unknown) => c, encoderSetting: () => 'default' }))
vi.mock('./codec/muxer', () => ({ createMuxer: async () => ({ abort: async () => {}, check: () => {}, addVideoChunk: () => {} }) }))
vi.mock('./sceneExportMode', () => ({ enterSceneExportMode: () => ({ ensureSize: () => {}, previewFrame: () => {}, restore: () => {} }) }))
vi.mock('../scene/keyboardLook', () => ({ settleKeyboardLook: () => h.prepare(), lookToDraw: () => h.look }))
vi.mock('../scene/canvasLife', () => ({ pictureStops: () => h.stops }))
vi.mock('../keyboard/modelKeys', () => ({ modelKeysSettled: async () => {} }))
vi.mock('../scene/exportBridge', () => ({ getR3FState: () => ({ gl: h.gl, advance: () => {} }), setExportFps: () => {} }))

import { contextEpoch } from '../scene/glEpoch'
import { defaultSettings } from '../store'
import { renderSongVideo } from './renderVideo'

const run = () =>
  renderSongVideo({ name: 'x', duration: 1, notes: [], pedals: [], tracks: [] }, defaultSettings, { codec: 'h264', width: 640, height: 360, fps: 30, videoBitrateKbps: 1000, audio: null })

let given = 0
beforeEach(() => {
  given = 0
  h.look = 'photoreal'
  h.prepare = async () => {}
  const gl = { domElement: new EventTarget(), getContext: () => ({ isContextLost: () => false }) }
  h.gl = gl
  contextEpoch(gl as never) // (counted from the canvas's start on, as ContextWatch does)
  // an encoder that takes frames and gives none back
  vi.stubGlobal('VideoEncoder', class { encodeQueueSize = 0; state = 'configured'; configure() {} close() {} encode() { this.encodeQueueSize = ++given } })
  vi.stubGlobal('VideoFrame', class { close() {} })
})

it('a picture that is lost and given back in a moment ends the export at once, and the encoder is not blamed', async () => {
  const made = run()
  void made.catch(() => {})
  await vi.waitFor(() => expect(given).toBe(5))
  const { domElement } = h.gl as { domElement: EventTarget }
  domElement.dispatchEvent(new Event('webglcontextlost'))
  domElement.dispatchEvent(new Event('webglcontextrestored'))
  await expect(made).rejects.toMatchObject({ reason: 'picture_lost' })
})

it('so does one that is lost while the export is prepared, and none is made in the look that took its place', async () => {
  h.prepare = async () => { h.stops++; h.look = 'standard' }
  await expect(run()).rejects.toMatchObject({ reason: 'picture_lost' })
  h.look = 'photoreal'
  h.prepare = async () => { h.look = 'standard' }
  await expect(run()).rejects.toMatchObject({ reason: 'not_supported' })
  expect(given).toBe(0)
})
