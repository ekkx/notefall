import { TRANSCRIBE_CACHE } from '../transcribe/model'
import type { SampleResponse, SampleStorage } from './instrument/types'

/**
 * Persistent on-disk sample cache backed by the Cache Storage API.
 *
 * smplr ships its own `CacheStorage` wrapper, but it caches *every*
 * response — including 404s and 5xx errors. If the user toggles
 * HQ Piano on before the sample files are deployed, the 404
 * responses get cached and persist after the files become
 * available, leaving specific samples permanently silent until the
 * user manually clears site data. We wrap our own layer that only
 * stores 200 responses so transient failures self-heal.
 *
 * Versioned cache name (`v2` and up) lets us invalidate on a code
 * deploy if we discover poisoned caches from older builds.
 *
 * Falls back to a plain `fetch` if Cache Storage isn't available
 * (e.g. third-party iframe, very old browser).
 */

// v3: previous (v2) builds passed a synthetic Response to cache.put,
// which in some browsers landed without a usable body — cache.match
// then returned undefined and every page reload re-fetched. Bump on
// any code change to invalidate previous-build entries.
//
// v4: the piano set changed (Salamander -> bitKlavier Grand); v3 held ~79 MB of
// the old files that nothing will ask for again, so it is purged like the rest.
//
// v5: the bitKlavier set was rebuilt (noise-gated), so a v4 cache holds files
// nothing asks for any more.
//
// v6: the set was rebuilt once more (the gate no longer leaks the floor at note starts).
//
// v7: the set gained the pedal noises (a new folder, so older entries are dead weight).
//
// v8: the pedal noises were reshaped (low thump cut, swish levelled).
//
// v9: the pedal noises keep their low end (a low shelf instead of a high-pass).
const CACHE_NAME = 'notefall-samples-v9'
/** Every store of the app that is in use. One with a name like ours that is not among them is left from an earlier version and is deleted. */
const IN_USE: readonly string[] = [CACHE_NAME, TRANSCRIBE_CACHE]
const OURS = /^(nf-|notefall-samples-)/

/** Whether Cache Storage is usable in this environment. */
export function isSampleCacheAvailable(): boolean {
  return typeof globalThis.caches !== 'undefined'
}

// One-time per-session diagnostic so the user can verify cache
// behaviour from the DevTools console. Logs the first hit + first
// miss only, to avoid 480 lines of spam.
let loggedHit = false
let loggedMiss = false

/**
 * Storage wrapper that caches successful (200) responses only.
 * 404 / 5xx / network failures fall through to the underlying
 * fetch on every call so a deferred file deployment becomes
 * playable as soon as it shows up, instead of being stuck behind
 * a cached failure forever.
 *
 * Uses `Request` + `Response.clone()` (same pattern as smplr's
 * built-in CacheStorage) — passing a synthesised `new Response(ab)`
 * to `cache.put` worked in Chrome but failed silently in some
 * other browsers, leaving the cache permanently empty.
 */
class StatusFilteredCacheStorage implements SampleStorage {
  constructor(private readonly cacheName: string) {}

  async fetch(url: string): Promise<SampleResponse> {
    const cache = isSampleCacheAvailable()
      ? await caches.open(this.cacheName).catch(() => null)
      : null
    const request = new Request(url, { method: 'GET' })

    if (cache) {
      const hit = await cache.match(request).catch(() => undefined)
      if (hit && hit.status === 200) {
        if (!loggedHit) {
          loggedHit = true
          // eslint-disable-next-line no-console
          console.info(
            '[sampleCache] cache HIT (' + this.cacheName + ') — subsequent samples served from Cache Storage',
          )
        }
        return hit
      }
    }

    if (!loggedMiss && cache) {
      loggedMiss = true
      // eslint-disable-next-line no-console
      console.info(
        '[sampleCache] cache MISS (' + this.cacheName + ') — fetching from network and persisting',
      )
    }

    const fresh = await fetch(request)
    if (cache && fresh.status === 200) {
      try {
        // clone() gives us an independent Response stream to hand
        // to cache.put; the original `fresh` still has an intact
        // body that smplr will read via `arrayBuffer()`.
        await cache.put(request, fresh.clone())
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[sampleCache] cache.put failed for', url, err)
      }
    }
    return fresh
  }
}

/** Returns the Cache Storage-backed sample storage, or a plain `fetch`
 *  when Cache Storage isn't available. */
export function createSampleStorage(): SampleStorage {
  if (!isSampleCacheAvailable()) return { fetch: (url) => fetch(url) }
  // Best-effort cleanup of older cache versions so they don't
  // silently consume disk forever. Fire-and-forget.
  void purgeLegacyCaches()
  return new StatusFilteredCacheStorage(CACHE_NAME)
}

async function purgeLegacyCaches(): Promise<void> {
  try {
    const old = (await caches.keys()).filter((name) => OURS.test(name) && !IN_USE.includes(name))
    await Promise.all(old.map((name) => caches.delete(name)))
  } catch {
    /* ignore */
  }
}

/**
 * Returns true if `url` is already present in the cache. Cheap probe
 * used by the UI to decide whether the HQ-piano toggle should warn
 * about a fresh download. A single hit isn't proof the *whole* sample
 * set is cached — but it's a strong signal (the first sample is
 * fetched eagerly and the rest follow), and probing every URL would
 * cost real disk-read time.
 */
export async function isUrlCached(url: string): Promise<boolean> {
  if (!isSampleCacheAvailable()) return false
  try {
    const cache = await caches.open(CACHE_NAME)
    const hit = await cache.match(url)
    return hit !== undefined
  } catch {
    return false
  }
}

/**
 * Drop every cached sample. Used by a "Clear sample cache" action in
 * the settings UI when the user wants to reclaim disk space.
 */
export async function clearSampleCache(): Promise<void> {
  if (!isSampleCacheAvailable()) return
  await purgeLegacyCaches()
  // Most likely a quota / permission edge case when this fails: surfacing the error gives the user nothing to act on.
  await caches.delete(CACHE_NAME).catch(() => {})
}
