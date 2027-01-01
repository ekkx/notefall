import { useLayoutEffect, useRef, type ReactNode } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { fromBothSides } from './freeCamera'
import { sheetMatrix } from './noteSheet'

/** Places its children, laid out in sheet coordinates, where the notes' sheet stands (noteSheet.ts). */
export function SheetGroup({ children }: { children: ReactNode }) {
  const ref = useRef<THREE.Group>(null)
  useLayoutEffect(() => {
    if (ref.current) ref.current.matrixAutoUpdate = false
  }, [])
  useFrame(() => {
    const g = ref.current
    g?.traverse((m) => fromBothSides(m))
    if (!g || g.matrix.equals(sheetMatrix)) return
    g.matrix.copy(sheetMatrix)
    g.matrixWorldNeedsUpdate = true
  })
  return <group ref={ref}>{children}</group>
}
