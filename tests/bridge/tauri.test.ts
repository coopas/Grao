import { beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { blockBrowserShortcuts, wireArgs } from '../../src/bridge/tauri'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({ ok: true })) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))

beforeEach(() => {
  vi.mocked(invoke).mockClear()
})

test('window.grao tem todos os grupos e métodos da GraoApi', async () => {
  await import('../../src/bridge/tauri')
  const api = window.grao as unknown as Record<string, Record<string, unknown>>
  expect(Object.keys(api).sort()).toEqual([
    'accounts',
    'backup',
    'calendar',
    'cards',
    'categories',
    'dashboard',
    'events',
    'recovery',
    'recurrences',
    'settings',
    'tags',
    'transactions',
    'window'
  ])
  expect(Object.keys(api.recurrences)).toHaveLength(12)
  expect(Object.keys(api.transactions)).toHaveLength(10)
  expect(Object.keys(api.backup)).toHaveLength(9)
  expect(Object.keys(api.recovery)).toHaveLength(7)
})

test('cada método chama grao_call com o canal do preload', async () => {
  await window.grao.recovery.importBackup('x')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:recovery.import', args: ['x'] })
  await window.grao.categories.remove(3) // moveToId ausente não vira null
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:categories.remove', args: [3] })
  await window.grao.calendar.get('2026-12-01', '2026-12-31') // options ausente
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:calendar.get', args: ['2026-12-01', '2026-12-31'] })
  await window.grao.calendar.get('2026-12-01', '2026-12-31', { days: true })
  expect(invoke).toHaveBeenLastCalledWith('grao_call', {
    channel: 'grao:calendar.get',
    args: ['2026-12-01', '2026-12-31', { days: true }]
  })
  await window.grao.accounts.list()
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:accounts.list', args: [] })
  await window.grao.cards.previewPayment(1, 500, '2026-12-08')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:cards.previewPayment', args: [1, 500, '2026-12-08'] })
  await window.grao.window.titleBar('scrim')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:window.titleBar', args: ['scrim'] })
})

test('o valor devolvido pelo comando chega como está', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ ok: false, error: 'Dados inválidos: nome.', codes: ['x'] })
  await expect(window.grao.accounts.create({} as never)).resolves.toEqual({ ok: false, error: 'Dados inválidos: nome.', codes: ['x'] })
})

test('rejeição da ponte vira Error com a mensagem', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('Dados inválidos: chave.')
  await expect(window.grao.settings.get('x' as never)).rejects.toThrow('Dados inválidos: chave.')
  vi.mocked(invoke).mockRejectedValueOnce('backend falso')
  await expect(window.grao.accounts.list()).rejects.toBeInstanceOf(Error)
})

test('onDayChange ouve grao:day-changed e devolve o parar', async () => {
  const unlisten = vi.fn()
  let handler: ((event: { payload: string }) => void) | undefined
  vi.mocked(listen).mockImplementationOnce(async (event, h) => {
    expect(event).toBe('grao:day-changed')
    handler = h as typeof handler
    return unlisten
  })
  const days: string[] = []
  const stop = window.grao.events.onDayChange((today) => days.push(today))
  expect(listen).toHaveBeenCalledWith('grao:day-changed', expect.any(Function))
  await vi.waitFor(() => expect(handler).toBeDefined())
  handler!({ payload: '2026-12-09' })
  expect(days).toEqual(['2026-12-09'])
  stop()
  await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1))
  handler!({ payload: '2026-12-10' }) // depois do parar, nada chega
  expect(days).toEqual(['2026-12-09'])
})

test('wireArgs corta só os undefined do fim', () => {
  expect(wireArgs([1, undefined, undefined])).toEqual([1])
  expect(wireArgs([undefined])).toEqual([])
  expect(wireArgs([])).toEqual([])
  expect(wireArgs([1, undefined, 2])).toEqual([1, undefined, 2])
  expect(wireArgs([null])).toEqual([null])
})

test('atalhos de navegador e menu de contexto são barrados', () => {
  blockBrowserShortcuts(window)
  const press = (init: KeyboardEventInit): boolean => {
    const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(press({ key: 'F5' })).toBe(true)
  expect(press({ key: 'r', ctrlKey: true })).toBe(true)
  expect(press({ key: 'R', ctrlKey: true, shiftKey: true })).toBe(true)
  expect(press({ key: 'I', ctrlKey: true, shiftKey: true })).toBe(true)
  expect(press({ key: 'J', ctrlKey: true, shiftKey: true })).toBe(true)
  expect(press({ key: 'F12' })).toBe(true)
  expect(press({ key: 'u', ctrlKey: true })).toBe(true)
  expect(press({ key: 'p', ctrlKey: true })).toBe(true)
  expect(press({ key: 'j', ctrlKey: true })).toBe(true)
  expect(press({ key: 'g', ctrlKey: true })).toBe(true)
  expect(press({ key: 'F3' })).toBe(true)
  expect(press({ key: 'F7' })).toBe(true)
  expect(press({ key: 'r' })).toBe(false)
  expect(press({ key: 'c', ctrlKey: true })).toBe(false)
  expect(press({ key: 'v', ctrlKey: true })).toBe(false)
  const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
  window.dispatchEvent(menu)
  expect(menu.defaultPrevented).toBe(true)
})
