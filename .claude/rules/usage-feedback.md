---
paths:
  - "src/usage/*.ts"
  - "src/feedback/*.ts"
  - "src/ui/FeedbackDialog.tsx"
  - "functions/**/*.ts"
  - ".github/ISSUE_TEMPLATE/*.yml"
---
# Usage events and feedback

The only two things that leave the browser. What may be sent, and why the folder is called `usage`, is in the root `CLAUDE.md`.

## Usage events (`src/usage/`)
- A new event is added to `EventName` in `events.ts`. Its properties are enums, flags or buckets (`noteBucket`, `durationBucket`, `pinCountBucket`), never a raw count that could identify a song.
- `error_surfaced` carries a short fixed `context`, never the message.
- Send an event where the action is carried out (`store.ts`, `projects/actions.ts`, `audio/recordControl.ts`), not in each button, so that menus and shortcuts count alike. One user action is one event: a committed edit, not each step of a drag.
- `analyticsEnabled()` is the only gate, checked on every send, so that opting out or Do Not Track works at once. Do not cache it or check elsewhere.
- Without a key, or in a dev build, `posthog-js` is not even imported. Keep the import dynamic and inside its `try`: blockers stop it, and the app must not notice.
- Automatic capture, page views, session recording and `identify()` stay off, and storage stays `localStorage`. With cookies the site would need a consent banner.
- Keep the values of existing properties when formats are added (`mp4_av` and `mp4_video` are older than WebM), so that figures stay comparable over time.
- To see events, make a production build with `VITE_POSTHOG_KEY` set. That sends real ones.

## Feedback form
- Reports become public GitHub issues. The device block must be visible to the user, can be left out, and never holds anything about their songs, files or settings.
- `src/feedback/report.ts` and `functions/api/report.ts` share the field names and length limits by hand. Change both.
- GitHub's own form is the fallback when the server is missing or not configured. It is filled in through the `environment` field of `.github/ISSUE_TEMPLATE/*.yml`: keep that id and the file names.
- The dev server answers `/api/report` with `index.html`, so `submitReport` checks the content type before it reads JSON.
- The server treats every field as hostile: it cuts lengths, defuses mentions and checks the origin, a hidden field and Turnstile. A new field needs the same.
- Without `TURNSTILE_SECRET` the server skips the spam check, and without `VITE_TURNSTILE_SITE_KEY` the client shows no widget. Set both or neither: with only the secret, every report is refused.
- Secrets live in the Cloudflare Pages project, listed at the top of `functions/api/report.ts`. Never put one in a `VITE_*` variable: those are in the bundle.
