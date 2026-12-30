import { expect, it } from 'vitest'
import { exportCause } from './cause'
import { EncoderFailed, MuxerEmptyOutput, UserError, VideoRenderAborted, inStep } from './errors'

it('gives every failure a fixed code and never its message', () => {
  expect(exportCause(new UserError('AV1 is not supported here', 'video_codec'))).toBe('video_codec')
  expect(exportCause(new EncoderFailed(new DOMException('gone', 'QuotaExceededError')))).toBe('encoder')
  expect(exportCause(new DOMException('no space', 'QuotaExceededError'))).toBe('disk_full')
  expect(exportCause(new MuxerEmptyOutput())).toBe('empty_file')
  expect(exportCause(new RangeError('Array buffer allocation failed'))).toBe('memory')
  expect(exportCause(new Error('/Users/someone/song.mp4'))).toBe('other')
  expect(exportCause(null)).toBe('other')
})

it('says in which step it happened when the error itself says nothing', () => {
  expect(exportCause(inStep('scene', new TypeError('null is not an object')))).toBe('scene')
  expect(exportCause(inStep('file_write', new DOMException('?', 'UnknownError')))).toBe('file_write')
  // what is known already stays
  expect(exportCause(inStep('file_write', new DOMException('no space', 'QuotaExceededError')))).toBe('disk_full')
  expect(exportCause(inStep('sound', new UserError('stopped', 'encoder_stalled')))).toBe('encoder_stalled')
  const cancelled = new VideoRenderAborted()
  expect(inStep('sound', cancelled)).toBe(cancelled)
})
