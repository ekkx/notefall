---
paths:
  - "src/scene/*.tsx"
  - "src/scene/framing.ts"
  - "src/scene/cameraFollow.ts"
  - "src/scene/visibleTop.ts"
  - "src/scene/pickPlanes.ts"
  - "src/scene/frameDemand.ts"
  - "src/scene/referenceSize.ts"
  - "src/scene/programs.ts"
  - "src/scene/canvasLife.ts"
  - "src/ui/PictureGuard.tsx"
  - "src/scene/automatedSettings.ts"
  - "src/notes/*.tsx"
  - "src/notes/positions.ts"
  - "src/notes/textureShift.ts"
  - "src/notes/customTexture.ts"
  - "src/keyboard/Keyboard.tsx"
  - "src/keyboard/layout.ts"
  - "src/hands/Hands.tsx"
  - "src/hands/meshHand.ts"
  - "src/hands/motionBlur.ts"
  - "src/video/geometry.ts"
  - "src/ui/videoAspect.ts"
---
# Scene

Coordinates, framing, frame order and pause behavior shared by everything drawn on the canvas. Entry: `src/scene/Scene.tsx`.

## Coordinates
- 1 mm = 0.01 world units. Sizes and positions come from `keyboard/layout.ts` (`KEYBOARD_LAYOUT`, `KEYBOARD_Y`, `NOTE_HIT_Y`); never compute a key's x yourself, black keys are not centered in their gap.
- The keyboard never moves in world space: moving it shows its back and top through perspective. `keyboardScreenY` is a lens shift.
- What belongs to the notes is laid out on a sheet that can be raised behind the keys (`notesAngle`): `.claude/rules/player-view.md`.
- Notes lie on `NOTE_PLANE_Z`, slightly in front of the keys. Pass the x of anything on that plane through `parallaxX` (`notes/positions.ts`), or it drifts off its key toward the sides.
- Notes are cut at the hit line per pixel in the shader, not by depth: `.claude/rules/foot-line.md`. Do not hide them behind the keys with another z: that adds parallax.

## Framing
- Keyboard Y, the video's shape and the camera follow are one lens window on `camera.view`, set by `applyFraming` (`framing.ts`; `.claude/rules/camera.md`). Do not move the camera for them and do not set `camera.view` elsewhere.
- Anything that works out the visible area from the FOV must take `getLensWindow()` into account (`computeLiveVisibleTop` takes it as an argument).
- `fallDistance()` (`notes/positions.ts`) is the only definition of the fall length. The renderer, editor and particles must share it, or clicks miss the notes.
- The follow path is worked out ahead from the notes and is a pure function of time, so a seek and an export match. Do not add per-frame smoothing to it.
- While paused with the pointer down the path is held: dragging a note must not move the picture under the pointer.
- With no notes there is no follow: live play keeps the plain picture.
- Change the shape through `setVideoAspect` (`ui/videoAspect.ts`): 9:16 and 1:1 turn the follow on and 16:9 turns it off, in one undo entry.
- Note textures must not slide or stretch when the zoom changes a note's length: `notes/textureShift.ts` holds them at the end nearest the keyboard.

## Frame order
- `useFrame`s of one priority run in mount order. `AutomatedSettingsDriver` comes first, `CameraSync` before anything that reads the lens window, `Keyboard` before `Hands`, and `FrameDriver` after everything that calls `keepAnimating()`. A component mounted later runs last, whatever its place in the tree.
- Give an effect priority 0. Any priority above 0, even a fraction, turns off R3F's own render: only something that draws the whole frame may use one, and it must be below 1000.
- `OutputBlackFloor` (priority 1000) must stay the last draw. It lifts black slightly because OLED screens show an edge where a faint glow meets pixels that are fully off. It is deliberately not a setting.
- `renderOrder`: stage background -1000, floor reflection 1.2, hand video 1.5, floating lights 1.79 and 1.8, light rays 1.9, 2D note glow 1.99, notes 2, note labels 2.05, hit line 2.2, particles 2.5, landing flashes 3, virtual hands from 4.9. Fit a new layer into this order. Transparent layers do not write depth, so this alone decides what covers what.
- An instanced mesh with nothing in it is not drawn, so the driver finishes its program at the first note or strike, and the picture stops for that long. `FirstDraws.tsx` draws the empty ones once, unseen, while nothing plays. It only finds visible meshes that are in the scene: do not make a mesh, or show it, at the first note. What can only come later goes through `drawAhead` (`unseenFrames.ts`), as the hands do.
- A multisampled target whose depth nobody reads gets `resolveDepthBuffer: false`. On Direct3D two resolved depths of different sizes in one frame make the browser build new textures every frame.
- A mesh that is only picked gets `visible={false}`: it is still hit, and costs no drawing. Its material has to be for both sides, or a camera behind the notes does not hit it.
- Give decorative meshes a no-op `raycast`, or they take clicks from the keys and the editor.

## When the canvas cannot draw
- Ask a program for nothing (uniforms, link status, log, a draw with it) before `programsReady` (`programs.ts`) says it is finished: that stops the page until the driver is done, on Windows for minutes with a large shader, and a browser ends a graphics process that stands still for so long. What needs new programs shows when they are there, not after a limit. A limit ends only in giving that thing up, and saying so.
- A lost context or an error in the scene must leave the app standing: `canvasLife.ts` makes a new canvas, in the standard look, and `ui/PictureGuard.tsx` says so when that did not help. `CrashScreen` is for everything else; what only the interface would finish (a take) it has to finish itself. To try: `Browser.crashGpuProcess` over the DevTools protocol, twice.
- Do not draw with a canvas that was lost and given back: it is empty, and a frame builds every program again.

## Paused rendering (`frameDemand.ts`, `FrameDriver.tsx`)
- A real pause (the loaded song has been played and is now stopped) looks like a paused video: everything in flight freezes in place, and nothing fades out or finishes. No song, a freshly opened song and a new take are not a pause; there the scene keeps moving.
- The canvas is always `frameloop="demand"`. While paused nothing renders unless a frame is asked for: `requestFrames()` for a one-time change that touches neither the store nor the canvas, `keepAnimating()` each frame while something still moves.
- Call `keepAnimating()` only for items that move. Counting frozen ones keeps the GPU busy for the whole pause.
- Take ambient time steps from `ambientDt(dt)`, and time-based noise from `ambientTime(t)`.
- An effect with items in flight freezes them on `onFreezeChange(true)` and continues on `false`. What the user starts while paused (a key, an edit) is born unfrozen and runs its course.
- After a seek while paused, rebuild the state for the new time and freeze the result.

## Picture size (`referenceSize.ts`)
- World units scale by themselves. Convert pixel sizes with `pictureScale` / `pictureHeight`, and add `lodShift` to a mip bias used as a blur (floor the sum at 0).
- A target that stands for a whole picture of its own size must set `nfPictureHeight`, or what is drawn into it is filtered for the canvas's size.
- Only anti-aliasing (edge and minimum line widths) may follow the real buffer.
- Targets sized from the drawing buffer are released in `onExportEnd` (`exportBridge.ts`), or an export's size stays allocated.
