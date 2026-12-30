import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { pictureFailed, showPictureAgain, useCanvasLife } from '../scene/canvasLife'
import { ErrorBoundary } from './ErrorBoundary'
import { Button, DialogText } from './kit'

/** The scene, made anew when its canvas cannot draw any more; a card in its place when that did not help. The app around it goes on either way. */
export function PictureGuard({ children }: { children: ReactNode }) {
  const { t } = useTranslation('screens')
  const { canvas, gone } = useCanvasLife()
  if (!gone) return <ErrorBoundary key={canvas} onError={pictureFailed} fallback={null}>{children}</ErrorBoundary>
  return (
    <div className="absolute inset-0 flex items-center justify-center p-4">
      <section role="alert" className="nf-glass-strong nf-enter-fade box-border grid w-[420px] max-w-full gap-4 rounded-panel px-6 py-[22px] text-body text-ink">
        <h2 className="m-0 text-display">{t('picture.title')}</h2>
        <DialogText>{t('picture.body')}</DialogText>
        <div className="flex justify-end gap-2">
          <Button variant="primary" onPress={showPictureAgain}>{t('picture.again')}</Button>
        </div>
      </section>
    </div>
  )
}
