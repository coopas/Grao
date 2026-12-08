import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Db } from '../../../src/main/db/connection'
import { makeEnv } from './fixtures'
import {
  ATTENTION_REASON, changeAmount, createRecurrence, endRecurrence, fromTransaction, generateDue, listRecurrences,
  prepareArchive, prepareUnarchive, removeRecurrence, repairRecurrence, restoreRecurrence, runGeneration, setPaused,
  settleOccurrence, updateRecurrence
} from '../../../src/main/repo/recurrences'
import { getSetting, setSetting } from '../../../src/main/repo/settings'
import { AmountDateError } from '../../../src/shared/validate'
import { monthlyTotal } from '../../../src/core/recurrence'
import { allTransactions, createTransaction, updateTransaction } from '../../../src/main/repo/transactions'
import { updateAccount } from '../../../src/main/repo/accounts'
import { listInvoices, updateCard } from '../../../src/main/repo/cards'
import { listCategories, setCategoryArchived } from '../../../src/main/repo/categories'
import { ValidationError } from '../../../src/shared/validate'
import type { Recurrence, RecurrenceInput, Transaction, TransactionInput } from '../../../src/shared/types'

let env: ReturnType<typeof makeEnv>
let db: Db
let conta: ReturnType<typeof makeEnv>['conta']
let cartao: ReturnType<typeof makeEnv>['cartao']
let despesa: TransactionInput
let internet: RecurrenceInput
let streaming: RecurrenceInput

beforeEach(() => {
  env = makeEnv()
  ;({ db, conta, cartao, despesa } = env)
  const cats = listCategories(db)
  const cat = (name: string) => cats.find((c) => c.name === name && c.kind === 'despesa')!
  internet = {
    kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: cat('Internet e telefone').id,
    description: 'Internet', notes: '', unit: 'mes', every: 1, startDate: '2026-12-05', endDate: null, auto: true, amountCents: 9_990
  }
  streaming = {
    kind: 'despesa', accountId: null, cardId: null, destAccountId: null, categoryId: cat('Assinaturas').id,
    description: 'Streaming', notes: '', unit: 'mes', every: 1, startDate: '2027-01-05', endDate: null, auto: true, amountCents: 5_590
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
})

/** Linhas da recorrência, pela data da ocorrência. */
const rowsOf = (r: Recurrence): Transaction[] =>
  allTransactions(db).filter((t) => t.recurrence?.id === r.id)
    .sort((a, b) => (a.recurrence!.date === b.recurrence!.date ? a.id - b.id : a.recurrence!.date < b.recurrence!.date ? -1 : 1))
const view = (r: Recurrence, today: string) => listRecurrences(db, today).find((v) => v.id === r.id)!
const invoiceOf = (t: Transaction) => listInvoices(db, t.cardId!).find((i) => i.id === t.invoiceId)!
const asInput = (t: Transaction): TransactionInput => ({
  kind: t.kind, status: t.status, date: t.date, amountCents: t.amountCents, accountId: t.accountId, cardId: t.cardId,
  destAccountId: t.destAccountId, categoryId: t.categoryId, description: t.description, notes: t.notes, tags: t.tags
})
const cursorOf = (r: Recurrence) =>
  db.get<{ g: string | null }>('SELECT generated_through AS g FROM recurrences WHERE id = ?', r.id)!.g
const codes = (fn: () => unknown): string[] => {
  try {
    fn()
  } catch (e) {
    if (e instanceof ValidationError) return e.codes
    throw e
  }
  throw new Error('não lançou')
}

describe('plano (passos da tarefa)', () => {
  test('três meses fechado: três cobranças automáticas pagas, cada uma na sua data, no saldo', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2026-09-05', auto: true }, '2026-09-30')
    expect(generateDue(db, '2026-12-31')).toBe(3)
    expect(rowsOf(r).map(t => [t.date, t.status])).toEqual([['2026-09-05', 'pago'], ['2026-10-05', 'pago'], ['2026-11-05', 'pago'], ['2026-12-05', 'pago']])
    expect(generateDue(db, '2026-12-31')).toBe(0)
  })
  test('relógio voltado e depois certo: nenhuma duplicada', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2026-12-05' }, '2026-12-31')
    generateDue(db, '2026-12-20'); generateDue(db, '2026-12-31')
    expect(rowsOf(r)).toHaveLength(1)
  })
  test('sem "automático" nasce pendente na data e nunca no futuro', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2026-12-05', auto: false }, '2026-12-01')
    expect(rowsOf(r)).toEqual([])
    generateDue(db, '2026-12-05'); expect(rowsOf(r).map(t => t.status)).toEqual(['pendente'])
  })
  test('no cartão: fechamento depois do dia da cobrança fica na fatura do mês; antes, na seguinte', () => {
    const dia5 = createRecurrence(db, { ...streaming, cardId: cartao.id, startDate: '2027-01-05' }, '2027-01-05')
    const dia15 = createRecurrence(db, { ...streaming, cardId: cartao.id, startDate: '2027-01-15' }, '2027-01-15')
    expect(invoiceOf(rowsOf(dia5)[0]).closeMonth).toBe('2027-01')
    expect(invoiceOf(rowsOf(dia15)[0]).closeMonth).toBe('2027-02')
    expect(rowsOf(dia5)[0]).toMatchObject({ status: 'pago', accountId: null })
  })
  test('cartão sempre automático', () => expect(createRecurrence(db, { ...streaming, cardId: cartao.id, auto: false }, '2027-01-01').auto).toBe(true))
  test('pausar no meio do mês e retomar', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2026-10-20' }, '2026-10-20')
    setPaused(db, r.id, true, '2027-01-15'); generateDue(db, '2027-01-25'); setPaused(db, r.id, false, '2027-01-25')
    generateDue(db, '2027-02-20')
    expect(rowsOf(r).map(t => t.date)).not.toContain('2027-01-20')
    expect(rowsOf(r).map(t => t.date)).toContain('2027-02-20')
  })
  test('encerrar com um pendente em aberto: ele continua pendente e nada novo vem', () => {
    const r = createRecurrence(db, { ...internet, auto: false, startDate: '2027-01-05' }, '2027-01-10')
    endRecurrence(db, r.id, '2027-01-10', '2027-01-10'); generateDue(db, '2027-03-31')
    expect(rowsOf(r).map(t => [t.date, t.status])).toEqual([['2027-01-05', 'pendente']])
    expect(view(r, '2027-03-31')).toMatchObject({ state: 'encerrada', nextDate: null })
  })
  test('conta arquivada: pausa com o motivo, não cobra, e volta só na próxima depois de desarquivar', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2026-12-05' }, '2026-12-05')
    updateAccount(db, conta.id, { archived: true })
    expect(generateDue(db, '2027-02-10')).toBe(0)
    expect(view(r, '2027-02-10')).toMatchObject({ state: 'pausada', pausedReason: 'A conta Conta está arquivada.' })
    updateAccount(db, conta.id, { archived: false }); generateDue(db, '2027-03-05')
    expect(rowsOf(r).map(t => t.date)).toEqual(['2026-12-05', '2027-03-05'])
  })
  test('mudar o valor a partir de uma data não reescreve o que já foi cobrado', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2026-12-05', amountCents: 9_990 }, '2027-01-05')
    changeAmount(db, r.id, '2027-01-06', 10_990); generateDue(db, '2027-02-05')   // depois da última cobrança feita
    expect(rowsOf(r).map(t => t.amountCents)).toEqual([9_990, 9_990, 10_990])   // a de 05/01 já existia
  })
  test('pagar antes do dia uma ocorrência ainda não gerada não duplica depois', () => {
    const r = createRecurrence(db, { ...internet, auto: false, startDate: '2027-01-05' }, '2026-12-20')
    settleOccurrence(db, r.id, '2027-01-05', { date: '2026-12-20', accountId: conta.id }, '2026-12-20')
    generateDue(db, '2027-01-10')
    expect(rowsOf(r).map(t => [t.date, t.status, t.recurrence!.date])).toEqual([['2026-12-20', 'pago', '2027-01-05']])
    expect(() => settleOccurrence(db, r.id, '2027-01-05', { date: '2027-01-10', accountId: conta.id }, '2027-01-10')).toThrow(ValidationError)
  })
  test('excluir apagando os não pagos e desfazer com a conta arquivada no meio', () => {
    const r = createRecurrence(db, { ...internet, auto: false, startDate: '2026-11-05' }, '2026-12-10')   // pendentes 05/11 e 05/12
    const nov = rowsOf(r)[0]; updateTransaction(db, nov.id, { ...asInput(nov), status: 'pago' })
    const removal = removeRecurrence(db, r.id, true)
    expect([removal.removed.length, removal.unlinked.length]).toEqual([1, 1])
    updateAccount(db, conta.id, { archived: true })
    restoreRecurrence(db, removal)
    expect(rowsOf(r).map(t => [t.date, t.status])).toEqual([['2026-11-05', 'pago'], ['2026-12-05', 'pendente']])
    expect(generateDue(db, '2026-12-10')).toBe(0)
  })
  test('"Repetir todo mês" a partir de um lançamento não duplica o mês dele', () => {
    const t = createTransaction(db, { ...despesa, date: '2026-12-10', description: 'Internet' })
    const r = fromTransaction(db, t.id, true, '2026-12-10'); generateDue(db, '2027-01-10')
    expect(rowsOf(r).map(x => x.date)).toEqual(['2026-12-10', '2027-01-10'])
  })
  test('início mais de um ano no passado é recusado', () => expect(() => createRecurrence(db, { ...internet, startDate: '2025-12-01' }, '2026-12-10')).toThrow(ValidationError))
})

describe('linhas e cursor juntos', () => {
  test('cursor que não grava: nenhuma linha fica (sem duplicar depois)', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    db.exec(`CREATE TRIGGER falha_cursor BEFORE UPDATE OF generated_through ON recurrences
             BEGIN SELECT RAISE(ABORT, 'falha forçada'); END`)
    const s = runGeneration(db, '2027-03-10')
    expect(s.created).toBe(0)
    expect(s.failed.map((f) => f.id)).toEqual([r.id])
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05'])
    expect(cursorOf(r)).toBe('2026-12-10')
    db.exec('DROP TRIGGER falha_cursor')
    expect(generateDue(db, '2027-03-10')).toBe(3)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05'])
  })
  test('linha que não grava no meio da passada: o cursor não anda, nada pela metade, e as outras recorrências seguem', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    const outra = createRecurrence(db, { ...internet, description: 'Celular', startDate: '2026-12-08' }, '2026-12-10')
    db.exec(`CREATE TRIGGER falha_linha BEFORE INSERT ON transactions
             WHEN NEW.recurrence_id = ${r.id} AND NEW.recurrence_date = '2027-02-05'
             BEGIN SELECT RAISE(ABORT, 'falha forçada'); END`)
    expect(generateDue(db, '2027-03-10')).toBe(3) // as três da outra
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05'])
    expect(cursorOf(r)).toBe('2026-12-10')
    expect(rowsOf(outra).map((t) => t.date)).toEqual(['2026-12-08', '2027-01-08', '2027-02-08', '2027-03-08'])
    expect(console.error).toHaveBeenCalled()
    db.exec('DROP TRIGGER falha_linha')
    expect(generateDue(db, '2027-03-10')).toBe(3)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05'])
  })
  test('ocorrência que já tem linha (índice único): pulada, sem erro, e o resto entra', () => {
    const r = createRecurrence(db, internet, '2027-01-10') // 05/12 e 05/01
    db.run('UPDATE recurrences SET generated_through = ? WHERE id = ?', '2026-11-30', r.id) // cursor atrasado
    const s = runGeneration(db, '2027-02-10')
    expect([s.created, s.failed]).toEqual([1, []])
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05'])
    expect(cursorOf(r)).toBe('2027-02-10')
  })
  test('cursor inválido no banco: registrado como falha, mantido, nada criado e nenhum cursor inválido gravado', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    db.exec('PRAGMA ignore_check_constraints = ON')
    db.run('UPDATE recurrences SET generated_through = ? WHERE id = ?', '2026-13-45', r.id)
    db.exec('PRAGMA ignore_check_constraints = OFF')
    const s = runGeneration(db, '2027-03-10')
    expect(s.created).toBe(0)
    expect(s.blocked).toEqual([{ id: r.id, reason: ATTENTION_REASON }])
    expect(cursorOf(r)).toBe('2026-13-45')
    expect(rowsOf(r)).toHaveLength(1)
    expect(console.error).toHaveBeenCalled()
  })
  test('"hoje" inválido não grava nada e não lança', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    expect(runGeneration(db, '2027-02-30')).toMatchObject({ created: 0 })
    expect(generateDue(db, 'lixo')).toBe(0)
    expect(cursorOf(r)).toBe('2026-12-10')
  })
  test('nada a fazer custa poucas consultas, as mesmas para 3 ou 300 recorrências', () => {
    const counted = (d: Db) => {
      let n = 0
      const wrap: Db = {
        ...d,
        run: (sql, ...p) => { n++; return d.run(sql, ...p) },
        get: (sql, ...p) => { n++; return d.get(sql, ...p) },
        all: (sql, ...p) => { n++; return d.all(sql, ...p) },
        exec: (sql) => { n++; d.exec(sql) }
      }
      return { wrap, count: () => n }
    }
    for (let k = 0; k < 3; k++) createRecurrence(db, { ...internet, description: `R${k}` }, '2027-01-10')
    const few = counted(db)
    expect(generateDue(few.wrap, '2027-01-10')).toBe(0)
    for (let k = 3; k < 300; k++) createRecurrence(db, { ...internet, description: `R${k}`, startDate: '2027-01-02' }, '2027-01-10')
    const many = counted(db)
    expect(generateDue(many.wrap, '2027-01-10')).toBe(0)
    expect(few.count()).toBeLessThanOrEqual(2)
    expect(many.count()).toBe(few.count())
    // Primeira passada de um dia novo: uma escrita de cursor por recorrência, mais três por cobrança criada.
    const noCharge = counted(db)
    expect(generateDue(noCharge.wrap, '2027-01-11')).toBe(0)
    expect(noCharge.count()).toBe(300 + 6)
    for (let k = 0; k < 300; k++) createRecurrence(db, { ...internet, description: `S${k}`, startDate: '2027-01-12' }, '2027-01-11')
    const charging = counted(db)
    expect(generateDue(charging.wrap, '2027-01-12')).toBe(300)
    expect(charging.count()).toBe(300 + 300 * 3 + 6)
  })
})

describe('agenda nos casos do dia a dia', () => {
  test('relógio voltado depois de gerar: não duplica, o cursor não volta, e nada é pulado depois', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    expect(generateDue(db, '2027-01-10')).toBe(1)
    expect(generateDue(db, '2026-12-20')).toBe(0)
    expect(cursorOf(r)).toBe('2027-01-10')
    expect(generateDue(db, '2027-02-10')).toBe(1)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05'])
  })
  test('conta fixa no dia 31: mês de 30 dias e fevereiro usam o último dia', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2027-01-31' }, '2027-01-31')
    expect(generateDue(db, '2027-05-01')).toBe(3)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
  })
  test('no cartão: cada cobrança mensal entra na fatura da sua data', () => {
    const r = createRecurrence(db, { ...streaming, cardId: cartao.id, startDate: '2027-01-15' }, '2027-01-15')
    generateDue(db, '2027-03-20')
    expect(rowsOf(r).map((t) => [t.date, invoiceOf(t).closeMonth, t.status])).toEqual([
      ['2027-01-15', '2027-02', 'pago'], ['2027-02-15', '2027-03', 'pago'], ['2027-03-15', '2027-04', 'pago']
    ])
  })
  test('pausar no dia de uma cobrança: ela entra; as do período pausado nunca; a do dia da retomada entra', () => {
    const r = createRecurrence(db, { ...internet, unit: 'dia', every: 5, startDate: '2027-03-10' }, '2027-03-10')
    setPaused(db, r.id, true, '2027-03-10')
    generateDue(db, '2027-03-15'); generateDue(db, '2027-03-20'); generateDue(db, '2027-03-25')
    expect(view(r, '2027-03-25')).toMatchObject({ state: 'pausada', pausedReason: null })
    setPaused(db, r.id, false, '2027-03-25')
    generateDue(db, '2027-03-31')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2027-03-10', '2027-03-25', '2027-03-30'])
  })
  test('pausar gera antes o que já venceu', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    setPaused(db, r.id, true, '2027-02-10')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05'])
    expect(generateDue(db, '2027-05-10')).toBe(0)
  })
  test('cartão arquivado: pausa com o motivo, nada cobrado, e volta no dia em que desarquiva', () => {
    const r = createRecurrence(db, { ...streaming, cardId: cartao.id, startDate: '2027-01-05' }, '2027-01-05')
    updateCard(db, cartao.id, { archived: true }, '2027-01-06')
    expect(generateDue(db, '2027-01-20')).toBe(0)
    expect(cursorOf(r)).toBe('2027-01-20') // dia sem cobrança: em dia, nada a reler
    expect(generateDue(db, '2027-02-05')).toBe(0)
    expect(cursorOf(r)).toBe('2027-02-04') // dia de cobrança: segura hoje
    expect(view(r, '2027-02-05')).toMatchObject({ state: 'pausada', pausedReason: 'O cartão Nubank está arquivado.' })
    const s = runGeneration(db, '2027-03-05')
    expect(s.blocked).toEqual([{ id: r.id, reason: 'O cartão Nubank está arquivado.' }])
    updateCard(db, cartao.id, { archived: false }, '2027-03-05')
    expect(generateDue(db, '2027-03-05')).toBe(1)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2027-01-05', '2027-03-05'])
  })
  test('categoria arquivada também pausa com o motivo', () => {
    const r = createRecurrence(db, internet, '2026-12-05')
    setCategoryArchived(db, internet.categoryId!, true)
    expect(generateDue(db, '2027-01-10')).toBe(0)
    expect(view(r, '2027-01-10').pausedReason).toBe('A categoria Internet e telefone está arquivada.')
  })
  test('transferência sem "automático": pendente na data, da conta para o destino', () => {
    const r = createRecurrence(db, {
      ...internet, kind: 'transferencia', destAccountId: env.destino.id, categoryId: null, description: 'Reserva', auto: false
    }, '2026-12-05')
    expect(rowsOf(r)).toMatchObject([{ kind: 'transferencia', status: 'pendente', accountId: conta.id, destAccountId: env.destino.id }])
  })
  test('início no passado (até um ano) cria as cobranças passadas', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2025-12-09', auto: false }, '2026-12-10')
    expect(rowsOf(r)).toHaveLength(13)
    expect(rowsOf(r).every((t) => t.status === 'pendente')).toBe(true)
  })
})

describe('editar, encerrar, valor', () => {
  test('editar muda só o que vem depois; o início só muda se nada foi gerado', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    updateRecurrence(db, r.id, { ...internet, description: 'Fibra' }, '2026-12-10')
    generateDue(db, '2027-01-10')
    expect(rowsOf(r).map((t) => t.description)).toEqual(['Internet', 'Fibra'])
    expect(codes(() => updateRecurrence(db, r.id, { ...internet, startDate: '2026-12-06' }, '2027-01-10'))).toEqual(['inicio'])
    const futura = createRecurrence(db, { ...internet, startDate: '2027-03-01' }, '2027-01-10')
    expect(updateRecurrence(db, futura.id, { ...internet, startDate: '2026-12-20' }, '2027-01-10').startDate).toBe('2026-12-20')
    expect(rowsOf(futura).map((t) => t.date)).toEqual(['2026-12-20'])
  })
  test('editar para um início mais de um ano antes é recusado', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2027-03-01' }, '2027-01-10')
    expect(codes(() => updateRecurrence(db, r.id, { ...internet, startDate: '2026-01-01' }, '2027-01-10'))).toEqual(['inicio'])
  })
  test('encerrar exige data de ontem em diante; reativar volta a cobrar só dali para a frente', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    expect(codes(() => endRecurrence(db, r.id, '2026-12-08', '2026-12-10'))).toEqual(['fim'])
    endRecurrence(db, r.id, '2026-12-09', '2026-12-10')
    generateDue(db, '2027-02-05')
    endRecurrence(db, r.id, null, '2027-02-05')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-02-05'])
    expect(view(r, '2027-02-05')).toMatchObject({ state: 'ativa', endDate: null, nextDate: '2027-03-05' })
  })
  test('valor novo a partir de uma data, e o valor atual na lista', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    changeAmount(db, r.id, '2027-03-01', 12_000)
    expect(view(r, '2027-02-28').currentAmountCents).toBe(9_990)
    expect(view(r, '2027-03-01').currentAmountCents).toBe(12_000)
    expect(codes(() => changeAmount(db, r.id, '2027-03-01', 0))).toEqual(['valor'])
    expect(codes(() => changeAmount(db, r.id, '2026-12-04', 100))).toEqual(['valor-data'])
  })
  test('valor novo só depois da última cobrança feita: no cursor ou antes é recusado e nada muda', () => {
    const r = createRecurrence(db, internet, '2026-12-10') // cursor 10/12
    for (const d of ['2026-12-05', '2026-12-10']) expect(codes(() => changeAmount(db, r.id, d, 100))).toEqual(['valor-data'])
    expect(view(r, '2026-12-10').amounts).toEqual([{ fromDate: '2026-12-05', amountCents: 9_990 }])
    expect(changeAmount(db, r.id, '2026-12-11', 100).amounts).toEqual([
      { fromDate: '2026-12-05', amountCents: 9_990 }, { fromDate: '2026-12-11', amountCents: 100 }
    ])
  })
  test('junho pago antes em março: valor novo a partir de abril é aceito; abril e maio no preço novo, junho fica como foi pago', () => {
    const r = createRecurrence(db, { ...internet, auto: false, startDate: '2027-03-05' }, '2027-03-10')
    settleOccurrence(db, r.id, '2027-06-05', { date: '2027-03-10', accountId: conta.id }, '2027-03-10')
    changeAmount(db, r.id, '2027-04-01', 12_000)
    generateDue(db, '2027-06-10')
    expect(rowsOf(r).map((t) => [t.recurrence!.date, t.amountCents])).toEqual([
      ['2027-03-05', 9_990], ['2027-04-05', 12_000], ['2027-05-05', 12_000], ['2027-06-05', 9_990]
    ])
  })
  test('recusa diz a partir de quando um valor novo é aceito', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    let err: unknown
    try { changeAmount(db, r.id, '2026-12-10', 100) } catch (e) { err = e }
    expect(err).toBeInstanceOf(AmountDateError)
    expect(err).toBeInstanceOf(ValidationError)
    expect(err).toMatchObject({ codes: ['valor-data'], firstAllowed: '2026-12-11' })
    expect(codes(() => changeAmount(db, r.id, '2026-12-10', 0))).toEqual(['valor-data', 'valor'])
  })
  test('início ainda no futuro: o passo da data de início pode ser trocado', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2027-02-05' }, '2026-12-10')
    expect(changeAmount(db, r.id, '2027-02-05', 12_345).amounts).toEqual([{ fromDate: '2027-02-05', amountCents: 12_345 }])
    expect(codes(() => changeAmount(db, r.id, '2027-02-04', 1))).toEqual(['valor-data'])
  })
  test('total do mês depois de mudar o preço no meio do mês = linhas feitas + as que faltam no preço novo', () => {
    const r = createRecurrence(db, { ...internet, unit: 'semana', startDate: '2027-03-01' }, '2027-03-10') // 01 e 08 feitas
    const changed = changeAmount(db, r.id, '2027-03-11', 12_000)
    const made = rowsOf(r).reduce((n, t) => n + t.amountCents, 0)
    const total = monthlyTotal([{ schedule: { unit: 'semana', every: 1, startDate: '2027-03-01', endDate: null }, amounts: changed.amounts, active: true }], '2027-03')
    expect(total).toBe(made + 3 * 12_000)
    generateDue(db, '2027-03-31')
    expect(rowsOf(r).reduce((n, t) => n + t.amountCents, 0)).toBe(total)
  })
  test('pagar antes usa o preço em vigor na data da ocorrência', () => {
    const r = createRecurrence(db, { ...internet, auto: false }, '2026-12-10')
    changeAmount(db, r.id, '2027-02-01', 11_000)
    expect(settleOccurrence(db, r.id, '2027-01-05', { date: '2026-12-10', accountId: conta.id }, '2026-12-10').amountCents).toBe(9_990)
    expect(settleOccurrence(db, r.id, '2027-02-05', { date: '2026-12-10', accountId: conta.id }, '2026-12-10').amountCents).toBe(11_000)
  })
  test('editar a data final segue a regra de encerrar; reativar pela edição não cobra o período encerrado', () => {
    const r = createRecurrence(db, internet, '2027-01-10') // 05/12 e 05/01
    expect(codes(() => updateRecurrence(db, r.id, { ...internet, endDate: '2027-01-08' }, '2027-01-10'))).toEqual(['fim'])
    updateRecurrence(db, r.id, { ...internet, endDate: '2027-01-09' }, '2027-01-10')
    expect(view(r, '2027-01-10').state).toBe('encerrada')
    updateRecurrence(db, r.id, { ...internet, endDate: null }, '2027-02-10')
    generateDue(db, '2027-02-10')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05'])
    expect(view(r, '2027-02-10')).toMatchObject({ state: 'ativa', nextDate: '2027-03-05' })
  })
  test('reativar gera antes o que faltava até o fim antigo', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    endRecurrence(db, r.id, '2027-01-20', '2026-12-10') // nenhuma geração até 10/02
    endRecurrence(db, r.id, null, '2027-02-10')
    generateDue(db, '2027-03-05')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05', '2027-03-05'])
  })
  test('mudar a frequência com uma ocorrência futura já paga é recusado; o resto pode', () => {
    const r = createRecurrence(db, { ...internet, auto: false }, '2026-12-10')
    settleOccurrence(db, r.id, '2027-01-05', { date: '2026-12-10', accountId: conta.id }, '2026-12-10')
    const patch = { ...internet, auto: false }
    expect(codes(() => updateRecurrence(db, r.id, { ...patch, unit: 'semana' }, '2026-12-10'))).toEqual(['frequencia-paga'])
    expect(codes(() => updateRecurrence(db, r.id, { ...patch, every: 2 }, '2026-12-10'))).toEqual(['frequencia-paga'])
    expect(updateRecurrence(db, r.id, { ...patch, description: 'Fibra' }, '2026-12-10').description).toBe('Fibra')
    generateDue(db, '2027-01-10')
    expect(rowsOf(r)).toHaveLength(2)
  })
})

describe('validação', () => {
  test('códigos de cada campo', () => {
    expect(codes(() => createRecurrence(db, { ...internet, description: ' ', amountCents: 0, every: 0 }, '2026-12-10')))
      .toEqual(['nome', 'valor', 'frequencia'])
    expect(codes(() => createRecurrence(db, { ...internet, endDate: '2026-12-04' }, '2026-12-10'))).toEqual(['fim'])
    expect(codes(() => createRecurrence(db, { ...internet, accountId: env.arquivadaId }, '2026-12-10'))).toEqual(['conta'])
    expect(codes(() => createRecurrence(db, { ...internet, cardId: cartao.id }, '2026-12-10'))).toEqual(['conta'])
    expect(codes(() => createRecurrence(db, { ...internet, categoryId: env.salarioId }, '2026-12-10'))).toEqual(['categoria'])
    expect(codes(() => createRecurrence(db, { ...internet, kind: 'receita', cardId: cartao.id, categoryId: env.salarioId }, '2026-12-10')))
      .toEqual(['cartao'])
    expect(codes(() => createRecurrence(db, { ...internet, kind: 'transferencia', destAccountId: conta.id, categoryId: null }, '2026-12-10')))
      .toEqual(['destino'])
    expect(codes(() => createRecurrence(db, { ...internet, unit: 'quinzena' as never }, '2026-12-10'))).toEqual(['frequencia'])
    expect(codes(() => createRecurrence(db, { ...internet, startDate: '2027-02-30' }, '2026-12-10'))).toEqual(['inicio'])
  })
  test('cartão arquivado recusado na criação', () => {
    updateCard(db, cartao.id, { archived: true }, '2026-12-10')
    expect(codes(() => createRecurrence(db, { ...streaming, cardId: cartao.id }, '2026-12-10'))).toEqual(['cartao'])
  })
})

describe('pagar antes, repetir, excluir e desfazer', () => {
  test('pagar antes: só ocorrência real ainda não gerada, nunca no cartão', () => {
    const r = createRecurrence(db, { ...internet, auto: false }, '2026-12-10')
    expect(codes(() => settleOccurrence(db, r.id, '2027-01-06', { date: '2026-12-10', accountId: conta.id }, '2026-12-10'))).toEqual(['data'])
    expect(codes(() => settleOccurrence(db, r.id, '2026-12-05', { date: '2026-12-10', accountId: conta.id }, '2026-12-10'))).toEqual(['data'])
    expect(codes(() => settleOccurrence(db, r.id, '2027-01-05', { date: '2026-12-11', accountId: conta.id }, '2026-12-10'))).toEqual(['data'])
    const c = createRecurrence(db, { ...streaming, cardId: cartao.id }, '2026-12-10')
    expect(codes(() => settleOccurrence(db, c.id, '2027-01-05', { date: '2026-12-10', accountId: conta.id }, '2026-12-10'))).toEqual(['cartao'])
  })
  test('a próxima data pula a ocorrência já paga antes', () => {
    const r = createRecurrence(db, { ...internet, auto: false }, '2026-12-10')
    settleOccurrence(db, r.id, '2027-01-05', { date: '2026-12-10', accountId: conta.id }, '2026-12-10')
    expect(view(r, '2026-12-10').nextDate).toBe('2027-02-05')
  })
  test('"Repetir todo mês" de compra no cartão: recorrência no cartão, automática', () => {
    const t = createTransaction(db, { ...env.compra, date: '2026-12-08' })
    const r = fromTransaction(db, t.id, false, '2026-12-08')
    expect(r).toMatchObject({ cardId: cartao.id, auto: true, unit: 'mes', every: 1, startDate: '2026-12-08', generatedThrough: '2026-12-08' })
    expect(rowsOf(r).map((x) => x.id)).toEqual([t.id])
    expect(codes(() => fromTransaction(db, t.id, true, '2026-12-08'))).toEqual(['frequencia'])
  })
  test('excluir mantendo: as linhas ficam desligadas com a data; desfazer com o cartão arquivado religa tudo', () => {
    const r = createRecurrence(db, { ...streaming, cardId: cartao.id, startDate: '2026-11-05' }, '2026-12-10')
    changeAmount(db, r.id, '2027-01-01', 6_000)
    const before = rowsOf(r)
    const removal = removeRecurrence(db, r.id, false)
    expect(removal.removed).toEqual([])
    expect(removal.unlinked).toEqual(before.map((t) => t.id))
    expect(listRecurrences(db, '2026-12-10')).toEqual([])
    const left = allTransactions(db).filter((t) => removal.unlinked.includes(t.id))
    expect(left.map((t) => [t.recurrence, t.date])).toEqual([[null, '2026-12-05'], [null, '2026-11-05']])
    expect(db.all('SELECT recurrence_date AS d FROM transactions WHERE id IN (?, ?) ORDER BY d', ...removal.unlinked))
      .toEqual([{ d: '2026-11-05' }, { d: '2026-12-05' }])
    updateCard(db, cartao.id, { archived: true }, '2026-12-10')
    const back = restoreRecurrence(db, removal)
    expect(back).toEqual(removal.recurrence)
    expect(rowsOf(r).map((t) => t.id)).toEqual(before.map((t) => t.id))
    expect(generateDue(db, '2027-01-10')).toBe(0)
  })
  test('excluir apagando os não pagos: os pagos ficam; desfazer devolve os mesmos ids, passos de valor e cursor', () => {
    const r = createRecurrence(db, { ...internet, auto: false, startDate: '2026-10-05' }, '2026-12-10')
    changeAmount(db, r.id, '2027-02-01', 11_000)
    const [oct] = rowsOf(r)
    updateTransaction(db, oct.id, { ...asInput(oct), status: 'pago' })
    const pending = rowsOf(r).filter((t) => t.status === 'pendente')
    const removal = removeRecurrence(db, r.id, true)
    expect(removal.removed.map((t) => t.id)).toEqual(pending.map((t) => t.id))
    expect(allTransactions(db).some((t) => pending.some((p) => p.id === t.id))).toBe(false)
    const back = restoreRecurrence(db, removal)
    expect(back).toMatchObject({ id: r.id, generatedThrough: '2026-12-10', amounts: [{ fromDate: '2026-10-05', amountCents: 9_990 }, { fromDate: '2027-02-01', amountCents: 11_000 }] })
    expect(rowsOf(r).map((t) => [t.id, t.status])).toEqual([[oct.id, 'pago'], ...pending.map((p) => [p.id, 'pendente'])])
  })
  test('excluir recorrência que não existe: NotFound', () => {
    expect(() => removeRecurrence(db, 999, false)).toThrow(/não encontrad/)
  })
})

describe('desfazer repetido', () => {
  const count = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM recurrences')!.n
  test('desfazer duas vezes com o id livre: uma recorrência, um conjunto de linhas, nada cobrado em dobro', () => {
    const r = createRecurrence(db, { ...internet, auto: false, startDate: '2026-11-05' }, '2026-12-10')
    const removal = removeRecurrence(db, r.id, true)
    const first = restoreRecurrence(db, removal)
    const second = restoreRecurrence(db, removal)
    expect([first.id, second.id, count()]).toEqual([r.id, r.id, 1])
    expect(rowsOf(r)).toHaveLength(2)
    expect(generateDue(db, '2027-01-10')).toBe(1)
    expect(allTransactions(db).filter((t) => t.date === '2027-01-05')).toHaveLength(1)
  })
  test('duas contas parecidas com valores diferentes: excluir uma e desfazer devolve as duas, cada uma com as suas linhas', () => {
    const twin = { ...internet, description: 'Celular', auto: false, startDate: '2026-11-05' }
    const a = createRecurrence(db, { ...twin, amountCents: 4_990 }, '2026-12-10')
    const b = createRecurrence(db, { ...twin, amountCents: 6_990 }, '2026-12-10')
    const aRows = rowsOf(a).map((t) => t.id)
    const removal = removeRecurrence(db, a.id, true)
    expect(restoreRecurrence(db, removal).id).toBe(a.id)
    expect(count()).toBe(2)
    expect(rowsOf(a).map((t) => [t.id, t.amountCents])).toEqual(aRows.map((id) => [id, 4_990]))
    expect(rowsOf(b).map((t) => t.amountCents)).toEqual([6_990, 6_990])
    generateDue(db, '2027-01-10')
    expect(rowsOf(a).map((t) => t.amountCents)).toEqual([4_990, 4_990, 4_990])
    expect(rowsOf(b).map((t) => t.amountCents)).toEqual([6_990, 6_990, 6_990])
  })
  test('desfazer duas vezes mantendo as linhas: uma recorrência, as linhas religadas uma vez', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    const removal = removeRecurrence(db, r.id, false)
    restoreRecurrence(db, removal); restoreRecurrence(db, removal)
    expect(count()).toBe(1)
    expect(rowsOf(r).map((t) => t.id)).toEqual(removal.unlinked)
  })
  test('criar, excluir, criar: a nova nunca recebe o id de uma excluída', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    const removal = removeRecurrence(db, r.id, false)
    const other = createRecurrence(db, { ...internet, description: 'Celular' }, '2026-12-10')
    expect(other.id).toBeGreaterThan(r.id)
    expect(restoreRecurrence(db, removal).id).toBe(r.id)
    expect(count()).toBe(2)
    const third = createRecurrence(db, { ...internet, description: 'Gás' }, '2026-12-10')
    expect(third.id).toBeGreaterThan(other.id)
  })
  test('sem a chave do contador: começa depois do maior id em uso (recorrências e lançamentos)', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    db.run("DELETE FROM settings WHERE key = 'interno.proximaRecorrencia'")
    expect(createRecurrence(db, { ...internet, description: 'B' }, '2026-12-10').id).toBe(r.id + 1)
    expect(getSetting(db, 'interno.proximaRecorrencia')).toBe(String(r.id + 2))
    setSetting(db, 'interno.proximaRecorrencia', 'lixo') // chave estragada: tratada como ausente
    expect(createRecurrence(db, { ...internet, description: 'C' }, '2026-12-10').id).toBe(r.id + 2)
  })
  test('criação que falha desfaz o avanço do contador', () => {
    createRecurrence(db, internet, '2026-12-10')
    const before = getSetting(db, 'interno.proximaRecorrencia')
    expect(() => createRecurrence(db, { ...internet, amountCents: 0 }, '2026-12-10')).toThrow(ValidationError)
    db.exec(`CREATE TRIGGER falha_passo BEFORE INSERT ON recurrence_amounts BEGIN SELECT RAISE(ABORT, 'falha forçada'); END`)
    expect(() => createRecurrence(db, { ...internet, description: 'B' }, '2026-12-10')).toThrow()
    expect(getSetting(db, 'interno.proximaRecorrencia')).toBe(before)
  })
  test('restaurar num banco com o contador atrás empurra o contador para depois do id restaurado', () => {
    createRecurrence(db, { ...internet, description: 'A' }, '2026-12-10')
    const r = createRecurrence(db, internet, '2026-12-10')
    const removal = removeRecurrence(db, r.id, false)
    setSetting(db, 'interno.proximaRecorrencia', '1')
    restoreRecurrence(db, removal)
    expect(Number(getSetting(db, 'interno.proximaRecorrencia'))).toBe(r.id + 1)
    expect(createRecurrence(db, { ...internet, description: 'C' }, '2026-12-10').id).toBe(r.id + 1)
  })
})

describe('arquivar e desarquivar (prepareUnarchive)', () => {
  test('bloqueada no dia D; desarquivada em D+1 com prepareUnarchive antes: D não é cobrado, a próxima é', () => {
    const r = createRecurrence(db, internet, '2026-12-05')
    updateAccount(db, conta.id, { archived: true }); prepareUnarchive(db, '2026-12-20')
    generateDue(db, '2027-01-05') // D, bloqueada: cursor fica em 04/01
    prepareUnarchive(db, '2027-01-06'); updateAccount(db, conta.id, { archived: false })
    generateDue(db, '2027-01-06'); generateDue(db, '2027-02-05')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-02-05'])
  })
  test('desarquivada no próprio dia D: D é cobrado uma vez', () => {
    const r = createRecurrence(db, internet, '2026-12-05')
    updateAccount(db, conta.id, { archived: true }); prepareUnarchive(db, '2026-12-20')
    generateDue(db, '2027-01-05')
    prepareUnarchive(db, '2027-01-05'); updateAccount(db, conta.id, { archived: false })
    expect(generateDue(db, '2027-01-05')).toBe(1)
    expect(generateDue(db, '2027-01-05')).toBe(0)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05'])
  })
  test('arquivar e desarquivar no mesmo dia, sem cobrança no meio: nada muda', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    updateAccount(db, conta.id, { archived: true }); prepareUnarchive(db, '2026-12-10')
    prepareUnarchive(db, '2026-12-10'); updateAccount(db, conta.id, { archived: false })
    expect(generateDue(db, '2026-12-10')).toBe(0)
    expect(cursorOf(r)).toBe('2026-12-10')
    expect(generateDue(db, '2027-01-05')).toBe(1)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05'])
  })
  test('arquivada no dia X de uma cobrança ainda não gerada: prepareUnarchive depois de arquivar já não cobra X', () => {
    const r = createRecurrence(db, internet, '2026-12-05') // nenhuma geração até 05/01
    updateAccount(db, conta.id, { archived: true }); prepareUnarchive(db, '2027-01-05')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05'])
    prepareUnarchive(db, '2027-01-06'); updateAccount(db, conta.id, { archived: false })
    generateDue(db, '2027-01-06')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05'])
  })
  test('o resumo traz toda recorrência bloqueada, mesmo com o cursor em dia', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    const ok = createRecurrence(db, { ...internet, accountId: env.destino.id, description: 'Outra' }, '2026-12-10')
    updateAccount(db, conta.id, { archived: true })
    const s = runGeneration(db, '2026-12-10') // cursor já em 10/12: nada a processar
    expect(s.blocked).toEqual([{ id: r.id, reason: 'A conta Conta está arquivada.' }])
    expect(s.blocked.some((b) => b.id === ok.id)).toBe(false)
  })
  test('cursor estragado que fica "depois" de hoje ainda é visto: precisa de atenção, cursor mantido, nada criado', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    db.exec('PRAGMA ignore_check_constraints = ON')
    db.run('UPDATE recurrences SET generated_through = ? WHERE id = ?', 'zzz', r.id)
    db.exec('PRAGMA ignore_check_constraints = OFF')
    const s = runGeneration(db, '2027-03-10')
    expect([s.created, s.blocked, s.failed]).toEqual([0, [{ id: r.id, reason: ATTENTION_REASON }], []])
    expect(cursorOf(r)).toBe('zzz')
    expect(view(r, '2027-03-10')).toMatchObject({ state: 'pausada', pausedReason: ATTENTION_REASON })
    expect(console.error).toHaveBeenCalled()
  })
})

describe('linha desligada de uma recorrência excluída', () => {
  test('editar a linha guarda a data da ocorrência; desfazer a exclusão ainda a religa', () => {
    const r = createRecurrence(db, { ...internet, startDate: '2026-11-05' }, '2026-12-07')
    const [nov] = rowsOf(r)
    const removal = removeRecurrence(db, r.id, false)
    updateTransaction(db, nov.id, { ...asInput(nov), description: 'Internet de novembro' })
    expect(db.get('SELECT recurrence_id AS id, recurrence_date AS d FROM transactions WHERE id = ?', nov.id))
      .toEqual({ id: null, d: '2026-11-05' })
    const back = restoreRecurrence(db, removal)
    expect(allTransactions(db).find((t) => t.id === nov.id)).toMatchObject({
      description: 'Internet de novembro', recurrence: { id: back.id, date: '2026-11-05' }
    })
  })
})

describe('arquivar no dia de uma cobrança (prepareArchive)', () => {
  test('prepareArchive antes de arquivar, sem geração no dia: a cobrança do dia entra uma vez; as seguintes não', () => {
    const r = createRecurrence(db, internet, '2026-12-05') // nenhuma geração até 05/01
    prepareArchive(db, '2027-01-05'); updateAccount(db, conta.id, { archived: true })
    expect(generateDue(db, '2027-01-05')).toBe(0)
    expect(generateDue(db, '2027-03-10')).toBe(0)
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-01-05'])
  })
})

describe('recorrência que pede atenção', () => {
  const broken = (r: Recurrence, cursor: string) => {
    db.exec('PRAGMA ignore_check_constraints = ON')
    db.run('UPDATE recurrences SET generated_through = ? WHERE id = ?', cursor, r.id)
    db.exec('PRAGMA ignore_check_constraints = OFF')
  }
  test('cursor quebrado: avisado no log uma vez só e sem custo a mais nas leituras', () => {
    for (let k = 0; k < 3; k++) createRecurrence(db, { ...internet, description: `R${k}` }, '2027-01-10')
    const r = createRecurrence(db, { ...internet, description: 'Quebrada' }, '2027-01-10')
    broken(r, 'quebrado-uma-vez')
    let n = 0
    const wrap: Db = { ...db, all: (sql, ...p) => { n++; return db.all(sql, ...p) }, get: (sql, ...p) => { n++; return db.get(sql, ...p) },
      run: (sql, ...p) => { n++; return db.run(sql, ...p) } }
    generateDue(wrap, '2027-01-10'); generateDue(wrap, '2027-01-10')
    expect(n).toBe(4)
    expect(vi.mocked(console.error).mock.calls.filter((c) => String(c[0]).includes('quebrado-uma-vez'))).toHaveLength(1)
  })
  test('cursor depois de hoje (relógio que já esteve adiantado): pede atenção, e reparar volta a cobrar de hoje em diante', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    broken(r, '2027-06-30')
    expect(runGeneration(db, '2027-02-05').blocked).toEqual([{ id: r.id, reason: ATTENTION_REASON }])
    expect(view(r, '2027-02-05')).toMatchObject({ state: 'pausada', pausedReason: ATTENTION_REASON })
    expect(rowsOf(r)).toHaveLength(1)
    repairRecurrence(db, r.id, '2027-02-05')
    expect(cursorOf(r)).toBe('2027-02-05')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05', '2027-02-05']) // a de hoje entra; janeiro não
    expect(view(r, '2027-02-05')).toMatchObject({ state: 'ativa', pausedReason: null })
  })
  test('reparar uma recorrência inválida volta a cobrar; reparar uma que está bem é recusado', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    expect(codes(() => repairRecurrence(db, r.id, '2026-12-10'))).toEqual(['reparo'])
    broken(r, 'zzz-reparo')
    repairRecurrence(db, r.id, '2027-01-20')
    expect(cursorOf(r)).toBe('2027-01-20')
    expect(rowsOf(r).map((t) => t.date)).toEqual(['2026-12-05'])
    expect(generateDue(db, '2027-02-05')).toBe(1)
  })
  test('pausar, retomar, encerrar e excluir funcionam numa recorrência que pede atenção', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    broken(r, 'zzz-acoes')
    expect(setPaused(db, r.id, true, '2027-01-10').paused).toBe(true)
    expect(setPaused(db, r.id, false, '2027-01-10').paused).toBe(false)
    expect(endRecurrence(db, r.id, '2027-01-10', '2027-01-10').endDate).toBe('2027-01-10')
    expect(endRecurrence(db, r.id, null, '2027-01-10').endDate).toBe(null)
    expect(cursorOf(r)).toBe('zzz-acoes')
    expect(rowsOf(r)).toHaveLength(1)
    expect(removeRecurrence(db, r.id, true).unlinked).toHaveLength(1)
  })
  test('encerrada não aparece entre as bloqueadas', () => {
    const r = createRecurrence(db, internet, '2026-12-10')
    endRecurrence(db, r.id, '2026-12-10', '2026-12-10')
    updateAccount(db, conta.id, { archived: true })
    expect(runGeneration(db, '2026-12-10').blocked).toEqual([{ id: r.id, reason: 'A conta Conta está arquivada.' }])
    expect(runGeneration(db, '2026-12-11').blocked).toEqual([])
  })
})
