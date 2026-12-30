import i18n from '../../i18n'
import { MAX_ENCODE_QUEUE, yieldToEventLoop } from '../async'
import { UserError } from '../errors'

/** How long an encoder that has work may show no sign of life before the export gives up. A slow one shows signs all the time. */
const LIMIT_MS = 60_000
/** Longer steps than this are time in which the page itself stood still (hidden, or the computer asleep). */
const LONGEST_STEP_MS = 1000

type Encoder = Pick<VideoEncoder, 'encodeQueueSize' | 'flush'>

export type EncoderWatch = {
  /** The encoder gave something back: call it from the output handler. */
  alive: () => void
  /** Wait until the encoder takes more. `check` throws what ends the wait early (cancel, encoder error). */
  room: (check: () => void) => Promise<void>
  /** `flush()`, but not for ever. */
  flush: () => Promise<void>
}

/** Waits for an encoder, but gives one that no longer answers up with a message: some take a few frames and then never give one back. */
export function watchEncoder(encoder: () => Encoder, limitMs = LIMIT_MS): EncoderWatch {
  let quiet = 0
  let last = 0
  let queued = 0
  const alive = () => {
    quiet = 0
  }
  const begin = () => {
    alive()
    last = performance.now()
    queued = encoder().encodeQueueSize
  }
  const look = () => {
    const now = performance.now()
    quiet += Math.min(now - last, LONGEST_STEP_MS)
    last = now
    const size = encoder().encodeQueueSize
    if (size < queued) alive()
    queued = size
    if (quiet > limitMs) throw new UserError(i18n.t('dialogs:export.stalled'), 'encoder_stalled')
  }
  return {
    alive,
    room: async (check) => {
      begin()
      while (encoder().encodeQueueSize > MAX_ENCODE_QUEUE) {
        await yieldToEventLoop()
        check()
        look()
      }
    },
    flush: async () => {
      begin()
      let timer: ReturnType<typeof setInterval> | undefined
      const givenUp = new Promise<never>((_, reject) => {
        timer = setInterval(() => {
          try {
            look()
          } catch (e) {
            reject(e)
          }
        }, 500)
      })
      try {
        await Promise.race([encoder().flush(), givenUp])
      } finally {
        clearInterval(timer)
      }
    },
  }
}
