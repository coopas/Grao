//! Porta de `src/main/db/migrations/002-cartoes.ts`. Nunca editar depois de publicada: é o retrato da passagem
//! da v1 para a v2.
//!
//! Cartões, faturas, recorrências e a reconstrução de `transactions` (um lançamento passa a ser de uma conta OU
//! de um cartão). O SQLite não muda NOT NULL nem CHECK de coluna existente: a tabela é refeita.
//!
//! Roda dentro da transação de `migrate`, com `foreign_keys` ligado. Com ele ligado, `DROP TABLE transactions`
//! apagaria em cascata as linhas de `transaction_tags`; por isso as etiquetas saem para uma cópia, a tabela delas
//! é derrubada antes, e só então `transactions` é trocada. Cada passo é um comando separado; qualquer erro
//! desfaz a transação inteira e o banco continua na v1, com tudo o que tinha.
//!
//! Cada item de [`STEPS`] é o texto do TS caractere por caractere, com as interpolações já expandidas:
//! `int(col)` = `typeof(col) = 'integer'`, `date(col)` = `date(col) IS col` e
//! `month(col)` = `length(col) = 7 AND date(col || '-01') IS col || '-01'`.

use crate::db::connection::{error_message, Db};
use crate::db::migrate::Migration;

/// Os comandos da migração 2, em ordem.
pub const STEPS: [&str; 20] = [
    // 1. Etiquetas dos lançamentos guardadas fora da tabela que depende de `transactions`.
    r#"CREATE TABLE transaction_tags_v1 AS SELECT * FROM transaction_tags"#,
    r#"DROP TABLE transaction_tags"#,
    // 2. Tabelas novas. Toda CHECK é escrita para nunca dar NULL (no SQLite, CHECK que dá NULL passa):
    // cada coluna anulável de que um ramo depende aparece com IS NULL / IS NOT NULL, e `IS` no lugar de `=`.
    r#"CREATE TABLE cards (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(limit_cents) = 'integer' AND limit_cents >= 0),
    closing_day INTEGER NOT NULL CHECK (typeof(closing_day) = 'integer' AND closing_day BETWEEN 1 AND 31),
    due_day INTEGER NOT NULL CHECK (typeof(due_day) = 'integer' AND due_day BETWEEN 1 AND 31),
    pay_account_id INTEGER REFERENCES accounts(id),
    art_key TEXT,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
  )"#,
    r#"CREATE TABLE invoices (
    id INTEGER PRIMARY KEY,
    card_id INTEGER NOT NULL REFERENCES cards(id),
    close_month TEXT NOT NULL CHECK (length(close_month) = 7 AND date(close_month || '-01') IS close_month || '-01'),
    closing_date TEXT NOT NULL CHECK (date(closing_date) IS closing_date),
    due_date TEXT NOT NULL CHECK (date(due_date) IS due_date),
    UNIQUE (card_id, close_month),
    UNIQUE (id, card_id), -- alvo das chaves (fatura, cartão) de transactions
    CHECK (substr(closing_date, 1, 7) = close_month),
    CHECK (due_date > closing_date)
  )"#,
    r#"CREATE TABLE recurrences (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('despesa','receita','transferencia')),
    account_id INTEGER REFERENCES accounts(id),
    card_id INTEGER REFERENCES cards(id),
    dest_account_id INTEGER REFERENCES accounts(id),
    category_id INTEGER REFERENCES categories(id),
    description TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL CHECK (unit IN ('dia','semana','mes','ano')),
    every INTEGER NOT NULL DEFAULT 1 CHECK (typeof(every) = 'integer' AND every BETWEEN 1 AND 99),
    start_date TEXT NOT NULL CHECK (date(start_date) IS start_date),
    end_date TEXT CHECK (date(end_date) IS end_date),
    auto INTEGER NOT NULL DEFAULT 0 CHECK (auto IN (0, 1)),
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    generated_through TEXT CHECK (date(generated_through) IS generated_through),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (
      (kind = 'transferencia' AND account_id IS NOT NULL AND dest_account_id IS NOT NULL AND dest_account_id <> account_id
        AND card_id IS NULL AND category_id IS NULL)
      OR (kind = 'despesa' AND category_id IS NOT NULL AND dest_account_id IS NULL AND (
        (account_id IS NOT NULL AND card_id IS NULL) OR (account_id IS NULL AND card_id IS NOT NULL)))
      OR (kind = 'receita' AND account_id IS NOT NULL AND category_id IS NOT NULL AND card_id IS NULL AND dest_account_id IS NULL)
    ),
    CHECK (card_id IS NULL OR auto = 1)
  )"#,
    r#"CREATE TABLE recurrence_amounts (
    recurrence_id INTEGER NOT NULL REFERENCES recurrences(id) ON DELETE CASCADE,
    from_date TEXT NOT NULL CHECK (date(from_date) IS from_date),
    amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
    PRIMARY KEY (recurrence_id, from_date)
  )"#,
    // 3. `transactions` refeita: conta opcional, cartão, fatura, parcelas e ocorrência de recorrência.
    // As colunas da v1 mantêm as regras da v1 (dados já gravados têm de passar); as novas são estritas.
    r#"CREATE TABLE transactions_new (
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
    recurrence_date TEXT CHECK (date(recurrence_date) IS recurrence_date),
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
      typeof(installment_group) = 'integer' AND typeof(installment_number) = 'integer' AND typeof(installment_count) = 'integer'
      AND card_id IS NOT NULL AND kind = 'despesa'
      AND installment_count BETWEEN 2 AND 24 AND installment_number BETWEEN 1 AND installment_count)),
    CHECK (recurrence_id IS NULL OR recurrence_date IS NOT NULL)
  )"#,
    r#"INSERT INTO transactions_new (id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at)
    SELECT id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at
    FROM transactions"#,
    r#"DROP TABLE transactions"#,
    r#"ALTER TABLE transactions_new RENAME TO transactions"#,
    // 4. Índices: os três da v1, com a mesma definição, e os novos.
    r#"CREATE INDEX idx_transactions_date ON transactions(date)"#,
    r#"CREATE INDEX idx_transactions_account ON transactions(account_id)"#,
    r#"CREATE INDEX idx_transactions_category ON transactions(category_id)"#,
    r#"CREATE INDEX idx_transactions_card ON transactions(card_id)"#,
    r#"CREATE INDEX idx_transactions_invoice ON transactions(invoice_id)"#,
    r#"CREATE INDEX idx_transactions_group ON transactions(installment_group)"#,
    r#"CREATE UNIQUE INDEX idx_transactions_occurrence ON transactions(recurrence_id, recurrence_date) WHERE recurrence_id IS NOT NULL"#,
    // 5. Etiquetas de volta, com a mesma definição da migração 1 (e a cascata agora para a tabela nova).
    r#"CREATE TABLE transaction_tags (
        transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id),
        PRIMARY KEY (transaction_id, tag_id)
      )"#,
    r#"INSERT INTO transaction_tags (transaction_id, tag_id) SELECT transaction_id, tag_id FROM transaction_tags_v1"#,
    r#"DROP TABLE transaction_tags_v1"#,
];

fn up(db: &Db) -> Result<(), String> {
    for sql in STEPS {
        db.exec(sql).map_err(|e| error_message(&e))?;
    }
    // Com `foreign_keys` ligado o banco já recusaria órfãos no INSERT; a conferência pega também os que vieram
    // de antes (um arquivo mexido de fora) e vale mesmo com o PRAGMA desligado.
    let broken = foreign_key_check(db).map_err(|e| error_message(&e))?;
    if !broken.is_empty() {
        let where_ = broken
            .iter()
            .take(5)
            .map(|(table, rowid, parent)| format!("{table} {rowid} → {parent}"))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "chave estrangeira quebrada ({}): {where_}",
            broken.len()
        ));
    }
    Ok(())
}

/// `PRAGMA foreign_key_check`: (tabela, rowid, tabela-pai). O rowid sai como o JS o escreveria (`null` numa
/// tabela WITHOUT ROWID, que as migrações não criam).
fn foreign_key_check(db: &Db) -> rusqlite::Result<Vec<(String, String, String)>> {
    let mut stmt = db.conn().prepare("PRAGMA foreign_key_check")?;
    let rows = stmt.query_map([], |r| {
        let rowid: Option<i64> = r.get(1)?;
        Ok((
            r.get::<_, String>(0)?,
            rowid.map_or_else(|| "null".to_string(), |n| n.to_string()),
            r.get::<_, String>(2)?,
        ))
    })?;
    rows.collect()
}

pub const MIGRATION_002: Migration = Migration { version: 2, up };
