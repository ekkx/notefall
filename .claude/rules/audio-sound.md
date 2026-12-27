---
paths:
  - "src/audio/sampler.ts"
  - "src/audio/sample*.ts"
  - "src/audio/pianoDescriptor.ts"
  - "src/audio/pianoSource.ts"
  - "src/audio/smoothRelease.ts"
  - "src/audio/velocity*.ts"
  - "src/audio/master*.ts"
  - "src/audio/ceiling.ts"
  - "src/audio/levelTap.ts"
  - "src/audio/eq.ts"
  - "src/audio/instrument/*.ts"
  - "src/audio/soundfont/*.ts"
  - "src/export/synth/piano.ts"
  - "src/ui/EqPanel.tsx"
  - "src/ui/MasterLevelMeter.tsx"
  - "src/ui/PianoSoundRows.tsx"
  - "src/ui/VelocityCurveEditor.tsx"
  - "scripts/prepare-bitklavier.mjs"
  - "scripts/upload-r2.sh"
---
# Piano sound: samples, levels, master bus, EQ, SoundFont

Everything between a note-on and the speakers except the room (`audio-reverb.md`). Start with `createPiano` in `src/audio/sampler.ts`. Measurements: `docs/internals/audio-sound.md`.

## One chain for live and export

- `createPiano` and `masterBus` build the same chain for the realtime and the offline context. Never add a node to only one of them.
- On an offline context set values outright, never with a ramp from the node's default, or the first notes of an export come out dull or quiet. The same goes for the first setting of a realtime node.
- An export borrows the realtime piano's files and decoded buffers. Treat them as read-only: do not change, evict or dispose them from the export.

## smplr

- `instrument/smplrBackend.ts` is the only file that imports smplr, and it does so dynamically, which keeps it out of the startup bundle. The rest of the app uses the types in `instrument/types.ts`.
- `smoothRelease.ts` patches `AudioParam` globally: a linear ramp to 0 becomes an exponential release. For a fade of your own use `setValueCurveAtTime`, or the level dips in the middle of a crossfade.
- The patch recognizes the exact call sequence of smplr's `Voice.stop`. Check it again on every smplr upgrade: if the sequence changes, releases turn linear and pedal-held notes stop at once, without an error.
- Offline, smplr needs the scheduler with infinite lookahead. Its default one runs on a timer that never fires during a render, and all but the first notes go missing.
- Regions use `pitch` with `keyRange`, not `key`, which limits a region to the sampled key.

## Samples

- Files are downloaded whole but decoded on demand, because the full set takes gigabytes decoded. Only a connected MIDI keyboard, which can send any velocity, has everything decoded.
- A note whose sample is not decoded waits for it. It is never dropped and never played with another layer or key.
- Pin what is sounding, and list what is about to play with `setWanted`. The store goes over its budget rather than evict either.
- `pianoSampleNames` must pick the sample that smplr picks. After a change to key ranges or layers run `__nfDev.verifySampleMapping()` in a dev build.
- The pedal noises are samples on pseudo-notes below A0. Keep the A0..C8 limit in `piano.start`, or a transposed song plays them.
- Noise reduction and trimming belong in `scripts/prepare-bitklavier.mjs`, never in a realtime effect.

## Changing the sample set

- Build with the script (its header has the steps), upload the new folder, then set `SAMPLE_SET` to the new hash. In the same change raise `CACHE_NAME` in `sampleCache.ts` and add the old name to the legacy list. Never overwrite a folder that is live.
- The upload is the owner's decision; do not run `upload-r2.sh` on your own.
- To try a set before the upload, point `SAMPLES_PROXY_TARGET` at a local server. The bucket's CORS allows only the production site, so dev always goes through the `/samples-cdn` proxy.
- After the release check which URLs the deployed page really loads.

## Levels over velocity

- The dynamics are those of the recording. smplr adds its own velocity curve, which cannot be switched off, so the volume of each layer cancels it.
- Loudness must rise strictly with velocity, across layer borders too. `velocity.test.ts` checks this.
- `DEFAULT_VELOCITY_CURVE` was tuned by the owner on a digital piano with these samples. Do not adjust it to make up for another change.
- Every curve from outside (drag, paste, project file) goes through `clampVelocityCurve`.

## Master bus

- The song's sound goes through `masterBus(ctx)`: the piano and the accompaniment have a limiter each, so neither pumps the other, and share one ceiling. The count-in and the export chime go straight to the output.
- At 0 dB gain the accompaniment's limiter must not touch a mastered audio file. That is why it starts above full scale.
- `DynamicsCompressorNode` adds make-up gain by itself, and the trim after the limiter takes it back. If you change a threshold, measure the make-up gain again.
- The meter shows a cut only as a neutral shadow: no warning color and no number. Its limiter reading counts only while the branch is loud, because Chrome reports a large reduction for the first sound after silence.

## EQ

- The drawn curve and the audio come from the same `sectionsOf`. Add a node type there, so that the graph always shows the real response.
- Changing the structure of the chain while playing needs the crossfade to a new chain. Only plain parameter changes may act on the running nodes.

## User SoundFont

- The file and the choice to play it are separate: switching back to the built-in piano keeps the file loaded and saved with the project.
- Loading, replacing or removing the file is one undo entry together with its settings. A file that cannot be read changes nothing.
- The velocity compensation, the pedal noises, the A0..C8 limit and the sample store are for the built-in piano only. Check `isBuiltinPiano` before adding anything that relies on its sample set, and hide its rows in the UI while a SoundFont plays.
- `parser.ts` is the only file that imports `soundfont2`.
- `AudioEngine.setInstrument` only records the choice until the piano has been built once: opening a project must not start a download.

## Settings

- No sound setting can be held by a keyframe.
