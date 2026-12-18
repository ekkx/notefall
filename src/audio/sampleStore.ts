/**
 * The piano's samples, kept the cheap way: the ENCODED files stay in memory (~49 MB for all 484), and a file is
 * decoded into a Float32 `AudioBuffer` only when a note needs it (all 484 decoded is ~2.4 GB at 48 kHz). Decoded
 * buffers live in a byte-budget LRU. The decoded audio is exactly what a decode of every file at load would give
 * (same `decodeAudioData`, same context rate), so a note that has its buffer sounds as it always did; only WHEN the
 * buffer exists differs, which is what the callers (engine prefetch, the export's slices, the live-play delay in
 * `sampler.ts`) take care of.
 *
 * Protected from eviction (the store may then go over its budget rather than drop what is needed):
 *  - `pin()` : sounding voices and notes waiting for their decode,
 *  - `setWanted(owner, names)` : what an owner (the song playback window, the export's slices) is about to play,
 *  - the permanent names (the pedal noises).
 * `setKeepAll(true)` (a MIDI keyboard is connected) lifts the budget and decodes everything in the background.
 */

/** Decoded-buffer budget at 48 kHz (scaled by the context's rate: the same number of buffers at any rate). */
export const SAMPLE_BUDGET_BYTES_48K = 512 * 1024 * 1024

/** Decodes running at once (the browser decodes on its own threads; more only delays the urgent ones). */
const MAX_CONCURRENT_DECODES = 3

/** Decode order: lower first. */
export const DecodePriority = {
  /** A note is waiting for it (live miss, seek). */
  Urgent: 0,
  /** The song's next seconds / an export slice. */
  Song: 1,
  /** Neighbours of what was just played live. */
  Neighbour: 2,
  /** Filling the store while a MIDI keyboard is connected. */
  Background: 3,
} as const
export type DecodePriorityValue = (typeof DecodePriority)[keyof typeof DecodePriority]

export type SampleStoreStats = {
  /** Sum over the resident decoded buffers (Float32 channel data). */
  residentBytes: number
  residentCount: number
  /** Highest `residentBytes` seen. */
  peakResidentBytes: number
  budgetBytes: number
  /** Encoded files held. */
  encodedBytes: number
  /** Decodes finished (a re-decode after an eviction counts again). */
  decoded: number
  /** Buffers adopted from a donor store instead of decoded. */
  borrowed: number
  evicted: number
  /** Notes whose buffer was not resident when they were asked to start. */
  cacheMisses: number
  /** Live notes that waited for their decode. */
  delayedLive: number
  /** Song notes whose buffer was not resident when due (a failure of the prefetch) and that sounded late. */
  lateSong: number
  /** Notes started after a seek / editor preview that had to wait for a decode (not counted as late). */
  delayedOther: number
  /** Notes that could not sound at all (no buffer even after the wait). Must stay 0. */
  dropped: number
  /** Decodes queued or running. */
  queueLength: number
  /** Notes that waited for their buffer: which kind and for how many ms, most recent last (capped). */
  delays: { kind: 'live' | 'song' | 'other'; ms: number }[]
}

type Resident = { buffer: AudioBuffer; bytes: number }
type Pending = { prio: number; seq: number; promise: Promise<void>; resolve: () => void; started: boolean }

const bytesOf = (b: AudioBuffer) => b.length * b.numberOfChannels * 4

export type SampleStoreOptions = {
  /** The context buffers are decoded in; its rate sets the budget and the decode rate. */
  context: BaseAudioContext
  /** Decoded budget in bytes at the context's own rate (defaults to `SAMPLE_BUDGET_BYTES_48K` scaled by rate / 48000). */
  budgetBytes?: number
  /** Names that are never evicted. */
  permanent?: readonly string[]
  /** A store whose resident buffers (at the same rate) are adopted instead of decoded. Never mutated or evicted from here. */
  donor?: SampleStore
}

export class SampleStore {
  readonly context: BaseAudioContext
  private budget: number
  private readonly permanent: ReadonlySet<string>
  private readonly donor: SampleStore | undefined
  private encoded = new Map<string, ArrayBuffer>()
  /** Insertion order = recency (oldest first). */
  private resident = new Map<string, Resident>()
  private pins = new Map<string, number>()
  private wanted = new Map<string, ReadonlySet<string>>()
  private pending = new Map<string, Pending>()
  private running = 0
  private seq = 0
  private keepAll = false
  private keepAllTimer: ReturnType<typeof setTimeout> | null = null
  private bgNames: readonly string[] = []
  private disposed = false
  private bytesNow = 0
  readonly stats: SampleStoreStats

  constructor(opts: SampleStoreOptions) {
    this.context = opts.context
    this.budget = opts.budgetBytes ?? Math.round((SAMPLE_BUDGET_BYTES_48K * opts.context.sampleRate) / 48000)
    this.permanent = new Set(opts.permanent ?? [])
    this.donor = opts.donor
    this.stats = {
      residentBytes: 0,
      residentCount: 0,
      peakResidentBytes: 0,
      budgetBytes: this.budget,
      encodedBytes: 0,
      decoded: 0,
      borrowed: 0,
      evicted: 0,
      cacheMisses: 0,
      delayedLive: 0,
      lateSong: 0,
      delayedOther: 0,
      dropped: 0,
      queueLength: 0,
      delays: [],
    }
  }

  // ───────── encoded files ─────────

  setEncoded(name: string, data: ArrayBuffer): void {
    const prev = this.encoded.get(name)
    if (prev) this.stats.encodedBytes -= prev.byteLength
    this.encoded.set(name, data)
    this.stats.encodedBytes += data.byteLength
  }

  hasEncoded(name: string): boolean {
    return this.encoded.has(name)
  }

  /** Share another store's encoded files (read-only, never detached: decodes work on copies). */
  adoptEncoded(from: SampleStore): void {
    for (const [name, data] of from.encoded) if (!this.encoded.has(name)) this.setEncoded(name, data)
  }

  encodedNames(): string[] {
    return [...this.encoded.keys()]
  }

  // ───────── resident buffers ─────────

  /** The decoded buffer if it is resident (marks it most recently used); never decodes. */
  get(name: string): AudioBuffer | undefined {
    const r = this.resident.get(name)
    if (!r) return undefined
    // Move to the recent end.
    this.resident.delete(name)
    this.resident.set(name, r)
    return r.buffer
  }

  /** Like `get` without touching the recency (for a donor's reader). */
  peek(name: string): AudioBuffer | undefined {
    return this.resident.get(name)?.buffer
  }

  isResident(name: string): boolean {
    return this.resident.has(name)
  }

  allResident(names: readonly string[]): boolean {
    for (const n of names) if (!this.resident.has(n)) return false
    return true
  }

  residentNames(): string[] {
    return [...this.resident.keys()]
  }

  /** Decoded size of `name`: exact when resident, else estimated from the encoded file (about 48x for this set). */
  estimateBytes(name: string): number {
    const r = this.resident.get(name)
    if (r) return r.bytes
    const e = this.encoded.get(name)
    return e ? e.byteLength * (this.context.sampleRate / 48000) * 48 : 0
  }

  // ───────── protection ─────────

  /** Keeps `names` from eviction until the returned function is called. */
  pin(names: readonly string[]): () => void {
    const list = [...new Set(names)]
    for (const n of list) this.pins.set(n, (this.pins.get(n) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      for (const n of list) {
        const c = (this.pins.get(n) ?? 1) - 1
        if (c <= 0) this.pins.delete(n)
        else this.pins.set(n, c)
      }
      this.trim()
    }
  }

  /** Replaces what `owner` wants kept (soft protection: not evicted while listed). */
  setWanted(owner: string, names: Iterable<string> | null): void {
    if (names === null) this.wanted.delete(owner)
    else this.wanted.set(owner, new Set(names))
    this.trim()
  }

  private isProtected(name: string): boolean {
    if (this.permanent.has(name) || this.pins.has(name)) return true
    for (const set of this.wanted.values()) if (set.has(name)) return true
    return false
  }

  // ───────── decoding ─────────

  /**
   * Decodes whatever of `names` is not resident (most urgent `priority` wins when a name is already queued) and
   * resolves when each is resident or failed. Does not pin: pair with `pin` / `setWanted` while the buffers are
   * needed.
   */
  ensure(names: readonly string[], priority: DecodePriorityValue = DecodePriority.Song): Promise<void> {
    const waits: Promise<void>[] = []
    for (const name of names) {
      if (this.resident.has(name)) continue
      const p = this.request(name, priority)
      if (p) waits.push(p)
    }
    return waits.length === 0 ? Promise.resolve() : Promise.all(waits).then(() => {})
  }

  /** Queue a name without waiting; returns the promise when it needs a decode. */
  private request(name: string, prio: number): Promise<void> | null {
    if (this.disposed) return null
    const cur = this.pending.get(name)
    if (cur) {
      if (!cur.started && prio < cur.prio) cur.prio = prio
      return cur.promise
    }
    // A donor's buffer at our rate stands in for a decode.
    const lent = this.donor?.peek(name)
    if (lent && lent.sampleRate === this.context.sampleRate) {
      this.adopt(name, lent)
      this.stats.borrowed++
      return null
    }
    if (!this.encoded.has(name)) return null
    let resolve!: () => void
    const promise = new Promise<void>((r) => (resolve = r))
    this.pending.set(name, { prio, seq: this.seq++, promise, resolve, started: false })
    this.stats.queueLength = this.pending.size
    this.pump()
    return promise
  }

  private pump(): void {
    while (this.running < MAX_CONCURRENT_DECODES) {
      let best: [string, Pending] | null = null
      for (const e of this.pending) {
        if (e[1].started) continue
        if (!best || e[1].prio < best[1].prio || (e[1].prio === best[1].prio && e[1].seq < best[1].seq)) best = e
      }
      if (!best) return
      const [name, p] = best
      p.started = true
      this.running++
      void this.decode(name).finally(() => {
        this.running--
        this.pending.delete(name)
        this.stats.queueLength = this.pending.size
        p.resolve()
        this.pump()
      })
    }
  }

  private async decode(name: string): Promise<void> {
    const data = this.encoded.get(name)
    if (!data || this.disposed) return
    try {
      // decodeAudioData detaches what it is given: decode a copy and keep the encoded file.
      const buffer = await this.context.decodeAudioData(data.slice(0))
      if (this.disposed) return
      this.stats.decoded++
      this.adopt(name, buffer)
    } catch (err) {
      console.warn('[sampleStore] decode failed', name, err)
    }
  }

  private adopt(name: string, buffer: AudioBuffer): void {
    const old = this.resident.get(name)
    if (old) this.bytesNow -= old.bytes
    const bytes = bytesOf(buffer)
    this.resident.delete(name)
    this.resident.set(name, { buffer, bytes })
    this.bytesNow += bytes
    this.sync()
    this.trim()
  }

  private sync(): void {
    const s = this.stats
    s.residentBytes = this.bytesNow
    s.residentCount = this.resident.size
    if (this.bytesNow > s.peakResidentBytes) s.peakResidentBytes = this.bytesNow
  }

  /** Evicts the least recently used unprotected buffers until the store fits its budget. */
  private trim(): void {
    if (this.keepAll || this.bytesNow <= this.budget) return
    for (const [name, r] of this.resident) {
      if (this.bytesNow <= this.budget) break
      if (this.isProtected(name)) continue
      this.resident.delete(name)
      this.bytesNow -= r.bytes
      this.stats.evicted++
    }
    this.sync()
  }

  setBudget(bytes: number): void {
    this.budget = Math.max(0, bytes)
    this.stats.budgetBytes = this.budget
    this.trim()
  }

  // ───────── keep everything (a MIDI keyboard is connected) ─────────

  /** How long after the last device leaves the store keeps everything before it shrinks to its budget. */
  static readonly KEEP_ALL_GRACE_MS = 15000

  /**
   * On: no eviction, every encoded file is decoded in the background (nearest `centre` first, see `setCentre`).
   * Off: after `KEEP_ALL_GRACE_MS` the store is trimmed back to its budget.
   */
  setKeepAll(on: boolean): void {
    if (this.keepAllTimer) {
      clearTimeout(this.keepAllTimer)
      this.keepAllTimer = null
    }
    if (on) {
      this.keepAll = true
      this.fillBackground()
      return
    }
    if (!this.keepAll) return
    this.keepAllTimer = setTimeout(() => {
      this.keepAllTimer = null
      this.keepAll = false
      // Whatever was only queued in the background is dropped.
      for (const [name, p] of this.pending) {
        if (p.started || p.prio !== DecodePriority.Background) continue
        this.pending.delete(name)
        p.resolve()
      }
      this.stats.queueLength = this.pending.size
      this.trim()
    }, SampleStore.KEEP_ALL_GRACE_MS)
  }

  isKeepAll(): boolean {
    return this.keepAll
  }

  /** The order the background fill takes: names listed first are decoded first. */
  setFillOrder(names: readonly string[]): void {
    this.bgNames = names
    if (this.keepAll) this.fillBackground()
  }

  private fillBackground(): void {
    const order = [...this.bgNames, ...this.encoded.keys()]
    // Priorities are equal, so the queue order (seq) is the order of this loop; names already queued are only
    // re-ranked when they are still waiting at a worse class.
    for (const name of order) {
      if (this.resident.has(name) || !this.encoded.has(name)) continue
      this.request(name, DecodePriority.Background)
    }
  }

  // ───────── counters ─────────

  /** A note found its buffer missing (called by the sampler wrapper). */
  noteMiss(kind: 'live' | 'song' | 'other', waitedMs: number): void {
    const s = this.stats
    s.cacheMisses++
    s.delays.push({ kind, ms: waitedMs })
    if (s.delays.length > 2000) s.delays.shift()
    if (kind === 'live') s.delayedLive++
    else if (kind === 'song') s.lateSong++
    else s.delayedOther++
  }

  noteDropped(): void {
    this.stats.dropped++
  }

  dispose(): void {
    this.disposed = true
    if (this.keepAllTimer) clearTimeout(this.keepAllTimer)
    for (const p of this.pending.values()) p.resolve()
    this.pending.clear()
    this.resident.clear()
    this.encoded.clear()
    this.pins.clear()
    this.wanted.clear()
    this.bytesNow = 0
    this.sync()
  }
}
