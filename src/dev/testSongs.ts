// Dev-only: the local test songs (`Test - *.nfz`), listed by the dev server's `/__test-songs/` plugin (vite.config.ts).
// Shown in File > Demo Songs while dev tools are on. Everything here is constant / empty in production builds.
import { useSyncExternalStore } from 'react'
import { devToolsEnabled, subscribeDevMode } from './mode'

export type TestSong = { label: string; url: string }
type State = { dir: string | null; songs: TestSong[] }

const EMPTY: State = { dir: null, songs: [] }
let state: State = EMPTY
let asked = false
const subs = new Set<() => void>()

function set(next: State): void {
  state = next
  subs.forEach((f) => f())
}

function ask(): void {
  if (!import.meta.env.DEV || asked || !devToolsEnabled()) return
  asked = true
  fetch('/__test-songs/index.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { dir?: string | null; files?: string[] } | null) => {
      if (!j || !Array.isArray(j.files)) return
      set({
        dir: j.dir ?? null,
        songs: j.files.map((f) => ({ label: f.replace(/\.nfz$/i, '').replace(/_/g, ':'), url: `/__test-songs/${encodeURIComponent(f)}` })),
      })
    })
    .catch(() => {
      /* no dev server plugin / not found: show nothing */
    })
}

function subscribe(fn: () => void): () => void {
  subs.add(fn)
  const off = subscribeDevMode(() => {
    ask()
    fn()
  })
  ask()
  return () => {
    subs.delete(fn)
    off()
  }
}

function snapshot(): State {
  return import.meta.env.DEV && devToolsEnabled() ? state : EMPTY
}

/** The test songs while dev tools are on (empty otherwise, and in production). */
export function useTestSongs(): TestSong[] {
  return useSyncExternalStore(subscribe, snapshot).songs
}

/** For the dev panel readout. */
export function testSongsState(): { dir: string | null; count: number } {
  ask()
  return { dir: state.dir, count: state.songs.length }
}
