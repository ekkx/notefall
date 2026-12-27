# Reverb: accuracy and limits

Background for `.claude/rules/audio-reverb.md`. The model is described at the top of `src/audio/reverbIr.ts`, the source numbers in `reverbProfile.ts`.

## Match with the measured hall

At the calibrated seat with the measured decay (`reverbDecayTime` about 3.25 s):

| | Difference from the hall |
|---|---|
| C50 / C80, 125 Hz to 4 kHz | about 1.5 dB (250 Hz: 3.4 dB) |
| C50 / C80, 8 kHz | 3.2 dB |
| Late energy per band | within 3 dB |
| Unevenness of the bass spectrum | 7.3 dB, hall 6.9 dB |

- A decay setting of x seconds reads as a reverberation time of x seconds in the middle octaves, within about 5 %.
- The bass correction below moves the four lowest bands away from the hall's level on purpose.
- Still different: the highs of the attack rise more slowly than in the hall, and so does the tilt of the sustained sound.

## Room size

- The image reflections are fitted to a share of the measured early energy at the default room and never scaled above that fit (`IMAGE_SCALE_CAP`). A large room has few images. Fitting the same energy onto them multiplied their level by hundreds, and the bass was 37 dB too loud at the largest size.
- Stretching the early curve adds energy, about size^0.7. A factor of size^-0.32 on the amplitude takes it back.
- With both, the energy per band stays within about 2 dB from size 0.3 to 3.

## Bass correction

`PROFILE_LF_TRIM_DB` departs from the measurement on purpose. The hall's bass reverb is 5 to 6 dB stronger than its mids against a close-miked piano, whose own bass is already strong. The correction brings the bass to the same ratio as the mids. Mids and highs stay as measured.

## Loudness

- `LOUDNESS_TARGET` was set on a soft chord in the concert hall preset, within 0.1 dB of the level the app had before this reverb.
- At their own seats the rooms differ by about 1 dB.

## Cost

The IR is always stereo, so it costs two convolutions. It is about 2.2 s long for the concert hall and 3.7 s for the cathedral. The noise bands are cached per sample rate, so a rebuild while dragging takes 20 to 100 ms.
