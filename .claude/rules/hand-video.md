---
paths:
  - "src/video/**/*.ts"
  - "src/scene/HandVideoLayer.tsx"
  - "src/ui/HandVideoSetup.tsx"
  - "src/ui/TimelineVideoLane.tsx"
  - "src/ui/look/VideoPicker.tsx"
  - "src/ui/shell/DriftIsland.tsx"
---
# Hand video

The user's footage of their hands on a real keyboard, laid onto the virtual one. Entry: `importHandVideo` in `src/projects/actions.ts`, then `src/video/autoplace.ts` (finds the keys), `setup.ts` (confirm or fix), `autotrack.ts` (camera drift). "Hands" in the UI means the virtual hands; this is always "hand video".

## Decisions
- One per project, picture only: the footage's own sound is never played from here. To use the sound, the user adds the video as audio.
- Opening a project (a demo too) or File > New replaces it. A new song or MIDI keeps it.
- It is a clip of the timeline: it plays, seeks, loops and exports without a song. Its end goes to the engine through `handVideoEndOnTimeline`.
- The virtual keyboard is always drawn under it, and the virtual hands are not mounted while it shows.
- When the keys cannot be found there is no placing by hand: the bar offers to remove the video (or just closes on re-entry).
- The notice after the drift check never claims that the camera did not move, only that no noticeable movement was found.

## Placement
- Everything is in keyboard-plane units: x in white-key widths from A0's left edge, y from the keys' front edge toward the back. `video/geometry.ts` explains the spaces. Stay in the plane, so that the camera, keyframes and the export cannot shift the video.
- The mapping exists twice, in TypeScript and in `FRAME_GLSL`. Change both.
- The detector uses the same lens formula and takes its lengths from `keyboard/layout.ts`. Keep them the same, or the footage no longer fits the drawn keys.
- Between keys move the four corners and refit. Blending the matrices passes through degenerate ones.
- Read keys through `validKeys`: old projects hold keys in another format.
- The drift check replaces earlier `auto` keys and starts from the placement the user confirmed. It never touches a key the user made (`source: 'manual'`).
- Detecting again when a project opens is not an edit: no undo entry, no dirty mark.
- The drift check writes one undo entry. Without one, an older history entry would bring the old keys back.

## Loading
- A `blob` does not imply an `element`: a video this browser cannot decode is kept, so that Save writes it back unchanged. Check `element` before showing, detecting or exporting.
- Loads overtake each other. After an `await`, check that the element is still the current one, and treat `HandVideoLoadSuperseded` as a silent cancel.
- `.webm` is also an audio type: it is a hand video only with a video track (`isHandVideoFile`).

## Setup session
- `openHandVideoSetup` is the only way in, `finishHandVideoSetup` / `cancelHandVideoSetup` the only ways out. Cancel restores settings, dirty mark and history, and removes a video that was just added.
- An import calls `captureHandVideoBaseline()` before its own settings edit. Taken later, Cancel leaves that edit behind (the raised keyboard).
- While it is open the setup owns the keyboard. A new global shortcut or key handler must return early when `useHandVideo.getState().editing` is set. ⌘Z stays, but stops at the session's start (`handVideoSetupCanUndo`).
- Each gesture is one undo entry (`handVideoEdit`).
- The transparency slider is a viewing aid kept in the browser. It must never write `handVideoOpacity`.
- Only OK starts the drift check, not Cancel and not the visible-area step (`setupEvents.ts`).

## Scene, sync and export
- The footage must not bloom, but its area has to cover the keys behind it: the layer turns black through `uBloomMask` while the bloom source is drawn (`scene/bloomSource.tsx`). Keep `bloomSource.active` right when changing its visibility.
- three uploads a `VideoTexture` without sRGB decoding, while the export's `VideoFrame` texture is decoded by the hardware. `uSrgbSample` tells the shader which one it has. The export also has to apply the file's rotation itself (`uTurns`); a `<video>` already does.
- A paused element needs an explicit `needsUpdate` after a seek: three refreshes only while playing.
- Seek one at a time (`video/sync.ts`): queued seeks make the picture trail behind while scrubbing.
- An export never shows the live element. It decodes the file forward (`exportFrames.ts`) and fails with an error if a frame is missing.
- Clamp requested times to the file's first timestamp. Otherwise a file that starts after 0 restarts the decoder on every frame.

## Detection
- `video/autodetect/` runs in workers: no DOM and nothing that touches it. Give a new message type an `id` like the others.
- It works at the video's own aspect ratio, because the lens fit needs it.
- Accuracy, speed and what was tried: `docs/internals/hand-video.md`. Read it before changing sample sizes, spacing or thresholds.
