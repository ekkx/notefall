---
paths:
  - "src/dev/**/*.ts"
  - "src/main.tsx"
  - "src/scene/perfFlags.ts"
  - "src/scene/perfKnobs.ts"
  - "src/hands/entranceTune.ts"
  - "src/demos.ts"
  - "scripts/check-dist-dev.mjs"
  - "vite.config.ts"
---
# Dev tools

Only in dev builds. `Ctrl+Alt+D` or `?dev=1` / `?dev=0` switches them, and the choice is remembered. Start in `src/dev/mode.ts` (switches) and `src/dev/panel.ts` (the panel).

## Keep them out of production
- Put every flag, storage key and `window.__nf*` handle behind a literal `import.meta.env.DEV` in the same statement or block. A check through another constant (`REAL`, a helper's return value) is not removed from the build.
- Never read a URL parameter outside such a branch.
- Import `src/dev/boot`, the panel and prototypes only through a dynamic import behind that check, as `main.tsx` does. A static import leaves their modules in the bundle.
- Name globals `__nf…` and storage keys `nf:dev:…`: that is what `npm run check:dist` finds. For flags it only sees the text `?name=` or `&name=`, not `get('name')`, so also add a pattern to `scripts/check-dist-dev.mjs` for a new kind of flag.

## No audio
- It is on by default with dev tools: playback, key glow, particles and hands run without loading the piano or making a sound. If the app is silent in dev, look here first.
- `audioEngine.isReady()` is also true in this mode. Use `hasSampler()` to ask whether the piano is really loaded.
- New engine code that needs the piano has to handle `devNoAudio()`, or the timeline stops without samples.

## Trying things out
- Panel values and most URL flags are remembered in this browser (`nf:dev:*` in localStorage), and the flags keep working with the dev tools switched off. Before judging a look or comparing with production, clear them.
- `?real=1` / `?real=0` forces the keyboard look for this browser and stays until `?real=auto`. The project's setting does not change.
- An export ignores the panel's performance knobs.
- In dev the photoreal code is loaded from the start. That it loads on demand can only be checked in a production build.

## Test songs
- `Test - *.nfz` files are local and stay out of git. Dev tools list them under File > Demo Songs; the dev server finds them in the main checkout, also from a worktree (`NF_TEST_SONGS_DIR` points elsewhere).

## Dev server
- Samples, hand files and models go through the `/samples-cdn` proxy, because the CDN allows only notefall.app. `SAMPLES_PROXY_TARGET` points it at a local folder server.
- A worktree with a symlinked `node_modules` needs `NF_VITE_FS_ALLOW` with the other checkout's path.
