---
paths:
  - "src/scene/footLine.ts"
  - "src/scene/noteSheet.ts"
  - "src/scene/KeysEnd.tsx"
  - "src/scene/behindHands.ts"
  - "src/scene/glowAlpha.ts"
  - "src/keyboard/lineLight.ts"
  - "src/notes/HitLine.tsx"
  - "src/notes/HitBar.tsx"
  - "src/notes/LandingFlashes.tsx"
  - "src/notes/NoteRays.tsx"
  - "src/notes/FloatingLights.tsx"
  - "src/notes/HitParticles.tsx"
  - "src/notes/noteShader.ts"
  - "src/notes/pitchLabels.ts"
---
# Where the keys and the notes end

The back end of the keyboard is one real piece of a piano (`src/scene/footLine.ts`, `KeysEnd.tsx`): the keys end at an upright board of black lacquer, red felt lies at its foot behind the black keys, and the hit line runs over the board's upper edge. Notes, line, flash and sparks are laid over that, as in video editing.

## The piano stands still
- Line, board, felt and the cut of the keys have one place in space for every camera. Never move, cut, lengthen or fade one of them by where the eye is: it was tried, and the red became dashes stuck to the line and the black keys looked cut off.
- What hides what comes from depth alone. The felt is low and shows only between the black keys, because they stand before it: never raise it, or the line, to show more of it.
- Between felt and line one sees the board, and in it the keys once more. Without that dark strip the red belongs to the line and not to the piano. It shows them as they are in this frame, turned, lit and with the fingers on them, by following the mirrored ray in its one shader: meshes drawn once more would cost several draws for 10 mm. Only what is lower than the line can ever show there (`fingertips.ts`).
- The felt is cloth in a niche: dull, dark, in the shade of the black keys, no light of its own beside a lit key either. Its lumps fade before they are finer than a pixel, or it glitters with every move of the head.
- The keys go on for 1 mm behind the board, which nobody sees from straight above. The line's glow hides that; with the line off the felt lies on them to their end, or a white edge shows. Before a bar its ledge does.
- The cut leans by half a millimeter so that the released camera, straight above, sees all keys end at the line. For that picture nothing may change by one bit.
- It is there at every angle of the notes, also in old projects with a tilted camera. With a hand video it is not (the footage has its own piano), and the footage reaches up to the line (`footageEnd`).

## The notes end at the line
- With the hit line as a bar that is the bar's upper edge, a little behind the keys: the sheet is moved there, and "the line" on it is that edge.
- From straight above each part keeps the height it always had (`onSheetZ`). From anywhere else those heights would take notes, flash and sparks off the line: there all lie in one plane with it. A new part takes its z from there, every frame.
- Whatever belongs to the notes is cut with `underLine`, and what is drawn over the whole screen by the line as it runs there (`uLine` in `NoteRays.tsx`). A cut by sheet y alone lets through what faces the camera.
- How the layer lies is a function of the eye and the angle, set with the camera of the same frame (`CameraSync`), or it lags behind at a cut; for the same reason `KeysEnd` is mounted from the start.
- For an eye straight above, upright notes stop a little before upright: a sheet that has come through the eye lies on the keys.

## Light under the line
- From straight above the glow of line and flash lies over the keys, as released. From anywhere else it would be a smear on things it does not touch: there nothing soft is drawn under the line (`uGlowOver`), and the line is a real light in the keys' materials (`lineLight.ts`).
- The black keys mirror the line itself, as thin and crisp as it is, where the mirror has it, and nothing of its glow or of a line that wobbles: what is soft, or wider than a pixel needs, is a stain on polished lacquer. Where it cannot be had clean it goes out. Check from 3 to 60 degrees, and with the camera moving slowly.
- Bloom spreads to all sides, so there the line's core makes none (`OWN_GLOW`). A landing and a lit key do.

## Hands before it
- Light laid over the picture is hidden by a hand, never by a key: `behindIt`, then `shownBefore`, not the mesh's own depth and not without a test. New light there does the same.
- In photoreal that looks into the filmed depth over a few pixels, so what is compared with it has to stand clear of keys and board by more than those, or dark dashes show.
- The light of flash and lit keys on the skin is in the skin's material. Do not make up for a covered flash there.

`footLine.test.ts` projects all this for some hundred cameras. After a change to a shader, also draw the notes' meshes alone and look for pixels under the line.
