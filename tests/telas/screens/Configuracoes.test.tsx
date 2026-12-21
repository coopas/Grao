import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../../src/shared/api'
import type { Category } from '../../../src/shared/types'

const api = vi.hoisted(() => ({
  categories: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), usage: vi.fn(), setArchived: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() },
  backup: { listAuto: vi.fn(async () => []), folder: vi.fn(async () => 'C:/dados') },
  lan: { status: vi.fn(), setEnabled: vi.fn(), rotateToken: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { queryClient } from '../../../src/renderer/queries'
import { Configuracoes } from '../../../src/renderer/screens/Configuracoes'
import { SavedMotionPref } from '../../../src/renderer/features/settings/motionPref'
import { MOTION_MIRROR_KEY, MotionPrefsProvider } from '../../../src/renderer/ui/motion'
import { ToastProvider } from '../../../src/renderer/ui/Toast'
import { openSettings } from '../../../src/renderer/features/settings/settingsTab'

Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, {
  categories: api.categories,
  settings: api.settings,
  backup: api.backup,
  lan: api.lan,
  banks: { available: async () => [], logo: async () => null, download: async () => ({ saved: 0, failed: [] }), remove: async () => {} }
})

const cat = (id: number, name: string, kind: Category['kind'], parentId: number | null = null, extra: Partial<Category> = {}): Category => ({
  id, name, kind, parentId, artKey: null, archived: false, ...extra
})
const CATEGORIES: Category[] = [
  cat(1, 'Mercado', 'despesa', null, { artKey: 'categorias/mercado' }),
  cat(2, 'Padaria', 'despesa', 1),
  cat(3, 'Restaurante', 'despesa'),
  cat(4, 'Lazer', 'despesa'),
  cat(5, 'Salário', 'receita'),
  cat(6, 'Vazia', 'despesa'),
  cat(7, 'Velha', 'despesa', null, { archived: true })
]

function renderScreen() {
  return render(
    <QueryClientProvider client={queryClient}>
      <MotionPrefsProvider>
        <SavedMotionPref />
        <ToastProvider>
          <Configuracoes />
        </ToastProvider>
      </MotionPrefsProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  queryClient.clear()
  delete document.documentElement.dataset.reducedMotion
  api.categories.list.mockReset().mockResolvedValue(CATEGORIES)
  api.categories.create.mockReset().mockResolvedValue({ ok: true, value: cat(9, 'Nova', 'despesa') })
  api.categories.update.mockReset().mockResolvedValue({ ok: true, value: CATEGORIES[0] })
  api.categories.setArchived.mockReset().mockResolvedValue({ ok: true, value: undefined })
  api.categories.remove.mockReset().mockResolvedValue({ ok: true, value: undefined })
  api.categories.usage.mockReset().mockResolvedValue({ ok: true, value: { transactions: 0, children: 0, recurrences: 0 } })
  api.settings.get.mockReset().mockResolvedValue(null)
  api.settings.set.mockReset().mockResolvedValue(undefined)
})

test('mostra despesas e receitas, com as subcategorias recuadas sob a mãe', async () => {
  renderScreen()
  const despesas = await screen.findByRole('region', { name: 'Despesas' })
  const receitas = screen.getByRole('region', { name: 'Receitas' })
  expect(within(receitas).getByText('Salário')).toBeInTheDocument()
  expect(within(receitas).queryByText('Mercado')).not.toBeInTheDocument()

  const mercado = within(despesas).getByText('Mercado').closest('li')!
  const nested = within(mercado).getByText('Padaria').closest('ul')!
  expect(mercado.contains(nested)).toBe(true) // lista aninhada: a CSS recua
  expect(within(despesas).getByText('Restaurante').closest('li')!.querySelector('ul li')).toBeNull()
  expect(within(despesas).queryByText('Velha')).not.toBeInTheDocument() // arquivada fica recolhida
})

test('as arquivadas ficam num grupo recolhido que abre', async () => {
  renderScreen()
  const despesas = await screen.findByRole('region', { name: 'Despesas' })
  await userEvent.click(within(despesas).getByRole('button', { name: 'Arquivadas (1)' }))
  expect(await within(despesas).findByText('Velha')).toBeInTheDocument()
  await userEvent.click(within(despesas).getByRole('button', { name: 'Desarquivar Velha' }))
  await waitFor(() => expect(api.categories.setArchived).toHaveBeenCalledWith(7, false))
  expect(api.categories.update).not.toHaveBeenCalled()
})

test('criar subcategoria envia a mãe e o tipo dela', async () => {
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova subcategoria de Mercado' }))
  const dialog = await screen.findByRole('dialog', { name: 'Nova subcategoria de Mercado' })
  await userEvent.type(within(dialog).getByLabelText('Nome'), '  Hortifruti ')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Criar' }))
  expect(api.categories.create).toHaveBeenCalledWith({ name: 'Hortifruti', kind: 'despesa', parentId: 1, artKey: 'categorias/mercado' })
})

test('subcategoria só se cria sobre categoria principal', async () => {
  renderScreen()
  await screen.findByRole('region', { name: 'Despesas' })
  expect(screen.queryByRole('button', { name: 'Nova subcategoria de Padaria' })).not.toBeInTheDocument()
})

test('nova categoria usa o tipo da coluna', async () => {
  renderScreen()
  const receitas = await screen.findByRole('region', { name: 'Receitas' })
  await userEvent.click(within(receitas).getByRole('button', { name: 'Nova categoria de receita' }))
  const dialog = await screen.findByRole('dialog', { name: 'Nova categoria de receita' })
  await userEvent.type(within(dialog).getByLabelText('Nome'), 'Bônus')
  await userEvent.click(within(dialog).getByRole('radio', { name: 'Freelance' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Criar' }))
  expect(api.categories.create).toHaveBeenCalledWith({ name: 'Bônus', kind: 'receita', parentId: null, artKey: 'categorias/freelance' })
})

test('renomear e trocar a arte mexem só no que mudou', async () => {
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Renomear Lazer' }))
  let dialog = await screen.findByRole('dialog', { name: 'Renomear categoria' })
  const input = within(dialog).getByLabelText('Nome')
  await userEvent.clear(input)
  await userEvent.type(input, 'Diversão')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))
  expect(api.categories.update).toHaveBeenLastCalledWith(4, { name: 'Diversão' })
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  await userEvent.click(screen.getByRole('button', { name: 'Trocar a arte de Lazer' }))
  dialog = await screen.findByRole('dialog', { name: 'Trocar a arte' })
  expect(within(dialog).getAllByRole('radio')).toHaveLength(32)
  await userEvent.click(within(dialog).getByRole('radio', { name: 'Viagem' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))
  expect(api.categories.update).toHaveBeenLastCalledWith(4, { artKey: 'categorias/viagem' })
})

test('excluir categoria sem uso pede confirmação e chama remove só com o id', async () => {
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Vazia' }))
  const dialog = await screen.findByRole('dialog', { name: 'Excluir categoria?' })
  expect(await within(dialog).findByText(/não tem lançamentos, subcategorias nem contas fixas/)).toBeInTheDocument()
  expect(api.categories.remove).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await waitFor(() => expect(api.categories.remove).toHaveBeenCalledTimes(1))
  expect(api.categories.remove).toHaveBeenCalledWith(6)
  expect(api.categories.usage).toHaveBeenCalledWith(6)
})

test('excluir categoria em uso mostra a contagem e só confirma com um destino', async () => {
  api.categories.usage.mockResolvedValue({ ok: true, value: { transactions: 12, children: 1, recurrences: 0 } })
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Mercado' }))
  const dialog = await screen.findByRole('dialog', { name: 'Excluir categoria?' })
  expect(await within(dialog).findByText(/12 lançamentos e 1 subcategoria/)).toBeInTheDocument()
  const confirm = within(dialog).getByRole('button', { name: 'Mover e excluir' })
  expect(confirm).toBeDisabled()

  await userEvent.click(within(dialog).getByRole('button', { name: /Mover para/ }))
  // destino não pode ser a própria categoria nem as filhas dela, nem outro tipo
  const options = within(dialog).getAllByRole('option').map((o) => o.textContent)
  expect(options.join('|')).toContain('Restaurante')
  expect(options.join('|')).toContain('Lazer')
  expect(options.join('|')).not.toContain('Mercado')
  expect(options.join('|')).not.toContain('Padaria')
  expect(options.join('|')).not.toContain('Salário')
  expect(confirm).toBeDisabled()

  await userEvent.click(within(dialog).getByRole('option', { name: /Restaurante/ }))
  expect(confirm).toBeEnabled()
  await userEvent.click(confirm)
  await waitFor(() => expect(api.categories.remove).toHaveBeenCalledWith(1, 3))
})

test('excluir categoria usada só por contas fixas pede o destino e diz quantas são', async () => {
  api.categories.usage.mockResolvedValue({ ok: true, value: { transactions: 4, children: 0, recurrences: 2 } })
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Padaria' }))
  const dialog = await screen.findByRole('dialog', { name: 'Excluir categoria?' })
  expect(await within(dialog).findByText(/4 lançamentos e 2 contas fixas/)).toBeInTheDocument()
  expect(within(dialog).getByText(/Os lançamentos e as contas fixas passam para a categoria que você escolher/)).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Mover e excluir' })).toBeDisabled()
})

test('excluir uma subcategoria em uso: o destino pode ser outra subcategoria, menos ela mesma', async () => {
  api.categories.usage.mockResolvedValue({ ok: true, value: { transactions: 3, children: 0, recurrences: 0 } })
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Padaria' }))
  const dialog = await screen.findByRole('dialog', { name: 'Excluir categoria?' })
  await within(dialog).findByText(/3 lançamentos/)
  await userEvent.click(within(dialog).getByRole('button', { name: /Mover para/ }))
  const text = within(dialog).getAllByRole('option').map((o) => o.textContent).join('|')
  expect(text).toContain('Mercado')
  expect(text).not.toContain('Padaria')
})

test('falha ao excluir avisa e mantém o modal aberto', async () => {
  api.categories.remove.mockResolvedValue({ ok: false, error: 'Escolha outra categoria de destino.', codes: ['destino'] })
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Vazia' }))
  const dialog = await screen.findByRole('dialog', { name: 'Excluir categoria?' })
  await userEvent.click(await within(dialog).findByRole('button', { name: 'Excluir' }))
  expect(await screen.findByText('Escolha outra categoria de destino.')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Excluir categoria?' })).toBeInTheDocument()
})

test('arquivar uma mãe (com as subcategorias) é uma chamada só', async () => {
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Arquivar Mercado' }))
  await waitFor(() => expect(api.categories.setArchived).toHaveBeenCalledWith(1, true))
  expect(api.categories.setArchived).toHaveBeenCalledTimes(1)
  expect(api.categories.update).not.toHaveBeenCalled()
  expect(await screen.findByText('“Mercado” foi arquivada')).toBeInTheDocument()
})

test('Preferências: o interruptor grava e aplica na hora', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Preferências' }))
  expect(screen.getByText('Seus dados ficam neste computador')).toBeInTheDocument()
  const toggle = screen.getByRole('switch', { name: 'Reduzir movimento' })
  expect(toggle).toHaveAttribute('aria-checked', 'false')

  await userEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(document.documentElement).toHaveAttribute('data-reduced-motion', 'true')
  expect(api.settings.set).toHaveBeenCalledWith('reduzirMovimento', 'true')

  await userEvent.click(toggle)
  expect(document.documentElement).not.toHaveAttribute('data-reduced-motion')
  expect(api.settings.set).toHaveBeenLastCalledWith('reduzirMovimento', 'false')
})

test('Preferências aponta para a aba Backup', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Preferências' }))
  expect(screen.queryByText(/em breve/)).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Abrir Backup' }))
  expect(screen.getByRole('radio', { name: 'Backup' })).toBeChecked()
  expect(await screen.findByText('C:/dados')).toBeInTheDocument()
})

test('se a gravação falhar, o ajuste volta e o aviso aparece', async () => {
  api.settings.set.mockRejectedValue(new Error('x'))
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Preferências' }))
  await userEvent.click(screen.getByRole('switch', { name: 'Reduzir movimento' }))
  expect(await screen.findByText('Algo deu errado. Nada foi alterado.')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: 'Reduzir movimento' })).toHaveAttribute('aria-checked', 'false')
  expect(document.documentElement).not.toHaveAttribute('data-reduced-motion')
})

test('o ajuste salvo vale desde a abertura, sem visitar Configurações', async () => {
  api.settings.get.mockResolvedValue('true')
  render(
    <MotionPrefsProvider>
      <SavedMotionPref />
    </MotionPrefsProvider>
  )
  await waitFor(() => expect(document.documentElement).toHaveAttribute('data-reduced-motion', 'true'))
  expect(api.settings.get).toHaveBeenCalledWith('reduzirMovimento')
})

test('a aba Backup mostra as ações de backup', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Backup' }))
  expect(await screen.findByRole('button', { name: 'Exportar backup' })).toBeInTheDocument()
  expect(await screen.findByText(/Nenhuma cópia ainda/)).toBeInTheDocument()
})

test('o valor do banco corrige o espelho do movimento quando chega', async () => {
  localStorage.setItem(MOTION_MIRROR_KEY, 'true')
  api.settings.get.mockResolvedValue('false')
  render(
    <MotionPrefsProvider>
      <SavedMotionPref />
    </MotionPrefsProvider>
  )
  expect(document.documentElement).toHaveAttribute('data-reduced-motion', 'true') // espelho, já no 1º render
  await waitFor(() => expect(document.documentElement).not.toHaveAttribute('data-reduced-motion'))
  expect(localStorage.getItem(MOTION_MIRROR_KEY)).toBe('false')
})

test('Preferências: o tema começa em Sistema, troca na hora e grava', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Preferências' }))
  const tema = screen.getByRole('radiogroup', { name: 'Tema' })
  expect(within(tema).getByRole('radio', { name: 'Sistema' })).toBeChecked()

  await userEvent.click(within(tema).getByRole('radio', { name: 'Escuro' }))
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  expect(api.settings.set).toHaveBeenLastCalledWith('tema', 'escuro')

  await userEvent.click(within(tema).getByRole('radio', { name: 'Claro' }))
  expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  expect(api.settings.set).toHaveBeenLastCalledWith('tema', 'claro')

  await userEvent.click(within(tema).getByRole('radio', { name: 'Sistema' }))
  expect(api.settings.set).toHaveBeenLastCalledWith('tema', 'sistema')
})

test('Preferências: se gravar o tema falhar, ele volta e o aviso aparece', async () => {
  api.settings.set.mockRejectedValue(new Error('x'))
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Preferências' }))
  const tema = screen.getByRole('radiogroup', { name: 'Tema' })
  await userEvent.click(within(tema).getByRole('radio', { name: 'Escuro' }))
  expect(await screen.findByText('Algo deu errado. Nada foi alterado.')).toBeInTheDocument()
  expect(within(tema).getByRole('radio', { name: 'Sistema' })).toBeChecked()
})

const LAN_OFF = { enabled: false, running: false, port: 47800, address: null, url: null, qrSvg: null, clients: [], error: null }
const LAN_ON = {
  ...LAN_OFF,
  enabled: true,
  running: true,
  address: '192.168.0.7:47800',
  url: `http://192.168.0.7:47800/#t=${'a'.repeat(64)}`,
  qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  clients: [{ ip: '192.168.0.20', since: 1_800_000_000 }]
}

test('Celular: liga o servidor e mostra o QR, o endereço e quem está conectado', async () => {
  api.lan.status.mockReset().mockResolvedValue(LAN_OFF)
  api.lan.setEnabled.mockReset().mockResolvedValue(LAN_ON)
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Celular' }))
  const toggle = await screen.findByRole('switch', { name: 'Desligado' })
  expect(screen.queryByRole('img', { name: /QR code/ })).not.toBeInTheDocument()

  await userEvent.click(toggle)
  expect(api.lan.setEnabled).toHaveBeenCalledWith(true)
  expect(await screen.findByRole('img', { name: /QR code/ })).toBeInTheDocument()
  expect(screen.getByText('192.168.0.7:47800')).toBeInTheDocument()
  expect(screen.getByText('192.168.0.20')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: 'Ligado' })).toHaveAttribute('aria-checked', 'true')
})

test('Celular: gerar novo QR troca o token', async () => {
  api.lan.status.mockReset().mockResolvedValue(LAN_ON)
  api.lan.rotateToken.mockReset().mockResolvedValue({ ...LAN_ON, clients: [] })
  renderScreen()
  await userEvent.click(screen.getByRole('radio', { name: 'Celular' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Gerar novo QR' }))
  expect(api.lan.rotateToken).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('Nenhum celular conectado.')).toBeInTheDocument()
})

test('no PC, a aba Bancos fica depois de Preferências e mostra o download dos logos', async () => {
  renderScreen()
  const tabs = screen.getAllByRole('radio').map((r) => r.textContent)
  expect(tabs.indexOf('Bancos')).toBe(tabs.indexOf('Preferências') + 1)
  await userEvent.click(screen.getByRole('radio', { name: 'Bancos' }))
  expect(await screen.findByRole('button', { name: 'Baixar logos' })).toBeInTheDocument()
})

test('o atalho do campo do banco abre Configurações direto na aba Bancos', async () => {
  openSettings('bancos')
  renderScreen()
  expect(screen.getByRole('radio', { name: 'Bancos' })).toHaveAttribute('aria-checked', 'true')
  expect(await screen.findByRole('button', { name: 'Baixar logos' })).toBeInTheDocument()
})
