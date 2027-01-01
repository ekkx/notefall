---
paths:
  - "src/scene/bloomSource.tsx"
  - "src/scene/linearTarget.ts"
  - "src/scene/stageBackground*.ts"
  - "src/scene/StageBackgroundLayer.tsx"
  - "src/scene/HandVideoLayer.tsx"
  - "src/hands/motionBlur.ts"
  - "src/export/sceneExportMode.ts"
---
# Bloom and stage background

The glow (`src/scene/bloomSource.tsx`) and the picture or video behind the scene (`src/scene/stageBackground.ts`, `stageBackgroundVideo.ts`).

## Bloom
- Each Bloom setting moves one look and nothing else. The glow and the haze are separate weights over one mip pyramid; keep them independent.
- The threshold reads the pixel's brightest channel, not its luminance. With luminance, deep blue, red and purple notes never glow.
- There is no glow tint on purpose: the glow keeps the color of its source. There are no per-source amounts either, because each needs a second scene render. Keep a light background out with `bloomStart`; in a lit room surfaces and background are kept out by themselves (`.claude/rules/room-light.md`). Costs: `docs/internals/bloom-background.md`.
- The pre-filter and the pyramid always run at the reference size. Do not size them from the window or the export.
- An export draws the scene once more at the reference size for the glow to read. Do not remove it as a duplicate: a thin bright line passes the threshold differently on each pixel grid.
- The composer takes its size from R3F, which the exporter's own resize never changes. `enterBloomExport` resizes it; without that, the export is a stretched preview.
- Parameters reach the effect through `BloomSync`'s `useFrame`. Props on `<MaskedBloom>` would freeze in an export.

## Tone mapping with Bloom on
- `<EffectComposer>` turns the renderer's tone mapping off, and three does not tone-map into a plain target. `bloomSource.tsx` puts it back before every composer render and flags the buffers with `poseAsToneMappedTarget`. A new target that the keys or hands are drawn into with Bloom on needs the same flag, or they come out brighter and flatter.
- Additive layers still differ slightly between Bloom on and off, because they add in sRGB on the canvas and in linear light in the composer. That is known, not a bug to chase.

## Video never blooms
- The hand video and a background video are kept out of the glow: `BloomSourcePass` draws the scene again with their `uBloomMask` at 1. A new layer that shows footage must join in there. A still background image does bloom.

## Stage background
- The background is an image or a video, never both. Choosing one replaces the other, and undo and save treat the pair as one value (`StageBackgroundSnapshot`).
- It is chosen only in Customize > Scene. A media file that is dropped or opened never becomes the background.
- The video is not a timeline clip. It loops from the start of the song, its sound is never used, and it must not make `hasTimeline()` true.
- Its position comes from `loopTime(currentSongTime())`. Compare drift across the loop's seam, or every loop triggers a seek.
- A paused video element needs an explicit `needsUpdate` after a seek: three uploads a new frame only while it plays.
- Live and export textures differ. A live `VideoTexture` has no hardware sRGB decode, so the shader decodes it (`uSrgbSample`). An export frame is already linear, but needs the file's own rotation (`uTurns`).
- An export decodes the file itself and never draws the live element. Open the decoder and frame 0 before `enterSceneExportMode`.
- If the browser cannot decode the video, the export is refused with a message; never render without the background. The picker says so at import (`exportable`).
- A video that cannot be played here stays in the store with a `blob` but no `element`, so Save writes it back. Check `element`, not `blob`, before drawing.
