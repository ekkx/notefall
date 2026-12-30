import type { NoteColorMode } from '../notes/noteColor'
import type { NoteLookPreset } from '../notes/looks/noteLook'
import type { SettingsArea } from './areas'

/**
 * Anonymous, opt-out usage events: the closed list of what may be sent.
 *
 * INVARIANT: only anonymous interaction signal leaves the browser.
 * Never the user's MIDI / recordings / project / audio content, never
 * file names or paths, never free text, never error message bodies.
 * Numeric magnitudes are bucketed (not raw) so a song can't be
 * fingerprinted by its note count or length. `UsageEvents` spells the
 * values out, so the compiler refuses a raw string or number.
 */
export type UsageEvents = {
  app_loaded: {
    webgl: boolean
    viewport_ok: boolean
    /** What the visitor got to see. */
    shown: AppScreen
    first_visit: boolean
    app_version: string
    fsa_supported: boolean
    video_export_supported: boolean
    reduced_motion: boolean
  }
  /** The scene has drawn its first frames. `wait`: since the page was asked for. */
  app_ready: { wait: WaitBucket | 'in_background' }
  /** The small-screen page's button, once a visit. */
  link_copied: undefined

  /** A song arrived, whichever way. `hands`: the virtual hands are switched on. */
  song_opened: { source: SongSource; hands: boolean; length: LengthBucket }
  /** `demo_label`: the title of a bundled song. */
  demo_loaded: { demo_label: string }
  project_saved: { mode: 'save' | 'save_as' }
  project_new: undefined
  midi_saved: { song: SongKind }

  custom_audio_imported: { song: SongKind }
  soundfont_imported: undefined
  hand_video_added: undefined
  /** The setup of a video that was just added was closed. `keyboard`: what the detector answered. */
  hand_video_setup_finished: { outcome: 'ok' | 'cancelled'; keyboard: 'found' | 'not_found' | 'no_answer'; by_hand: boolean }

  convert_started: ConvertSource
  convert_finished: ConvertSource & {
    outcome: 'ok' | 'cancelled' | 'error'
    cause?: ConvertCause
    /** Length of the sound; absent when it could not be read. */
    length?: LengthBucket
    duration: DurationBucket
    backend?: 'webgpu' | 'wasm'
  }

  piano_load_started: { source: 'builtin' | 'soundfont' }
  /** `incomplete`: some of the samples did not arrive, so those keys are silent. */
  piano_loaded: { source: 'builtin' | 'soundfont'; outcome: 'ok' | 'incomplete' | 'error'; wait: WaitBucket }
  playback_started: { song: SongKind }
  /** Played to its end. */
  playback_finished: { song: SongKind }
  live_play_session: { input: LiveSource }
  /** The MIDI device menu, once a visit per result. */
  midi_panel_opened: { result: 'found' | 'none' | 'denied' }
  record_started: { count_in: boolean }
  record_finished: { outcome: 'empty' | 'saved' | 'cancelled_countin' }

  /** The virtual hands of one opened song: shown, failed, or no longer wanted before they showed. */
  hands_loaded: {
    outcome: 'ok' | 'error' | 'left'
    /** With `error` only. */
    why?: HandsFailure
    wait: WaitBucket
    /** The first ones of this visit. */
    first: boolean
    song: SongKind
    length: LengthBucket
  }

  note_edited: { action: NoteEditAction; hands: boolean }
  /** The first change to this part of the settings in this visit. */
  settings_changed: { area: SettingsArea }
  settings_pin_added: { pin_count: PinCountBucket }
  settings_reset: { scope: 'pin' | 'base' }

  export_opened: undefined
  export_started: ExportProps
  export_finished: ExportProps & {
    outcome: 'ok' | 'cancelled' | 'error' | 'unsupported'
    /** Where it stood when it ended. */
    phase: ExportPhase
    cause?: ExportCause
    duration: DurationBucket
    /** The page was out of sight (another tab, a covered window, the display asleep): browsers slow it down or stop it. */
    hidden: HiddenBucket
  } & Partial<ExportSpeed>

  error_surfaced: { context: ErrorContext; file_type?: FileType }
}

export type EventName = keyof UsageEvents

/** Why the virtual hands of a song could not be shown: a closed list, never a message. */
export const HANDS_FAILURES = ['check', 'check_script', 'silent', 'failed', 'busy', 'limit', 'closed', 'too_long', 'too_many', 'too_dense', 'offline', 'reload', 'other'] as const
export type HandsFailure = (typeof HANDS_FAILURES)[number]
/** `word` as one of the list; anything else is `other`. */
export const handsFailure = (word: string): HandsFailure => HANDS_FAILURES.find((w) => w === word) ?? 'other'

export type AppScreen =
  | 'app'
  | 'no_webgl'
  /** too narrow now, but the screen has the room */
  | 'small_window'
  | 'small_screen'

/** How a song entered the session — a closed enum, never a filename. */
export type SongSource =
  | 'midi_file'
  | 'project'
  | 'recent'
  | 'demo'
  /** a take that was just finished */
  | 'recording'
  /** an earlier take, from the list */
  | 'take'
  | 'drop'
  | 'converted'

/** What is on the timeline; `none`: only audio or a video. */
export type SongKind = 'demo' | 'own' | 'none'

/** Live-input origin — a closed enum. */
export type LiveSource = 'touch' | 'mouse' | 'pc_keyboard' | 'midi'

export type NoteEditAction =
  | 'add'
  | 'move'
  | 'resize'
  | 'nudge'
  | 'split'
  | 'velocity'
  | 'hand'
  | 'finger'
  | 'delete'
  | 'erase'

export type ConvertSource = {
  from: 'audio' | 'video'
  /** A clip of the timeline, not a file from outside. */
  clip: boolean
}

export type ErrorContext =
  | 'midi_parse'
  | 'project_open'
  | 'demo_load'
  | 'save'
  | 'import_audio'
  | 'import_soundfont'
  | 'soundfont'
  | 'hand_video'
  | 'stage_background'
  | 'unsupported_file'
  | 'feedback'
  /** The canvas could not draw any more and a new one was made; the app went on. */
  | 'picture'
  /** The app could not go on: the screen in its place, or a blank page. */
  | 'crash'

export type ExportProps = {
  format: 'wav' | `${'mp4' | 'webm'}_${'av' | 'video'}`
  song: SongKind
  length: LengthBucket
  /** An audio file is heard in it. */
  audio_file: boolean
  soundfont: boolean
} & Partial<ExportPicture>

/** Only of an export with a picture. */
export type ExportPicture = {
  codec: 'h264' | 'vp9' | 'av1'
  resolution: '720p' | '1080p' | '4k'
  fps: 30 | 60
  quality: 'standard' | 'high'
  shape: '16:9' | '9:16' | '1:1'
  /** The virtual hands are switched on. With `hand_video` they are not in the picture. */
  hands: boolean
  hand_video: boolean
  background: 'color' | 'image' | 'video'
  look: 'standard' | 'photoreal'
  /** `custom`: no preset as it is. */
  note_look: NoteLookPreset | 'custom'
  note_color: NoteColorMode
  keyframes: PinCountBucket
}

export type EncoderSetting = 'usual' | 'baseline' | 'realtime'

/** Why one export takes ten times as long as another. Only of an export with a picture. */
export type ExportSpeed = {
  pace: PaceBucket
  /** The browser has a hardware encoder for it. */
  hardware_encoder: boolean
  /** What the encoder ran with: `baseline` and `realtime` stand in where the usual setting gave nothing back (Safari). */
  encoder: EncoderSetting
  /** The scene is drawn without a graphics card. */
  software_drawing: boolean
}

export type ExportPhase = 'preparing' | 'loading' | 'rendering' | 'finalizing'

export type ExportCause =
  | 'no_webcodecs'
  | 'video_codec'
  | 'audio_codec'
  | 'hand_video'
  | 'background_video'
  | 'encoder'
  /** It took frames and gave nothing back. */
  | 'encoder_stalled'
  /** The browser threw the drawing away: the page was hidden for long, or the graphics driver restarted. */
  | 'picture_lost'
  /** Drawing a frame threw. */
  | 'scene'
  /** The sound could not be rendered. */
  | 'sound'
  | 'not_supported'
  | 'memory'
  | 'disk_full'
  | 'file_write'
  | 'empty_file'
  | 'other'

const CONVERT_CAUSES = [
  'unsupported-format',
  'unsupported-codec',
  'protected',
  'corrupt',
  'no-audio-track',
  'silent',
  'no-notes',
  'too-long',
  'too-large',
  'download',
  'other',
] as const
export type ConvertCause = (typeof CONVERT_CAUSES)[number]

/** The error's own code when it is one of ours; anything else is `other`. */
export function convertCause(code: unknown): ConvertCause {
  return CONVERT_CAUSES.find((c) => c === code) ?? 'other'
}

/** What kind of file could not be used, from its extension. */
export type FileType = 'score' | 'soundfont' | 'pdf' | 'image' | 'other'

const FILE_TYPES: [Exclude<FileType, 'other'>, RegExp][] = [
  ['score', /\.(musicxml|mxl|xml|mscz|mscx|mei|abc|ly|sib|musx|mus|dorico|gp|gp[3-7x]|ptb|kar)$/i],
  ['soundfont', /\.(sf3|sfz|sfark|dls|gig|nki)$/i],
  ['pdf', /\.pdf$/i],
  ['image', /\.(png|jpe?g|gif|webp|avif|heic|bmp|svg)$/i],
]

export function fileType(name: string): FileType {
  return FILE_TYPES.find(([, extension]) => extension.test(name))?.[0] ?? 'other'
}

export type DurationBucket = '<30s' | '30s-2m' | '2-5m' | '5m+'
/** Bucket how long a long job ran (an export, a conversion). */
export function durationBucket(sec: number): DurationBucket {
  if (sec < 30) return '<30s'
  if (sec < 120) return '30s-2m'
  if (sec < 300) return '2-5m'
  return '5m+'
}

export type PaceBucket = 'none' | '<0.1x' | '0.1-0.3x' | '0.3-1x' | '1-3x' | '3x+'
/** Bucket how fast a video was made: its seconds per second of waiting. `none`: not one frame. */
export function paceBucket(madeSec: number, tookSec: number): PaceBucket {
  if (!(madeSec > 0 && tookSec > 0)) return 'none'
  const pace = madeSec / tookSec
  if (pace < 0.1) return '<0.1x'
  if (pace < 0.3) return '0.1-0.3x'
  if (pace < 1) return '0.3-1x'
  if (pace < 3) return '1-3x'
  return '3x+'
}

export type HiddenBucket = 'never' | 'partly' | 'mostly'
/** Bucket the share of the time in which the page was hidden. A glance at another tab does not count. */
export function hiddenBucket(share: number): HiddenBucket {
  if (!(share > 0.02)) return 'never'
  return share < 0.5 ? 'partly' : 'mostly'
}

export type WaitBucket = '<1s' | '1-3s' | '3-10s' | '10-30s' | '30s-2m' | '2m+'
/** Bucket how long someone waited for the app. */
export function waitBucket(sec: number): WaitBucket {
  if (sec < 1) return '<1s'
  if (sec < 3) return '1-3s'
  if (sec < 10) return '3-10s'
  if (sec < 30) return '10-30s'
  if (sec < 120) return '30s-2m'
  return '2m+'
}

export type LengthBucket = '0' | '<1m' | '1-3m' | '3-5m' | '5-10m' | '10m+'
/** Bucket the length of a song or a sound. */
export function lengthBucket(sec: number): LengthBucket {
  if (!(sec > 0)) return '0'
  if (sec < 60) return '<1m'
  if (sec < 180) return '1-3m'
  if (sec < 300) return '3-5m'
  if (sec < 600) return '5-10m'
  return '10m+'
}

export type PinCountBucket = '0' | '1-2' | '3-5' | '6-15' | '15+'
/** Bucket a pin / keyframe count. */
export function pinCountBucket(n: number): PinCountBucket {
  if (n <= 0) return '0'
  if (n <= 2) return '1-2'
  if (n <= 5) return '3-5'
  if (n <= 15) return '6-15'
  return '15+'
}
