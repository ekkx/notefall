---
paths:
  - "src/scene/roomLight*.ts"
  - "src/scene/GlowMarks.tsx"
  - "src/scene/glowAlpha*.ts"
  - "src/scene/bloomSource.tsx"
  - "src/scene/photoLook.ts"
  - "src/hands/skinLook.ts"
---
# Room brightness

One control for both looks (`roomBrightness`, `src/scene/roomLight.ts`): 0 is the dark stage as released, up to 1 an evenly lit room, down to -1 no light but the notes'. Measured: `docs/internals/room-light.md`.

- At 0 the picture is the released look's and every old project's. After a change, compare exported frames of both looks at 0.
- There is no second row for brightness beside it. `keyboardBrightness` and `photoRoomLevel` have lost theirs and are still read, so that a project which holds them keeps its picture; do not give either a row again, and do not turn them into the new setting when a project is opened.
- The room is a second light, not a stronger stage: the stage's lamp keeps its own strength, color and shade toward the player and only loses weight.
- The camera answers with one exposure, `gl.toneMappingExposure`, which every tone curve here already takes (keys, skin, case, filmed layer). Do not dim or brighten a material for the room instead. A shader without a curve of its own takes its light from `roomOnKeys` (`keysLight.ts`), or takes `room.exposure` itself.
- The exposure is set for a white sheet, not for the color the user gave the keys: with that, dark keys would open the camera until the hands burn out.
- What gives light (the lit keys' light, landings, the glow) is not turned down by its settings. It weighs less because the camera closes, on keys and hands alike.
- The one material that changes with the room is the skin. Its deep tone belongs to the dark stage: in a lit room it turns orange and at the end yellow, with the pivot of the hands' contrast where it is as well as moved up with the white key. `skinInRoom` (`skinLook.ts`) gives it back its fair color as the room's light takes over. It works on the room's light alone, not on the skin's color itself (`skinAlbedoU`): what lit keys and a flash give the hands stays as it is at every brightness. After a change of `most`, of the skin's tone or of the contrast, measure hand against key anew.
- The color grading works around mid-gray as the camera sees it: `setFilmGrade` needs the exposure, or its contrast pulls a bright room up.

## No glow from what is only bright
- In a lit room a white key is brighter than a note's color, so no threshold on brightness can tell them apart: the haze round lit keys comes from that. `GlowMarks` writes into the alpha of the composer's picture what is a surface (`glowAlpha.ts`); the threshold there goes from the glow's own up to the room's white, evenly with the slider (`surfacesGlowFrom`): tied to the white key alone, lit keys burn out over half of the slider.
- A new layer that glows has to cover or to add light (`ADDED_LIGHT`, not three's `AdditiveBlending`, which adds to the alpha too); a new surface has to write depth and be drawn before the marks.
- Only while the room is lit. Old projects with a bright keyboard or background keep the haze they were made with.
