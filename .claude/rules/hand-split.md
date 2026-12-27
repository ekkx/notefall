---
paths:
  - "src/hands/split.ts"
  - "src/hands/effectiveHands.ts"
  - "src/hands/AutoHandsDriver.tsx"
  - "src/hands/trackHands.ts"
  - "src/hands/trackHands.test.ts"
  - "src/midi/noteHands.ts"
  - "src/ui/look/HandsRow.tsx"
---
# Which hand plays a note

Every song note has an effective hand, used by the by-hand coloring and the virtual hands. Entry: `effectiveHand` in `src/hands/effectiveHands.ts`.

- Order: the note's own `hand` (set by the user in the selection card, or loaded from the project), then `handsSource`: the automatic plan, or the MIDI tracks.
- Never write a planned or track hand into the song. The saved MIDI and project hold only what the user set.
- `NoteEvent.hand` is only the user's own choice and is often empty. To show a hand, use `handOfNote(id)` or `effectiveHand`. It is undefined while the plan is not ready, and for live notes.
- `tracks` works only for a song with exactly two note tracks. With any other song it behaves like `auto`, and the "Hand split" row is hidden. Tracks are used only when the user asks for it, because two tracks are often voices or staves, not hands.
- The plan needs no data download, runs in a Worker and must not block playback or editing. `AutoHandsDriver` makes it only while the by-hand coloring needs it.
- A plan belongs to the song's `tracks` object, which note edits keep. An edit that replaces `tracks` drops the plan.
- The plan and the virtual hands must get the same notes (`mapSongNotes`) with the user's own hands fixed, so that colors and hands agree.
- `midi/noteHands.ts` must not import the store: the store imports the color code that reads hands. The store registers the song and the fallback instead (`setHandSongSource`, `setHandFallback`).
- Hands and fingers have no place in a MIDI file. They travel in the project manifest and are matched back by pitch and start time, which relies on notes of one pitch never overlapping. Edit helpers must spread the old note (`{ ...n, ... }`), or its hand and finger are lost.
