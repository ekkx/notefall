---
paths:
  - "src/audio/reverb*.ts"
  - "src/audio/listening.ts"
  - "src/audio/sampler.ts"
---
# Reverb: room, impulse response, listening position

How the room is made and how the seat changes the balance. The impulse response (IR) is built in `src/audio/reverbIr.ts` from the numbers in `reverbProfile.ts`; `sampler.ts` plays it. Accuracy and limits: `docs/internals/audio-reverb.md`.

## Impulse response

- It must be deterministic (seeded, no `Math.random`): the live piano and an export each build their own and must get the same one.
- It holds the reverb only. The direct sound takes the dry path (`listening.ts`), so do not add it to the IR.
- Keep `normalize = false` on the convolver, set before the buffer. The level of the IR is calibrated against the direct sound, and normalizing would bring every room to the same loudness.
- `PROFILE_*` values are measurements. To change how a room sounds, use the controls or the presets, not the profile.
- The nine bands overlap, so a band's amplitude is solved, not read from the table. A changed crossover or filter goes through the solver.
- The arrivals about 10 ms after the direct sound read as a doubled note at their measured level. They are weaker and slightly smeared by default on purpose.
- Room size changes the timing, not the loudness or the bass. After a change compare the energy per band at the smallest and the largest size.

## Updating it

- Everything goes through `piano.setReverb(reverbConfigOf(settings))`, live and in an export. A new reverb setting goes into `ReverbConfig`, `reverbConfigOf`, `ROOM_KEYS` and every room preset.
- If a setting changes the IR, also add it to `irParamsOf` in `sampler.ts`. If it does not, leave it out: a rebuild takes tens of milliseconds and would run on every drag step.
- On an offline context the rebuild runs in a microtask. The exporter starts rendering without waiting for a frame, so a rebuild left to `requestAnimationFrame` comes too late.
- A live rebuild needs its timer next to `requestAnimationFrame`, which never fires in a hidden tab.
- Never swap the buffer of a convolver that is sounding: it clicks. The new IR goes into the idle convolver, and the two crossfade.
- Bluetooth hands-free runs at 16 or 24 kHz. Keep every filter frequency below Nyquist, or the whole IR turns into NaN.

## Listening position and rooms

- One seat is calibrated (`PROFILE_SEAT_METRES`): there the direct gain is 1, and amount 1 gives the measured balance of direct sound and reverb. Other seats are derived from it.
- Moving the seat changes the balance, not mainly the loudness. `loudnessTrim` takes most of the level change back; keep it when you change the dry or the wet level.
- All room presets share the measured shape and differ only in decay, size, seat, amount and width.
- The room name in the UI is derived from the values (`matchingRoom`), never stored.
- Projects from before the current reverb (no `reverbAmount`) open with the default room. `loadSettings` in `projects/actions.ts` drops all their room keys, also those that kept their names.
