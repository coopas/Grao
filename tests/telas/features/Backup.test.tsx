import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../../src/shared/api'
import { REFUSAL_TEXT, type AutoBackup, type RefusalReason } from '../../../src/shared/backup'

const api = vi.hoisted(() => ({
  backup: {
    export: vi.fn(), pick: vi.fn(), import: vi.fn(), exportCsv: vi.fn(), listAuto: vi.fn(),
    restoreAuto: vi.fn(), otherCopies: vi.fn(), folder: vi.fn(), openFolder: vi.fn()
  }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { queryClient } from '../../../src/renderer/queries'
import { Backup } from '../../../src/renderer/features/settings/Backup'
import { MotionPrefsProvider } from '../../../src/renderer/ui/motion'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, { backup: api.backup })

const FILE = 'C:\\Users\\ana\\Documentos\\grao-backup-2026-12-01.grao'
const INFO = { schemaVersion: 1, transactions: 12, accounts: 2, firstDate: '2026-11-02', lastDate: '2026-12-06' }
const AUTOS: AutoBackup[] = [
  { path: 'C:/dados/backups/auto-2026-12-07.db', date: '2026-12-07', check: { ok: true, info: INFO } },
  { path: 'C:/dados/backups/auto-2026-12-06.db', date: '2026-12-06', check: { ok: true, info: INFO } }
]

function renderTab() {
  return render(
    <QueryClientProvider client={queryClient}>
      <MotionPrefsProvider>
        <ToastProvider>
          <Backup />
        </ToastProvider>
      </MotionPrefsProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  queryClient.clear()
  for (const fn of Object.values(api.backup)) fn.mockReset()
  api.backup.listAuto.mockResolvedValue(AUTOS)
  api.backup.folder.mockResolvedValue('C:\\dados')
  api.backup.otherCopies.mockResolvedValue(0)
  api.backup.openFolder.mockResolvedValue(undefined)
  api.backup.import.mockResolvedValue({ ok: true, value: undefined })
  api.backup.restoreAuto.mockResolvedValue({ ok: true, value: undefined })
})

test('mostra as três ações, as cópias automáticas e a pasta dos dados', async () => {
  renderTab()
  for (const name of ['Exportar backup', 'Importar backup', 'Exportar CSV']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
  const list = await screen.findByRole('list', { name: 'Cópias automáticas' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(2)
  expect(within(list).getByText('segunda-feira, 7 de dezembro de 2026')).toBeInTheDocument()
  expect(await screen.findByText('C:\\dados')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Abrir a pasta' }))
  expect(api.backup.openFolder).toHaveBeenCalled()
})

test('importar: mostra o resumo e avisa que os dados serão substituídos; confirmar chama import com o caminho escolhido', async () => {
  api.backup.pick.mockResolvedValue({
    path: FILE,
    result: { ok: true, info: { schemaVersion: 1, transactions: 128, accounts: 3, firstDate: '2026-01-03', lastDate: '2026-12-01' } }
  })
  renderTab()
  await userEvent.click(screen.getByRole('button', { name: 'Importar backup' }))
  const dialog = await screen.findByRole('dialog', { name: 'Importar este backup?' })
  expect(within(dialog).getByText('grao-backup-2026-12-01.grao')).toBeInTheDocument()
  expect(within(dialog).getByText('128 lançamentos')).toBeInTheDocument()
  expect(within(dialog).getByText('3 contas')).toBeInTheDocument()
  expect(within(dialog).getByText('03/01/2026 a 01/12/2026')).toBeInTheDocument()
  expect(dialog).toHaveTextContent(/serão substituídos/)
  expect(dialog).toHaveTextContent(/cópia de segurança/)
  expect(api.backup.import).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Substituir meus dados' }))
  expect(api.backup.import).toHaveBeenCalledWith(FILE)
  expect(await within(dialog).findByText(/O Grão vai recarregar/)).toBeInTheDocument()
})

test('importar: cancelar não chama import', async () => {
  api.backup.pick.mockResolvedValue({ path: FILE, result: { ok: true, info: { schemaVersion: 1, transactions: 0, accounts: 0, firstDate: null, lastDate: null } } })
  renderTab()
  await userEvent.click(screen.getByRole('button', { name: 'Importar backup' }))
  const dialog = await screen.findByRole('dialog', { name: 'Importar este backup?' })
  expect(within(dialog).getByText('Nenhum lançamento')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
  expect(api.backup.import).not.toHaveBeenCalled()
})

test('fechar o diálogo de abrir não mostra nada', async () => {
  api.backup.pick.mockResolvedValue(null)
  renderTab()
  await userEvent.click(screen.getByRole('button', { name: 'Importar backup' }))
  expect(api.backup.pick).toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test.each(['ilegivel', 'nao-e-grao', 'versao-mais-nova', 'corrompido', 'incompleto', 'banco-atual'] as RefusalReason[])(
  'recusa "%s" tem mensagem própria e não oferece importar',
  async (reason) => {
    api.backup.pick.mockResolvedValue({ path: FILE, result: { ok: false, reason } })
    renderTab()
    await userEvent.click(screen.getByRole('button', { name: 'Importar backup' }))
    const dialog = await screen.findByRole('dialog', { name: 'Este arquivo não pode ser importado' })
    expect(within(dialog).getByRole('alert')).toHaveTextContent(REFUSAL_TEXT[reason])
    expect(within(dialog).queryByRole('button', { name: 'Substituir meus dados' })).not.toBeInTheDocument()
    expect(api.backup.import).not.toHaveBeenCalled()
  }
)

test('as mensagens de recusa são diferentes entre si', () => {
  expect(new Set(Object.values(REFUSAL_TEXT)).size).toBe(Object.keys(REFUSAL_TEXT).length)
})

test('falha ao importar mostra o erro e permite tentar de novo', async () => {
  api.backup.pick.mockResolvedValue({ path: FILE, result: { ok: true, info: { schemaVersion: 1, transactions: 1, accounts: 1, firstDate: '2026-12-01', lastDate: '2026-12-01' } } })
  api.backup.import.mockResolvedValue({ ok: false, error: REFUSAL_TEXT.corrompido, codes: ['corrompido'] })
  renderTab()
  await userEvent.click(screen.getByRole('button', { name: 'Importar backup' }))
  const dialog = await screen.findByRole('dialog', { name: 'Importar este backup?' })
  expect(within(dialog).getByText('01/12/2026')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Substituir meus dados' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(REFUSAL_TEXT.corrompido)
  expect(within(dialog).getByRole('button', { name: 'Substituir meus dados' })).toBeEnabled()
})

test('restaurar uma cópia automática pede confirmação antes', async () => {
  renderTab()
  const list = await screen.findByRole('list', { name: 'Cópias automáticas' })
  await userEvent.click(within(list).getAllByRole('button', { name: /Restaurar a cópia de/ })[1])
  expect(api.backup.restoreAuto).not.toHaveBeenCalled()
  const dialog = await screen.findByRole('dialog', { name: 'Restaurar esta cópia?' })
  expect(dialog).toHaveTextContent(/domingo, 6 de dezembro de 2026/)
  expect(dialog).toHaveTextContent(/12 lançamentos/)
  expect(dialog).toHaveTextContent(/primeira vez que o Grão abre no dia/)
  expect(dialog).toHaveTextContent(/cópia de segurança/)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
  expect(api.backup.restoreAuto).not.toHaveBeenCalled()

  await userEvent.click(within(list).getAllByRole('button', { name: /Restaurar a cópia de/ })[0])
  const again = await screen.findByRole('dialog', { name: 'Restaurar esta cópia?' })
  await userEvent.click(within(again).getByRole('button', { name: 'Restaurar' }))
  expect(api.backup.restoreAuto).toHaveBeenCalledWith(AUTOS[0].path)
})

test('exportar: cancelar não avisa nada; sucesso avisa com o nome do arquivo; falha mostra o erro', async () => {
  renderTab()
  api.backup.export.mockResolvedValueOnce(null)
  await userEvent.click(screen.getByRole('button', { name: 'Exportar backup' }))
  expect(screen.queryByText(/Backup salvo/)).not.toBeInTheDocument()
  api.backup.export.mockResolvedValueOnce({ ok: true, value: { path: 'C:\\x\\grao-backup-2026-12-07.grao' } })
  await userEvent.click(screen.getByRole('button', { name: 'Exportar backup' }))
  expect(await screen.findByText('Backup salvo: grao-backup-2026-12-07.grao')).toBeInTheDocument()
  api.backup.exportCsv.mockResolvedValueOnce({ ok: false, error: 'Escolha outro nome ou lugar.' })
  await userEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }))
  expect(await screen.findByText('Escolha outro nome ou lugar.')).toBeInTheDocument()
})

test('sem cópias automáticas ainda: diz quando a primeira será feita', async () => {
  api.backup.listAuto.mockResolvedValue([])
  renderTab()
  expect(await screen.findByText(/Nenhuma cópia ainda/)).toBeInTheDocument()
})

test('cada cópia mostra o conteúdo; a vazia e a que não abre ficam visíveis e distintas, sem Restaurar na inutilizável', async () => {
  api.backup.listAuto.mockResolvedValue([
    { ...AUTOS[0], check: { ok: true, info: { ...INFO, transactions: 0, accounts: 0, firstDate: null, lastDate: null } } },
    AUTOS[1],
    { path: 'C:/dados/backups/auto-2026-12-05.db', date: '2026-12-05', check: { ok: false, reason: 'corrompido' } },
    { path: 'C:/dados/backups/auto-2031-01-01.db', date: '2031-01-01', check: { ok: true, info: INFO }, future: true }
  ])
  renderTab()
  const list = await screen.findByRole('list', { name: 'Cópias automáticas' })
  const rows = within(list).getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('Vazia: sem contas nem lançamentos.')
  expect(rows[1]).toHaveTextContent('12 lançamentos, de 02/11/2026 a 06/12/2026.')
  expect(rows[2]).toHaveTextContent('Não dá para usar: o arquivo está danificado.')
  expect(within(rows[2]).queryByRole('button')).toBeNull()
  expect(rows[3]).toHaveTextContent('data no futuro')
  expect(rows[3]).not.toHaveTextContent('mais recente')
})

test('o texto das cópias diz o limite do dia e recomenda exportar antes de mudanças grandes', async () => {
  renderTab()
  const intro = await screen.findByText(/mantém as 7 mais recentes/)
  expect(intro).toHaveTextContent(/primeira vez que o Grão abre no dia/)
  expect(intro).toHaveTextContent(/use Exportar backup/)
})

test('cópia vazia não leva o selo de mais recente', async () => {
  api.backup.listAuto.mockResolvedValue([{ ...AUTOS[0], check: { ok: true, info: { ...INFO, transactions: 0, accounts: 0, firstDate: null, lastDate: null } } }, AUTOS[1]])
  renderTab()
  const rows = within(await screen.findByRole('list', { name: 'Cópias automáticas' })).getAllByRole('listitem')
  expect(rows[0]).not.toHaveTextContent('mais recente')
  expect(rows[1]).toHaveTextContent('mais recente')
})

test('o texto das cópias diz que uma cópia antiga com dados pode ficar além das 7', async () => {
  renderTab()
  expect(await screen.findByText(/se nenhuma delas tiver dados, guarda também a última/)).toBeInTheDocument()
})

test('outras cópias guardadas: uma linha com a quantidade e o botão de abrir a pasta', async () => {
  api.backup.otherCopies.mockResolvedValue(2)
  renderTab()
  const line = await screen.findByText(/Há também 2 cópias guardadas antes de importações, restaurações ou atualizações/)
  await userEvent.click(within(line.parentElement!).getByRole('button', { name: 'Abrir a pasta' }))
  expect(api.backup.openFolder).toHaveBeenCalled()
})

test('sem outras cópias, a linha não aparece', async () => {
  renderTab()
  await screen.findByRole('list', { name: 'Cópias automáticas' })
  expect(screen.queryByText(/Há também/)).not.toBeInTheDocument()
})

test('a cópia de antes da IA aparece marcada, e a restauração diz de quando ela é', async () => {
  api.backup.listAuto.mockResolvedValue([AUTOS[0], { ...AUTOS[0], path: 'C:/dados/backups/antes-ia.db', beforeAi: true }])
  renderTab()
  const rows = within(await screen.findByRole('list', { name: 'Cópias automáticas' })).getAllByRole('listitem')
  expect(rows[0]).not.toHaveTextContent('antes de a IA alterar')
  expect(rows[1]).toHaveTextContent('antes de a IA alterar')
  await userEvent.click(within(rows[1]).getByRole('button', { name: /antes de a IA alterar/ }))
  expect(await screen.findByText(/antes da primeira alteração da IA nesse dia/)).toBeInTheDocument()
})
