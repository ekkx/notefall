import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { recorder } from '../audio/recorder'
import { useStore } from '../store'
import { useHandVideo } from '../video/handVideo'
import { drawNextEmpty } from './drawEmpty'
import { isExporting } from './previewQuality'

/**
 * A graphics driver finishes a program only when something is drawn with it, and with nothing to draw (no note in the picture yet, no particle) three skips the
 * draw. So the first note, and the first strike, stopped the picture for as long as that takes, up to half a second, while the song went on. Here those empty
 * meshes are drawn once while nothing plays, in a frame that nobody sees: an ordinary one follows in the same task.
 */

/** Not before the newest program is this old (ms): the picture it was made for comes first, and programs that come together are waited for. */
const QUIET_MS = 100

const nothingPlays = (): boolean =>
  useStore.getState().transport !== 'playing' && recorder.getState() !== 'recording' && useHandVideo.getState().editing === null && !isExporting()

/** Mount it last in the canvas. */
export function FirstDraws(): null {
  const gl = useThree((s) => s.gl)
  const get = useThree((s) => s.get)
  const done = useRef(new Set<string>())
  /** the newest program there was when all empty meshes had been drawn; the newest one seen; when it was first seen */
  const seen = useRef({ all: -1, newest: -1, at: 0, busy: false })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => void (mounted.current = false)
  }, [])

  useFrame(() => {
    const s = seen.current
    let newest = -1
    for (const p of (gl.info.programs ?? []) as unknown as { id: number }[]) if (p.id > newest) newest = p.id
    if (newest !== s.newest) Object.assign(s, { newest, at: performance.now() })
    if (s.busy || newest === s.all || !nothingPlays()) return
    s.busy = true
    const step = (): void => {
      if (!mounted.current) return
      const quiet = performance.now() - s.at
      if (!nothingPlays() || get().frameloop === 'never') return void (s.busy = false) // (a later frame begins again)
      if (quiet < QUIET_MS) return void setTimeout(step, QUIET_MS - quiet)
      const frame = () => get().advance(performance.now(), false)
      const drew = drawNextEmpty(gl, done.current, frame)
      frame()
      // one at a time, the page's turn in between
      if (drew) requestAnimationFrame(step)
      else Object.assign(s, { all: s.newest, busy: false })
    }
    requestAnimationFrame(step)
  })
  return null
}
