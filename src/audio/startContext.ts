import * as Tone from 'tone'
import { devNoAudio } from '../dev/mode'

/**
 * Start the realtime AudioContext. Call it synchronously inside the user's
 * gesture, before any `await`: Safari lets a context start only while the
 * gesture is fresh, so a resume issued after the first sample download (seconds
 * later) is refused and the session stays silent. Safari can also report the
 * context as `interrupted`, which `Tone.start()` leaves alone (it resumes only
 * `suspended`), so the raw context is resumed for every state but `running`.
 * Nothing waits for it (a resume can stay pending): the engine holds the song
 * clock while the context is not running (`AudioEngine.currentSongTime`).
 */
export function startAudioContext(): void {
  if (devNoAudio()) return
  const ctx = Tone.getContext().rawContext as AudioContext
  if (ctx.state === 'running' || ctx.state === 'closed') return
  ctx.resume().catch(() => {})
}
