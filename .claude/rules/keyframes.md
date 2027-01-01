---
paths:
  - "src/midi/settingsKeyframes*.ts"
  - "src/scene/automatedSettings.ts"
  - "src/scene/cameraFlight.ts"
  - "src/ui/SettingsPinLane.tsx"
  - "src/ui/Timeline.tsx"
  - "src/ui/TimelineEditor.tsx"
  - "src/ui/Inspector.tsx"
  - "src/ui/controls.tsx"
  - "src/store.ts"
---
# Keyframes

Snapshots of the look on the timeline, with the scene morphing between them. Start at `src/midi/settingsKeyframes.ts`. The code also calls them "pins"; the UI always says keyframe (◆), never pin.

## The base look and the snapshots
- The base look (`settings`) and each keyframe's snapshot are separate. Selecting a keyframe must never merge its snapshot into the base, because that overwrites the user's default look.
- `updateSettings` routes by `editingKeyframeTime`. With a keyframe targeted, animatable keys go into that snapshot only. All other keys always go to the base.
- UI reads a setting with `useEffectiveSetting(key)` (`effectiveSettingOf` outside React). Reading `settings[key]` directly shows the base value while the control writes to the keyframe.
- **The target follows the playhead**: `PinTargetSync` (`ui/Layout.tsx`) sets it to the last keyframe at or before the playhead on every animation frame. `selectKeyframe` alone is undone by the next frame, so seek to the keyframe as well.
- Write `editingKeyframeTime` only when it changes. The Inspector and the lane re-render on every write.
- Before the first keyframe the scene ramps from the base look, which is what makes edits there visible. After the last one it holds.
- A keyframe can begin with a cut (`cut`): what is before it holds until its time. It belongs to the keyframe that comes and not, as the curve, to the one before, so that the first one can have it too and nothing done to the one before takes it away. It is the whole look that changes, not the camera alone.
- Reset with a keyframe targeted resets that snapshot only. It never removes keyframes.
- Customize shows keyframe controls only while one is targeted. With none, it says nothing about keyframes.

## Resolving
- With no keyframes `resolveSettingsAt` returns the base by reference: the feature costs and changes nothing.
- Its result is cached and shared, so treat it as read-only. The caches are keyed by identity: replace `settingsKeyframes` and its entries, never edit them in place.
- Use `pickBlend` for any new resolver, or the timeline's colors and the scene drift apart.
- At a cut, compare times with `AT_KEYFRAME`: a seek or a counted frame that comes short of it by a rounding would show the look before.
- Which camera is on is the only animatable key with nothing in between. The resolver gives both ends (`flight`), and `flown` makes a camera of them: read `getResolvedSettings()`, and add keyframes with `addKeyframe` of `automatedSettings.ts`, or one in the middle of a flight jumps.
- `AutomatedSettingsDriver` stays the first `useFrame` in `Scene`. Callbacks of equal priority run in mount order, and every consumer must see this frame's values.
- To make a key animatable: add it to the list of its type (`ANIMATABLE_NUMBER_KEYS`, `..._COLOR_KEYS`, ...) and read it from `getResolvedSettings()` inside `useFrame`. Read through a React slice, it does not animate.
- The MIDI clip on the timeline colors each note at the note's own time (`resolveNoteTintAt`). Do not use `getResolvedSettings()` there: the canvas may not be drawing while paused, and it holds only the playhead's value. Keep the playhead out of the memo.

## Time axes
- A keyframe's `time` is on the clock of `audioEngine.currentSongTime()`. The timeline editor's x axis is display time (MIDI time + offset, not stretched by speed changes). Convert between them as `SettingsPinLane` does, or keyframes land wrong as soon as the speed changes.
- Moving the MIDI clip shifts every keyframe by the delta that was applied (`shiftKeyframes`), so colors stay on their notes. Trimming does not shift them: it only hides notes.

## Undo and keys
- `moveKeyframe`, `shiftKeyframes` and `setKeyframeCurvature` push no history. Bracket the gesture with `beginSettingsEdit` / `endSettingsEdit`. The pairs nest, and the outermost one makes the undo entry.
- Shortcuts need Shift (Shift+K adds): plain letters play the PC-keyboard piano.
- Delete removes the targeted keyframe only when no notes were selected. The note handler runs first and clears the selection, so check `defaultPrevented` too.
