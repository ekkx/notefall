import { describe, expect, it } from 'vitest'
import { camAvailable, disposeFilmedMask, ensureKeyVis, filmedEnd, hasDeviceQuality, photorealLoaded, applyPhotoLook, updateFilmGrain, patchFilmGrain } from './photorealHost'
import { film } from './filmState'

describe('photoreal chunk host', () => {
  it('does nothing and loads nothing in the standard look (the chunk is never fetched by these calls)', () => {
    expect(photorealLoaded()).toBeNull()
    film.drawn = true
    filmedEnd()
    expect(film.drawn).toBe(false)
    expect(camAvailable()).toBe(false)
    expect(hasDeviceQuality()).toBe(true) // nothing to measure without the look
    // none of these may reach into the (missing) chunk
    expect(() => {
      disposeFilmedMask()
      patchFilmGrain({} as never)
      updateFilmGrain({} as never)
      ensureKeyVis({} as never, 'demand', new Float32Array(4))
      applyPhotoLook({} as never)
    }).not.toThrow()
    expect(photorealLoaded()).toBeNull()
  })
})
