import type * as THREE from 'three'

/**
 * State of the filmed layer (`filmedLayer.tsx`), kept free of imports so the passes that feed the keys and hands can read it without a cycle.
 */
export const film = {
  /** the layer is on for this frame (decided by `FilmedBegin`) */
  active: false,
  /** the target's size, px */
  w: 2,
  h: 2,
  /** its pixel ratio relative to the css size (the canvas ratio times the shrink) */
  ratio: 1,
  /** the target was drawn this frame and the backdrop stands in for the roots: the camera pass must not run over the whole frame */
  drawn: false,
  /** a stage background (image or video) is showing this frame (set by `StageBackground`): the dark floor under the case is not painted over it */
  stageShown: false,
}

/** The size the keys' / hands' prepasses work at: the filmed target's, else the drawing buffer's. */
export function filmedSize(gl: THREE.WebGLRenderer, out: THREE.Vector2): THREE.Vector2 {
  if (film.active) return out.set(film.w, film.h)
  return gl.getDrawingBufferSize(out)
}
