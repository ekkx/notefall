import { useStore } from '../store'

/** With the keyboard at the very bottom there is no floor to show: turning the reflection on lifts it to this height. */
export const FLOOR_REFLECTION_KEYBOARD_Y = 0.25
const RAISE_BELOW = 0.15

/**
 * Turns the reflection below the keys on or off. Switching it ON with the keyboard at the very bottom of the picture
 * also raises Keyboard Y (not with keyframes: that key is animated then), in the same settings edit, so one undo
 * restores both. Switching it off leaves Keyboard Y alone.
 */
export function setFloorReflectionEnabled(on: boolean): void {
  const s = useStore.getState()
  if (s.settings.floorReflectionEnabled === on) return
  s.beginSettingsEdit()
  const raise = on && s.settings.settingsKeyframes.length === 0 && s.settings.keyboardScreenY < RAISE_BELOW
  s.updateSettings(raise ? { floorReflectionEnabled: true, keyboardScreenY: FLOOR_REFLECTION_KEYBOARD_Y } : { floorReflectionEnabled: on })
  s.endSettingsEdit()
}
