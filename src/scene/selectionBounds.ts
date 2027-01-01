import * as THREE from 'three'
import { audioEngine } from '../audio/engine'
import { buildSpeedMap } from '../midi/speedMap'
import { noteVisualBounds, noteZ } from '../notes/positions'
import { useStore } from '../store'
import { getR3FState } from './exportBridge'
import { sheetCamera } from './noteSheet'
import { getResolvedSettings } from './automatedSettings'
import { noteById } from '../midi/noteHands'
import { NOTE_HIT_Y } from '../keyboard/layout'
import type { NoteEvent } from '../midi/types'

// Called every frame while the selection card is up: build the speed map only when it changes.
let speedMapKey: unknown = null
let speedMapValue: ReturnType<typeof buildSpeedMap> | null = null
function speedMapFor(points: Parameters<typeof buildSpeedMap>[0]) {
  if (points !== speedMapKey || !speedMapValue) {
    speedMapKey = points
    speedMapValue = buildSpeedMap(points)
  }
  return speedMapValue
}

export type ScreenRect = { left: number; top: number; right: number; bottom: number }

/** Projects notes as drawn this frame to client-space rectangles, or null when the canvas isn't up. */
function noteProjector(): ((n: NoteEvent) => ScreenRect | null) | null {
  const r3f = getR3FState()
  if (!r3f) return null
  // The geometry as drawn this frame (keyframes can animate fall time, width, keyboard position).
  const settings = getResolvedSettings()
  const canvas = r3f.gl.domElement.getBoundingClientRect()
  if (canvas.width === 0 || canvas.height === 0) return null
  const ctx = { speedMap: speedMapFor(settings.midiSpeedAutomation), midiOffset: settings.midiOffsetSec }
  const tl = audioEngine.currentSongTime()
  r3f.camera.updateMatrixWorld()
  const cam = sheetCamera(r3f.camera)
  const vec = new THREE.Vector3()
  return (n) => {
    const b = noteVisualBounds(n, tl, settings, ctx)
    if (!b) return null
    const out: ScreenRect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
    // Notes crossing the hit line are clipped there.
    for (const x of [b.xMin, b.xMax]) {
      for (const y of [Math.max(b.yMin, NOTE_HIT_Y), b.yMax]) {
        vec.set(x, y, noteZ()).project(cam)
        const sx = canvas.left + ((vec.x + 1) / 2) * canvas.width
        const sy = canvas.top + ((1 - vec.y) / 2) * canvas.height
        if (sx < out.left) out.left = sx
        if (sx > out.right) out.right = sx
        if (sy < out.top) out.top = sy
        if (sy > out.bottom) out.bottom = sy
      }
    }
    return out
  }
}

/**
 * Client-space bounding box of the given notes' on-screen rectangles, projected with the live R3F camera (lens
 * shift included), or null when none of them is visible. Cheap enough to call every frame.
 */
export function notesScreenRect(ids: Iterable<number>): ScreenRect | null {
  const { song } = useStore.getState()
  const project = song && noteProjector()
  if (!project) return null
  const out: ScreenRect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const id of ids) {
    const n = noteById(song, id)
    const r = n && project(n)
    if (!r) continue
    out.left = Math.min(out.left, r.left)
    out.right = Math.max(out.right, r.right)
    out.top = Math.min(out.top, r.top)
    out.bottom = Math.max(out.bottom, r.bottom)
  }
  return out.left === Infinity ? null : out
}

/** `notesScreenRect` of the selection, for the selection card. */
export function selectionScreenRect(): ScreenRect | null {
  const { selection } = useStore.getState()
  return selection.size === 0 ? null : notesScreenRect(selection)
}

/** Every note drawn above the hit line this frame with its client-space rectangle (not cheap: walks the song). */
export function visibleNoteRects(): { id: number; rect: ScreenRect }[] {
  const { song } = useStore.getState()
  const project = song && noteProjector()
  if (!project) return []
  const out: { id: number; rect: ScreenRect }[] = []
  for (const n of song.notes) {
    const rect = project(n)
    if (rect) out.push({ id: n.id, rect })
  }
  return out
}

/** The notes whose rectangle on the screen touches `r`. */
export function notesTouching(r: ScreenRect): Set<number> {
  return new Set(visibleNoteRects().filter(({ rect: n }) => n.left <= r.right && n.right >= r.left && n.top <= r.bottom && n.bottom >= r.top).map((n) => n.id))
}
