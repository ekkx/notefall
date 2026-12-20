// Types of hands.js, the main-thread client of the hand motion runtime (hands-worker.js + hands.wasm + the hand data).
export type Hand = 'L' | 'R'
export type Vec3 = [number, number, number]
/** One hand's pose: world-space joints (fingers[0] = thumb [CMC, MCP, IP, tip], others [MCP, PIP, DIP, tip]), per-finger press 0 / 1, the thumb's twist references, and the flexion axis of fingers 2-5 (`hinge[0..3]`: unit vectors in world space, the normal of each finger's bend plane, all pointing the way of the knuckle row, index to little finger; every bone of a finger can take it as its lateral axis) */
export type HandPose = { hand: Hand; elbow: Vec3; wrist: Vec3; bases: Vec3[]; fingers: Vec3[][]; press: number[]; thumbRef: Vec3[]; hinge: Vec3[] }
export type HandPoses = { L: HandPose | null; R: HandPose | null }
/** A note to play, in seconds on the clock poses are asked on. With hand / finger it is played that way; without, they are planned: notes on two tracks (`track`, any numbers) that look
 *  like the two hands get their hands from them. */
export type HandsNote = { midi: number; on: number; off: number; hand?: Hand | null; finger?: number | null; track?: number | null; /** how hard the note is played, 1..127 (left out = unknown) */ velocity?: number | null }
export type HandsMotion = {
  fps: number; t0: number; frames: number; S: Record<Hand, number>
  angles: Float32Array
  holds: Record<Hand, [number, number][][]>
  /** per input note: the hand / finger that plays it; hand null = dropped (no finger plays it) */
  plan: { hand: (Hand | null)[]; finger: number[] }
  /** per hand: the frame runs [first, last] with motion */
  runs: Record<Hand, [number, number][]>
  /** per hand: its first note's onset and last note's release (s), null without notes */
  span: Record<Hand, [number, number] | null>
}
/** Where the black keys stand, in white-key pitches (the distance between two neighbouring white keys' centres): `blackOffset` = the offset of the centre of C#, D#, F#, G#, A# from the middle of the gap between their white neighbours (+ = toward the treble), `blackWidth` = their width. */
export type KeyLayout = { blackOffset: [number, number, number, number, number]; blackWidth: number; /** height of the black keys' tops above the white keys' tops (0.1 to 1.2); left out = the nominal one (about 0.38) */ blackHeight?: number; /** distance of the black keys' front edge from the white keys' front edge (1 to 5.5); left out = the nominal one (about 2.28). Give both or neither. */ blackFront?: number }
export type SynthOptions = {
  S?: Partial<Record<Hand, number>>
  /** where the black keys stand; left out = centred in the gaps (offsets within +-0.4, width 0.1 to 0.95 of the pitch) */
  keys?: KeyLayout
  /** the hands' preferred playing depth on white keys beside black keys: left out = the runtime's own setting, true / false = on / off */
  band?: boolean
  /** how far the fingers may fan sideways (0 / left out = the usual range, 1 = wider) */
  reach?: number
  onProgress?: (stage: string, fraction: number) => void
  signal?: AbortSignal
}
/** How the hands come in and leave (the defaults are the usual look: curlAmp 2.5, the rest 1) */
export type EntranceTune = {
  /** how far the fingers curl as a hand leaves the keys and open as it comes back, as a multiple of a light curl (0 = not at all, 2.5 = the usual loose fist, up to 3.5) */
  curlAmp: number
  /** the curl's pace along the way: above 1 later and slower, below 1 sooner */
  curlTiming: number
  /** how long the leaving stroke takes, as a multiple */
  exitDuration: number
  /** how long the way in takes, as a multiple */
  entryDuration: number
  /** how far the way down trails the way back: 1 = usual, below 1 = it starts dropping earlier, above 1 = it goes further back before it drops */
  backFirst: number
}
/** thrown (name 'AbortError') when a load or synthesis is cancelled */
export declare class HandsCancelled extends Error {}
export declare class HandsRuntime {
  /** compiles hands.wasm once and starts the Worker (module Worker) */
  static create(urls: { worker: string | URL; wasm: string | URL }): Promise<HandsRuntime>
  /** downloads (Cache Storage first) the one data file and opens it inside the Worker; stages 'download' / 'prepare'; call once, before `synth` */
  open(url: string, onProgress?: (stage: string, fraction: number) => void): Promise<void>
  /** the last `synth`: milliseconds in the Worker and the module's memory afterwards (bytes) */
  last: { ms: number; memoryBytes: number } | null
  cancelLoad(): void
  synth(notes: HandsNote[], opt?: SynthOptions): Promise<HandsMotion>
  /** only the plan of `notes` (the same one `synth` makes: given hands / fingers kept, the rest planned; hand null = no finger plays it); works without `open()` */
  plan(notes: HandsNote[], opt?: { signal?: AbortSignal }): Promise<{ hand: (Hand | null)[]; finger: number[] }>
  /** pure in t; a hand is away (null: not drawn) before its first note and comes in time, and leaves after its last; null also without notes */
  poseAt(motion: HandsMotion, t: number): HandPoses
  /** how far the fingers press each key at t: fills `out` (88 values, A0 = 0) with 0 (up) .. 1 (down) and returns it; pure in t. `poses` = poses already made for t (default `poseAt(motion, t)`) */
  keyDepths(motion: HandsMotion, t: number, out: Float32Array, poses?: HandPoses, rest?: number): Float32Array
  /** changes how the hands come in and leave; left-out fields keep their value */
  setTune(tune: Partial<EntranceTune>): void
  getTune(): EntranceTune
  dispose(): void
}
