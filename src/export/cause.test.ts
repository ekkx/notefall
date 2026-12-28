import { expect, it } from 'vitest'
import { exportCause } from './cause'
import { EncoderFailed, MuxerEmptyOutput, UserError } from './errors'

it('gives every failure a fixed code and never its message', () => {
  expect(exportCause(new UserError('AV1 is not supported here', 'video_codec'))).toBe('video_codec')
  expect(exportCause(new EncoderFailed(new DOMException('gone', 'QuotaExceededError')))).toBe('encoder')
  expect(exportCause(new DOMException('no space', 'QuotaExceededError'))).toBe('disk_full')
  expect(exportCause(new MuxerEmptyOutput())).toBe('empty_file')
  expect(exportCause(new RangeError('Array buffer allocation failed'))).toBe('memory')
  expect(exportCause(new Error('/Users/someone/song.mp4'))).toBe('other')
  expect(exportCause(null)).toBe('other')
})
