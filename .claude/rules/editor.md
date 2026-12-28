---
paths:
  - "src/scene/EditTools.tsx"
  - "src/scene/selectionBounds.ts"
  - "src/midi/edit*.ts"
  - "src/notes/FallingNotes.tsx"
  - "src/audio/preview.ts"
  - "src/ui/SelectionCard.tsx"
  - "src/ui/EditIntro.tsx"
  - "src/ui/placeBeside.ts"
  - "src/ui/useGlobalShortcuts.ts"
---
# Note editing on the canvas

Edit mode is on whenever nothing plays or records, even without a song (the first added note creates one). Gestures on empty space are in `src/scene/EditTools.tsx`, gestures on a note in the pointer handlers of `src/notes/FallingNotes.tsx`, keys in `src/ui/useGlobalShortcuts.ts`. The edits themselves are pure functions in `src/midi/edit.ts`.

## Gestures (owner's decision, keep them)

| Target | Input | Action |
|---|---|---|
| Note | click / drag | select / move the selection |
| Note | Cmd+click, Alt+click | toggle in the selection, split |
| Note | right-click | delete that note only, even inside a selection |
| Note | double-click | open the selection card |
| Note end | drag | resize; on a selected note, the same end of every selected note |
| Empty, above the hit line | click / drag | add a note / and place it |
| Empty | Cmd+drag, right-drag | add to the selection by rectangle, erase |
| Selection | Delete, Esc, arrows | delete, clear, nudge |

- There is no context menu on notes. Deleting shows no toast; Cmd+Z brings the notes back.
- `fallDirection` flips time on screen. Arrow keys and drags move notes the way they look, so up is later or earlier depending on it, and so is which end of a note is its start.
- Alt + drag, Cmd / Ctrl + wheel and, while its bar is open, every press belong to the camera (`.claude/rules/camera.md`).
- Seen from behind the piano, arrow keys and texts are turned to what the screen shows (`scene/freeCamera.ts`).

## Undo
- A single edit: `applySongEdit(next)`.
- A drag: `pushUndoSnapshot(songBefore)` once, then `setSongPreview` per move. Push at the first real change, not at pointer down, or a plain click leaves an empty undo entry.
- Compute every preview from the song at the start of the gesture, not from the last preview. The clamps depend on it.
- `dirty` needs nothing from a gesture. `setSongPreview` marks the project unsaved at once and compares it with the last save when the previews pause. Never compare per move: it reads every note.
- The empty song under the first drawn note goes in with `sameProject`. A plain `setSong` would make unsaved settings count as saved.

## Notes are solid
- Two notes of one pitch never overlap in time. Saved hands and fingers find their notes again through this (`midi/noteHands.ts`).
- Moves and resizes stop at a neighbor. A group is limited as a whole by its most constrained note, so its shape is kept.
- A pitch change collides only with notes that overlap in **time**. Checking the pitch alone would block most drags, since the same pitch occurs all over a song.
- A new note is the exception: it wins, and the notes under it are clipped. Only those: a file with several instruments has overlaps all over, and an edit elsewhere must not cut or drop them.
- Build a changed note by spreading the old one (`{ ...n, time }`), or its hand and finger are lost.

## Sound while editing
- Gesture handlers start with `if (!audioEngine.isReady())`: load the samples and ignore the click. The overlay that blocks clicks while loading does not cover the click that starts the load.
- `previewNote` stays synchronous and drops notes until the samples are ready. Queued ones once all sounded together when the load ended.

## Selection card and first-pause intro
- The card belongs to one `selection` Set (`selectionCardFor`) and closes as soon as the store holds another. An edit from the card must leave the selection Set alone, or the card closes.
- Any press outside the card closes it; the selection stays.
- Where notes are on screen comes from `scene/selectionBounds.ts`, which uses the resolved settings because keyframes can move the notes. Cards beside notes are placed with `placeBeside`, and never cover the notes when there is room.
- The intro is one card, shown once ever, with no further steps. It is marked as seen only when it is really shown: without a suitable note it waits for a later pause.
- The intro must not open over the hand video setup, the camera's bar, a take or a count-in.
- The dimming has a real hole at the note, so a press there reaches the canvas. Do not replace it with a transparent area.
