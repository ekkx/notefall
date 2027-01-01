---
paths:
  - "src/scene/keyboardLook*.ts"
  - "src/scene/photoreal*.ts"
  - "src/scene/photoLook*.ts"
  - "src/scene/realLook.ts"
  - "src/scene/contact*.ts"
  - "src/scene/ContactPasses.tsx"
  - "src/scene/SkinSss.tsx"
  - "src/scene/skinAlbedo.ts"
  - "src/scene/PhotoWarmup*"
  - "src/scene/warmRegistry*.ts"
  - "src/scene/film*"
  - "src/scene/cameraLook.ts"
  - "src/scene/gpuCaps*.ts"
  - "src/scene/look*.ts"
  - "src/scene/LookCoverRing.tsx"
  - "src/scene/previewQuality*.ts"
  - "src/scene/PreviewRatioController.tsx"
  - "src/scene/qualityTier*.ts"
  - "src/scene/ratioStep*.ts"
  - "src/scene/perfKnobs.ts"
  - "src/keyboard/keyAreaLight.ts"
  - "src/keyboard/keyVisBake*.ts"
  - "src/keyboard/keepBrightness*.ts"
  - "src/keyboard/slotUniforms.ts"
  - "src/hands/skinReal.ts"
  - "src/hands/meshHand.ts"
  - "src/hands/skin/*.ts"
  - "src/hands/skinLook.ts"
  - "src/ui/look/Photo*.tsx"
  - "src/ui/look/LookChips.tsx"
  - "src/ui/look/lookSwitch*.ts"
---
# Photoreal look

The second way to draw the keyboard and the virtual hands, lit like a photographed piano (`keyboardLook`). Entry: `src/scene/keyboardLook.ts`.

## The two looks
- The standard look must stay exactly as it is. Compile photoreal shader terms, passes and meshes only while the look is on, and give changed programs a cache key of their own.
- A switch changes `keyboardLook` and nothing else (one undo entry). A quantity that differs between the looks has a key per look (`hitLight*` / `photoLight*`, `whiteKeyColor` / `photoWhiteKeyColor`), and each look reads only its own.
- A standard setting that photoreal does not use keeps its value and has no effect, not even through a keyframe: read `defaultSettings` for it, as `keyboardBrightness` does. Hide its row and add its label to `StandardOnlyLines`, so that a search says where it is available.
- Reset and New project go back to the standard look on purpose, so `keyboardLook` is not in `RESET_PRESERVED_KEYS`.

## Switching
- `apply()` in `keyboardLook.ts` is the only route. It covers the page with a still of the last frame, so no black frame shows, and calls `setRealLook()`, the only writer of `REAL`.
- `REAL` and the constants derived from it are live bindings. Read them when a material or shader is built, never at module load. A module that keeps derived state rebuilds it in `onRealLookChange`.
- A switch makes a new `<Canvas>`, because `antialias` is fixed per context. It starts with no key lit, so a switch while paused seeks to the same time to have the held notes announced again.
- The look cannot change during an export. An export that starts during a switch waits in `settleKeyboardLook()`.
- Where the GPU cannot draw photoreal or a program fails to build, the standard look is drawn and the saved setting is kept. Never write the fallback into the project. After a lost canvas (`photorealInterrupted`) it is the same, but the look may be chosen again, once. Known: another photoreal project opened before that shows in the standard look without a notice.
- Probe the GPU only when photoreal is asked for (`photorealSupport()`).

## Lazy chunk
- Photoreal code is one chunk, fetched the first time the look is asked for. Never import one of its modules (listed in `photorealChunk.ts`) from code that runs in the standard look: go through `photorealHost.ts`. A static import puts the code back into the main bundle.
- The host's `let` exports are empty until the chunk is in. Read them only behind a photoreal flag.
- Dev builds load the chunk at startup, so a missing guard shows only in a production build. After touching the split, run `npm run build` and look for `photorealChunk-*.js`.

## Warm-up and cover
- The first frames are held until every program is finished (`PhotoWarmup.tsx`). Nothing else may draw before (`newCanvasDrawn`), the quality measurement included. A new pass must register its material with `registerWarm`, or its first draw stalls the page.
- A program also depends on the target, tone mapping, lights and clipping planes at compile time. Compile with the state of the real draw, or it is built twice. To check: no new program may appear after the frames are released.
- The cover's ring shows real progress and no text. A new phase reports from where its work is done and gets a weight in `lookProgress.ts`. The value never goes backward.
- One limit (`BUILD_MOST_MS`) covers the whole warm-up, whatever part of it waits. The cover does not stay longer, and behind it is a black canvas.
- Count the new canvas's frames only after it is released: the renderer's own counter includes the warm-up's draws.

## Shaders on Windows
- Known: the programs of the hands' motion blur are built with the others, so if they alone fail or never finish, the whole look is given up.
- Browsers there hand every shader to Direct3D's compiler, on the processor. It puts every call in line and keeps whatever hangs on a uniform, so the skin or the keys can take it minutes. In `skin/`, `keyAreaLight.ts` and `whiteKeyShader.ts`: call a large function from one place, in a loop rather than several times; never write a vector component through an index; make a dev switch a constant (`still` in `skin/common.ts`). After a change there, measure the link time on Windows and the frame time on a Mac: what helps one can cost the other (`docs/internals/photoreal-shaders.md`).
- Each pass draws the skin with a program of its own that has exactly that pass's outputs (`SkinSet` in `meshHand.ts`). On Direct3D a program with several targets is built twice, the second time by the first draw, while the page waits. There the prepass packs what it writes into one (`onDirect3D`, `NF_SSS_PACK`). Compare the pictures of both paths after a change to `SkinSss.tsx`.

## Light
- Every lit key gives light, at every quality level. A quality level may trade precision or resolution, never lights or their reach. A GPU that cannot hold all slots counts as unsupported.
- The keys and the hands read the same light slots (`slotUniforms.ts`).
- When the light sheet's size, distance or spread changes, its radiance must follow (`keepBrightness.ts`), so that a lit key keeps its brightness.
- The black keys' shadows come from a baked table (`keyVisBake.ts`) that assumes the layout repeats every octave. A new quantity that changes the shadows must go into its `signature()`, or the old table stays.
- Baked tables and cached maps come back empty after a lost WebGL context: compare `contextEpoch()` (`glEpoch.ts`) and draw them again.

## Hands
- The look changes only how hands are shaded, never their pose or motion.
- One person in both looks: the skin's color, its share of the room's light and its contrast (`skinLook.ts`) are taken against an unlit white key of each look, from above. If those keys change, take `KEY_AT` anew and compare hand and key in both looks.
- The hands' own contrast is fixed and no setting. The user's is `photoContrast`, over keys and hands. The skin's picture is evened out for it (`nfSkinMap`), or its brown patches come out as stains.
- `ContactPasses`, `SkinSss` and `FilmedLayer` read this frame's hand poses, so they must mount after `Hands`. Their `key`s in `Scene.tsx` remount them when hands are toggled. The keys must differ from each other, or React leaves old copies running.
- Do not add per-pixel jitter to the hands' self-shadow: it turns the shadow's edge into dots.
- A skin tone shifts in hue only inside the measured range (`skinAlbedo.ts`). Beyond it only the brightness changes, or light tones turn gray.

## Filmed layer and camera finish
- The keys, the case and the hands are "filmed": drawn into a target of their own, then given lens blur, fringing, vignette, grain and color adjustment. Everything else (notes, hit line, particles, flashes, labels) is drawn on top at full resolution and never gets these.
- A new object that belongs to the piano or the hands must call `registerFilmed`. Passes that feed the filmed surfaces take their size from `filmedSize`, not from the drawing buffer.
- With hands motion blur on there is no filmed layer, and a full-frame pass masked to the filmed objects runs instead. Check both paths.

## Preview quality
- Quality is a setting of the device (localStorage), not of the project: not undoable, no keyframes.
- An export ignores it and always draws at full size and top quality.
- A lower preview ratio only draws fewer pixels. Do not widen the lens blur to match.
- The tier costs in `qualityTier.ts` were measured on one machine. Measure again before relying on them for other GPUs.
