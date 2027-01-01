// The head that came with the hands, as the camera of the player's view takes it.
import type { HeadTrack } from '../scene/headTrack'
import { EYES_EVERY, TICKS, type SongHands } from './songHands'

/** A player's face points nearly level and the eyes look down to the keys: the picture is taken this far below the way the face points (degrees). */
const LOOKS_DOWN = 52
const RAD = Math.PI / 180

/** null = the hands came without a head. */
export function headOf({ eyes, start, fps }: SongHands): HeadTrack | null {
  if (!eyes) return null
  const track: HeadTrack = { fps: fps / EYES_EVERY, start: start / TICKS, eye: [], forward: [], up: [] }
  const cd = Math.cos(LOOKS_DOWN * RAD), sd = Math.sin(LOOKS_DOWN * RAD)
  for (let i = 0; i < eyes.length; i += 6) {
    const turn = (eyes[i + 3] / 100) * RAD, nod = (eyes[i + 4] / 100) * RAD, tilt = (eyes[i + 5] / 100) * RAD
    const st = Math.sin(turn), ct = Math.cos(turn), sn = Math.sin(nod), cn = Math.cos(nod), sl = Math.sin(tilt), cl = Math.cos(tilt)
    const face = [st * cn, ct * cn, sn]
    // the crown of the head: up without a tilt, leant toward the right ear
    const crown = [-st * sn * cl + ct * sl, -ct * sn * cl - st * sl, cn * cl]
    track.eye.push([eyes[i] / 10, eyes[i + 1] / 10, eyes[i + 2] / 10])
    track.forward.push([0, 1, 2].map((d) => cd * face[d] - sd * crown[d]) as [number, number, number])
    track.up.push([0, 1, 2].map((d) => sd * face[d] + cd * crown[d]) as [number, number, number])
  }
  return track
}
