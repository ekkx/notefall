/** The site key of the check a page passes before it asks for hands (public by nature). It stands here rather than in a build variable, which a project can
 *  forget: without it every request would be refused. `check:dist` fails while it is empty. A dev server goes without, or with `VITE_HANDS_CHECK_KEY`. */
export const HANDS_CHECK_KEY = '0x4AAAAAAHH_W0SGxVy8pKqF'
