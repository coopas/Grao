import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { buildHandlers } from '../../src/main/ipc'
import { cardFlows, createCard, ensureInvoice } from '../../src/main/repo/cards'
import { createRecurrence, generateDue } from '../../src/main/repo/recurrences'
import { createAccount, updateAccount } from '../../src/main/repo/accounts'
import { invoiceMonthFor } from '../../src/core/cycle'
import { addDays } from '../../src/shared/dates'
import { makeEnv } from './repo/fixtures'

let env: ReturnType<typeof makeEnv>
let h: ReturnType<typeof buildHandlers>
const call = async (ch: string, ...a: unknown[]): Promise<any> => h[ch](...a)
const timings: Record<string, number> = {}

beforeAll(() => {
  env = makeEnv()
  const { db, conta, cartao, mercado } = env
  const outro = createCard(db, { name: 'Inter', limitCents: 800_000, closingDay: 28, dueDay: 5, payAccountId: conta.id, artKey: null })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // 24 meses até 15/12/2026, numa transação só.
  db.transaction(() => {
    const start = '2024-12-16'
    for (let i = 0; i < 6_000; i++) {
      const date = addDays(start, i % 730)
      db.run(
        `INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
         VALUES ('despesa', ?, ?, ?, ?, ?, 'Compra', '')`,
        i % 50 === 0 ? 'pendente' : 'pago', date, 1_000 + (i % 97), conta.id, mercado.id
      )
    }
    for (let i = 0; i < 4_000; i++) {
      const card = i % 2 === 0 ? cartao : outro
      const date = addDays(start, (i * 7) % 730)
      const inv = ensureInvoice(db, card.id, invoiceMonthFor(date, card.closingDay, []))
      db.run(
        `INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, category_id, description, notes)
         VALUES ('despesa', 'pago', ?, ?, ?, ?, ?, 'Cartão', '')`,
        date, 500 + (i % 53), card.id, inv.id, mercado.id
      )
    }
  })
  createRecurrence(db, {
    kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: mercado.id, description: 'Aluguel',
    notes: '', unit: 'mes', every: 1, startDate: '2026-01-05', endDate: null, auto: false, amountCents: 150_000
  }, '2026-12-15')
  // Uma bloqueada (conta arquivada) e uma quebrada (cursor estragado): a leitura continua barata com elas.
  const velha = createAccount(db, { name: 'Velha', type: 'corrente', initialBalanceCents: 0 })
  createRecurrence(db, {
    kind: 'despesa', accountId: velha.id, cardId: null, destAccountId: null, categoryId: mercado.id, description: 'Bloqueada',
    notes: '', unit: 'dia', every: 1, startDate: '2026-12-01', endDate: null, auto: true, amountCents: 100
  }, '2026-12-15')
  updateAccount(db, velha.id, { archived: true })
  const quebrada = createRecurrence(db, {
    kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: mercado.id, description: 'Quebrada',
    notes: '', unit: 'semana', every: 1, startDate: '2026-12-01', endDate: null, auto: true, amountCents: 100
  }, '2026-12-15')
  db.exec('PRAGMA ignore_check_constraints = ON')
  db.run("UPDATE recurrences SET generated_through = 'zzz' WHERE id = ?", quebrada.id)
  db.exec('PRAGMA ignore_check_constraints = OFF')
  h = buildHandlers(() => db, () => new Date(2026, 11, 15, 12))
})
afterAll(() => {
  console.info('perf-cards (ms):', JSON.stringify(timings))
  env.db.close()
  vi.restoreAllMocks()
})

test('6.000 lançamentos em conta e 4.000 em dois cartões: painel, cartões e calendário rápidos', async () => {
  await call('grao:dashboard.get', 'mes', '2026-12-15') // aquece (prepara as consultas)
  const t0 = performance.now(); const d = await call('grao:dashboard.get', 'mes', '2026-12-15'); const dash = performance.now() - t0
  const t1 = performance.now(); const cards = await call('grao:cards.list'); const list = performance.now() - t1
  const t2 = performance.now(); const items = await call('grao:calendar.get', '2026-11-29', '2027-01-09'); const cal = performance.now() - t2
  Object.assign(timings, { dashboard: Math.round(dash), cards: Math.round(list), calendar: Math.round(cal) })
  expect(d.cardsOwedCents).toBeGreaterThan(0)
  expect(cards).toHaveLength(2)
  expect(items.length).toBeGreaterThan(0)
  expect(dash).toBeLessThan(1500); expect(list).toBeLessThan(300); expect(cal).toBeLessThan(300)
  expect(cardFlows(env.db, '2026-12-15').length).toBeLessThanOrEqual(2 * 26 * 2)
})

test('a geração de cada leitura, já em dia, faz poucas consultas mesmo com recorrências bloqueadas e quebradas', () => {
  generateDue(env.db, '2026-12-16')
  const spies = (['get', 'all', 'run'] as const).map((m) => vi.spyOn(env.db, m))
  generateDue(env.db, '2026-12-16')
  const queries = spies.reduce((n, s) => n + s.mock.calls.length, 0)
  spies.forEach((s) => s.mockRestore())
  Object.assign(timings, { generationQueries: queries })
  expect(queries).toBeLessThanOrEqual(8) // número fixo: não cresce com as linhas nem com as passadas
})

test('mês com 10.000 lançamentos pagos: calendário com o total de cada dia dentro do mesmo limite', async () => {
  const { db, conta, mercado } = env
  db.transaction(() => {
    for (let i = 0; i < 10_000; i++) {
      db.run(
        `INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
         VALUES (?, 'pago', ?, ?, ?, ?, 'Mês cheio', '')`,
        i % 10 === 0 ? 'receita' : 'despesa', addDays('2026-11-01', i % 30), 100 + (i % 7), conta.id, i % 10 === 0 ? env.salarioId : mercado.id
      )
    }
  })
  await call('grao:calendar.get', '2026-11-01', '2026-11-30', { days: true }) // aquece
  const t0 = performance.now()
  const items = await call('grao:calendar.get', '2026-10-25', '2026-12-05', { days: true })
  const ms = performance.now() - t0
  Object.assign(timings, { calendarDays10k: Math.round(ms) })
  expect(items.filter((i: any) => i.type === 'dia').length).toBeLessThanOrEqual(42)
  expect(items.length).toBeLessThan(400) // um total por dia, não uma linha por lançamento
  expect(ms).toBeLessThan(300)
})
