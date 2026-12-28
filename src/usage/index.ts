/**
 * Anonymous usage analytics (PostHog EU Cloud), wrapped so the rest of
 * the app only ever sees `track(name, props)` and the opt-out API.
 *
 * Hard guarantees enforced here, NOT at call sites:
 *   - Disabled entirely unless a key is configured AND it's a prod
 *     build (dev / local clones send nothing — `posthog-js` is never
 *     even imported).
 *   - `navigator.doNotTrack` and a persisted user opt-out both hard-
 *     disable capture.
 *   - Everything PostHog can capture by itself is OFF except the page
 *     leave: only the explicit events in `events.ts` are sent. No
 *     DOM/text/input capture, no profiles (`identified_only`, we never
 *     `identify()`).
 *   - localStorage persistence only — no cookies, so no consent
 *     banner — while still allowing anonymous returning-user signal.
 *
 * See `events.ts` for the content-exclusion invariant.
 */
import type { SettingsArea } from './areas'
import type { EventName, LiveSource, UsageEvents } from './events'

const OPT_OUT_KEY = 'nf:analytics-optout'

const KEY = import.meta.env.VITE_POSTHOG_KEY as string | undefined
const HOST =
  (import.meta.env.VITE_POSTHOG_HOST as string | undefined) ??
  'https://eu.i.posthog.com'

type PostHog = (typeof import('posthog-js'))['default']
let ph: PostHog | null = null
let initStarted = false

type Send = <N extends EventName>(name: N, ...props: UsageEvents[N] extends undefined ? [] : [UsageEvents[N]]) => void
/** What happened while `posthog-js` was still loading; null once it is there or could not be loaded. */
let early: { name: EventName; props: object | undefined; at: Date }[] | null = []
const EARLY_MAX = 50

function dntEnabled(): boolean {
  if (typeof navigator === 'undefined') return false
  const v =
    navigator.doNotTrack ||
    // Legacy vendor-prefixed flags still set by some privacy tools.
    (window as unknown as { doNotTrack?: string }).doNotTrack ||
    (navigator as unknown as { msDoNotTrack?: string }).msDoNotTrack
  return v === '1' || v === 'yes'
}

export function isAnalyticsOptedOut(): boolean {
  try {
    return localStorage.getItem(OPT_OUT_KEY) === '1'
  } catch {
    return false
  }
}

export function setAnalyticsOptOut(optOut: boolean): void {
  try {
    localStorage.setItem(OPT_OUT_KEY, optOut ? '1' : '0')
  } catch {
    /* storage blocked — opt-out can't persist; treat as best-effort */
  }
  if (optOut) {
    if (early) early = []
    ph?.opt_out_capturing()
  } else if (ph) ph.opt_in_capturing({ captureEventName: false })
  // Opted out when the page loaded: nothing was set up then.
  else void initAnalytics()
}

/**
 * Single source of truth for "are we allowed to send anything". Every
 * `track` / `init` path gates on this, so flipping DNT or the opt-out
 * mid-session takes effect immediately without a reload.
 */
export function analyticsEnabled(): boolean {
  return (
    !!KEY &&
    import.meta.env.PROD &&
    !dntEnabled() &&
    !isAnalyticsOptedOut()
  )
}

export async function initAnalytics(): Promise<void> {
  if (initStarted || !analyticsEnabled()) return
  initStarted = true
  try {
    const mod = await import('posthog-js')
    mod.default.init(KEY as string, {
      api_host: HOST,
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: true,
      disable_session_recording: true,
      disable_surveys: true,
      // Left out, these four follow a switch in the PostHog project, and exceptions would bring their messages along.
      capture_exceptions: false,
      capture_performance: false,
      capture_heatmaps: false,
      capture_dead_clicks: false,
      person_profiles: 'identified_only',
      respect_dnt: true,
      // localStorage (not cookies) → first-party anonymous id, no
      // consent banner, retention/returning-user signal still works.
      persistence: 'localStorage',
      mask_all_text: true,
      mask_all_element_attributes: true,
    })
    ph = mod.default
    // posthog-js stores an opt-out of its own, which would outlive ours when the user came back in another visit.
    if (analyticsEnabled()) {
      if (ph.has_opted_out_capturing()) ph.opt_in_capturing({ captureEventName: false })
      for (const e of early ?? []) ph.capture(e.name, e.props, { timestamp: e.at })
    } else ph.opt_out_capturing()
  } catch {
    // Network blocked / script failed — analytics silently degrades to
    // a no-op, exactly like the dev/no-key path.
    ph = null
  }
  early = null
}

export const track: Send = (name, ...[props]) => {
  if (!analyticsEnabled()) return
  if (!ph) {
    if (early && early.length < EARLY_MAX) early.push({ name, props, at: new Date() })
    return
  }
  try {
    ph.capture(name, props)
  } catch {
    /* never let analytics throw into app code */
  }
}

const sentOnce = new Set<string>()
/** For what can happen again and again: one event per name and values in a visit. */
export const trackOnce: Send = (name, ...props) => {
  const key = JSON.stringify([name, ...props])
  if (sentOnce.has(key)) return
  sentOnce.add(key)
  track(name, ...props)
}

/** One settings edit, by the areas it changed. */
export function markSettingsChanged(areas: readonly SettingsArea[]): void {
  for (const area of areas) trackOnce('settings_changed', { area })
}

// Live performance fires hundreds of note events; we only want ONE
// `live_play_session` per input type per session (not per keystroke).
// (Its own set: this runs on every note, before the sound.)
const liveSeen = new Set<LiveSource>()

export function markLivePlay(source: LiveSource): void {
  if (liveSeen.has(source)) return
  liveSeen.add(source)
  track('live_play_session', { input: source })
}
