// The song-driven part of a key's glow (glow level, retrigger dip and lift) and its rebuild after the playhead jumps.
// The live frame in Keyboard.tsx steps these with the real frame delta; `rebuildKeyGlow` plays the song's notes into them at a
// fixed step so the keys at time t look like playback would have left them. Pure: arrays and notes in, arrays out.
import type { KeyNotes } from '../notes/rebuild'

export const RETRIGGER_LIFT_SECONDS = 0.05
/** A song note-on this soon after the same key's note-off is a retrigger (the glow dips). */
export const RETRIGGER_SONG_WINDOW = 0.025
/** The key light dims with the lift: it eases toward this share of its level with this time constant, then back. */
export const RETRIGGER_GLOW_FLOOR = 0.3
export const RETRIGGER_GLOW_TC = 0.03

/** How far back the glow of a key can still be visible (it decays by `keyGlowDecay`, shown above 0.001). */
export function glowWindowSeconds(decay: number): number {
  return Math.min(10, Math.max(0.1, decay) * 7.5)
}

export type GlowArrays = {
  glow: Float32Array
  dip: Float32Array
  /** Absolute clock seconds (`now()`), like the live loop's. */
  liftUntil: Float64Array
  lastOffAt: Float64Array
}

/**
 * Sets every key's glow, dip, lift and last-off to what playing the song up to timeline time `t` leaves, stepping `step`
 * seconds at a time. `clockOffset` = `now() - t`, to put the lift / off times on the live clock.
 */
export function rebuildKeyGlow(keys: KeyNotes, t: number, decay: number, step: number, clockOffset: number, out: GlowArrays): void {
  const W = glowWindowSeconds(decay)
  const n = Math.max(1, Math.ceil(W / step - 1e-6))
  const h = W / n
  const s0 = t - W
  const k1 = 1 - Math.exp(-h / Math.max(0.01, decay))
  const dipK = 1 - Math.exp(-h / RETRIGGER_GLOW_TC)
  for (let k = 0; k < keys.length; k++) {
    out.glow[k] = 0
    out.dip[k] = 1
    out.liftUntil[k] = 0
    out.lastOffAt[k] = -1e9
    const list = keys[k]
    // Notes that are sounding or ended inside the window.
    let first = list.length
    while (first > 0 && list[first - 1].off >= s0) first--
    if (first >= list.length) continue
    let held = 0
    let glow = 0
    let dip = 1
    let lift = -Infinity
    let lastOff = -1e9
    // Events in time order: (time, on?, velocity).
    const ev: [number, boolean, number][] = []
    for (let i = first; i < list.length && list[i].on < t; i++) {
      const nt = list[i]
      if (nt.on < s0) {
        held++ // already down when the window starts
        glow = Math.max(glow, 0.5 + nt.vel * 0.6)
      } else ev.push([nt.on, true, nt.vel])
      if (nt.off >= s0 && nt.off < t) ev.push([nt.off, false, 0])
    }
    ev.sort((a, b) => a[0] - b[0] || (a[1] === b[1] ? 0 : a[1] ? 1 : -1))
    let e = 0
    for (let s = 0; s < n; s++) {
      const b = s === n - 1 ? t : s0 + (s + 1) * h
      while (e < ev.length && ev[e][0] < b) {
        const [time, on, vel] = ev[e++]
        if (on) {
          const retrigger = held > 0 || time - lastOff < RETRIGGER_SONG_WINDOW
          if (retrigger && time >= lift) lift = time + RETRIGGER_LIFT_SECONDS
          glow = Math.max(glow, 0.5 + vel * 0.6)
          held++
        } else {
          held = Math.max(0, held - 1)
          lastOff = time
        }
      }
      const target = held ? Math.max(glow, 0.6) : 0
      glow += (target - glow) * k1
      dip += ((b < lift ? RETRIGGER_GLOW_FLOOR : 1) - dip) * dipK
    }
    out.glow[k] = glow
    out.dip[k] = dip
    out.liftUntil[k] = lift === -Infinity ? 0 : lift + clockOffset
    out.lastOffAt[k] = lastOff === -1e9 ? -1e9 : lastOff + clockOffset
  }
}
