import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDb, type Db } from '../../../src/main/db/connection'
import { MigrationError, SCHEMA_VERSION, migrate, type Migration } from '../../../src/main/db/migrate'
import { migration001 } from '../../../src/main/db/migrations/001-init'
import { migration002 } from '../../../src/main/db/migrations/002-cartoes'
import { allTransactions, removeTransaction } from '../../../src/main/repo/transactions'
import { startup } from '../../../src/main/startup'
import { makeSandbox } from '../backup/helpers'

/**
 * Banco v1 cheio, montado por SQL direto (como a versão 1 do app gravava): contas ativas e arquivada,
 * subcategoria e categoria arquivada, despesas, receitas, transferências, pendentes, ids com buraco,
 * datas de criação e alteração diferentes, etiquetas repetidas entre lançamentos e etiqueta sem uso.
 */
function seedV1(db: Db): void {
  db.exec(`
    INSERT INTO accounts (id, name, type, initial_balance_cents, archived) VALUES
      (1, 'Conta A', 'corrente', 150000, 0), (2, 'Conta B', 'poupanca', 0, 0), (3, 'Antiga', 'dinheiro', -500, 1);
    INSERT INTO categories (id, name, kind, parent_id, art_key, archived) VALUES
      (33, 'Feira', 'despesa', 1, NULL, 0), (34, 'Velha', 'despesa', NULL, 'categorias/outros-despesa', 1);
    INSERT INTO tags (id, name) VALUES (1, 'Casa'), (2, 'Mercado'), (3, 'Viagem'), (4, 'sem uso');
    INSERT INTO settings (key, value) VALUES ('theme', 'dark');
    INSERT INTO transactions (id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at) VALUES
      (1, 'despesa', 'pago', '2026-11-03', 1500, 1, NULL, 1, 'Padaria', 'pão e leite', '2026-11-03 10:00:00', '2026-11-04 08:00:00'),
      (2, 'receita', 'pago', '2026-11-05', 500000, 1, NULL, 25, 'Salário', '', '2026-11-05 09:00:00', '2026-11-05 09:00:00'),
      (3, 'transferencia', 'pago', '2026-11-06', 20000, 1, 2, NULL, 'Reserva', '', '2026-11-06 09:00:00', '2026-11-06 09:00:00'),
      (5, 'despesa', 'pendente', '2026-12-20', 9900, 1, NULL, 33, 'Feira do mês', '', '2026-11-07 09:00:00', '2026-11-08 09:00:00'),
      (6, 'receita', 'pendente', '2026-12-25', 3000, 2, NULL, 26, 'Freela', 'nota', '2026-11-07 09:00:00', '2026-11-07 09:00:00'),
      (7, 'transferencia', 'pendente', '2026-12-26', 700, 2, 3, NULL, '', '', '2026-11-07 09:00:00', '2026-11-07 09:00:00'),
      (8, 'despesa', 'pago', '2026-10-01', 4200, 3, NULL, 34, 'Antiga', '', '2026-10-01 09:00:00', '2026-10-02 09:00:00'),
      (10, 'despesa', 'pago', '2026-11-10', 12345, 2, NULL, 2, 'Jantar', '', '2026-11-10 21:00:00', '2026-11-10 21:00:00');
    INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (1, 1), (1, 2), (5, 2), (8, 1), (8, 3), (10, 3);
  `)
}

function v1Db(): Db {
  const db = openDb(':memory:')
  migrate(db, [migration001])
  seedV1(db)
  return db
}

const TX_V1 = 'id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at'
const squash = (sql: string | null) => (sql ?? '').replace(/\s+/g, ' ').trim()

/** Tudo o que a v1 tinha: linhas de todas as tabelas, sem depender das colunas novas. */
function data(db: Db) {
  return {
    accounts: db.all('SELECT * FROM accounts ORDER BY id'),
    categories: db.all('SELECT * FROM categories ORDER BY id'),
    tags: db.all('SELECT * FROM tags ORDER BY id'),
    settings: db.all('SELECT * FROM settings ORDER BY key'),
    transactions: db.all(`SELECT ${TX_V1} FROM transactions ORDER BY id`),
    transactionTags: db.all('SELECT * FROM transaction_tags ORDER BY 1, 2')
  }
}
/** Retrato completo: dados, esquema e versão. */
function snapshot(db: Db) {
  return {
    ...data(db),
    schema: db.all('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name'),
    version: db.get<{ user_version: number }>('PRAGMA user_version')!.user_version
  }
}

test('banco v1 com lançamentos e etiquetas chega à v2 sem perder nada', () => {
  const db = openDb(':memory:'); migrate(db, [migration001])
  db.exec(`
    INSERT INTO accounts (name, type) VALUES ('A', 'corrente'), ('B', 'poupanca');
    INSERT INTO tags (name) VALUES ('Casa'), ('Mercado');
    INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description) VALUES ('despesa', 'pago', '2026-12-01', 1500, 1, 1, 'Padaria');
    INSERT INTO transaction_tags VALUES (1, 1), (1, 2);
    INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description) VALUES ('receita', 'pago', '2026-12-05', 500000, 1, 25, 'Salário');
    INSERT INTO transactions (kind, status, date, amount_cents, account_id, dest_account_id, description) VALUES ('transferencia', 'pago', '2026-12-06', 20000, 1, 2, 'Reserva');
  `)
  const cols = 'id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes'
  const before = { tx: db.all(`SELECT ${cols} FROM transactions ORDER BY id`), tags: db.all('SELECT * FROM transaction_tags ORDER BY 1, 2') }
  expect(migrate(db)).toEqual({ from: 1, to: 2 })
  expect(db.all(`SELECT ${cols} FROM transactions ORDER BY id`)).toEqual(before.tx)
  expect(db.all('SELECT * FROM transaction_tags ORDER BY 1, 2')).toEqual(before.tags)
  expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  expect(allTransactions(db).find(t => t.tags.length)).toMatchObject({ tags: ['Casa', 'Mercado'], cardId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null })
})

test('excluir lançamento continua apagando as etiquetas dele', () => {
  const db = v1Db(); migrate(db)
  removeTransaction(db, 1)
  expect(db.all('SELECT * FROM transaction_tags WHERE transaction_id = 1')).toEqual([])
  expect(db.all('SELECT * FROM transaction_tags ORDER BY 1, 2')).toEqual([
    { transaction_id: 5, tag_id: 2 }, { transaction_id: 8, tag_id: 1 }, { transaction_id: 8, tag_id: 3 }, { transaction_id: 10, tag_id: 3 }
  ])
})

describe('o banco v2', () => {
  let db: Db
  beforeEach(() => {
    db = openDb(':memory:'); migrate(db)
    db.exec(`
      INSERT INTO accounts (name, type) VALUES ('A', 'corrente');
      INSERT INTO cards (name, closing_day, due_day) VALUES ('Cartão', 10, 20);
      INSERT INTO invoices (card_id, close_month, closing_date, due_date) VALUES (1, '2026-12', '2026-12-10', '2026-12-20');
    `)
  })

  test('o banco recusa formas erradas de lançamento de cartão', () => {
    const ins = (cols: string, vals: string) => () => db.run(`INSERT INTO transactions (kind,status,date,amount_cents,category_id,${cols}) VALUES ('despesa',?,'2026-12-07',100,1,${vals})`, 'pago')
    expect(ins('account_id, card_id, invoice_id', '1, 1, 1')).toThrow()   // conta e cartão
    expect(ins('card_id', '1')).toThrow()                                 // cartão sem fatura
    expect(ins('account_id, invoice_id', '1, 1')).toThrow()               // fatura sem cartão
    expect(ins('card_id, invoice_id, installment_group, installment_number, installment_count', '1, 1, 1, 1, 25')).toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,card_id,invoice_id,category_id) VALUES ('despesa','pendente','2026-12-07',100,1,1,1)")).toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,dest_card_id,invoice_id) VALUES ('transferencia','pendente','2026-12-07',100,1,1,1)")).toThrow()
    // parcela com coluna NULL: no SQLite um CHECK que dá NULL passaria
    const parcela = (g: string, n: string, c: string) => ins('card_id, invoice_id, installment_group, installment_number, installment_count', `1, 1, ${g}, ${n}, ${c}`)
    expect(parcela('NULL', '1', '3')).toThrow()   // sem grupo
    expect(parcela('5', 'NULL', '3')).toThrow()   // sem número
    expect(parcela('5', '2', 'NULL')).toThrow()   // sem total
    expect(parcela('5', 'NULL', 'NULL')).toThrow()
    expect(parcela('NULL', 'NULL', '3')).toThrow()
    expect(parcela('NULL', '2', 'NULL')).toThrow()
    expect(parcela('5', '4', '3')).toThrow()      // número além do total
    expect(parcela('5', '0', '3')).toThrow()
    expect(parcela('5', '1', '1')).toThrow()      // uma parcela só não é parcelamento
    expect(parcela('5', '1.5', '3')).toThrow()    // não inteiro
    expect(parcela("'x'", '1', '3')).toThrow()
    expect(parcela('5', '3', '3')).not.toThrow()
  })

  test('parcela só em despesa no cartão', () => {
    const cols = 'installment_group, installment_number, installment_count'
    expect(() => db.run(`INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id,${cols}) VALUES ('despesa','pago','2026-12-07',100,1,1,5,1,3)`)).toThrow()
    expect(() => db.run(`INSERT INTO transactions (kind,status,date,amount_cents,card_id,invoice_id,category_id,${cols}) VALUES ('receita','pago','2026-12-07',100,1,1,25,5,1,3)`)).toThrow()
  })

  test('ocorrência de recorrência: com recorrência, a data é obrigatória e válida; sem recorrência, a data pode ficar', () => {
    db.run("INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', 1, 1, 'Aluguel', 'mes', '2026-12-05')")
    const ins = (rid: string, rdate: string) => () =>
      db.run(`INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id,recurrence_id,recurrence_date) VALUES ('despesa','pendente','2027-01-05',100,1,1,${rid},${rdate})`)
    expect(ins('1', 'NULL')).toThrow()
    expect(ins('1', "'2027-02-30'")).toThrow()
    expect(ins('1', "'5/1/2027'")).toThrow()
    expect(ins('1', "'2027-01-05'")).not.toThrow()
    expect(ins('1', "'2027-02-05'")).not.toThrow()
    // linhas que perderam a recorrência (excluída): a data fica e repetir não esbarra no índice
    expect(ins('NULL', "'2027-01-05'")).not.toThrow()
    expect(ins('NULL', "'2027-01-05'")).not.toThrow()
    expect(ins('NULL', 'NULL')).not.toThrow()
  })

  test('fatura movida só 0 ou 1, e só em linha com fatura', () => {
    const ins = (cols: string, vals: string) => () =>
      db.run(`INSERT INTO transactions (kind,status,date,amount_cents,category_id,${cols}) VALUES ('despesa','pago','2026-12-07',100,1,${vals})`)
    expect(ins('account_id, invoice_moved', '1, 1')).toThrow()
    expect(ins('card_id, invoice_id, invoice_moved', '1, 1, 2')).toThrow()
    expect(ins('card_id, invoice_id, invoice_moved', "1, 1, 'sim'")).toThrow()
    expect(ins('card_id, invoice_id, invoice_moved', '1, 1, 1')).not.toThrow()
  })

  test('a fatura do lançamento é do próprio cartão (compra, estorno e pagamento)', () => {
    db.exec(`
      INSERT INTO cards (name, closing_day, due_day) VALUES ('Outro', 5, 15);
      INSERT INTO invoices (card_id, close_month, closing_date, due_date) VALUES (2, '2026-12', '2026-12-05', '2026-12-15');
    `)
    const compra = (kind: string, cat: number, card: number, inv: number) => () =>
      db.run(`INSERT INTO transactions (kind,status,date,amount_cents,card_id,invoice_id,category_id) VALUES ('${kind}','pago','2026-12-07',100,${card},${inv},${cat})`)
    const pagamento = (card: number, inv: number) => () =>
      db.run(`INSERT INTO transactions (kind,status,date,amount_cents,account_id,dest_card_id,invoice_id) VALUES ('transferencia','pago','2026-12-07',100,1,${card},${inv})`)
    expect(compra('despesa', 1, 1, 2)).toThrow()
    expect(compra('receita', 25, 1, 2)).toThrow()
    expect(pagamento(1, 2)).toThrow()
    expect(compra('despesa', 1, 1, 99)).toThrow() // fatura que não existe
    expect(compra('despesa', 1, 1, 1)).not.toThrow()
    expect(compra('despesa', 1, 2, 2)).not.toThrow()
    expect(compra('receita', 25, 2, 2)).not.toThrow()
    expect(pagamento(1, 1)).not.toThrow()
    expect(pagamento(2, 2)).not.toThrow()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    // a fatura com lançamentos não some
    expect(() => db.run('DELETE FROM invoices WHERE id = 2')).toThrow()
  })

  test('o banco aceita as formas certas de lançamento de cartão', () => {
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,card_id,invoice_id,category_id) VALUES ('despesa','pago','2026-12-07',100,1,1,1)")).not.toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,card_id,invoice_id,category_id) VALUES ('receita','pago','2026-12-07',100,1,1,25)")).not.toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,card_id,invoice_id,category_id,installment_group,installment_number,installment_count) VALUES ('despesa','pago','2026-12-07',100,1,1,1,3,2,24)")).not.toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,dest_card_id,invoice_id) VALUES ('transferencia','pago','2026-12-07',100,1,1,1)")).not.toThrow()
  })

  test('mesma ocorrência de recorrência não entra duas vezes', () => {
    db.run("INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', 1, 1, 'Aluguel', 'mes', '2026-12-05')")
    const ins = () => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id,recurrence_id,recurrence_date) VALUES ('despesa','pendente','2027-01-05',100,1,1,1,'2027-01-05')")
    ins()
    expect(ins).toThrow()
  })

  test('recorrência com forma errada é recusada', () => {
    const rec = (cols: string, vals: string) => () => db.run(`INSERT INTO recurrences (description, unit, start_date, ${cols}) VALUES ('x', 'mes', '2026-12-05', ${vals})`)
    db.exec("INSERT INTO accounts (name, type) VALUES ('B', 'corrente')")
    expect(rec('kind, account_id, dest_account_id', "'transferencia', 1, 2")).not.toThrow()
    expect(rec('kind, account_id, dest_account_id', "'transferencia', 1, 1")).toThrow()               // destino igual
    expect(rec('kind, account_id, dest_account_id, category_id', "'transferencia', 1, 2, 1")).toThrow() // com categoria
    expect(rec('kind, account_id, card_id, category_id, auto', "'despesa', 1, 1, 1, 1")).toThrow()      // conta e cartão
    expect(rec('kind, category_id', "'despesa', 1")).toThrow()                                         // nem conta nem cartão
    expect(rec('kind, card_id, category_id', "'despesa', 1, 1")).toThrow()                             // cartão sem auto
    expect(rec('kind, card_id, category_id, auto', "'despesa', 1, 1, 1")).not.toThrow()
    expect(rec('kind, card_id, category_id, auto', "'receita', 1, 25, 1")).toThrow()                   // receita no cartão
    expect(rec('kind, account_id', "'receita', 1")).toThrow()                                          // receita sem categoria
    expect(rec('kind, account_id, category_id, every', "'receita', 1, 25, 100")).toThrow()             // a cada 100
  })

  test('valores de recorrência saem junto com ela; lançamento gerado fica sem a recorrência', () => {
    db.run("INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', 1, 1, 'Aluguel', 'mes', '2026-12-05')")
    db.run("INSERT INTO recurrence_amounts VALUES (1, '2026-12-05', 150000)")
    db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id,recurrence_id,recurrence_date) VALUES ('despesa','pago','2026-12-05',150000,1,1,1,'2026-12-05')")
    db.run('DELETE FROM recurrences WHERE id = 1')
    expect(db.all('SELECT * FROM recurrence_amounts')).toEqual([])
    expect(db.get('SELECT recurrence_id, recurrence_date FROM transactions')).toEqual({ recurrence_id: null, recurrence_date: '2026-12-05' })
  })

  test('cartão e fatura recusam dias e datas fora do lugar', () => {
    expect(() => db.run("INSERT INTO cards (name, closing_day, due_day) VALUES ('X', 0, 20)")).toThrow()
    expect(() => db.run("INSERT INTO cards (name, closing_day, due_day) VALUES ('X', 10, 32)")).toThrow()
    expect(() => db.run("INSERT INTO cards (name, limit_cents, closing_day, due_day) VALUES ('X', -1, 10, 20)")).toThrow()
    expect(() => db.run("INSERT INTO invoices (card_id, close_month, closing_date, due_date) VALUES (1, '2026-12', '2026-12-10', '2026-12-20')")).toThrow() // repetida
    expect(() => db.run("INSERT INTO invoices (card_id, close_month, closing_date, due_date) VALUES (1, '2027-01', '2027-01-10', '2027-01-10')")).toThrow() // vence no fechamento
  })

  test('cartão: só inteiros nos valores e dias, arquivado 0 ou 1', () => {
    const card = (cols: string, vals: string) => () => db.run(`INSERT INTO cards (name, ${cols}) VALUES ('X', ${vals})`)
    expect(card('limit_cents, closing_day, due_day', '1.5, 10, 20')).toThrow()
    expect(card('limit_cents, closing_day, due_day', "'muito', 10, 20")).toThrow()
    expect(card('limit_cents, closing_day, due_day', 'NULL, 10, 20')).toThrow()
    expect(card('closing_day, due_day', '10.5, 20')).toThrow()
    expect(card('closing_day, due_day', "'dez', 20")).toThrow()
    expect(card('closing_day, due_day', '10, NULL')).toThrow()
    expect(card('closing_day, due_day, archived', '10, 20, 2')).toThrow()
    expect(card('closing_day, due_day, archived', '10, 20, NULL')).toThrow()
    expect(card('limit_cents, closing_day, due_day, archived', '500000, 31, 1, 1')).not.toThrow()
  })

  test('fatura: mês e datas que existem, fechamento dentro do mês da fatura', () => {
    const inv = (m: string, c: string, d: string) => () =>
      db.run(`INSERT INTO invoices (card_id, close_month, closing_date, due_date) VALUES (1, ${m}, ${c}, ${d})`)
    expect(inv("'2027-13'", "'2027-01-10'", "'2027-01-20'")).toThrow()
    expect(inv("'2027-1'", "'2027-01-10'", "'2027-01-20'")).toThrow()
    expect(inv('NULL', "'2027-01-10'", "'2027-01-20'")).toThrow()
    expect(inv("'2027-01'", "'2027-02-10'", "'2027-02-20'")).toThrow() // fecha em outro mês
    expect(inv("'2027-02'", "'2027-02-30'", "'2027-03-10'")).toThrow() // dia que não existe
    expect(inv("'2027-01'", "'2027-01-10'", "'amanhã'")).toThrow()
    expect(inv("'2027-01'", "'2027-01-10'", 'NULL')).toThrow()
    expect(inv("'2027-01'", "'2027-01-31'", "'2027-02-10'")).not.toThrow()
  })

  test('recorrência: inteiros, interruptores 0 ou 1 e datas que existem', () => {
    const rec = (cols: string, vals: string) => () =>
      db.run(`INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date, ${cols}) VALUES ('despesa', 1, 1, 'x', 'mes', '2026-12-05', ${vals})`)
    expect(rec('every', '1.5')).toThrow()
    expect(rec('every', "'2'")).not.toThrow() // texto numérico vira inteiro pela afinidade da coluna
    expect(rec('every', "'duas'")).toThrow()
    expect(rec('every', '0')).toThrow()
    expect(rec('auto', '2')).toThrow()
    expect(rec('paused', '-1')).toThrow()
    expect(rec('auto', 'NULL')).toThrow()
    expect(rec('end_date', "'2027-02-29'")).toThrow()
    expect(rec('end_date', 'NULL')).not.toThrow()
    expect(rec('generated_through', "'ontem'")).toThrow()
    expect(rec('generated_through', "'2026-12-31'")).not.toThrow()
    expect(() => db.run("INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', 1, 1, 'x', 'mes', '2026-12-32')")).toThrow()
    expect(() => db.run("INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', 1, 1, 'x', 'quinzena', '2026-12-05')")).toThrow()
  })

  test('valores da recorrência: um por data, positivos, inteiros, com data que existe', () => {
    db.run("INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', 1, 1, 'a', 'mes', '2026-12-05')")
    db.run("INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', 1, 1, 'b', 'mes', '2026-12-05')")
    const amount = (rid: number, d: string, v: string) => () => db.run(`INSERT INTO recurrence_amounts VALUES (${rid}, ${d}, ${v})`)
    expect(amount(1, "'2026-12-05'", '1000')).not.toThrow()
    expect(amount(1, "'2026-12-05'", '2000')).toThrow() // mesma data
    expect(amount(2, "'2026-12-05'", '2000')).not.toThrow()
    expect(amount(1, "'2027-01-05'", '0')).toThrow()
    expect(amount(1, "'2027-01-05'", '10.5')).toThrow()
    expect(amount(1, "'2027-01-05'", 'NULL')).toThrow()
    expect(amount(1, "'2027-02-30'", '1000')).toThrow()
    expect(amount(1, 'NULL', '1000')).toThrow()
    expect(amount(99, "'2027-01-05'", '1000')).toThrow() // recorrência que não existe
  })
})

test('banco novo chega à v2 com as tabelas novas', () => {
  const db = openDb(':memory:'); migrate(db)
  expect(SCHEMA_VERSION).toBe(2)
  for (const t of ['cards', 'invoices', 'recurrences', 'recurrence_amounts']) expect(db.get('SELECT 1 FROM sqlite_master WHERE name = ?', t)).toBeDefined()
})

describe('migração de um banco v1 cheio', () => {
  test('linhas, ids, datas, etiquetas, contas e categorias chegam iguais; colunas novas vazias', () => {
    const db = v1Db()
    const before = data(db)
    expect(migrate(db)).toEqual({ from: 1, to: 2 })
    expect(data(db)).toEqual(before)
    expect(db.all('SELECT card_id, dest_card_id, invoice_id, invoice_moved, installment_group, installment_number, installment_count, recurrence_id, recurrence_date FROM transactions GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9'))
      .toEqual([{ card_id: null, dest_card_id: null, invoice_id: null, invoice_moved: 0, installment_group: null, installment_number: null, installment_count: null, recurrence_id: null, recurrence_date: null }])
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(db.all('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
    expect(allTransactions(db).map((t) => [t.id, t.tags])).toEqual([
      [7, []], [6, []], [5, ['Mercado']], [10, ['Viagem']], [3, []], [2, []], [1, ['Casa', 'Mercado']], [8, ['Casa', 'Viagem']]
    ])
  })

  test('transaction_tags volta com a mesma definição, chaves e cascata; sem tabela temporária', () => {
    const db = v1Db()
    const fk = (t: string) => db.all(`PRAGMA foreign_key_list('${t}')`)
    const sqlOf = (name: string) => squash(db.get<{ sql: string }>('SELECT sql FROM sqlite_master WHERE name = ?', name)!.sql)
    const before = { fk: fk('transaction_tags'), cols: db.all("PRAGMA table_info('transaction_tags')"), sql: sqlOf('transaction_tags'), pk: sqlOf('sqlite_autoindex_transaction_tags_1') }
    migrate(db)
    expect(fk('transaction_tags')).toEqual(before.fk)
    expect(db.all("PRAGMA table_info('transaction_tags')")).toEqual(before.cols)
    expect(sqlOf('transaction_tags')).toBe(before.sql)
    expect(db.all("SELECT name FROM sqlite_master WHERE name LIKE '%\\_v1' ESCAPE '\\' OR name LIKE '%\\_new' ESCAPE '\\'")).toEqual([])
    // a cascata aponta para a tabela nova
    db.run('DELETE FROM transactions WHERE id = 8')
    expect(db.all('SELECT tag_id FROM transaction_tags WHERE transaction_id = 8')).toEqual([])
    // e a chave para transactions vale
    expect(() => db.run('INSERT INTO transaction_tags VALUES (999, 1)')).toThrow()
  })

  test('índices: os três de antes, iguais, mais os novos', () => {
    const db = v1Db()
    const idx = () => db.all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'transactions' AND sql IS NOT NULL ORDER BY name")
      .map((r) => ({ name: r.name, sql: squash(r.sql) }))
    const before = idx()
    migrate(db)
    const after = idx()
    for (const old of before) expect(after).toContainEqual(old)
    expect(after.map((i) => i.name)).toEqual([
      'idx_transactions_account', 'idx_transactions_card', 'idx_transactions_category', 'idx_transactions_date',
      'idx_transactions_group', 'idx_transactions_invoice', 'idx_transactions_occurrence'
    ])
    expect(after.find((i) => i.name === 'idx_transactions_occurrence')!.sql).toBe(
      'CREATE UNIQUE INDEX idx_transactions_occurrence ON transactions(recurrence_id, recurrence_date) WHERE recurrence_id IS NOT NULL'
    )
  })

  test('as regras de antes continuam: transferência para a mesma conta, despesa sem categoria, valor zero', () => {
    const db = v1Db(); migrate(db)
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,dest_account_id) VALUES ('transferencia','pago','2026-12-07',100,1,1)")).toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id) VALUES ('despesa','pago','2026-12-07',100,1)")).toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id) VALUES ('despesa','pago','2026-12-07',0,1,1)")).toThrow()
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,category_id) VALUES ('despesa','pago','2026-12-07',100,1)")).toThrow() // nem conta nem cartão
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id) VALUES ('despesa','pago','2026-12-07',100,99,1)")).toThrow() // conta que não existe
    expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id) VALUES ('despesa','pendente','2026-12-07',100,1,1)")).not.toThrow()
  })

  test('a migração roda com foreign_keys ligado (como o app abre o banco)', () => {
    const db = v1Db()
    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
    migrate(db)
    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
  })
})

describe('migração 2 que falha deixa a v1 intacta', () => {
  /** Conta os comandos que a migração 2 manda ao banco e lança no `failAt`-ésimo (0 = nunca). */
  function counting(failAt: number) {
    let calls = 0
    const tick = () => {
      calls++
      if (calls === failAt) throw new Error(`falha simulada no comando ${calls}`)
    }
    const m: Migration = {
      version: 2,
      up: (db) => migration002.up({
        ...db,
        exec: (sql) => { tick(); db.exec(sql) },
        run: (sql, ...p) => { tick(); return db.run(sql, ...p) },
        get: (sql, ...p) => { tick(); return db.get(sql, ...p) },
        all: (sql, ...p) => { tick(); return db.all(sql, ...p) }
      })
    }
    return { m, calls: () => calls }
  }

  test('em qualquer comando da migração: mesma versão, mesmas linhas, mesmas etiquetas, mesmo esquema', () => {
    const probe = counting(0)
    migrate(v1Db(), [migration001, probe.m])
    const total = probe.calls()
    expect(total).toBeGreaterThan(5) // a migração é feita em passos separados

    for (let k = 1; k <= total; k++) {
      const db = v1Db()
      const before = snapshot(db)
      const { m } = counting(k)
      expect(() => migrate(db, [migration001, m])).toThrow(MigrationError)
      expect(snapshot(db)).toEqual(before)
      expect(db.all('PRAGMA foreign_key_check')).toEqual([])
      expect(db.all('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
      // continua usável: a migração de verdade passa depois
      expect(migrate(db)).toEqual({ from: 1, to: 2 })
      const { schema: _schema, version: _version, ...rows } = before
      expect(data(db)).toEqual(rows)
    }
  })

  test('chave estrangeira quebrada no banco v1: a migração lança e a v1 fica como estava', () => {
    const db = v1Db()
    // um lançamento órfão (gravado com foreign_keys desligado, de fora do app)
    db.exec('PRAGMA foreign_keys = OFF')
    db.exec("INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id) VALUES ('despesa','pago','2026-12-07',100,77,1)")
    db.exec('PRAGMA foreign_keys = ON')
    const before = snapshot(db)
    expect(() => migrate(db)).toThrow(MigrationError)
    expect(snapshot(db)).toEqual(before)
  })
})

describe('abertura de uma pasta com banco v1', () => {
  let box: ReturnType<typeof makeSandbox>
  beforeEach(() => {
    box = makeSandbox()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    box.cleanup()
    vi.restoreAllMocks()
  })

  function v1File(): string {
    const path = join(box.dir, 'grao.db')
    const db = openDb(path)
    migrate(db, [migration001])
    seedV1(db)
    db.close()
    return path
  }
  const readOnly = <T,>(path: string, fn: (raw: DatabaseSync) => T): T => {
    const raw = new DatabaseSync(path, { readOnly: true })
    try { return fn(raw) } finally { raw.close() }
  }

  test('startup migra para a v2, mantém tudo e guarda a cópia pré-migração na v1', () => {
    const path = v1File()
    const db0 = openDb(path); const before = data(db0); db0.close()

    const s = startup(box.dir, new Date(2026, 11, 8, 9, 0, 0))
    expect(s.ok).toBe(true)
    if (!s.ok) return
    try {
      expect(s.db.get('PRAGMA user_version')).toEqual({ user_version: 2 })
      expect(data(s.db)).toEqual(before)
      expect(s.db.all('PRAGMA foreign_key_check')).toEqual([])
      expect(s.db.all('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
    } finally {
      s.db.close()
    }

    const copies = readdirSync(join(box.dir, 'backups')).filter((f) => f.startsWith('pre-migracao-v1-'))
    expect(copies).toHaveLength(1)
    const copy = join(box.dir, 'backups', copies[0])
    expect(readOnly(copy, (raw) => raw.prepare('PRAGMA user_version').get())).toEqual({ user_version: 1 })
    expect(readOnly(copy, (raw) => raw.prepare('SELECT * FROM transaction_tags ORDER BY 1, 2').all().length)).toBe(6)
    expect(readOnly(copy, (raw) => raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cards'").get())).toBeUndefined()
  })

  test('startup com migração 2 que falha: abertura recusada e o arquivo segue v1 com tudo', () => {
    const path = v1File()
    const db0 = openDb(path); const before = snapshot(db0); db0.close()
    const broken: Migration = { version: 2, up: (db) => { migration002.up(db); throw new Error('quebrou no fim') } }

    const s = startup(box.dir, new Date(2026, 11, 8, 9, 0, 0), { migrations: [migration001, broken] })
    expect(s).toMatchObject({ ok: false, reason: 'migracao' })
    expect(existsSync(path)).toBe(true)
    const db = openDb(path)
    try {
      expect(snapshot(db)).toEqual(before)
    } finally {
      db.close()
    }
  })
})
