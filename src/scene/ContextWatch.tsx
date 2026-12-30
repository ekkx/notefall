import { useEffect } from 'react'
import { useThree } from '@react-three/fiber'
import { pictureFailed } from './canvasLife'
import { contextEpoch, contextLost } from './glEpoch'

/** The browser usually gives a lost context back in a moment, and only then can a new canvas be made; after this long (ms) it is tried anyway. */
const GIVEN_BACK = 5000

/** Sees the canvas lose its context. (Fiber takes the context of a canvas that is unmounted away itself, after this has stopped listening.) */
export function ContextWatch(): null {
  const gl = useThree((s) => s.gl)
  useEffect(() => {
    const canvas = gl.domElement
    contextEpoch(gl) // (its losses are counted from here on)
    let late = 0
    const lost = () => {
      window.clearTimeout(late)
      late = window.setTimeout(pictureFailed, GIVEN_BACK)
    }
    const back = () => {
      window.clearTimeout(late)
      pictureFailed()
    }
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', back)
    if (contextLost(gl)) lost()
    return () => {
      window.clearTimeout(late)
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', back)
    }
  }, [gl])
  return null
}
