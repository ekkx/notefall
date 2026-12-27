---
paths:
  - "src/hands/**"
  - "src/keyboard/flashLights.ts"
---
# Virtual hands (beta)

Hands that play the loaded song. Start in `src/hands/Hands.tsx` (when the motion is made, the pose of each frame), then `motion.ts` (the runtime) and `meshHand.ts` (mesh and skin). `src/hands/runtime/` holds built files: do not edit them, and read its README before replacing them.

## On and off
- Every switch for the hands goes through `setHandsEnabled`, and the key glow's own switch through `setKeyGlowEnabled`. Hands on turns the key glow off and hands off brings it back, in one undo entry, until the user has used the glow's own switch. Writing `handsEnabled` directly breaks that link.
- Hands are not mounted while a hand video shows. There are no hands for live playing.

## Motion
- Notes reach the runtime on the timeline clock (offset, speed map, trim, transpose applied), never in song time. A new input that changes when or where notes sound has to go into `HandsTimeMap` and into the effect dependencies in `Hands.tsx`.
- Pass a note's own hand and finger; the runtime keeps them. Do not pass the MIDI tracks: they are often voices or staves. They decide the hands only when the user chose that (`effectiveHands.ts`).
- Velocity is passed raw. The user's velocity curve is for sound only.
- The runtime gets the black keys as drawn (`keyShape.ts`, read from `KEYBOARD_LAYOUT`), so the fingers land on them. Never give it separate key numbers.
- `synthHandMotion` returns the last motion again for the same notes and reach (a look switch remounts `Hands`). A new option passed to `synth` must be part of that key.
- An edit keeps the previous motion playing until the new one is ready. Another song shows no hands meanwhile.
- Anything asynchronous the picture needs is registered with `trackHandsWork`: the export waits for `handsSettled()`, and work it does not know about is missing from the first frames.
- The runtime holds a lot of memory. Use `retainHandsRuntime` for as long as it is needed and let its delayed release free it.
- `planHandNotes` works without the hand data. Do not make it wait for the download.

## Poses and keys
- A pose is a pure function of `currentSongTime()`. Keep no easing or state between frames, or seeking and the export draw something else.
- `Keyboard` runs before `Hands` in a frame and asks for the same pose (`handKeyPress.fill`), so the keys go down as far as the fingers push them. Change a pose in `drawnPoses`, not in the mesh: otherwise keys and fingers come apart. The motion blur's own `poseAt` needs the same change.
- Hands enter and leave through the bottom edge of the picture at any shape and zoom (`entrance.ts`). They never pop in or out.
- Every hand mesh has `raycast` switched off, or it takes the clicks meant for keys and notes. Do the same for anything added to the group.

## Files on the CDN
- The hand data and the models are served under content-hashed names that never change. A new version is a new name in `motion.ts` / `meshHand.ts`, uploaded before the release that uses it.
- Serve the hand data without `Content-Encoding`.
- `VITE_HANDS_DATA_URL` (full URL) and `VITE_HANDS_MODEL_URL` (base, ending in `/`) try files that are not uploaded. The server must send `Access-Control-Allow-Origin`.

## Skin and light
- There are two skins: the standard one inside `meshHand.ts` and the photoreal one in `skin/`. A change to shared parts (wrist end, `depthLight.ts`) has to be checked in both looks. `handsBrightness` and `handsFlashLight` act only on the standard skin.
- The hands take the hit lights from `keyboard/flashLights.ts`, filled by `Keyboard`, so keys and hands agree. Use `handIntensities`, not `intensities`: it leaves out the dip on a repeated note, which would make the hands pulse.
- The light positions there are local to the keyboard and the hands are in world space: add `KEYBOARD_Y`, or the hands get almost no light.
- The hands end at the wrist, which turns clear: the opaque mesh stops where the fade starts, and a second mesh draws the rest after a pass for depth only. Discards must be the same in every pass.
- In the standard look the hands cast no shadow on the keys. The photoreal look does this in `scene/ContactPasses.tsx`.

## Motion blur (`motionBlur.ts`)
- Playback switches between blurred and plain frames all the time, so the two paths must give the same picture. Any difference in color space or tone mapping flickers over the whole frame. Test with Bloom on and off: Bloom on renders into the composer's buffer (linear), Bloom off to the canvas through targets that hold sRGB-encoded color.
- Layers ask `isLinearTarget` (`scene/linearTarget.ts`), not whether Bloom is on: the blur's own targets count too.
- The exposure is a time in song seconds (times the playback rate), never the frame delta, so preview and export match at any fps.
- In the photoreal look the scene behind the hands is drawn once per group of samples, with the hands' shadow for that group's pose. With a single one, a light rim shows around moving fingers.
- three reads `renderTarget.scissor` inside `setRenderTarget`: set the scissor first, then bind.

Cost and measurements: `docs/internals/hands.md`.
