---
paths:
  - "src/notes/FloorReflection.tsx"
  - "src/notes/floorReflectionLayer.ts"
  - "src/notes/setFloorReflectionEnabled.ts"
  - "src/notes/FloatingLights.tsx"
  - "src/notes/NoteRays.tsx"
  - "src/notes/LandingFlashes.tsx"
---
# Effects around the notes

Reflection below the keys, floating lights, light rays and landing flashes. Each is one component in `src/notes/`, and its header comment explains the technique. Particles and the hit line have rules of their own.

## Extra passes that draw the notes
- The rays and the reflection draw the notes alone through camera layers (`NOTE_RAYS_LAYER`, `FLOOR_REFLECTION_LAYER`). A new mesh that belongs to a note's look must enable the layer to show up there. The 2D glow does so for the reflection only.
- These passes run inside `useFrame`, so an export gets them too. They must run after `FallingNotes` has laid out the frame: keep them after it in `scene/Scene.tsx`.
- Such a pass must restore everything it changes: render target, clear color, `autoClear`, `scene.background` and the camera's layer mask.
- Take target sizes from the current drawing buffer, because the export resizes it. Let go of export-sized targets in `onExportEnd`.

## Reflection below the keys
- It mirrors only the falling notes: not the keyboard, the hit line, the flashes or the particles.
- The capture is independent of the framing (Keyboard Y, shape, camera follow). Do not replace it with a copy of the screen.
- The blur is a continuous level from a small pyramid, with no noise or jitter, because jitter shimmers when notes move.
- Turn it on through `setFloorReflectionEnabled`, not by writing the setting. With the keyboard at the bottom of the picture there is no floor to see, so that also raises Keyboard Y, in the same undo entry.
- It is not mounted in the photoreal look.
- In dev builds `window.__nfFloor` shows the target sizes and draw calls of the last frame.

## Floating lights
- They run all the time and have nothing to do with note hits.
- No state on the CPU except one time phase: everything about a light comes from its index and cycle. That is what makes the export match, so do not add per-light state.
- All sizes, heights and speeds are in keyboard units. The current picture may only decide the fade at the top and how many layers are filled, so a tall picture has the same density.
- The instance ids of each layer are fixed. Renumbering them when the amount or the picture changes makes lights pop.
- By default they take the hit line's color, including its gradient. While that is a bar, which gives no light, they take the notes' (`floatLightsColoring`).

## Light rays
- The jitter pattern is fixed per pixel and has no time input. An animated one would differ between the live view and the export.
- Weight samples by their real distance from the note, not by their index. Otherwise the center of the rays comes out brighter than the rest.
- At reach 0 there must be no beam at all.

## Landing flashes
- A flash is at full brightness on the first frame and ends without a fade. A minimum hold time keeps very short notes visible.
- The flash only draws itself. Light on the keys and hands at a hit comes from the hit lights (`hitLight*`, `Keyboard.tsx`), which have their own switch and settings. Do not couple the two.
- The shader uses all 8 attribute locations. The per-hit angle of the spokes therefore travels in the instance matrix's z scale. A new per-key value has to share an existing attribute.
- An unlit key's quad is moved out of the clip volume in the vertex shader. Its threshold must match the `discard` in the fragment shader.
- Every soft shape must reach zero at the edge of its quad, or Bloom shows the quad's outline.
- `heldUntil` is an absolute time and is dropped when the clock epoch changes. Without that, keys played just before an export stay lit for the whole video.
