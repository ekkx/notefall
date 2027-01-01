import { useEffect, useMemo } from 'react'
import { getResolvedSettings } from './automatedSettings'
import { film } from './filmState'
import { TUNE, keysU, makePlane, roomOnKeys } from './keysLight'
import { stand } from './noteSheet'
import { room } from './roomLight'
import { InTurn } from './WallAhead'
import { wallIn } from './wallMade'

/** Works out once a frame how bright the white keys are before raised notes, for all that mirrors them (`uPlane` in keysLight.ts). Mount it after `WallLight`, whose picture it reads;
 *  `turn`: as there, `needed`: as in KeysEnd.tsx, the filmed layer comes after it. */
export function KeysPlane({ needed, turn }: { needed: boolean; turn: string }) {
  const plane = useMemo(() => (needed ? makePlane() : null), [needed])
  useEffect(() => () => {
    plane?.dispose()
    keysU.uPlaneThere.value = 0
  }, [plane])
  return <InTurn key={turn} frame={({ gl }) => {
    const lit = stand.risen * wallIn('raised')
    keysU.uPlaneThere.value = plane ? lit : 0
    if (!lit || !plane) return
    // (what is added to finished surfaces goes through no tone curve any more, and so not through the camera's exposure either)
    const t = TUNE[film.active ? 'filmed' : 'plain'], seen = film.active ? 1 : room.exposure
    keysU.uGloss.value.set(t.gain * lit * seen, t.black, t.white, 0)
    roomOnKeys(getResolvedSettings(), t.caseGain * lit * seen)
    const was = gl.getRenderTarget()
    plane.draw(gl)
    gl.setRenderTarget(was)
  }} />
}
