import { beforeEach, describe, expect, test } from 'vitest'
import {
  allTransactions, createTransaction, listTransactions, moveToInvoice, payInvoice, paymentInvoiceFor, removeGroup,
  removeTransaction, restoreMany, restoreTransaction, updateGroup, updateTransaction, type PaymentInput
} from '../../../src/main/repo/transactions'
import { cardFlows, createCard, ensureInvoice, invoiceSums, listCards, listInvoices, updateCard } from '../../../src/main/repo/cards'
import { listAccounts, updateAccount } from '../../../src/main/repo/accounts'
import { listCategories, setCategoryArchived } from '../../../src/main/repo/categories'
import { getSetting, setSetting } from '../../../src/main/repo/settings'
import { accountBalance, totalBalance } from '../../../src/core/balances'
import { periodSummary, spendingByCategory } from '../../../src/core/summary'
import { cardPosition, invoiceViews } from '../../../src/core/cards'
import { ValidationError } from '../../../src/shared/validate'
import type { Db } from '../../../src/main/db/connection'
import type { Card, Invoice, Transaction, TransactionInput } from '../../../src/shared/types'
import { makeEnv } from './fixtures'

let env: ReturnType<typeof makeEnv>
let db: Db
let cartao: Card
let conta: ReturnType<typeof makeEnv>['conta']
let compra: TransactionInput
beforeEach(() => {
  env = makeEnv()
  db = env.db; cartao = env.cartao; conta = env.conta; compra = env.compra
})

const invoiceOf = (t: Transaction): Invoice => db.all<Invoice>(
  'SELECT id, card_id AS cardId, close_month AS closeMonth, closing_date AS closingDate, due_date AS dueDate FROM invoices WHERE id = ?',
  t.invoiceId
)[0]
const group = (first: Transaction): Transaction[] => allTransactions(db)
  .filter((r) => r.installment?.group === first.installment!.group)
  .sort((a, b) => a.installment!.number - b.installment!.number)
const groupRow = (first: Transaction, n: number): Transaction => group(first).find((r) => r.installment!.number === n)!
const asInput = (t: Transaction): TransactionInput => ({
  kind: t.kind, status: t.status, date: t.date, amountCents: t.amountCents, accountId: t.accountId, cardId: t.cardId,
  destAccountId: t.destAccountId, categoryId: t.categoryId, description: t.description, notes: t.notes, tags: t.tags
})
const viewOf = (month: string, today: string) =>
  invoiceViews(listInvoices(db, cartao.id), invoiceSums(db, cartao.id, today), today).find((v) => v.closeMonth === month)!
const codesOf = (fn: () => unknown): string[] => {
  try { fn() } catch (e) { if (e instanceof ValidationError) return e.codes; throw e }
  throw new Error('não lançou')
}
const count = (table: string) => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n
/** Faz o banco falhar no meio de uma operação de várias linhas. */
const boom = (when: string) => db.exec(`CREATE TRIGGER boom ${when} BEGIN SELECT RAISE(ABORT, 'boom'); END`)
const snapshot = () => ({
  txs: db.all('SELECT * FROM transactions ORDER BY id'), tags: db.all('SELECT * FROM transaction_tags ORDER BY 1, 2'),
  invoices: db.all('SELECT * FROM invoices ORDER BY id')
})

// ---- Testes do plano (Tarefa 7, passo 1) ----

test('compra no cartão vai para a fatura da regra e não mexe em conta', () => {
  const t = createTransaction(db, { ...compra, date: '2026-12-12' })
  expect(t).toMatchObject({ accountId: null, cardId: cartao.id, status: 'pago', invoiceMoved: false })
  expect(invoiceOf(t).closeMonth).toBe('2027-01')
  expect(accountBalance(conta, allTransactions(db), '2026-12-31')).toBe(0)
})
test('100,00 em 3: três linhas, uma por fatura, mesmo grupo', () => {
  const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 10_000, installments: 3 })
  const rows = listTransactions(db, { cardId: cartao.id }).rows.reverse()
  expect(rows.map(r => [r.amountCents, r.date, invoiceOf(r).closeMonth, r.installment])).toEqual([
    [3_334, '2026-12-15', '2027-01', { group: first.id, number: 1, count: 3 }],
    [3_333, '2027-01-15', '2027-02', { group: first.id, number: 2, count: 3 }],
    [3_333, '2027-02-15', '2027-03', { group: first.id, number: 3, count: 3 }]])
})
test('mover para a fatura anterior atravessando o ano', () => {
  const t = createTransaction(db, { ...compra, date: '2026-12-12', invoiceMonth: '2026-12' })
  expect([invoiceOf(t).closeMonth, t.invoiceMoved]).toEqual(['2026-12', true])
  expect(() => createTransaction(db, { ...compra, date: '2026-12-12', invoiceMonth: '2027-03' })).toThrow(ValidationError)
})
test('mudar a data de uma compra à vista realoca e limpa o "movida"', () => {
  const t = createTransaction(db, { ...compra, date: '2026-12-12', invoiceMonth: '2027-02' })
  const u = updateTransaction(db, t.id, { ...compra, date: '2026-12-05' })
  expect([invoiceOf(u).closeMonth, u.invoiceMoved]).toEqual(['2026-12', false])
})
test('mover uma parcela move o grupo inteiro', () => {
  const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 10_000, installments: 3 })
  expect(moveToInvoice(db, groupRow(first, 2).id, 1).map(r => invoiceOf(r).closeMonth)).toEqual(['2027-02', '2027-03', '2027-04'])
})
test('"esta e as próximas" muda da parcela 2 em diante; data diferente é recusada', () => {
  const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
  const two = groupRow(first, 2)
  updateGroup(db, two.id, { ...asInput(two), description: 'Fone', amountCents: 2_500 })
  expect(group(first).map(r => [r.description, r.amountCents])).toEqual([[compra.description, 3_000], ['Fone', 2_500], ['Fone', 2_500]])
  expect(() => updateGroup(db, two.id, { ...asInput(two), date: '2027-01-20' })).toThrow(ValidationError)
})
test('excluir "esta e as próximas" e desfazer com o cartão arquivado no meio', () => {
  const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 10_000, installments: 3 })
  const removed = removeGroup(db, groupRow(first, 2).id)
  expect(removed.map(r => r.installment!.number)).toEqual([2, 3])
  updateCard(db, cartao.id, { archived: true }, '2026-12-15')
  expect(restoreMany(db, removed)).toEqual(removed)
})
test('pagar: transferência da conta para o cartão, nunca despesa', () => {
  const dez = ensureInvoice(db, cartao.id, '2026-12')
  const p = payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 10_000, date: '2026-12-15' }, '2026-12-15')
  expect(p).toMatchObject({ kind: 'transferencia', status: 'pago', accountId: conta.id, destCardId: cartao.id, invoiceId: dez.id })
  expect(periodSummary(allTransactions(db), { from: '2026-12-01', to: '2026-12-31' }).expenseCents).toBe(0)
  expect(accountBalance(conta, allTransactions(db), '2026-12-31')).toBe(-10_000)
})
test('pagamento com data futura, fatura de outro cartão ou conta arquivada é recusado', () => {
  const dez = ensureInvoice(db, cartao.id, '2026-12')
  const outro = createCard(db, { name: 'Inter', limitCents: 0, closingDay: 5, dueDay: 15, payAccountId: null, artKey: null })
  const deOutro = ensureInvoice(db, outro.id, '2026-12')
  const base: PaymentInput = { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 10_000, date: '2026-12-15' }
  expect(codesOf(() => payInvoice(db, { ...base, date: '2026-12-16' }, '2026-12-15'))).toEqual(['data'])
  expect(codesOf(() => payInvoice(db, { ...base, invoiceId: deOutro.id }, '2026-12-15'))).toEqual(['fatura'])
  expect(codesOf(() => payInvoice(db, { ...base, accountId: env.arquivadaId }, '2026-12-15'))).toEqual(['conta'])
  expect(codesOf(() => payInvoice(db, { ...base, amountCents: 0 }, '2026-12-15'))).toEqual(['valor'])
  expect(codesOf(() => payInvoice(db, { ...base, cardId: 99_999 }, '2026-12-15'))).toEqual(['cartao', 'fatura'])
  expect(count('transactions')).toBe(0)
})
test('excluir pagamento e desfazer com a conta arquivada no meio', () => {
  const dez = ensureInvoice(db, cartao.id, '2026-12')
  const pagamento: PaymentInput = { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 10_000, date: '2026-12-15' }
  const p = payInvoice(db, pagamento, '2026-12-15'); const gone = removeTransaction(db, p.id)
  updateAccount(db, conta.id, { archived: true })
  expect(restoreTransaction(db, gone)).toEqual(gone)
})
test('editar compra de fatura paga: o total muda e ela volta a dever', () => {
  // dez: compra 30.000 paga com 30.000; editar a compra para 35.000
  const c = createTransaction(db, { ...compra, date: '2026-12-05' })
  const dez = invoiceOf(c)
  expect(dez.closeMonth).toBe('2026-12')
  payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 30_000, date: '2026-12-15' }, '2026-12-15')
  expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ remainingCents: 0, state: 'paga' })
  updateTransaction(db, c.id, { ...compra, date: '2026-12-05', amountCents: 35_000 })
  expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ remainingCents: 5_000, state: 'fechada' })
})

// ---- Compra e parcelas ----

describe('compra parcelada', () => {
  test('centavos que sobram ficam todos na primeira: 100,01 em 3', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 10_001, installments: 3 })
    expect(group(first).map((r) => r.amountCents)).toEqual([3_335, 3_333, 3_333])
  })
  test('datas presas ao último dia do mês e faturas consecutivas a partir da primeira', () => {
    const first = createTransaction(db, { ...compra, date: '2027-01-31', amountCents: 3_000, installments: 3 })
    expect(group(first).map((r) => [r.date, invoiceOf(r).closeMonth])).toEqual([
      ['2027-01-31', '2027-02'], ['2027-02-28', '2027-03'], ['2027-03-31', '2027-04']])
  })
  test('todas levam o mesmo grupo, descrição, categoria, observação e etiquetas', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3, notes: 'obs', tags: ['Casa', 'casa'] })
    expect(first.installment).toMatchObject({ number: 1, count: 3 })
    expect(group(first).map((r) => [r.description, r.categoryId, r.notes, r.tags, r.status, r.accountId])).toEqual(
      Array(3).fill([compra.description, compra.categoryId, 'obs', ['Casa'], 'pago', null]))
  })
  test('parcelas na fatura anterior: o grupo começa nela, consecutivo, e fica marcado como movido', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3, invoiceMonth: '2026-12' })
    expect(group(first).map((r) => [invoiceOf(r).closeMonth, r.invoiceMoved])).toEqual([
      ['2026-12', true], ['2027-01', true], ['2027-02', true]])
  })
  test('parcelas fora de 2..24, valor menor que o número de parcelas ou em conta são recusados sem gravar', () => {
    expect(codesOf(() => createTransaction(db, { ...compra, installments: 25 }))).toEqual(['parcelas'])
    expect(codesOf(() => createTransaction(db, { ...compra, installments: 0 }))).toEqual(['parcelas'])
    expect(codesOf(() => createTransaction(db, { ...compra, installments: 2.5 }))).toEqual(['parcelas'])
    expect(codesOf(() => createTransaction(db, { ...compra, amountCents: 23, installments: 24 }))).toEqual(['parcelas'])
    expect(codesOf(() => createTransaction(db, { ...env.despesa, installments: 2 }))).toEqual(['parcelas'])
    expect(count('transactions')).toBe(0)
    expect(createTransaction(db, { ...compra, amountCents: 24, installments: 24 }).installment!.count).toBe(24)
  })
  test('a última parcela tem de cair na faixa de datas: depois de 2999-12-31 é recusado com "data", sem gravar', () => {
    const before = snapshot()
    expect(codesOf(() => createTransaction(db, { ...compra, date: '2999-06-15', amountCents: 800, installments: 8 }))).toEqual(['data'])
    expect(snapshot()).toEqual(before)
  })
  test('um parcelamento é tudo ou nada: falha na parcela 3 não deixa linha, etiqueta nem fatura', () => {
    const before = snapshot()
    boom('BEFORE INSERT ON transactions WHEN NEW.installment_number = 3')
    expect(() => createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3, tags: ['x'] })).toThrow(/boom/)
    expect(snapshot()).toEqual(before)
  })
  test('uma compra é tudo ou nada: falha nas etiquetas não deixa a linha nem a fatura', () => {
    const before = snapshot()
    boom('BEFORE INSERT ON transaction_tags')
    expect(() => createTransaction(db, { ...compra, tags: ['x'] })).toThrow(/boom/)
    expect(snapshot()).toEqual(before)
  })
  test('estorno no cartão é receita na fatura da regra', () => {
    const e = createTransaction(db, { ...compra, kind: 'receita', categoryId: env.reembolso.id, date: '2026-12-09', amountCents: 500 })
    expect([e.kind, invoiceOf(e).closeMonth]).toEqual(['receita', '2026-12'])
  })
  test('cartão arquivado não recebe compra nova', () => {
    updateCard(db, cartao.id, { archived: true }, '2026-12-15')
    expect(codesOf(() => createTransaction(db, compra))).toEqual(['cartao'])
  })
})

describe('número do grupo de parcelas', () => {
  const KEY = 'interno.proximoGrupoParcelas'
  const parcelado = (o: Partial<TransactionInput> = {}) =>
    createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3, ...o })
  test('criar, apagar e criar de novo nunca reaproveita um número de grupo', () => {
    const created = [0, 1, 2, 3].map(() => parcelado())
    removeGroup(db, created[3].id) // o último: o SQLite reaproveita os ids dele
    removeGroup(db, created[1].id)
    const more = [0, 1, 2].map(() => parcelado())
    expect(more[0].id).toBe(created[3].id)
    const seen = [...created, ...more].map((t) => t.installment!.group)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.slice(4).every((g) => g > Math.max(...seen.slice(0, 4)))).toBe(true)
    expect(Number(getSetting(db, KEY))).toBe(Math.max(...seen) + 1)
  })
  test('sem a chave (banco de antes), começa depois de todo grupo e todo id que existem', () => {
    const a = parcelado()
    db.run('UPDATE transactions SET installment_group = 90 WHERE installment_group = ?', a.installment!.group)
    db.run('DELETE FROM settings WHERE key = ?', KEY)
    expect(parcelado().installment!.group).toBe(91)
    // grupos antigos com o id da parcela 1 (como antes do contador): o maior id manda
    db.run('UPDATE transactions SET installment_group = 1 WHERE installment_group IN (90, 91)')
    db.run('DELETE FROM settings WHERE key = ?', KEY)
    const maxId = db.get<{ n: number }>('SELECT MAX(id) AS n FROM transactions')!.n
    expect(maxId).toBe(6)
    expect(parcelado().installment!.group).toBe(maxId + 1)
  })
  test('falha no meio do parcelamento desfaz o avanço do contador: nem buraco, nem número repetido', () => {
    const a = parcelado()
    const counter = getSetting(db, KEY)
    boom('BEFORE INSERT ON transactions WHEN NEW.installment_number = 3')
    expect(() => parcelado()).toThrow(/boom/)
    expect(getSetting(db, KEY)).toBe(counter)
    db.exec('DROP TRIGGER boom')
    expect(parcelado().installment!.group).toBe(Number(counter))
    expect(Number(counter)).toBe(a.installment!.group + 1)
  })
  test('desfazer com o contador atrás (backup antigo) empurra o contador para depois do grupo devolvido', () => {
    const a = parcelado()
    const removed = removeGroup(db, a.id)
    setSetting(db, KEY, '1')
    restoreMany(db, removed)
    expect(Number(getSetting(db, KEY))).toBe(a.installment!.group + 1)
    expect(parcelado().installment!.group).not.toBe(a.installment!.group)
    expect(group(a)).toHaveLength(3)
  })
})

describe('fim da faixa de datas', () => {
  test('compra cuja fatura cairia em 3000-01 é recusada com "data", sem gravar', () => {
    const before = snapshot()
    expect(codesOf(() => createTransaction(db, { ...compra, date: '2999-12-20' }))).toEqual(['data'])
    expect(codesOf(() => createTransaction(db, { ...compra, date: '2999-10-15', amountCents: 300, installments: 3 }))).toEqual(['data'])
    expect(snapshot()).toEqual(before)
    expect(createTransaction(db, { ...compra, date: '2999-10-05', amountCents: 300, installments: 3 }).installment!.count).toBe(3)
    expect(createTransaction(db, { ...compra, date: '2999-12-09' }).date).toBe('2999-12-09')
  })
})

// ---- Mover ----

describe('mover de fatura', () => {
  test('compra à vista: anterior, volta para a da regra (limpa o "movida"), seguinte; além disso é recusado', () => {
    const t = createTransaction(db, { ...compra, date: '2026-12-12' }) // regra: 2027-01
    const [prev] = moveToInvoice(db, t.id, -1)
    expect([invoiceOf(prev).closeMonth, prev.invoiceMoved]).toEqual(['2026-12', true])
    expect(codesOf(() => moveToInvoice(db, t.id, -1))).toEqual(['fatura'])
    const [back] = moveToInvoice(db, t.id, 1)
    expect([invoiceOf(back).closeMonth, back.invoiceMoved]).toEqual(['2027-01', false])
    const [next] = moveToInvoice(db, t.id, 1)
    expect([invoiceOf(next).closeMonth, next.invoiceMoved]).toEqual(['2027-02', true])
    expect(codesOf(() => moveToInvoice(db, t.id, 1))).toEqual(['fatura'])
  })
  test('grupo: voltar para a regra limpa o "movida" de todas; além da vizinha é recusado', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    moveToInvoice(db, groupRow(first, 3).id, -1)
    expect(group(first).map((r) => [invoiceOf(r).closeMonth, r.invoiceMoved])).toEqual([
      ['2026-12', true], ['2027-01', true], ['2027-02', true]])
    expect(codesOf(() => moveToInvoice(db, first.id, -1))).toEqual(['fatura'])
    const back = moveToInvoice(db, first.id, 1)
    expect(back.map((r) => [r.installment!.number, invoiceOf(r).closeMonth, r.invoiceMoved])).toEqual([
      [1, '2027-01', false], [2, '2027-02', false], [3, '2027-03', false]])
  })
  test('lançamento em conta, pagamento ou direção inválida não se move', () => {
    const d = createTransaction(db, env.despesa)
    expect(codesOf(() => moveToInvoice(db, d.id, 1))).toEqual(['fatura'])
    const dez = ensureInvoice(db, cartao.id, '2026-12')
    const p = payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 100, date: '2026-12-01' }, '2026-12-15')
    expect(codesOf(() => moveToInvoice(db, p.id, 1))).toEqual(['fatura'])
    const t = createTransaction(db, compra)
    expect(codesOf(() => moveToInvoice(db, t.id, 2 as 1))).toEqual(['fatura'])
  })
  test('acertar com o banco: compra que o banco cobrou em dezembro, já paga, vai para dezembro e ela fica quite', () => {
    const c = createTransaction(db, { ...compra, date: '2026-12-05' }) // dez
    const t = createTransaction(db, { ...compra, date: '2026-12-12', amountCents: 1_000 }) // o app pôs em jan
    const jan = t.invoiceId!
    // o banco cobrou as duas em dezembro, e a pessoa pagou o total do banco
    payInvoice(db, { cardId: cartao.id, invoiceId: c.invoiceId!, accountId: conta.id, amountCents: 31_000, date: '2026-12-15' }, '2026-12-15')
    expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ remainingCents: -1_000, state: 'paga' })
    const [moved] = moveToInvoice(db, t.id, -1)
    expect([moved.invoiceId, moved.invoiceMoved]).toEqual([c.invoiceId, true])
    expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ purchasesCents: 31_000, remainingCents: 0, state: 'paga' })
    expect(listTransactions(db, { invoiceId: jan }).rows.map((r) => r.id)).not.toContain(t.id)
    expect(viewOf('2027-01', '2026-12-15')).toMatchObject({ purchasesCents: 0, remainingCents: 0 })
  })
  test('criar já na fatura anterior paga é aceito: ela volta a dever', () => {
    const c = createTransaction(db, { ...compra, date: '2026-12-05' })
    payInvoice(db, { cardId: cartao.id, invoiceId: c.invoiceId!, accountId: conta.id, amountCents: 30_000, date: '2026-12-15' }, '2026-12-15')
    const t = createTransaction(db, { ...compra, date: '2026-12-12', amountCents: 1_000, invoiceMonth: '2026-12' })
    expect([t.invoiceId, t.invoiceMoved]).toEqual([c.invoiceId, true])
    expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ remainingCents: 1_000, state: 'fechada' })
  })
  test('grupo movido com todas as datas editadas e votos empatados: a regra vem da data da menor parcela, nunca da fatura movida', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 }) // jan, fev, mar
    moveToInvoice(db, first.id, 1) // fev, mar, abr (movido; regra: jan)
    const [r1, r2, r3] = group(first)
    updateTransaction(db, r1.id, { ...asInput(r1), date: '2026-12-20' }) // pela data: jan → voto em jan
    updateTransaction(db, r2.id, { ...asInput(r2), date: '2027-03-15' }) // abr − 1 = mar → voto em mar
    updateTransaction(db, r3.id, { ...asInput(r3), date: '2027-03-15' }) // abr − 2 = fev → nenhum lado
    expect(group(first).map((r) => invoiceOf(r).closeMonth)).toEqual(['2027-02', '2027-03', '2027-04'])
    expect(codesOf(() => moveToInvoice(db, first.id, 1))).toEqual(['fatura']) // iria a duas da regra
    expect(moveToInvoice(db, first.id, -1).map((r) => [invoiceOf(r).closeMonth, r.invoiceMoved])).toEqual([
      ['2027-01', false], ['2027-02', false], ['2027-03', false]])
  })
  test('grupo: a janela vem das faturas guardadas, não da data editada em "só esta"', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 }) // jan, fev, mar
    const edited = updateTransaction(db, first.id, { ...asInput(first), date: '2026-12-05' }) // pela data seria dezembro
    expect(invoiceOf(edited).closeMonth).toBe('2027-01')
    expect(moveToInvoice(db, first.id, 1).map((r) => [invoiceOf(r).closeMonth, r.invoiceMoved])).toEqual([
      ['2027-02', true], ['2027-03', true], ['2027-04', true]])
    expect(codesOf(() => moveToInvoice(db, first.id, 1))).toEqual(['fatura'])
    expect(moveToInvoice(db, first.id, -1).map((r) => [invoiceOf(r).closeMonth, r.invoiceMoved])).toEqual([
      ['2027-01', false], ['2027-02', false], ['2027-03', false]])
  })
  test('compra movida que já está na fatura quitada pode mudar de data ficando nela', () => {
    const t = createTransaction(db, { ...compra, date: '2026-12-12', invoiceMonth: '2026-12' })
    payInvoice(db, { cardId: cartao.id, invoiceId: t.invoiceId!, accountId: conta.id, amountCents: 30_000, date: '2026-12-15' }, '2026-12-15')
    const u = updateTransaction(db, t.id, { ...compra, date: '2026-12-13', invoiceMonth: '2026-12' })
    expect([u.date, u.invoiceId, u.invoiceMoved]).toEqual(['2026-12-13', t.invoiceId, true])
  })
  test('mover um grupo é tudo ou nada', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const before = snapshot()
    boom('BEFORE UPDATE ON transactions WHEN NEW.installment_number = 3')
    expect(() => moveToInvoice(db, first.id, 1)).toThrow(/boom/)
    expect(snapshot()).toEqual(before)
  })
  test('lançamento que não existe', () => {
    expect(() => moveToInvoice(db, 99_999, 1)).toThrow(/não encontrado/)
  })
})

// ---- Editar ----

describe('editar no cartão', () => {
  test('mesma data mantém a fatura movida; fatura fora das vizinhas é recusada', () => {
    const t = createTransaction(db, { ...compra, date: '2026-12-12', invoiceMonth: '2027-02' })
    const u = updateTransaction(db, t.id, { ...compra, date: '2026-12-12', description: 'Outro' })
    expect([invoiceOf(u).closeMonth, u.invoiceMoved, u.description]).toEqual(['2027-02', true, 'Outro'])
    const back = updateTransaction(db, t.id, { ...compra, date: '2026-12-12', invoiceMonth: '2027-01' })
    expect([invoiceOf(back).closeMonth, back.invoiceMoved]).toEqual(['2027-01', false])
    expect(codesOf(() => updateTransaction(db, t.id, { ...compra, date: '2026-12-12', invoiceMonth: '2027-05' }))).toEqual(['fatura'])
  })
  test('da conta para o cartão e de volta', () => {
    const d = createTransaction(db, env.despesa)
    const onCard = updateTransaction(db, d.id, { ...env.despesa, accountId: null, cardId: cartao.id, date: '2026-12-12' })
    expect([onCard.accountId, onCard.cardId, invoiceOf(onCard).closeMonth]).toEqual([null, cartao.id, '2027-01'])
    const back = updateTransaction(db, d.id, env.despesa)
    expect(back).toMatchObject({ accountId: conta.id, cardId: null, invoiceId: null, invoiceMoved: false, installment: null })
  })
  test('outro cartão vai para a fatura da regra do novo cartão', () => {
    const outro = createCard(db, { name: 'Inter', limitCents: 0, closingDay: 20, dueDay: 28, payAccountId: null, artKey: null })
    const t = createTransaction(db, { ...compra, date: '2026-12-12', invoiceMonth: '2027-02' })
    const u = updateTransaction(db, t.id, { ...compra, cardId: outro.id, date: '2026-12-12' })
    expect([invoiceOf(u).cardId, invoiceOf(u).closeMonth, u.invoiceMoved]).toEqual([outro.id, '2026-12', false])
  })
  test('"só esta" numa parcela: muda só ela; a fatura não muda nem com outra data', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const two = groupRow(first, 2)
    const u = updateTransaction(db, two.id, { ...asInput(two), amountCents: 2_000, date: '2027-01-25' })
    expect([u.amountCents, u.date, invoiceOf(u).closeMonth, u.installment]).toEqual([2_000, '2027-01-25', '2027-02', two.installment])
    expect(group(first).map((r) => r.amountCents)).toEqual([3_000, 2_000, 3_000])
  })
  test('parcela não troca de cartão, não vai para conta, não muda de tipo nem de fatura por aqui', () => {
    const outro = createCard(db, { name: 'Inter', limitCents: 0, closingDay: 20, dueDay: 28, payAccountId: null, artKey: null })
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const two = groupRow(first, 2)
    expect(codesOf(() => updateTransaction(db, two.id, { ...asInput(two), cardId: outro.id }))).toEqual(['parcelas'])
    expect(codesOf(() => updateTransaction(db, two.id, { ...env.despesa }))).toEqual(['parcelas'])
    expect(codesOf(() => updateTransaction(db, two.id, { ...asInput(two), kind: 'receita', categoryId: env.reembolso.id }))).toEqual(['parcelas'])
    expect(codesOf(() => updateTransaction(db, two.id, { ...asInput(two), invoiceMonth: '2027-03' }))).toEqual(['parcelas'])
    expect(updateTransaction(db, two.id, { ...asInput(two), invoiceMonth: '2027-02' }).invoiceId).toBe(two.invoiceId)
  })
  test('pagamento não se edita como lançamento', () => {
    const dez = ensureInvoice(db, cartao.id, '2026-12')
    const p = payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 100, date: '2026-12-01' }, '2026-12-15')
    expect(codesOf(() => updateTransaction(db, p.id, { ...env.transf }))).toEqual(['fatura'])
  })
  test('cartão arquivado continua valendo na edição da compra que já era dele', () => {
    const t = createTransaction(db, { ...compra, date: '2026-12-12' })
    updateCard(db, cartao.id, { archived: true }, '2026-12-15')
    expect(updateTransaction(db, t.id, { ...compra, date: '2026-12-12', amountCents: 1 }).amountCents).toBe(1)
  })
})

describe('esta e as próximas', () => {
  test('etiquetas, categoria e observação mudam da parcela em diante; datas e faturas ficam', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const before = group(first)
    const out = updateGroup(db, before[1].id, { ...asInput(before[1]), categoryId: env.restaurante.id, notes: 'n', tags: ['t'] })
    expect(out.map((r) => r.installment!.number)).toEqual([2, 3])
    expect(group(first).map((r) => [r.categoryId, r.notes, r.tags, r.date, r.invoiceId])).toEqual([
      [compra.categoryId, '', [], before[0].date, before[0].invoiceId],
      [env.restaurante.id, 'n', ['t'], before[1].date, before[1].invoiceId],
      [env.restaurante.id, 'n', ['t'], before[2].date, before[2].invoiceId]])
  })
  test('cartão diferente, compra à vista ou valor inválido são recusados', () => {
    const outro = createCard(db, { name: 'Inter', limitCents: 0, closingDay: 20, dueDay: 28, payAccountId: null, artKey: null })
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    expect(codesOf(() => updateGroup(db, first.id, { ...asInput(first), cardId: outro.id }))).toEqual(['parcelas'])
    expect(codesOf(() => updateGroup(db, first.id, { ...asInput(first), amountCents: 0 }))).toEqual(['valor'])
    const avista = createTransaction(db, compra)
    expect(codesOf(() => updateGroup(db, avista.id, asInput(avista)))).toEqual(['parcelas'])
  })
  test('é tudo ou nada', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const before = snapshot()
    boom('BEFORE UPDATE ON transactions WHEN NEW.installment_number = 3')
    expect(() => updateGroup(db, first.id, { ...asInput(first), description: 'X' })).toThrow(/boom/)
    expect(snapshot()).toEqual(before)
  })
})

// ---- Excluir e desfazer ----

describe('excluir e desfazer', () => {
  test('grupo inteiro volta com os mesmos ids, fatura, "movida", etiquetas e categoria arquivada no meio', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 10_000, installments: 3, invoiceMonth: '2027-02', tags: ['a', 'b'] })
    const all = group(first)
    const removed = removeGroup(db, first.id)
    expect(removed).toEqual(all)
    expect(listTransactions(db, { cardId: cartao.id }).total).toBe(0)
    setCategoryArchived(db, compra.categoryId!, true)
    updateCard(db, cartao.id, { archived: true }, '2026-12-15')
    expect(restoreMany(db, removed)).toEqual(all)
    expect(group(first)).toEqual(all)
  })
  test('"só esta" de uma parcela e desfazer: volta para o grupo', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const two = groupRow(first, 2)
    const gone = removeTransaction(db, two.id)
    expect(group(first).map((r) => r.installment!.number)).toEqual([1, 3])
    expect(restoreTransaction(db, gone)).toEqual(two)
    expect(group(first).map((r) => r.installment!.number)).toEqual([1, 2, 3])
  })
  test('compra à vista movida e desfazer', () => {
    const t = createTransaction(db, { ...compra, date: '2026-12-12', invoiceMonth: '2026-12', tags: ['x'] })
    const gone = removeTransaction(db, t.id)
    expect(restoreTransaction(db, gone)).toEqual(t)
  })
  test('excluir "esta e as próximas" é tudo ou nada; à vista é recusado', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const before = snapshot()
    boom('BEFORE DELETE ON transactions WHEN OLD.installment_number = 3')
    expect(() => removeGroup(db, first.id)).toThrow(/boom/)
    expect(snapshot()).toEqual(before)
    const avista = createTransaction(db, compra)
    expect(codesOf(() => removeGroup(db, avista.id))).toEqual(['parcelas'])
    expect(() => removeGroup(db, 99_999)).toThrow(/não encontrado/)
  })
  test('desfazer várias é tudo ou nada', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3, tags: ['x'] })
    const removed = removeGroup(db, first.id)
    const before = snapshot()
    boom('BEFORE INSERT ON transactions WHEN NEW.installment_number = 3')
    expect(() => restoreMany(db, removed)).toThrow(/boom/)
    expect(snapshot()).toEqual(before)
  })
  test('ids ocupados por outro parcelamento: ids novos, o grupo original de cada um, e os dois continuam separados', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const removed = removeGroup(db, first.id)
    const other = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 6_000, installments: 3 })
    const otherRows = group(other)
    expect(other.id).toBe(first.id) // o SQLite reaproveita o maior id apagado...
    expect(other.installment!.group).not.toBe(first.installment!.group) // ...mas o número de grupo não
    const back = restoreMany(db, removed)
    expect(back.map((r) => r.id)).not.toContain(first.id)
    expect(back.map((r) => ({ ...r, id: 0 }))).toEqual(removed.map((r) => ({ ...r, id: 0 })))
    expect(group(first).map((r) => r.id)).toEqual(back.map((r) => r.id))
    expect(group(other)).toEqual(otherRows)
  })
  test('id da parcela 1 tomado por uma compra à vista: as outras mantêm os ids e todas o grupo original', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const removed = removeGroup(db, first.id)
    const [a, b, c] = removed.map((r) => r.id)
    const avulsa = createTransaction(db, { ...compra, amountCents: 777 })
    expect(avulsa.id).toBe(a)
    const back = restoreMany(db, removed)
    expect(back.map((r) => r.id)).toEqual([back[0].id, b, c])
    expect(back[0].id).not.toBe(a)
    expect(back.map((r) => ({ ...r, id: 0 }))).toEqual(removed.map((r) => ({ ...r, id: 0 })))
    expect(allTransactions(db).find((r) => r.id === a)).toEqual(avulsa)
  })
  test('grupo apagado, outro reaproveita os ids e perde a parcela 1, o primeiro volta: dois grupos separados e completos', () => {
    const g = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const gRows = group(g)
    const removed = removeGroup(db, g.id)
    const h = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 4_000, installments: 2, description: 'H' })
    expect(group(h).map((r) => r.id)).toEqual([gRows[0].id, gRows[1].id])
    const h2 = groupRow(h, 2)
    removeTransaction(db, h.id) // H#1 sozinha
    const back = restoreMany(db, removed)
    expect(group(g).map((r) => [r.id, r.description, r.installment!.number])).toEqual(
      back.map((r) => [r.id, compra.description, r.installment!.number]))
    expect(group(g).map((r) => ({ ...r, id: 0 }))).toEqual(gRows.map((r) => ({ ...r, id: 0 })))
    expect(group(h)).toEqual([h2])
    removeGroup(db, h2.id)
    expect(group(g)).toHaveLength(3)
    expect(moveToInvoice(db, back[0].id, 1)).toHaveLength(3)
  })
  test.each([['3 antes de 1', [1, 0]], ['1 antes de 3', [0, 1]]])(
    'parcela 1 apagada sozinha e as outras depois; desfazer (%s) volta a um grupo igual ao original', (_, order) => {
      const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
      const all = group(first)
      const one = removeTransaction(db, first.id)
      const rest = removeGroup(db, all[1].id)
      const undo = [() => restoreTransaction(db, one), () => restoreMany(db, rest)]
      for (const k of order) undo[k]()
      expect(group(first)).toEqual(all)
    })
  test('desfazer duas vezes o mesmo pacote não duplica: pagamento e parcelas', () => {
    const first = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const removed = removeGroup(db, first.id)
    const back = restoreMany(db, removed)
    expect(restoreMany(db, removed)).toEqual(back)
    expect(restoreTransaction(db, removed[1])).toEqual(back[1])
    const dez = ensureInvoice(db, cartao.id, '2026-12')
    const gone = removeTransaction(db, payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 100, date: '2026-12-01' }, '2026-12-15').id)
    const p = restoreTransaction(db, gone)
    expect(restoreTransaction(db, gone)).toEqual(p)
    expect(count('transactions')).toBe(4)
    expect(viewOf('2026-12', '2026-12-15').paymentsCents).toBe(100)
  })
  test('id ocupado por outra linha diferente: volta com id novo, como antes', () => {
    const t = createTransaction(db, { ...compra, date: '2026-12-12' })
    const gone = removeTransaction(db, t.id)
    const other = createTransaction(db, { ...compra, date: '2026-12-12', amountCents: 5 })
    expect(other.id).toBe(t.id)
    expect(restoreTransaction(db, gone).id).not.toBe(t.id)
    expect(count('transactions')).toBe(2)
  })
  test('fatura ou cartão que não existem mais são recusados com código, não com erro do banco', () => {
    const t = createTransaction(db, { ...compra, date: '2026-12-12' })
    const gone = removeTransaction(db, t.id)
    db.run('DELETE FROM invoices WHERE id = ?', gone.invoiceId)
    expect(codesOf(() => restoreTransaction(db, gone))).toEqual(['fatura'])
    expect(codesOf(() => restoreTransaction(db, { ...gone, invoiceId: null }))).toEqual(['fatura'])
    db.run('DELETE FROM invoices WHERE card_id = ?', cartao.id)
    db.run('DELETE FROM cards WHERE id = ?', cartao.id)
    expect(codesOf(() => restoreTransaction(db, gone))).toContain('cartao')
    expect(count('transactions')).toBe(0)
  })
  test('fatura de outro cartão, parcela malformada ou "movida" sem fatura são recusadas', () => {
    const outro = createCard(db, { name: 'Inter', limitCents: 0, closingDay: 20, dueDay: 28, payAccountId: null, artKey: null })
    const deOutro = ensureInvoice(db, outro.id, '2026-12')
    const t = createTransaction(db, { ...compra, date: '2026-12-15', amountCents: 9_000, installments: 3 })
    const gone = removeTransaction(db, t.id)
    expect(codesOf(() => restoreTransaction(db, { ...gone, invoiceId: deOutro.id }))).toEqual(['fatura'])
    expect(codesOf(() => restoreTransaction(db, { ...gone, installment: { group: t.id, number: 4, count: 3 } }))).toEqual(['parcelas'])
    expect(codesOf(() => restoreTransaction(db, { ...gone, installment: { group: t.id, number: 1, count: 25 } }))).toEqual(['parcelas'])
    const d = removeTransaction(db, createTransaction(db, env.despesa).id)
    expect(codesOf(() => restoreTransaction(db, { ...d, invoiceMoved: true }))).toEqual(['fatura'])
    expect(codesOf(() => restoreTransaction(db, { ...d, installment: { group: 1, number: 1, count: 2 } }))).toEqual(['parcelas'])
  })
  test('ocorrência de recorrência volta junto; se a recorrência sumiu, volta sem ela', () => {
    db.run(`INSERT INTO recurrences (id, kind, account_id, category_id, description, unit, start_date)
      VALUES (7, 'despesa', ?, ?, 'Luz', 'mes', '2026-12-01')`, conta.id, env.mercado.id)
    const t = createTransaction(db, env.despesa)
    db.run(`UPDATE transactions SET recurrence_id = 7, recurrence_date = '2026-12-01' WHERE id = ?`, t.id)
    const gone = removeTransaction(db, t.id)
    expect(gone.recurrence).toEqual({ id: 7, date: '2026-12-01' })
    expect(restoreTransaction(db, gone)).toEqual(gone)
    removeTransaction(db, t.id)
    db.run('DELETE FROM recurrences WHERE id = 7')
    expect(restoreTransaction(db, gone)).toEqual({ ...gone, recurrence: null })
  })
  test('pagamento com fatura apagada ou conta inexistente é recusado ao desfazer', () => {
    const dez = ensureInvoice(db, cartao.id, '2026-12')
    const p = payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 100, date: '2026-12-01' }, '2026-12-15')
    const gone = removeTransaction(db, p.id)
    expect(codesOf(() => restoreTransaction(db, { ...gone, accountId: 99_999 }))).toEqual(['conta'])
    db.run('DELETE FROM invoices WHERE id = ?', dez.id)
    expect(codesOf(() => restoreTransaction(db, gone))).toEqual(['fatura'])
  })
})

// ---- Pagamento ----

describe('pagamento', () => {
  const setup = () => {
    // compra de 30.000 em 05/12 (fatura de dezembro, fecha 10/12, vence 20/12); hoje, 15/12
    const c = createTransaction(db, { ...compra, date: '2026-12-05' })
    return { c, dez: listInvoices(db, cartao.id).find((i) => i.closeMonth === '2026-12')! }
  }
  const owed = (asOf: string) =>
    cardPosition(listCards(db)[0], listInvoices(db, cartao.id), cardFlows(db, asOf), asOf).owedCents
  const netWorth = (asOf: string) => totalBalance(listAccounts(db), allTransactions(db), asOf) - owed(asOf)

  test('conta cai o valor, o devido cai o mesmo, o patrimônio não muda e nada vira despesa', () => {
    const { dez } = setup()
    const range = { from: '2026-12-01', to: '2026-12-31' }
    const spendingBefore = spendingByCategory(allTransactions(db), listCategories(db), range)
    expect([owed('2026-12-15'), netWorth('2026-12-15')]).toEqual([30_000, -30_000])
    const p = payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 10_000, date: '2026-12-15' }, '2026-12-15')
    expect(p).toMatchObject({ description: `Pagamento da fatura · ${cartao.name}`, categoryId: null, tags: [], destAccountId: null })
    expect(accountBalance(conta, allTransactions(db), '2026-12-15')).toBe(-10_000)
    expect([owed('2026-12-15'), netWorth('2026-12-15')]).toEqual([20_000, -30_000])
    expect(periodSummary(allTransactions(db), range)).toEqual({ incomeCents: 0, expenseCents: 30_000 })
    expect(spendingByCategory(allTransactions(db), listCategories(db), range)).toEqual(spendingBefore)
    expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ paymentsCents: 10_000, remainingCents: 20_000, state: 'fechada' })
  })
  test('pagar a mais é aceito e o crédito passa para a fatura seguinte', () => {
    const { dez } = setup()
    payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 35_000, date: '2026-12-15' }, '2026-12-15')
    ensureInvoice(db, cartao.id, '2027-01')
    expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ remainingCents: -5_000, state: 'paga' })
    expect(viewOf('2027-01', '2026-12-15')).toMatchObject({ previousCents: -5_000, remainingCents: -5_000 })
  })
  test('pagar, editar uma compra e desfazer uma exclusão são tudo ou nada', () => {
    const { c, dez } = setup()
    const gone = removeTransaction(db, createTransaction(db, { ...compra, tags: ['x'] }).id)
    const before = snapshot()
    boom('AFTER INSERT ON transactions WHEN NEW.dest_card_id IS NOT NULL')
    expect(() => payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 1, date: '2026-12-15' }, '2026-12-15')).toThrow(/boom/)
    db.exec('DROP TRIGGER boom')
    boom('BEFORE INSERT ON transaction_tags')
    expect(() => updateTransaction(db, c.id, { ...compra, date: '2026-12-12', tags: ['y'] })).toThrow(/boom/)
    expect(() => restoreTransaction(db, gone)).toThrow(/boom/)
    expect(snapshot()).toEqual(before)
  })
  test('cartão arquivado ainda recebe pagamento; data passada vale', () => {
    const { dez } = setup()
    updateCard(db, cartao.id, { archived: true }, '2026-12-15')
    const p = payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 1, date: '2026-11-30' }, '2026-12-15')
    expect(p.date).toBe('2026-11-30')
  })
  test('fatura padrão: a fechada mais recente com saldo; senão a aberta', () => {
    const { dez } = setup()
    expect(paymentInvoiceFor(db, cartao.id, '2026-12-15').id).toBe(dez.id)
    payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 30_000, date: '2026-12-15' }, '2026-12-15')
    expect(paymentInvoiceFor(db, cartao.id, '2026-12-15').closeMonth).toBe('2027-01')
    expect(paymentInvoiceFor(db, cartao.id, '2026-12-05').id).toBe(dez.id) // antes do fechamento, a de dezembro é a aberta
  })
  test('fatura padrão: de duas fechadas sem pagamento, a mais recente (o total dela já traz o resto da outra)', () => {
    const { dez } = setup()
    const nov = createTransaction(db, { ...compra, date: '2026-11-05' })
    expect(paymentInvoiceFor(db, cartao.id, '2026-12-15').id).toBe(dez.id)
    expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ previousCents: 30_000, remainingCents: 60_000, rolledOver: false })
    expect(viewOf('2026-11', '2026-12-15')).toMatchObject({ rolledOver: true, rolledToMonth: '2026-12', state: 'fechada' })
    payInvoice(db, { cardId: cartao.id, invoiceId: dez.id, accountId: conta.id, amountCents: 60_000, date: '2026-12-15' }, '2026-12-15')
    expect(paymentInvoiceFor(db, cartao.id, '2026-12-15').closeMonth).toBe('2027-01')
  })
  test('fatura padrão: fechada com crédito é pulada', () => {
    const nov = createTransaction(db, { ...compra, date: '2026-11-05' })
    payInvoice(db, { cardId: cartao.id, invoiceId: nov.invoiceId!, accountId: conta.id, amountCents: 40_000, date: '2026-12-01' }, '2026-12-15')
    ensureInvoice(db, cartao.id, '2026-12') // fechada, sem compras: o crédito de 10.000 passa por ela
    expect(viewOf('2026-12', '2026-12-15')).toMatchObject({ remainingCents: -10_000, state: 'paga' })
    expect(paymentInvoiceFor(db, cartao.id, '2026-12-15').closeMonth).toBe('2027-01')
  })
})

// ---- Lista ----

describe('lista por cartão e por fatura', () => {
  test('cardId casa compras e pagamentos; invoiceId só os da fatura; contas ficam de fora', () => {
    createTransaction(db, env.despesa)
    const c = createTransaction(db, { ...compra, date: '2026-12-05' })
    const j = createTransaction(db, { ...compra, date: '2026-12-12' })
    const p = payInvoice(db, { cardId: cartao.id, invoiceId: c.invoiceId!, accountId: conta.id, amountCents: 100, date: '2026-12-15' }, '2026-12-15')
    expect(listTransactions(db, { cardId: cartao.id }).rows.map((r) => r.id)).toEqual([p.id, j.id, c.id])
    expect(listTransactions(db, { invoiceId: c.invoiceId! }).rows.map((r) => r.id)).toEqual([p.id, c.id])
    expect(listTransactions(db, { cardId: cartao.id, limit: 1, offset: 1 })).toEqual({ rows: [j], total: 3 })
    expect(listTransactions(db, { accountId: conta.id }).rows.map((r) => r.kind)).toEqual(['transferencia', 'despesa'])
  })
})
