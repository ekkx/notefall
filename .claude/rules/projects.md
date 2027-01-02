---
paths:
  - "src/projects/actions.ts"
  - "src/projects/io.ts"
  - "src/projects/types.ts"
  - "src/projects/songFile.ts"
  - "src/projects/recent.ts"
  - "src/projects/launchQueue.ts"
  - "src/midi/noteHands.ts"
  - "src/audio/userAudio.ts"
---
# Projects: open, save, load

Everything the menu, the shortcuts and a drop do with files. Start at `src/projects/actions.ts`; the zip and the file dialogs are in `io.ts`, the manifest in `types.ts`.

## Saving
- Projects are files on the user's disk (`.nfz`, a zip), not IndexedDB. Browsers drop IndexedDB without warning (cleared site data, private mode, Safari's expiry), which is not acceptable for creative work. IndexedDB holds only the handles of recent files, the recorded takes and hands that can be made again.
- Saving is explicit only: no autosave. Undo history is not saved.
- Safari and Firefox have no file handles, so there Save is a download each time. Do not assume `currentFile.handle` exists.
- Opening a MIDI file never makes it the save target: Save always writes `.nfz`.
- After any `await` in a save, check `savedSessionOpen` before touching `currentFile` or `dirty`. Another project may have been opened while the file was written. Hand `markClean` the state the file was made from, because editing goes on meanwhile.
- The song goes in and out through `songFile.ts`. How its MIDI file is kept whole and what `songMap` is for: `midi-files.md`.
- Hands and fingers have no place in a MIDI file. They are saved in `manifest.noteHands` and matched back by pitch and start time, which must be the time as written: a note is moved to a tick of the file.
- The virtual hands made for the song are saved with the notes they were made for (`assets/hands.bin`), so opening the project needs no request. What the server chose lives only there, never in `noteHands`. Hands that arrive do not make the project dirty.

## `dirty`
- It compares the content with the last save, so undoing back to the saved state is clean again. Opening a file starts clean, except a MIDI over a project file: the file still holds the old song.
- State outside the store (images, audio, video, SoundFont) is not in that comparison: call `markDirty()` after the user changes it.
- Loading a project must not mark it dirty. Use the `setFromBytes` / `clearFromLoad` paths of those stores, not `setFromFile`.

## Actions
- An action returns `ok`, `cancelled` or `error` with a text for the user. The technical cause goes to the console (`failed`), never into the message.
- A MIDI has one loader, behind `openProject` / `openProjectFromFile` (menu, shortcut, drop, installed app). Never load a file's song from a component: the name, `dirty` and the question went missing that way.
- The question about discarding unsaved work lives inside the action, so menu, shortcut and drop all ask it. In Open… it comes after the file dialog, because audio, video and SoundFonts are added to the session and need no question.
- Pick files with `pickFile`. Safari never delivers a file from an input that is not in the document.
- Demos open without a `currentFile` and stay out of the recent files.

## Loading a song
- Another song: `setSong(song, { resetTimeline: true })`, which clears what belongs to the old timeline (`SONG_TIED_KEYS`) and keeps the look. Putting the same song back (a cancelled take): without the flag.
- Audio or a hand video placed before any song exists stays where it is when a song arrives.
- `setSong` does not reach the engine. Call `audioEngine.loadSong` / `unloadSong` and stop the transport as well.
- Work that ends after another load must be dropped: compare `songLoadId`.

## Settings of older projects
- `loadSettings` copies only known keys. A plain spread would write removed keys back on the next save.
- The few conversions for old projects (master gain, hand brightness, the reverb rooms, a damaged velocity curve) are there too. Add one only when the default would be wrong.

## Adding a file to the project format
- Touch all of: `ProjectManifest` and `Project` (`types.ts`), `pack` and `unpack` (`io.ts`), `buildProjectFromState`, `applyOpenedProject` and `newProject` (`actions.ts`).
- Make it optional. A missing or broken asset opens the project without it; only a missing song is an error.
- Clear the store before loading, so that a broken asset cannot leave the previous project's on screen.
- A video this browser cannot decode is kept, so that Save writes it back.
- Store video and other large files with `level: 0`. Compressing them on the main thread freezes the save.
