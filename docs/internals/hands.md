# Virtual hands: measurements

Rules are in `.claude/rules/hands.md`. The constants are explained beside the code (`src/hands/meshHand.ts`, `motionBlur.ts`, `depthLight.ts`).

## Motion
- About 5 s in the Worker for 5 minutes of music. The dev panel shows the time and the Worker's memory of the last run.

## Motion blur
- Blending the see-through layers in linear space on blurred frames only (Bloom off) made the whole frame brighter by 14 / 255 on average each time the blur switched on. That is why the targets hold sRGB-encoded color there.
- One scene behind all samples, shaded for the newest pose, left a light rim around every fingertip in the photoreal look: a key beside a smeared finger had no shadow where the finger had just been. Redrawing it for three groups of samples removes the rim and costs about 10 % of a blurred frame.
