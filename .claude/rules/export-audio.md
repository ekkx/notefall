---
paths:
  - "src/export/synth/*.ts"
  - "src/export/renderAudio.ts"
  - "src/export/exportAudio.ts"
  - "src/export/sampleRate.ts"
  - "src/export/wav.ts"
---
# Export: sound

The song rendered in an `OfflineAudioContext`. Start at `renderSongAudio` in `src/export/renderAudio.ts`; the notes are scheduled in `synth/schedule.ts`.

## Same sound as live
- `scheduleSongNotes` is the offline twin of the engine's tick (`src/audio/engine.ts`): lookahead, stop buffer, trim, transpose, velocity curve, soft pedal, half pedal, pedal noise. A change to one side needs the same change on the other.
- The effect chain is shared (`createPiano`). A new sound setting must also be applied in `applyPianoSettings` (`synth/piano.ts`), before any note is scheduled.
- Piano and accompaniment both go through the context's `masterBus`, as live.
- Live notes, loop and playback rate are not rendered.

## Scheduling
- **Every start goes through `defer`**, which makes voices in slices as the render reaches them. Voices made up front are walked by the render thread on every block, which is many times slower for a whole song.
- Pass `defer` the names of the samples that the start will play. The render waits only for those: a voice without its buffer is silent in the file (`store.stats.dropped` must stay 0).
- Firefox has no `OfflineAudioContext.suspend()`, so there all slices are made before the render. Keep that branch.
- Shift every scheduled time by `RENDER_LEAD`. Chrome's limiter is up to 10 dB low for the first 100 ms of a context, so the render starts early and the lead is cut off at the end.
- The rendered window is in timeline time, notes and pedals are in MIDI time. Convert with the speed map before comparing, or the pedal lifts early in a sped-up song.
- The pedal is not cut at the end of the song or trim: it keeps sustaining through the tail, as live.

## Sample rate and cancel
- `sampleRate.ts` decides the rate. It follows the realtime context when that runs at 44.1 or 48 kHz, so the piano's decoded buffers can be shared instead of decoded again.
- An export only borrows the realtime piano's samples. It must not change or dispose of them.
- `startRendering()` cannot be stopped. Race it with `raceWithAbort` and dispose the piano on abort, which cuts the graph; otherwise the abandoned render keeps the CPU busy and can block a reload.
