# Export: measurements

Background for `src/export/`. The rules are in `.claude/rules/export.md` and `export-audio.md`. Bitrate ratios behind the size estimate are in `src/export/estimate.ts`.

## Where the time goes (video)
- The frame loop is bound by the GPU. The CPU part of `advance` is 1.5 to 5 ms per frame, `new VideoFrame` 0.1 ms, and the encoder overlaps the render: a 4K pass that only renders takes as long as one that renders and encodes.
- So a deeper encode queue, fewer yields or other encoder options do not make it faster.
- With Bloom on, the largest single cost was the extra scene render that feeds the glow (`BloomSourcePass`). It is there on purpose: the glow has to be worked out at the reference size. That share was measured when the pass still ran at the preview's size, so measure again before relying on it.
- Hiding the canvas saves 3 to 4 ms of GPU time per 1080p frame: 7 % of the render with Bloom, 15 % without (runs interleaved).
- The preview copy behind the dialog costs 0.1 to 0.8 ms per copy at 1080p / 4K, once every few seconds. No change per frame could be measured.

Dev builds, for A/B timing: `window.__nfExportShowCanvas = true` keeps the canvas shown, `window.__nfExportNoPreview = true` turns the copy off, `window.__nfExportBudget` (bytes) forces a small sample budget, `window.__nfExportStats` holds the sample store's counters of the last render.

## Voices in slices (audio)
200 s of the Schubert demo: 218 s with all voices made up front, 10 s in 5 s slices. The outputs agree to float rounding.

## AAC priming
macOS Chrome's encoder puts 2112 samples (44 to 48 ms) of silence in front of the sound. Without a correction, ffmpeg and Chrome play the sound that much late.

## MP4 header space
A streamed MP4 reserves room for its header in front of the media. It is sized from the packet counts: one video packet per frame, and audio at 512 samples per packet plus a third. What is not used stays as a `free` box.
