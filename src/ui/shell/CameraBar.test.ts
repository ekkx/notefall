import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings, useStore } from '../../store'
import { beginHold, beginZoom, chooseView, endMove, holdBy, zoomTo } from '../../scene/cameraMove'
import { CameraRow } from './CameraBar'

vi.mock('../../audio/engine', () => ({ audioEngine: { currentSongTime: () => 0 } }))
vi.mock('./takeFocus', () => ({ useTakeInProgress: () => false, useHandVideoSetupOpen: () => false }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

/** What may differ between two states of the bar: how strong something is drawn, what it says, and how far the slider's fill and knob are. Never what gives a box its size or place. */
const MAY_CHANGE = [
  / (?:aria-[a-z]+|value|disabled|data-disabled|tabindex)="[^"]*"/g,
  / ?\[&amp;:not\(\[data-hovered\]\)&gt;svg\]:opacity-\[\.66\]/g,
  /(?:width|left):[\d.]+%/g,
  // (the mark behind the icon of the camera that is on slides)
  / ?translate-x-\[54px\]/g,
]
const drawn = () => renderToStaticMarkup(createElement(CameraRow, { of: createRef<HTMLDivElement>(), open: true, play: null }))
const boxes = () => MAY_CHANGE.reduce((s, part) => s.replace(part, ''), drawn())

describe('the camera’s bar', () => {
  beforeEach(() => void useStore.setState({ settings: { ...defaultSettings } }))
  it('has the same boxes, in the same places, in every state', () => {
    const usual = boxes(), seen = new Set([drawn()])
    for (const view of ['above', 'player'] as const) {
      chooseView(view)
      expect(boxes()).toBe(usual)
      beginZoom()
      for (const at of [0, 0.3, 0.9, 1]) {
        zoomTo(at)
        expect(boxes()).toBe(usual)
        seen.add(drawn())
      }
      endMove()
      beginHold()
      holdBy(-60, -60, 700)
      expect(boxes()).toBe(usual)
      endMove()
      expect(boxes()).toBe(usual)
    }
    expect(seen.size).toBe(9)
  })
})
