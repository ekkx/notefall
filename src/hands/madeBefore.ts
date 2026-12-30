// Hands that were made before, for whoever opened the same song: the server has them for a while and gives them at once. They are asked for by a number the song's
// notes add up to and can be read only with another one, so nothing of the song goes out here, and nobody without the song can do anything with them.
import { getApi } from '../api'
import { digest, hexOf, sumOf } from './askedNotes'
import type { NoteColumns } from './requestHands'
import { handsBlocks, type HandsBlock } from './songHands'

/** The blocks of the hands made for exactly these notes, in the order of the song. Throws when there are none (an `ApiError`), or when they cannot be had or read.
 *  The server works out both numbers in the same way: after a change here nothing is found any more. */
export async function* handsMadeBefore(notes: NoteColumns, signal: AbortSignal): AsyncGenerator<HandsBlock> {
  const own = await sumOf(notes)
  const [name, opens] = await Promise.all([digest(`BLOCKS_1 name ${own}`), digest(`BLOCKS_1 key ${own}`)])
  const key = await crypto.subtle.importKey('raw', opens, 'AES-GCM', false, ['decrypt'])
  const { body } = await getApi(`handMotions/${hexOf(name).slice(0, 32)}`, signal)
  if (!body) throw new Error('hands: an answer without a body')
  yield* handsBlocks(body, async (z) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: z.slice(0, 12) }, key, z.slice(12))))
}
