# notefall

A piano visualizer that runs in the browser. Load a MIDI file, or convert a
piano recording to MIDI, and the notes fall onto a 3D keyboard as the song
plays. Optional virtual hands (beta) or your own hand video can play along. The
sound is a sampled Steinway D grand.

You can also record from a MIDI keyboard, fix the notes on screen, and save the
result as a MIDI file or a video. Or just play: a MIDI keyboard, PC keys, mouse
or touch light up the scene without a file.

notefall is free, with no account and no watermark on exported videos.

<p align="center">
  <img src=".github/screenshot.jpg" alt="notefall playing a fast passage of Chopin's Piano Sonata No. 2 in the photoreal look: blue, crystal-like notes and fine particles fall onto the keyboard under light rays. Two virtual hands, blurred by their speed, play the keys, and the lit keys light the hands. The Customize panel on the right shows note styles such as Ripple, Ice, Jewel and Marble." width="800">
</p>

<p align="center">
  <strong><a href="https://notefall.app">▶ Try it live — notefall.app</a></strong>
</p>

Runs in desktop browsers with WebGL, in a window at least 1024 px wide.

## Notes and light

- Notes rendered in 3D, with reflections and textures such as metal, water, ice,
  glass and marble.
- A glowing hit line, light on the keys where a note lands, and particles, stars,
  light rays and bloom.
- Colors can follow the track, the hand, a gradient across the keyboard, or a
  random palette.
- Note names and finger numbers can be shown on the notes and keys.
- Background images or looping video.
- Keyframes change colors, camera, bloom and background during the song.

## Keyboard and virtual hands

- 88 modeled 3D keys that move when played and are lit by the notes.
- Virtual hands (beta) play the loaded song.
- Left and right hands and finger numbers are chosen automatically, and can be
  set note by note.
- Or overlay a video of your own hands, lined up with the on-screen keyboard.

## Sound

- Sampled Steinway D concert grand (The bitKlavier Grand), 16 velocity layers.
- Sustain pedal including half-pedaling, soft pedal and pedal noise.
- Room reverb with a listening position, and a parametric EQ.

## Record and edit MIDI

- Record from a MIDI keyboard, PC keyboard, mouse or touch. Velocity and the
  pedals are recorded, with an optional count-in.
- Edit directly on the falling notes with FL Studio-like mouse controls: click
  to add, drag to move or resize, right-click to delete, right-drag to erase.
  Set velocity, hand and finger. Undo and redo.
- Save the song, or any recorded take, as a MIDI file.

## Audio to MIDI

- Convert a piano recording to MIDI, from an audio file or the sound of a video.
  Notes, velocity and pedals are detected.
- Made for solo piano. Other instruments, vocals and full mixes are not
  supported.
- Runs in the browser, so the recording is not uploaded. The first conversion
  downloads about 58 MB.

## Export

- Video up to 4K at 60 fps, as MP4 (H.264) or WebM (VP9, AV1), with or without
  audio. WAV for audio only.
- 16:9, 9:16 (vertical, for Instagram Reels, TikTok and YouTube Shorts) or 1:1
  (square). In vertical and square video the camera follows the range being
  played, so the keys stay large.
- Frames are rendered one by one, so video stays smooth even on a slow
  computer.

## Also

- Timeline: MIDI offset and trim, speed changes, and an audio track that plays along.
- Projects saved as `.nfz` files on your own disk.
- Interface in English, Japanese and Brazilian Portuguese.

MIDI files, recordings, projects and audio are processed in the browser and are
not uploaded. The app sends anonymous usage statistics, which can be turned off
in the app menu, and bug reports or feature requests only when you submit them.

## Tech stack

- Vite + React 18 + TypeScript
- [`@react-three/fiber`](https://github.com/pmndrs/react-three-fiber) + drei +
  postprocessing (Bloom) for the 3D scene
- [`smplr`](https://github.com/danigb/smplr) for sample playback,
  [`tone`](https://tonejs.github.io) for the AudioContext lifecycle
- [`@tonejs/midi`](https://github.com/Tonejs/Midi) for MIDI parse/serialize
- `react-aria-components` + Tailwind for the UI, `zustand` for state
- `mediabunny` + WebCodecs for MP4 / WebM export
- `onnxruntime-web` to run the audio-to-MIDI model

## Working on the UI

The interface follows a small design system: tokens, a react-aria component kit
and rules for layout, motion and copy. Read
[`docs/design-system.md`](docs/design-system.md) before adding or changing UI.

## Credits

- Piano samples: [The bitKlavier Grand](https://doi.org/10.34770/r75s-9j74)
  (Piano Bar mic image; Steinway D recorded at Princeton University, by Andrés
  Villalta, Matt Wang, Dan Trueman and others),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Trimmed,
  level-adjusted and re-encoded for the web.
- Audio to MIDI: [Transkun](https://github.com/Yujia-Yan/Transkun) V2,
  [MIT](https://github.com/Yujia-Yan/Transkun/blob/main/LICENSE), Copyright (c)
  2021 Yujia Yan, run with [ONNX Runtime](https://github.com/microsoft/onnxruntime),
  [MIT](https://github.com/microsoft/onnxruntime/blob/main/LICENSE), Copyright
  (c) Microsoft Corporation.

## License

[PolyForm Shield 1.0.0](LICENSE.md). The source is available, and any use is
permitted except offering a competing product or service.
