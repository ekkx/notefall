import { expect, it, vi } from 'vitest'

vi.mock('../usage', () => ({ track: vi.fn(), trackOnce: vi.fn(), markSettingsChanged: vi.fn() }))
vi.mock('../audio/engine', () => ({ audioEngine: {} }))

import { useStore } from '../store'
import { saveProject, saveProjectAs } from './actions'

it('a project that cannot be written as a file is an error to show, not one thrown past the button', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // (a value the file's text cannot hold)
  useStore.setState((s) => ({ settings: { ...s.settings, noteOpacity: 1n as unknown as number } }))
  for (const save of [saveProject, saveProjectAs]) expect(await save()).toEqual({ kind: 'error', message: expect.any(String) })
})
