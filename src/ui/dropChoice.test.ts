import { describe, expect, it } from 'vitest'
import { dragKind, dropIntents, noteDrag, takeDropIntent } from './dropChoice'

describe('drop choice', () => {
  it('reads the kind from the MIME type', () => {
    expect(dragKind('audio/mpeg')).toBe('audio')
    expect(dragKind('audio/midi')).toBeNull()
    expect(dragKind('audio/x-midi')).toBeNull()
    expect(dragKind('video/mp4')).toBe('video')
    expect(dragKind('video/x-matroska')).toBe('video-other')
    expect(dragKind('')).toBeNull()
  })

  it('offers nothing for a file the app refuses', () => {
    for (const type of ['video/avi', 'video/x-msvideo', 'video/mpeg', 'video/x-ms-wmv', 'audio/x-ms-wma', 'audio/amr']) expect(dragKind(type)).toBeNull()
  })

  it('offers only what can be done', () => {
    expect(dropIntents('audio', true, true)).toEqual(['use', 'convert'])
    expect(dropIntents('audio', false, true)).toEqual(['convert'])
    expect(dropIntents('video', false, true)).toEqual(['use', 'convert'])
    expect(dropIntents('video-other', true, true)).toEqual(['convert'])
    expect(dropIntents('video', true, false)).toEqual(['use'])
  })

  it('takes the area under the pointer at the drop, once', () => {
    noteDrag('audio', 0.8)
    expect(takeDropIntent(true, true)).toBe('convert')
    expect(takeDropIntent(true, true)).toBeNull()
    noteDrag('video', 0.2)
    expect(takeDropIntent(false, true)).toBe('use')
  })
})
