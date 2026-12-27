# Bloom: costs and rejected options

Background for `.claude/rules/bloom-background.md`. How each stage works is described in the comments of `src/scene/bloomSource.tsx`.

## Per-source glow amounts (rejected)

Separate amounts for the notes, hit line and so on need a second render of the scene, as the hand video's mask does. Measured in headless Chrome with software GL at 1600x900: about 12 ms on top of a 22 ms frame (+55 %). A light background is handled by `bloomStart` instead.

## Glow tint (rejected)

The point of the glow is that it keeps its source's hue. `bloomSaturation` below 1 already whitens it.

## Fixed reference size

The pyramid runs at the reference size in every window, so a small window pays for more pixels than it shows:

| Window (CSS size @ pixel ratio) | Bloom fill compared with a window-sized pyramid |
|---|---|
| 1100x620 @ 2 | about +70 % |
| 1440x810 @ 1 | about 4x |

## Bloom on compared with off

The keys and hands are tone-mapped the same way in both. Additive layers (flashes, hit line, particles) add in sRGB on the canvas and in linear light in the composer, which leaves a mean difference of about 3 of 255 on a busy frame.

## Measuring

`bloomTuning` in `bloomSource.tsx` switches single steps back to the library's behavior so a script can compare both on the same frame. The app never changes it.
