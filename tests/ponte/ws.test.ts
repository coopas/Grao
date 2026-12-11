import { beforeEach, expect, test, vi } from 'vitest'
import {
  CALL_TIMEOUT_MS,
  isLanPage,
  LanLink,
  lanApi,
  OFFLINE_ERROR,
  REFUSED_ERROR,
  SYNC_KEY,
  tokenFromHash,
  TOKEN_KEY,
  type SocketLike
} from '../../src/bridge/ws'

/** Um WebSocket falso: guarda o que a página mandou e deixa o teste responder como o PC. */
class FakeSocket implements SocketLike {
  readyState = 0
  sent: Record<string, unknown>[] = []
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: unknown) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }
  close() {
    this.onclose?.({})
  }
  open() {
    this.readyState = 1
    this.onopen?.({})
  }
  reply(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

const TOKEN = 'a'.repeat(64)
let sockets: FakeSocket[]

function makeLink(token: string | null = TOKEN, sync?: { ts: number; digest: string }) {
  localStorage.clear()
  if (token) localStorage.setItem(TOKEN_KEY, token)
  if (sync) localStorage.setItem(SYNC_KEY, JSON.stringify(sync))
  sockets = []
  const link = new LanLink({
    url: 'ws://pc/ws',
    storage: localStorage,
    openSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    }
  })
  return link
}

beforeEach(() => {
  vi.useRealTimers()
})

test('a marca da página e o token do QR', () => {
  const doc = document.implementation.createHTMLDocument('x')
  expect(isLanPage(doc)).toBe(false)
  const meta = doc.createElement('meta')
  meta.name = 'grao-lan'
  doc.head.append(meta)
  expect(isLanPage(doc)).toBe(true)
  expect(tokenFromHash(`#t=${TOKEN}`)).toBe(TOKEN)
  expect(tokenFromHash('#t=curto')).toBeNull()
  expect(tokenFromHash('')).toBeNull()
})

test('sem token, não conecta e as chamadas falham com o aviso de parear', async () => {
  const link = makeLink(null)
  link.connect()
  expect(link.state).toBe('sem-token')
  expect(sockets).toHaveLength(0)
  await expect(link.call('grao:accounts.list', [])).rejects.toThrow(REFUSED_ERROR)
})

test('o hello leva o token, o último instante e o digest; as chamadas esperam a conexão', async () => {
  const fresh = makeLink(TOKEN, { ts: 100, digest: 'd0' })
  fresh.connect()
  const socket = sockets[0]
  const api = lanApi(fresh)
  const listed = api.accounts.list()
  socket.open()
  expect(socket.sent).toEqual([{ type: 'hello', token: TOKEN, lastTs: 100, digest: 'd0' }])

  const changes: (string[] | null)[] = []
  fresh.events.onDataChange((t) => changes.push(t))
  socket.reply({ type: 'welcome', ts: 200, digest: 'd1', tables: ['accounts'] })
  expect(fresh.state).toBe('conectado')
  expect(changes).toEqual([['accounts']])
  expect(JSON.parse(localStorage.getItem(SYNC_KEY)!)).toEqual({ ts: 200, digest: 'd1' })

  const call = socket.sent[1]
  expect(call).toMatchObject({ type: 'call', channel: 'grao:accounts.list', args: [] })
  socket.reply({ type: 'reply', id: call.id, ok: true, value: [{ id: 1 }] })
  await expect(listed).resolves.toEqual([{ id: 1 }])
})

test('um welcome sem nada mudado não relê; um changed e um digest diferente releem', () => {
  const link = makeLink()
  link.connect()
  const socket = sockets[0]
  socket.open()
  const changes: (string[] | null)[] = []
  link.events.onDataChange((t) => changes.push(t))
  socket.reply({ type: 'welcome', ts: 10, digest: 'd1', tables: [] })
  expect(changes).toEqual([])
  socket.reply({ type: 'changed', ts: 20, digest: 'd2', tables: ['transactions'] })
  expect(changes).toEqual([['transactions']])
  link.check()
  expect(socket.sent.at(-1)).toEqual({ type: 'check' })
  socket.reply({ type: 'digest', digest: 'd2' })
  expect(changes).toHaveLength(1)
  socket.reply({ type: 'digest', digest: 'outro' })
  expect(changes).toEqual([['transactions'], null])
})

test('erros do PC rejeitam com a mensagem; a virada do dia chega', async () => {
  const link = makeLink()
  link.connect()
  const socket = sockets[0]
  socket.open()
  socket.reply({ type: 'welcome', ts: 1, digest: 'd', tables: [] })
  const days: string[] = []
  link.events.onDayChange((d) => days.push(d))
  socket.reply({ type: 'day-changed', date: '2026-12-11' })
  expect(days).toEqual(['2026-12-11'])
  const backup = lanApi(link).backup.export()
  const sent = socket.sent.at(-1)!
  expect(sent.channel).toBe('grao:backup.export')
  socket.reply({ type: 'reply', id: sent.id, ok: false, error: 'Disponível só no computador.' })
  await expect(backup).rejects.toThrow('Disponível só no computador.')
})

test('conexão caída: a chamada enviada falha com o aviso e a ligação tenta de novo', async () => {
  vi.useFakeTimers()
  const link = makeLink()
  link.connect()
  sockets[0].open()
  sockets[0].reply({ type: 'welcome', ts: 1, digest: 'd', tables: [] })
  const pending = link.call('grao:accounts.list', [])
  sockets[0].close()
  await expect(pending).rejects.toThrow(OFFLINE_ERROR)
  expect(link.state).toBe('sem-conexao')
  vi.advanceTimersByTime(1_000)
  expect(sockets).toHaveLength(2)
  sockets[1].open()
  sockets[1].reply({ type: 'welcome', ts: 2, digest: 'd', tables: [] })
  expect(link.state).toBe('conectado')
})

test('uma chamada que espera demais a conexão desiste', async () => {
  vi.useFakeTimers()
  const link = makeLink()
  link.connect()
  const pending = link.call('grao:accounts.list', [])
  vi.advanceTimersByTime(CALL_TIMEOUT_MS)
  await expect(pending).rejects.toThrow(OFFLINE_ERROR)
})

test('token recusado: esquece o token, para de tentar e avisa', async () => {
  const link = makeLink()
  link.connect()
  sockets[0].open()
  const pending = link.call('grao:accounts.list', [])
  sockets[0].reply({ type: 'refused', reason: 'token' })
  await expect(pending).rejects.toThrow(REFUSED_ERROR)
  expect(link.state).toBe('recusado')
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
  sockets[0].close()
  expect(sockets).toHaveLength(1)
})

test('a ponte do celular não tem a atualização automática (é só do PC)', () => {
  const api = lanApi(makeLink(TOKEN))
  expect(api.update).toBeUndefined()
  expect(Object.keys(api)).not.toContain('update')
})
