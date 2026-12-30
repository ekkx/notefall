import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './firstVisit' // first: reads the storage before i18n writes to it
import './index.css'
import './i18n'
import { App } from './App'
import { CrashScreen } from './ui/CrashScreen'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { trackOnce } from './usage'

// Dev tools (Ctrl+Alt+D / ?dev=1): DEV-guarded dynamic import, so production bundles never contain src/dev/boot.
if (import.meta.env.DEV) void import('./dev/boot').then((m) => m.bootDev())

const root = createRoot(document.getElementById('root')!)
const show = () =>
  root.render(
    <StrictMode>
      <ErrorBoundary onError={() => trackOnce('error_surfaced', { context: 'crash' })} fallback={<CrashScreen />}>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  )
// Dev builds have the photoreal chunk from the start: the dev panel, the URL flags (`?shadow=1`, `?skin=real`, ...) and the console handles work in
// either look. Production fetches it only when the look is asked for (`scene/photorealHost.ts`).
if (import.meta.env.DEV) void import('./scene/photorealHost').then((m) => m.loadPhotoreal()).then(show, show)
else show()
