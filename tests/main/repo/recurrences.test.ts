import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Db } from '../../../src/main/db/connection'
import { makeEnv } from './fixtures'
import {
  changeAmount, createRecurrence, endRecurrence, fromTransaction, generateDue, listRecurrences, removeRecurrence,
  restoreRecurrence, runGeneration, setPaused, settleOccurrence, updateRecurrence
} from '../../../src/main/repo/recurrences'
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
    changeAmount(db, r.id, '2027-01-01', 10_990); generateDue(db, '2027-02-05')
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
    expect(s.failed.map((f) => f.id)).toEqual([r.id])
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
    expect(codes(() => changeAmount(db, r.id, '2026-12-04', 100))).toEqual(['inicio'])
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
