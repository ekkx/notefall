---
paths:
  - "src/ui/look/{PhotoRows,PhotoRowsLazy,LookChips,PhotoNotices}.tsx"
  - "src/ui/look/lookSwitch*.ts"
  - "src/scene/photoLook*.ts"
  - "src/scene/previewQualityDevice.ts"
  - "src/scene/qualityTier*.ts"
---
# Keyboard look: Customize rows

The Standard / Photoreal chips, the rows of the photoreal look and its preview quality. Rows: `src/ui/look/PhotoRows.tsx`; from rows to numbers: `src/scene/photoLook.ts`. The look itself is in `.claude/rules/photoreal.md`.

## Rows
- Both looks share on purpose: framing, the hands' motion blur, key labels and everything outside the keyboard and hands (notes, hit line, particles), and the brightness of the room (`.claude/rules/room-light.md`). Anything else needs a key per look.
- Import the photoreal rows through `PhotoRowsLazy`. A direct import puts them into the first download.
- `look-*.jpg` on the chips are real renders with every setting at its default. Make them again when a default look changes.

## The picture is what the rows say
- `applyPhotoLook` writes every number whenever one row changes. Do not add a shortcut for "all at default": the defaults are not the tuned base numbers, and the first touch of any slider would move the picture.
- It takes the resolved settings once per frame, so keyframes and the export get the same numbers.
- A look switch resets the shared numbers, so everything is written again after it.
- A keyframe cannot hold the light's size, distance or fade time. Size and distance bake the black keys' shadows again on every change.

## Chips and measuring
- The chips call `switchKeyboardLook`, which waits for the new canvas and measures the machine if that was never done. They are disabled meanwhile and must always come back, also after an error.
- The measurement runs once per machine, without a notice, and never while the song plays. A stored value counts only if it holds a measured level or a choice (`isStoredQuality`).
- The High level is the look as shipped, and what a machine shows until it is measured.
