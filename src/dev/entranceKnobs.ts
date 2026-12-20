// Dev panel: how the virtual hands come in and leave (curl of the fingers, durations, back-then-down). 1 = the runtime's own look.
import type GUI from 'lil-gui'
import type { Controller } from 'lil-gui'
import { ENTRANCE_DEFAULT, ENTRANCE_RANGE, entranceTune, saveEntranceTune } from '../hands/entranceTune'
import { applyEntranceTune } from '../hands/motion'
import type { EntranceTune } from '../hands/runtime/hands'

const ROWS: { key: keyof EntranceTune; label: string }[] = [
  { key: 'curlAmp', label: '指の丸め具合（標準 2.5、最大 3.5）' },
  { key: 'curlTiming', label: '指を丸める速さ（1 より大きい = 遅め）' },
  { key: 'exitDuration', label: '去るときの所要時間（倍率）' },
  { key: 'entryDuration', label: '入るときの所要時間（倍率）' },
  { key: 'backFirst', label: '先に引いて後で下がる度合い（0 = まっすぐ）' },
]

export function addEntranceKnobs(gui: GUI, addResetButton: (c: Controller, def: () => unknown, after?: () => void) => void): void {
  const f = gui.addFolder('手の出入り')
  f.close()
  const changed = () => {
    saveEntranceTune()
    applyEntranceTune()
  }
  for (const r of ROWS) addResetButton(f.add(entranceTune, r.key, ENTRANCE_RANGE[r.key][0], ENTRANCE_RANGE[r.key][1], 0.05).name(r.label).onChange(changed), () => ENTRANCE_DEFAULT[r.key], changed)
}
