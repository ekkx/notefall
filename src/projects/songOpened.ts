import { useStore } from '../store'
import { track } from '../usage'
import { lengthBucket, type SongSource } from '../usage/events'

/** The usage event of a song that has just arrived in the store. */
export function trackSongOpened(source: SongSource): void {
  const { song, settings } = useStore.getState()
  track('song_opened', { source, hands: settings.handsEnabled, length: lengthBucket(song?.duration ?? 0) })
}
