/** Safari, on any device of Apple's: it needs care that no other browser does, and no feature test tells. */
export function isSafari(): boolean {
  return typeof navigator !== 'undefined' && navigator.vendor === 'Apple Computer, Inc.'
}
