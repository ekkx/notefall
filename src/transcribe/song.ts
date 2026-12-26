// Model events -> the app's song: notes on one track, the pedals as CC64 / CC67 on-off pairs.
import type { ControlEvent, NoteEvent, ParsedSong, PedalEvent } from '../midi/types'
import type { ModelEvent } from './decode'

export function eventsToSong(events: ModelEvent[], name: string): ParsedSong {
  const notes: NoteEvent[] = []
  const pedals: PedalEvent[] = []
  const controls: ControlEvent[] = []
  let duration = 0
  for (const e of events) {
    if (e.pitch > 0) {
      // Velocity 0 would be a note-off in a MIDI file.
      notes.push({ id: notes.length, midi: e.pitch, time: e.start, duration: e.end - e.start, velocity: Math.max(1, e.velocity) / 127, track: 0 })
    } else {
      const on = { time: e.start, value: e.velocity / 127 }
      const off = { time: e.end, value: 0 }
      if (e.pitch === -64) pedals.push(on, off)
      else controls.push({ number: -e.pitch, ...on }, { number: -e.pitch, ...off })
    }
    duration = Math.max(duration, e.end)
  }
  // At one instant the release comes before the next press.
  const order = (a: PedalEvent, b: PedalEvent) => a.time - b.time || a.value - b.value
  pedals.sort(order)
  controls.sort(order)
  return { name, duration, notes, pedals, controls, tracks: [{ name: 'Piano', hasNotes: notes.length > 0 }] }
}
