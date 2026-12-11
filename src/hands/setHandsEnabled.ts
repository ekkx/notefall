import { useStore } from '../store'

/**
 * Turns the virtual hands on or off. Every toggle for the hands goes through here.
 *
 * Until the user has used the key glow's own switch (`keyGlowHands` 'auto'), switching the hands ON turns the keys'
 * glow off when it is on (the hands light the keys themselves) and remembers that ('offByHands'); switching them OFF
 * then turns the glow back on. Once the glow's own switch is used ('manual', `setKeyGlowEnabled`) the hands never touch
 * the glow again. Each toggle is one settings edit, so one undo restores both.
 */
export function setHandsEnabled(on: boolean): void {
  const s = useStore.getState()
  if (s.settings.handsEnabled === on) return
  const link = s.settings.keyGlowHands
  s.beginSettingsEdit()
  if (on && link === 'auto' && s.settings.keyGlowEnabled) {
    s.updateSettings({ handsEnabled: true, keyGlowEnabled: false, keyGlowHands: 'offByHands' })
  } else if (!on && link === 'offByHands') {
    s.updateSettings({ handsEnabled: false, keyGlowEnabled: true, keyGlowHands: 'auto' })
  } else {
    s.updateSettings({ handsEnabled: on })
  }
  s.endSettingsEdit()
}

/** The key glow's own switch: the user's choice, so from now on the hands leave the glow alone. */
export function setKeyGlowEnabled(on: boolean): void {
  const s = useStore.getState()
  s.beginSettingsEdit()
  s.updateSettings({ keyGlowEnabled: on, keyGlowHands: 'manual' })
  s.endSettingsEdit()
}
