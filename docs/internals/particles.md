# Particles: measurements

Background for `.claude/rules/particles.md`.

## Rebuild after a seek

Measured on a dense passage of a demo song with every effect on.

| Step | Cost |
|---|---|
| 1/60 s (full) | 15 to 40 ms |
| 1/15 s (while dragging) | about 6 ms |

Nothing is spent while time just advances. `rebuild.test.ts` checks that a coarse rebuild has about as many particles as a full one.

## What still depends on the frame rate

The number of particles and their launch values do not (`count.test.ts`). These do:

- Dots, rays and fog: positions, because each frame moves them by its own time step. A tick's particles are born on the frame that finds the tick due.
- Wisps: a birth can be up to a frame early or late, and a hold can end a tick or two apart. The sway shifts by less than a pixel.
- Stars: the launch follows the frame of the note-on. Rarely a star is missing or extra, because the chance falls with the number of stars alive at that moment.
