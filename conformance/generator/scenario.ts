// Kit dos roteiros escritos à mão (scenarios/*.ts): um banco novo e migrado, só chamadas de canal, relógio
// por passo. O `buildHandlers` importado aqui é o embrulhado pelo record.setup.ts: cada chamada vira um passo.
import { expect } from 'vitest'
import { join } from 'node:path'
import { OUT, parseLocal, START, writeText } from './canon'
import { noteChange, pushStep } from './record'
import { setSqlClock, sqlClockOfStamp } from './clock'
import { openDb, type Db } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'
import { buildHandlers } from '../../src/main/ipc'
import { transactionsCsv } from '../../src/main/backup/csv'

// Os valores dos canais são objetos soltos nos roteiros (o que importa é o que fica gravado).
/* eslint-disable @typescript-eslint/no-explicit-any */
export type Any = any

export class Scenario {
  readonly db: Db
  /** Hora local do próximo passo, `AAAA-MM-DDTHH:MM:SS`. */
  clock = START
  private readonly h: Record<string, (...a: unknown[]) => unknown>

  constructor(readonly name: string) {
    this.db = openDb(':memory:')
    migrate(this.db)
    this.h = buildHandlers(() => this.db, () => parseLocal(this.clock))
  }

  /** Muda o relógio: `AAAA-MM-DD` (meio-dia) ou `AAAA-MM-DDTHH:MM:SS`. */
  at(when: string): this {
    this.clock = when.length === 10 ? `${when}T12:00:00` : when
    return this
  }

  /** Chama o canal (sem o prefixo `grao:`). Rejeição de canal simples volta como `{ threw }`. */
  call(channel: string, ...args: unknown[]): Any {
    const fn = this.h[`grao:${channel}`]
    if (!fn) throw new Error(`${this.name}: canal desconhecido ${channel}`)
    try {
      return fn(...args)
    } catch (e) {
      return { threw: (e as Error).message }
    }
  }

  /** Canal com envelope que tem de dar certo; devolve `value`. */
  ok(channel: string, ...args: unknown[]): Any {
    const r = this.call(channel, ...args)
    if (!r || r.ok !== true) throw new Error(`${this.name}: ${channel}(${JSON.stringify(args)}) → ${JSON.stringify(r)}`)
    return r.value
  }

  /** Canal com envelope que tem de recusar com estes códigos (sem códigos: `[]` confere que não vieram). */
  refused(codes: string[] | null, channel: string, ...args: unknown[]): Any {
    const r = this.call(channel, ...args)
    if (!r || r.ok !== false) throw new Error(`${this.name}: ${channel}(${JSON.stringify(args)}) devia recusar → ${JSON.stringify(r)}`)
    if (codes !== null) expect(r.codes ?? [], `${channel} ${JSON.stringify(args)}`).toEqual(codes)
    return r
  }

  /** Canal simples (sem envelope) que tem de responder. */
  read(channel: string, ...args: unknown[]): Any {
    const r = this.call(channel, ...args)
    if (r && typeof r === 'object' && 'threw' in r && Object.keys(r).length === 1) {
      throw new Error(`${this.name}: ${channel}(${JSON.stringify(args)}) rejeitou: ${r.threw}`)
    }
    return r
  }

  /** Canal simples que tem de rejeitar; devolve a mensagem. */
  rejects(channel: string, ...args: unknown[]): string {
    const r = this.call(channel, ...args)
    if (!(r && typeof r === 'object' && 'threw' in r)) throw new Error(`${this.name}: ${channel}(${JSON.stringify(args)}) devia rejeitar`)
    return r.threw
  }

  /** Muda o banco por fora dos canais (cursor estragado, linha gravada por uma versão antiga). */
  sql(sql: string): void {
    pushStep({ op: 'sql', sql, now: this.clock })
    setSqlClock(sqlClockOfStamp(this.clock))
    try {
      this.db.exec(sql)
    } finally {
      setSqlClock(null)
    }
    noteChange(this.db)
  }

  /** Planilha dos lançamentos agora, gravada em conformance/files/csv/<file>. */
  csv(file: string): void {
    writeText(join(OUT, 'files', 'csv', file), Buffer.from(transactionsCsv(this.db), 'utf8'))
    pushStep({ op: 'csv', file })
  }

  /** Id de uma categoria do banco novo pelo nome (e tipo). */
  cat(name: string, kind: 'despesa' | 'receita' = 'despesa'): number {
    const list = this.read('categories.list') as { id: number; name: string; kind: string }[]
    const c = list.find((x) => x.name === name && x.kind === kind)
    if (!c) throw new Error(`${this.name}: categoria ${name}`)
    return c.id
  }

  close(): void {
    this.db.close()
  }
}

export type ScenarioRun = (s: Scenario) => void

/** Lançamento em conta (despesa paga em `accountId`, salvo o que vier em `over`). */
export const tx = (accountId: number, categoryId: number | null, over: Record<string, unknown> = {}) => ({
  kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1_000, accountId, cardId: null, destAccountId: null,
  categoryId, description: 'Lançamento', notes: '', tags: [], ...over
})

/** Compra no cartão. */
export const buy = (cardId: number, categoryId: number, over: Record<string, unknown> = {}) => ({
  kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1_000, accountId: null, cardId, destAccountId: null,
  categoryId, description: 'Compra', notes: '', tags: [], ...over
})

/** Conta fixa mensal em conta (automática). */
export const bill = (accountId: number | null, categoryId: number | null, over: Record<string, unknown> = {}) => ({
  kind: 'despesa', accountId, cardId: null, destAccountId: null, categoryId, description: 'Conta fixa', notes: '',
  unit: 'mes', every: 1, startDate: '2026-12-05', endDate: null, auto: true, amountCents: 10_000, ...over
})
