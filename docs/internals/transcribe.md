# Audio to MIDI: measurements

Background for `src/transcribe/`. The rules are in `.claude/rules/transcribe.md`.

## Model
Transkun V2 (MIT), the checkpoint of the pip package 2.0.1, split into three ONNX files: backbone, scorer and heads. The weights are stored as float16 behind a cast, which halves the download; everything is computed in float32. The scorer is apart from the backbone so that 10 of the 90 tracks are scored at a time. All 90 together are a 170 MB matrix per segment, several times over inside the network.

Against the Python command line on the same file, 99.9 % or more of the notes agree.

## Cost
- M4, Chrome, WebGPU: about 65 s for 5 minutes of audio, with 2 to 3 GB more memory at the peak.
- WebAssembly is many times slower. It runs on one thread, because the site does not send the headers that threads need.

## `maxNumPendingDispatches`

| Value | Effect |
|---|---|
| 1, 4 | playback in the app freezes for up to 0.5 s |
| 16 | in use: small stalls, small memory |
| 64 | about 1.5 GB more memory |

## Formats
- ALAC, and AAC inside CAF, decode in Safari only.
- Uncompressed AIFF and CAF are read by `pcmFiles.ts` in every browser, also for the accompaniment.
- Not supported: WMA, AVI, AMR and the `.mts` files of cameras.
