import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { GraoApi } from '../../src/shared/api'
import type { RecoveryStatus } from '../../src/shared/backup'

const api = vi.hoisted(() => ({
  recovery: { status: vi.fn(), restore: vi.fn(), startFresh: vi.fn(), openFolder: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { Recuperacao } from '../../src/renderer/screens/Recuperacao'
import { MotionPrefsProvider } from '../../src/renderer/ui/motion'

// Só a ponte de recuperação existe: qualquer chamada de dados quebraria o teste.
Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, { recovery: api.recovery })

const AUTOS = [
  { path: 'C:\dados\backups\auto-2026-12-07.db', date: '2026-12-07' },
  { path: 'C:\dados\backups\auto-2026-12-06.db', date: '2026-12-06' }
]
const status = (over: Partial<RecoveryStatus> = {}): RecoveryStatus => ({
  reason: 'corrompido', detail: 'O arquivo de dados está danificado e não pôde ser aberto.', autoBackups: AUTOS, dataDir: 'C:\dados', ...over
})
const renderScreen = (s: RecoveryStatus) => render(<MotionPrefsProvider><Recuperacao status={s} /></MotionPrefsProvider>)

beforeEach(() => {
  for (const fn of Object.values(api.recovery)) fn.mockReset()
  api.recovery.restore.mockResolvedValue({ ok: true, value: undefined })
  api.recovery.startFresh.mockResolvedValue({ ok: true, value: undefined })
  api.recovery.openFolder.mockResolvedValue(undefined)
})

test('diz o que houve, que nada foi apagado, e lista as cópias com data', () => {
  renderScreen(status())
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Os seus dados não abriram')
  expect(screen.getByText('O arquivo de dados está danificado e não pôde ser aberto.')).toBeInTheDocument()
  expect(screen.getByText(/Nada foi apagado/)).toBeInTheDocument()
  expect(screen.getByText('segunda-feira, 7 de dezembro de 2026')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Começar do zero' })).not.toBeInTheDocument()
})

test('restaurar pede confirmação e só então chama recovery.restore', async () => {
  renderScreen(status())
  await userEvent.click(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })[0])
  expect(api.recovery.restore).not.toHaveBeenCalled()
  const dialog = await screen.findByRole('dialog', { name: 'Restaurar esta cópia?' })
  expect(dialog).toHaveTextContent(/corrompido-AAAAMMDD-HHMMSS\.db/)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Restaurar esta cópia' }))
  expect(api.recovery.restore).toHaveBeenCalledWith(AUTOS[0].path)
  expect(await screen.findByRole('status')).toHaveTextContent(/abrindo os seus dados/)
})

test('falha ao restaurar mostra o erro', async () => {
  api.recovery.restore.mockResolvedValue({ ok: false, error: 'Este backup está danificado e não pode ser usado.' })
  renderScreen(status())
  await userEvent.click(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })[1])
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restaurar esta cópia' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Este backup está danificado')
})

test('sem cópias: diz isso, abre a pasta e oferece começar do zero com confirmação', async () => {
  renderScreen(status({ autoBackups: [] }))
  expect(screen.getByText('Não há cópias automáticas para restaurar.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Abrir a pasta dos dados' }))
  expect(api.recovery.openFolder).toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Começar do zero' }))
  expect(api.recovery.startFresh).not.toHaveBeenCalled()
  const dialog = await screen.findByRole('dialog', { name: 'Começar do zero?' })
  expect(dialog).toHaveTextContent(/não é apagado/)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Começar do zero' }))
  expect(api.recovery.startFresh).toHaveBeenCalled()
})

test('versão mais nova sem cópias: não oferece começar do zero', () => {
  renderScreen(status({ reason: 'migracao', detail: 'O arquivo de dados foi feito por uma versão mais nova do Grão.', autoBackups: [] }))
  expect(screen.getByText(/versão mais nova/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Começar do zero' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Abrir a pasta dos dados' })).toBeInTheDocument()
})
