import { useEffect, useRef } from 'react'
import { useFrame, useThree, type RenderCallback } from '@react-three/fiber'
import { yieldToEventLoop } from '../export/async'
import { nothingPlays } from './FirstDraws'
import { lookComing } from './keyboardLook'
import { aside, makeWall, useWallAsked, wallLacks, type Wall } from './wallMade'

/**
 * Has what stands behind the keys made (wallMade.ts). `needed`: so much of it the song shows, so at once, also while it plays. Else once the user has come near it, while nothing
 * plays. `there`: so much is in the scene; `mount` puts it there.
 */
export function WallAhead({ needed, there, mount }: { needed: Wall; there: Wall; mount: (wall: Wall) => void }): null {
  const get = useThree((s) => s.get)
  const asked = useWallAsked((s) => s.asked)
  const run = useRef({ needed, busy: false, gone: false })
  run.current.needed = needed
  useEffect(() => {
    const r = run.current
    r.gone = false
    return () => void (r.gone = true)
  }, [])
  useFrame(({ frameloop }) => {
    const r = run.current
    const due = () => !r.gone && !lookComing() && (r.needed >= there || nothingPlays())
    if (r.busy || aside.on || frameloop === 'never' || !(needed || asked) || !due()) return
    if (there < asked && nothingPlays()) return mount(asked)
    if (!wallLacks()) return
    r.busy = true
    // (not in the middle of a frame)
    void yieldToEventLoop().then(() => makeWall(get, due)).finally(() => (r.busy = false))
  })
  return null
}

/** Runs `frame` once a frame, after all that was mounted before its `key`: the rest of the component it belongs to stays as it is when its turn changes. */
export function InTurn({ frame }: { frame: RenderCallback }): null {
  useFrame(frame)
  return null
}
