---
paths:
  - "src/hands/storedHands.ts"
  - "src/hands/storedHands.test.ts"
  - "src/hands/handsKeeper.ts"
  - "src/hands/madeBefore.ts"
  - "src/hands/requestHands.ts"
---
# Hands that were made before

## In the browser

Before the keeper asks for hands (`find` in `handsKeeper.ts`), it looks in this browser's store (`storedHands.ts`). What was made for exactly these notes plays without a request.

- Nothing may depend on the store: it can be empty, full, blocked or silent at any time, and then the next request makes up for it. Wait for it only through `find`.
- It holds no names and no notes, only a hash of what was asked for. Keep it so: what the privacy page says stands on it.
- Hands of an older kind there, or without a head, are made anew when the song opens (without a head: asked once), and stay if that fails, without a word. Hands in a project file are never made anew by themselves and are not put here.
- What the newest kind is, the app learns only from answers it gets anyway (`kind`, kept with each entry). No request just to ask for it, and no number for it in the code.
- Recorded takes share the browser's room and cannot be made again: leave them `SPARE`.

## At the server

The server has the hands of whole songs for a while, whoever they were made for. The app looks there (`madeBefore.ts`) while it fetches the token, and asks for the song only if they cannot be had, for whatever reason.

- Looking needs no token and is no song of the day: it also goes out after a refusal, and when the check fails. It asks `wanted` first, like everything that goes out.
- The name of such hands and the key that opens them are worked out from the columns that are sent, by the server in the same way. A change on one side alone finds nothing any more and says nothing: the sample in `madeBefore.test.ts` is the server's.
- Edited parts are not there.
