import { soundfontInUse } from '../audio/soundfont/sync'
import { computeExportTimeline } from '../export/timeline'
import type { UserAudioTrack } from '../export/synth/types'
import type { ParsedSong } from '../midi/types'
import { matchNoteLookPreset } from '../notes/looks/noteLook'
import { REAL } from '../scene/contactShading'
import { getR3FState } from '../scene/exportBridge'
import { readCaps } from '../scene/gpuCaps'
import { useStageBackground } from '../scene/stageBackground'
import { useStageBackgroundVideo } from '../scene/stageBackgroundVideo'
import { useStore } from '../store'
import { useHandVideo } from '../video/handVideo'
import { lengthBucket, pinCountBucket, type ExportPicture, type ExportProps } from './events'
import { songKind } from './songKind'

/** What the export dialog chose for the picture. */
type Chosen = Pick<ExportPicture, 'codec' | 'resolution' | 'fps' | 'quality'>

/** What an export is made of, in the closed values of its usage events. `picture`: null for sound alone. */
export function exportProps(format: ExportProps['format'], exported: ParsedSong, userAudio: UserAudioTrack | null, picture: Chosen | null): ExportProps {
  const { song, settings } = useStore.getState()
  const sound: ExportProps = {
    format,
    song: songKind(song),
    length: lengthBucket(computeExportTimeline(exported, settings, userAudio).totalDuration),
    audio_file: userAudio !== null && userAudio.volume > 0,
    soundfont: soundfontInUse() !== null,
  }
  if (!picture) return sound
  return {
    ...sound,
    ...picture,
    shape: settings.videoAspect,
    hands: settings.handsEnabled,
    hand_video: settings.handVideoEnabled && useHandVideo.getState().element !== null,
    background: useStageBackgroundVideo.getState().blob ? 'video' : useStageBackground.getState().fileBytes ? 'image' : 'color',
    look: REAL ? 'photoreal' : 'standard',
    note_look: matchNoteLookPreset(settings) ?? 'custom',
    note_color: settings.noteColorMode,
    keyframes: pinCountBucket(settings.settingsKeyframes.length),
  }
}

/** The scene is drawn by the processor, without a graphics card. */
export function drawnBySoftware(): boolean {
  const gl = getR3FState()?.gl
  return gl ? readCaps(gl.getContext() as WebGL2RenderingContext, gl.capabilities.isWebGL2).softwareRenderer : false
}
