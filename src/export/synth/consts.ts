// Mirror engine.ts. The lookahead has no audible-click concern in an
// offline render (samples are perfectly quantum-aligned), but matching
// the live engine's offset means a re-rendered take lines up sample-
// for-sample with what the user heard during preview.
export const LOOKAHEAD = 0.015
export const STOP_BUFFER = 0.02

/** The export's sample rate is decided in `../sampleRate.ts`. */

/**
 * Seconds rendered before the timeline's 0 and dropped afterwards. Chrome's
 * DynamicsCompressorNode (the output limiter) ramps up over the first ~100 ms
 * of a context's time (a signal there comes out up to 10 dB low), so a note
 * at the very start of an export would be dull and quiet.
 */
export const RENDER_LEAD = 0.2
