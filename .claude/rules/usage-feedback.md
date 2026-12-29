---
paths:
  - "src/usage/*.ts"
  - "src/projects/songOpened.ts"
  - "src/hands/loadedUsage.ts"
  - "src/export/cause.ts"
  - "src/feedback/*.ts"
  - "src/ui/FeedbackDialog.tsx"
  - "functions/**/*.ts"
  - ".github/ISSUE_TEMPLATE/*.yml"
---
# Usage events and feedback

Two of the three things that leave the browser; the third is the notes for the virtual hands (`hands.md`). What may be sent, and why the folder is called `usage`, is in the root `CLAUDE.md`.

## Usage events (`src/usage/`)
- `UsageEvents` in `events.ts` is the whole list, with every allowed value. Properties are enums, flags or the buckets defined there, never a raw count that could identify a song. Do not widen one to `string` or `number`.
- An event is there for a decision. Name the question it answers before adding one; otherwise leave it out.
- An error is sent as a fixed code (`context`, `cause`), never as its message. Map unknown errors to `other`; a code taken straight from an error object can hold any text.
- Send an event where the action is carried out (`store.ts`, `projects/actions.ts`, `audio/recordControl.ts`), not in each button, so that menus and shortcuts count alike. One user action is one event: a committed edit, not each step of a drag. A drag ends on previews, so it is counted where it takes its undo snapshot, and a held key counts once.
- What can happen again and again in a visit goes through `trackOnce`.
- An edit of the settings is counted once, when `endSettingsEdit` commits it. Code that edits settings on its own passes `{ counted: false }`.
- `song_opened` goes through `trackSongOpened`. A new way for a song to arrive needs a new `SongSource` and that call, or it is not counted at all.
- `analyticsEnabled()` is the only gate, checked on every send, so that opting out or Do Not Track works at once. Do not cache it or check elsewhere.
- Without a key, or in a dev build, `posthog-js` is not even imported. Keep the import dynamic and inside its `try`: blockers stop it, and the app must not notice.
- Automatic capture, page views, session recording and `identify()` stay off, and storage stays `localStorage`. With cookies the site would need a consent banner. An option of `posthog-js` that is left out can follow a switch in the PostHog project: set it to `false` in the code.
- Keep the values of existing properties when formats are added (`mp4_av` and `mp4_video` are older than WebM), so that figures stay comparable over time.
- To see events, make a production build with a made-up `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST` pointing at a local server that prints what it gets. The real key sends real events.

## Feedback form
- Reports become public GitHub issues. The device block must be visible to the user, can be left out, and never holds anything about their songs, files or settings.
- `src/feedback/report.ts` and `functions/api/report.ts` share the field names and length limits by hand. Change both.
- GitHub's own form is the fallback when the server is missing or not configured. It is filled in through the `environment` field of `.github/ISSUE_TEMPLATE/*.yml`: keep that id and the file names.
- The dev server answers `/api/report` with `index.html`, so `submitReport` checks the content type before it reads JSON.
- The server treats every field as hostile: it cuts lengths, defuses mentions and checks the origin, a hidden field and Turnstile. A new field needs the same.
- Without `TURNSTILE_SECRET` the server skips the spam check, and without `VITE_TURNSTILE_SITE_KEY` the client shows no widget. Set both or neither: with only the secret, every report is refused.
- Secrets live in the Cloudflare Pages project, listed at the top of `functions/api/report.ts`. Never put one in a `VITE_*` variable: those are in the bundle.
