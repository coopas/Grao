import { beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { blockBrowserShortcuts, fitTitleBar, inTauri, isWindows, wireArgs } from '../../src/bridge/tauri'
import channelsText from '../../src/bridge/channels.json?raw'
import apiText from '../../src/shared/api.ts?raw'

// Dentro do Tauri: o `__TAURI_INTERNALS__` existe antes de qualquer script da página (antes dos imports daqui).
vi.hoisted(() => {
  ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
})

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
    'ai',
    'background',
    'backup',
    'banks',
    'budgets',
    'calendar',
    'cards',
    'categories',
    'contributions',
    'dashboard',
    'events',
    'goals',
    'investments',
    'lan',
    'log',
    'month',
    'people',
    'planning',
    'rates',
    'recovery',
    'recurrences',
    'repair',
    'settings',
    'tags',
    'transactions',
    'update',
    'window'
  ])
  expect(Object.keys(api.recurrences)).toHaveLength(12)
  expect(Object.keys(api.transactions)).toHaveLength(10)
  expect(Object.keys(api.backup)).toHaveLength(9)
  expect(Object.keys(api.recovery)).toHaveLength(7)
  expect(Object.keys(api.update)).toHaveLength(6)
})

test('cada método chama grao_call com o seu canal', async () => {
  await window.grao.recovery.importBackup('x')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:recovery.import', args: JSON.stringify(['x']) })
  await window.grao.categories.remove(3) // moveToId ausente não vira null
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:categories.remove', args: JSON.stringify([3]) })
  await window.grao.calendar.get('2026-12-01', '2026-12-31') // options ausente
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:calendar.get', args: JSON.stringify(['2026-12-01', '2026-12-31']) })
  await window.grao.calendar.get('2026-12-01', '2026-12-31', { days: true })
  expect(invoke).toHaveBeenLastCalledWith('grao_call', {
    channel: 'grao:calendar.get',
    args: JSON.stringify(['2026-12-01', '2026-12-31', { days: true }])
  })
  await window.grao.accounts.list()
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:accounts.list', args: JSON.stringify([]) })
  await window.grao.cards.previewPayment(1, 500, '2026-12-08')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:cards.previewPayment', args: JSON.stringify([1, 500, '2026-12-08']) })
  await window.grao.window.titleBar('scrim')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:window.titleBar', args: JSON.stringify(['scrim']) })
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

/** `channels.json`: método da `GraoApi` → canal. A mesma lista é conferida no Rust contra os canais do backend. */
const CHANNELS = JSON.parse(channelsText) as Record<string, string>

/** Os métodos de `window.grao`, como `grupo.método`. */
function methodsOf(api: object): string[] {
  return Object.entries(api).flatMap(([group, methods]) => Object.keys(methods as object).map((m) => `${group}.${m}`))
}

test('cada método da ponte chama o canal de channels.json, e só os eventos não são canais', async () => {
  const api = window.grao as unknown as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>
  const methods = methodsOf(api)
  expect(methods.filter((m) => !(m in CHANNELS))).toEqual(['events.onDayChange', 'events.onDataChange', 'update.onChange', 'background.onCloseNotice'])
  expect(Object.keys(CHANNELS).filter((m) => !methods.includes(m))).toEqual([])
  expect(Object.keys(CHANNELS)).toHaveLength(132)
  expect(new Set(Object.values(CHANNELS)).size).toBe(132)
  for (const [method, channel] of Object.entries(CHANNELS)) {
    const [group, name] = method.split('.')
    vi.mocked(invoke).mockClear()
    const fn = api[group][name]
    const sent = ['a', 2, { b: true }].slice(0, fn.length)
    await fn(...sent)
    expect(invoke, method).toHaveBeenCalledTimes(1)
    expect(invoke, method).toHaveBeenCalledWith('grao_call', { channel, args: JSON.stringify(sent) })
  }
})

/**
 * Os grupos e membros da `GraoApi`, lidos do texto de `src/shared/api.ts` (o contrato do renderizador): cada grupo
 * é uma linha `  nome: {` (ou `  nome?: {`, o grupo que só a ponte do PC tem); cada membro, uma linha `    nome` dentro dele seguida de `(` (método), `<` (método
 * genérico) ou `:`/`?:` (propriedade, como `nome: () => …`), ou um membro de topo de um grupo numa linha só
 * (`dashboard`, `settings`: `{ get(...): ...; set(...): ... }`). As duas assinaturas de `calendar.get` contam uma vez.
 */
const MEMBER = /^(\w+)\s*(?:[<(]|\??\s*:)/

/** Os membros de topo de `{ a(...): X; b: Y }` (o que está depois do `{` do grupo): os `;` fora de parênteses,
 * chaves e `<>` separam. */
function inlineMembers(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const ch of text) {
    if ('({[<'.includes(ch)) depth++
    else if (')}]>'.includes(ch) && !(ch === '>' && current.endsWith('='))) depth--
    if (depth < 0) break // o `}` que fecha o grupo
    if (ch === ';' && depth === 0) {
      parts.push(current)
      current = ''
    } else current += ch
  }
  parts.push(current)
  return parts.map((p) => p.trim().match(MEMBER)?.[1]).filter((m): m is string => m !== undefined)
}

function graoApiMethods(source: string): { groups: string[]; methods: string[] } {
  const body = source.slice(source.indexOf('export interface GraoApi {'))
  const lines = body.slice(0, body.search(/\r?\n\}/)).split(/\r?\n/).slice(1)
  const groups: string[] = []
  const methods = new Set<string>()
  let group: string | null = null
  for (const line of lines) {
    const open = line.match(/^ {2}(\w+)\??: \{(.*)$/)
    if (open) {
      group = open[1]
      groups.push(group)
      for (const m of inlineMembers(open[2])) methods.add(`${group}.${m}`)
      if (open[2].trimEnd().endsWith('}')) group = null
      continue
    }
    const member = line.match(/^ {4}(\w.*)$/)?.[1].match(MEMBER)
    if (member && group) methods.add(`${group}.${member[1]}`)
  }
  return { groups, methods: [...methods] }
}

test('a ponte implementa toda a GraoApi de src/shared/api.ts, e todo método menos os avisos tem canal em channels.json', async () => {
  const contract = graoApiMethods(apiText)
  expect(contract.groups).toHaveLength(28)
  expect(contract.methods).toHaveLength(136) // 132 canais + events.onDayChange, events.onDataChange, update.onChange e background.onCloseNotice
  const api = window.grao as unknown as Record<string, Record<string, unknown>>
  expect(Object.keys(api).sort()).toEqual([...contract.groups].sort())
  expect(methodsOf(api).sort()).toEqual([...contract.methods].sort())
  for (const m of contract.methods) expect(typeof api[m.split('.')[0]][m.split('.')[1]], m).toBe('function')
  expect(contract.methods.filter((m) => !(m in CHANNELS))).toEqual(['events.onDayChange', 'events.onDataChange', 'update.onChange', 'background.onCloseNotice'])
  expect(Object.keys(CHANNELS).filter((m) => !contract.methods.includes(m))).toEqual([])
})

test('argumentos vão como texto JSON: undefined do meio vira null, os do fim somem', async () => {
  await window.grao.categories.remove(3, undefined)
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:categories.remove', args: '[3]' })
  await window.grao.recurrences.settle(1, '2026-12-08', undefined as never)
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:recurrences.settle', args: '[1,"2026-12-08"]' })
  await (window.grao.cards.previewPayment as (...a: unknown[]) => Promise<unknown>)(1, undefined, '2026-12-08')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:cards.previewPayment', args: '[1,null,"2026-12-08"]' })
  // Metade de um par substituto vai escapada: o JSON chega inteiro ao Rust, que responde com a frase genérica.
  await window.grao.settings.set('periodoInicio' as never, '\ud800')
  expect(invoke).toHaveBeenLastCalledWith('grao_call', { channel: 'grao:settings.set', args: '["periodoInicio","\\ud800"]' })
})

test('update.onChange ouve grao:update-changed e devolve o parar', async () => {
  const unlisten = vi.fn()
  let handler: ((event: { payload: unknown }) => void) | undefined
  vi.mocked(listen).mockImplementationOnce(async (event, h) => {
    expect(event).toBe('grao:update-changed')
    handler = h as typeof handler
    return unlisten
  })
  const seen: unknown[] = []
  const stop = window.grao.update!.onChange((status) => seen.push(status))
  await vi.waitFor(() => expect(handler).toBeDefined())
  handler!({ payload: { state: 'ready', version: '0.6.0' } })
  expect(seen).toEqual([{ state: 'ready', version: '0.6.0' }])
  stop()
  await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1))
  handler!({ payload: { state: 'error' } })
  expect(seen).toHaveLength(1)
})

test('background.onCloseNotice ouve grao:background-notice e devolve o parar', async () => {
  const unlisten = vi.fn()
  let handler: (() => void) | undefined
  vi.mocked(listen).mockImplementationOnce(async (event, h) => {
    expect(event).toBe('grao:background-notice')
    handler = h as unknown as typeof handler
    return unlisten
  })
  const seen = vi.fn()
  const stop = window.grao.background!.onCloseNotice(seen)
  await vi.waitFor(() => expect(handler).toBeDefined())
  handler!()
  expect(seen).toHaveBeenCalledTimes(1)
  stop()
  await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1))
  handler!()
  expect(seen).toHaveBeenCalledTimes(1)
})

test('uma falha ao ouvir a virada do dia não vira rejeição solta', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(listen).mockImplementationOnce(() => Promise.reject(new Error('sem permissão')))
  const stop = window.grao.events.onDayChange(() => {})
  await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('virada do dia:', expect.any(Error)))
  stop()
  errors.mockRestore()
})

test('no Windows a faixa do topo encolhe para 5px; nos outros fica como está', () => {
  const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0'
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'
  const linux = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)'
  expect([isWindows(windows), isWindows(mac), isWindows(linux)]).toEqual([true, false, false])
  for (const [ua, expected] of [
    [windows, '5px'],
    [mac, ''],
    [linux, '']
  ] as const) {
    const root = document.createElement('div')
    fitTitleBar(root, ua)
    expect(root.style.getPropertyValue('--titlebar-h'), ua).toBe(expected)
  }
})

test('fora do Tauri (num navegador, como no `npm run dev:web`) a ponte não mexe em nada', async () => {
  expect(inTauri(window)).toBe(true)
  const internals = (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  const before = window.grao
  try {
    expect(inTauri(window)).toBe(false)
    delete (window as unknown as Record<string, unknown>).grao
    vi.resetModules()
    await import('../../src/bridge/tauri')
    expect(window.grao).toBeUndefined()
  } finally {
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = internals
    window.grao = before
  }
})
