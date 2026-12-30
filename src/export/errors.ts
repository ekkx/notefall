import type { ExportCause } from '../usage/events'

/** An export failure whose message is already translated and meant for the screen. `reason` is its code in the usage event. */
export class UserError extends Error {
  constructor(
    message: string,
    readonly reason: ExportCause,
  ) {
    super(message)
  }
}

/** A step of the export threw an error that may say nothing by itself; `step` is then its code in the usage event. */
export class StepFailed extends Error {
  constructor(
    readonly step: ExportCause,
    readonly error: unknown,
  ) {
    super(`${step}: ${error}`, { cause: error })
    this.name = 'StepFailed'
  }
}

/** `e` as an error of that step, unless it already says what it is. */
export function inStep(step: ExportCause, e: unknown): unknown {
  const known = [UserError, EncoderFailed, MuxerEmptyOutput, AudioRenderAborted, VideoRenderAborted, StepFailed]
  return known.some((k) => e instanceof k) ? e : new StepFailed(step, e)
}

/** The browser's video or audio encoder gave up during the render. */
export class EncoderFailed extends Error {
  constructor(error: unknown) {
    super(error instanceof Error ? error.message : String(error))
    this.name = 'EncoderFailed'
  }
}

/**
 * Thrown when the caller's `AbortSignal` aborts during a render. Surfaces
 * so the UI layer can skip the download and quietly tear down the modal
 * without the generic "could not export audio" error toast.
 */
export class AudioRenderAborted extends Error {
  constructor() {
    super('Audio render aborted')
    this.name = 'AudioRenderAborted'
  }
}

export class VideoRenderAborted extends Error {
  constructor() {
    super('Video render aborted')
    this.name = 'VideoRenderAborted'
  }
}

/** The muxer finalized without producing an output buffer. */
export class MuxerEmptyOutput extends Error {
  constructor() {
    super('Muxer produced no data')
    this.name = 'MuxerEmptyOutput'
  }
}
