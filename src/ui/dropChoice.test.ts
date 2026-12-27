import { describe, expect, it } from 'vitest'
import { TILE, areaAt, dragKind, dropIntents, noteDrag, takeDropIntent } from './dropChoice'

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
    noteDrag('audio', 1150, 1440)
    expect(takeDropIntent(true)).toBe('convert')
    expect(takeDropIntent(true)).toBeNull()
    noteDrag('audio', 290, 1440)
    expect(takeDropIntent(true)).toBe('use')
    noteDrag('video', 720, 1440)
    expect(takeDropIntent(true)).toBe('sound')
  })

  it('gives the pointer to the nearest tile', () => {
    for (const width of [1024, 1440]) {
      for (const count of [2, 3]) {
        const left = (width - (count * TILE.width + (count - 1) * TILE.gap)) / 2
        for (let i = 0; i < count; i++) {
          const tile = left + i * (TILE.width + TILE.gap)
          for (const x of [tile + 1, tile + TILE.width / 2, tile + TILE.width - 1]) expect(areaAt(x, count, width)).toBe(i)
          if (i === 0) continue
          const border = tile - TILE.gap / 2
          expect(areaAt(border - 1, count, width)).toBe(i - 1)
          expect(areaAt(border + 1, count, width)).toBe(i)
        }
        expect(areaAt(0, count, width)).toBe(0)
        expect(areaAt(width - 1, count, width)).toBe(count - 1)
      }
    }
  })
})
