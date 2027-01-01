---
paths:
  - "src/audio/engine.ts"
  - "src/audio/pedal*.ts"
  - "src/audio/softPedal.ts"
  - "src/audio/midiInput.ts"
  - "src/audio/useMidiInput.ts"
  - "src/audio/playback.ts"
  - "src/audio/preview.ts"
  - "src/audio/startContext.ts"
  - "src/audio/click.ts"
  - "src/audio/record*.ts"
  - "src/audio/useRecorder.ts"
  - "src/export/synth/schedule.ts"
  - "src/ui/shell/InputIsland.tsx"
  - "src/ui/shell/TakesPopover.tsx"
---
# Audio engine, pedals, live input, recording

How notes are scheduled, held and captured. Start in `src/audio/engine.ts`; its offline counterpart is `src/export/synth/schedule.ts`.

## Live and export together

- `scheduleSongNotes` repeats for the export what `tick()` does live. Change both when you touch trim, transpose, velocity, pedals or note-off, and put shared math in one module, as `pedalDepth.ts`, `pedalFade.ts`, `softPedal.ts` and `pedalNoise.ts` do.
- A new audio setting is wired in four places: the first push and the subscriber in `ui/Layout.tsx`, the replay in `engine.init()` (the piano may be built later or rebuilt), and the export: `applyPianoSettings` in `export/synth/piano.ts`, or `scheduleSongNotes` for what acts per note. Miss the last one and only the export sounds wrong.
- In the silent export pass `tick()` only emits listener events. Nothing in it may touch the piano, the held voices or the auto-stop while `silent` is set.

## Time and scheduling

- `currentSongTime()` is timeline time; `note.time`, pedal events and the MIDI trim are MIDI time. Always convert through the speed map and the clip offset, and never compare the two directly: they agree only at constant speed.
- `tick()` has two drivers: `useFrame`, and a worker timer for hidden tabs, where animation frames stop. Do not move scheduling into the render loop.
- Give every voice its own `stopId`. smplr defaults to the MIDI number, so with repeated notes stopping one cuts off the next. Keep the song, live and preview prefixes distinct.
- Keep the start lookahead shorter than the stop buffer. A stop that lands before its note's start cancels the note, and it is dropped without an error.
- Call `startAudioContext()` inside the user's gesture, before any `await`. Safari refuses it later and the session stays silent. The song clock holds while the context is not running, or every overdue note would sound at once.
- Previews are dropped while the piano loads, never queued: a queue plays as one loud chord when loading ends.

## Playback state

- A start that has to await takes `startTicket()` first, or it starts in the middle of what came after. `pause`, `stop`, another song and an export take it back by themselves; anything else that takes the transport calls `dropPendingStart()`.
- After an edit call `updateSong`, not `loadSong`. It releases only the notes that changed, so the others still get their note-off and no key stays lit.
- `pause()` silences the audio but keeps the visual state on purpose: pausing freezes the picture.
- `addKeyListener` fires for the song and for live input, `addLiveListener` only for what the user plays, and `triggerPreview` fires neither, so an editor preview lights no key and is not recorded.

## Sample prefetch

- A song note must never wait for its sample. Any setter that changes which samples the song needs, or when, has to call `prefetchSong(true)`.
- `prefetchSong` must work out the pitch and velocity of a note exactly as `tick()` does, or it decodes the wrong layer and the note comes late.
- Touch, mouse and PC keyboard all send `FIXED_LIVE_VELOCITY`, so one velocity layer is kept decoded for them. An input with a new velocity needs its own prefetch.
- To check, play a song with dev tools on and "No audio" off: Samples in the dev panel must show 0 late and 0 dropped notes.

## Pedals

- Sustain is a value from 0 to 1 everywhere (song, live input, recordings), never a boolean, so half pedaling survives. A 0/127 pedal must behave exactly like a plain threshold.
- smplr counts a voice held by the pedal as already stopping, so `piano.stopAll()` skips it. Every path that empties `pedalHeld` must release its voices (`flushPedalHeld`, `PedalFade.letGo`), or they ring on.
- A note fading under the dampers is caught when the pedal returns (`pedalFade.ts`), so it stays in `pedalHeld` until its release is over. Only entries with `fade.lift > 0` are held: the end of the song must not wait for the others, and they have sent their note-off.
- `tick()` runs key-ups and pedal moves in the order of the song, and passes the time each one had. With the tick's own time live and export differ by what a voice loses in a tick.
- The song's pedal and the user's pedal are tracked apart. Muting the song's pedal must not affect the user's.
- Taking over a pedal state (seek, restart, a device that went away) uses the noise tracker's `sync`, not `feed`, so that catching up makes no pedal noise.
- The soft pedal is read once, at the note-on. Sostenuto (CC66) is kept only so that it survives a MIDI round trip; it is never sounded.

## Web MIDI input

- The user picks the one device to listen to; nothing connects by itself. Access is requested when the MIDI menu is first opened, not at startup.
- Firefox has no hot-plug: it lists ports again only when `requestMIDIAccess()` is called again. Hence the refresh on menu open and on window focus. Do not rely on `statechange` alone, and do not poll.
- A refresh can return a new `MIDIAccess`. Move the handler of the active device to it, or release its notes and pedals if the device is gone.
- Chrome keeps unplugged ports in its map: list only inputs whose state is `connected`.

## Recording

- `toggleRecord()` is the only way to start or stop a take. The button and the shortcut share it.
- Record unloads the song but keeps the audio and the hand video. If the take ends empty or the count-in is canceled, the song and its unsaved state must come back: an accidental press must not lose work.
- Do not call `setSong(null)` when no song is loaded: it takes the current state as saved and clears the undo history, so unsaved audio or look changes lose their warning.
- A take loads by itself when it stops and counts as unsaved work.
- Takes are marked as read when the list closes, not when it opens, so the user can see what is new.
- Stored takes can be old: `pedal` events may have only `down`, and `read` may be missing.
- IndexedDB may fail or be empty. Recording has to work from memory alone.
