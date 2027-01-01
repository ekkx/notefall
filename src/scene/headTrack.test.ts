import { describe, expect, it } from 'vitest'
import { KEYBOARD_Y } from '../keyboard/layout'
import { resetActiveClock, setActiveClock } from '../audio/clock'
import { frameDemandInternals } from './frameDemand'
import { headAt, headNow, headTrackOf, isHeadTrack, setHeadTrack, type HeadPose, type HeadTrack } from './headTrack'

const pose = (): HeadPose => ({ eye: [0, 0, 0], forward: [0, 0, 0], up: [0, 0, 0] })
const track: HeadTrack = {
  fps: 10,
  start: -1,
  eye: Array.from({ length: 40 }, (_, i) => [i * 10, -180, 510]),
  forward: Array.from({ length: 40 }, () => [0, 0.6, -0.8]),
  up: Array.from({ length: 40 }, () => [0, 0.8, 0.6]),
}

describe('the head while the song plays', () => {
  it('goes through its frames, in the world’s units, and evenly between them', () => {
    expect(headAt(track, 0, pose()).eye).toEqual([1, KEYBOARD_Y - 1.8, 5.1])
    expect(headAt(track, 0.05, pose()).eye[0]).toBeCloseTo(1.05, 9)
  })
  it('holds its beginning before, and comes to rest after its end from the speed it has there', () => {
    expect(headAt(track, -9, pose()).eye[0]).toBe(0)
    const x = (t: number) => headAt(track, t, pose()).eye[0], end = 2.9, speed = (t: number) => (x(t + 1e-5) - x(t - 1e-5)) / 2e-5
    expect(x(end)).toBeCloseTo(3.9, 9)
    expect(speed(end + 2e-5)).toBeCloseTo(speed(end - 2e-5), 3)
    expect(speed(end + 0.5)).toBeGreaterThan(0)
    expect(speed(end + 0.5)).toBeLessThan(speed(end) / 2)
    expect(speed(end + 0.999)).toBeCloseTo(0, 4)
    expect(x(99)).toBe(x(end + 1))
    expect(headAt({ ...track, eye: track.eye.slice(0, 1), forward: track.forward.slice(0, 1), up: track.up.slice(0, 1) }, 99, pose()).eye[0]).toBe(0)
  })
  it('is the same whichever way the time is reached', () => {
    const p = pose()
    for (const t of [2.71, 0.3, 1.7]) headAt(track, t, p)
    expect(p).toEqual(headAt(track, 1.7, pose()))
  })
  it('gives directions of length 1', () => {
    const bent: HeadTrack = { ...track, forward: track.forward.map((_, i) => (i % 2 ? [0.6, 0, -0.8] : [-0.6, 0, -0.8])) }
    expect(Math.hypot(...headAt(bent, 0.33, pose()).forward)).toBeCloseTo(1, 9)
  })
  it('belongs to one loaded song', () => {
    setHeadTrack(3, track)
    expect(headTrackOf(3)).toBe(track)
    expect(headTrackOf(4)).toBeNull()
    setHeadTrack(3, null)
    expect(headTrackOf(3)).toBeNull()
  })
  it('takes over softly from the still camera, from the head before it, and at once on the clock of an export', () => {
    let wall = 100
    setActiveClock({ now: () => wall })
    const still: HeadPose = { eye: [-1, 0, 4], forward: [0, 0.6, -0.8], up: [0, 0.8, 0.6] }, eyeAt = (load = 7) => headNow(load, 0, still, pose()).eye[0]
    const other: HeadTrack = { ...track, eye: track.eye.map(([x, y, z]) => [x + 100, y, z]) }
    expect(eyeAt()).toBe(-1)
    setHeadTrack(7, track)
    expect(eyeAt()).toBe(-1)
    wall += 0.5
    expect(eyeAt()).toBeCloseTo(0, 9)
    // (another one while the first is on its way: no jump)
    setHeadTrack(7, other)
    expect(eyeAt()).toBeCloseTo(0, 9)
    wall += 1
    expect(eyeAt()).toBe(2)
    setHeadTrack(7, null)
    expect(eyeAt()).toBe(2)
    wall += 9
    expect(eyeAt()).toBe(-1)
    setHeadTrack(7, track)
    expect(eyeAt()).toBe(-1)
    setActiveClock({ now: () => 0 })
    expect(eyeAt()).toBe(1)
    expect(eyeAt(8)).toBe(-1)
    resetActiveClock()
    expect(eyeAt()).toBe(1)
  })
  it('asks for pictures from its arrival until it has taken over, also while the song is paused', () => {
    let wall = 100, asked = 0
    setActiveClock({ now: () => wall })
    frameDemandInternals.setWake(() => void asked++)
    const still: HeadPose = { eye: [-1, 0, 4], forward: [0, 0.6, -0.8], up: [0, 0.8, 0.6] }
    const goesOn = () => (headNow(9, 0, still, pose()), frameDemandInternals.endFrame())
    goesOn()
    expect(goesOn()).toBe(false)
    setHeadTrack(9, track)
    expect(asked).toBe(1)
    expect(goesOn()).toBe(true)
    wall += 0.9
    expect(goesOn()).toBe(true)
    wall += 0.2
    expect(goesOn()).toBe(false)
    setHeadTrack(9, null)
    expect([asked, goesOn()]).toEqual([2, true])
    // (an export draws every frame anyway, and has its head from the first on)
    resetActiveClock()
    expect(goesOn()).toBe(false)
    frameDemandInternals.setWake(null)
  })
  it('is refused when it is not whole', () => {
    expect(isHeadTrack(track)).toBe(true)
    expect(isHeadTrack({ ...track, up: track.up.slice(1) })).toBe(false)
    expect(isHeadTrack({ ...track, eye: [[0, 0]] })).toBe(false)
    expect(isHeadTrack(null)).toBe(false)
  })
})
