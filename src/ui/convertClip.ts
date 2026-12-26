// "Convert to MIDI" in a timeline lane's menu.
import { convertClipToMidi, type ConvertibleClip } from '../projects/actions'
import { showAlert } from './confirm'

export function runClipConversion(clip: ConvertibleClip): void {
  void convertClipToMidi(clip).then((result) => {
    if (result.kind === 'error') void showAlert({ title: result.title ?? '', message: result.message, tone: 'error' })
  })
}
