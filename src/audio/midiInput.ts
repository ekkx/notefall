import { devNoAudio } from '../dev/mode'
import { audioEngine } from './engine'
import { startAudioContext } from './startContext'
import { markLivePlay } from '../usage'

const DEVICE_WATCH_INTERVAL_MS = 2000

export type MidiDeviceInfo = {
  id: string
  name: string
  manufacturer: string
}

/**
 * Bridge between the browser's Web MIDI API and the audio engine. Listens
 * to a single user-selected input device, translates note on / note off /
 * sustain pedal CC into engine calls, and tracks active voices so a held
 * note can be released cleanly when the engine resets or the device is
 * disconnected mid-stream.
 *
 * Singleton — there's only ever one connected device at a time.
 */
class MidiInputManager {
  private access: MIDIAccess | null = null
  private listeningInputId: string | null = null
  // Original incoming midi → release fn. Stored under the *raw* note number
  // (not the transposed one) so noteOff still finds the active voice even
  // if the user changes the transpose between noteOn and noteOff.
  private activeNotes = new Map<number, () => void>()
  private listeners = new Set<() => void>()
  private readonly handleStateChange = () => this.onStateChange()
  private readonly handleMessage = (e: MIDIMessageEvent) => this.onMessage(e.data)
  private lastStateKey = ''
  private refreshing = false
  private watching = false
  private watchTimer: number | null = null

  // Input pre-processing — mutated by setters from the React layer.
  // Velocity shaping is NOT here: it lives in the engine so it applies
  // uniformly to song playback and on-screen keyboard input as well.
  private transpose = 0

  setTranspose(n: number): void { this.transpose = Math.round(n) }

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator
  }

  /**
   * Request MIDI device access (triggers a browser permission prompt the
   * first time). Must be called from a user gesture. Idempotent.
   */
  async requestAccess(): Promise<boolean> {
    if (this.access) return true
    if (!this.isSupported()) return false
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false })
      if (this.access) return true
      this.access = access
      access.addEventListener('statechange', this.handleStateChange)
      this.startWatching()
      this.notify()
      return true
    } catch {
      return false
    }
  }

  /**
   * Re-request access (no prompt once granted) so the browser re-enumerates
   * its ports: Firefox has no MIDI hot-plug and only rescans on this call.
   */
  async refreshDevices(): Promise<void> {
    if (!this.access || this.refreshing) return
    this.refreshing = true
    try {
      const next = await navigator.requestMIDIAccess({ sysex: false })
      if (next !== this.access && hasInputsMissingFrom(next, this.access)) this.adoptAccess(next)
    } catch {
      // Keep the current access and its list.
    } finally {
      this.refreshing = false
    }
    this.onStateChange()
  }

  hasAccess(): boolean {
    return this.access !== null
  }

  getDevices(): MidiDeviceInfo[] {
    if (!this.access) return []
    return connectedInputs(this.access).map((input) => ({
      id: input.id,
      name: input.name ?? 'Unknown device',
      manufacturer: input.manufacturer ?? '',
    }))
  }

  getActiveDeviceId(): string | null {
    return this.listeningInputId
  }

  /**
   * Connect to a specific device id, or pass null to disconnect. Disconnects
   * the previous device first if any is connected.
   */
  connect(deviceId: string | null): void {
    if (!this.access) return
    if (this.listeningInputId === deviceId) return
    // Detach the previous handler and release any sounding notes from it.
    if (this.listeningInputId) {
      const prev = this.access.inputs.get(this.listeningInputId)
      if (prev) prev.onmidimessage = null
      this.releaseAll()
    }
    this.listeningInputId = deviceId
    if (deviceId) {
      const input = this.access.inputs.get(deviceId)
      if (input) input.onmidimessage = this.handleMessage
    }
    this.notify()
  }

  addListener(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private notify(): void {
    this.lastStateKey = this.stateKey()
    // A connected keyboard sends any velocity: the engine then keeps every sample decoded.
    audioEngine.setMidiConnected(this.listeningInputId !== null)
    this.listeners.forEach((l) => l())
  }

  private stateKey(): string {
    const devices = this.getDevices().map((d) => `${d.id}:${d.name}`).sort()
    return `${this.listeningInputId ?? ''}|${devices.join(',')}`
  }

  private startWatching(): void {
    if (this.watching || typeof document === 'undefined') return
    this.watching = true
    const followVisibility = () => {
      if (document.visibilityState === 'visible') {
        void this.refreshDevices()
        this.watchTimer ??= window.setInterval(() => void this.refreshDevices(), DEVICE_WATCH_INTERVAL_MS)
      } else if (this.watchTimer !== null) {
        window.clearInterval(this.watchTimer)
        this.watchTimer = null
      }
    }
    document.addEventListener('visibilitychange', followVisibility)
    window.addEventListener('focus', () => void this.refreshDevices())
    followVisibility()
  }

  private adoptAccess(next: MIDIAccess): void {
    const prev = this.access
    if (prev) prev.removeEventListener('statechange', this.handleStateChange)
    next.addEventListener('statechange', this.handleStateChange)
    this.access = next
    if (!this.listeningInputId) return
    const oldInput = prev?.inputs.get(this.listeningInputId)
    if (oldInput) oldInput.onmidimessage = null
    const input = next.inputs.get(this.listeningInputId)
    if (input && input.state === 'connected') {
      input.onmidimessage = this.handleMessage
    } else {
      this.releaseAll()
      this.listeningInputId = null
    }
  }

  private onStateChange(): void {
    // If our currently listening device went away (cable unplugged, device
    // power off), release any held notes and clear the listening id so the
    // UI reflects the disconnect.
    if (this.listeningInputId && this.access) {
      const input = this.access.inputs.get(this.listeningInputId)
      if (!input || input.state === 'disconnected') {
        if (input) input.onmidimessage = null
        this.releaseAll()
        this.listeningInputId = null
      }
    }
    if (this.stateKey() !== this.lastStateKey) this.notify()
  }

  private onMessage(data: Uint8Array | null): void {
    if (!data || data.length < 1) return
    // Status byte: high nibble is event type, low nibble is channel. We
    // accept all channels — most home digital pianos send on channel 1
    // but many splits / dual modes use other channels too.
    const status = data[0] & 0xf0

    if (status === 0x90 && data.length >= 3) {
      // Note On. MIDI convention: velocity 0 is equivalent to Note Off.
      const midi = data[1]
      const velocity = data[2] / 127
      if (velocity > 0) this.noteOn(midi, velocity)
      else this.noteOff(midi)
    } else if (status === 0x80 && data.length >= 3) {
      this.noteOff(data[1])
    } else if (status === 0xb0 && data.length >= 3) {
      // Control Change. CC#64 = sustain pedal, passed on as 0..1 so a
      // half pedal keeps its depth. CC#67 soft pedal shapes the notes played
      // next (`softPedal.ts`); CC#66 sostenuto is only recorded.
      const cc = data[1]
      const value = data[2] / 127
      if (cc === 64) {
        audioEngine.setLivePedal(value)
      } else if (cc === 66 || cc === 67) {
        audioEngine.setLiveControl(cc, value)
      }
    }
    // Pitch bend, channel pressure, program change, etc. are ignored — a
    // sampled grand piano has no meaningful response to them.
  }

  private noteOn(midi: number, velocity: number): void {
    // Transpose the input midi. Velocity shaping happens downstream in
    // audioEngine.triggerKey so song playback shares the same curve.
    const transposed = midi + this.transpose
    // Out of MIDI range after transpose → silently drop. Common when the
    // user's keyboard already covers the extreme range and they shift it.
    if (transposed < 0 || transposed > 127) return
    markLivePlay('midi')
    // Same-pitch retrigger: release the previous voice first to avoid the
    // stuck-note state where the second Note Off only releases one of two
    // overlapping voices.
    const existing = this.activeNotes.get(midi)
    if (existing) existing()
    const handle = audioEngine.triggerKey(transposed, velocity)
    if (handle) this.activeNotes.set(midi, handle.release)
  }

  private noteOff(midi: number): void {
    const release = this.activeNotes.get(midi)
    if (release) {
      release()
      this.activeNotes.delete(midi)
    }
  }

  private releaseAll(): void {
    for (const release of this.activeNotes.values()) release()
    this.activeNotes.clear()
    audioEngine.resetLivePedals()
  }
}

function connectedInputs(access: MIDIAccess): MIDIInput[] {
  return [...access.inputs.values()].filter((input) => input.state === 'connected')
}

function hasInputsMissingFrom(next: MIDIAccess, current: MIDIAccess | null): boolean {
  const known = new Set(current ? connectedInputs(current).map((input) => input.id) : [])
  return connectedInputs(next).some((input) => !known.has(input.id))
}

export const midiInput = new MidiInputManager()

/**
 * Ensure the AudioContext is running and the sampler is loaded. Call from
 * a user gesture (the MIDI device picker click) before connecting so the
 * first MIDI message can immediately produce sound.
 */
export async function ensureAudioReady(
  onProgress?: (loaded: number, total: number) => void,
): Promise<boolean> {
  if (devNoAudio()) return true // dev "No audio": nothing to start or load
  startAudioContext()
  if (audioEngine.isReady()) return true
  try {
    await audioEngine.init((p) => onProgress?.(p.loaded, p.total))
    return true
  } catch {
    return false
  }
}
