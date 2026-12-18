// Must stay the first import: sets window.CAP_CUSTOM_WASM_URL before any
// module that pulls in @cap.js/widget is evaluated (see the file for why).
import './cap-wasm-url'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import * as Sentry from '@sentry/react'
import './index.css'
import App from './App.tsx'

// Disabled unless VITE_SENTRY_DSN is set at build/dev-server time (see
// compose.yml `ui` service, development_example.env, production_example.env).
// Enabled in both dev and prod — events are tagged by `import.meta.env.MODE`.
const sentryDsn = import.meta.env.VITE_SENTRY_DSN as string | undefined
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    environment: import.meta.env.MODE,
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? 0),
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Sentry.ErrorBoundary
      fallback={({ error }) => (
        <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 p-8 text-center">
          <p className="text-lg font-medium">Something went wrong.</p>
          <p className="text-muted-foreground text-sm">
            {error instanceof Error ? error.message : 'Please reload the page.'}
          </p>
          <button
            className="rounded-md border px-4 py-2 text-sm"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      )}
    >
      <App />
    </Sentry.ErrorBoundary>
  </StrictMode>,
)
