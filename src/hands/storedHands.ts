// The hands made for a song, kept in this browser for a while: the same notes opened again play with them at once, and nothing is asked for. They can always
// be made again, so whatever goes wrong here costs no more than the next request. No names are kept, and of the notes only a number they all add up to.
import { columnsOf, sumOf, type AskedNote } from './askedNotes'
import { HEAD_SINCE, packHands, unpackHands, type SongHands } from './songHands'

/** Hands are kept until they have not been used for this long (ms) .. */
const DAYS_30 = 30 * 86_400_000
/** .. and while all of them take no more than this; the ones not used for longest go first (bytes). */
const MOST = 100e6
/** The browser has to have this much room besides: recorded takes come first (bytes). */
const SPARE = 200e6
/** Nobody waits longer than this for the disk (ms). Not shorter: the page may stand still for a moment while a song opens, and a miss is a request. */
const PATIENCE = 3000

export type Entry = {
  key: string
  /** as the answer said it (`kind`), 0 = it did not: the oldest */
  kind: number
  size: number
  /** last, ms */
  used: number
  /** the hands lack their head and have had their one asking for it */
  retried?: boolean
}
/** Where they lie. Every promise may reject. */
export type Shelf = {
  entries(): Promise<Entry[]>
  read(key: string): Promise<Uint8Array | undefined>
  /** all of it or nothing; an entry without bytes keeps those it has */
  write(put: { entry: Entry; bytes?: Uint8Array } | null, drop: string[]): Promise<void>
}

/** The same notes, hands and fingers set by the user included, give the same key. */
export const keyOf = (notes: readonly AskedNote[]): Promise<string> => sumOf(columnsOf(notes))

const fresh = (e: Entry) => Date.now() - e.used < DAYS_30

export class StoredHands {
  /** the state the last edit left: the next edit of that song takes its place, or a long session would push everything else out */
  private edit: { song: number; key: string } | null = null
  private writing: Promise<unknown> = Promise.resolve()

  constructor(private readonly shelf: Shelf = browserShelf(), private readonly patience = PATIENCE) {}

  /** The hands made for exactly these notes, if there are any; `old` = to be asked for again: the server has made a newer kind since, for any song, or they have
   *  no head (said once a song and kind, or a head that cannot be made would be asked for at every opening). Never rejects, never takes long. */
  find(notes: readonly AskedNote[]): Promise<{ hands: SongHands; old: boolean } | null> {
    return new Promise((ok) => {
      const late = setTimeout(() => ok(null), this.patience)
      this.look(notes).catch(() => null).then((r) => { clearTimeout(late); ok(r) })
    })
  }

  /** Would `find` give hands of the newest kind? Without reading them. Never rejects, never takes long. */
  has(notes: readonly AskedNote[]): Promise<boolean> {
    const look = async () => {
      const key = await keyOf(notes)
      const all = await this.shelf.entries()
      const entry = all.find((e) => e.key === key)
      // (an entry of a kind from before the head is known to have none without being read)
      return !!entry && fresh(entry) && (entry.retried || entry.kind >= HEAD_SINCE) && !all.some((e) => e.kind > entry.kind)
    }
    return new Promise((ok) => {
      const late = setTimeout(() => ok(false), this.patience)
      look().catch(() => false).then((r) => { clearTimeout(late); ok(r) })
    })
  }

  private async look(notes: readonly AskedNote[]) {
    const key = await keyOf(notes)
    const all = await this.shelf.entries()
    const entry = all.find((e) => e.key === key)
    if (!entry || !fresh(entry)) return null
    const bytes = await this.shelf.read(key)
    const hands = bytes ? await unpackHands(bytes).catch(() => null) : null
    const newer = all.some((e) => e.kind > entry.kind)
    const headless = !!hands && !newer && !entry.retried && !hands.eyes
    // (written by another version of the app, or damaged)
    this.shelf.write(hands && { entry: { ...entry, used: Date.now(), ...(headless && { retried: true }) } }, hands ? [] : [key]).catch(() => {})
    return hands && { hands, old: newer || headless }
  }

  /** Keeps the hands made for `notes`. `edited` = for an edit of this loaded song. */
  keep(notes: readonly AskedNote[], hands: SongHands, edited?: number): Promise<void> {
    const write = async () => {
      const [key, bytes] = await Promise.all([keyOf(notes), packHands(hands)])
      const before = this.edit && this.edit.song === edited ? this.edit.key : null
      const there = await this.shelf.entries()
      const kind = hands.kind ?? 0
      // (an answer to that one asking which has none again is the last: see `find`)
      const retried = !hands.eyes && there.some((e) => e.key === key && e.kind === kind && e.retried)
      const all = there.filter((e) => e.key !== key).sort((a, b) => b.used - a.used)
      let room = MOST - bytes.length
      const drop = all.filter((e) => e.key === before || !fresh(e) || (room -= e.size) < 0).map((e) => e.key)
      await this.shelf.write({ entry: { key, kind, size: bytes.length, used: Date.now(), ...(retried && { retried }) }, bytes }, drop)
      this.edit = edited === undefined ? null : { song: edited, key }
    }
    const done = this.writing.then(write).catch(() => {})
    this.writing = done
    return done
  }

  /** Lets go of what nobody has used for long. For when the page opens: a storage that never answers is then found out before it is needed. */
  async tidy(): Promise<void> {
    try {
      const old = (await this.shelf.entries()).filter((e) => !fresh(e))
      if (old.length) await this.shelf.write(null, old.map((e) => e.key))
    } catch { /* no storage */ }
  }
}

/** The browser's own storage. Where there is none, or it does not answer, everything rejects. */
function browserShelf(): Shelf {
  const ENTRIES = 'entries', HANDS = 'hands'
  let opened: Promise<IDBDatabase> | null = null
  const open = () => (opened ??= new Promise((ok, no) => {
    // (a private window may refuse, or never answer)
    setTimeout(() => no(new Error('hands: the storage does not answer')), PATIENCE)
    const r = indexedDB.open('notefall-hands', 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore(ENTRIES, { keyPath: 'key' })
      r.result.createObjectStore(HANDS)
    }
    r.onsuccess = () => {
      r.result.onversionchange = () => r.result.close() // (a newer version of the app in another tab)
      ok(r.result)
    }
    r.onerror = () => no(r.error)
  }))
  const during = async <T>(mode: IDBTransactionMode, act: (entries: IDBObjectStore, hands: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> => {
    const db = await open()
    return new Promise((ok, no) => {
      const t = db.transaction([ENTRIES, HANDS], mode)
      const r = act(t.objectStore(ENTRIES), t.objectStore(HANDS))
      t.oncomplete = () => ok(r?.result)
      t.onabort = () => no(t.error)
    })
  }
  return {
    entries: async () => (await during<Entry[]>('readonly', (entries) => entries.getAll())) ?? [],
    read: (key) => during<Uint8Array>('readonly', (_, hands) => hands.get(key)),
    async write(put, drop) {
      if (put?.bytes) {
        const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {}
        if (quota !== undefined && quota - (usage ?? 0) < SPARE) throw new Error('hands: no room to keep them')
      }
      await during('readwrite', (entries, hands) => {
        for (const key of drop) { entries.delete(key); hands.delete(key) }
        if (put) entries.put(put.entry)
        if (put?.bytes) hands.put(put.bytes, put.entry.key)
      })
    },
  }
}
