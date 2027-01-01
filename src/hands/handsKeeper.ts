// Keeps the hands that belong to the song: asks for them when they are looked at, asks for a part after an edit, and keeps the old ones until the new are
// there. Knows nothing of the app around it, so that all of this can be tested.
import { changedIn, changesOf, columnsOf, keptIn, meet, samePlaces, type AskedNote, type Changes, type Span } from './askedNotes'
import { HandsRefused, requestHands, type HandsRefusal, type HandsRequest } from './requestHands'
import { isWhole, lacksHead, layIn, TICKS, type SongHands } from './songHands'
import type { StoredHands } from './storedHands'

/** Hands and the notes they were made for, in the order of `hands.hand` / `hands.finger`. */
export type MadeHands = { notes: AskedNote[]; hands: SongHands }

/** Edits in a row are one request: it leaves once nothing has changed for this long (ms). */
const QUIET_MS = 500
/** Another speed or pitch makes every hand anew, and each time counts as a whole song: it has to stand this long (ms). */
const ANEW_QUIET_MS = 1500
/** Hands taken away (switched off, or for a moment by a look switch) drop the request that is under way after this long (ms); nothing goes out meanwhile. */
const LEAVE_MS = 1000
/** An edit over more music than this is asked for as a whole song (ticks). */
const PART_MOST = 60 * TICKS
/** Asked for as a whole after an edit, notes further than this from it keep the hand and finger they have (ticks). */
const KEEP_BEYOND = 4 * TICKS
/** A whole song whose answer broke off with hands already there is asked for again by itself this often; after one that went silent only once more. */
const AGAIN_CUT = 2
/** Hands of earlier states of the song (undo, redo) are kept up to this many bytes. */
const KEPT_BYTES = 40e6

export type KeeperState = { state: 'idle' } | { state: 'working' } | { state: 'ready' } | { state: 'error'; why: HandsRefusal; until?: string; of?: string; /** the word as it came, where `why` says less */ cause?: HandsRefusal }

type Failure = Extract<KeeperState, { state: 'error' }>

/** A changed place whose hands cannot be had for now. Everywhere else hands are asked for without it: the notes there go out as the hands there are have them. */
type Shut = {
  place: Span
  /** open again from this time on (ms) */
  until: number
  /** is it still what was refused? */
  holds: (c: Changes) => boolean
  /** asked for once more, by itself, when other hands have been made meanwhile */
  more: boolean
  why: Failure
}

type Run = { stop: AbortController; notes: AskedNote[]; whole: boolean }

/** Is most of `now` the same as before? If not, the hands there are do not fit any more. */
const mostly = (c: Changes, now: readonly AskedNote[]) => (now.length - c.added) * 2 >= now.length

const fitsPart = (c: Changes) => c.to - c.from <= PART_MOST

/** What is changed in `s`, to compare. */
const printOf = (c: Changes, s: Span) => JSON.stringify(changedIn(c, s).map(({ id: _id, ...n }) => n))

export class HandsKeeper {
  /** the finished hands, and those still arriving */
  made: MadeHands | null = null
  coming: MadeHands | null = null
  state: KeeperState = { state: 'idle' }
  /** after an error and until hands were made again: the spans (ticks) in which the song is no longer the one `made` was made for */
  holes: Span[] = []
  /** how much of what was asked for has arrived, 0 to 1 */
  fraction = 0
  /** where the playhead is, on the clock of the notes (ticks) */
  playhead: () => number = () => 0
  /** hands kept from earlier visits */
  stored: Pick<StoredHands, 'find' | 'has' | 'keep'> | null = null

  /** the loaded song: a number that grows with every load */
  private song = -1
  private wanted: (() => AskedNote[]) | null = null
  /** counts the calls of `want`; the notes of the last one are read once */
  private stand = 0
  private now: { stand: number; notes: AskedNote[] } | null = null
  private judged = new WeakMap<AskedNote[], { stand: number; fits: boolean }>()
  private kept: MadeHands[] = []
  private shut: Shut[] = []
  /** places whose part failed and a whole song was asked for in its stead: a place has that once */
  private stead: Span[] = []
  private saved: { song: number; hands: Promise<MadeHands | null> } | null = null
  /** a whole song of this load has been asked for: what it came without, another one would not bring */
  private askedWhole = false
  private run: Run | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()
  private waiting: (() => void)[] = []

  constructor(private readonly ask: typeof requestHands = requestHands, private readonly quietMs = QUIET_MS) {}

  subscribe(l: () => void): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  /** The finished hands, if they are those of the loaded song `song`, .. */
  madeFor(song: number): MadeHands | null {
    return this.song === song ? this.made : null
  }

  /** .. and those still arriving. */
  comingFor(song: number): MadeHands | null {
    return this.song === song ? this.coming : null
  }

  /** Are these hands still for the song as it stands, at least in most places? Ones that are not are not to be drawn. */
  fits(m: MadeHands): boolean {
    if (!this.wanted) return true
    let j = this.judged.get(m.notes)
    if (j?.stand !== this.stand) {
      if (this.now?.stand !== this.stand) this.now = { stand: this.stand, notes: this.wanted() }
      this.judged.set(m.notes, (j = { stand: this.stand, fits: samePlaces(m.notes, this.now.notes) }))
    }
    return j.fits
  }

  /** Is anything being asked for or waited with? */
  busy(): boolean {
    return !!this.run || this.timer !== undefined || (!!this.saved && !!this.wanted)
  }

  /** Will new hands be asked for once the edit under way has gone quiet? */
  willAsk(): boolean {
    if (this.timer === undefined || this.run || !this.wanted || !this.made) return false
    const notes = this.wanted()
    return [this.made, ...this.kept].every((m) => this.isNew(changesOf(m.notes, notes)))
  }

  /** .. and has the answer to come from the server? One kept in this browser from before is there as soon as the edit has gone quiet. */
  async willFetch(): Promise<boolean> {
    if (!this.willAsk()) return false
    return !(await this.stored?.has(this.wanted!()))
  }

  /** Are the hands there being made again, or about to be? `asking`: a request is out (else an edit has yet to go quiet, and `willAsk` tells whether anything
   *  will be asked). `share`: how much has arrived, where the answer comes in blocks. */
  remaking(): { asking: boolean; share: number | null } | null {
    if (!this.wanted || !this.made || (!this.run && this.timer === undefined)) return null
    // (a run that only looks into the browser's store has not asked anything yet)
    return { asking: !!this.run && this.state.state === 'working', share: this.run?.whole && this.fraction > 0 ? this.fraction : null }
  }

  /** Resolves once nothing is. */
  settled(): Promise<void> {
    return this.busy() ? new Promise((ok) => this.waiting.push(ok)) : Promise.resolve()
  }

  /** The hands a project file brings for `song` (null = none). */
  open(song: number, hands: Promise<MadeHands | null>): void {
    const saved = { song, hands: hands.catch((e) => { console.error('hands: the saved ones could not be read', e); return null }) }
    this.saved = saved
    // the song before is gone, also when nobody has asked for the new one's hands yet
    if (song !== this.song) {
      this.stop()
      this.wanted = null
      this.state = { state: 'idle' } // (what was being made is not any more, also when the new one has no song and nothing else follows)
    }
    void saved.hands.then((m) => {
      if (this.saved !== saved) return
      this.saved = null
      if (m && song >= this.song) {
        this.newSong(song)
        this.made = m
      }
      this.decide()
    })
  }

  /** The loaded song `song` stands as `notes` says (read when it is needed: a drag calls this at every step). null = nobody looks at the hands: nothing goes
   *  out any more, whatever was under way. */
  want(song: number, notes: (() => AskedNote[]) | null): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.wanted = notes
    this.stand++
    if (!notes) {
      if (this.run) this.timer = setTimeout(() => { this.timer = undefined; this.stop(); this.changed({ state: 'idle' }) }, LEAVE_MS)
      return this.changed()
    }
    if (song !== this.song) {
      if (this.made && !this.isNew(changesOf(this.made.notes, notes()))) this.song = song // (the same song loaded once more)
      else this.newSong(song)
    }
    // the first hands of a song at once; after an edit when it has gone quiet
    if (!this.made && !this.run && this.state.state !== 'error') this.decide()
    else this.later(this.quietMs)
  }

  /** Looks again in `ms`, unless something changes; the song will then have stood as it is for `quiet` ms. */
  private later(ms: number, quiet = ms): void {
    this.timer = setTimeout(() => { this.timer = undefined; this.decide(quiet) }, ms)
    this.changed()
  }

  /** Once more after an error. */
  again(): void {
    if (this.state.state !== 'error') return
    for (const s of this.shut) if (s.until === Infinity) s.more = true
    this.oneMore()
    this.decide()
  }

  /** Opens one of the places that are to be asked for once more. The others wait for its hands: together they might be a whole song. */
  private oneMore(): void {
    const i = this.shut.findIndex((s) => s.more)
    if (i >= 0) this.shut.splice(i, 1)
  }

  private isNew = (c: Changes) => c.added > 0 || c.gone > 0

  private changed(state?: KeeperState): void {
    if (state) this.state = state
    for (const l of this.listeners) l()
    if (!this.busy()) for (const ok of this.waiting.splice(0)) ok()
  }

  private stop(): void {
    this.run?.stop.abort()
    this.run = null
  }

  private newSong(song: number): void {
    this.stop()
    this.song = song
    this.made = this.coming = null
    this.kept = []
    this.shut = []
    this.stead = []
    this.holes = []
    this.askedWhole = false
    this.state = { state: 'idle' }
  }

  /** The hands in `made` are those of `notes`, everywhere or everywhere but in the places that are shut. */
  private done(notes: AskedNote[]): void {
    const last = this.shut[this.shut.length - 1]
    this.holes = this.made && last ? changesOf(this.made.notes, notes).spans : []
    this.changed(this.holes.length ? last.why : { state: 'ready' })
  }

  /** What may be asked for: `notes` with the places that are shut as they are in `made`. */
  private askable(notes: AskedNote[]): AskedNote[] {
    this.shut = this.shut.filter((s) => s.until > Date.now())
    if (!this.made || !this.shut.length) return notes
    const c = changesOf(this.made.notes, notes)
    if (!mostly(c, notes)) return notes
    this.shut = this.shut.filter((s) => s.holds(c))
    return this.shut.length ? keptIn(this.made.notes, notes, c, this.shut.map((s) => s.place)) : notes
  }

  /** Takes hands that are there already for exactly the notes `asked`, while the song stands as `now`. */
  private takeKept(asked: AskedNote[], now: AskedNote[]): boolean {
    for (const m of this.made ? [this.made, ...this.kept] : this.kept) {
      const c = changesOf(m.notes, asked)
      if (this.isNew(c)) continue
      this.stop()
      this.coming = null
      this.made = { hands: m.hands, notes: m.notes.slice() }
      // (the ids are those of the song as it stands)
      asked.forEach((n, i) => { this.made!.notes[c.was[i]] = { ...m.notes[c.was[i]], id: n.id } })
      this.keep(this.made)
      if (asked === now) this.shut = []
      this.done(now)
      return true
    }
    return false
  }

  private keep(m: MadeHands): void {
    this.kept = [m, ...this.kept.filter((k) => k.hands !== m.hands)]
    let bytes = 0
    this.kept = this.kept.filter((k, i) => (bytes += 2 * k.hands.at[0].byteLength) <= KEPT_BYTES || i === 0)
  }

  private decide(quiet = Infinity): void {
    if (!this.wanted || (this.saved && this.saved.song === this.song)) return this.changed()
    const notes = this.wanted()
    if (!notes.length) {
      this.stop()
      this.made = this.coming = null
      return this.done(notes)
    }
    const asked = this.askable(notes)
    if (this.takeKept(notes, notes) || (asked !== notes && this.takeKept(asked, notes))) return
    const last = this.run?.notes ?? this.made?.notes
    if (quiet < ANEW_QUIET_MS && last && !samePlaces(last, notes)) return this.later(ANEW_QUIET_MS - quiet, ANEW_QUIET_MS)
    if (this.run?.whole) {
      const c = changesOf(this.run.notes, notes)
      // a whole song on its way that still fits is not thrown away: what changed since follows as a part
      if (!this.isNew(c) || mostly(c, notes)) return this.changed()
    }
    const c = this.made && changesOf(this.made.notes, asked)
    // hands without their head (a project can bring such) cannot get one from a part: their first edit asks for the whole song
    const headless = !!this.made && !this.askedWhole && lacksHead(this.made.hands)
    void this.find(notes, asked, c, !!c && mostly(c, asked) && fitsPart(c) && !headless)
  }

  /** Before anything is asked for (`start`): the hands may be in this browser from an earlier visit. Then nothing goes out. */
  private async find(notes: AskedNote[], asked: AskedNote[], c: Changes | null, part: boolean): Promise<void> {
    if (!this.stored) return this.start(notes, asked, c, part)
    this.stop()
    const run: Run = { stop: new AbortController(), notes, whole: !part }
    this.run = run
    this.fraction = 0
    this.changed()
    const found = await this.stored.find(asked)
    if (this.run !== run) return
    this.run = null
    if (found && !found.old) return this.take({ notes: asked, hands: found.hands }, notes, asked, c)
    if (found && !part) {
      // made anew without being asked; the older ones play until the new are there
      this.made = { notes: asked, hands: found.hands }
      this.coming = c = null
      this.keep(this.made)
    }
    if (!this.wanted) return this.changed({ state: 'idle' })
    return this.start(notes, asked, c, part)
  }

  /** The hands `m` of `asked` are there, while the song stands as `notes`; `c` = what had changed since the ones before. */
  private take(m: MadeHands, notes: AskedNote[], asked: AskedNote[], c: Changes | null): void {
    this.made = m
    this.keep(m)
    this.run = this.coming = null
    if (!c || !mostly(c, asked)) this.shut = this.stead = [] // (all is new, the times as well)
    this.done(notes)
    if (this.timer === undefined) {
      this.oneMore()
      this.decide() // (the song may have changed meanwhile)
    }
  }

  /** What is sent: the notes that were there before with the times, hands and fingers they have. */
  private body(notes: AskedNote[], c: Changes | null, part: boolean): { notes: AskedNote[]; ask: HandsRequest } {
    const before = this.made
    if (!before || !c || !mostly(c, notes)) return { notes, ask: { notes: columnsOf(notes) } }
    const sent = notes.map((n, i) => (c.was[i] < 0 ? n : { ...before.notes[c.was[i]], id: n.id }))
    const byId = new Map(before.notes.map((n, i) => [n.id, i]))
    const columns = columnsOf(sent, (i) => {
      const k = c.was[i] >= 0 ? c.was[i] : part ? (byId.get(sent[i].id) ?? -1) : -1
      const far = sent[i].off < c.from - KEEP_BEYOND || sent[i].on > c.to + KEEP_BEYOND
      return k < 0 || (!part && !far) ? null : { hand: before.hands.hand[k], finger: before.hands.finger[k], keep: !part }
    })
    return { notes: sent, ask: { notes: columns, ...(part ? { part: { from: c.from, to: c.to }, song: before.hands.song } : {}) } }
  }

  /** Asks for the hands of `asked` (see `askable`), with the changes `c` since `made`, while the song stands as `notes`. */
  private async start(notes: AskedNote[], asked: AskedNote[], c: Changes | null, part: boolean, again = 0): Promise<void> {
    this.stop()
    const { notes: sent, ask } = this.body(asked, c, part)
    // what has arrived of the very same notes stays: every block of a song is the same whenever it is asked for
    const there = !part && this.coming && !this.isNew(changesOf(this.coming.notes, sent)) ? this.coming.hands : null
    const at = part ? 0 : Math.round(this.playhead())
    if (at > 0) ask.at = at
    const run: Run = { stop: new AbortController(), notes, whole: !part }
    if (!part) this.askedWhole = true
    const before = this.made
    this.run = run
    this.coming = there && { notes: sent, hands: there }
    this.fraction = 0
    this.changed({ state: 'working' })
    let got: SongHands | null = there
    try {
      await this.ask(ask, run.stop.signal, (block) => {
        if (this.run !== run) return
        if (part) got = layIn(got ?? before!.hands, block)
        else {
          got = layIn(got, block, true)
          this.coming = { notes: sent, hands: got }
        }
        this.fraction = got.have.reduce((s, r) => s + r[1] - r[0], 0) / got.total
        this.changed()
      }, () => !!this.wanted)
      if (this.run !== run) return
      const all = got as SongHands | null
      // (the string for the next edit comes with the last block)
      if (!all || !isWhole(all) || !all.song) throw new HandsRefused('failed')
      void this.stored?.keep(asked, all, part ? this.song : undefined)
      this.take({ notes: sent, hands: all }, notes, asked, c)
    } catch (e) {
      if (this.run !== run) return // replaced by a newer request
      this.run = null
      const no = e instanceof HandsRefused ? e : new HandsRefused('failed')
      const silent = no.word === 'silent'
      const why: Failure = { state: 'error', why: silent ? 'failed' : no.word, until: no.until, of: no.of, ...(silent && { cause: no.word }) }
      const until = Date.parse(no.until ?? '')
      const edit = c && mostly(c, asked) ? c : null
      const tooNew = !!edit && no.of === 'minutes' && until > Date.now()
      if (edit && tooNew) {
        // (of several places the widest is the likeliest to be what was too much: the others are asked for without it)
        const place = edit.spans.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a))
        const much = changedIn(edit, place).length
        this.shut.push({ place, until, holds: (now) => changedIn(now, place).length >= much, more: false, why })
      }
      if (!this.wanted || no.word === 'unwanted') {
        // nobody looks any more, or only just again
        this.state = { state: 'idle' }
        return this.decide()
      }
      if (part && no.word === 'again') return void this.start(notes, asked, c, false)
      if (part && edit && why.why === 'failed') {
        // once more as it is (a line may break), then the whole song in its stead
        if (!silent && !again) return void this.start(notes, asked, c, true, 1)
        if (edit.spans.some((s) => !this.stead.some((q) => meet(s, q)))) {
          this.stead.push(...edit.spans)
          return void this.start(notes, asked, c, false, AGAIN_CUT)
        }
      }
      const some = !part && !!(this.coming as MadeHands | null)?.hands.have.length
      if (some && why.why === 'failed' && again < AGAIN_CUT) return void this.start(notes, asked, c, false, silent ? AGAIN_CUT : again + 1)
      if (!some) this.coming = null
      if (!(e instanceof HandsRefused)) console.error('hands: the answer could not be used', e)
      if (this.made && !this.isNew(changesOf(this.made.notes, notes))) {
        // (only better ones were wanted: those there are stay)
        this.coming = null
        return this.done(notes)
      }
      const stead = !part && !!edit && fitsPart(edit)
      if (edit && !tooNew && (why.why === 'failed' || (stead && why.why !== 'offline'))) {
        for (const place of edit.spans) {
          const then = printOf(edit, place)
          this.shut.push({ place, until: until > Date.now() ? until : Infinity, holds: (now) => printOf(now, place) === then, more: stead, why })
        }
      }
      this.holes = this.made ? changesOf(this.made.notes, notes).spans : []
      this.changed(why)
      if (tooNew && this.timer === undefined) this.decide()
    }
  }
}
