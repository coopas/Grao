//! Migração 3 (sem contrapartida no TS: o 0.2 parou na 2). Nunca editar depois de publicada.
//!
//! Pessoas, orçamento por categoria, metas das contas, rendimento lançado e o dia útil das contas fixas. Tudo em
//! TABELAS NOVAS, ligadas às antigas por chave: as tabelas da v2 (e o que os roteiros de conformidade gravaram
//! delas) ficam exatamente como eram. Um banco da v2 ganha as tabelas vazias e continua com tudo o que tinha.
//!
//! As CHECKs seguem a regra da migração 2: escritas para nunca dar NULL, e com `typeof` em toda coluna de inteiro e
//! de texto. Assim um valor fora do tipo gravado por fora reprova o `integrity_check` (a abertura e a importação
//! já recusam) e a conferência de tipos da abertura (`db::audit`) não precisa olhar estas tabelas.
//!
//! Apagar uma pessoa, uma conta fixa, uma categoria, uma conta ou um lançamento nunca deixa lixo nem quebra chave
//! estrangeira: os vínculos somem junto (`ON DELETE CASCADE`). O que fica com a linha principal é decidido pelo
//! repositório (por exemplo, os pagamentos de uma pessoa apagada: a tela pergunta).

use crate::db::connection::{error_message, Db};
use crate::db::migrate::Migration;

/// Os comandos da migração 3, em ordem.
pub const STEPS: [&str; 9] = [
    // Pessoas que usam o cartão ou devem algo ("De quem é").
    r#"CREATE TABLE people (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (typeof(name) = 'text' AND length(name) BETWEEN 1 AND 60)
  )"#,
    // De quem é um lançamento (sem linha: meu). A despesa (ou o estorno no cartão) é algo que a pessoa deve; a
    // receita em conta é um pagamento dela.
    r#"CREATE TABLE transaction_people (
    transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE CHECK (typeof(person_id) = 'integer')
  )"#,
    r#"CREATE INDEX idx_transaction_people_person ON transaction_people(person_id)"#,
    // De quem é uma conta fixa: as cobranças geradas herdam.
    r#"CREATE TABLE recurrence_people (
    recurrence_id INTEGER PRIMARY KEY REFERENCES recurrences(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE CHECK (typeof(person_id) = 'integer')
  )"#,
    r#"CREATE INDEX idx_recurrence_people_person ON recurrence_people(person_id)"#,
    // Conta fixa mensal cobrada num dia útil: o N-ésimo do mês (1 a 20) ou o último (-1).
    r#"CREATE TABLE recurrence_rules (
    recurrence_id INTEGER PRIMARY KEY REFERENCES recurrences(id) ON DELETE CASCADE,
    business_day INTEGER NOT NULL CHECK (typeof(business_day) = 'integer' AND (business_day = -1 OR business_day BETWEEN 1 AND 20))
  )"#,
    // Limite mensal de gasto de uma categoria de despesa.
    r#"CREATE TABLE category_budgets (
    category_id INTEGER PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE,
    limit_cents INTEGER NOT NULL CHECK (typeof(limit_cents) = 'integer' AND limit_cents BETWEEN 1 AND 99999999999)
  )"#,
    // O plano de uma conta: meta (valor, data e ilustração), rendimento estimado ao mês em centésimos de ponto
    // percentual (85 = 0,85%) e se entra na reserva de emergência (NULL: pelo tipo da conta).
    r#"CREATE TABLE account_plans (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    goal_cents INTEGER CHECK (goal_cents IS NULL OR (typeof(goal_cents) = 'integer' AND goal_cents BETWEEN 1 AND 99999999999)),
    goal_date TEXT CHECK (goal_date IS NULL OR (typeof(goal_date) = 'text' AND date(goal_date) IS goal_date)),
    goal_art TEXT CHECK (goal_art IS NULL OR (typeof(goal_art) = 'text' AND length(goal_art) BETWEEN 1 AND 64)),
    yield_bp INTEGER CHECK (yield_bp IS NULL OR (typeof(yield_bp) = 'integer' AND yield_bp BETWEEN 1 AND 1000)),
    reserve INTEGER CHECK (reserve IS NULL OR reserve IN (0, 1))
  )"#,
    // O rendimento do mês já lançado numa conta: um por conta e mês. Apagar o lançamento libera o mês.
    r#"CREATE TABLE account_yields (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    month TEXT NOT NULL CHECK (typeof(month) = 'text' AND length(month) = 7 AND date(month || '-01') IS month || '-01'),
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE CHECK (typeof(transaction_id) = 'integer'),
    PRIMARY KEY (account_id, month)
  )"#,
];

fn up(db: &Db) -> Result<(), String> {
    for sql in STEPS {
        db.exec(sql).map_err(|e| error_message(&e))?;
    }
    Ok(())
}

pub const MIGRATION_003: Migration = Migration { version: 3, up };
