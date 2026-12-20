import { lazy, Suspense, type ComponentType } from 'react'

/**
 * The photoreal look's rows of Customize (`PhotoRows.tsx`) load as a chunk of their own, so the page does not carry them until the look is on
 * (the rows only show then). Each wrapper renders nothing for the instant the chunk is on its way.
 */
type Rows = typeof import('./PhotoRows')
function lazyRows<K extends keyof Rows>(name: K): Rows[K] {
  const L = lazy(() => import('./PhotoRows').then((m) => ({ default: m[name] as unknown as ComponentType<Record<string, unknown>> })))
  const Wrapped = (props: Record<string, unknown>) => (
    <Suspense fallback={null}>
      <L {...props} />
    </Suspense>
  )
  return Wrapped as unknown as Rows[K]
}

export const QualityRow = lazyRows('QualityRow')
export const PhotoRoomSection = lazyRows('PhotoRoomSection')
export const PhotoKeyLightSection = lazyRows('PhotoKeyLightSection')
export const SkinToneRows = lazyRows('SkinToneRows')
export const CameraFinishSection = lazyRows('CameraFinishSection')
export const ColorGradeSection = lazyRows('ColorGradeSection')
export const StandardOnlyLines = lazyRows('StandardOnlyLines')
