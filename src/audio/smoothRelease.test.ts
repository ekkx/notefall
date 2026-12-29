import { describe, expect, it, vi } from 'vitest'

/** Native nodes as far as rewiring goes: `disconnect` of a node that is not connected throws, listeners run in order. */
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  g.AudioParam ??= class {
    setValueAtTime() { return this }
    linearRampToValueAtTime() { return this }
    cancelScheduledValues() { return this }
    setTargetAtTime() { return this }
  }
  class Node {
    outputs = new Set<Node>()
    connect(to: Node) {
      this.outputs.add(to)
      return to
    }
    disconnect(from?: Node) {
      if (!from) this.outputs.clear()
      else if (!this.outputs.delete(from)) throw new Error('InvalidAccessError: not connected')
    }
  }
  class Source extends Node {
    listeners: (() => void)[] = []
    // As Chrome does on an audio node: in the order they were added, whatever `capture` says.
    addEventListener(_type: string, run: () => void) {
      this.listeners.push(run)
    }
    stop() {}
    end() {
      for (const run of this.listeners) run()
    }
  }
  g.AudioNode = Node
  g.AudioScheduledSourceNode = Source
  g.AudioBufferSourceNode = class extends Source {}
})

import { holdRelease } from './smoothRelease'

type Node = AudioNode & { outputs: Set<unknown> }
const make = <T>(name: 'AudioNode' | 'AudioParam' | 'AudioBufferSourceNode') =>
  new ((globalThis as unknown as Record<string, new () => T>)[name])()

describe('a damper put in front of a voice', () => {
  it('is gone before the context library disconnects the voice', () => {
    const source = make<AudioBufferSourceNode & { outputs: Set<unknown>; end(): void }>('AudioBufferSourceNode')
    const output = make<Node>('AudioNode')
    const damper = Object.assign(make<Node>('AudioNode'), { gain: make<AudioParam>('AudioParam') })
    Object.defineProperty(source, 'context', { value: { createGain: () => damper } })
    // Tone's context (standardized-audio-context) connects a source, and disconnects that output again in an `ended`
    // listener added at the start, after the connect. Its `gain.value = 1` is also a `setValueAtTime`, so the envelope counts as shaped.
    source.connect(output)
    source.addEventListener('ended', () => source.disconnect(output))
    const envelope = make<AudioParam>('AudioParam')
    envelope.setValueAtTime(1, 0)

    holdRelease(() => {
      envelope.cancelScheduledValues(1)
      envelope.linearRampToValueAtTime(1, 1)
      envelope.linearRampToValueAtTime(0, 2)
      source.stop(2)
    }, 1)
    expect([...source.outputs]).toEqual([damper])

    expect(() => source.end()).not.toThrow()
    expect(source.outputs.size).toBe(0)
    expect(damper.outputs.size).toBe(0)
  })
})
