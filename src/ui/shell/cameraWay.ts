import { create } from 'zustand'

/** Is the camera's bar open (CameraBar.tsx)? The picture itself is held and turned then. */
export const useCameraBar = create<{ open: boolean; setOpen: (v: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}))
