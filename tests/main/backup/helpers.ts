import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDb, type Db } from '../../../src/main/db/connection'
import { APP_ID, SCHEMA_VERSION, migrate } from '../../../src/main/db/migrate'
import { createAccount, updateAccount } from '../../../src/main/repo/accounts'
import { listCategories } from '../../../src/main/repo/categories'
import { createCard, listInvoices, updateCard } from '../../../src/main/repo/cards'
import { changeAmount, createRecurrence, endRecurrence, removeRecurrence, setPaused } from '../../../src/main/repo/recurrences'
import { allTransactions, createTransaction, moveToInvoice, payInvoice, removeGroup } from '../../../src/main/repo/transactions'
import type { RecurrenceInput, TransactionInput } from '../../../src/shared/types'

/** Pasta temporária com rastreio das conexões abertas: no Windows não dá para apagar arquivo aberto. */
export function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'grao-bk-'))
  const opened: Db[] = []
  const open = (path: string): Db => {
    const db = openDb(path)
    opened.push(db)
    return db
  }
  const cleanup = () => {
    for (const db of opened.splice(0)) {
      try { db.close() } catch { /* já fechada */ }
    }
    rmSync(dir, { recursive: true, force: true })
  }
  const backupsDir = join(dir, 'backups')
  mkdirSync(backupsDir)
  return { dir, open, cleanup, backupsDir }
}

/** Banco do Grão em arquivo, migrado, com uma conta e três lançamentos; volta fechado. */
export function seedGraoFile(path: string): void {
  const db = openDb(path)
  migrate(db)
  const conta = createAccount(db, { name: 'Conta Corrente', type: 'corrente', initialBalanceCents: 100_000 })
  const cats = listCategories(db)
  const mercado = cats.find((c) => c.name === 'Mercado')!
  const salario = cats.find((c) => c.name === 'Salário')!
  createTransaction(db, {
    kind: 'despesa', status: 'pago', date: '2026-12-03', amountCents: 8_640, accountId: conta.id, cardId: null, destAccountId: null,
    categoryId: mercado.id, description: '=SOMA(A1);"teste"', notes: 'linha 1\nlinha 2', tags: ['casa', 'mês']
  })
  createTransaction(db, {
    kind: 'receita', status: 'pago', date: '2026-12-05', amountCents: 500_000, accountId: conta.id, cardId: null, destAccountId: null,
    categoryId: salario.id, description: 'Salário de dezembro', notes: '', tags: []
  })
  createTransaction(db, {
    kind: 'despesa', status: 'pendente', date: '2026-11-28', amountCents: 123_456, accountId: conta.id, cardId: null, destAccountId: null,
    categoryId: mercado.id, description: 'Feira açaí', notes: '', tags: []
  })
  db.close()
}

/** Dia em que `seedCardsDb` monta os dados (gera as cobranças das contas fixas até ele). */
export const CARDS_TODAY = '2026-12-08'

/**
 * Banco v2 com tudo o que a entrega 2 grava: contas (uma arquivada), cartões (um arquivado), compras à
 * vista, uma movida de fatura, parcelas (um grupo inteiro, um apagado pela metade e um apagado de todo),
 * estorno, pagamentos parcial e de outra fatura, e contas fixas ativa, pendente, no cartão, pausada,
 * encerrada, com mudança de valor, que pede atenção e uma excluída (o contador passa do id dela).
 */
export function seedCardsDb(db: Db): { groups: number[]; deletedGroup: number; deletedRecurrence: number } {
  const today = CARDS_TODAY
  const conta = createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 250_000 })
  const poupanca = createAccount(db, { name: 'Poupança', type: 'poupanca', initialBalanceCents: 10_000 })
  const antiga = createAccount(db, { name: 'Antiga', type: 'dinheiro', initialBalanceCents: 0 })
  const cats = listCategories(db)
  const cat = (name: string, kind: 'despesa' | 'receita') => cats.find((c) => c.name === name && c.kind === kind)!.id
  const nubank = createCard(db, { name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const inter = createCard(db, { name: 'Inter', limitCents: 300_000, closingDay: 28, dueDay: 5, payAccountId: conta.id, artKey: 'contas/corrente' })
  const velho = createCard(db, { name: 'Velho', limitCents: 100_000, closingDay: 1, dueDay: 10, payAccountId: null, artKey: null })
  const base: TransactionInput = {
    kind: 'despesa', status: 'pago', date: '2026-11-03', amountCents: 1_500, accountId: conta.id, cardId: null,
    destAccountId: null, categoryId: cat('Mercado', 'despesa'), description: 'Padaria', notes: '', tags: ['casa']
  }
  createTransaction(db, base)
  createTransaction(db, { ...base, kind: 'receita', date: '2026-11-05', amountCents: 500_000, categoryId: cat('Salário', 'receita'), description: 'Salário', tags: [] })
  createTransaction(db, { ...base, kind: 'transferencia', date: '2026-11-06', amountCents: 20_000, categoryId: null, destAccountId: poupanca.id, description: 'Reserva', tags: [] })
  createTransaction(db, { ...base, status: 'pendente', date: '2026-12-20', amountCents: 9_900, description: 'Feira do mês', tags: ['casa', 'mês'] })
  createTransaction(db, { ...base, accountId: antiga.id, date: '2026-10-01', amountCents: 4_200, description: 'Antiga' })
  const card: TransactionInput = { ...base, accountId: null, cardId: nubank.id, tags: [] }
  createTransaction(db, { ...card, date: '2026-11-05', amountCents: 12_000, description: 'Livros' })
  const moved = createTransaction(db, { ...card, date: '2026-11-08', amountCents: 8_000, description: 'Tênis' })
  moveToInvoice(db, moved.id, 1)
  // Estorno gravado antes da regra de hoje (estorno leva categoria de despesa): com a categoria de receita, que vale.
  const estorno = createTransaction(db, { ...card, kind: 'receita', date: '2026-11-12', amountCents: 2_000, description: 'Estorno' })
  db.run('UPDATE transactions SET category_id = ? WHERE id = ?', cat('Reembolso', 'receita'), estorno.id)
  const g1 = createTransaction(db, { ...card, date: '2026-11-20', amountCents: 10_000, installments: 3, description: 'Fone', tags: ['eletrônicos'] })
  const g2 = createTransaction(db, { ...card, cardId: inter.id, date: '2026-10-15', amountCents: 40_000, installments: 4, description: 'Cadeira' })
  const g2Rows = allTransactions(db).filter((t) => t.installment?.group === g2.installment!.group)
  removeGroup(db, g2Rows.find((t) => t.installment!.number === 3)!.id) // fica 1/4 e 2/4
  const g3 = createTransaction(db, { ...card, date: '2026-12-01', amountCents: 6_000, installments: 2, description: 'Some' })
  removeGroup(db, g3.id) // grupo inteiro apagado: o maior número de grupo não está mais em linha nenhuma
  createTransaction(db, { ...card, cardId: velho.id, date: '2026-09-02', amountCents: 3_000, description: 'No velho' })
  const nov = listInvoices(db, nubank.id).find((i) => i.closeMonth === '2026-11')!
  payInvoice(db, { cardId: nubank.id, invoiceId: nov.id, accountId: conta.id, amountCents: 5_000, date: '2026-11-25' }, today)
  const dez = listInvoices(db, nubank.id).find((i) => i.closeMonth === '2026-12')!
  payInvoice(db, { cardId: nubank.id, invoiceId: dez.id, accountId: poupanca.id, amountCents: 1_000, date: '2026-12-02' }, today)
  updateCard(db, velho.id, { archived: true }, today)
  updateAccount(db, antiga.id, { archived: true })

  const fixed: RecurrenceInput = {
    kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: cat('Aluguel', 'despesa'),
    description: 'Aluguel', notes: '', unit: 'mes', every: 1, startDate: '2026-09-05', endDate: null, auto: true, amountCents: 150_000
  }
  const aluguel = createRecurrence(db, fixed, today)
  changeAmount(db, aluguel.id, '2027-01-05', 160_000)
  createRecurrence(db, { ...fixed, description: 'Luz', auto: false, startDate: '2026-10-15', amountCents: 18_000 }, today)
  createRecurrence(db, { ...fixed, description: 'Streaming', accountId: null, cardId: nubank.id, startDate: '2026-10-07', amountCents: 3_990 }, today)
  const academia = createRecurrence(db, { ...fixed, description: 'Academia', startDate: '2026-09-10', amountCents: 9_900 }, today)
  setPaused(db, academia.id, true, today)
  const curso = createRecurrence(db, { ...fixed, description: 'Curso', startDate: '2026-09-01', amountCents: 20_000 }, today)
  endRecurrence(db, curso.id, '2026-12-07', today)
  const revista = createRecurrence(db, { ...fixed, description: 'Revista', startDate: '2026-11-01', amountCents: 2_500 }, today)
  db.run("UPDATE recurrences SET generated_through = '2027-03-01' WHERE id = ?", revista.id) // relógio que esteve adiantado
  const some = createRecurrence(db, { ...fixed, description: 'Some', startDate: '2026-12-01', amountCents: 1_000 }, today)
  removeRecurrence(db, some.id, true)
  return {
    groups: [g1.installment!.group, g2.installment!.group],
    deletedGroup: g3.installment!.group,
    deletedRecurrence: some.id
  }
}

/** Banco do Grão vazio (migrado), fechado. */
export function emptyGraoFile(path: string): void {
  const db = openDb(path)
  migrate(db)
  db.close()
}

/** SQLite cru, sem passar pelo `openDb` (sem WAL), para montar arquivos de teste. */
export function rawSqlite(path: string, sql: string): void {
  // Sem o modo defensivo (ligado por padrão no node:sqlite): os testes montam arquivos mexidos de fora, até
  // pelo `writable_schema`, como outro programa poderia fazer.
  const db = new DatabaseSync(path, { defensive: false })
  try {
    db.exec(sql)
  } finally {
    db.close()
  }
}

export const newerSql = `PRAGMA application_id = ${APP_ID}; PRAGMA user_version = ${SCHEMA_VERSION + 1}; CREATE TABLE x (a);`

export const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
