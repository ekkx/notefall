# Piano sound: measurements

Background for `.claude/rules/audio-sound.md` and the pedals. How the samples are trimmed and denoised is in `scripts/prepare-bitklavier.mjs`; the velocity levels are explained in `src/audio/pianoDescriptor.ts`.

## Sample set

- The bass notes still ring at about -40 dB (relative to the attack) where their fade-out starts. That is the cost of the length limit. `report.json` in the build folder lists the value for each file.
- The noise floor mattered because every sounding voice adds it, also the ones held by the pedal: dense passages hissed, and the hiss followed the number of voices. What the gate removes is stationary noise, with no partials in it.
- Above 6 kHz, the first 30 ms of a note in layers 6 and up sit 6 to 8 dB above the floor. That is real hammer and key noise, so it is kept.
- The `.m4a` files are for Safari versions that cannot decode Ogg. They have not been tested there.
- The app's choice of sample and smplr's were compared for all 11,176 pairs of key and velocity: no differences.

## Shared buffers in an export

An export uses the realtime piano's decoded buffers only when both run at the same rate. At different rates smplr would resample them while playing, which leaves an error of about -62 dB, so the export decodes its own.

## Pedal noise

| 1 to 8 kHz band relative to the low band | Press | Release |
|---|---|---|
| As recorded | -33 dB | -45 dB |
| After shaping (`PEDAL_SHAPE`) | about -8 dB | about -20 dB |

- A steep high-pass at 250 Hz was tried instead of the low shelf. It left a thud with nothing under it.
- The press recordings ring for seconds between 1 and 4 kHz (spectral flatness 0.2 to 0.28): the freed strings answer the thump. They do not contain a resonance that answers the notes being played.
- At the default volume a press is about 40 LU and a release about 26 LU below a four-note mezzo-forte chord. They are heard in a pause and hidden under playing.

## Soft pedal

At full depth a mezzo-forte or louder note loses 8 to 9 dB between 2 and 5 kHz and about 4 dB overall. The curve in `softPedal.ts` was set so that louder notes darken as clearly as soft ones.

## Limiters

- The piano limiter holds peaks at about -1.4 dBFS. The make-up gain it corrects was measured in Chrome (Blink); other browsers may differ.
- Both limiters delay the sound by the same 6 ms (288 samples at 48 kHz), so the piano and the accompaniment stay together.
