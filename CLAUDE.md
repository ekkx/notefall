# notefall

Browser-based piano visualizer: notes fall onto an 88-key keyboard while a MIDI plays. Users can also play live, record, edit on the canvas, convert piano audio to MIDI, and export video. Vite + React 18 + TypeScript, react-three-fiber, zustand, react-aria-components + Tailwind.

## Commands

- `npm run dev`: Vite on :5173
- `npm run typecheck`: the app and `functions/`
- `npm test`: all unit tests (pure logic, a few seconds); one file: `npx vitest run src/midi/edit.test.ts`
- `npm run build && npm run check:dist`: production build, then a check that nothing dev-only reached it

Before a change is done: typecheck and tests pass. Before a release: also build and `check:dist`.

Pushing `master` deploys to production (Cloudflare Pages). Never push or merge to it without an explicit go for that release.

## Where the details are

Rules for one area are in `.claude/rules/*.md` and load by themselves when a file they cover is read or edited. UI rules are in `src/ui/CLAUDE.md`, `src/i18n/CLAUDE.md` and `docs/design-system.md`. When planning a change before opening its files, read the area's rule file first.

`docs/internals/` holds background that is rarely needed (measurements, how a constant was tuned). Open a file there only when a rule or a task calls for it.

## Rules for the whole codebase

**Privacy**
- The user's content is processed in the browser. Three things leave it: anonymous usage events (`src/usage/`), feedback the user writes and sends (`src/feedback/`), and, while virtual hands are on, the notes of the song, where playback is and a notice that hands will be needed soon, with a random number kept in the browser (`src/hands/requestHands.ts`, `session.ts`): never audio, video, names or files.
- Usage events are a closed list with bucketed numbers: never file names, free text or error messages.
- `privacy.html` (served at `/privacy`, English only) tells users what leaves the browser and what is kept: change it in the same commit as that behavior.
- Keep the folder name `src/usage/`. A path with `analytics`, `tracking`, `telemetry` or `metrics` in it is blocked by ad blockers, and the whole app stays white.

**Time and export**
- An export steps the same scene as the live view, so both must draw the same picture. Visual code takes the time from `now()` (`audio/clock.ts`) or `audioEngine.currentSongTime()`, never from `performance.now()` or `Date.now()`.
- Integrate a rate (`phase += clamp(dt, 0, 0.1) * speed`), never `now() * speed`: a changing speed makes that jump. Reset accumulated state when `clockEpoch()` changes.
- Use seeded randomness (`notes/seeded.ts`), not `Math.random`, for anything drawn, so that a replay and an export match.
- An export never re-renders React. Per-frame values are read inside `useFrame`, not passed as props.

**Drawing**
- No look may depend on the window or export size. State pixel, texel and mip sizes at the reference height in `scene/referenceSize.ts`.
- Compose color in sRGB and convert at the end for a linear target (`scene/linearTarget.ts`), so that Bloom on and off match.
- Keep every shader within 8 attribute locations (`instanceMatrix` takes 4). Firefox can give a context with exactly 8, and a shader above that draws nothing, without an error.

**Settings** (`src/store.ts`)
- A new setting goes into `defaultSettings`. There is no version or migration: missing keys take the default and unknown ones are dropped. If a key's meaning changes, give it a new name so that old projects do not carry the old value over.
- Decide for each new key: can a keyframe hold it (`ANIMATABLE_KEYS`; never the rate of a shared phase, such as texture flow or hit-line drift; speeds of single particles are fine)? Does Reset keep it (`RESET_PRESERVED_KEYS`: timeline, clip and session keys)? Does another song clear it (`SONG_TIED_KEYS`)?
- One gesture is one undo entry.

**User-facing behavior**
- Never use `window.alert` or `window.confirm`: use `showAlert` / `showConfirm` (`ui/confirm.ts`).
- Every UI text exists in en, ja and pt-BR, each written naturally in its language. English is US English.

**Code and docs** are in English.

## Keeping these files small

Every line here is read in every session and by most subagents. Before adding one, ask whether it could be found by reading the code. If so, leave it out.

- This file: only what applies across the codebase.
- `.claude/rules/<area>.md`: what breaks if you do the obvious thing, decisions and their reasons, and where to start. No descriptions of what the code does, no default values, no history.
- A comment in the code: what a reader of that code needs.
- `docs/internals/<area>.md`: measurements and background worth keeping that are not in the code.

Write each fact in one place only. Change the rule in the same commit as the behavior it describes, and replace the old text instead of adding to it. `npm test` checks the sizes and that every rule's paths still match a file.

## License

PolyForm Shield 1.0.0 (source-available): any use except a competing product or service. See `LICENSE.md`.
