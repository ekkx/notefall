---
paths:
  - "src/notes/FallingNotes.tsx"
  - "src/notes/noteShader.ts"
  - "src/notes/noteColor.ts"
  - "src/notes/noteColor.test.ts"
  - "src/notes/positions.ts"
  - "src/notes/pitchLabels.ts"
  - "src/notes/textureShift.ts"
  - "src/notes/customTexture.ts"
  - "src/notes/looks/*.ts"
---
# Falling notes

How the notes are laid out, shaded, colored and labeled. Entry: `src/notes/FallingNotes.tsx` (one instanced mesh, laid out each frame), shaders in `noteShader.ts`.

## Layout
- Song notes, live notes and the fading ghosts of deleted notes share one instance buffer, refilled every frame. A slot is not a note: go through `instanceToNoteId` (-1 = live note or ghost, not editable).
- The layout loop stops at the first note that is not visible yet, so `song.notes` must stay sorted by time.
- `noteVisualBounds` (`positions.ts`) must return exactly the rectangle that is drawn: marquee, eraser and the delete effect use it. Change it together with the layout in `FallingNotes`.
- A note has a minimum drawn length (`noteMinLength`, and the length its label needs). It only affects the picture, never the sound. Three places apply it: the layout, `noteVisualBounds`, and the minimum emission time in `HitParticles`.
- Live notes always rise as trails, whatever `fallDirection` is. They share `computeRisingRect` with the song's rising notes.

## Instances and clicks
- The shader places a note from the packed `iRect`, not from `instanceMatrix`. The matrix is still written because raycasting reads it, so keep both in step. Outline, glow and merge draw outside that box, but a click only hits the note's own box.
- Keep `mesh.boundingSphere` pinned to a huge sphere. three.js computes it once, on the first raycast, and notes that arrive later would silently stop being clickable.
- The part of a note below the hit line is clipped per pixel but is still there for a raycast. Ignore hits below the line, or a click on the keyboard grabs a hidden note.
- The merge data texture and the packed attributes are in instance order. Do not reorder one without the other.

## Shader
- The lit looks compute on sRGB-encoded values and convert only the final color. Do not feed linear colors into that part: its tuning numbers are display values.
- Liquid merge (`looks/merge.ts`) compiles the shader with `MERGE`, only for the round shape and never for the 2D look. Each pixel is drawn by the one instance that owns it. Resolve ownership before any other `discard`, and take derivatives before it.
- The merge finds a pixel's world position from the camera and target of the current draw (`onBeforeRender`). An extra pass that draws the notes must therefore render the real mesh, not a copy with its own material.
- The 2D look's glow is a child mesh that shares the notes' geometry, matrices and uniforms (`GLOW_PASS`). A pass that selects meshes by layer has to include it separately.

## Looks
- Presets are lists of settings in `looks/noteLook.ts`, with lengths in white-key widths. The preset shown in Customize is derived by comparing settings, so there is no stored preset name to update.
- Light patterns and baked maps are created on first use through `NoteLookResources`. Keep it that way: a flat look must not allocate them. Realistic map sets are large, so only the last two are kept.
- Bake parameters (`noteSurfaceCells`, `noteSurfaceIrregularity`) cannot be keyframed: every new value bakes a new map set.
- Changing the material by itself also brings in the lights of that material family (`lightsForMaterialSwitch`), because the 2D and the lit looks need very different values.

## Texture on the notes
- Textures live in a frame that falls at constant speed. A zoom that changes a note's length must show more or less of the texture at its far end, never stretch or slide it (`textureShift.ts`).
- The flow, pattern and cloud phases are not reset for an export, unlike the other effects. The export carries on from the live phase, so the flow does not jump.
- Wrap every phase that goes into shader noise. Unwrapped, it outgrows float32 precision after a while and the flow visibly stops.
- With `noteBumpScatter` the maps are read in a song-space frame per key. In the note's own frame every note of a chord shows the same strip of the map.

## Color
- Anything that colors by note or key (particles, flashes, key glow, timeline clip) goes through `NoteColorResolver` with the note id from the key event. Do not read `noteColor` directly: that is only one of the four modes.
- With a gradient, whatever only knows a key (a key's particles, flashes, key glow, timeline clip) takes the color at that key on the hit line. The notes are shaded per pixel.
- The gradient exists twice, in `evalStops` / `rgbAt` (CPU) and `NOTE_GRADIENT_GLSL` (shared by the notes, the hit line, the light on the keys and the floating lights). Change both.
- Per-track colors belong to the `solid` mode only.
- Specs from `noteGradient` and `hitLineGradient` are cached and shared: never mutate them. The tuple from `NoteColorResolver.rgb` is reused by the next call: copy it.
- By-hand coloring uses the effective hand, see `.claude/rules/hand-split.md`.

## Labels
- The label atlas is drawn synchronously with a system font. A web font would be missing from the first exported frame.
- Note labels are fixed to the note and sink into the hit line with it. They are not placed on the screen.
- `pitchLabels.ts` also draws the labels on the keys (`Keyboard.tsx`): check both after a change.
