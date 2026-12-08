import { beforeEach, describe, expect, test } from 'vitest'
import {
  cardFlows, createCard, ensureInvoice, getCard, invoiceSums, listCards, listInvoices, updateCard
} from '../../../src/main/repo/cards'
import { updateAccount } from '../../../src/main/repo/accounts'
import { allTransactions } from '../../../src/main/repo/transactions'
import { NotFoundError } from '../../../src/main/repo/errors'
import { ValidationError } from '../../../src/shared/validate'
import type { Db } from '../../../src/main/db/connection'
import type { Card, CardInput, CardPatch } from '../../../src/shared/types'
import { invoiceMonthFor } from '../../../src/core/cycle'
import { makeEnv } from './fixtures'

let env: ReturnType<typeof makeEnv>
let db: Db
beforeEach(() => { env = makeEnv(); db = env.db })

const input = (o: Partial<CardInput> = {}): CardInput =>
  ({ name: 'Inter', limitCents: 100_000, closingDay: 20, dueDay: 28, payAccountId: env.conta.id, artKey: null, ...o })

type RowKind = 'compra' | 'estorno' | 'pagamento'
/** Grava uma linha de cartão direto no banco (o fluxo de compra é da Tarefa 7). Devolve o id. */
function row(card: Card, month: string, date: string, cents: number, o: { kind?: RowKind; moved?: boolean } = {}): number {
  const inv = ensureInvoice(db, card.id, month)
  const kind = o.kind ?? 'compra'
  if (kind === 'pagamento') {
    return db.run(`INSERT INTO transactions (kind, status, date, amount_cents, account_id, dest_card_id, invoice_id)
      VALUES ('transferencia', 'pago', ?, ?, ?, ?, ?)`, date, cents, env.conta.id, card.id, inv.id).lastInsertRowid
  }
  return db.run(`INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, invoice_moved, category_id)
    VALUES (?, 'pago', ?, ?, ?, ?, ?, ?)`, kind === 'compra' ? 'despesa' : 'receita', date, cents, card.id, inv.id, o.moved ? 1 : 0,
    kind === 'compra' ? env.mercado.id : env.reembolso.id).lastInsertRowid
}
/** Parcela: o grupo é o id de uma linha de verdade (a primeira). */
function parcela(card: Card, month: string, date: string, cents: number, group: number | null, n: number, count: number): number {
  const id = row(card, month, date, cents)
  db.run('UPDATE transactions SET installment_group = ?, installment_number = ?, installment_count = ? WHERE id = ?', group ?? id, n, count, id)
  return id
}
const rowInvoiceMonth = (id: number): string =>
  db.get<{ m: string }>('SELECT i.close_month AS m FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE t.id = ?', id)!.m
const invoiceOf = (card: Card, m: string) => listInvoices(db, card.id).find((i) => i.closeMonth === m)

describe('cartões', () => {
  test('cria, lista e lê; nome aparado', () => {
    const c = createCard(db, input({ name: '  Inter  ', artKey: 'contas/corrente' }))
    expect(c).toEqual({ id: c.id, name: 'Inter', limitCents: 100_000, closingDay: 20, dueDay: 28, payAccountId: env.conta.id, artKey: 'contas/corrente', archived: false })
    expect(getCard(db, c.id)).toEqual(c)
    expect(listCards(db).map((x) => x.name)).toEqual(['Nubank', 'Inter'])
  })
  test('cartão inexistente', () => {
    expect(() => getCard(db, 999)).toThrow(NotFoundError)
    expect(() => updateCard(db, 999, { name: 'X' }, '2026-12-07')).toThrow(NotFoundError)
    expect(() => ensureInvoice(db, 999, '2026-12')).toThrow(NotFoundError)
  })
  test('criar inválido lança com os códigos e não grava', () => {
    try { createCard(db, input({ name: '', closingDay: 0, dueDay: 1.5, limitCents: -1, payAccountId: env.arquivadaId, artKey: 'x' })); expect.unreachable() }
    catch (e) { expect((e as ValidationError).codes).toEqual(['nome', 'limite', 'fechamento', 'vencimento', 'conta', 'arte']) }
    expect(listCards(db)).toHaveLength(1)
  })
  test('editar inválido lança e não muda nada', () => {
    const before = getCard(db, env.cartao.id)
    expect(() => updateCard(db, env.cartao.id, { name: 'Novo', closingDay: 32 }, '2026-12-07')).toThrow(ValidationError)
    expect(getCard(db, env.cartao.id)).toEqual(before)
  })
  test('conta arquivada que já paga o cartão continua; trocar para uma arquivada é recusado', () => {
    updateAccount(db, env.conta.id, { archived: true })
    expect(updateCard(db, env.cartao.id, { name: 'Roxinho' }, '2026-12-07')).toMatchObject({ name: 'Roxinho', payAccountId: env.conta.id })
    const outro = createCard(db, input({ payAccountId: null }))
    try { updateCard(db, outro.id, { payAccountId: env.conta.id }, '2026-12-07'); expect.unreachable() }
    catch (e) { expect((e as ValidationError).codes).toEqual(['conta']) }
  })
  test('arquivado só aceita booleano de verdade', () => {
    for (const archived of ['false', 1, 'sim', null]) {
      try { updateCard(db, env.cartao.id, { archived } as unknown as CardPatch, '2026-12-07'); expect.unreachable() }
      catch (e) { expect((e as ValidationError).codes).toEqual(['arquivado']) }
    }
    expect(getCard(db, env.cartao.id).archived).toBe(false)
  })
  test('arquivar com saldo devedor é permitido; as linhas continuam lá', () => {
    const id = row(env.cartao, '2026-12', '2026-12-01', 30_000)
    expect(updateCard(db, env.cartao.id, { archived: true }, '2026-12-15').archived).toBe(true)
    expect(allTransactions(db).map((t) => t.id)).toEqual([id])
    expect(updateCard(db, env.cartao.id, { archived: false }, '2026-12-15').archived).toBe(false)
  })
})

describe('faturas', () => {
  test('ensureInvoice cria uma vez, com as datas do cartão', () => {
    const a = ensureInvoice(db, env.cartao.id, '2027-01'); const b = ensureInvoice(db, env.cartao.id, '2027-01')
    expect(a).toEqual(b); expect(a).toMatchObject({ closingDate: '2027-01-10', dueDate: '2027-01-20' })
    expect(listInvoices(db, env.cartao.id)).toHaveLength(1)
  })
  test('dia 31 em fevereiro e vencimento antes do fechamento (no mês seguinte)', () => {
    const c = createCard(db, input({ closingDay: 31, dueDay: 7 }))
    expect(ensureInvoice(db, c.id, '2027-02')).toMatchObject({ closingDate: '2027-02-28', dueDate: '2027-03-07' })
  })
  test('fechamento e vencimento no fim do mês podem dar o mesmo vencimento a duas faturas num mês curto', () => {
    const c = createCard(db, input({ closingDay: 28, dueDay: 30 }))
    const fev = ensureInvoice(db, c.id, '2027-02'); const mar = ensureInvoice(db, c.id, '2027-03')
    expect(fev).toMatchObject({ closingDate: '2027-02-28', dueDate: '2027-03-30' })
    expect(mar).toMatchObject({ closingDate: '2027-03-28', dueDate: '2027-03-30' })
    expect(listInvoices(db, c.id)).toEqual([fev, mar])
  })
  test.each(['2026-13', '2026-1', '26-12', '2026-12-01', '', '1899-12'])('mês %s inválido', (m) => {
    try { ensureInvoice(db, env.cartao.id, m); expect.unreachable() } catch (e) { expect((e as ValidationError).codes).toEqual(['fatura']) }
  })
  test('listInvoices em ordem de fechamento, só do cartão', () => {
    const outro = createCard(db, input())
    for (const m of ['2027-02', '2026-12', '2027-01']) ensureInvoice(db, env.cartao.id, m)
    ensureInvoice(db, outro.id, '2026-11')
    expect(listInvoices(db, env.cartao.id).map((i) => i.closeMonth)).toEqual(['2026-12', '2027-01', '2027-02'])
  })
})

describe('mudar o fechamento', () => {
  let c: Card
  beforeEach(() => { c = createCard(db, input()) }) // fechamento 20, vencimento 28

  test('mudar o fechamento com o novo dia já passado: a aberta fica como estava', () => {
    const novAntes = ensureInvoice(db, c.id, '2026-11')
    const compra14 = row(c, '2026-12', '2026-12-14', 5_000)
    updateCard(db, c.id, { closingDay: 10 }, '2026-12-15')
    expect(invoiceOf(c, '2026-12')).toMatchObject({ closingDate: '2026-12-20', dueDate: '2026-12-28' })
    expect(invoiceOf(c, '2026-11')).toEqual(novAntes)
    expect(ensureInvoice(db, c.id, '2027-01')).toMatchObject({ closingDate: '2027-01-10', dueDate: '2027-01-28' })
    expect(rowInvoiceMonth(compra14)).toBe('2026-12')
  })
  test('mudar o fechamento antes de passar: a aberta muda e as compras à vista não movidas são realocadas', () => {
    const novAntes = ensureInvoice(db, c.id, '2026-11')
    const compra14 = row(c, '2026-12', '2026-12-14', 5_000)
    const compra03 = row(c, '2026-12', '2026-12-03', 5_000)
    const movida = row(c, '2026-12', '2026-12-14', 5_000, { moved: true })
    const antesDela = rowInvoiceMonth(movida)
    updateCard(db, c.id, { closingDay: 10 }, '2026-12-05')
    expect(invoiceOf(c, '2026-12')).toMatchObject({ closingDate: '2026-12-10', dueDate: '2026-12-28' })
    expect(invoiceOf(c, '2026-11')).toEqual(novAntes)
    expect(rowInvoiceMonth(compra14)).toBe('2027-01')
    expect(rowInvoiceMonth(compra03)).toBe('2026-12')
    expect(rowInvoiceMonth(movida)).toBe(antesDela)
    expect(invoiceOf(c, '2027-01')).toMatchObject({ closingDate: '2027-01-10', dueDate: '2027-01-28' })
  })
  test.each([
    ['amanhã', '2026-12-09', '2026-12-10', '2027-01'],
    ['hoje', '2026-12-10', '2026-12-20', '2026-12'],
    ['ontem', '2026-12-11', '2026-12-20', '2026-12']
  ])('novo fechamento %s (hoje %s): aberta fecha em %s e a compra de 10/12 fica em %s', (_, today, closing, month) => {
    const compra = row(c, '2026-12', '2026-12-10', 5_000)
    updateCard(db, c.id, { closingDay: 10 }, today)
    expect(invoiceOf(c, '2026-12')!.closingDate).toBe(closing)
    expect(rowInvoiceMonth(compra)).toBe(month)
  })
  test('fechamento para mais tarde: fechamento e vencimento mudam juntos; compra e estorno à vista voltam para a aberta; movida, parcelas e pagamento ficam', () => {
    const n = createCard(db, input({ closingDay: 10, dueDay: 20 }))
    const dez = ensureInvoice(db, n.id, '2026-12')
    const compra15 = row(n, '2027-01', '2026-12-15', 4_000)
    const estorno15 = row(n, '2027-01', '2026-12-16', 1_000, { kind: 'estorno' })
    const movida = row(n, '2027-01', '2026-12-15', 4_000, { moved: true })
    const p1 = parcela(n, '2027-01', '2026-12-15', 3_000, null, 1, 2)
    const p2 = parcela(n, '2027-02', '2027-01-15', 3_000, p1, 2, 2)
    const pagamento = row(n, '2027-01', '2026-12-04', 2_000, { kind: 'pagamento' })
    updateCard(db, n.id, { closingDay: 25 }, '2026-12-05')
    // o vencimento antigo (20/12) ficaria antes do fechamento novo: ele passa para 20/01
    expect(invoiceOf(n, '2026-12')).toEqual({ ...dez, closingDate: '2026-12-25', dueDate: '2027-01-20' })
    expect(invoiceOf(n, '2027-01')).toMatchObject({ closingDate: '2027-01-25', dueDate: '2027-02-20' })
    expect(invoiceOf(n, '2027-02')).toMatchObject({ closingDate: '2027-02-25', dueDate: '2027-03-20' })
    expect([compra15, estorno15, movida, p1, p2, pagamento].map(rowInvoiceMonth))
      .toEqual(['2026-12', '2026-12', '2027-01', '2027-01', '2027-02', '2027-01'])
  })
  test('compra que cairia numa fatura já fechada não sai da aberta', () => {
    // fechamento 10; só a fatura de dez existe; compra de 15/11 está nela (a de nov nunca foi guardada)
    const n = createCard(db, input({ closingDay: 10, dueDay: 20 }))
    const compra = row(n, '2026-12', '2026-11-15', 4_000)
    updateCard(db, n.id, { closingDay: 25 }, '2026-12-05') // pela regra nova, 15/11 cairia em nov (fecha 25/11, já passou)
    expect(rowInvoiceMonth(compra)).toBe('2026-12')
    expect(invoiceOf(n, '2026-11')).toBeUndefined()
  })
  test('mudar só o vencimento refaz o vencimento das abertas e futuras, nunca das fechadas', () => {
    const n = env.cartao // fechamento 10, vencimento 20
    const nov = ensureInvoice(db, n.id, '2026-11')
    const dez = ensureInvoice(db, n.id, '2026-12')
    const compra = row(n, '2027-01', '2026-12-12', 4_000)
    ensureInvoice(db, n.id, '2027-02')
    updateCard(db, n.id, { dueDay: 25 }, '2026-12-15')
    expect(invoiceOf(n, '2026-11')).toEqual(nov)
    expect(invoiceOf(n, '2026-12')).toEqual(dez)
    expect(invoiceOf(n, '2027-01')).toMatchObject({ closingDate: '2027-01-10', dueDate: '2027-01-25' })
    expect(invoiceOf(n, '2027-02')).toMatchObject({ closingDate: '2027-02-10', dueDate: '2027-02-25' })
    expect(rowInvoiceMonth(compra)).toBe('2027-01')
  })
  test('vencimento novo da aberta que manteve o fechamento antigo fica depois dele', () => {
    ensureInvoice(db, c.id, '2026-12')
    updateCard(db, c.id, { closingDay: 10 }, '2026-12-15')   // dez fica 20/12
    updateCard(db, c.id, { dueDay: 15 }, '2026-12-15')
    expect(invoiceOf(c, '2026-12')).toMatchObject({ closingDate: '2026-12-20', dueDate: '2027-01-15' })
    expect(ensureInvoice(db, c.id, '2027-01')).toMatchObject({ closingDate: '2027-01-10', dueDate: '2027-01-15' })
  })
  test('nome e limite não mexem nas faturas', () => {
    const dez = ensureInvoice(db, c.id, '2026-12')
    updateCard(db, c.id, { name: 'Outro', limitCents: 1 }, '2026-12-05')
    expect(invoiceOf(c, '2026-12')).toEqual(dez)
  })
})

describe('mudar o fechamento perto do fim do mês (o dia preso ao fim do mês)', () => {
  const today = '2027-01-15'
  type Spec = [month: string, date: string, moved?: 'movida']
  function scenario(from: number, to: number, specs: Spec[], expected: string[]) {
    const c = createCard(db, input({ closingDay: from, dueDay: 5 }))
    for (const m of ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05']) ensureInvoice(db, c.id, m)
    const ids = specs.map(([m, date, moved], k) => row(c, m, date, 1_000 + k, { moved: moved === 'movida' }))
    const p1 = parcela(c, '2027-01', '2027-01-05', 500, null, 1, 2)
    const p2 = parcela(c, '2027-02', '2027-02-05', 500, p1, 2, 2)
    const fixed = [...ids.filter((_, k) => specs[k][2] === 'movida'), p1, p2]
    const fixedBefore = fixed.map(rowInvoiceMonth)
    const closedBefore = listInvoices(db, c.id).filter((i) => i.closingDate <= today)
    const totals = () => db.get('SELECT COUNT(*) AS n, SUM(amount_cents) AS cents FROM transactions WHERE card_id = ?', c.id)
    const totalsBefore = totals()

    updateCard(db, c.id, { closingDay: to }, today)

    const after = listInvoices(db, c.id)
    expect(after.filter((i) => closedBefore.some((x) => x.id === i.id))).toEqual(closedBefore)
    ids.forEach((id, k) => {
      if (specs[k][2] !== 'movida') expect([specs[k][1], rowInvoiceMonth(id)]).toEqual([specs[k][1], invoiceMonthFor(specs[k][1], to, after)])
    })
    expect(fixed.map(rowInvoiceMonth)).toEqual(fixedBefore)
    expect(totals()).toEqual(totalsBefore)
    expect(ids.map(rowInvoiceMonth)).toEqual(expected)
  }

  test('30 → 31: jan e mar mudam, fev e abr não; compras de 30/01 e 30/03 voltam', () => scenario(30, 31, [
    ['2026-12', '2026-12-10'], ['2027-01', '2027-01-10'], ['2027-02', '2027-01-30'], ['2027-02', '2027-02-10'],
    ['2027-03', '2027-02-28'], ['2027-04', '2027-03-30'], ['2027-04', '2027-04-10'], ['2027-02', '2027-01-10', 'movida']
  ], ['2026-12', '2027-01', '2027-01', '2027-02', '2027-03', '2027-03', '2027-04', '2027-02']))
  test('31 → 30: compras de 30/01 e 30/03 avançam', () => scenario(31, 30, [
    ['2026-12', '2026-12-10'], ['2027-01', '2027-01-30'], ['2027-02', '2027-01-31'], ['2027-02', '2027-02-27'],
    ['2027-03', '2027-02-28'], ['2027-03', '2027-03-30'], ['2027-04', '2027-04-29'], ['2027-01', '2027-01-30', 'movida']
  ], ['2026-12', '2027-02', '2027-02', '2027-02', '2027-03', '2027-04', '2027-04', '2027-01']))
  test('28 → 31 atravessando fevereiro (fev continua 28/02)', () => scenario(28, 31, [
    ['2026-12', '2026-12-10'], ['2027-02', '2027-01-29'], ['2027-02', '2027-01-28'], ['2027-03', '2027-02-28'],
    ['2027-04', '2027-03-29'], ['2027-04', '2027-04-27'], ['2027-05', '2027-04-29'], ['2027-03', '2027-01-29', 'movida']
  ], ['2026-12', '2027-01', '2027-01', '2027-03', '2027-03', '2027-04', '2027-04', '2027-03']))
})

describe('somas', () => {
  test('somas da fatura e fluxos do cartão', () => {
    const { cartao } = env
    // dez: compra 30.000 e pagamento 10.000; jan: compra 15.000, estorno 2.000
    row(cartao, '2026-12', '2026-12-01', 30_000)
    row(cartao, '2026-12', '2026-12-12', 10_000, { kind: 'pagamento' })
    row(cartao, '2027-01', '2026-12-12', 15_000)
    row(cartao, '2027-01', '2026-12-20', 2_000, { kind: 'estorno' })
    const dez = ensureInvoice(db, cartao.id, '2026-12'); const jan = ensureInvoice(db, cartao.id, '2027-01')
    ensureInvoice(db, cartao.id, '2027-02') // sem movimento: não aparece
    expect(invoiceSums(db, cartao.id)).toEqual([
      { invoiceId: dez.id, purchasesCents: 30_000, laterPurchasesCents: 0, creditsCents: 0, paymentsCents: 10_000, laterCreditsCents: 0 },
      { invoiceId: jan.id, purchasesCents: 15_000, laterPurchasesCents: 0, creditsCents: 2_000, paymentsCents: 0, laterCreditsCents: 0 }])
    // Com o dia da leitura, como em cardFlows: o estorno de 20/12 ainda não abate em 15/12.
    expect(invoiceSums(db, cartao.id, '2026-12-15')).toEqual([
      { invoiceId: dez.id, purchasesCents: 30_000, laterPurchasesCents: 0, creditsCents: 0, paymentsCents: 10_000, laterCreditsCents: 0 },
      { invoiceId: jan.id, purchasesCents: 15_000, laterPurchasesCents: 0, creditsCents: 0, paymentsCents: 0, laterCreditsCents: 2_000 }])
    // Compras (+) e abatimentos (−) vêm separados: o devido precisa ver cada pagamento (cardPosition).
    expect(cardFlows(db, '2026-12-15')).toEqual([
      { cardId: cartao.id, closeMonth: '2026-12', upToAsOf: true, cents: 30_000 },
      { cardId: cartao.id, closeMonth: '2026-12', upToAsOf: true, cents: -10_000 },
      { cardId: cartao.id, closeMonth: '2027-01', upToAsOf: true, cents: 15_000 },
      { cardId: cartao.id, closeMonth: '2027-01', upToAsOf: false, cents: -2_000 }])
  })
  test('somas de outro cartão não se misturam', () => {
    const outro = createCard(db, input())
    row(env.cartao, '2026-12', '2026-12-01', 30_000)
    row(outro, '2026-12', '2026-12-01', 1_000)
    expect(invoiceSums(db, outro.id).map((s) => s.purchasesCents)).toEqual([1_000])
    expect(cardFlows(db, '2026-12-15').map((f) => [f.cardId, f.cents])).toEqual([[env.cartao.id, 30_000], [outro.id, 1_000]])
  })
  test('cartão arquivado fica fora de cardFlows', () => {
    row(env.cartao, '2026-12', '2026-12-01', 30_000)
    updateCard(db, env.cartao.id, { archived: true }, '2026-12-15')
    expect(cardFlows(db, '2026-12-15')).toEqual([])
    expect(invoiceSums(db, env.cartao.id)).toHaveLength(1)
  })
  test('uma consulta só, com 40 ou com 4.000 linhas', () => {
    let queries = 0
    const counted: Db = {
      ...db,
      get: (sql, ...p) => { queries++; return db.get(sql, ...p) },
      all: (sql, ...p) => { queries++; return db.all(sql, ...p) },
      run: (sql, ...p) => { queries++; return db.run(sql, ...p) }
    }
    const fill = (n: number) => db.transaction(() => {
      const invs = Array.from({ length: 12 }, (_, k) => ensureInvoice(db, env.cartao.id, `2027-${String(k + 1).padStart(2, '0')}`))
      for (let i = 0; i < n; i++) {
        const inv = invs[i % 12]
        db.run(`INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, category_id) VALUES ('despesa', 'pago', ?, 100, ?, ?, ?)`,
          `${inv.closeMonth}-01`, env.cartao.id, inv.id, env.mercado.id)
      }
    })
    const measure = () => {
      queries = 0
      const t0 = performance.now()
      const sums = invoiceSums(counted, env.cartao.id); const flows = cardFlows(counted, '2027-06-15')
      return { queries, ms: performance.now() - t0, total: sums.reduce((s, x) => s + x.purchasesCents, 0), flows: flows.reduce((s, f) => s + f.cents, 0) }
    }
    fill(40)
    const small = measure()
    fill(3_960)
    const big = measure()
    expect(small).toMatchObject({ queries: 2, total: 4_000, flows: 4_000 })
    expect(big).toMatchObject({ queries: 2, total: 400_000, flows: 400_000 })
    expect(big.ms).toBeLessThan(500)
  })
})
