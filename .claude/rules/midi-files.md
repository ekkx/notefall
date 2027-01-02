---
paths:
  - "src/midi/parse.ts"
  - "src/midi/serialize.ts"
  - "src/midi/smf.ts"
  - "src/midi/readSong.ts"
  - "src/midi/patchSong.ts"
  - "src/midi/asWritten.ts"
  - "src/midi/timeMap.ts"
  - "src/midi/smfFixture.ts"
  - "src/midi/midiFile.test.ts"
  - "src/projects/songFile.ts"
  - "src/projects/songFile.test.ts"
---
# MIDI files: opening and writing back

People use the app to edit MIDI files from other programs. Whatever such a file holds must still be there after an export, also what the app never shows. So a song keeps its file (`ParsedSong.source`), and writing means changing the edited notes inside that file (`patchSong.ts`), never building a new one from the song.

## Rules
- A file without edits is written byte for byte, a track without edits too. Do not tidy anything on the way: odd lengths, unmatched note-ons and unknown chunks stay.
- Opening and writing read the file through the same `readSong`. Its order of notes is the notes' ids, and that is how a note finds its two events again. A second reader would sooner or later pair them differently.
- `nextNoteId` never gives out an id of the file's own notes, also not of deleted ones. Otherwise a new note is written as if it were the old one, moved.
- Compare times with the file's own before converting them. Only a time that differs goes through `tickAt`, and always with the old tick as `near`, or a note moved away and back ends up elsewhere.
- Everything that makes a song from another one spreads it (`{ ...song, notes }`), or `source` is lost and the export silently falls back to notes and pedals.
- The file's bytes are never changed, copied per edit or hashed. `dirty` does not look at them. They never leave the browser: what goes out or to a worker is built field by field, never a song or a spread of one.
- Where a note lands in a file is decided in `asWritten.ts` only, for both kinds of song. `asSaved` there foretells the notes a saved song comes back with, and the hands are asked for with those, so a rounding of its own in a writer costs every reopened project its hands. A different rounding also makes hands that were stored for known songs unfindable.
- Pedals cannot be edited, so with a `source` they are already in the file. Do not write them from the song.
- A song without a `source` (recorded, drawn, converted from audio) is built new by `serialize.ts`. Pass `ownFile: true` to `parseMidi` for a file the app wrote itself, or it counts as one from outside.
- Speed changes, clip offset and trim, and transpose are not part of a MIDI export.

## Track numbers
- `NoteEvent.track` is not the track of the file. A track of the file is split by program and channel, and the first one is left out when a format 1 file has no notes in it. `@tonejs/midi` did this, colors in saved projects are keyed by the result, and the tests compare with it on random files. Do not improve it.
- An edited file no longer gives the same numbers by itself (a track lost its notes, a note moved past a program change). A project therefore saves `songMap` beside `song.mid`, and `readSong` follows it. Its presence also says that the file came from outside.
- `links` in the map name the two events of a note where the usual pairing would choose others. They are written only when needed.

## When something cannot be read
- `readSmf` throws on anything it does not understand completely, because writing it back could damage it. `parseMidi` then opens the file with the library, without a `source`, and warns in the console.
- `patchSong` reads its result again before handing it out. If that fails, the export falls back to notes and pedals, with a warning.
