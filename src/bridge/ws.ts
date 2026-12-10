import type { GraoApi } from '@shared/api'
import { buildApi, type Events } from './build'

// A ponte do celular: quando a página veio do servidor local do PC (o `index.html` tem a marca `grao-lan`), define
// `window.grao` sobre um WebSocket com o PC, com o mesmo contrato da ponte do Tauri. O PC é quem tem os dados: o
// celular só lê e grava lá, ao vivo.
//
// - Pareamento: o token vem no fragmento do endereço do QR (`#t=…`), fica no `localStorage` e sai da barra.
// - Coerência: o celular guarda o instante e o digest SHA-256 da última vez em que ficou atualizado. Ao conectar
//   (e a cada minuto, e ao voltar para a tela) confere com o PC; se mudou algo, a tela relê.
// - Conexão caída: reconecta sozinho, com espera crescente; as chamadas esperam a conexão voltar.

export const TOKEN_KEY = 'grao.lan.token'
export const SYNC_KEY = 'grao.lan.sincronia'
/** Quanto uma chamada espera a conexão (voltar) antes de desistir. */
export const CALL_TIMEOUT_MS = 20_000
export const CHECK_EVERY_MS = 60_000
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000]

export type LinkState = 'conectando' | 'conectado' | 'sem-conexao' | 'sem-token' | 'recusado'

export const OFFLINE_ERROR = 'Sem conexão com o computador. Confira se o Grão está aberto no PC e na mesma rede.'
export const REFUSED_ERROR = 'O computador recusou este celular. Leia o QR de novo em Configurações › Celular no PC.'

interface Sync {
  ts: number | null
  digest: string | null
}

interface Pending {
  message: { type: 'call'; id: number; channel: string; args: unknown[] }
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  sent: boolean
}

/** A página foi servida pelo servidor local do PC. */
export function isLanPage(doc: Document): boolean {
  return doc.querySelector('meta[name="grao-lan"]') !== null
}

/** O token do fragmento `#t=…` (o endereço do QR), ou `null`. */
export function tokenFromHash(hash: string): string | null {
  const match = /^#t=([0-9a-f]{64})$/i.exec(hash)
  return match ? match[1].toLowerCase() : null
}

function readSync(storage: Storage): Sync {
  try {
    const value = JSON.parse(storage.getItem(SYNC_KEY) ?? 'null') as Partial<Sync> | null
    return { ts: typeof value?.ts === 'number' ? value.ts : null, digest: typeof value?.digest === 'string' ? value.digest : null }
  } catch {
    return { ts: null, digest: null }
  }
}

/** O que o socket precisa (o `WebSocket` do navegador, ou um falso nos testes). */
export interface SocketLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export interface LinkOptions {
  url: string
  storage: Storage
  openSocket(url: string): SocketLike
  /** Para os testes: o relógio das esperas. */
  setTimeout?: typeof setTimeout
  clearTimeout?: typeof clearTimeout
}

/** A ligação com o PC: uma conexão, as chamadas pendentes e os avisos. */
export class LanLink {
  state: LinkState = 'conectando'
  private socket: SocketLike | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private attempts = 0
  private sync: Sync
  private readonly stateListeners = new Set<() => void>()
  private readonly dayListeners = new Set<(today: string) => void>()
  private readonly dataListeners = new Set<(tables: string[] | null) => void>()
  private readonly options: LinkOptions
  private retryTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: LinkOptions) {
    this.options = options
    this.sync = readSync(options.storage)
  }

  private clear(timer: ReturnType<typeof setTimeout>): void {
    ;(this.options.clearTimeout ?? clearTimeout)(timer)
  }

  private get token(): string | null {
    try {
      return this.options.storage.getItem(TOKEN_KEY)
    } catch {
      return null
    }
  }

  private setState(state: LinkState): void {
    if (this.state === state) return
    this.state = state
    this.stateListeners.forEach((l) => l())
  }

  private saveSync(ts: number | null, digest: string | null): void {
    this.sync = { ts, digest }
    try {
      this.options.storage.setItem(SYNC_KEY, JSON.stringify(this.sync))
    } catch {
      // Sem armazenamento: na próxima conexão relê tudo.
    }
  }

  private emitData(tables: string[] | null): void {
    this.dataListeners.forEach((l) => l(tables))
  }

  connect(): void {
    if (!this.token) {
      this.setState('sem-token')
      return
    }
    this.setState(this.attempts === 0 ? 'conectando' : 'sem-conexao')
    const socket = this.options.openSocket(this.options.url)
    this.socket = socket
    socket.onopen = () => {
      socket.send(JSON.stringify({ type: 'hello', token: this.token, lastTs: this.sync.ts, digest: this.sync.digest }))
    }
    socket.onmessage = (event) => this.receive(String(event.data))
    socket.onclose = () => this.closed(socket)
    socket.onerror = () => {}
  }

  private receive(text: string): void {
    let message: Record<string, unknown>
    try {
      message = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
    switch (message.type) {
      case 'welcome': {
        this.attempts = 0
        const tables = message.tables as string[] | null
        this.saveSync(message.ts as number, (message.digest as string | null) ?? null)
        this.setState('conectado')
        if (tables === null || tables.length > 0) this.emitData(tables)
        for (const call of this.pending.values()) this.send(call)
        break
      }
      case 'reply': {
        const call = this.pending.get(message.id as number)
        if (!call) return
        this.pending.delete(call.message.id)
        this.clear(call.timer)
        if (message.ok) call.resolve(message.value)
        else call.reject(new Error(String(message.error)))
        break
      }
      case 'changed': {
        const tables = (message.tables as string[] | null) ?? null
        this.saveSync(message.ts as number, (message.digest as string | null) ?? null)
        this.emitData(tables)
        break
      }
      case 'digest': {
        const digest = (message.digest as string | null) ?? null
        if (digest !== this.sync.digest) {
          // Perdeu algum aviso: relê tudo e passa a valer o digest de agora.
          this.saveSync(this.sync.ts, digest)
          this.emitData(null)
        }
        break
      }
      case 'day-changed':
        this.dayListeners.forEach((l) => l(String(message.date)))
        break
      case 'refused':
        this.setState('recusado')
        this.failAll(REFUSED_ERROR)
        if (message.reason === 'token') {
          try {
            this.options.storage.removeItem(TOKEN_KEY)
          } catch {
            // nada a fazer
          }
        }
        break
    }
  }

  private closed(socket: SocketLike): void {
    if (this.socket !== socket) return
    this.socket = null
    // Uma chamada já enviada pode ou não ter rodado no PC: falha com o aviso (a tela relê ao reconectar).
    for (const call of [...this.pending.values()]) {
      if (call.sent) {
        this.pending.delete(call.message.id)
        this.clear(call.timer)
        call.reject(new Error(OFFLINE_ERROR))
      }
    }
    if (this.state === 'recusado' || this.state === 'sem-token') return
    this.setState('sem-conexao')
    const wait = RETRY_MS[Math.min(this.attempts, RETRY_MS.length - 1)]
    this.attempts++
    const schedule = this.options.setTimeout ?? setTimeout
    this.retryTimer = schedule(() => {
      this.retryTimer = null
      this.connect()
    }, wait)
  }

  private failAll(error: string): void {
    for (const call of this.pending.values()) {
      this.clear(call.timer)
      call.reject(new Error(error))
    }
    this.pending.clear()
  }

  private send(call: Pending): void {
    if (this.state !== 'conectado' || !this.socket) return
    call.sent = true
    this.socket.send(JSON.stringify(call.message))
  }

  call<T>(channel: string, args: unknown[]): Promise<T> {
    if (this.state === 'recusado' || this.state === 'sem-token') return Promise.reject(new Error(REFUSED_ERROR))
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++
      const schedule = this.options.setTimeout ?? setTimeout
      const timer = schedule(() => {
        this.pending.delete(id)
        reject(new Error(OFFLINE_ERROR))
      }, CALL_TIMEOUT_MS)
      const call: Pending = {
        message: { type: 'call', id, channel, args },
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        sent: false
      }
      this.pending.set(id, call)
      this.send(call)
    })
  }

  /** Confere o digest com o PC (a resposta decide se a tela relê). */
  check(): void {
    if (this.state === 'conectado' && this.socket) this.socket.send(JSON.stringify({ type: 'check' }))
    else if (this.state === 'sem-conexao' && this.retryTimer === null && !this.socket) this.connect()
  }

  subscribe(listener: () => void): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  readonly events: Events = {
    onDayChange: (listener) => {
      this.dayListeners.add(listener)
      return () => this.dayListeners.delete(listener)
    },
    onDataChange: (listener) => {
      this.dataListeners.add(listener)
      return () => this.dataListeners.delete(listener)
    }
  }
}

/** Monta a `GraoApi` sobre a ligação (os canais com o prefixo `grao:`, como no Tauri). */
export function lanApi(link: LanLink): GraoApi {
  return buildApi(<T>(channel: string, ...args: unknown[]) => {
    let end = args.length
    while (end > 0 && args[end - 1] === undefined) end--
    return link.call<T>(`grao:${channel}`, args.slice(0, end))
  }, link.events)
}

/** Liga a ponte do celular nesta página. */
export function installLan(target: Window): LanLink {
  const token = tokenFromHash(target.location.hash)
  if (token) {
    try {
      target.localStorage.setItem(TOKEN_KEY, token)
    } catch {
      // Sem armazenamento: o token vale só nesta aba.
    }
    target.history.replaceState(null, '', target.location.pathname + target.location.search)
  }
  const link = new LanLink({
    url: `ws://${target.location.host}/ws`,
    storage: target.localStorage,
    openSocket: (url) => new WebSocket(url) as unknown as SocketLike
  })
  target.grao = lanApi(link)
  target.graoLan = link
  link.connect()
  target.setInterval(() => link.check(), CHECK_EVERY_MS)
  target.document.addEventListener('visibilitychange', () => {
    if (target.document.visibilityState === 'visible') link.check()
  })
  return link
}

if (!('__TAURI_INTERNALS__' in window) && isLanPage(document)) installLan(window)
