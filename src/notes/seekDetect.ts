/**
 * Did the song clock jump (a seek) since the last frame? Shared by the key glow and the hit particles so both read the clock the same way.
 *
 * Playing: a step back by more than 20 ms, or forward by more than `jumpForward` s, is a seek. Paused: any change is a seek EXCEPT the settle
 * frame: a pause stops the clock a frame's worth after the last frame's reading, so a step under 0.1 s in the first frame after playing is
 * that, not a seek (the rule the code had before this was shared).
 */
export function clockJumped(songT: number, lastT: number, playing: boolean, wasPlaying: boolean, jumpForward: number): boolean {
  const settle = wasPlaying && Math.abs(songT - lastT) < 0.1
  return !playing ? songT !== lastT && !settle : songT < lastT - 0.02 || songT - lastT > jumpForward
}
