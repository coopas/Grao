import '../bridge/tauri'
// No celular (página do servidor local do PC): a ponte sobre WebSocket.
import '../bridge/ws'
// Logo depois da ponte: põe o tema no <html> antes de qualquer tela.
import './theme'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/outfit'
import './styles/base.css'
import { QueryClientProvider } from '@tanstack/react-query'
import type { RecoveryStatus } from '@shared/backup'
import { App } from './App'
import { queryClient } from './queries'
import { Recuperacao } from './screens/Recuperacao'
import { ErrorBoundary, reportUncaught } from './ui/ErrorBoundary'
import { MotionPrefsProvider } from './ui/motion'

/** Se o banco não abriu, a janela mostra só a tela de recuperação (que não depende do banco). */
async function recoveryStatus(): Promise<RecoveryStatus | null> {
  try {
    return await window.grao.recovery.status()
  } catch {
    return null
  }
}

reportUncaught(window)

void recoveryStatus().then((status) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        {status ? (
          <MotionPrefsProvider>
            <Recuperacao status={status} />
          </MotionPrefsProvider>
        ) : (
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        )}
      </ErrorBoundary>
    </StrictMode>
  )
})
