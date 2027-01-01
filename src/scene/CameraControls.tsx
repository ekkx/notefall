import { useEffect } from 'react'
import { useThree } from '@react-three/fiber'
import { beginHold, beginMove, beginZoom, cameraKind, endMove, holdBy, shiftBy, zoomBy } from './cameraMove'
import { useCameraBar } from '../ui/shell/cameraWay'
import { useHandVideo } from '../video/handVideo'

// The pointer and the wheel on the camera.

const LINE_PX = 16
const PAGE_PX = 800
const pixels = (e: WheelEvent) => e.deltaY * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1)
/** The wheel has no end: the move is over this long after its last turn. */
const WHEEL_IDLE_MS = 200
/** A pinch and Ctrl + wheel are one event to a page: strong enough for the small steps of a pinch, each step held down for the large ones of a wheel. */
const PINCH = 0.011
const PINCH_STEP = 14
/** With Cmd it is the wheel, or two fingers that scroll: as far as they go. */
const SCROLL = 0.0015
/** What a trackpad still sends after the fingers are gone, or the key, is not for the song's time after a drag or a zoom: so long, and as long as it goes on without a break. */
const AFTER_DRAG_MS = 120
const AFTER_ZOOM_MS = 200

export function CameraControls() {
  const gl = useThree((s) => s.gl)
  useEffect(() => grab(gl.domElement), [gl])
  return null
}

/**
 * Ctrl / Cmd + wheel and the pinch of a trackpad (Safari sends that as the same event, from the first version on that can draw the scene) zoom on the picture and on the bars beside it,
 * where the browser would zoom the page. The wheel alone goes through the song (Viewport.tsx). It listens on the window in the capture phase: nothing else gets what is taken here.
 */
function zoomWheel(el: HTMLElement, held: () => boolean) {
  let timer: number | null = null
  let quietUntil = 0
  const end = () => {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
    endMove()
  }
  const hush = (ms: number) => void (quietUntil = Math.max(quietUntil, performance.now() + ms))
  const hushed = () => performance.now() < quietUntil
  const onWheel = (e: WheelEvent) => {
    if (!(e.target as Node).contains(el) || useHandVideo.getState().editing !== null) return
    const zooms = e.ctrlKey || e.metaKey
    if (!zooms && !held() && !hushed()) return
    e.preventDefault()
    e.stopPropagation()
    if (!zooms) return hush(AFTER_DRAG_MS)
    const dy = pixels(e)
    if (held() || dy === 0) return
    hush(AFTER_ZOOM_MS)
    if (timer === null) beginZoom()
    else clearTimeout(timer)
    timer = window.setTimeout(end, WHEEL_IDLE_MS)
    zoomBy(Math.exp(e.ctrlKey ? Math.max(-PINCH_STEP, Math.min(PINCH_STEP, dy)) * PINCH : dy * SCROLL))
  }
  window.addEventListener('wheel', onWheel, { capture: true, passive: false })
  return {
    end,
    hush,
    hushed,
    off: () => {
      window.removeEventListener('wheel', onWheel, { capture: true })
      end()
    },
  }
}

// ---- the picture is held and turned ------------------------------------------------------------------------------

const DRAG_PX = 4
/** A finger hardly comes down without a move: with less, the first of two would already turn the camera. */
const TOUCH_PX = 10

/**
 * While the bar is open every press on the picture is the camera's; else those with Alt / Option. It listens on the window in the capture phase and lets nothing
 * through to the notes and keys. A press with Alt that never moves is handed on at its release: a click with Alt splits a note. Two fingers zoom,
 * and shift what they hold. In the player's view the hand turns the look and the camera stays on the head: there is nothing to shift.
 */
export function grab(el: HTMLElement): () => void {
  const wheel = zoomWheel(el, () => drag !== null)
  let drag: { id: number; alt: boolean; shift: boolean; x: number; y: number; moved: boolean; down: PointerEvent } | null = null
  let second: { id: number; x: number; y: number } | null = null
  let handed = false
  let altDown = false
  let altUsed = false
  let over = false

  const mark = () => {
    const on = drag?.moved ? 'grabbing' : over && (useCameraBar.getState().open || altDown) ? 'grab' : null
    if (on) el.dataset.camera = on
    else delete el.dataset.camera
  }
  const mine = (e: Event) => e.target === el && !handed && useHandVideo.getState().editing === null
  const swallow = (e: Event) => {
    e.stopPropagation()
    if (e.type !== 'pointermove') e.preventDefault()
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!mine(e)) return
    const { open } = useCameraBar.getState()
    if (drag) {
      swallow(e)
      if (e.pointerType !== 'touch' || drag.down.pointerType !== 'touch' || drag.alt || second) return
      second = { id: e.pointerId, x: e.clientX, y: e.clientY }
      hold(e.pointerId)
      begin(drag, beginZoom)
      return
    }
    if (!open && !(e.altKey && e.button === 0 && !e.ctrlKey && !e.metaKey)) return
    swallow(e)
    if (e.button !== 0) return
    wheel.end()
    drag = { id: e.pointerId, alt: !open, shift: open && e.shiftKey, x: e.clientX, y: e.clientY, moved: false, down: e }
    hold(e.pointerId)
  }
  const hold = (id: number) => {
    try {
      el.setPointerCapture(id)
    } catch {
      /* the pointer is captured elsewhere */
    }
  }
  const begin = (d: NonNullable<typeof drag>, how: () => void) => {
    if (d.moved) return
    d.moved = true
    altUsed = d.alt
    how()
    mark()
  }
  const onPointerMove = (e: PointerEvent) => {
    if (e.isTrusted) {
      over = e.target === el
      if (!drag) altDown = e.altKey
    }
    if (!drag) {
      mark()
      // (no note or key lights up under the hand)
      if (mine(e) && useCameraBar.getState().open) swallow(e)
      return
    }
    swallow(e)
    const finger = e.pointerId === drag.id ? drag : e.pointerId === second?.id ? second : null
    if (!finger) return
    if (second) {
      const apart = () => Math.max(1, Math.hypot(drag!.x - second!.x, drag!.y - second!.y)), was = apart()
      const dx = e.clientX - finger.x, dy = e.clientY - finger.y
      finger.x = e.clientX
      finger.y = e.clientY
      zoomBy(was / apart())
      return shiftBy(dx / 2, dy / 2, el.clientHeight)
    }
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < (drag.down.pointerType === 'touch' ? TOUCH_PX : DRAG_PX)) return
    const shifts = drag.shift && cameraKind() === 'free'
    begin(drag, shifts ? beginMove : beginHold)
    drag.x = e.clientX
    drag.y = e.clientY
    if (shifts) shiftBy(dx, dy, el.clientHeight)
    else holdBy(dx, dy, el.clientHeight)
  }
  const stop = () => {
    if (!drag) return null
    const was = drag
    drag = second = null
    if (el.hasPointerCapture?.(was.id)) el.releasePointerCapture(was.id)
    if (was.moved) {
      wheel.hush(AFTER_DRAG_MS)
      endMove(!was.shift)
    }
    mark()
    return was
  }
  const onPointerUp = (e: PointerEvent) => {
    if (handed) return
    if (!drag) {
      if (mine(e) && useCameraBar.getState().open) swallow(e)
      return
    }
    swallow(e)
    if (second && (e.pointerId === second.id || e.pointerId === drag.id)) {
      // (the finger that stays goes on alone; after a zoom of the player's lens it moves nothing)
      if (e.pointerId === drag.id) Object.assign(drag, second)
      second = null
      return
    }
    if (e.pointerId !== drag.id) return
    const was = stop()!
    if (was.moved || !was.alt) return
    handed = true
    for (const type of ['pointerdown', 'pointerup'] as const) el.dispatchEvent(new PointerEvent(type, was.down))
    handed = false
  }
  const onClick = (e: MouseEvent) => {
    if (mine(e) && (useCameraBar.getState().open || wheel.hushed())) swallow(e)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Alt') return
    altDown = e.type === 'keydown'
    // (on Windows an Alt that goes up opens the browser's menu)
    if (!altDown && altUsed) e.preventDefault()
    if (!altDown) altUsed = false
    mark()
  }
  const onBlur = () => {
    altDown = false
    stop()
    mark()
  }

  const at = { capture: true } as const
  const offCard = useCameraBar.subscribe(mark)
  window.addEventListener('pointerdown', onPointerDown, at)
  window.addEventListener('pointermove', onPointerMove, at)
  window.addEventListener('pointerup', onPointerUp, at)
  window.addEventListener('pointercancel', stop, at)
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu'] as const) window.addEventListener(type, onClick, at)
  window.addEventListener('keydown', onKey, at)
  window.addEventListener('keyup', onKey, at)
  window.addEventListener('blur', onBlur)
  return () => {
    offCard()
    window.removeEventListener('pointerdown', onPointerDown, at)
    window.removeEventListener('pointermove', onPointerMove, at)
    window.removeEventListener('pointerup', onPointerUp, at)
    window.removeEventListener('pointercancel', stop, at)
    for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu'] as const) window.removeEventListener(type, onClick, at)
    window.removeEventListener('keydown', onKey, at)
    window.removeEventListener('keyup', onKey, at)
    window.removeEventListener('blur', onBlur)
    wheel.off()
    stop()
    delete el.dataset.camera
  }
}
