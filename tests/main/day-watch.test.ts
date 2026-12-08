import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startDayWatch } from '../../src/main/day-watch'
import { createDataHost, type DataHost } from '../../src/main/data-host'
import { createAccount } from '../../src/main/repo/accounts'
import { listCategories } from '../../src/main/repo/categories'
import { createRecurrence } from '../../src/main/repo/recurrences'
import { allTransactions } from '../../src/main/repo/transactions'

describe('virada do dia', () => {
  afterEach(() => vi.useRealTimers())

  test('avisa uma vez na virada do dia e de novo se o relógio pular', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 7, 23, 59, 30))
    const seen: string[] = []; const stop = startDayWatch((d) => seen.push(d))
    vi.advanceTimersByTime(31_000); expect(seen).toEqual(['2026-12-08'])
    vi.setSystemTime(new Date(2026, 11, 10, 9)); vi.advanceTimersByTime(60 * 60 * 1000); expect(seen).toEqual(['2026-12-08', '2026-12-10'])
    stop()
  })

  test('relógio injetado: confere de hora em hora, nunca repete o mesmo dia e para quando pedido', () => {
    vi.useFakeTimers()
    let clock = new Date(2026, 11, 7, 10)
    const seen: string[] = []
    const stop = startDayWatch((d) => seen.push(d), () => clock)
    vi.advanceTimersByTime(5 * 60 * 60 * 1000)
    expect(seen).toEqual([]) // mesmo dia: nada
    clock = new Date(2026, 11, 9, 8) // computador dormiu, o relógio andou
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(seen).toEqual(['2026-12-09'])
    vi.advanceTimersByTime(3 * 60 * 60 * 1000)
    expect(seen).toEqual(['2026-12-09'])
    clock = new Date(2026, 11, 10, 8)
    stop()
    vi.advanceTimersByTime(2 * 60 * 60 * 1000)
    expect(seen).toEqual(['2026-12-09'])
    expect(vi.getTimerCount()).toBe(0)
  })

  test('conferir na hora (ao acordar o computador) avisa sem esperar o relógio', () => {
    vi.useFakeTimers()
    let clock = new Date(2026, 11, 7, 10)
    const seen: string[] = []
    const watch = startDayWatch((d) => seen.push(d), () => clock)
    clock = new Date(2026, 11, 8, 7)
    watch.check()
    watch.check()
    expect(seen).toEqual(['2026-12-08'])
    watch()
  })

  test('uma falha de quem é avisado não para o relógio', () => {
    vi.useFakeTimers()
    let clock = new Date(2026, 11, 7, 10)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const seen: string[] = []
    const stop = startDayWatch((d) => { seen.push(d); throw new Error('falhou') }, () => clock)
    clock = new Date(2026, 11, 8, 7)
    vi.advanceTimersByTime(60 * 60 * 1000)
    clock = new Date(2026, 11, 9, 7)
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(seen).toEqual(['2026-12-08', '2026-12-09'])
    expect(error).toHaveBeenCalled()
    stop()
  })

  test('o relógio não segura o processo vivo', () => {
    const unref = vi.fn()
    const real = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => {
      const t = real(fn, ms)
      const original = t.unref.bind(t)
      t.unref = () => { unref(); return original() }
      return t
    }) as unknown as typeof setTimeout)
    const stop = startDayWatch(() => {})
    expect(unref).toHaveBeenCalled()
    stop()
  })
})

describe('DataHost.generate', () => {
  let dir: string
  let host: DataHost
  let clock: Date
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'grao-dia-'))
    clock = new Date(2026, 11, 7, 10)
    host = createDataHost(dir, () => clock)
    host.start()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    host.close()
    rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  test('gera as cobranças do dia novo; nada com o banco fechado ou trocando', () => {
    const db = host.db()
    const conta = createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
    const cat = listCategories(db).find((c) => c.name === 'Mercado')!
    createRecurrence(db, {
      kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: cat.id, description: 'Feira', notes: '',
      unit: 'dia', every: 1, startDate: '2026-12-08', endDate: null, auto: true, amountCents: 100
    }, '2026-12-07')
    expect(host.generate()).toBe(0)
    clock = new Date(2026, 11, 8, 0, 0, 1)
    expect(host.generate()).toBe(1)
    expect(host.generate()).toBe(0)
    clock = new Date(2026, 11, 9, 0, 0, 1)
    let during = -1
    host.swap(() => { during = host.generate() }) // a reabertura gera o dia 9 (startup)
    expect(during).toBe(0)
    expect(host.generate()).toBe(0)
    expect(allTransactions(host.db()).map((t) => t.date)).toEqual(['2026-12-09', '2026-12-08'])
    host.close()
    expect(host.generate()).toBe(0)
  })
})
