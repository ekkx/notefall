// Dev-only panel (lil-gui): the No-audio switch and a few readouts (fps, frame time, the hands' status).
import { depthLightTuning, DEFAULT_DEPTH_LIGHT, applyDepthLight, type DepthLightTuning } from '../hands/depthLight'
import { SKIN_DETAIL_DEFAULT, skinTune } from '../hands/skinReal'
import { keepBrightnessLe } from '../keyboard/keepBrightness'
import { sssTune, SSS_DEFAULT } from '../scene/SkinSss'
import GUI, { type Controller } from 'lil-gui'
import { getHandsLastRun, getHandsStatus } from '../hands/motion'
import { DEFAULT_BLUR_TUNING, setBlurTuningOverride, type BlurTuning } from '../hands/motionBlur'
import { testSongsState } from './testSongs'
import { camAvailable, cameraTuning, DEFAULT_CAMERA_TUNING, filmCurve, DEFAULT_FILM_CURVE } from '../scene/cameraLook'
import { REAL } from '../scene/contactShading'
import { applyLook, look, lightViz, setLookPreset, lookPresetValues, LOOK_START, LOOK_IDS, type LookParams, type LookId } from '../scene/realLook'
import { audioEngine } from '../audio/engine'
import { addPerfKnobs } from './perfKnobs'
import { addEntranceKnobs } from './entranceKnobs'
import { getPreviewQuality, setPreviewQuality, defaultPreviewQuality, FULL_DPR_CAP, DEFAULT_MSAA } from '../scene/previewQuality'
import { devNoAudio, setDevNoAudio, setDevTools } from './mode'
import { devIsJa, localizeGui, tr } from './i18n'

/** A small reset button at the end of a controller's row: puts that one parameter back to `def()`. */
function addResetButton(c: Controller, def: () => unknown, after?: () => void): void {
  const b = document.createElement('button')
  b.textContent = '\u21BA'
  b.title = 'Reset this parameter'
  b.style.cssText = 'flex:none;width:20px;margin-left:4px;padding:0;border:0;background:transparent;color:inherit;cursor:pointer;opacity:.6;font-size:13px'
  b.addEventListener('click', () => {
    c.setValue(def())
    c.updateDisplay()
    after?.()
  })
  c.domElement.style.display = 'flex'
  c.domElement.style.alignItems = 'center'
  c.domElement.appendChild(b)
}

const POS_KEY = 'nf:dev:panel' // { x, y, open }

function loadPos(): { x: number; y: number; open: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null')
    if (v && typeof v.x === 'number' && typeof v.y === 'number') return { x: v.x, y: v.y, open: v.open !== false }
  } catch {
    /* ignore */
  }
  return { x: window.innerWidth - 336, y: 8, open: true }
}
function savePos(el: HTMLElement, open: boolean): void {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify({ x: el.offsetLeft, y: el.offsetTop, open }))
  } catch {
    /* ignore */
  }
}
/** Positions the panel and keeps its title bar inside the viewport. */
function placePanel(el: HTMLElement, x: number, y: number): void {
  const w = el.offsetWidth || 320
  el.style.right = 'auto'
  el.style.left = `${Math.max(0, Math.min(x, window.innerWidth - Math.min(w, 120)))}px`
  el.style.top = `${Math.max(0, Math.min(y, window.innerHeight - 28))}px`
}
/** Drag by the title bar; a drag does not toggle the collapse (click is swallowed once). */
function enableDrag(gui: GUI, root: HTMLElement): () => void {
  const title = gui.$title
  title.style.cursor = 'move'
  title.style.touchAction = 'none'
  let start: { px: number; py: number; x: number; y: number } | null = null
  let moved = false
  const down = (e: PointerEvent) => {
    start = { px: e.clientX, py: e.clientY, x: root.offsetLeft, y: root.offsetTop }
    moved = false
    title.setPointerCapture(e.pointerId)
  }
  const move = (e: PointerEvent) => {
    if (!start) return
    const dx = e.clientX - start.px
    const dy = e.clientY - start.py
    if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return
    moved = true
    placePanel(root, start.x + dx, start.y + dy)
  }
  const up = () => {
    if (start && moved) savePos(root, !gui._closed)
    start = null
  }
  const click = (e: MouseEvent) => {
    if (moved) {
      e.stopImmediatePropagation()
      moved = false
    }
  }
  title.addEventListener('pointerdown', down)
  title.addEventListener('pointermove', move)
  title.addEventListener('pointerup', up)
  title.addEventListener('pointercancel', up)
  title.addEventListener('click', click, true)
  return () => {}
}

const BLUR_KEY = 'nf:dev:handBlur'
function loadBlur(): BlurTuning {
  const t = { ...DEFAULT_BLUR_TUNING }
  try {
    const v = JSON.parse(localStorage.getItem(BLUR_KEY) ?? 'null')
    if (v && typeof v === 'object') {
      // Old stored keys (shutter / previewFrame / exposure) are simply ignored.
      for (const k of Object.keys(t) as (keyof BlurTuning)[]) if (typeof v[k] === 'number' && Number.isFinite(v[k])) t[k] = v[k]
    }
  } catch {
    /* ignore */
  }
  return t
}
function saveBlur(t: BlurTuning): void {
  try {
    localStorage.setItem(BLUR_KEY, JSON.stringify(t))
  } catch {
    /* ignore */
  }
}
const blurText = (t: BlurTuning) =>
  devIsJa() ? `1回あたり ${t.pxStep}px・最小 ${t.minPx}px・上限 ${t.capOverride || '設定どおり'}` : `px/sample ${t.pxStep} min ${t.minPx} cap ${t.capOverride || 'user'}`

export function openDevPanel(): { destroy: () => void } {
  const gui = new GUI({ title: 'notefall dev', width: 320, autoPlace: false })
  document.body.appendChild(gui.domElement)
  const root = gui.domElement
  root.style.cssText += ';position:fixed;z-index:1000;max-height:calc(100vh - 16px);overflow-y:auto'
  const saved = loadPos()
  placePanel(root, saved.x, saved.y)
  if (!saved.open) gui.close()
  gui.onOpenClose((g) => {
    if (g === gui) savePos(root, gui._closed === false)
  })
  const dragCleanup = enableDrag(gui, root)
  const onResize = () => {
    placePanel(root, root.offsetLeft, root.offsetTop)
    savePos(root, !gui._closed)
  }
  window.addEventListener('resize', onResize)

  // --- mode ---
  const mode = { noAudio: devNoAudio(), off: () => setDevTools(false) }
  const fMode = gui.addFolder('Mode')
  fMode.add(mode, 'noAudio').name('No audio (skip sample load)').onChange((v: boolean) => setDevNoAudio(v))
  {
    // the keyboardLook setting's dev override (scene/keyboardLook.ts): the panel is rebuilt when the look changes
    const kl = (window as unknown as { __nfKeyboardLook?: { override: string | null; set(v: string | null): void } }).__nfKeyboardLook
    if (kl) {
      const o = { look: kl.override ?? 'follow setting' }
      fMode.add(o, 'look', ['follow setting', 'standard', 'photoreal']).name('Keyboard look (dev override)').onChange((v: string) => kl.set(v === 'follow setting' ? null : v))
    }
  }
  fMode.add(mode, 'off').name('Dev tools off (Ctrl+Alt+D)')

  // --- hand blur ---
  const blur = loadBlur()
  const blurUi = { text: '', reset: () => {} }
  const fBlur = gui.addFolder('Hand blur')
  const apply = () => {
    setBlurTuningOverride({ ...blur })
    saveBlur(blur)
    blurUi.text = blurText(blur)
  }
  addResetButton(fBlur.add(blur, 'pxStep', 1, 6, 0.1).name('Px per sample').onChange(apply), () => DEFAULT_BLUR_TUNING.pxStep)
  addResetButton(fBlur.add(blur, 'minPx', 0, 2, 0.05).name('Min px').onChange(apply), () => DEFAULT_BLUR_TUNING.minPx)
  addResetButton(fBlur.add(blur, 'capOverride', 0, 32, 1).name('Sample cap (0 = setting)').onChange((v: number) => {
    blur.capOverride = v === 1 ? 2 : v
    apply()
  }), () => DEFAULT_BLUR_TUNING.capOverride)
  blurUi.reset = () => {
    Object.assign(blur, DEFAULT_BLUR_TUNING)
    apply()
    fBlur.controllersRecursive().forEach((c) => c.updateDisplay())
  }
  fBlur.add(blurUi, 'reset').name('Reset')
  fBlur.add(blurUi, 'text').name('Current').disable().listen()
  apply()

  // --- hand depth light: a hand below the keys / back toward the player falls into shadow ---
  {
    const DL_KEY = 'nf:dev:handDepthLight'
    try {
      const v = JSON.parse(localStorage.getItem(DL_KEY) ?? 'null')
      if (v && typeof v === 'object') for (const k of Object.keys(depthLightTuning) as (keyof DepthLightTuning)[]) if (typeof v[k] === 'number' && Number.isFinite(v[k])) depthLightTuning[k] = v[k]
    } catch {
      /* ignore */
    }
    const dlApply = () => {
      applyDepthLight()
      try { localStorage.setItem(DL_KEY, JSON.stringify(depthLightTuning)) } catch { /* ignore */ }
    }
    dlApply()
    const fDl = gui.addFolder('手が離れると暗くなる')
    const add = (k: keyof DepthLightTuning, lo: number, hi: number, step: number, name: string) =>
      addResetButton(fDl.add(depthLightTuning, k, lo, hi, step).name(name).onChange(dlApply), () => DEFAULT_DEPTH_LIGHT[k])
    add('strength', 0, 1, 0.01, '強さ')
    add('dropStart', 0, 2, 0.01, '鍵盤より下：暗くなり始め（wu）')
    add('dropFull', 0, 4, 0.01, '鍵盤より下：最も暗く（wu）')
    add('backStart', 0, 4, 0.01, '手前の縁より手前：暗くなり始め（wu）')
    add('backFull', 0, 8, 0.01, '手前の縁より手前：最も暗く（wu）')
    add('floor', 0, 1, 0.01, '最も暗いときに残す明るさ')
    fDl.add({ reset: () => { Object.assign(depthLightTuning, DEFAULT_DEPTH_LIGHT); dlApply(); fDl.controllersRecursive().forEach((c) => c.updateDisplay()) } }, 'reset').name('Reset')
  }

  // --- camera look (only with ?cam=1) ---
  if (camAvailable()) {
    const fCam = gui.addFolder('Camera look')
    addResetButton(fCam.add(cameraTuning, 'grain', 0, 0.08, 0.001).name('Grain'), () => DEFAULT_CAMERA_TUNING.grain)
    addResetButton(fCam.add(cameraTuning, 'grainSize', 0.5, 3, 0.05).name('Grain size (px @900)'), () => DEFAULT_CAMERA_TUNING.grainSize)
    addResetButton(fCam.add(cameraTuning, 'blur', 0, 3, 0.05).name('Softness (px @1080)'), () => DEFAULT_CAMERA_TUNING.blur)
    addResetButton(fCam.add(cameraTuning, 'ca', 0, 3, 0.05).name('Fringing (px, corner)'), () => DEFAULT_CAMERA_TUNING.ca)
    addResetButton(fCam.add(cameraTuning, 'vig', 0, 0.6, 0.01).name('Vignette'), () => DEFAULT_CAMERA_TUNING.vig)
    addResetButton(fCam.add(cameraTuning, 'overlap', 0, 1, 0.05).name('Channel overlap'), () => DEFAULT_CAMERA_TUNING.overlap)
    {
      // camera tone response of the filmed surfaces (keys, case, hands): ACES per channel, no gamut mixing
      const fc = filmCurve.uFcP.value
      const o = { perChannel: fc.x > 0.5, exposure: fc.y, matrixMix: fc.z }
      addResetButton(fCam.add(o, 'perChannel').name('Tone curve per channel (keys, case, hands)').onChange((v: boolean) => { fc.x = v ? 1 : 0 }), () => DEFAULT_FILM_CURVE.mode > 0.5)
      addResetButton(fCam.add(o, 'exposure', 0.3, 3, 0.01).name('Tone curve exposure').onChange((v: number) => { fc.y = v }), () => DEFAULT_FILM_CURVE.exposure)
      addResetButton(fCam.add(o, 'matrixMix', 0, 1, 0.05).name('Channel mixing kept (0 = none)').onChange((v: number) => { fc.z = v }), () => DEFAULT_FILM_CURVE.mix)
    }
    fCam.add({ reset: () => { Object.assign(cameraTuning, DEFAULT_CAMERA_TUNING); fCam.controllersRecursive().forEach((c) => c.updateDisplay()) } }, 'reset').name('Reset')
  }

  // --- real light (only with ?real=1): the look's numbers and every number behind them ---
  if (REAL) {
    const fReal = gui.addFolder('Real light')
    const LOOK_KEY = 'nf:dev:look' // { preset, values, viz }: the panel's values survive a reload (dev only)
    const ui = { preset: LOOK_START.toUpperCase(), viz: false, status: '' }
    const pid = () => ui.preset.toLowerCase() as LookId
    const sub: GUI[] = []
    const refresh = () => {
      fReal.controllersRecursive().forEach((c) => c.updateDisplay())
    }
    const save = () => {
      try {
        localStorage.setItem(LOOK_KEY, JSON.stringify({ preset: pid(), values: look, viz: ui.viz }))
      } catch {
        /* ignore */
      }
    }
    try {
      const st = JSON.parse(localStorage.getItem(LOOK_KEY) ?? 'null') as { preset?: LookId; values?: Partial<LookParams>; viz?: boolean } | null
      if (st?.values) {
        const sv = st.values as Partial<LookParams>
        for (const k of Object.keys(look) as (keyof LookParams)[]) if (typeof sv[k] === 'number') look[k] = sv[k] as number
        if (st.preset && LOOK_IDS.includes(st.preset)) ui.preset = st.preset.toUpperCase()
        applyLook()
      }
      ui.viz = lightViz.on = !!st?.viz
    } catch {
      /* ignore */
    }
    const groups: [string, [keyof LookParams, number, number, number][]][] = [
      ['Room (keys)', [['keyExposure', 0.1, 3, 0.01], ['keyTintR', 0, 2, 0.01], ['keyTintG', 0, 2, 0.01], ['keyTintB', 0, 2, 0.01], ['roomLamp', 0, 10, 0.05], ['roomH', 0.2, 3, 0.01], ['roomY', 0, 2, 0.01], ['blackRoom', 0, 2, 0.01]]],
      ['Lit key sheet', [['wallDy', 0, 5, 0.005], ['wallZ0', 0, 2, 0.005], ['wallH', 0.1, 4, 0.01], ['wallW', 0.005, 0.6, 0.005], ['emitterDx', -1, 1, 0.005], ['wallLe', 5, 2000000, 5], ['wallDir', 0, 400, 1], ['wallLobeNear', 0, 1, 1], ['wallDirV', 0, 400, 1], ['wallTilt', -10, 40, 0.25], ['caseOn', 0, 1, 1], ['caseH', 0, 1.5, 0.005], ['caseEdge', -0.5, 1, 0.005], ['fadeAttack', 0.001, 1, 0.005], ['fadeRelease', 0, 2, 0.005], ['blackRough', 0.05, 0.8, 0.01]]],
    ]
    const plain: Partial<Record<keyof LookParams, string>> = {
      wallDy: 'Emitter distance behind keys (wu)', wallZ0: 'Emitter bottom height (wu) — higher = black-key shadows reach the keys\' front', wallH: 'Emitter height (wu; top = bottom + height)', wallW: 'Emitter width (half) — also shadow softness', wallLe: 'Emitter radiance',
      emitterDx: 'Emitter sideways offset (wu, + = right)',
      wallDir: 'Emitter directionality (cos^n)', wallLobeNear: 'Directionality from the nearest sheet point (1 = straight edges)', wallDirV: 'Emitter vertical lobe (cos^m, 0 = Lambertian)', wallTilt: 'Emitter vertical lobe tilt down (deg)', caseOn: 'Fallboard (case) on', caseH: 'Fallboard height (wu)', caseEdge: 'Fallboard edge past the keys back (wu)', fadeAttack: 'Light on fade (s)', fadeRelease: 'Light off fade (s, linear ramp; 0 = instant)',
      blackRough: 'Black keys roughness (GGX)',
    }
    const vizC = fReal.add(ui, 'viz').name('Show light sources').onChange((v: boolean) => {
      lightViz.on = v
      save()
    })
    addResetButton(vizC, () => false, save)
    // "Keep light on the keys": while on, moving the sheet (distance, height, width, directionality) rescales the sheet's radiance so the mean irradiance on the keys near a lit key
    // (black keys' shadows included) stays what it was when the switch was turned on / the preset loaded / the radiance was last typed. A radiance retune, never a hidden scale.
    const keep = { on: false, ref: { ...look } as LookParams }
    fReal.add(keep, 'on').name('Keep light on the keys when moving the sheet (retunes radiance)').onChange((v: boolean) => { if (v) keep.ref = { ...look } })
    for (const [name, rows] of groups) {
      const g = fReal.addFolder(name)
      g.close()
      sub.push(g)
      for (const [k, lo, hi, st] of rows) {
        const geo = k === 'wallDy' || k === 'wallZ0' || k === 'wallH' || k === 'wallW' || k === 'wallDir'
        const onMove = () => {
          if (keep.on && geo) { look.wallLe = Math.round(keepBrightnessLe(keep.ref, look)); refresh() }
          if (k === 'wallLe') keep.ref = { ...look }
          applyLook(); save()
        }
        addResetButton(g.add(look, k, lo, hi, st).name(plain[k] ?? k).onChange(onMove), () => lookPresetValues(pid())[k], onMove)
      }
    }
    {
      // Preview-only speed / look options (owner's choice, defaults = shipped). Neither changes an export (see previewQuality.ts).
      const gq = fReal.addFolder('Preview quality')
      const q = { ...getPreviewQuality() }
      const dflt = defaultPreviewQuality()
      const msaaC = gq.add(q, 'msaa', { 'Max (4 on Metal)': DEFAULT_MSAA, '2': 2, '0 (off)': 0 }).name('Composer MSAA').onChange((v: number) => setPreviewQuality({ msaa: Number(v) }))
      addResetButton(msaaC, () => dflt.msaa)
      const dprC = gq.add(q, 'dprCap', { '2 (full)': FULL_DPR_CAP, '1.75': 1.75, '1.5': 1.5, '1.25': 1.25, '1': 1 }).name('Preview pixel ratio (max)').onChange((v: number) => setPreviewQuality({ dprCap: Number(v) }))
      addResetButton(dprC, () => dflt.dprCap)
      const adC = gq.add(q, 'adaptive').name('Adaptive ratio (lower while playing)').onChange((v: boolean) => setPreviewQuality({ adaptive: v }))
      addResetButton(adC, () => dflt.adaptive)
      const flC = gq.add(q, 'filmed').name('Lower resolution for the filmed part only').onChange((v: boolean) => setPreviewQuality({ filmed: v }))
      addResetButton(flC, () => dflt.filmed)
    }
    {
      // skin realism switches (A/B); the values live in skinTune uniforms, console `__nfSkin`
      const gs = fReal.addFolder('Skin')
      gs.close()
      const m = skinTune.uSkinMapQ.value, w = skinTune.uSkinSw.value, q2 = skinTune.uSkinQ2.value, ss = skinTune.uSkinSss.value
      const o = { map: m.x, micro: w.x > 0.5, microAmt: m.y, microMm: m.z, rough: w.y > 0.5, oily: q2.z, dry: q2.w, sss: w.z > 0.5, sssWrap: ss.w, cav: w.w > 0.5, cavDiffuse: q2.x, cavSpec: q2.y }
      const cv = skinTune.uSkinCav.value
      addResetButton(gs.add(o, 'map', -1, 2.5, 0.05).name('Map LOD bias (0 = pixel footprint)').onChange((v: number) => { m.x = v }), () => SKIN_DETAIL_DEFAULT.lod)
      gs.add(o, 'micro').name('Micro relief').onChange((v: boolean) => { w.x = v ? 1 : 0 })
      addResetButton(gs.add(o, 'microAmt', 0, 0.3, 0.005).name('Micro relief slope').onChange((v: number) => { m.y = v }), () => SKIN_DETAIL_DEFAULT.slope)
      gs.add(o, 'microMm', 0.5, 6, 0.1).name('Micro relief size (mm)').onChange((v: number) => { m.z = v })
      gs.add(o, 'rough').name('Roughness variation').onChange((v: boolean) => { w.y = v ? 1 : 0 })
      gs.add(o, 'oily', 0.1, 0.6, 0.01).name('Oily lobe roughness').onChange((v: number) => { q2.z = v })
      gs.add(o, 'dry', 0.2, 0.9, 0.01).name('Dry lobe roughness').onChange((v: number) => { q2.w = v })
      gs.add(o, 'sss').name('Scatter-blurred diffuse normals').onChange((v: boolean) => { w.z = v ? 1 : 0 })
      gs.add(o, 'sssWrap', 0, 2, 0.05).name('Micro relief kept in diffuse').onChange((v: number) => { ss.w = v })
      gs.add(o, 'cav').name('Crease occlusion').onChange((v: boolean) => { w.w = v ? 1 : 0 })
      gs.add(o, 'cavDiffuse', 0, 1, 0.05).name('Crease occlusion (diffuse)').onChange((v: number) => { q2.x = v })
      gs.add(o, 'cavSpec', 0, 1, 0.05).name('Crease occlusion (specular)').onChange((v: number) => { q2.y = v })
      const oc = { lod: cv.x, span: cv.y, gain: cv.z }
      addResetButton(gs.add(oc, 'lod', 0, 5, 0.1).name('Crease occlusion: map mip read (higher = only larger creases)').onChange((v: number) => { cv.x = v }), () => SKIN_DETAIL_DEFAULT.cavLod)
      addResetButton(gs.add(oc, 'span', 1, 20, 0.5).name('Crease occlusion: span (texels)').onChange((v: number) => { cv.y = v }), () => SKIN_DETAIL_DEFAULT.cavSpan)
      addResetButton(gs.add(oc, 'gain', 0, 12, 0.25).name('Crease occlusion: gain').onChange((v: number) => { cv.z = v }), () => SKIN_DETAIL_DEFAULT.cavGain)
    }
    {
      // subsurface light transport (scene/SkinSss.tsx): switch, strength (share of the diffusion profile), width (profile scale)
      const gt = fReal.addFolder('Skin: subsurface transport')
      gt.close()
      const st = { on: sssTune.on, strength: sssTune.strength, width: sssTune.width, half: sssTune.half }
      addResetButton(gt.add(st, 'half').name('Skin lighting at half resolution').onChange((v: boolean) => { sssTune.half = v }), () => SSS_DEFAULT.half)
      addResetButton(gt.add(st, 'on').name('Subsurface transport (screen space)').onChange((v: boolean) => { sssTune.on = v }), () => SSS_DEFAULT.on)
      addResetButton(gt.add(st, 'strength', 0, 1, 0.05).name('Strength (0 = none, 1 = the full profile)').onChange((v: number) => { sssTune.strength = v }), () => SSS_DEFAULT.strength)
      addResetButton(gt.add(st, 'width', 0.25, 4, 0.05).name('Width (1 = skin, mm scale)').onChange((v: number) => { sssTune.width = v }), () => SSS_DEFAULT.width)
    }
    {
      // physical skin terms added with the hand's contact wiring (A/B, with reset)
      const gp = fReal.addFolder('Skin: light entering / leaving')
      gp.close()
      const q3 = skinTune.uSkinQ3.value
      const d = { ...{ fresIn: q3.y > 0.5, fresOut: q3.z > 0.5, contact: q3.w > 0.5, bumpDiffuse: q3.x } }
      const dflt = { fresIn: true, fresOut: true, contact: true, bumpDiffuse: 1 }
      addResetButton(gp.add(d, 'fresIn').name('Fresnel: light entering the skin').onChange((v: boolean) => { q3.y = v ? 1 : 0 }), () => dflt.fresIn)
      addResetButton(gp.add(d, 'fresOut').name('Fresnel: light leaving toward the camera').onChange((v: boolean) => { q3.z = v ? 1 : 0 }), () => dflt.fresOut)
      addResetButton(gp.add(d, 'contact').name('Hand shadow / AO / sheet march on the skin').onChange((v: boolean) => { q3.w = v ? 1 : 0 }), () => dflt.contact)
      const tr = skinTune.uSkinTr.value
      const t = { str: tr.x, mr: tr.y, mg: tr.z, mb: tr.w }
      const tdef = { str: 1, mr: 0.4, mg: 2.0, mb: 3.5 }
      addResetButton(gp.add(t, 'str', 0, 3, 0.05).name('Thin-part transmission (1 = derived)').onChange((v: number) => { tr.x = v }), () => tdef.str)
      addResetButton(gp.add(t, 'mr', 0.05, 4, 0.05).name('Tissue attenuation red (1/mm)').onChange((v: number) => { tr.y = v }), () => tdef.mr)
      addResetButton(gp.add(t, 'mg', 0.05, 8, 0.05).name('Tissue attenuation green (1/mm)').onChange((v: number) => { tr.z = v }), () => tdef.mg)
      addResetButton(gp.add(t, 'mb', 0.05, 8, 0.05).name('Tissue attenuation blue (1/mm)').onChange((v: number) => { tr.w = v }), () => tdef.mb)
      addResetButton(gp.add(d, 'bumpDiffuse', 0, 1, 0.05).name('Sheet diffuse: scattering normals (0 = geometric)').onChange((v: number) => { q3.x = v }), () => dflt.bumpDiffuse)
    }
    const say = (t: string) => {
      ui.status = t
      refresh()
    }
    const tools = {
      copy: async () => {
        const json = JSON.stringify({ preset: pid(), values: look }, null, 1)
        console.log('[notefall look values]', json)
        try {
          await navigator.clipboard.writeText(json)
          say(tr('Copied to clipboard'))
        } catch {
          say(tr('Clipboard blocked: values are in the console'))
        }
      },
      paste: async () => {
        try {
          const o = JSON.parse(await navigator.clipboard.readText()) as { preset?: LookId; values?: Partial<LookParams> }
          const v = (o.values ?? o) as Partial<LookParams>
          let n = 0
          for (const k of Object.keys(look) as (keyof LookParams)[]) if (typeof v[k] === 'number' && Number.isFinite(v[k])) { look[k] = v[k] as number; n++ }
          if (n === 0) throw new Error('no values')
          if (o.preset && LOOK_IDS.includes(o.preset)) ui.preset = o.preset.toUpperCase()
          applyLook()
          save()
          say(devIsJa() ? `${n}個の値を貼り付けました` : `Pasted ${n} values`)
        } catch {
          say(tr('Paste failed: clipboard has no look values'))
        }
      },
      resetAll: () => {
        setLookPreset(pid())
        ui.viz = lightViz.on = false
        try {
          localStorage.removeItem(LOOK_KEY)
        } catch {
          /* ignore */
        }
        say(tr('Reset to preset'))
      },
    }
    fReal.add(tools, 'copy').name('Copy values')
    fReal.add(tools, 'paste').name('Paste values')
    fReal.add(tools, 'resetAll').name('Reset all to preset')
    fReal.add(ui, 'status').name('').disable().listen()
    fReal.add(ui, 'preset', LOOK_IDS.map((i) => i.toUpperCase())).name('Preset').onChange((v: string) => {
      setLookPreset(v.toLowerCase() as LookId)
      keep.ref = { ...look }
      save()
      refresh()
    })
    void sub
  }

  if (REAL) addPerfKnobs(gui, addResetButton)
  addEntranceKnobs(gui, addResetButton)

  // --- readouts ---
  const ro = { fps: 0, frameMs: 0, hands: '', handsMotion: '', testSongs: '' }
  const fRo = gui.addFolder('Readouts')
  for (const k of Object.keys(ro) as (keyof typeof ro)[]) fRo.add(ro, k).name(k === 'testSongs' ? 'Test songs' : k === 'handsMotion' ? 'hands motion' : k).disable().listen()
  // Sample store (audio/sampleStore.ts): decoded on demand, so these say what the piano costs and whether any note was late.
  const sm = { residentMB: 0, decoded: 0, cacheMisses: 0, delayedLive: 0, lateSong: 0, dropped: 0, queue: 0, keepAll: '' }
  const fSm = gui.addFolder('Samples')
  const smNames: Record<keyof typeof sm, string> = {
    residentMB: 'resident MB (decoded)', decoded: 'decoded count', cacheMisses: 'cache misses', delayedLive: 'delayed notes (live)',
    lateSong: 'late notes (song, 0)', dropped: 'dropped notes (0)', queue: 'decode queue', keepAll: 'all resident (MIDI)',
  }
  for (const k of Object.keys(sm) as (keyof typeof sm)[]) fSm.add(sm, k).name(smNames[k]).disable().listen()
  const stopLang = localizeGui(gui)
  let raf = 0
  let last = performance.now()
  let acc = 0
  let frames = 0
  const loop = (t: number) => {
    const dt = t - last
    last = t
    ro.frameMs = Math.round(dt * 10) / 10
    acc += dt
    frames++
    if (acc >= 500) {
      ro.fps = Math.round((frames * 1000) / acc)
      acc = 0
      frames = 0
      const st = audioEngine.sampleStats()
      if (st) {
        sm.residentMB = Math.round(st.residentBytes / 1048576)
        sm.decoded = st.decoded
        sm.cacheMisses = st.cacheMisses
        sm.delayedLive = st.delayedLive
        sm.lateSong = st.lateSong
        sm.dropped = st.dropped
        sm.queue = st.queueLength
        sm.keepAll = tr(audioEngine.sampleStore()?.isKeepAll() ? 'yes' : 'no')
      }
      const hs = getHandsStatus()
      const ts = testSongsState()
      ro.testSongs = ts.count > 0 ? (devIsJa() ? `${ts.count}曲（${ts.dir}）` : `${ts.count} found at ${ts.dir}`) : tr('none (set NF_TEST_SONGS_DIR)')
      ro.hands = 'fraction' in hs ? `${hs.state} ${Math.round(hs.fraction * 100)}%` : hs.state
      const lr = getHandsLastRun()
      ro.handsMotion = lr ? `${(lr.workerMs / 1000).toFixed(1)} s, ${lr.workerMemMB} MB, ${lr.notes} notes` : '-'
    }
    raf = requestAnimationFrame(loop)
  }
  raf = requestAnimationFrame(loop)

  return {
    destroy: () => {
      cancelAnimationFrame(raf)
      stopLang()
      setBlurTuningOverride(null)
      dragCleanup()
      window.removeEventListener('resize', onResize)
      gui.destroy()
    },
  }
}
