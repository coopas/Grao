import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'

// No celular (a página do servidor local), Backup e Celular não aparecem: são do computador.
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {
    categories: { list: () => Promise.resolve([]) },
    settings: { get: () => Promise.resolve(null), set: () => Promise.resolve() }
  }
  ;(window as unknown as { graoLan: unknown }).graoLan = { state: 'conectado', subscribe: () => () => {} }
})

import { queryClient } from '../../../src/renderer/queries'
import { Configuracoes } from '../../../src/renderer/screens/Configuracoes'
import { MotionPrefsProvider } from '../../../src/renderer/ui/motion'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

test('no celular, as configurações não têm Backup, Bancos nem Celular', () => {
  render(
    <QueryClientProvider client={queryClient}>
      <MotionPrefsProvider>
        <ToastProvider>
          <Configuracoes />
        </ToastProvider>
      </MotionPrefsProvider>
    </QueryClientProvider>
  )
  const tabs = screen.getByRole('radiogroup', { name: 'Seções das configurações' })
  expect(tabs).toHaveTextContent('Preferências')
  expect(screen.queryByRole('radio', { name: 'Backup' })).not.toBeInTheDocument()
  expect(screen.queryByRole('radio', { name: 'Celular' })).not.toBeInTheDocument()
  expect(screen.queryByRole('radio', { name: 'Bancos' })).not.toBeInTheDocument()
})
