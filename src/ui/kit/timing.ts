/** A wait shows its progress only once it has run this long (ms): a short one is over before anyone could read it. Shared by the loading island's rows and the look switch's ring. */
export const PROGRESS_SHOW_MS = 400

/** Hands made again after an edit: their row shows once the new ones are this long in coming (ms; counted from the edit, or the end of its drag) .. */
export const REMAKING_SHOW_MS = 300
/** .. and then stays at least this long, so that it never only flashes. */
export const REMAKING_LEAST_MS = 600
