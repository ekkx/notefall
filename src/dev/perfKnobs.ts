// Dev panel: "Performance knobs" for the live preview of the photoreal prototype (`?real=1`). Every row can go lower (faster, coarser) and higher
// (slower, finer) than today's value; the arrow button puts it back. Values are saved in localStorage (`nf:dev:perfKnobs`, only the ones that differ);
// the defaults are today's values, so nothing changes until a knob is moved. An export keeps its own settings (see src/scene/perfKnobs.ts).
import type GUI from 'lil-gui'
import type { Controller } from 'lil-gui'
import { knobs, KNOB_DEFAULTS, saveKnobs, SHADOW_QUALITY, type PerfKnobs } from '../scene/perfKnobs'
import { perf } from '../scene/perfFlags'

type Row = { key: keyof PerfKnobs; label: string; min: number; max: number; step: number }

const ROWS: Row[] = [
  { key: 'skinRays', label: 'Hand shadow rays', min: 1, max: 9, step: 1 },
  { key: 'skinMarchTaps', label: 'Hand shadow steps per ray', min: 4, max: 40, step: 1 },
  { key: 'skinChordTaps', label: 'Light through thin skin: steps', min: 2, max: 24, step: 1 },
  { key: 'skinBounceTaps', label: 'Key-top bounce shadow on hands: steps', min: 2, max: 16, step: 1 },
  { key: 'sssDiv', label: 'Hand lighting size (1 = full, 2 = half, 4 = quarter)', min: 1, max: 4, step: 0.5 },
  { key: 'ringR', label: 'Hand outline repair: width (0 = none)', min: 0, max: 2, step: 1 },
  { key: 'handSlots', label: 'Lit keys that light the hands (max)', min: 0, max: 88, step: 1 },
  { key: 'keySlots', label: 'Lit keys that light the keys (max)', min: 0, max: 88, step: 1 },
  { key: 'keyReach', label: 'Reach of a lit key\u2019s light (world units)', min: 0.6, max: 4, step: 0.1 },
  { key: 'aoScale', label: 'Contact shade size (share of the picture)', min: 0.25, max: 1, step: 0.05 },
  { key: 'aoSamples', label: 'Contact shade samples', min: 4, max: 32, step: 1 },
  { key: 'shadowScale', label: 'Hand shadow map size (share of today)', min: 0.35, max: 1.5, step: 0.05 },
  { key: 'pcssSearch', label: 'Hand shadow softness search taps', min: 4, max: 48, step: 1 },
  { key: 'skinGate', label: 'Hand shadow: skip a key whose light is below', min: 0.0004, max: 0.01, step: 0.0002 },
  { key: 'pcssFilter', label: 'Hand shadow edge taps', min: 8, max: 64, step: 1 },
]

export function addPerfKnobs(gui: GUI, addResetButton: (c: Controller, def: () => unknown, after?: () => void) => void): void {
  const f = gui.addFolder('Performance knobs (preview only)')
  f.close()
  for (const r of ROWS) {
    const c = f.add(knobs, r.key, r.min, r.max, r.step).name(r.label).onChange(saveKnobs)
    addResetButton(c, () => KNOB_DEFAULTS[r.key], saveKnobs)
  }
  // not a saved knob: a switch to compare the white keys' baked black-key shadows with the exact per-pixel walk (same picture to within a pixel at a shadow's edge)
  f.add(perf, 'keyVisBake').name('Baked black-key shadows on the white keys')
  addResetButton(f.add(knobs, 'ringOn').name('Hand outline repair').onChange(saveKnobs), () => KNOB_DEFAULTS.ringOn, saveKnobs)
  addResetButton(f.add(knobs, 'ringCheap').name('Hand outline repair: cheap lighting').onChange(saveKnobs), () => KNOB_DEFAULTS.ringCheap, saveKnobs)
  addResetButton(f.add(knobs, 'earlyOut').name('Hand shadow: stop when fully blocked (same picture)').onChange(saveKnobs), () => KNOB_DEFAULTS.earlyOut, saveKnobs)
  addResetButton(f.add(knobs, 'bounceStrips').name('Key-top strip weights: once per frame').onChange(saveKnobs), () => KNOB_DEFAULTS.bounceStrips, saveKnobs)
  addResetButton(f.add(knobs, 'bounceAnalytic').name('Key-top bounce shadow: four reads per path').onChange(saveKnobs), () => KNOB_DEFAULTS.bounceAnalytic, saveKnobs)
  addResetButton(f.add(knobs, 'transDepth').name('Light through thin skin: depth difference').onChange(saveKnobs), () => KNOB_DEFAULTS.transDepth, saveKnobs)
  addResetButton(f.add(knobs, 'bounceOne').name('Key-top bounce shadow: one path').onChange(saveKnobs), () => KNOB_DEFAULTS.bounceOne, saveKnobs)
  addResetButton(f.add(knobs, 'shadowQuality', Object.fromEntries(SHADOW_QUALITY.map((q, i) => [q.name, i]))).name('Many lit keys: precision (shared hand shadows, faint far light)').onChange((v: number) => { knobs.shadowQuality = Number(v); saveKnobs() }), () => KNOB_DEFAULTS.shadowQuality, saveKnobs)
  addResetButton(f.add(knobs, 'camTaps', { '27 (today)': 27, '12': 12 }).name('Lens blur taps').onChange((v: number) => { knobs.camTaps = Number(v); saveKnobs() }), () => KNOB_DEFAULTS.camTaps, saveKnobs)
  f.add({
    reset: () => {
      Object.assign(knobs, KNOB_DEFAULTS)
      f.controllersRecursive().forEach((c) => c.updateDisplay())
      saveKnobs()
    },
  }, 'reset').name('Reset all knobs to today')
}
