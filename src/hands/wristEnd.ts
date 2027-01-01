import * as THREE from 'three'

/** Rows from the rim to the top, and places round each of them. */
const ROWS = 7, ROUND = 56
/** The rim lies this far within the skin (share of the radius), or it would show through it as a line. */
const WITHIN = 0.985

/** One place on the skin's section: between two vertices, on the edge from `a` to `b`. */
type OnEdge = { a: number; b: number; t: number; x: number; y: number }

/**
 * A hand is one skin with its arm, and hollow: where the arm in front of it has faded away (handFade.ts), one would look into it and out again at the other side. So it gets an end of its own inside the
 * wrist, rounded: nobody sees it unless the arm before it is clear. Every row of it is the skin's own section there, made smaller, and moves with that skin's bones: so it stays inside however the wrist
 * bends. It has one color, that of the skin around it.
 *
 * `joint`, `way`: the wrist's joint and the way from there to the elbow (length 1); `at`: how far along that the rim lies, `high`: how far the top stands out over it. All in the units of the geometry,
 * at rest. Returns the first vertex of it: all from there on are new.
 */
export function closeWrist(g: THREE.BufferGeometry, joint: THREE.Vector3, way: THREE.Vector3, at: number, high: number): number {
  const old = g.attributes as Record<string, THREE.BufferAttribute>, pos = old.position, index = g.index!, first = pos.count
  const side = new THREE.Vector3(Math.abs(way.x) < 0.7 ? 1 : 0, Math.abs(way.x) < 0.7 ? 0 : 1, 0).cross(way).normalize(), up = new THREE.Vector3().crossVectors(way, side)
  const v = new THREE.Vector3(), place = new Float32Array(3 * first)
  for (let i = 0; i < first; i++) {
    v.fromBufferAttribute(pos, i).sub(joint)
    place.set([v.dot(side), v.dot(up), v.dot(way)], 3 * i)
  }
  /** The section so far up the arm: its middle, and the skin in every direction from there. */
  const section = (far: number): { x: number; y: number; skin: OnEdge[] } => {
    const pieces: [OnEdge, OnEdge][] = []
    for (let i = 0; i < index.count; i += 3) {
      const ends: OnEdge[] = []
      for (let k = 0; k < 3; k++) {
        const a = index.getX(i + k), b = index.getX(i + ((k + 1) % 3)), za = place[3 * a + 2] - far, zb = place[3 * b + 2] - far
        if (za < 0 === zb < 0) continue
        const t = za / (za - zb)
        ends.push({ a, b, t, x: THREE.MathUtils.lerp(place[3 * a], place[3 * b], t), y: THREE.MathUtils.lerp(place[3 * a + 1], place[3 * b + 1], t) })
      }
      if (ends.length === 2) pieces.push(ends as [OnEdge, OnEdge])
    }
    let x = 0, y = 0, long = 0
    for (const [p, q] of pieces) {
      const l = Math.hypot(p.x - q.x, p.y - q.y)
      x += (l * (p.x + q.x)) / 2
      y += (l * (p.y + q.y)) / 2
      long += l
    }
    x /= long
    y /= long
    const skin = Array.from({ length: ROUND }, (_, i): OnEdge => {
      const dx = Math.cos((2 * Math.PI * i) / ROUND), dy = Math.sin((2 * Math.PI * i) / ROUND)
      let best: OnEdge = { ...pieces[0][0], x: 0, y: 0 }, out = 0
      for (const [p, q] of pieces) {
        // where the way out from the middle crosses this piece
        const px = p.x - x, py = p.y - y, ex = q.x - p.x, ey = q.y - p.y, det = ex * dy - ey * dx
        if (Math.abs(det) < 1e-12) continue
        const s = (px * dy - py * dx) / -det, r = (px * ey - py * ex) / -det
        if (s >= -1e-6 && s <= 1 + 1e-6 && r > out) {
          out = r
          best = { ...(s < 0.5 ? p : q), x: dx * r, y: dy * r }
        }
      }
      return best
    })
    return { x, y, skin }
  }

  const read = (name: string, i: number, k: number) => old[name].getComponent(i, k), between = (e: OnEdge, k: number) => read('uv', e.a, k) * (1 - e.t) + read('uv', e.b, k) * e.t
  const more: Record<string, number[]> = Object.fromEntries(Object.keys(old).map((k) => [k, []])), corners: number[] = [], n = new THREE.Vector3()
  // (its color: that of the skin in the middle of the picture's strip, away from where that is cut open)
  const rim = section(at).skin, mean = [0, 1].map((k) => rim.reduce((s, e) => s + between(e, k), 0) / ROUND), off = (e: OnEdge) => Math.hypot(between(e, 0) - mean[0], between(e, 1) - mean[1])
  const color = rim.reduce((best, e) => (off(e) < off(best) ? e : best))
  for (let r = 0; r <= ROWS; r++) {
    const c = Math.cos((r / ROWS) * (Math.PI / 2)), s = Math.sin((r / ROWS) * (Math.PI / 2)), { x, y, skin } = section(at + high * s)
    skin.forEach((e, i) => {
      const near = r === ROWS ? skin[0] : e, bones = near.t < 0.5 ? near.a : near.b, size = Math.hypot(e.x, e.y) || 1
      v.copy(joint).addScaledVector(side, x + WITHIN * c * e.x).addScaledVector(up, y + WITHIN * c * e.y).addScaledVector(way, at + high * s)
      n.set(0, 0, 0).addScaledVector(side, (c * e.x) / size / size).addScaledVector(up, (c * e.y) / size / size).addScaledVector(way, s / high).normalize()
      for (const name of Object.keys(old)) for (let k = 0; k < old[name].itemSize; k++)
        more[name].push(name === 'position' ? v.getComponent(k) : name === 'normal' ? n.getComponent(k) : name === 'uv' ? between(color, k) : read(name, bones, k))
      if (r === 0) return
      const p = first + (r - 1) * ROUND + i, q = first + (r - 1) * ROUND + ((i + 1) % ROUND)
      corners.push(p, q, p + ROUND)
      if (r < ROWS) corners.push(q, q + ROUND, p + ROUND)
    })
  }
  for (const [name, was] of Object.entries(old)) {
    const array = new (was.array.constructor as Float32ArrayConstructor)(was.array.length + more[name].length), longer = new THREE.BufferAttribute(array, was.itemSize, was.normalized)
    array.set(was.array as Float32Array)
    more[name].forEach((value, i) => longer.setComponent(first + Math.floor(i / was.itemSize), i % was.itemSize, value))
    g.setAttribute(name, longer)
  }
  g.setIndex([...(index.array as unknown as number[]), ...corners])
  return first
}
