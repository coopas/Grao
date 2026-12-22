import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import type { AiStatus } from '@shared/api'

// Configurações › IA: ligar, escolher o que a IA pode fazer e copiar como conectar.
const ai = vi.hoisted(() => {
  const state = { status: vi.fn(), setEnabled: vi.fn(), setWrite: vi.fn(), rotateKey: vi.fn() }
  ;(window as unknown as { grao: unknown }).grao = { ai: state }
  return state
})

import { Ia } from '../../../src/renderer/features/settings/Ia'
import { claudeCodeCommand, claudeDesktopConfig, lastAccessText } from '../../../src/renderer/features/settings/iaText'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

const EXE = 'C:\\Users\\Ana Lima\\grao.exe'

function status(patch: Partial<AiStatus> = {}): AiStatus {
  return {
    enabled: true, write: false, running: true, url: 'http://127.0.0.1:47810/mcp', key: 'segredo', command: EXE,
    opensApp: true, lastAccess: null, error: null, ...patch
  }
}

const openBackup = vi.fn()

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <Ia onOpenBackup={openBackup} />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  for (const fn of [ai.status, ai.setEnabled, ai.setWrite, ai.rotateKey, openBackup]) fn.mockReset()
  ai.status.mockResolvedValue(status())
})

test('desligado, só o interruptor e o aviso de privacidade; ligar mostra como conectar', async () => {
  ai.status.mockResolvedValue(status({ enabled: false, running: false }))
  ai.setEnabled.mockResolvedValue(status())
  renderTab()
  const toggle = within(await screen.findByRole('group', { name: 'Acesso da IA' })).getByRole('switch')
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByText(/vai para a empresa dela pela internet/)).toBeInTheDocument()
  expect(screen.queryByText('Claude Code')).toBeNull()
  await userEvent.click(toggle)
  expect(ai.setEnabled).toHaveBeenCalledWith(true)
  expect(await screen.findByText(`claude mcp add --scope user grao "${EXE}" mcp`)).toBeInTheDocument()
  expect(screen.getByText(/a conexão cai: reconecte/)).toBeInTheDocument()
})

test('trocar o nível pede para reconectar e mostra a cópia de antes', async () => {
  ai.setWrite.mockResolvedValue(status({ write: true }))
  renderTab()
  expect(await screen.findByText(/não muda nada/)).toHaveTextContent('reconecte o Grão na IA')
  await userEvent.click(screen.getByRole('radio', { name: 'Consultar e alterar' }))
  expect(ai.setWrite).toHaveBeenCalledWith(true)
  await userEvent.click(await screen.findByRole('button', { name: 'Ver as cópias' }))
  expect(openBackup).toHaveBeenCalledTimes(1)
})

test('copia o comando, a configuração e a chave, sem mostrar a chave', async () => {
  const user = userEvent.setup()
  const write = vi.spyOn(navigator.clipboard, 'writeText')
  renderTab()
  await user.click(await screen.findByRole('button', { name: 'Copiar comando' }))
  await user.click(screen.getByRole('button', { name: 'Copiar configuração' }))
  await user.click(screen.getByRole('button', { name: 'Copiar chave' }))
  expect(write.mock.calls.map(([t]) => t)).toEqual([claudeCodeCommand(EXE), claudeDesktopConfig(EXE), 'segredo'])
  expect(document.body).not.toHaveTextContent('segredo')
  write.mockRejectedValueOnce(new Error('negado'))
  await user.click(screen.getByRole('button', { name: 'Copiar comando' }))
  expect(await screen.findByText(/Não deu para copiar/)).toBeInTheDocument()
})

test('a chave nova, a falha da porta e a falha da chamada', async () => {
  ai.status.mockResolvedValue(status({ error: 'Não deu para abrir a porta do acesso da IA.' }))
  ai.rotateKey.mockResolvedValueOnce(status({ key: 'outra' })).mockRejectedValueOnce(new Error('x'))
  renderTab()
  expect(await screen.findByRole('alert')).toHaveTextContent('Não deu para abrir a porta')
  await userEvent.click(screen.getByRole('button', { name: 'Gerar nova chave' }))
  expect(await screen.findByText(/A antiga deixou de valer/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Gerar nova chave' }))
  expect(await screen.findByText(/Algo deu errado/)).toBeInTheDocument()
})

test('os textos de conexão', () => {
  expect(JSON.parse(claudeDesktopConfig(EXE))).toEqual({ mcpServers: { grao: { command: EXE, args: ['--mcp'] } } })
  expect(lastAccessText(null)).toBe('Nenhuma IA usou o Grão ainda.')
  expect(lastAccessText(new Date(2026, 11, 22, 9, 5).getTime() / 1000)).toBe('Último acesso de uma IA: 22/12/2026, 09:05.')
})
