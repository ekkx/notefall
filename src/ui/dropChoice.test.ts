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
    expect(dropIntents('audio', true)).toEqual(['use', 'convert'])
    expect(dropIntents('audio', false)).toEqual(['use'])
    expect(dropIntents('video', true)).toEqual(['use', 'sound', 'convert'])
    expect(dropIntents('video-other', true)).toEqual(['sound', 'convert'])
    expect(dropIntents('video', false)).toEqual(['use', 'sound'])
  })

  it('takes the area under the pointer at the drop, once', () => {
    noteDrag('audio', 0.8)
    expect(takeDropIntent(true)).toBe('convert')
    expect(takeDropIntent(true)).toBeNull()
    noteDrag('audio', 0.2)
    expect(takeDropIntent(true)).toBe('use')
    noteDrag('video', 0.5)
    expect(takeDropIntent(true)).toBe('sound')
  })
})
