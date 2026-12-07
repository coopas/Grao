import type { Migration } from '../migrate'
import { seedCategories } from '../seed'

export const migration001: Migration = {
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('corrente','poupanca','dinheiro','carteira','investimento')),
        initial_balance_cents INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE categories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('despesa','receita')),
        parent_id INTEGER REFERENCES categories(id),
        art_key TEXT,
        archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE transactions (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('despesa','receita','transferencia')),
        status TEXT NOT NULL CHECK (status IN ('pago','pendente')),
        date TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        account_id INTEGER NOT NULL REFERENCES accounts(id),
        dest_account_id INTEGER REFERENCES accounts(id),
        category_id INTEGER REFERENCES categories(id),
        description TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK (
          (kind = 'transferencia' AND dest_account_id IS NOT NULL AND dest_account_id <> account_id AND category_id IS NULL)
          OR (kind IN ('despesa','receita') AND dest_account_id IS NULL AND category_id IS NOT NULL)
        )
      );
      CREATE INDEX idx_transactions_date ON transactions(date);
      CREATE INDEX idx_transactions_account ON transactions(account_id);
      CREATE INDEX idx_transactions_category ON transactions(category_id);
      CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
      CREATE TABLE transaction_tags (
        transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id),
        PRIMARY KEY (transaction_id, tag_id)
      );
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    seedCategories(db)
  }
}
