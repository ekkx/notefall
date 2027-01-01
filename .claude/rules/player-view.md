---
paths:
  - "src/scene/noteSheet.ts"
  - "src/scene/SheetGroup.tsx"
  - "src/scene/playerView.ts"
  - "src/scene/headTrack.ts"
  - "src/scene/headSight.ts"
  - "src/scene/handsWay.ts"
  - "src/scene/WallLight.tsx"
  - "src/scene/WallAhead.tsx"
  - "src/scene/wallMade.ts"
  - "src/scene/KeysEnd.tsx"
  - "src/scene/KeysPlane.tsx"
  - "src/scene/keysLight.ts"
  - "src/scene/fallboard.ts"
---
# Player's view and the angle of the notes

Two things that know nothing of each other: where the camera is (the player's own eyes, `cameraView: 'player'`, `src/scene/playerView.ts`; or around the piano, `.claude/rules/camera.md`), and how the notes come down (`notesAngle`, one for every view; `noteSheet.ts`): 0 in the plane of the keys, 90 down an upright wall behind them.

## The angle
- At 0 the picture from above must not change by one bit, whatever is added for raised notes. After a change to anything shared, compare exported frames of both looks with the version before.
- Ask how the sheet stands (`stand`, `sheetLies`) and where the camera is (`fromAbove`, `boardIsThere` and the others in `freeCamera.ts`), never the view: a look that depends on `cameraView` is wrong at every angle and every place in between, and jumps when the camera is taken off the head.
- What a raised sheet brings (light, board, mirror) comes in from nothing (`stand.risen`), so that neither a drag nor a keyframe makes a step.
- The angle is the user's own setting: nothing that the camera does changes it.
- What the user picks goes through `chooseView` or `goTo`: the player's view turns the hands on (only they bring a head), in the same undo step. A project that is opened switches nothing.

## The sheet
- Everything that belongs to the notes is laid out in the sheet's own flat coordinates, which are the world's at angle 0 seen from above. Cuts at the hit line, gradients, noise and hit tests are done in them. Only the last step places a point: `viewMatrix * uSheet` in a shader, `<SheetGroup>` for an ordinary material. Where it ends, and at which height: `.claude/rules/foot-line.md`.
- From the screen to a note and back goes through `sheetCamera`, `rayOnSheet` and `raycastOnSheet`, never through the camera itself.
- A rectangle on the screen is none on a raised sheet: what is selected or covered on the screen has to be asked with the notes' rectangles on the screen (`selectionBounds.ts`).
- What gives light on the sheet has to be on `WALL_LAYER`, or the keys and hands do not show it.
- What comes down over the whole height of the sheet fades before the camera (`nearThere`): from above, a wall at nearly 90 degrees passes through the camera, and what is near would fly over the picture.
- What is measured in heights of the picture (stars, floating lights) has one fixed size across the keys (`NOTE_AREA_ACROSS`): the real height changes with every move of the head.

## Camera
- It is a pure function of the song's time (`headAt`), on the clock of the hands. No smoothing, no added shake: without a track the eyes stand still.
- `PLAYER_SIGHT` is one set: where the camera sits on the head, its tilt, and how far the head turns to the hands. A lower seat looks down less steeply, or the keys leave less room for the notes. The turn's lead and ease (`headSight.ts`) belong together too. A new head track goes in through `wearHead`, with the hands it was made for.
- The lens is the user's (`playerFov`): a zoom opens and closes it (`beginZoom`), the camera never leaves the head for it. It is a key of its own beside `cameraFov`: the other camera keeps its lens as it keeps its place, in old keyframes and under a hand video too. A look that needs to know how much is seen asks the camera, never a number of degrees.
- The user turns the look aside within `PLAYER_GAZE` (`playerYaw`, `playerPitch`, `lookedAside`): about the eyes, on top of where the head looks at that moment, without a lean. A look that asks what somebody who sits still would see has to turn too (`stillCamera`).
- Zoomed about the middle, the hit line slides away from where it is, because the head does not hold it there. `lensTilt` turns the camera by that much; with the usual lens it is 0.
- Nothing else may move, steady or hold the picture. It goes with the head and the hands; what comes on top is seen as a sway without a reason.
- There is no window here (`openFraming`): Keyboard Y, the camera's sliders and the camera follow belong to the other cameras (`.claude/rules/camera.md`). Their rows are hidden.
- Taken off the head it is an ordinary camera that stands still where the head was.
- With a hand video on, the picture is from above, because the video was filmed from there. Ask `playerViewOn`, not the setting.
- Between a keyframe with the player's eyes and one with the free camera there is a flight (`cameraFlight.ts`), the same way that `goTo` takes: a pure function of the song's time, to where the head is at that time. In between it is a free camera like any other. `placeCamera` is told how far it is on the head: a look that differs between the two goes over with that, or it jumps at the end of the flight.

## Light on keys and hands (`WallLight.tsx`, `keysLight.ts`, `KeysPlane.tsx`)
- One room, whatever the camera: the room's light, the lit keys', skin and key materials are the same numbers and the same code in both views. Never a factor for this view alone; what a camera from here shows wrongly is a fault of the material, to be mended for all of them (check from above, tilted by hand, and from here).
- What is added follows from the raised notes: their light on keys and skin, their mirror image in the keys, the board. It is a draw over the finished keys and one over the skin, from a small picture of the wall. The one over the keys also takes light away from a white key seen flat, whose light goes into what it mirrors. With notes that lie nothing of it is drawn or made.
- How bright the white keys are is worked out once a frame into a second small picture, for what mirrors them (the board).
- The floor reflection is a matter of the picture from above and fades across the keys.
- From the hit line up the raised sheet has a board of black lacquer that leans with it, over the one behind the keys (`.claude/rules/foot-line.md`), and mirrors keys and hands (`fallboard.ts`, `keysMirror`). They are drawn again as mirrored shapes with simple shaders; the real materials there would double the frame time. At strength 0 nothing of that is drawn; the dark board stays.
- Board and mirror are for a camera before the keys (`boardIsThere`). Seen from above they would be a dark band over the background and a second row of keys.
- The boards, the mirror and the wall's light need programs of their own, and drawn before those are finished they stop the page. So nothing of it shows before it is made (`wallMade.ts`), and then it comes in softly (`wallIn`): a new part registers with `needsMaking`, asks `isMade`, and has to be drawn in the frame that nobody sees (`aside`). An export waits for it.
- It is made when the song needs it, or once the user comes near the controls for it (`askForWall`), never for every visitor: it costs a dozen programs, the piece behind the keys alone one (`WALL`).
