---
paths:
  - "src/transcribe/*.ts"
  - "src/projects/actions.ts"
  - "src/projects/conversionJob*.ts"
  - "src/projects/landing*.ts"
  - "src/projects/extractSound*.ts"
  - "src/ui/DropOverlay.tsx"
  - "src/ui/dropChoice*.ts"
  - "src/ui/convertClip.ts"
  - "scripts/prepare-transcribe.py"
  - "scripts/make-sound-fixtures.sh"
---
# Audio to MIDI

Piano sound from an audio or video file becomes a song, in the browser. The engine is `transcribeAudio` in `src/transcribe/client.ts`; the app side is `convertToMidi` in `src/projects/actions.ts`. Dev builds have `window.__nfTranscribe(url)`.

## What a file becomes (owner's decisions)
- No dialog asks what a file is for. Dragging shows the choices as areas of the drop overlay. Opened, or dropped without a choice, audio becomes the accompaniment and a video the hand video. Converting is always an explicit choice.
- The overlay knows only the drag's MIME type. A new file format needs the type in `dropChoice.ts` as well as the extension list (`AUDIO_EXTENSIONS`, `VIDEO_EXTENSIONS`, `SOUND_ONLY_VIDEO_EXTENSIONS`).
- Say as little as possible: no phase names, file names, codecs or models on screen. Errors are one title and five messages, chosen by what the user can do. The typed code goes to the console.

## While it runs
- The app stays usable. The only sign is a row with a × in the loading island, and its bar must keep moving (`createSteadyProgress`).
- One conversion at a time, and none during an export, a take or the hand video setup (`conversionBlocked`).
- It cancels itself silently when another project or song is opened, a take starts or its source clip goes away.

## Landing (`projects/landing.ts`)
- The result waits for the hand video setup, a running save and audio still being read.
- If the user changed something meanwhile that the new song would discard, ask first. Changes to the look stay and are not asked about. A new setting tied to the song belongs in these lists too.
- Song and sound land in one step with no `await` between them, so decode the sound ahead (`prepareUserAudio`, then `setPrepared`).
- A file from outside starts a new, unsaved project. Otherwise Cmd+S would overwrite the project that was open. A clip converted on the timeline stays in its project.
- Under a clip, the notes take the clip's offset and trim, keyframes stay and speed changes reset. Read the clip's position at landing: it may have moved.
- The original sound goes to the accompaniment lane muted, so unmuting compares the two. If that fails, the lane stays empty and only the console says why.
- Convert the audio lane from its decoded buffer, not from the file, so the notes cannot sit beside the sound.

## Engine
- Load `client.ts` and `extractSound.ts` with a dynamic `import()`, or the app's main chunk grows.
- **WebGPU needs `preferredLayout: 'NCHW'`.** With the default layout onnxruntime computes wrong values without an error. `selfCheck.ts` compares known values before trusting it, and any failure starts over on WebAssembly in a new worker.
- A worker does one run and is then terminated. That is what frees its memory and what stops the work on cancel.
- `frontend.ts`, `decode.ts` and `stitch.ts` follow the source of the Transkun package exactly. Do not tidy the arithmetic; the notes are meant to match its command line.
- `SCORE_TRACKS` and `maxNumPendingDispatches` are trade-offs between memory and stalls of the app's own frames. Read `docs/internals/transcribe.md` before changing them.

## Model files
- Names carry a content hash and are immutable on the CDN. `scripts/prepare-transcribe.py` makes them; `VITE_TRANSCRIBE_URL` points at files that are not uploaded yet.
- The WebAssembly file comes from the CDN too, because it is over the 25 MiB limit of a Pages asset. Keep the resolve condition in `vite.config.ts` that stops Vite from emitting it.
- Updating onnxruntime-web means preparing and uploading its WebAssembly again (a test compares the hash), then checking WebGPU again.
- New networks need new expected values in `selfCheck.ts`, made on WebAssembly.

## Decoding (`decodeSound.ts`)
- Times must be on the clock the app plays that file with, or the notes sit beside the sound. Audio files go through `decodeAudioData`, as the accompaniment does. Videos and long files go through mediabunny in a worker, on the `<video>` element's timeline.
- The two differ in the silence encoders put in front (MP3) and in where a transport stream's clock starts. After touching this, check every format with the click files from `scripts/make-sound-fixtures.sh`, in Safari too.
