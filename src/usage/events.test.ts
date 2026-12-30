import { describe, expect, it } from 'vitest'
import { convertCause, durationBucket, fileType, hiddenBucket, lengthBucket, paceBucket, pinCountBucket, waitBucket } from './events'

describe('buckets', () => {
  it('put a boundary value into the upper bucket', () => {
    expect([0, 0.9, 1, 3, 10, 30, 120, 9999].map(waitBucket)).toEqual(['<1s', '<1s', '1-3s', '3-10s', '10-30s', '30s-2m', '2m+', '2m+'])
    expect([0, 1, 60, 180, 300, 600].map(lengthBucket)).toEqual(['0', '<1m', '1-3m', '3-5m', '5-10m', '10m+'])
    expect([29, 30, 120, 300].map(durationBucket)).toEqual(['<30s', '30s-2m', '2-5m', '5m+'])
    expect([0, 1, 3, 6, 16].map(pinCountBucket)).toEqual(['0', '1-2', '3-5', '6-15', '15+'])
  })

  it('tell an export that stands still from a slow one, and a hidden page from a glance away', () => {
    expect([0, 5, 20, 90, 100, 300].map((made) => paceBucket(made, 100))).toEqual(['none', '<0.1x', '0.1-0.3x', '0.3-1x', '1-3x', '3x+'])
    expect(paceBucket(1, 0)).toBe('none')
    expect([0, 0.01, 0.1, 0.5, 1, NaN].map(hiddenBucket)).toEqual(['never', 'never', 'partly', 'mostly', 'mostly', 'never'])
  })

  it('a length that is no number says nothing', () => {
    expect(lengthBucket(NaN)).toBe('0')
  })
})

describe('closed codes', () => {
  it('a cause that is not on the list is `other`, never the text itself', () => {
    expect(convertCause('no-notes')).toBe('no-notes')
    expect(convertCause('My song.mp3 could not be read')).toBe('other')
    expect(convertCause(20)).toBe('other')
    expect(convertCause(undefined)).toBe('other')
  })

  it('a file is told by its extension only', () => {
    expect(fileType('Nocturne.MusicXML')).toBe('score')
    expect(fileType('score.pdf')).toBe('pdf')
    expect(fileType('piano.sfz')).toBe('soundfont')
    expect(fileType('pdf')).toBe('other')
    expect(fileType('secret.name')).toBe('other')
  })
})
