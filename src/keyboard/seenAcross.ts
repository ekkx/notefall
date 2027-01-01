/**
 * `nfAcross(v)` = how far a key is seen across and not from above (v = from its surface to the camera, world): 0 from above to the ends of the keyboard, to the bit, 1 from the
 * pianist's eyes, from the side and from behind. What a key shows only there goes by it: from above the tops and walls of the black keys mirror the dark, and
 * their roundings run along the picture's columns. Seen across they mirror what shines behind the keys, and a rounding that is thinner than a pixel breaks into a row of dots.
 */
export const ACROSS_GLSL = /* glsl */ `
float nfAcross(vec3 v) { return max(smoothstep(0.02, 0.3, -v.y), 1.0 - smoothstep(0.7, 0.85, v.z)); }
/** What keeps a mirrored light from a surface that turns (n) or stands so flat to the eye that a pixel sees all of it at once. */
float nfThin(vec3 n, vec3 p, vec3 v) {
  float turn = length(fwidth(n));
  return smoothstep(0.05, 0.25, abs(dot(normalize(cross(dFdx(p), dFdy(p))), v))) / (1.0 + 12.0 * turn * turn);
}
/** The long edges of a black key's top, where its rounding runs (p = mesh axes): by the distance to them, never narrower than a pixel and the weaker for it, so an even line at every size and angle. */
float nfTopEdge(vec3 p) {
  const float HALF = 0.0045; // of the rounding's width
  float off = length(vec2(abs(p.x) - 0.0424, p.z - 0.4199)), px = length(vec2(dFdx(off), dFdy(off)));
  return (1.0 - smoothstep(0.0, HALF + px, off)) * HALF / (HALF + px) * smoothstep(-1.54, -1.51, p.y);
}
`
