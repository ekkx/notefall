import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { recorder } from '../audio/recorder'
import { useStore } from '../store'
import { useHandVideo } from '../video/handVideo'
import { isExporting } from './previewQuality'
import { drawNextEmpty } from './unseenFrames'

/** Not before the newest program is this old (ms): the picture it was made for comes first, and programs that come together are waited for. */
const QUIET_MS = 100

export const nothingPlays = (): boolean =>
  useStore.getState().transport !== 'playing' && recorder.getState() !== 'recording' && useHandVideo.getState().editing === null && !isExporting()

/** Draws what is in the scene but still empty once, unseen, while nothing plays: else the first note, and the first strike, stop the picture
 *  (`unseenFrames.ts`). Mount it last in the canvas. */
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
