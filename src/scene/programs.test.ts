import type * as THREE from 'three'
import { expect, it } from 'vitest'
import { keepContextAttributes } from './glEpoch'
import { brokenProgram, programsReady } from './programs'

/** A renderer whose programs are finished after they were looked at so many times, and a context that can be lost. */
function renderer(...after: number[]) {
  const context = { lost: false, isContextLost: () => context.lost, getContextAttributes: () => (context.lost ? null : { alpha: true }) }
  const programs = after.map((n) => ({ looks: 0, isReady() { return this.looks++ >= n } }))
  return { gl: { info: { programs }, getContext: () => context } as unknown as THREE.WebGLRenderer, programs, context }
}

it('waits until every program is finished', async () => {
  const { gl, programs } = renderer(0, 3)
  expect(await programsReady(gl, () => true)).toBe(true)
  expect(programs[1].looks).toBe(4)
})

it('gives up when nobody wants them any more, when the time is over, and when the context is lost: a lost one never finishes them', async () => {
  expect(await programsReady(renderer(Infinity).gl, () => false)).toBe(false)
  expect(await programsReady(renderer(Infinity).gl, () => true, 40)).toBe(false)
  const { gl, context } = renderer(Infinity)
  const waiting = programsReady(gl, () => true)
  context.lost = true
  expect(await waiting).toBe(false)
})

it('waits only for the programs it is asked about', async () => {
  const { gl, programs } = renderer(0, Infinity)
  expect(await programsReady(gl, () => true, 40, (p) => p !== programs[1])).toBe(true)
})

it('when the time is over already, what is finished is still taken', async () => {
  expect(await programsReady(renderer(0).gl, () => true, -1)).toBe(true)
  expect(await programsReady(renderer(1).gl, () => true, -1)).toBe(false)
})

it('names a program that did not link, but not when the context is lost', () => {
  const context = { LINK_STATUS: 1, lost: false, isContextLost: () => context.lost, getProgramParameter: (p: string) => !context.lost && p === 'good', getProgramInfoLog: () => 'no such varying' }
  const gl = { getContext: () => context } as unknown as THREE.WebGLRenderer
  const of = (program: string) => ({ name: program, program }) as unknown as THREE.WebGLProgram
  expect(brokenProgram(gl, of('good'))).toBeNull()
  expect(brokenProgram(gl, of('bad'))).toBe('bad: no such varying')
  context.lost = true
  expect(brokenProgram(gl, of('bad'))).toBeNull()
})

it('a lost context still says how it was made', () => {
  const { gl, context } = renderer()
  keepContextAttributes(gl)
  context.lost = true
  expect(gl.getContext().getContextAttributes()?.alpha).toBe(true)
})
