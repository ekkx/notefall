// Constants of the Transkun V2 model (transkun 2.0.1, pretrained/2.0.conf).
export const FS = 44100
export const WINDOW = 4096
export const HOP = 1024
export const N_WINDOWS = 6
export const N_MELS = 229
export const F_MIN = 30
export const F_MAX = 8000
export const EPS = 1e-5
export const SEGMENT_SECONDS = 16
export const SEGMENT_HOP_SECONDS = 8

/** The model's event tracks: sustain pedal (CC64), soft pedal (CC67), then MIDI 21..108. */
export const SYMBOLS: readonly number[] = [-64, -67, ...Array.from({ length: 88 }, (_, i) => 21 + i)]
export const N_SYMBOLS = SYMBOLS.length
/** Width of the backbone features gathered per interval end. */
export const CTX_DIM = 256
/** Tracks scored at a time: all 90 together are a 170 MB matrix per segment, several times over in the network. */
export const SCORE_TRACKS = 10
