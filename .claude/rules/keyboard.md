---
paths:
  - "src/keyboard/Keyboard.tsx"
  - "src/keyboard/layout.ts"
  - "src/keyboard/model*.ts"
  - "src/keyboard/whiteKeyShader.ts"
  - "src/keyboard/keyGlass.ts"
  - "src/keyboard/seenAcross.ts"
  - "src/keyboard/caseLacquer.ts"
  - "src/keyboard/keyPress.ts"
  - "src/keyboard/glowModel.ts"
  - "src/keyboard/retriggerDip.ts"
  - "src/keyboard/flashLights.ts"
  - "src/keyboard/pcInput.ts"
---
# Keyboard

The drawn keys, their light and press, and playing them by pointer or PC keyboard. Entry: `src/keyboard/Keyboard.tsx`. The photoreal look replaces the key light and glow: see `.claude/rules/photoreal.md`.

## Model keys
- The layout follows the model, never the other way round. The key meshes are not scaled; black keys stand at the model's own offsets (`modelLayout.ts`).
- Those numbers are known at import, so notes, particles and hands agree with the keys from the first frame. Only the meshes load later: an export waits for `modelKeysSettled()`.
- If the meshes fail to load, the keyboard stays undrawn and the rest of the scene keeps working. There is no 2D fallback.
- The meshes reach behind the hit line. Any material on the keys, the case or the back panel, also one that stands in for theirs in a pass, needs `HIT_EDGE_CLIP_PLANES`, or slivers show above the line. The part behind the line is also kept out of picking, so that clicks there reach the note editor.
- Each key is a group with its origin at the hinge. Attach labels and other parts to that group so they tilt with the press.

## Shading and light
- The scene's lights make no highlights on the keys. White keys have no specular at all; black keys reflect only a small room, calmed on their flat faces and at grazing angles.
- From above the black keys' picture is settled. What a camera across the keys shows wrongly on them (a lamp of the room mirrored in a whole face, roundings thinner than a pixel that break into rows of dots) is cured by the angle at which a key is seen (`seenAcross.ts`), which is 0 from above, to the bit. Put a new cure under the same weight and compare exported frames from above.
- The case has hardly any light of its own: what shows its shape across the keys is what it mirrors (`caseLacquer.ts`), under the same weight. It takes its light from the keys' own, so it follows them and needs no setting. Do not light it, or make its color lighter, to have it seen.
- The baked occlusion scales only the diffuse light. The grooves between keys come from the model, not from painted lines.
- The order of the material patches matters: white-key light, wood sides, baked occlusion, contact, glass, grain. The glass replaces the color after tone mapping, so it goes after everything that lights the key.
- A patch must keep the previous `onBeforeCompile` and extend the previous `customProgramCacheKey`. Without its own key suffix, three reuses another material's program.
- The front shade also darkens the wood in the gaps. Changing one without the other breaks the ratio between a key and its gap.
- The hit lights (`hitLight*`) light the keys and the virtual hands, and are independent of the landing flashes (`flash*`). `Keyboard` hands them over through `flashLights.ts`. `hitLightWhiten` lifts only the light on the keys.
- The hands use `handIntensities`, which leaves out the dip on a repeated note; otherwise they pulse on every repetition.
- The hit line's light on the keys is relative to `HIT_LINE_DEFAULT_BRIGHTNESS` (`store.ts`). When recalibrating the line, change that constant too, so the default key light stays the same.

## Key glow (`keyGlass.ts`)
- A lit key should read as tinted glass lit from inside, not as a surface that emits light. Do not use emissive for it.
- `keyGlowStrength` blends back to the key's own white or black, and `keyGlowBrightness` darkens or brightens the glow itself. Keep the two apart.
- The edges keep the key's hue, only brighter. Whitening them loses the glass look.
- `held[]` counts presses. Do not turn it into a flag: a repeated note can send on and off in either order within one frame.
- After a jump of the playhead the glow is rebuilt from the notes (`glowModel.ts`), using the same constants as the live loop. Change them only there.

## Key press (`keyPress.ts`)
- A song's key travel is a pure function of the song time, with no easing state, so seek, loop and export match. Only live input eases at the event, because it has no future.
- Without hands, a key starts down before its note and is down at the note-on, as on a real piano; softer notes start earlier. Glow, flashes, particles and sound stay on the note-on.
- A repeated key must visibly let go before it goes down again.
- With hands shown, the fingers move the keys, whether or not a note sounds. A note whose finger does not reach its key presses nothing. Do not mix the two sources.

## Pointer input
- Release the implicit pointer capture on `pointerdown`, or a touch slide never reaches the next key.
- Release notes on window-level `pointerup` and `pointercancel`: the pointer may leave the canvas.
- While the samples load, `pendingMidi` holds the pressed key. A release in that time must clear it, or the note sticks.
- R3F may send Out after Over when moving between keys, so the cursor uses a counter and a deferred reset.

## PC keyboard (`pcInput.ts`)
- Plain letters, digits and some punctuation play notes. An app shortcut needs a modifier; Shift is left free for shortcuts such as Shift+R.
- Check `document.activeElement` as well as the event's target: react-aria's Autocomplete sends a search field's keys on to its list, and typing would play the piano.
- Release everything on window `blur`, because the keyup never arrives.
