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
  /** the target's picture while it is drawn (premultiplied by coverage): a layer drawn after it, but behind the arms, takes away what they cover */
  picture: null as THREE.Texture | null,
  /** its depth, as the scene's depth holds it (window depth): for light that a hand hides (`behindHands.ts`). Without clear skin, but from straight above: that is laid over the light (`over`) */
  depth: null as THREE.Texture | null,
  /** to be called while the target is drawn, before the first clear skin (hands/meshHand.ts) */
  beforeClear: null as (() => void) | null,
  /** a stage background (image or video) is showing this frame (set by `StageBackground`): the dark floor under the case is not painted over it */
  stageShown: false,
}

/** The size the keys' / hands' prepasses work at: the filmed target's, else the drawing buffer's. */
export function filmedSize(gl: THREE.WebGLRenderer, out: THREE.Vector2): THREE.Vector2 {
  if (film.active) return out.set(film.w, film.h)
  return gl.getDrawingBufferSize(out)
}

const roots = new Set<THREE.Object3D>()
/** Marks an object (and everything under it) as filmed. Returns the undo for an effect cleanup. (Kept here, with the state, so the keys and hands register without loading the photoreal code.) */
export function registerFilmed(o: THREE.Object3D | null | undefined): () => void {
  if (!o) return () => undefined
  roots.add(o)
  return () => void roots.delete(o)
}

/** The registered roots (read by the silhouette mask of the legacy camera pass). */
export function filmedRoots(): ReadonlySet<THREE.Object3D> { return roots }
