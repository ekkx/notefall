import { useStore } from '../store'

/**
 * Turns the virtual hands on or off. Switching them ON also turns the keys' glow off (the hands light the keys
 * themselves), in the same settings edit, so one undo restores both. Later the glow can be switched back on by
 * hand and stays on; switching the hands off leaves it alone. Every toggle for the hands goes through here.
 */
export function setHandsEnabled(on: boolean): void {
  const s = useStore.getState()
  if (s.settings.handsEnabled === on) return
  s.beginSettingsEdit()
  s.updateSettings(on ? { handsEnabled: true, keyGlowEnabled: false } : { handsEnabled: false })
  s.endSettingsEdit()
}
