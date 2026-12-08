import type { Migration } from '../migrate'

type Row = readonly [name: string, art: string]
/** Congela a lista e cada linha dela. */
const frozen = (rows: Row[]): readonly Row[] => Object.freeze(rows.map((r) => Object.freeze(r)))

// Nunca editar: é o retrato da v1. As categorias que a migração 1 cria ficam aqui, e não numa lista
// compartilhada, para que mudar a lista do app mais tarde não mude o que um banco novo recebe na v1.
// [nome exibido, chave da arte sem o prefixo `categorias/`]
const DESPESAS = frozen([
  ['Mercado', 'mercado'], ['Restaurante', 'restaurante'], ['Delivery', 'delivery'],
  ['Transporte', 'transporte'], ['Combustível', 'combustivel'], ['Carro', 'carro'],
  ['Moradia', 'moradia'], ['Aluguel', 'aluguel'], ['Contas de casa', 'contas-de-casa'],
  ['Internet e telefone', 'internet-telefone'], ['Saúde', 'saude'], ['Farmácia', 'farmacia'],
  ['Educação', 'educacao'], ['Lazer', 'lazer'], ['Viagem', 'viagem'],
  ['Assinaturas', 'assinaturas'], ['Compras', 'compras'], ['Roupas', 'roupas'],
  ['Pets', 'pets'], ['Presentes', 'presentes'], ['Cuidados pessoais', 'cuidados-pessoais'],
  ['Academia', 'academia'], ['Impostos e taxas', 'impostos-taxas'], ['Outros', 'outros-despesa']
])
const RECEITAS = frozen([
  ['Salário', 'salario'], ['Freelance', 'freelance'], ['Rendimentos', 'rendimentos'],
  ['Presente recebido', 'presente-recebido'], ['Reembolso', 'reembolso'], ['Venda', 'venda'],
  ['Aluguel recebido', 'aluguel-recebido'], ['Outros', 'outros-receita']
])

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
    const insert = (kind: 'despesa' | 'receita', [name, art]: Row) =>
      db.run('INSERT INTO categories (name, kind, art_key) VALUES (?, ?, ?)', name, kind, `categorias/${art}`)
    DESPESAS.forEach((c) => insert('despesa', c))
    RECEITAS.forEach((c) => insert('receita', c))
  }
}
