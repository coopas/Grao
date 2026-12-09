import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { GraoApi } from '../../../src/shared/api'
import type { KeptCopy, RecoveryStatus } from '../../../src/shared/backup'

const api = vi.hoisted(() => ({
  recovery: {
    status: vi.fn(), retry: vi.fn(), restore: vi.fn(), pick: vi.fn(), importBackup: vi.fn(), startFresh: vi.fn(), openFolder: vi.fn()
  }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { Recuperacao } from '../../../src/renderer/screens/Recuperacao'
import { MotionPrefsProvider } from '../../../src/renderer/ui/motion'

// Só a ponte de recuperação existe: qualquer chamada de dados quebraria o teste.
Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, { recovery: api.recovery })

const info = (transactions: number, accounts = 1) => ({
  schemaVersion: 1, transactions, accounts, firstDate: transactions ? '2026-11-02' : null, lastDate: transactions ? '2026-12-06' : null
})
const copy = (date: string, over: Partial<KeptCopy> = {}): KeptCopy => ({
  path: `C:/dados/backups/auto-${date}.db`, date, at: `${date}T08:00:00`, kind: 'auto', check: { ok: true, info: info(42) }, ...over
})
const AUTOS = [copy('2026-12-07'), copy('2026-12-06')]
const status = (over: Partial<RecoveryStatus> = {}): RecoveryStatus => ({
  reason: 'corrompido', detail: 'O arquivo de dados está danificado e não pôde ser aberto.', copies: AUTOS, dataDir: 'C:\\dados', ...over
})
const renderScreen = (s: RecoveryStatus) => render(<MotionPrefsProvider><Recuperacao status={s} /></MotionPrefsProvider>)
const BACKUP = 'C:\\pendrive\\grao-backup-2026-12-01.grao'

beforeEach(() => {
  for (const fn of Object.values(api.recovery)) fn.mockReset()
  api.recovery.restore.mockResolvedValue({ ok: true, value: undefined })
  api.recovery.importBackup.mockResolvedValue({ ok: true, value: undefined })
  api.recovery.startFresh.mockResolvedValue({ ok: true, value: undefined })
  api.recovery.openFolder.mockResolvedValue(undefined)
  api.recovery.status.mockResolvedValue(status())
})

test('diz o que houve, que nada foi apagado, e lista as cópias com data e conteúdo', () => {
  renderScreen(status())
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Os seus dados não abriram')
  expect(screen.getByText('O arquivo de dados está danificado e não pôde ser aberto.')).toBeInTheDocument()
  expect(screen.getByText(/Nada foi apagado/)).toBeInTheDocument()
  expect(screen.getByText('segunda-feira, 7 de dezembro de 2026, 08:00')).toBeInTheDocument()
  expect(screen.getAllByText('Cópia automática · 42 lançamentos, de 02/11/2026 a 06/12/2026.')).toHaveLength(2)
  expect(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Importar um backup (.grao)' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Começar do zero' })).not.toBeInTheDocument()
  expect(document.body.textContent).not.toMatch(/AAAAMMDD|corrompido-/)
})

test('restaurar pede confirmação (com o limite do dia e onde o arquivo fica) e só então chama recovery.restore', async () => {
  renderScreen(status())
  await userEvent.click(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })[0])
  expect(api.recovery.restore).not.toHaveBeenCalled()
  const dialog = await screen.findByRole('dialog', { name: 'Restaurar esta cópia?' })
  expect(dialog).toHaveTextContent(/primeira vez que o Grão abre no dia/)
  expect(dialog).toHaveTextContent(/com a data e a hora de hoje no nome/)
  expect(dialog).not.toHaveTextContent(/AAAAMMDD/)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Restaurar esta cópia' }))
  expect(api.recovery.restore).toHaveBeenCalledWith(AUTOS[0].path)
  expect(await screen.findByRole('status')).toHaveTextContent(/abrindo os seus dados/)
})

test('falha ao restaurar mostra o erro e atualiza a lista e o motivo', async () => {
  api.recovery.restore.mockResolvedValue({ ok: false, error: 'A cópia foi colocada no lugar, mas o Grão ainda não conseguiu abrir os dados.' })
  api.recovery.status.mockResolvedValue(status({ detail: 'Outro motivo, depois da troca.', copies: [copy('2026-12-06')] }))
  renderScreen(status())
  await userEvent.click(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })[0])
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restaurar esta cópia' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('ainda não conseguiu abrir')
  expect(await screen.findByText('Outro motivo, depois da troca.')).toBeInTheDocument()
  expect(api.recovery.status).toHaveBeenCalled()
  expect(screen.getAllByRole('button', { name: /^Restaurar esta cópia:/ })).toHaveLength(1)
})

test('sem cópias: diz isso, abre a pasta e oferece começar do zero com confirmação', async () => {
  renderScreen(status({ copies: [] }))
  expect(screen.getByText('Não há cópias guardadas para restaurar.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Abrir a pasta dos dados' }))
  expect(api.recovery.openFolder).toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Começar do zero' }))
  expect(api.recovery.startFresh).not.toHaveBeenCalled()
  const dialog = await screen.findByRole('dialog', { name: 'Começar do zero?' })
  expect(dialog).toHaveTextContent(/não é apagado/)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Começar do zero' }))
  expect(api.recovery.startFresh).toHaveBeenCalled()
})

test('cópias que não dão para usar aparecem marcadas, sem botão, e começar do zero volta a valer', () => {
  renderScreen(status({
    copies: [copy('2026-12-07', { check: { ok: false, reason: 'corrompido' } }), copy('2026-12-06', { check: { ok: false, reason: 'ilegivel' } })]
  }))
  expect(screen.getByText('Cópia automática · Não dá para usar: o arquivo está danificado.')).toBeInTheDocument()
  expect(screen.getByText(/Nenhuma das cópias dá para usar/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Restaurar esta cópia/ })).not.toBeInTheDocument()
  expect(screen.queryByText('mais recente')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Começar do zero' })).toBeInTheDocument()
})

test('cópia vazia é dita vazia; a com data no futuro não é a mais recente', () => {
  renderScreen(status({
    copies: [copy('2026-12-07', { check: { ok: true, info: info(0, 0) } }), copy('2026-12-05'), copy('2031-01-01', { future: true })]
  }))
  expect(screen.getByText('Cópia automática · Vazia: sem contas nem lançamentos.')).toBeInTheDocument()
  expect(screen.getByText('data no futuro')).toBeInTheDocument()
  // A vazia não leva o selo: ele vai para a mais nova com dados.
  const latest = screen.getByText('mais recente').closest('li')!
  expect(latest).toHaveTextContent('5 de dezembro de 2026')
})

test('arquivo ausente: título próprio; com cópia boa, sem começar do zero', () => {
  renderScreen(status({ reason: 'ausente', detail: 'O arquivo de dados não foi encontrado na pasta dos dados, ou está vazio.' }))
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('O arquivo de dados não foi encontrado')
  expect(screen.getByText(/As cópias continuam guardadas/)).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Começar do zero' })).not.toBeInTheDocument()
})

test('arquivo inacessível: só "Tentar de novo" e "Abrir a pasta dos dados"; tentar de novo chama retry', async () => {
  api.recovery.retry.mockResolvedValueOnce(status({ reason: 'inacessivel', detail: 'Ainda ocupado.' })).mockResolvedValueOnce(null)
  renderScreen(status({ reason: 'inacessivel', detail: 'O arquivo de dados não pôde ser aberto agora; talvez outro programa esteja usando o arquivo.', copies: [] }))
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('ocupado agora')
  expect(screen.getByText(/Nada foi mudado no arquivo/)).toBeInTheDocument()
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Tentar de novo', 'Abrir a pasta dos dados'])
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Ainda não deu para abrir')
  expect(screen.getByText('Ainda ocupado.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  expect(await screen.findByRole('status')).toHaveTextContent(/abrindo os seus dados/)
  expect(api.recovery.retry).toHaveBeenCalledTimes(2)
})

test('versão mais nova: pede para atualizar; voltar a uma cópia é secundário e avisa que substitui dados mais novos', async () => {
  renderScreen(status({ reason: 'migracao', newerVersion: true, detail: 'O arquivo de dados foi feito por uma versão mais nova do Grão.' }))
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Atualize o Grão')
  expect(screen.getByText(/os seus dados estão bem/i)).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Se não der para atualizar agora')
  expect(screen.queryByRole('button', { name: 'Começar do zero' })).not.toBeInTheDocument()
  await userEvent.click(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })[0])
  const dialog = await screen.findByRole('dialog', { name: 'Voltar a uma cópia mais antiga?' })
  expect(dialog).toHaveTextContent(/dados mais novos deste arquivo são substituídos/)
})

test('importar um backup: diálogo do processo principal, resumo, confirmação e só então importa', async () => {
  api.recovery.pick.mockResolvedValue({ path: BACKUP, result: { ok: true, info: info(128, 3) } })
  renderScreen(status({ copies: [] }))
  await userEvent.click(screen.getByRole('button', { name: 'Importar um backup (.grao)' }))
  const dialog = await screen.findByRole('dialog', { name: 'Importar este backup?' })
  expect(dialog).toHaveTextContent('grao-backup-2026-12-01.grao: 128 lançamentos, 3 contas, 02/11/2026 a 06/12/2026.')
  expect(api.recovery.importBackup).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Importar este backup' }))
  expect(api.recovery.importBackup).toHaveBeenCalledWith(BACKUP)
})

test('importar um arquivo recusado mostra o motivo e não importa', async () => {
  api.recovery.pick.mockResolvedValue({ path: BACKUP, result: { ok: false, reason: 'versao-mais-nova' } })
  renderScreen(status())
  await userEvent.click(screen.getByRole('button', { name: 'Importar um backup (.grao)' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(/versão mais nova do Grão/)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(api.recovery.importBackup).not.toHaveBeenCalled()
})

test('lista cópias de todos os tipos, com tipo, data e hora; a mais recente com dados leva o selo', () => {
  renderScreen(status({
    copies: [
      copy('2026-12-07', { kind: 'pre-importacao', at: '2026-12-07T14:30:05', path: 'C:/dados/backups/pre-importacao-20261207-143005.db', check: { ok: true, info: info(57) } }),
      copy('2026-12-07'),
      copy('2026-12-06', { kind: 'anterior', at: '2026-12-06T19:02:00', path: 'C:/dados/anterior-20261206-190200.db' }),
      copy('2026-12-01', { kind: 'pre-migracao', at: '2026-12-01T09:00:00', path: 'C:/dados/backups/pre-migracao-v1.db' })
    ]
  }))
  const rows = screen.getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('segunda-feira, 7 de dezembro de 2026, 14:30')
  expect(rows[0]).toHaveTextContent('Antes de uma importação · 57 lançamentos')
  expect(rows[0]).toHaveTextContent('mais recente')
  expect(rows[1]).toHaveTextContent('Cópia automática')
  expect(rows[2]).toHaveTextContent('Antes de uma restauração')
  expect(rows[3]).toHaveTextContent('Antes de uma atualização')
  expect(screen.getAllByRole('button', { name: /^Restaurar esta cópia:/ })).toHaveLength(4)
})

test('troca que estragou o arquivo: o aviso vem no topo e a cópia de logo antes é a marcada e sugerida', () => {
  const pre = 'C:/dados/backups/pre-importacao-20261207-143005.db'
  renderScreen(status({
    detail: 'A troca dos dados não terminou e o arquivo de dados ficou estragado. Logo antes, o Grão guardou uma cópia...',
    atRiskCopy: pre,
    // Mesmo atrás de outra na ordem de data, a de logo antes da falha vem primeiro.
    copies: [copy('2026-12-07', { at: '2026-12-07T14:31:00' }), copy('2026-12-07', { kind: 'pre-importacao', at: '2026-12-07T14:30:05', path: pre })]
  }))
  expect(screen.getByText(/A troca dos dados não terminou/)).toBeInTheDocument()
  expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('de logo antes da falha')
  const marked = screen.getByText('de logo antes da falha').closest('li')!
  expect(marked).toHaveTextContent('Antes de uma importação')
  expect(within(marked).getByRole('button', { name: /^Restaurar esta cópia:/ }).className).toMatch(/primary/)
})

test('arquivo inacessível com cópias: a lista aparece só para consulta, sem restaurar nem importar', () => {
  renderScreen(status({ reason: 'inacessivel', detail: 'O arquivo de dados não pôde ser aberto agora.' }))
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByText(/continuam guardadas, se forem precisas depois que o arquivo puder ser aberto/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Restaurar esta cópia/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Importar um backup (.grao)' })).not.toBeInTheDocument()
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Tentar de novo', 'Abrir a pasta dos dados'])
})

test('só cópias vazias: listadas e restauráveis, sem selo, e começar do zero continua oferecido', () => {
  renderScreen(status({ copies: [copy('2026-12-07', { check: { ok: true, info: info(0, 0) } }), copy('2026-12-06', { check: { ok: true, info: info(0, 0) } })] }))
  expect(screen.queryByText('mais recente')).not.toBeInTheDocument()
  expect(screen.getByText('As cópias que dão para usar estão vazias, sem contas nem lançamentos.')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /^Restaurar esta cópia:/ })).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Começar do zero' })).toBeInTheDocument()
})

test('só cópias com data no futuro: o texto diz isso (não "nenhuma dá para usar") e elas podem ser restauradas', () => {
  renderScreen(status({ copies: [copy('2031-01-01', { future: true })] }))
  expect(screen.queryByText('Nenhuma das cópias dá para usar.')).not.toBeInTheDocument()
  expect(screen.getByText(/têm data no futuro/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Restaurar esta cópia:/ })).toBeInTheDocument()
})

test('o texto diz "clique em", não "toque em"', () => {
  renderScreen(status({ reason: 'inacessivel', detail: 'x', copies: [] }))
  expect(document.body.textContent).toMatch(/clique em "Tentar de novo"/)
  expect(document.body.textContent).not.toMatch(/toque em/)
})

test('pasta que não aceita gravação e disco cheio: título e conselho próprios, sem falar de outro programa', () => {
  const { unmount } = renderScreen(status({ reason: 'inacessivel', access: 'somente-leitura', detail: 'A pasta de dados não aceita gravação.', copies: [] }))
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('A pasta dos dados não aceita gravação')
  expect(document.body).not.toHaveTextContent('outro programa')
  expect(document.body).toHaveTextContent('Os dados que estão em uso continuam como estavam')
  unmount()
  renderScreen(status({ reason: 'inacessivel', access: 'disco-cheio', detail: 'O disco está cheio.', copies: [] }))
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('O disco está cheio')
  expect(document.body).toHaveTextContent('Libere espaço')
})

test('dados ilegíveis: título próprio, a frase da conferência, e começar do zero mesmo com cópias boas', () => {
  const detail = 'O arquivo de dados tem valores que o Grão não consegue ler em lançamentos (linha 12), gravados fora do app.'
  renderScreen(status({ reason: 'dados-ilegiveis', detail }))
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Há dados que o Grão não consegue ler')
  expect(screen.getByText(detail)).toBeInTheDocument()
  expect(screen.getByText(/Nada foi apagado/)).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /Restaurar esta cópia/ })).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Começar do zero' })).toBeInTheDocument()
})
