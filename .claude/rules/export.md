---
paths:
  - "src/export/*.ts"
  - "src/export/codec/*.ts"
  - "src/audio/clock.ts"
  - "src/scene/exportBridge.ts"
  - "src/video/exportFrames.ts"
  - "src/ui/Export*.tsx"
  - "src/ui/Toolbar.tsx"
---
# Export

Offline render of the timeline to WAV, MP4 or WebM. Start at `renderSongVideo` in `src/export/renderVideo.ts`; the press handler is `onSubmitExportSettings` in `src/ui/Toolbar.tsx`. The sound has its own rule, `export-audio.md`.

## Window and clock
- `computeExportTimeline` (`timeline.ts`) is the only place that decides how long a render is. Audio, video and the size estimate all use it. Change the window there, never in a renderer, or the two tracks end apart.
- The tail after the last note exists only when the song has notes. Audio or a hand video alone ends where it ends, as in live playback.
- The recorder and the Web MIDI input call `performance.now()` on purpose. They never run under the virtual clock.
- Step the scene with `r3f.advance(t)` in **seconds**. With `frameloop="never"` the `useFrame` delta comes straight from that number.

## Order in `renderSongVideo`
- **Never let the main thread wait between `enterSceneExportMode` and the first rendered frame.** An `await` on a decoder or a timer there makes Chrome return a blank or half-drawn canvas for the whole render, at random. Waits after the first frame are harmless.
- So anything async that a frame needs (hand video or background video decoder and first frame, hands motion, key meshes, photoreal look, AAC priming) is ready before the resize. A new async asset goes in the same place.
- Read `getR3FState()` only after `settleKeyboardLook()`: a look switch remakes the canvas.
- Every resource is released in the one `finally`, and only if it was acquired. Keep new ones to that pattern.
- Yield with `yieldToEventLoop()` once per frame, or Cancel clicks never arrive. `setTimeout(0)` is clamped to 4 ms, which adds more than a minute to a long render.
- Safari stops a page that is hidden for 4 to 8 minutes, and the export with it. `longExport.ts` keeps it going: the display stays awake, and the progress goes into the tab's title, because a page whose title changes may work on in the background. Do not take the title away as decoration.
- A browser can throw the drawing away in the middle (Safari does so with a page that is hidden for long): such an export ends with `picture_lost`, or it would go on with black frames. Often the context is given back a moment later: compare `contextEpoch`. An export whose picture falls to the standard look while it is prepared ends with a message too.
- What a step throws goes through `inStep`, so that the usage event says where an error without a name of its own came from.
- A video this browser cannot decode refuses the export with a message. Never leave it out silently or draw the live element instead.

## Scene in export mode (`sceneExportMode.ts`)
- A render target that follows the drawing buffer must register `onExportEnd` (`scene/exportBridge.ts`), or an export-sized target stays allocated behind the preview.
- `gl.setSize` does not reach R3F's `size`, which the Bloom composer follows, so the composer is resized separately. The same holds for anything else sized from R3F state.
- A window resize during a render makes R3F undo the export size. `ensureSize()` before every frame puts it back.
- `THREE.Clock` is stopped and the queued frames are dropped on entry. Without either, a delta turns hugely negative and the key glow becomes NaN (black keys for the rest of the video).
- The canvas is hidden during the render because compositing it costs GPU time. The picture behind the dialog is a 2D copy (`exportPreview.ts`), which must be taken in the same task as the render.

## File output (`codec/sink.ts`, `codec/muxer.ts`)
- `openExportSink` must be the first thing the Export press does, with no `await` before it: the save picker needs the user activation. A closed picker is a quiet cancel, not an error.
- The file is streamed to disk (picked file, else an OPFS temp file) so that memory stays flat at any length. The in-memory Blob is only the last fallback.
- On cancel, discard the sink before cancelling the mediabunny output. The output closes its target, and closing a file writable commits it: a file being overwritten would end up empty.
- Never remove a picked file that already had content.
- Delete a temp file, and revoke its URL, long after the download click. The browser reads large files lazily.
- Encode the audio while the frames render, not after them. The muxer holds one track's packets until the other delivers its first, so audio last keeps the whole encoded video in memory.
- **AAC priming** (MP4 only) needs the edit list and the `roll` sample group together. With the edit list alone Apple's players run 44 ms early; with neither, other players run late. An unexpected file layout is left untouched on purpose.
- Safari describes its AAC track in a way no player reads (`aacConfig.ts`): a file without sound, and no error anywhere. After a change to the muxer, open a file made in Safari with `ffprobe` or `afinfo`, not only in the app.

## Codecs
- To add one: extend `VideoCodec` (`codec/types.ts`), `VIDEO_CODECS`, the container in `createMuxer`, the size ratio in `estimate.ts`, the codec fallback order in `ExportSettingsDialog`, and the `export.codec.<id>` texts.
- Having WebCodecs does not mean having a codec: Firefox has no AAC encoder. The dialog probes each preset, and `assertEncodersSupported` checks the exact configs before any work.
- An encoder can say that it supports a config, take a few frames and never give one back (H.264 in Safari 27.0 on macOS 27). `workingVideoConfig` tries it before the scene is resized and passes over what stalls. Every wait for an encoder goes through `watchEncoder`, never a bare loop on the queue or a bare `flush()`.
- Take the audio track's config from `audioConfigFor(codec)`, never a fixed rate: Opus rejects 44.1 kHz.

## Dialogs
- After Cancel, work that cannot be stopped still reports progress. Drop it (`updateExportProgress`), or it reopens the closed dialog.
- Export and audio-to-MIDI conversion exclude each other through `useConversionJob`.

What the time of a render is spent on, and what did not help: `docs/internals/export.md`.
