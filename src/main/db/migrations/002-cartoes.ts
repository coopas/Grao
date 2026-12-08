import type { Migration } from '../migrate'

// Nunca editar depois de publicada: é o retrato da passagem da v1 para a v2.
//
// Cartões, faturas, recorrências e a reconstrução de `transactions` (um lançamento passa a ser de uma
// conta OU de um cartão). O SQLite não muda NOT NULL nem CHECK de coluna existente: a tabela é refeita.
//
// Roda dentro da transação de `migrate`, com `foreign_keys` ligado (o `openDb` liga, e o PRAGMA não
// pode ser mudado dentro de uma transação). Com ele ligado, `DROP TABLE transactions` apagaria em
// cascata as linhas de `transaction_tags`; por isso as etiquetas saem para uma cópia, a tabela delas é
// derrubada antes, e só então `transactions` é trocada. A ordem também é segura com `foreign_keys`
// desligado. Cada passo é um comando separado; qualquer erro desfaz a transação inteira e o banco
// continua na v1, com tudo o que tinha.

/** Inteiro de verdade (nem texto, nem real, nem NULL). */
const int = (col: string) => `typeof(${col}) = 'integer'`
/** 'AAAA-MM-DD' que existe no calendário (o SQLite normaliza 30/02, e a comparação recusa); NULL passa. */
const date = (col: string) => `date(${col}) IS ${col}`
/** 'AAAA-MM' de um mês que existe. */
const month = (col: string) => `length(${col}) = 7 AND date(${col} || '-01') IS ${col} || '-01'`

const STEPS: readonly string[] = [
  // 1. Etiquetas dos lançamentos guardadas fora da tabela que depende de `transactions`.
  'CREATE TABLE transaction_tags_v1 AS SELECT * FROM transaction_tags',
  'DROP TABLE transaction_tags',

  // 2. Tabelas novas. Toda CHECK é escrita para nunca dar NULL (no SQLite, CHECK que dá NULL passa):
  // cada coluna anulável de que um ramo depende aparece com IS NULL / IS NOT NULL, e `IS` no lugar de `=`.
  `CREATE TABLE cards (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (${int('limit_cents')} AND limit_cents >= 0),
    closing_day INTEGER NOT NULL CHECK (${int('closing_day')} AND closing_day BETWEEN 1 AND 31),
    due_day INTEGER NOT NULL CHECK (${int('due_day')} AND due_day BETWEEN 1 AND 31),
    pay_account_id INTEGER REFERENCES accounts(id),
    art_key TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
  )`,
  `CREATE TABLE invoices (
    id INTEGER PRIMARY KEY,
    card_id INTEGER NOT NULL REFERENCES cards(id),
    close_month TEXT NOT NULL CHECK (${month('close_month')}),
    closing_date TEXT NOT NULL CHECK (${date('closing_date')}),
    due_date TEXT NOT NULL CHECK (${date('due_date')}),
    UNIQUE (card_id, close_month),
    UNIQUE (id, card_id), -- alvo das chaves (fatura, cartão) de transactions
    CHECK (substr(closing_date, 1, 7) = close_month),
    CHECK (due_date > closing_date)
  )`,
  `CREATE TABLE recurrences (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('despesa','receita','transferencia')),
    account_id INTEGER REFERENCES accounts(id),
    card_id INTEGER REFERENCES cards(id),
    dest_account_id INTEGER REFERENCES accounts(id),
    category_id INTEGER REFERENCES categories(id),
    description TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL CHECK (unit IN ('dia','semana','mes','ano')),
    every INTEGER NOT NULL DEFAULT 1 CHECK (${int('every')} AND every BETWEEN 1 AND 99),
    start_date TEXT NOT NULL CHECK (${date('start_date')}),
    end_date TEXT CHECK (${date('end_date')}),
    auto INTEGER NOT NULL DEFAULT 0 CHECK (auto IN (0, 1)),
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    generated_through TEXT CHECK (${date('generated_through')}),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (
      (kind = 'transferencia' AND account_id IS NOT NULL AND dest_account_id IS NOT NULL AND dest_account_id <> account_id
        AND card_id IS NULL AND category_id IS NULL)
      OR (kind = 'despesa' AND category_id IS NOT NULL AND dest_account_id IS NULL AND (
        (account_id IS NOT NULL AND card_id IS NULL) OR (account_id IS NULL AND card_id IS NOT NULL)))
      OR (kind = 'receita' AND account_id IS NOT NULL AND category_id IS NOT NULL AND card_id IS NULL AND dest_account_id IS NULL)
    ),
    CHECK (card_id IS NULL OR auto = 1)
  )`,
  `CREATE TABLE recurrence_amounts (
    recurrence_id INTEGER NOT NULL REFERENCES recurrences(id) ON DELETE CASCADE,
    from_date TEXT NOT NULL CHECK (${date('from_date')}),
    amount_cents INTEGER NOT NULL CHECK (${int('amount_cents')} AND amount_cents > 0),
    PRIMARY KEY (recurrence_id, from_date)
  )`,

  // 3. `transactions` refeita: conta opcional, cartão, fatura, parcelas e ocorrência de recorrência.
  // As colunas da v1 mantêm as regras da v1 (dados já gravados têm de passar); as novas são estritas.
  `CREATE TABLE transactions_new (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('despesa','receita','transferencia')),
    status TEXT NOT NULL CHECK (status IN ('pago','pendente')),
    date TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    account_id INTEGER REFERENCES accounts(id),
    dest_account_id INTEGER REFERENCES accounts(id),
    category_id INTEGER REFERENCES categories(id),
    description TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    card_id INTEGER REFERENCES cards(id),
    dest_card_id INTEGER REFERENCES cards(id),
    invoice_id INTEGER REFERENCES invoices(id),
    invoice_moved INTEGER NOT NULL DEFAULT 0 CHECK (invoice_moved IN (0, 1)),
    installment_group INTEGER,
    installment_number INTEGER,
    installment_count INTEGER,
    recurrence_id INTEGER REFERENCES recurrences(id) ON DELETE SET NULL,
    recurrence_date TEXT CHECK (${date('recurrence_date')}),
    -- A fatura é do próprio cartão: da compra/estorno (card_id) ou do pagamento (dest_card_id).
    -- Chave composta com alguma coluna NULL não é conferida: cada uma vale só para o seu tipo de linha.
    FOREIGN KEY (invoice_id, card_id) REFERENCES invoices (id, card_id),
    FOREIGN KEY (invoice_id, dest_card_id) REFERENCES invoices (id, card_id),
    CHECK (
      (kind = 'transferencia' AND account_id IS NOT NULL AND card_id IS NULL AND category_id IS NULL AND (
         (dest_account_id IS NOT NULL AND dest_card_id IS NULL AND dest_account_id <> account_id)
      OR (dest_account_id IS NULL AND dest_card_id IS NOT NULL AND status = 'pago')))
      OR (kind IN ('despesa','receita') AND dest_account_id IS NULL AND dest_card_id IS NULL AND category_id IS NOT NULL AND (
         (account_id IS NOT NULL AND card_id IS NULL)
      OR (account_id IS NULL AND card_id IS NOT NULL AND status = 'pago')))
    ),
    CHECK ((card_id IS NULL AND dest_card_id IS NULL) = (invoice_id IS NULL)),
    CHECK (invoice_moved = 0 OR invoice_id IS NOT NULL),
    CHECK ((installment_group IS NULL AND installment_number IS NULL AND installment_count IS NULL) OR (
      ${int('installment_group')} AND ${int('installment_number')} AND ${int('installment_count')}
      AND card_id IS NOT NULL AND kind = 'despesa'
      AND installment_count BETWEEN 2 AND 24 AND installment_number BETWEEN 1 AND installment_count)),
    CHECK (recurrence_id IS NULL OR recurrence_date IS NOT NULL)
  )`,
  `INSERT INTO transactions_new (id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at)
    SELECT id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at
    FROM transactions`,
  'DROP TABLE transactions',
  'ALTER TABLE transactions_new RENAME TO transactions',

  // 4. Índices: os três da v1, com a mesma definição, e os novos.
  'CREATE INDEX idx_transactions_date ON transactions(date)',
  'CREATE INDEX idx_transactions_account ON transactions(account_id)',
  'CREATE INDEX idx_transactions_category ON transactions(category_id)',
  'CREATE INDEX idx_transactions_card ON transactions(card_id)',
  'CREATE INDEX idx_transactions_invoice ON transactions(invoice_id)',
  'CREATE INDEX idx_transactions_group ON transactions(installment_group)',
  'CREATE UNIQUE INDEX idx_transactions_occurrence ON transactions(recurrence_id, recurrence_date) WHERE recurrence_id IS NOT NULL',

  // 5. Etiquetas de volta, com a mesma definição da migração 1 (e a cascata agora para a tabela nova).
  `CREATE TABLE transaction_tags (
        transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id),
        PRIMARY KEY (transaction_id, tag_id)
      )`,
  'INSERT INTO transaction_tags (transaction_id, tag_id) SELECT transaction_id, tag_id FROM transaction_tags_v1',
  'DROP TABLE transaction_tags_v1'
]

export const migration002: Migration = {
  version: 2,
  up(db) {
    for (const sql of STEPS) db.exec(sql)
    // Com `foreign_keys` ligado o banco já recusaria órfãos no INSERT; a conferência pega também os que
    // vieram de antes (um arquivo mexido de fora) e vale mesmo com o PRAGMA desligado.
    const broken = db.all<{ table: string; rowid: number; parent: string }>('PRAGMA foreign_key_check')
    if (broken.length) {
      const where = broken.slice(0, 5).map((b) => `${b.table} ${b.rowid} → ${b.parent}`).join(', ')
      throw new Error(`chave estrangeira quebrada (${broken.length}): ${where}`)
    }
  }
}
