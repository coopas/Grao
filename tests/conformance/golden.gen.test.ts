// Vetores dourados das regras puras: as varreduras determinísticas (gerador linear congruente, semente 20261208)
// somadas aos vetores gravados de tests/core e tests/shared (record.setup.ts). As funções importadas aqui são
// as embrulhadas: cada chamada de fora vira um vetor. Também grava conformance/golden/messages.json.
import { describe, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { OUT, ROOT, writeJson } from './canon'
import { encode, pushVector } from './record'
import * as balances from '../../src/core/balances'
import * as cards from '../../src/core/cards'
import * as cycle from '../../src/core/cycle'
import * as installments from '../../src/core/installments'
import * as recurrence from '../../src/core/recurrence'
import * as summary from '../../src/core/summary'
import * as dates from '../../src/shared/dates'
import * as validate from '../../src/shared/validate'
import * as backup from '../../src/shared/backup'
import { GENERIC_ERROR } from '../../src/shared/limits'
import { MAX_CENTS } from '../../src/shared/money'
import { ATTENTION_REASON } from '../../src/main/repo/recurrences'
import { MaintenanceError, UNEXPECTED_DETAIL } from '../../src/main/data-host'
import { DETAIL } from '../../src/main/startup'
import { NOT_GRAO_SHAPE } from '../../src/main/backup/import'
import type { Account, Card, Category, Invoice, InvoiceCredit, InvoiceSums, RecurrenceView, Transaction } from '../../src/shared/types'

/** Gerador linear congruente (o mesmo de tests/main/ipc-cards.test.ts), semente fixa. */
function lcg(seed = 20261208) {
  let s = seed
  const next = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]
  return { next, int, pick }
}
const pad = (n: number, w = 2) => String(n).padStart(w, '0')
const months24 = Array.from({ length: 24 }, (_, i) => cycle.addMonthsToKey('2026-11', i)) // nov/2026 a out/2028: fevereiros e viradas de ano

describe('mensagens fixas', () => {
  test('messages.json', () => {
    const source = readFileSync(join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8')
    const block = /const CODE_TEXT: Record<string, string> = (\{[\s\S]*?\n\})/.exec(source)![1]
    const CODE_TEXT = new Function(`return ${block}`)() as Record<string, string>
    writeJson(join(OUT, 'golden', 'messages.json'), {
      CODE_TEXT, REFUSAL_TEXT: backup.REFUSAL_TEXT, DETAIL, COPY_KIND_TEXT: backup.COPY_KIND_TEXT, GENERIC_ERROR, ATTENTION_REASON, UNEXPECTED_DETAIL,
      NOT_GRAO_SHAPE, MaintenanceError: new MaintenanceError().message
    })
  })
})

describe('texto (como o JavaScript vê)', () => {
  test('lower, trim e length', () => {
    const emojis = Array.from({ length: 60 }, (_, i) => String.fromCodePoint(0x1f600 + i))
    const samples = ['ÁGUA', 'İ', 'ΣΑΣ', 'ẞ', ' \ufeffx\u00a0', '\u0085x', '😀', 'Ímã', 'Mês', 'ÇÃO', '\t x \n', '\u2028a\u3000', '', ...emojis,
      emojis.join(''), `${emojis[0]}${emojis[1]} Açaí`,
      // Cada espaço do `trim()` do JS (WhiteSpace e LineTerminator) e os que ele NÃO tira (U+0085, U+180E, U+200B, U+001C a U+001F).
      '\u00a0x\u00a0', '\u1680x\u2000', '\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200ax', '\u2028x\u2029', '\u202fx\u205f',
      '\u000bx\u000c', '\r\nx\r\n', '\u0085', '\ufeff', '\u180ex\u180e', '\u200bx\u200b', '\u001cx\u001f',
      // Minúsculas: sigma final e no meio, letras com forma de título, de compatibilidade e fora do plano básico.
      '\u03a3', '\u0391\u03a3', '\u0391\u03a3.', '\u0391\u03a3\u0391', '\u0391 \u03a3', "\u0391'\u03a3", '\u0391\u03a3\u0301', 'ΟΔΟΣ ΣΟΦΙΑΣ',
      '\u01c5', '\u01c4', '\u216b', '\u24b6', '\u{10400}', 'I', 'İSTANBUL', '\u2126', '\u212a', '\u212b', 'E\u0301', 'ÀÉÎÕÜ']
    for (const s of samples) {
      pushVector({ fn: 'text.lower', args: [s], result: s.toLocaleLowerCase('pt-BR') })
      pushVector({ fn: 'text.trim', args: [s], result: s.trim() })
      pushVector({ fn: 'text.length', args: [s], result: s.length })
    }
  })
})

describe('datas', () => {
  const r = lcg()
  const special = [
    '2028-02-29', '1900-01-01', '2999-12-31', '0004-02-29', '0099-12-31', '0050-01-01', '0001-01-31', '1900-02-28', '2000-02-29', '2024-02-29',
    '2026-12-31', '2027-01-01', '2026-01-31', '2026-03-31', '2026-05-31', '2026-08-31', '2026-10-31', '2026-11-30', '2026-12-08', '2027-02-28',
    '2100-02-28', '1999-12-31', '2026-06-30', '2026-07-31'
  ]
  const random = Array.from({ length: 376 }, () => {
    const y = r.int(1900, 2100)
    const m = r.int(1, 12)
    return `${pad(y, 4)}-${pad(m)}-${pad(r.int(1, 28 + (m === 2 ? 1 : 3)))}`
  })
  const all = [...special, ...random] // 400 datas
  const invalid = ['0000-02-29', '2026-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '2026-12-32', '2026-1-01', '26-12-01', '2026/12/01', 'lixo', '',
    ' 2026-12-01', '2026-12-01 ', '２０２６-12-01', '2026-12-01T00:00:00', '+2026-12-01', '9999-12-31', '1899-12-31', '3000-01-01']
  test('isISODate, isTxDate, monthKey e periodRange', () => {
    for (const d of [...all, ...invalid]) {
      dates.isISODate(d)
      dates.isTxDate(d)
    }
    for (const d of all) {
      dates.monthKey(d)
      for (const k of ['dia', 'semana', 'mes'] as const) dates.periodRange(k, d)
    }
  })
  test('addMonths e addDays (n de −40 a 40)', () => {
    // As datas especiais com todo n de −40 a 40; as sorteadas, com uma amostra de n.
    const full = special.slice(0, 12)
    const sparse = [-40, -12, -1, 0, 1, 12, 40]
    for (const d of all) {
      const ns = full.includes(d) ? Array.from({ length: 81 }, (_, i) => i - 40) : sparse
      for (const n of ns) {
        dates.addMonths(d, n)
        dates.addDays(d, n)
      }
    }
    for (const d of ['2026-12-08', '2028-02-29']) for (const n of [-36_500, -366, -365, 365, 366, 36_500, 1_200, -1_200]) {
      dates.addDays(d, n)
      dates.addMonths(d, n)
    }
  })
  test('texto fora do formato (os pedaços saem de Number(slice), e NaN se espalha)', () => {
    const odd = ['', 'lixo', '2026-02-30', '2026-13-01', '2026-00-00', '0000-00-00', ' 2026-12-01', '2026-1-01', '+202-12-01', '0x1F-12-01',
      '1e3 -12-01', '2026-12-1x', '２０２６-12-01', '2026-12-08T10:00']
    for (const d of odd) {
      for (const n of [-1, 0, 1, 31]) {
        dates.addDays(d, n)
        dates.addMonths(d, n)
      }
      for (const k of ['dia', 'semana', 'mes'] as const) dates.periodRange(k, d)
      dates.monthKey(d)
    }
  })
})

describe('datas com ano de cinco dígitos', () => {
  test("'10000-01-01' e vizinhos", () => {
    for (const d of ['10000-01-01', '9999-12-31', '10000-02-29', '99999-12-31']) {
      dates.isISODate(d)
      dates.isTxDate(d)
      dates.monthKey(d)
    }
    for (const n of [-1, 0, 1, 12]) {
      dates.addDays('9999-12-31', n)
      dates.addMonths('9999-12-31', n)
    }
    for (const k of ['dia', 'semana', 'mes'] as const) dates.periodRange(k, '9999-12-31')
  })
})

describe('ciclo da fatura', () => {
  const DUE = [1, 5, 10, 15, 20, 28, 29, 30, 31]
  test('closingDate, dueDate, invoiceMonthByRule, addMonthsToKey e dayInMonth', () => {
    for (const m of months24) {
      for (const n of [-25, -13, -12, -1, 0, 1, 12, 13, 25]) cycle.addMonthsToKey(m, n)
      for (const day of [1, 28, 29, 30, 31]) cycle.dayInMonth(m, day)
      for (let c = 1; c <= 31; c++) {
        cycle.closingDate(m, c)
        for (const d of DUE) cycle.dueDate(m, { closingDay: c, dueDay: d })
        const last = Number(cycle.dayInMonth(m, 31).slice(8))
        for (const day of new Set([c - 1, c, c + 1, last].filter((x) => x >= 1 && x <= last))) cycle.invoiceMonthByRule(`${m}-${pad(day)}`, c)
      }
    }
    for (const m of ['0004-02', '0099-12', '1900-02', '2999-12']) for (const c of [28, 29, 31]) {
      cycle.closingDate(m, c)
      cycle.dueDate(m, { closingDay: c, dueDay: 30 })
    }
  })
  test('invoiceMonthFor, invoiceChoices e cycleRange com fatura guardada de fechamento diferente', () => {
    for (const closingDay of [10, 31]) {
      const plain: Invoice[] = []
      // Guardadas quando o fechamento era outro: dezembro fecha antes, janeiro depois, fevereiro no dia 28.
      const shifted = [
        { closeMonth: '2026-12', closingDate: '2026-12-05' }, { closeMonth: '2027-01', closingDate: '2027-01-20' },
        { closeMonth: '2027-02', closingDate: '2027-02-28' }
      ]
      for (const stored of [plain, shifted]) {
        for (const date of ['2026-11-30', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-10', '2026-12-31', '2027-01-01', '2027-01-10', '2027-01-19',
          '2027-01-20', '2027-01-21', '2027-01-31', '2027-02-27', '2027-02-28', '2027-03-01', '2027-03-31']) {
          cycle.invoiceMonthFor(date, closingDay, stored)
          cycle.invoiceChoices(date, closingDay, stored)
        }
        for (const m of ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03']) cycle.cycleRange(m, closingDay, stored)
      }
    }
  })
})

describe('parcelas', () => {
  test('splitInstallments e planInstallments', () => {
    for (const total of [1, 2, 99, 100, 1_000, 9_999, 100_001, MAX_CENTS]) for (let n = 1; n <= 24; n++) installments.splitInstallments(total, n)
    for (const n of [0, 25, 1.5, -1]) installments.splitInstallments(100, n)
    // Totais zero e negativos (a validação barra antes; a regra pura diz o que faria).
    for (const total of [0, -1, -100, -10_001]) for (const n of [1, 2, 3, 24]) installments.splitInstallments(total, n)
    for (const date of ['2027-01-31', '2028-02-29', '2026-11-30', '2026-12-31']) {
      for (const count of [2, 3, 7, 24]) {
        installments.planInstallments({ date, totalCents: 10_000, count, firstMonth: date.slice(0, 7) })
        installments.planInstallments({ date, totalCents: count + 1, count, firstMonth: cycle.addMonthsToKey(date.slice(0, 7), 1) })
      }
    }
  })
})

describe('faturas (300 casos sorteados)', () => {
  test('invoiceViews, cardPosition, previewPayment, isDue, invoiceState e cardsOwed', () => {
    const r = lcg(20261208)
    for (let k = 0; k < 300; k++) {
      const closingDay = r.pick([1, 5, 10, 28, 30, 31])
      const card: Card = { id: 1, name: 'Cartão', limitCents: r.pick([0, 50_000]), closingDay, dueDay: r.pick([5, 10, 20]), payAccountId: null, artKey: null, archived: false }
      const first = cycle.addMonthsToKey('2026-09', r.int(0, 4))
      const count = r.int(1, 6)
      const invoices: Invoice[] = Array.from({ length: count }, (_, i) => {
        const m = cycle.addMonthsToKey(first, i)
        return { id: 10 + i, cardId: 1, closeMonth: m, closingDate: cycle.closingDate(m, closingDay), dueDate: cycle.dueDate(m, card) }
      })
      const today = dates.addDays(invoices[0].closingDate, r.int(-20, 30 * count))
      const day = () => dates.addDays(today, r.pick([-25, -10, -3, -1, 0, 0, 1, 4, 15]))
      // Lançamentos de cada fatura; as somas e a lista de abatimentos saem deles, como as consultas do repositório fazem.
      const moves: { invoiceId: number; kind: 'compra' | 'estorno' | 'pagamento'; date: string; cents: number; id: number }[] = []
      let id = 100
      for (const inv of invoices) {
        for (let j = r.int(0, 3); j > 0; j--) moves.push({ invoiceId: inv.id, kind: 'compra', date: day(), cents: r.pick([1, 500, 1_000, 2_500, 10_000]), id: id++ })
        for (let j = r.int(0, 2); j > 0; j--) {
          moves.push({ invoiceId: inv.id, kind: r.next() < 0.4 ? 'estorno' : 'pagamento', date: day(), cents: r.pick([300, 1_000, 2_500, 20_000]), id: id++ })
        }
      }
      const sums: InvoiceSums[] = invoices.filter((inv) => moves.some((m) => m.invoiceId === inv.id)).map((inv) => {
        const own = moves.filter((m) => m.invoiceId === inv.id)
        const sum = (f: (m: (typeof moves)[number]) => boolean) => own.filter(f).reduce((n, m) => n + m.cents, 0)
        return {
          invoiceId: inv.id, purchasesCents: sum((m) => m.kind === 'compra'), laterPurchasesCents: sum((m) => m.kind === 'compra' && m.date > today),
          creditsCents: sum((m) => m.kind === 'estorno' && m.date <= today), paymentsCents: sum((m) => m.kind === 'pagamento' && m.date <= today),
          laterCreditsCents: sum((m) => m.kind !== 'compra' && m.date > today)
        }
      })
      const credits: InvoiceCredit[] = moves.filter((m) => m.kind !== 'compra' && m.date <= today)
        .map((m) => ({ id: m.id, invoiceId: m.invoiceId, kind: m.kind as 'estorno' | 'pagamento', date: m.date, cents: m.cents }))
        .sort((a, b) => invoices.findIndex((i) => i.id === a.invoiceId) - invoices.findIndex((i) => i.id === b.invoiceId) || (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
      const flows = invoices.flatMap((inv) => {
        const own = moves.filter((m) => m.invoiceId === inv.id)
        return [true, false].flatMap((upTo) => [true, false].map((buy) => ({
          cardId: 1, closeMonth: inv.closeMonth, upToAsOf: upTo,
          cents: own.filter((m) => (m.kind === 'compra') === buy && (m.date <= today) === upTo).reduce((n, m) => n + (buy ? m.cents : -m.cents), 0),
          any: own.some((m) => (m.kind === 'compra') === buy && (m.date <= today) === upTo)
        })))
      }).filter((f) => f.any).map(({ any: _any, ...f }) => f)
      const views = cards.invoiceViews(invoices, sums, today, credits)
      if (k % 10 === 0) cards.invoiceViews(invoices, sums, today)
      // Metade dos casos confere a posição do cartão; a outra, a prévia do pagamento.
      if (k % 2 === 0) cards.cardPosition(card, invoices, flows, today)
      else cards.previewPayment(invoices, sums, today, credits, { invoiceId: r.pick(invoices).id, date: r.pick([today, dates.addDays(today, -r.int(0, 20))]), cents: r.pick([1, 1_000, 5_000, 50_000]) })
      if (k % 5 === 0) cards.previewPayment(invoices, sums, today, credits, { invoiceId: invoices[invoices.length - 1].id, date: dates.addDays(today, -40), cents: 2_500 })
      if (k < 20) {
        for (const v of views) {
          cards.isDue(v)
          cards.invoiceState(invoices.find((i) => i.id === v.id)!, v.remainingCents, today)
        }
        cards.cardsOwed([card, { ...card, id: 2, archived: true }], invoices, flows, today)
      }
    }
  })
})

describe('recorrência', () => {
  const UNITS = ['dia', 'semana', 'mes', 'ano'] as const
  const STARTS = ['2026-01-29', '2026-01-30', '2026-01-31', '2028-02-29']
  const occurrences = recurrence.occurrences
  test('occurrences, nextOccurrence, dueForGeneration e amountOn', () => {
    for (const unit of UNITS) for (const every of [1, 2, 3, 12, 99]) for (const startDate of STARTS) {
      for (const endDate of [null, '2028-12-31']) {
        const s = { unit, every, startDate, endDate }
        const span = unit === 'dia' || unit === 'semana' ? 50 : 1_200
        occurrences(s, startDate, dates.addDays(startDate, span))
        occurrences(s, '2028-01-15', dates.addDays('2028-01-15', span))
        for (const after of [dates.addDays(startDate, -1), startDate, '2026-03-01', '2028-02-28', '2028-12-31']) recurrence.nextOccurrence(s, after)
      }
      const s = { unit, every, startDate, endDate: null }
      for (const [cursor, today] of [[null, '2026-02-15'], [dates.addDays(startDate, -1), '2026-04-01'], ['2026-05-01', '2026-03-31'],
        ['2028-03-01', '2028-03-31']] as const) {
        for (const [paused, blocked] of [[false, false], [true, false], [false, true]]) {
          recurrence.dueForGeneration({ schedule: s, generatedThrough: cursor, paused, blocked }, today)
        }
      }
    }
    // Agendas inválidas (o banco mexido) não geram nada.
    occurrences({ unit: 'mes', every: 0, startDate: '2026-01-01', endDate: null }, '2026-01-01', '2026-12-31')
    occurrences({ unit: 'mes', every: 1, startDate: '2026-02-30', endDate: null }, '2026-01-01', '2026-12-31')
    occurrences({ unit: 'mes', every: 1, startDate: '2026-03-01', endDate: '2026-02-01' }, '2026-01-01', '2026-12-31')
    const steps = [{ fromDate: '2026-03-01', amountCents: 300 }, { fromDate: '2026-01-01', amountCents: 100 }, { fromDate: '2026-03-01', amountCents: 350 }]
    for (const d of ['2025-12-31', '2026-01-01', '2026-02-28', '2026-03-01', '2027-01-01']) {
      recurrence.amountOn(steps, d)
      recurrence.amountOn(steps.slice(0, 1), d)
    }
    recurrence.monthlyTotal([
      { schedule: { unit: 'semana', every: 1, startDate: '2026-12-01', endDate: null }, amounts: [{ fromDate: '2026-12-01', amountCents: 1_000 }], active: true },
      { schedule: { unit: 'mes', every: 1, startDate: '2026-01-31', endDate: null }, amounts: steps, active: true },
      { schedule: { unit: 'dia', every: 3, startDate: '2026-12-01', endDate: '2026-12-20' }, amounts: [{ fromDate: '2026-12-01', amountCents: 7 }], active: false }
    ], '2027-02')
  })
})

describe('resumo', () => {
  const accounts: Account[] = [
    { id: 1, name: 'A', type: 'corrente', initialBalanceCents: 100_000, archived: false },
    { id: 2, name: 'B', type: 'poupanca', initialBalanceCents: 0, archived: false },
    { id: 3, name: 'C', type: 'dinheiro', initialBalanceCents: 50_000, archived: true }
  ]
  const cats: Category[] = [
    { id: 1, name: 'Moradia', kind: 'despesa', parentId: null, artKey: 'categorias/moradia', archived: false },
    { id: 2, name: 'Aluguel', kind: 'despesa', parentId: 1, artKey: null, archived: false },
    { id: 3, name: 'Mercado', kind: 'despesa', parentId: null, artKey: 'categorias/mercado', archived: false },
    { id: 4, name: 'Lazer', kind: 'despesa', parentId: null, artKey: null, archived: true },
    { id: 5, name: 'Salário', kind: 'receita', parentId: null, artKey: null, archived: false },
    { id: 6, name: 'Órfã', kind: 'despesa', parentId: 99, artKey: null, archived: false }
  ]
  let next = 1
  const t = (p: Partial<Transaction>): Transaction => ({
    id: next++, kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 1_000, accountId: 1, cardId: null, destAccountId: null, destCardId: null,
    invoiceId: null, invoiceMoved: false, installment: null, recurrence: null, categoryId: 3, description: '', notes: '', tags: [], ...p
  })
  const txs: Transaction[] = [
    t({ kind: 'receita', date: '2026-12-05', amountCents: 600_000, categoryId: 5 }),
    t({ date: '2026-12-02', amountCents: 30_000, categoryId: 2 }),
    t({ date: '2026-12-03', amountCents: 30_000, categoryId: 3 }), // empate de valor com Moradia
    t({ date: '2026-12-04', amountCents: 5_000, categoryId: 4 }),
    t({ date: '2026-12-04', amountCents: 700, categoryId: 99 }), // categoria ausente → "Sem categoria"
    t({ date: '2026-12-06', amountCents: 800, categoryId: 6 }), // mãe que não existe
    t({ kind: 'transferencia', date: '2026-12-06', amountCents: 20_000, categoryId: null, destAccountId: 2 }),
    t({ date: '2026-12-07', amountCents: 9_000, accountId: null, cardId: 1, invoiceId: 1 }),
    t({ kind: 'receita', date: '2026-12-08', amountCents: 2_000, accountId: null, cardId: 1, invoiceId: 1, categoryId: 4 }), // estorno: só abate
    t({ kind: 'receita', date: '2026-12-09', amountCents: 500, accountId: null, cardId: 1, invoiceId: 1, categoryId: 5 }), // estorno antigo
    t({ status: 'pendente', date: '2026-12-20', amountCents: 9_900, categoryId: 3 }),
    t({ status: 'pendente', date: '2026-11-10', amountCents: 1_200, categoryId: 3 }),
    t({ status: 'pendente', date: '2026-12-15', amountCents: 999, accountId: 3, categoryId: 3 }),
    t({ kind: 'receita', status: 'pendente', date: '2026-11-25', amountCents: 2_500, categoryId: 5 }),
    t({ kind: 'receita', status: 'pendente', date: '2026-12-28', amountCents: 1_500, categoryId: 5 }),
    t({ status: 'pendente', date: '2027-02-01', amountCents: 400, categoryId: 3 }),
    t({ date: '2026-12-10', amountCents: 5_000, categoryId: 3, recurrence: { id: 1, date: '2026-12-10' } }),
    t({ date: '2026-12-08', amountCents: 5_000, categoryId: 3, recurrence: { id: 1, date: '2027-01-10' } }) // paga antes do dia
  ]
  const view = (p: Partial<RecurrenceView>): RecurrenceView => ({
    id: 1, kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 3, description: 'Fixa', notes: '', unit: 'mes', every: 1,
    startDate: '2026-11-10', endDate: null, auto: false, paused: false, generatedThrough: '2026-12-10', amounts: [{ fromDate: '2026-11-10', amountCents: 5_000 }],
    state: 'ativa', pausedReason: null, currentAmountCents: 5_000, nextDate: '2027-02-10', ...p
  })
  const recs: RecurrenceView[] = [
    view({}),
    view({ id: 2, kind: 'receita', categoryId: 5, description: 'Freela', startDate: '2026-12-22', generatedThrough: '2026-12-08', amounts: [{ fromDate: '2026-12-22', amountCents: 40_000 }], auto: true }),
    view({ id: 3, accountId: null, cardId: 1, description: 'Cartão', unit: 'semana', startDate: '2026-12-01', generatedThrough: '2026-12-08', auto: true }),
    view({ id: 4, kind: 'transferencia', categoryId: null, destAccountId: 2, description: 'Guardar', startDate: '2026-12-15', generatedThrough: '2026-12-08' }),
    view({ id: 5, description: 'Pausada', paused: true, state: 'pausada', startDate: '2026-12-12', generatedThrough: '2026-12-08' }),
    view({ id: 6, description: 'Encerrada', state: 'encerrada', startDate: '2026-11-01', endDate: '2026-12-01', generatedThrough: '2026-12-01' })
  ]
  test('periodSummary, spendingByCategory, isRefund, takenOccurrences, pendingShown', () => {
    for (const ref of ['2026-12-08', '2026-11-15', '2026-12-31']) for (const kind of ['dia', 'semana', 'mes'] as const) {
      const range = dates.periodRange(kind, ref)
      summary.periodSummary(txs, range)
      summary.spendingByCategory(txs, cats, range)
    }
    summary.spendingByCategory(txs.filter((x) => x.kind === 'receita' && x.cardId !== null), cats, { from: '2026-12-01', to: '2026-12-31' }) // só estorno
    summary.spendingByCategory([], cats, { from: '2026-12-01', to: '2026-12-31' })
    for (const x of txs) {
      summary.isRefund(x)
      summary.pendingShown(x, new Set([3]))
      summary.pendingShown(x)
    }
    summary.takenOccurrences(txs)
    balances.totalBalance(accounts, txs, '2026-12-08')
    for (const a of accounts) for (const d of ['2026-11-30', '2026-12-08', '2026-12-31']) balances.accountBalance(a, txs, d)
  })
  test('forecast, agenda, monthFigures, monthToPay, calendarMonthTotals', () => {
    const taken = summary.takenOccurrences(txs)
    for (const [from, to] of [['2026-12-09', '2026-12-31'], ['2027-01-01', '2027-02-28'], ['2026-12-31', '2026-12-01']]) {
      summary.forecast(recs, taken, from, to)
      summary.forecast(recs, new Set(), from, to)
    }
    const invoices = cards.invoiceViews(
      [{ id: 1, cardId: 1, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20' },
        { id: 2, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' },
        { id: 3, cardId: 1, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' }],
      [{ invoiceId: 1, purchasesCents: 10_000, creditsCents: 0, paymentsCents: 4_000 }, { invoiceId: 2, purchasesCents: 9_000, creditsCents: 2_000, paymentsCents: 0 },
        { invoiceId: 3, purchasesCents: 3_000, creditsCents: 0, paymentsCents: 0, laterPurchasesCents: 1_000 }],
      '2026-12-08', []).map((v) => ({ ...v, cardName: 'Nubank' }))
    for (const today of ['2026-12-08', '2026-12-21', '2026-11-25']) {
      for (const [days, limit] of [[30, 6], [30, 3], [60, 100], [30, 0]]) {
        summary.agenda({ txs, recurrences: recs, invoices, today, days, limit, hiddenAccounts: new Set([3]) })
      }
      summary.agenda({ txs, recurrences: recs, invoices: [], today, days: 30, limit: 6 })
      summary.monthFigures({ txs, recurrences: recs, invoices, today, hiddenAccounts: new Set([3]) })
      summary.monthFigures({ txs, recurrences: recs, invoices, today })
      summary.monthToPay({ txs, recurrences: recs, invoices, today, hiddenAccounts: new Set([3]) })
    }
    summary.calendarMonthTotals([
      { type: 'lancamento', date: '2026-12-20', tx: txs[10], amountCents: 9_900 },
      { type: 'lancamento', date: '2026-12-28', tx: txs[14], amountCents: 1_500 },
      { type: 'previsto', date: '2026-12-22', recurrenceId: 2, kind: 'receita', description: 'Freela', amountCents: 40_000, accountId: 1, cardId: null, destAccountId: null, categoryId: 5, auto: true },
      { type: 'previsto', date: '2026-12-15', recurrenceId: 3, kind: 'despesa', description: 'Cartão', amountCents: 5_000, accountId: null, cardId: 1, destAccountId: null, categoryId: 3, auto: true },
      { type: 'fatura', date: '2026-12-20', cardId: 1, cardName: 'Nubank', invoiceId: 2, amountCents: 13_000, state: 'fechada' },
      { type: 'fatura', date: '2026-11-20', cardId: 1, cardName: 'Nubank', invoiceId: 1, amountCents: 0, state: 'paga' },
      { type: 'fechamento', date: '2026-12-10', cardId: 1, cardName: 'Nubank', invoiceId: 2, soFarCents: null, amountCents: 0 },
      { type: 'dia', date: '2026-12-05', spentCents: 0, receivedCents: 600_000, count: 1, amountCents: 0 }
    ], '2026-12')
  })
  test('takenOccurrences e calendarMonthTotals: mais casos', () => {
    // takenOccurrences: sem recorrência, pagas antes do dia, pendentes, de conta arquivada, transferências e no cartão.
    const link = (id: number, date: string) => ({ recurrence: { id, date } })
    const sets: Transaction[][] = [
      [], [t({})], [t(link(1, '2026-12-10'))], [t(link(1, '2026-12-10')), t(link(1, '2026-12-10'))],
      [t({ ...link(2, '2027-01-05'), status: 'pendente' })], [t({ ...link(3, '2026-12-01'), accountId: 3 })],
      [t({ ...link(4, '2026-12-06'), kind: 'transferencia', categoryId: null, destAccountId: 2 })],
      [t({ ...link(5, '2026-12-07'), accountId: null, cardId: 1, invoiceId: 1 })],
      [t(link(6, '2026-12-08')), t(link(6, '2027-01-08')), t(link(7, '2026-12-08'))],
      [t({ ...link(8, '2026-12-31'), date: '2026-12-01' }), t({ ...link(8, '2027-01-31'), date: '2026-12-01' })],
      txs
    ]
    for (const list of sets) summary.takenOccurrences(list)
    // calendarMonthTotals: pendentes de conta arquivada (o calendário já os tira), previstas em cartão x conta, faturas
    // pagas e não, transferências, outro mês, total do dia.
    const pend = (over: Partial<Transaction>) => ({ type: 'lancamento' as const, date: over.date ?? '2026-12-20', tx: t({ status: 'pendente', ...over }), amountCents: over.amountCents ?? 1_000 })
    const prev = (over: Record<string, unknown>) => ({
      type: 'previsto' as const, date: '2026-12-22', recurrenceId: 1, kind: 'despesa' as const, description: 'Fixa', amountCents: 2_000,
      accountId: 1, cardId: null, destAccountId: null, categoryId: 3, auto: false, ...over
    })
    const fat = (state: 'aberta' | 'fechada' | 'paga' | 'vencida', amountCents: number, date = '2026-12-20') =>
      ({ type: 'fatura' as const, date, cardId: 1, cardName: 'Nubank', invoiceId: 2, amountCents, state })
    const cases: Parameters<typeof summary.calendarMonthTotals>[0][] = [
      [], [pend({})], [pend({ kind: 'receita', categoryId: 5 })], [pend({ accountId: 3 })],
      [pend({ kind: 'transferencia', categoryId: null, destAccountId: 2 })], [pend({ status: 'pago' })],
      [prev({})], [prev({ cardId: 1, accountId: null, auto: true })], [prev({ kind: 'receita', categoryId: 5 })],
      [prev({ kind: 'transferencia', categoryId: null, destAccountId: 2 })], [fat('paga', 0)], [fat('fechada', 13_000)],
      [fat('vencida', 5_000, '2026-11-20')], [fat('aberta', 3_000)], [pend({ date: '2027-01-02' }), prev({ date: '2026-11-30' })],
      [pend({}), pend({ kind: 'receita', categoryId: 5, amountCents: 700 }), prev({}), prev({ cardId: 1, accountId: null }), fat('fechada', 100),
        fat('paga', 0), { type: 'dia', date: '2026-12-05', spentCents: 10, receivedCents: 20, count: 2, amountCents: 10 }]
    ]
    for (const items of cases) summary.calendarMonthTotals(items, '2026-12')
  })

  test('netWorthSeries (owedAt como tabela) e byAgendaOrder (como lista ordenada)', () => {
    summary.netWorthSeries(accounts, txs, 6, '2026-12-08')
    summary.netWorthSeries(accounts, txs, 1, '2026-12-31')
    // `owedAt` é uma função: o vetor leva a tabela das respostas que ela deu ({ "$fn": { data: centavos } }).
    for (const [months, asOf] of [[6, '2026-12-08'], [3, '2027-03-31'], [13, '2026-02-28']] as const) {
      const table: Record<string, number> = {}
      const owedAt = (d: string) => (table[d] = (Number(d.slice(5, 7)) * 1_000) % 7_000)
      const result = summary.netWorthSeries(accounts, txs, months, asOf, owedAt)
      pushVector({ fn: 'summary.netWorthSeries', args: [encode(accounts), encode(txs), months, asOf, { $fn: table }], result: encode(result) })
    }
    // `byAgendaOrder(today, key, order)` devolve uma comparação: o vetor é [hoje, [[data, ordem do tipo, chave]...]] → a lista ordenada.
    const r = lcg(7)
    for (const today of ['2026-12-08', '0000-00-00']) for (let k = 0; k < 20; k++) {
      const items = Array.from({ length: r.int(2, 12) }, () => [`2026-12-${pad(r.int(1, 20))}`, r.int(0, 4), r.int(1, 5)] as [string, number, number])
      const cmp = summary.byAgendaOrder<{ type: string; date: string; o: number; k: number }>(today, (i) => i.k, (i) => i.o)
      const sorted = items.map(([date, o, key]) => ({ type: 'x', date, o, k: key })).sort(cmp).map((i) => [i.date, i.o, i.k])
      pushVector({ fn: 'summary.byAgendaOrder', args: [today, items], result: sorted })
    }
  })

  test('empates: spendingByCategory (ordem da primeira aparição) e agenda (tipos no mesmo dia)', () => {
    const dec = { from: '2026-12-01', to: '2026-12-31' }
    const spend = (list: [number | null, number][], over: Partial<Transaction> = {}) =>
      list.map(([categoryId, amountCents], k) => t({ date: `2026-12-${pad(k + 1)}`, categoryId, amountCents, ...over }))
    // Empate de três, nas seis ordens (Mercado, Lazer e Moradia).
    const three: [number, number][] = [[3, 1_000], [4, 1_000], [1, 1_000]]
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      summary.spendingByCategory(spend(order.map((i) => three[i])), cats, dec)
    }
    // Mãe que soma a filha empatando com outra: a filha aparece antes da mãe, a mãe antes, a outra antes.
    summary.spendingByCategory(spend([[2, 600], [1, 400], [3, 1_000]]), cats, dec)
    summary.spendingByCategory(spend([[3, 1_000], [2, 1_000]]), cats, dec)
    summary.spendingByCategory(spend([[2, 500], [3, 1_000], [1, 500]]), cats, dec)
    summary.spendingByCategory(spend([[4, 1_000], [2, 1_000]]), cats, dec)
    summary.spendingByCategory(spend([[1, 1_000], [2, 1_000], [3, 2_000]]), cats, dec)
    // Filha órfã (mãe ausente), "Sem categoria" e uma comum, empatadas; e um empate que só aparece depois de somar.
    summary.spendingByCategory(spend([[99, 700], [6, 700], [3, 700]]), cats, dec)
    summary.spendingByCategory(spend([[6, 700], [null, 700], [99, 700]]), cats, dec)
    summary.spendingByCategory(spend([[3, 500], [4, 1_000], [3, 500]]), cats, dec)
    summary.spendingByCategory(spend([[4, 300], [3, 1_000], [4, 700], [1, 1_000]]), cats, dec)
    // Só estornos no cartão, empatados abaixo de zero.
    summary.spendingByCategory(spend([[3, 500], [4, 500], [1, 500]], { kind: 'receita', accountId: null, cardId: 1, invoiceId: 1 }), cats, dec)

    // Agenda: no mesmo dia, lançamentos, faturas e previstas (e dentro de cada tipo, pela chave), em qualquer ordem de entrada.
    const invoiceOf = (id: number, cardId: number, cardName: string) => cards.invoiceViews(
      [{ id, cardId, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' },
        { id: id + 100, cardId, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' }],
      [{ invoiceId: id, purchasesCents: 5_000, creditsCents: 0, paymentsCents: 0 }], '2026-12-12', []
    ).map((v) => ({ ...v, cardName }))
    const faturas = [...invoiceOf(7, 2, 'Visa'), ...invoiceOf(5, 1, 'Nubank')]
    const pend = [t({ status: 'pendente', date: '2026-12-20', amountCents: 1_100 }), t({ status: 'pendente', date: '2026-12-20', amountCents: 1_200 })]
    const prev = [
      view({ id: 12, description: 'Mesmo dia B', startDate: '2026-11-20', generatedThrough: '2026-12-08', amounts: [{ fromDate: '2026-11-20', amountCents: 2_200 }] }),
      view({ id: 11, description: 'Mesmo dia A', startDate: '2026-11-20', generatedThrough: '2026-12-08', amounts: [{ fromDate: '2026-11-20', amountCents: 2_100 }] })
    ]
    for (const today of ['2026-12-12', '2026-12-20', '2026-12-21']) {
      for (const flip of [false, true]) {
        const order = <T,>(xs: T[]) => (flip ? [...xs].reverse() : xs)
        for (const limit of [1, 2, 3, 4, 5, 6, 100]) {
          summary.agenda({ txs: order(pend), recurrences: order(prev), invoices: order(faturas), today, days: 30, limit })
        }
      }
    }
  })
})

describe('faturas: empates de abatimento e ids repetidos', () => {
  const nov: Invoice = { id: 10, cardId: 1, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20' }
  const decInv: Invoice = { id: 11, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' }
  const jan: Invoice = { id: 12, cardId: 1, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' }
  const card: Card = { id: 1, name: 'Cartão', limitCents: 50_000, closingDay: 10, dueDay: 20, payAccountId: null, artKey: null, archived: false }
  const today = '2026-12-12'

  test('abatimento sem id no mesmo dia que o pagamento da prévia, e ids que faltam entre ids', () => {
    const invoices = [nov, decInv, jan]
    const sums: InvoiceSums[] = [
      { invoiceId: 10, purchasesCents: 1_000, creditsCents: 300, paymentsCents: 600 },
      { invoiceId: 11, purchasesCents: 2_000, creditsCents: 0, paymentsCents: 900 }
    ]
    const pay = (invoiceId: number, cents: number, id?: number): InvoiceCredit =>
      ({ invoiceId, kind: 'pagamento', date: '2026-12-11', cents, ...(id === undefined ? {} : { id }) })
    const est = (invoiceId: number, cents: number, id?: number): InvoiceCredit =>
      ({ invoiceId, kind: 'estorno', date: '2026-12-11', cents, ...(id === undefined ? {} : { id }) })
    const lists: InvoiceCredit[][] = [
      [pay(10, 600)], [pay(10, 600, 0)], [pay(10, 600, Number.MAX_SAFE_INTEGER)], [pay(10, 600, 5)],
      [pay(11, 900, 7), pay(11, 900), pay(11, 900, 3)].map((c, k) => ({ ...c, cents: 300 * (k + 1) })),
      [pay(10, 600, 9), pay(11, 900)], [pay(11, 900), pay(10, 600, 9)],
      [est(10, 300), pay(10, 600)], [pay(10, 600), est(10, 300, 4)],
      [pay(10, 200, 2), pay(10, 200), pay(10, 200, 1), pay(11, 900), est(10, 300)]
    ]
    for (const credits of lists) {
      cards.invoiceViews(invoices, sums, today, credits)
      for (const invoiceId of [10, 11, 12]) for (const cents of [100, 600, 5_000]) {
        cards.previewPayment(invoices, sums, today, credits, { invoiceId, date: '2026-12-11', cents })
      }
      cards.previewPayment(invoices, sums, today, credits, { invoiceId: 10, date: '2026-12-10', cents: 600 })
    }
  })

  test('ids repetidos nas somas e nas faturas (vale o último, como num Map feito da lista)', () => {
    const sumsDup: InvoiceSums[] = [
      { invoiceId: 10, purchasesCents: 1_000, creditsCents: 0, paymentsCents: 0, laterCreditsCents: 50 },
      { invoiceId: 11, purchasesCents: 2_000, creditsCents: 0, paymentsCents: 500 },
      { invoiceId: 10, purchasesCents: 3_000, creditsCents: 100, paymentsCents: 200, laterPurchasesCents: 0, laterCreditsCents: 70 }
    ]
    const credits: InvoiceCredit[] = [
      { invoiceId: 10, kind: 'pagamento', date: '2026-12-01', cents: 200, id: 1 },
      { invoiceId: 11, kind: 'pagamento', date: '2026-12-02', cents: 500, id: 2 },
      { invoiceId: 10, kind: 'estorno', date: '2026-12-03', cents: 100, id: 3 }
    ]
    const invoicesDup: Invoice[][] = [
      [nov, decInv, { ...jan, id: 10 }],
      [{ ...decInv, id: 10 }, nov, jan],
      [nov, nov, decInv],
      [jan, decInv, nov, { ...nov }]
    ]
    for (const invoices of [[nov, decInv, jan], ...invoicesDup]) {
      cards.invoiceViews(invoices, sumsDup, today, credits)
      cards.invoiceViews(invoices, sumsDup, today)
      cards.invoiceViews(invoices, [...sumsDup].reverse(), today, credits)
      for (const invoiceId of [10, 11, 12]) cards.previewPayment(invoices, sumsDup, today, credits, { invoiceId, date: today, cents: 1_500 })
      const flows = [
        { cardId: 1, closeMonth: '2026-11', upToAsOf: true, cents: 1_000 }, { cardId: 1, closeMonth: '2026-11', upToAsOf: true, cents: 500 },
        { cardId: 1, closeMonth: '2026-12', upToAsOf: true, cents: -300 }, { cardId: 1, closeMonth: '2027-01', upToAsOf: false, cents: 2_000 }
      ]
      cards.cardPosition(card, invoices, flows, today)
      cards.cardsOwed([card, { ...card, limitCents: 0 }], invoices, flows, today)
    }
  })
})

describe('validação', () => {
  const accounts: Account[] = [
    { id: 1, name: 'Conta', type: 'corrente', initialBalanceCents: 0, archived: false },
    { id: 2, name: 'Poupança', type: 'poupanca', initialBalanceCents: 0, archived: false },
    { id: 3, name: 'Antiga', type: 'dinheiro', initialBalanceCents: 0, archived: true }
  ]
  const categories: Category[] = [
    { id: 1, name: 'Mercado', kind: 'despesa', parentId: null, artKey: null, archived: false },
    { id: 2, name: 'Velha', kind: 'despesa', parentId: null, artKey: null, archived: true },
    { id: 25, name: 'Salário', kind: 'receita', parentId: null, artKey: null, archived: false }
  ]
  const cardList: Card[] = [
    { id: 1, name: 'Nubank', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false },
    { id: 2, name: 'Velho', limitCents: 0, closingDay: 5, dueDay: 15, payAccountId: null, artKey: null, archived: true }
  ]
  test('validateRecurrence, validateCategoryName e isMonthKey', () => {
    const base = {
      kind: 'despesa' as const, accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: 'Aluguel', notes: '', unit: 'mes' as const,
      every: 1, startDate: '2026-12-05', endDate: null, auto: true, amountCents: 1_000
    }
    const ctx = { accounts, categories, cards: cardList, today: '2026-12-08' }
    const stored = { ...base, id: 7, paused: false, generatedThrough: null, amounts: [], accountId: 3, categoryId: 2, startDate: '2025-01-01', cardId: 2 }
    for (const over of [{}, { description: ' ' }, { description: 'x'.repeat(61) }, { amountCents: 0 }, { amountCents: 1.5 }, { amountCents: MAX_CENTS + 1 },
      { unit: 'mês' }, { every: 0 }, { every: 100 }, { every: 2.5 }, { accountId: null }, { accountId: 3 }, { cardId: 1 }, { accountId: null, cardId: 1 },
      { accountId: null, cardId: 2 }, { destAccountId: 2 }, { categoryId: 25 }, { categoryId: 2 }, { categoryId: null }, { kind: 'receita' },
      { kind: 'receita', categoryId: 25, cardId: 1 }, { kind: 'transferencia', categoryId: null, destAccountId: 2 }, { kind: 'transferencia', categoryId: null, destAccountId: 1 },
      { kind: 'transferencia', categoryId: null, destAccountId: null }, { kind: 'transferencia', destAccountId: 2 }, { kind: 'x' }, { startDate: '2025-12-06' },
      { startDate: '2025-12-07' }, { startDate: '2026-02-30' }, { endDate: '2026-12-04' }, { endDate: '2026-02-30' }, { endDate: '2027-01-01' }]) {
      validate.validateRecurrence({ ...base, ...over } as typeof base, ctx)
    }
    for (const over of [{ accountId: 3, categoryId: 2, startDate: '2025-01-01' }, { accountId: null, cardId: 2, startDate: '2025-01-01' }, { startDate: '2025-01-02' }]) {
      validate.validateRecurrence({ ...base, ...over } as typeof base, { ...ctx, stored })
    }
    for (const name of ['', ' ', 'a', 'x'.repeat(60), 'x'.repeat(61), ` ${'x'.repeat(60)} `, '😀'.repeat(30), '😀'.repeat(31), 5, null]) validate.validateCategoryName(name)
    for (const m of ['2026-12', '2026-13', '1899-12', '1900-01', '2999-12', '3000-01', '2026-1', 202612, null, '2026-12-01']) validate.isMonthKey(m)
  })
  test('validatePayment, validateCard, validateAccount e validateTransaction (contextos pequenos)', () => {
    const invoices: Invoice[] = [{ id: 5, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' }]
    const pay = { cardId: 1, invoiceId: 5, accountId: 1, amountCents: 100, date: '2026-12-08' }
    for (const over of [{}, { amountCents: 0 }, { date: '2026-12-09' }, { date: '1899-12-31' }, { accountId: 3 }, { cardId: 2 }, { invoiceId: 6 }, { cardId: 9 }]) {
      validate.validatePayment({ ...pay, ...over }, { accounts, cards: cardList, invoices, today: '2026-12-08' })
    }
    const card = { name: 'Nubank', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: null, artKey: null }
    for (const over of [{}, { name: '' }, { limitCents: -1 }, { limitCents: 1.5 }, { closingDay: 0 }, { closingDay: 32 }, { dueDay: 1.5 }, { payAccountId: 3 },
      { payAccountId: 9 }, { artKey: 'contas/corrente' }, { artKey: 'categorias/mercado' }]) validate.validateCard({ ...card, ...over }, { accounts })
    validate.validateCard({ ...card, payAccountId: 3 }, { accounts, stored: { ...card, id: 1, archived: false, payAccountId: 3 } })
    for (const over of [{}, { name: ' ' }, { type: 'cofre' }, { initialBalanceCents: 1.5 }, { initialBalanceCents: -MAX_CENTS }, { initialBalanceCents: MAX_CENTS + 1 }]) {
      validate.validateAccount({ name: 'Conta', type: 'corrente', initialBalanceCents: 0, ...over })
    }
    const tx = {
      kind: 'despesa' as const, status: 'pago' as const, date: '2026-12-08', amountCents: 1_000, accountId: 1, cardId: null, destAccountId: null,
      categoryId: 1, description: 'x', notes: '', tags: []
    }
    const ctx = { accounts, categories, cards: cardList }
    for (const over of [{}, { accountId: null, cardId: 1 }, { accountId: null, cardId: 1, kind: 'receita' }, { accountId: null, cardId: 1, kind: 'receita', categoryId: 25 },
      { accountId: null, cardId: 2 }, { accountId: null, cardId: 1, status: 'pendente' }, { accountId: null, cardId: 1, installments: 24, amountCents: 24 },
      { accountId: null, cardId: 1, installments: 24, amountCents: 23 }, { accountId: null, cardId: 1, invoiceMonth: '2026-12' },
      { accountId: null, cardId: 1, invoiceMonth: '2026-13' }, { installments: null }, { invoiceMonth: null }, { categoryId: 2 }]) {
      validate.validateTransaction({ ...tx, ...over } as typeof tx, ctx)
    }
    const stored: Transaction = {
      ...tx, id: 1, accountId: null, cardId: 2, categoryId: 25, kind: 'receita', destCardId: null, invoiceId: 1, invoiceMoved: false, installment: null, recurrence: null
    }
    for (const over of [{ accountId: null, cardId: 2, kind: 'receita', categoryId: 25 }, { accountId: null, cardId: 2, kind: 'receita', categoryId: 25, installments: 2 },
      { accountId: 3, categoryId: 2 }]) validate.validateTransaction({ ...tx, ...over } as typeof tx, { ...ctx, stored })
  })
})

describe('regras de backup', () => {
  test('hasData, bestCopy e copiesToPrune', () => {
    const info = (accounts: number, transactions: number) => ({ ok: true as const, info: { schemaVersion: 2, transactions, accounts, firstDate: null, lastDate: null } })
    const list = [
      { path: 'a', date: '2026-12-09', check: info(1, 0), future: true },
      { path: 'b', date: '2026-12-08', check: info(0, 0) },
      { path: 'c', date: '2026-12-07', check: { ok: false as const, reason: 'corrompido' as const } },
      { path: 'd', date: '2026-12-06', check: info(0, 3) },
      { path: 'e', date: '2026-12-05', check: info(2, 5) }
    ]
    for (const b of list) backup.hasData(b)
    for (let n = 0; n <= list.length; n++) backup.bestCopy(list.slice(n))
    const r = lcg(99)
    for (let k = 0; k < 40; k++) {
      const cands = Array.from({ length: r.int(0, 12) }, (_, i) => ({ path: `p${i}`, hasData: r.next() < 0.5, ...(r.next() < 0.15 ? { future: true } : {}) }))
      for (const keep of [0, 1, 3, 7]) backup.copiesToPrune(cands, keep)
    }
  })
})
