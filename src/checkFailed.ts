/** The check a page passes before it may ask (turnstile.ts) could not be made. */
export class CheckFailed extends Error {
  /** `blocked`: the script was refused each time, at once or with nothing in it, while the line was up, as an ad blocker does; trying again as things are cannot help */
  constructor(readonly stage: 'script' | 'check', readonly blocked = false) {
    super(`turnstile: ${stage}`)
    this.name = 'CheckFailed'
  }
}
