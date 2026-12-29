// Keeps the automatic plan of the hands up to date for the loaded song: debounced, in a Worker, never blocking.
import { useEffect } from 'react'
import { buildSpeedMap } from '../midi/speedMap'
import { useStore } from '../store'
import { useAutoHands, usesTrackHands } from './effectiveHands'
import { colorByMade } from './serverHands'
import { planSongHands } from './split'

const DEBOUNCE_MS = 300

export function AutoHandsDriver() {
  const song = useStore((s) => s.song)
  const source = useStore((s) => s.settings.handsSource)
  const byHand = useStore((s) => s.settings.noteColorMode === 'hand')
  const speed = useStore((s) => s.settings.midiSpeedAutomation)
  const offset = useStore((s) => s.settings.midiOffsetSec)
  const trimStart = useStore((s) => s.settings.midiTrimStartSec)
  const trimEnd = useStore((s) => s.settings.midiTrimEndSec)
  const transpose = useStore((s) => s.settings.transpose)
  // the virtual hands made for this song say which hand plays; an edit moves its notes under them
  const made = useAutoHands((s) => s.made && s.tracks === song?.tracks)
  useEffect(() => {
    if (!made || !byHand || source !== 'auto') return
    const id = window.setTimeout(colorByMade, DEBOUNCE_MS)
    return () => window.clearTimeout(id)
  }, [made, byHand, source, song])
  const wanted = !!song && !made && song.notes.length > 0 && !usesTrackHands(song, source) && byHand

  useEffect(() => {
    if (!wanted || !song) return
    const ctl = new AbortController()
    const id = window.setTimeout(() => {
      planSongHands(
        song,
        { speedMap: buildSpeedMap(speed), midiOffsetSec: offset, trimStartSec: trimStart, trimEndSec: trimEnd ?? song.duration, transpose },
        ctl.signal,
      )
        .then((hands) => {
          if (!ctl.signal.aborted) useAutoHands.setState({ tracks: song.tracks, hands, made: false })
        })
        .catch((e) => {
          if ((e as Error).name !== 'AbortError') console.error('hands: planning failed', e)
        })
    }, DEBOUNCE_MS)
    return () => {
      window.clearTimeout(id)
      ctl.abort()
    }
  }, [wanted, song, speed, offset, trimStart, trimEnd, transpose])
  return null
}
