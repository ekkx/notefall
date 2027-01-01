---
paths:
  - "src/scene/orbit.ts"
  - "src/scene/freeCamera.ts"
  - "src/scene/cameraMove.ts"
  - "src/scene/cameraFlight.ts"
  - "src/scene/cameraMoving.ts"
  - "src/scene/cameraPull.ts"
  - "src/scene/cameraLimits.ts"
  - "src/scene/CameraControls.tsx"
  - "src/scene/KeysBack.tsx"
  - "src/scene/framing.ts"
  - "src/ui/shell/CameraBar.tsx"
  - "src/ui/shell/cameraWay.ts"
---
# Camera

Where the camera stands and how a hand moves it. The way around the piano (heading, height, distance) is in `src/scene/orbit.ts`, what the hand does with it in `cameraMove.ts`, the pointer in `CameraControls.tsx`. The camera on the player's head has its own rule, `.claude/rules/player-view.md`.

## Two kinds of camera
- `cameraUp` tells them apart. `CLASSIC_UP` is every camera set before one could go around the piano, and the default: its framing and its way between keyframes must not change by one bit, nor its picture when it looks straight down; tilted, it sees the board and the felt behind the keys as every other camera does (`.claude/rules/foot-line.md`). Any other up is the world's (z, over the keys), and the piano stands upright in the picture.
- Straight above, position and target do not tell which way the picture is turned: only the up does. Never work out a heading without it.
- A keyframe with a camera but without `cameraUp` is a classic one. Do not fill it in from the base, nor what came later still (`CAMERA_AS_BEFORE`).
- Between two keyframes a camera that is not classic goes around the piano by angles (`between`). Going straight, it would pass through the keys.

## Framing
- Keyboard Y and the video's shape belong to the picture from the player's side. As the camera turns, the shift goes away; straight above it turns with the picture. The follow rests while the keys do not run across the picture.
- `cameraFraming` 0 = no window at all: a camera taken off the head, so that the picture does not jump.
- Keyboard Y is measured on the keys as large as they are now: with the distance alone the picture would slide up while one zooms, and could not be shifted up or down at all. What a hand moves goes through `heldStill`, which writes the rest into `cameraShiftX` / `cameraShiftY`: a zoom is about the hit line, and that stays on its pixel. The shift turns and fades with the picture from above, as Keyboard Y does.

## What is seen from elsewhere
- Let a look follow from where the camera stands (`freeCamera.ts`) and from how the sheet stands, never from the name of a view.
- The keys are cut at the hit line. From behind, `KeysBack` closes them, and the hit line lies on its edge; it has the case's material, or a program would be made in the middle of a turn; from before them they end at the board behind them (`.claude/rules/foot-line.md`).
- The arms are the same from everywhere, and so is where they end, but for the picture from straight above (`.claude/rules/hands-arms.md`).
- Flat layers on the sheet have a front only. `fromBothSides` turns the culling with the camera of each draw: a material for both sides is another program, made in the middle of a turn. Texts are turned by `readable` instead.
- What is made for the picture and not for the room (the reflection below the keys) fades by `alongTheFall` and `fromAbove`.

## Moving it
- What a hand writes has to stay on the screen as it lets go: short of a keyframe that the picture glides to, the song stops and goes to the time that is written; before a cut it only stops (`goToWhatIsWritten`).
- Ask `editedSettings()` which camera is on, never `settings.cameraView`: the selected keyframe has its own.
- Everything goes through `beginMove`, `beginHold` or `beginZoom` and `endMove`: one undo entry, and `CameraSync` shows what is written instead of the playhead's camera meanwhile. A glide belongs to its entry, and a new move stops it where it is; only the way to the head goes on, because its end moves, and a hand turns the look meanwhile.
- No camera gets under the floor or into the keys, hands and arms (`kept`). The distance the hand asked for is remembered, so that it comes back where there is room.
- Whatever zooms (pinch, Ctrl / Cmd + wheel, two fingers, the bar's slider) goes through `beginZoom`: the distance here, the lens in the player's view.
- There are two cameras, the free one and the player's eyes (`goTo`), and each keeps what the hand has set while the other is on.
- To a page a pinch and Ctrl + wheel are the same event (in Safari too), and a trackpad's scroll and a wheel too: what one does, the other does. With Cmd a scroll goes on by itself after the fingers and the key are gone: the rest of it must not reach the song's time.
- The pointer is taken on the window in the capture phase, before notes and keys. A press with Alt that does not move is handed on at its release: Alt + click splits a note.
- Straight positions draw the free camera only when it comes near, never when it starts there (`cameraPull.ts`): held at the start, every drag would begin with a stop.

## The bar
- No state of it may change the size or place of anything in it: what cannot be pressed is dim and keeps its place, nothing comes out of a button or beside the row (`CameraBar.test.ts`). While one drags the slider, a shift of a pixel is seen at once.
- The row that goes is cut off with `overflow: clip`, never `hidden`: that is a box that scrolls when something in it takes the focus.
