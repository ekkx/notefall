---
paths:
  - "src/notes/HitParticles.tsx"
  - "src/notes/particleSim.ts"
  - "src/notes/wisps.ts"
  - "src/notes/sparkles.ts"
  - "src/notes/rebuild.ts"
  - "src/notes/rebuild.test.ts"
  - "src/notes/count.test.ts"
  - "src/notes/seekDetect.ts"
  - "src/notes/seeded.ts"
  - "src/notes/curl*.ts"
  - "src/notes/noteDeathFx.ts"
---
# Hit particles, wisps and stars

The plume that rises from a hit key. The simulations are free of React and three.js: `particleSim.ts` (dots, rays, fog), `wisps.ts`, `sparkles.ts` (stars, their dust and haze). `HitParticles.tsx` only feeds them events and settings and uploads the result.

## Units
- The simulations have their own units: the keyboard is `SIM_KEYBOARD_WIDTH` wide and y = 0 is the hit line. `SIM_TO_WORLD` maps positions and sizes into the scene. Tune constants in sim units.
- Everything about a star is in keyboard units. The height of the picture only decides where a star is dropped, so it moves the same relative to the keys at any shape.

## Same picture on replay, seek and export
- Emission runs in ticks of 1/60 s of held time, not per frame. Each press is a voice seeded from its key and song note id (a per-key count for live input), and every random value comes from (voice, tick, index). A random value drawn per frame breaks this.
- Star motion, trail and haze have random streams of their own, and values are drawn even when they are not used. Otherwise a trail setting would change how the stars fly.
- After a jump of the playhead (`clockJumped`), `rebuildHitEffects` replays the notes of the last few seconds into empty pools. Any new effect with history has to be part of it and needs a function for its longest visible life, which sets how far back the rebuild starts (`particleLifeSeconds`, `wispLifeSeconds`, `starWindowSeconds`).
- `rebuild.ts` continues the tick counters of notes that are already sounding, with 1/60 s written out. Change it together with `TICK` in `particleSim.ts` and `wisps.ts`.
- `clockJumped` is shared with the key glow (`Keyboard.tsx`), so that both treat the same moment as a seek.
- While the playhead is dragged, a slow rebuild switches to a coarser step and a full one follows when it rests. Costs and the small differences that remain between frame rates: `docs/internals/particles.md`.
- A seek clears the particles of live presses and of deleted notes.

## Motion
- Velocity follows the flow field with a lag. Do not add the flow up as a force: the plume then fans out with age instead of keeping its width.
- Read the flow lattice at the nearest cell. The lag smooths the steps, while sampling the continuous noise reads as jitter.
- Wisps and stars move in fixed substeps, so their paths do not depend on the frame rate.

## Drawing
- Keep the destination alpha opaque in the blend settings. Otherwise the Bloom composer's target turns translucent under the particles and the canvas darkens them.
- With Bloom on, the dots raise alpha by an exponent measured to match the picture without Bloom. The mathematically exact value is too dark once many halos overlap.
- The wisp ribbons rotate through several buffer sets. Rewriting a buffer the GPU still reads stalls the draw on Metal.
- A pool that is full drops new particles. It never recycles a live one, which would pop.

## How it should look
- A star must read as a star: a small core with thin rays, never a disc. The rays keep a minimum anti-aliased width.
- Star motion is irregular and smooth: nothing periodic, no fixed rhythm, never a standstill, continuous acceleration. Twinkle is value noise, not a sine.
- A star never heads downward, so it cannot dip under the keys.
- Dust exists only as the trail of a star. Nothing bursts from the keys.
- The haze sits on the trail's grains, so it is exactly where the dust is. It works with the plume's fog switched off, and the stars work with the wisps switched off.

## Deleted notes
- `noteDeathFx` announces a note deleted by right-click or eraser. The puff runs the same emission as a held key, over the note's rectangle, so every plume setting shapes it too.
- Emit before the edit is applied: afterwards the note's rectangle and its hand (by-hand coloring) are gone.
- With a gradient the puff takes the color at the note's place (`rgbAt`), not the one of its key on the hit line.
- Bulk deletes (the Delete key, code) do not go through this channel, on purpose: dozens of puffs at once.
