# Hand video: accuracy and speed of the detector

Rules are in `.claude/rules/hand-video.md`; the method is described in the comments of `src/video/autodetect/` (`worker.ts`, `track.ts`, `drift.ts`). Distances are in white-key widths. Most figures come from one 18-minute 1080p HEVC video.

## Accuracy
- Working at 960×540 is as accurate as at 1280×720 and about a third faster.
- Fitting only the black keys leaves a smooth error of about 0.12 along the keyboard: they stand higher than the white keys, and a real lens is not a pure r³ bend. Refitting with the seams between the white keys brings it to about 0.03.
- With one confirmed placement and no tracking, the video was up to 0.13 off. The camera settles during the first minute and then creeps by about 0.07.
- With tracking, the written keys follow the samples to 0.02 on average and 0.04 at most. Jitter stays around 0.003.

## Speed
- Tracking the 18 minutes takes about 15 s on 3 workers (244 s before it was split up and sampled sparsely). The app's frame rate does not change, also while playing.
- About 70 % of the workers' time is the fit and about 10 % is decoding. A WebAssembly port was judged not worth it.
- Asking for keyframes only, where the file has them often enough, avoids decoding the frames between them.
