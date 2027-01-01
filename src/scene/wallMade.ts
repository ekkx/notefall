// What stands behind the keys needs programs of its own. Before a camera that looks across them: the board with the felt up to the hit line (KeysEnd.tsx). With raised notes: the wall's light
// and its small picture (WallLight.tsx), the board over the line and its mirror (fallboard.ts), in the standard look the white keys' light (KeysPlane.tsx). Drawn before they are finished they stop the page,
// on Windows for long: each part is drawn from the moment it is made (`unseenFrames.ts`), and until then the picture goes on without it. Who has them made, and when: WallAhead.tsx,
// Hands.tsx for what goes with hands.
import type { RootState } from '@react-three/fiber'
import { create } from 'zustand'
import { clockEpoch, now } from '../audio/clock'
import { rehearsal } from '../hands/warmHands'
import { useStore } from '../store'
import { getR3FState } from './exportBridge'
import { requestFrames } from './frameDemand'
import { contextLost } from './glEpoch'
import { isExporting } from './previewQuality'
import { drawAhead } from './unseenFrames'

/** This frame is drawn as the player sees it, the notes at `deg`, whatever the settings say (`CameraSync`): nobody sees it. */
export const aside = { on: false, deg: 0 }

/** How much of it there is: nothing, the board with the felt behind the keys, what raised notes bring besides, and the mirror in the board. */
export const WALL = { none: 0, edge: 1, raised: 2, mirror: 3 } as const
export type Wall = (typeof WALL)[keyof typeof WALL]
/** Did the user come near what needs the wall, and how much of it? It is made then, before it is asked for; who never does pays nothing for it. */
export const useWallAsked = create<{ asked: Wall }>(() => ({ asked: WALL.none }))
export function askForWall(asked: Wall): void {
  if (useWallAsked.getState().asked >= asked) return
  useWallAsked.setState({ asked })
  requestFrames()
}

/** Can the hands be drawn already (Hands.tsx)? What is drawn over them waits for that, the wall itself does not: their programs take the longest. */
export const hands = { made: false }
const lacking = new Set<object>()
const ofHands = new WeakSet<object>()
const made = new WeakSet<object>()
type Side = { part: object | null; since: { at: number; epoch: number } | null }
/** The two that come in softly: the edge, and the light of raised notes. */
const comes: Record<'edge' | 'raised', Side> = { edge: { part: null, since: null }, raised: { part: null, since: null } }

/** `part` is drawn once it is made (`isMade`): the edge or the raised notes' light, with which each is there (`wallIn`), the mirror, or what goes over a hand; all but the edge
 *  is made with the notes upright. The returned call takes it off the list. */
export function needsMaking(part: object, is: 'edge' | 'raised' | 'mirror' | 'hand'): () => void {
  lacking.add(part)
  if (is === 'hand') ofHands.add(part)
  if (is === 'edge' || is === 'raised') comes[is] = { part, since: null }
  return () => {
    lacking.delete(part)
    made.delete(part)
    for (const c of Object.values(comes)) if (c.part === part) c.part = c.since = null
  }
}
export const isMade = (part: object): boolean => aside.on || made.has(part)
/** What can be made now. */
const next = (): object[] => [...lacking].filter((p) => hands.made || !ofHands.has(p))
export const wallLacks = (): boolean => next().length > 0

/** Where it is seen already when it is made, it comes in over this time (s). */
const COME = 0.5
/** How far the edge is there, or the light of raised notes, 0 to 1. In an export, which waits for it, from the first frame on. */
export function wallIn(of: 'edge' | 'raised' = 'edge'): number {
  if (aside.on) return 1
  const { since } = comes[of]
  if (!since) return 0
  const u = since.epoch === clockEpoch() ? Math.min(1, Math.max(0, (now() - since.at) / COME)) : 1
  return u * u * (3 - 2 * u)
}

const unseen = (deg: number, of: typeof rehearsal.of) => (frame: () => void): void => {
  Object.assign(aside, { on: true, deg })
  rehearsal.of = of
  try {
    frame()
  } finally {
    aside.on = false
    rehearsal.of = null
  }
}

let making: Promise<void> | null = null
/** Makes what is still lacking. Stopped (`alive`), it stays lacking; what the driver cannot make is given up. */
export async function makeWall(get: () => RootState, alive: () => boolean): Promise<void> {
  while (making) await making
  const parts = next()
  if (!parts.length || !alive()) return
  making = (async () => {
    const blurred = useStore.getState().settings.handsMotionBlur
    // (what goes with raised notes is drawn with nothing else)
    const deg = parts.some((p) => p !== comes.edge.part) ? 90 : 0
    const ways = !hands.made ? [unseen(deg, null)] : blurred ? [unseen(deg, 'plain'), unseen(deg, 'blurred')] : [unseen(deg, 'plain')]
    const why = await drawAhead(get, alive, ways).catch(String)
    if (!alive() || isExporting() || contextLost(get().gl)) return
    if (why) console.warn(`what stands behind the keys is left out: it could not be made. ${why}`)
    for (const p of parts) if (lacking.delete(p) && !why) made.add(p)
    for (const c of Object.values(comes)) if (c.part && made.has(c.part)) c.since ??= { at: now(), epoch: clockEpoch() }
    requestFrames()
  })().finally(() => (making = null))
  return making
}

/** Resolves when nothing that is in the scene is lacking any more: an export draws its first frame after it. */
export async function wallSettled(): Promise<void> {
  const state = getR3FState()
  if (state) await makeWall(() => getR3FState() ?? state, () => true)
}
