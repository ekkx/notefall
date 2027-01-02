// The camera's bar: while the camera is moved, the transport pill holds this instead of its own row, and the picture itself is held and turned (scene/CameraControls.tsx).
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Button as AriaButton, Slider, SliderTrack } from 'react-aria-components'
import clsx from 'clsx'
import { useStore } from '../../store'
import { useHandVideo } from '../../video/handVideo'
import { askForWall, WALL } from '../../scene/wallMade'
import { beginHold, beginZoom, cameraIsUsual, cameraKind, endMove, goTo, pressZoom, stepBy, toUsual, usualZoom, zoomed, zoomTo, type Kind } from '../../scene/cameraMove'
import { CONTROL_STATES, Icon, IconButton, KnobThumb, Tooltip } from '../kit'
import { useSliderTrackGestures } from '../controls'
import { useCameraBar } from './cameraWay'
import { useIdle } from './idle'
import { isTextEntry } from './idleHolds'
import { useHandVideoSetupOpen, useTakeInProgress } from './takeFocus'

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }
/** Keys on the slider: so far of the way (0..1), and from one end to the other. */
const NUDGES: Record<string, number> = { ArrowLeft: -0.04, ArrowDown: -0.04, ArrowRight: 0.04, ArrowUp: 0.04, PageDown: -0.15, PageUp: 0.15, Home: -1, End: 1 }

/** The two rows of the pill give way to each other: what comes can take the focus at once, what goes keeps it until it is gone. */
export const rowFade = (shown: boolean): string => (shown ? 'opacity 180ms ease 70ms' : 'opacity 90ms ease, visibility 0s 90ms')

/** Opened with the keyboard, the focus goes along; closed with it, it comes back. */
let byKeyboard = false

export function CameraButton() {
  const { t } = useTranslation('common')
  const ref = useRef<HTMLButtonElement>(null)
  const open = useCameraBar((s) => s.open)
  const was = useRef(open)
  useEffect(() => {
    if (was.current && !open && byKeyboard) ref.current?.focus({ preventScroll: true })
    was.current = open
  }, [open])
  return (
    <IconButton
      ref={ref}
      label={t('camera.button')}
      aria-expanded={open}
      onHoverStart={() => askForWall(WALL.edge)}
      onPress={(e) => {
        byKeyboard = e.pointerType === 'keyboard' || e.pointerType === 'virtual'
        useCameraBar.getState().setOpen(true)
      }}
    >
      <Icon.CameraIcon />
    </IconButton>
  )
}

/** The row of the bar. `play`: the pill's own button, which stays. */
export function CameraRow({ of, open, play }: { of: RefObject<HTMLDivElement>; open: boolean; play: ReactNode }) {
  const { t } = useTranslation('common')
  const setOpen = useCameraBar((s) => s.setOpen)
  const kind = useStore(() => cameraKind())
  const usual = useStore(() => cameraIsUsual())
  // (both hooks in every render: with `||` between the calls React lost count of them when a take began, and the app went down)
  const take = useTakeInProgress()
  const setup = useHandVideoSetupOpen()
  const aside = take || setup
  // a hand video was filmed from above: there are no other eyes to see it with
  const filmed = useHandVideo((s) => s.element !== null)
  const enabled = useStore((s) => s.settings.handVideoEnabled)

  useEffect(() => {
    if (aside) setOpen(false)
  }, [aside, setOpen])
  useEffect(() => {
    useIdle.getState().hold('camera', open)
    if (!open) return
    askForWall(WALL.edge)
    if (byKeyboard) of.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true })
    byKeyboard = false
    return () => useIdle.getState().hold('camera', false)
  }, [open, of])
  useKeys(open, of)

  return (
    <div
      ref={of}
      role="group"
      aria-label={t('camera.button')}
      style={{ transition: rowFade(open) }}
      // (in the pill's middle at every width of it)
      className={clsx('absolute inset-y-0 left-0 right-0 mx-auto flex w-max items-center pl-2.5 pr-2', !open && 'invisible opacity-0')}
    >
      {play}
      {!(filmed && enabled) && <Pair kind={kind} />}
      <Zoom />
      <IconButton label={t('camera.reset')} isDisabled={usual} onPress={toUsual} className="ml-2">
        <Icon.ResetIcon />
      </IconButton>
      <IconButton
        label={t('camera.done')}
        onPress={(e) => {
          byKeyboard = e.pointerType === 'keyboard' || e.pointerType === 'virtual'
          setOpen(false)
        }}
        className="ml-1 !bg-ink !text-on-ink data-[hovered]:brightness-[1.06] data-[pressed]:brightness-95"
      >
        <Icon.CheckIcon />
      </IconButton>
    </div>
  )
}

/** The two cameras, side by side as every choice of two in the app. Buttons and no radios: the arrow keys turn the camera. */
function Pair({ kind }: { kind: Kind }) {
  const { t } = useTranslation('common')
  const cameras: [Kind, string, ReactNode][] = [
    ['free', t('camera.free'), <Icon.FreeCameraIcon key="free" />],
    ['player', t('camera.player'), <Icon.PlayerViewIcon key="player" />],
  ]
  return (
    <div className="relative ml-2.5 mr-3.5 flex flex-none gap-0.5 rounded-[13px] bg-fill-field p-[3px]">
      <span
        aria-hidden
        className={clsx(
          'absolute left-[3px] top-[3px] h-[34px] w-[52px] rounded-tab bg-fill-selected shadow-[inset_0_0_0_1px_var(--glass-edge)] transition-transform duration-200 ease-[var(--ease-out)] motion-reduce:transition-none',
          kind === 'player' && 'translate-x-[54px]',
        )}
      />
      {cameras.map(([k, name, icon]) => (
        <Tooltip key={k} label={name}>
          <AriaButton
            aria-label={name}
            aria-pressed={k === kind}
            onPress={() => goTo(k)}
            className={clsx(
              'nf-press relative grid h-[34px] w-[52px] flex-none cursor-pointer place-items-center rounded-tab text-ink [&>svg]:h-6 [&>svg]:w-9 [&>svg]:transition-opacity',
              CONTROL_STATES,
              // (dimmed as a whole: in a color one can see through, its lines would show where they cross)
              k !== kind && '[&:not([data-hovered])>svg]:opacity-[.66]',
            )}
          >
            {icon}
          </AriaButton>
        </Tooltip>
      ))}
    </div>
  )
}

/** The same for both cameras. A fine mark where it usually stands, and there it catches. Back there as on every slider: Cmd / Ctrl + click, and its menu (in percent). */
function Zoom() {
  const { t } = useTranslation('common')
  const at = useStore(() => Math.round(zoomed() * 1000) / 1000)
  const usual = useStore(() => usualZoom())
  const { ref, menuNode } = useSliderTrackGestures({
    value: at * 100,
    min: 0,
    max: 100,
    step: 1,
    defaultValue: usual * 100,
    format: (v) => `${Math.round(v)}%`,
    onChange: (v) => {
      beginZoom()
      zoomTo(v / 100)
      endMove()
    },
  })
  return (
    <div className="flex flex-none items-center gap-1.5">
      <IconButton size="sm" label={t('camera.zoomOut')} excludeFromTabOrder onPress={() => pressZoom(-1)}>
        <Icon.MinusIcon />
      </IconButton>
      <Slider
        aria-label={t('camera.zoom')}
        value={at}
        minValue={0}
        maxValue={1}
        step={0.001}
        formatOptions={{ style: 'percent' }}
        onChange={(v) => {
          beginZoom()
          zoomTo(v)
        }}
        onChangeEnd={() => endMove()}
        className="w-[136px]"
      >
        <SliderTrack ref={ref} data-camera-zoom className="relative h-7 w-full cursor-pointer">
          {({ state }) => (
            <>
              <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-[2px] bg-fill-track" />
              <div className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-[2px] bg-ink" style={{ width: `${state.getThumbPercent(0) * 100}%` }} />
              <div className="absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-[1px] bg-ink-faint" style={{ left: `${usual * 100}%` }} />
              <KnobThumb small />
            </>
          )}
        </SliderTrack>
      </Slider>
      <IconButton size="sm" label={t('camera.zoomIn')} excludeFromTabOrder onPress={() => pressZoom(1)}>
        <Icon.PlusIcon />
      </IconButton>
      {menuNode}
    </div>
  )
}

/** Esc closes the bar, the arrows turn the camera or, on the slider, move that: not where a field, a slider elsewhere, a menu or a dialog has them. One press held is one move. */
function useKeys(open: boolean, of: RefObject<HTMLDivElement>): void {
  useEffect(() => {
    if (!open) return
    let held = false
    const elsewhere = () => isTextEntry(document.activeElement) || !!document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]')
    const done = () => {
      if (held) endMove()
      held = false
    }
    const onDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || elsewhere()) return
      const at = document.activeElement, slider = at?.closest('input, [role="slider"], [role="radiogroup"]')
      const nudge = of.current?.contains(at) && slider ? NUDGES[e.key] : undefined, step = slider ? undefined : ARROWS[e.key]
      if (e.key !== 'Escape' && !nudge && !step) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        done()
        byKeyboard = !!of.current?.contains(at)
        return useCameraBar.getState().setOpen(false)
      }
      if (!held) (nudge ? beginZoom : beginHold)()
      held = true
      if (nudge) zoomTo(Math.min(1, Math.max(0, zoomed() + nudge)))
      else stepBy(...step!)
    }
    const onUp = (e: KeyboardEvent) => (NUDGES[e.key] || ARROWS[e.key]) && done()
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('blur', done)
    return () => {
      done()
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('blur', done)
    }
  }, [open, of])
}

const TURN_MS = 280
/**
 * The pill takes the width of the row it holds. The row that goes keeps its own width and is cut off by the pill meanwhile: with `clip`, never `hidden`, which would be a
 * box that scrolls when something in it takes the focus.
 */
export function useTurningPill(open: boolean) {
  const pill = useRef<HTMLDivElement>(null), main = useRef<HTMLDivElement>(null), camera = useRef<HTMLDivElement>(null)
  const was = useRef(false), turning = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    if (open === was.current) return
    was.current = open
    const p = pill.current!, m = main.current!, from = p.getBoundingClientRect().width
    turning.current?.cancel()
    if (open) {
      if (!m.style.width) m.style.width = `${m.offsetWidth}px`
      p.style.width = `${camera.current!.offsetWidth + 2}px`
    } else m.style.width = p.style.width = ''
    p.style.overflow = 'clip'
    const to = p.getBoundingClientRect().width
    if (!open) m.style.width = `${m.offsetWidth}px`
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const a = (turning.current = p.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: calm ? 0 : TURN_MS, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }))
    a.onfinish = () => {
      turning.current = null
      p.style.overflow = ''
      if (!open) m.style.width = ''
    }
  }, [open])
  // (a hand video that comes or goes takes the two cameras with it)
  useEffect(() => {
    if (!open) return
    const sized = new ResizeObserver(() => void (pill.current!.style.width = `${camera.current!.offsetWidth + 2}px`))
    sized.observe(camera.current!)
    return () => sized.disconnect()
  }, [open])
  return { pill, main, camera }
}
