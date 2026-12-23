//! Migração 6. Nunca editar depois de publicada.
//!
//! Caixinhas e investimentos: o vínculo de uma conta com uma caixinha (`investment_profiles`), os lotes, as mudanças
//! de percentual, os eventos (abertura, aporte, resgate) e a ligação deles com os lançamentos, as taxas do CDI com o
//! histórico de correções, as conferências com o banco e o plano de aportes. Só TABELAS NOVAS: nenhuma conta antiga
//! muda até a pessoa a vincular.
//!
//! Aqui só ficam FATOS. Saldo estimado, curva e imposto são sempre recalculados, nunca gravados.
//!
//! `investment_postings.transaction_id` NÃO some em cascata, de propósito: apagar por fora um lançamento de um aporte
//! ou resgate falha na chave estrangeira em vez de deixar o evento sem o dinheiro. O caminho certo é reverter o evento.
//!
//! As CHECKs seguem a regra das migrações 2 e 3: nunca dão NULL, e `typeof` em toda coluna de inteiro e de texto.

use crate::db::connection::{error_message, Db};
use crate::db::migrate::Migration;

/// Os comandos da migração 6, em ordem.
pub const STEPS: [&str; 20] = [
    // Uma caixinha por conta. `cdi_bp`: o percentual das aplicações novas (10000 = 100% do CDI). `cut_tx_id`: o maior
    // lançamento na hora do vínculo (os de depois, sem evento, aparecem como "sem vínculo").
    r#"CREATE TABLE investment_profiles (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (typeof(mode) = 'text' AND mode IN ('manual', 'cdi')),
    product TEXT NOT NULL CHECK (typeof(product) = 'text' AND product IN ('manual', 'cdb', 'rdb')),
    institution TEXT NOT NULL CHECK (typeof(institution) = 'text' AND length(institution) <= 60),
    objective TEXT NOT NULL CHECK (typeof(objective) = 'text' AND length(objective) <= 60),
    liquidity TEXT NOT NULL CHECK (typeof(liquidity) = 'text' AND liquidity IN ('diaria', 'carencia', 'vencimento')),
    settle_days INTEGER NOT NULL CHECK (typeof(settle_days) = 'integer' AND settle_days BETWEEN 0 AND 60),
    partial INTEGER NOT NULL CHECK (typeof(partial) = 'integer' AND partial IN (0, 1)),
    cdi_bp INTEGER CHECK (cdi_bp IS NULL OR (typeof(cdi_bp) = 'integer' AND cdi_bp BETWEEN 1 AND 50000)),
    grace_days INTEGER CHECK (grace_days IS NULL OR (typeof(grace_days) = 'integer' AND grace_days BETWEEN 1 AND 7300)),
    maturity TEXT CHECK (maturity IS NULL OR (typeof(maturity) = 'text' AND date(maturity) IS maturity)),
    cut_date TEXT NOT NULL CHECK (typeof(cut_date) = 'text' AND date(cut_date) IS cut_date),
    cut_tx_id INTEGER NOT NULL CHECK (typeof(cut_tx_id) = 'integer' AND cut_tx_id >= 0),
    state TEXT NOT NULL CHECK (typeof(state) = 'text' AND state IN ('ativa', 'encerrada')),
    tax_rule TEXT NOT NULL CHECK (typeof(tax_rule) = 'text' AND length(tax_rule) BETWEEN 1 AND 40),
    version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version >= 1),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP CHECK (typeof(created_at) = 'text'),
    CHECK ((mode = 'manual') = (product = 'manual')),
    CHECK (mode = 'manual' OR cdi_bp IS NOT NULL)
  )"#,
    // O que aconteceu. `amount_cents`: o dinheiro que saiu da conta (aporte) ou caiu nela (resgate); na abertura, o
    // valor contábil. `request_id` + `request_data`: repetir o mesmo pedido não grava duas vezes.
    r#"CREATE TABLE investment_events (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES investment_profiles(account_id) ON DELETE CASCADE CHECK (typeof(account_id) = 'integer'),
    kind TEXT NOT NULL CHECK (typeof(kind) = 'text' AND kind IN ('abertura', 'aporte', 'resgate')),
    state TEXT NOT NULL CHECK (typeof(state) = 'text' AND state IN ('confirmado', 'transito', 'conciliar', 'revertido')),
    requested_on TEXT NOT NULL CHECK (typeof(requested_on) = 'text' AND date(requested_on) IS requested_on),
    settled_on TEXT CHECK (settled_on IS NULL OR (typeof(settled_on) = 'text' AND date(settled_on) IS settled_on)),
    amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents BETWEEN 0 AND 99999999999),
    counter_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL CHECK (counter_account_id IS NULL OR typeof(counter_account_id) = 'integer'),
    forecast_net_cents INTEGER CHECK (forecast_net_cents IS NULL OR (typeof(forecast_net_cents) = 'integer' AND forecast_net_cents BETWEEN 0 AND 99999999999)),
    request_id TEXT UNIQUE CHECK (request_id IS NULL OR (typeof(request_id) = 'text' AND length(request_id) BETWEEN 1 AND 100)),
    request_data TEXT CHECK (request_data IS NULL OR typeof(request_data) = 'text'),
    note TEXT NOT NULL CHECK (typeof(note) = 'text' AND length(note) <= 500),
    reason TEXT NOT NULL CHECK (typeof(reason) = 'text' AND length(reason) <= 500),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP CHECK (typeof(created_at) = 'text'),
    reverted_at TEXT CHECK (reverted_at IS NULL OR typeof(reverted_at) = 'text')
  )"#,
    r#"CREATE INDEX idx_investment_events_account ON investment_events(account_id, requested_on)"#,
    r#"CREATE INDEX idx_investment_events_counter ON investment_events(counter_account_id)"#,
    // O dinheiro aplicado numa data. `cost_cents`/`acquired_on` nulos: posição sem histórico (sem estimativa de
    // imposto). `base_cents`: o valor sobre o qual o fator corre; `book_cents`: a parte já no livro (custo mais juro
    // reconhecido antes do vínculo). Os três são os de origem: o que já saiu está em `redemption_allocations`.
    r#"CREATE TABLE investment_lots (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES investment_profiles(account_id) ON DELETE CASCADE CHECK (typeof(account_id) = 'integer'),
    event_id INTEGER NOT NULL REFERENCES investment_events(id) ON DELETE CASCADE CHECK (typeof(event_id) = 'integer'),
    acquired_on TEXT CHECK (acquired_on IS NULL OR (typeof(acquired_on) = 'text' AND date(acquired_on) IS acquired_on)),
    yield_start TEXT NOT NULL CHECK (typeof(yield_start) = 'text' AND date(yield_start) IS yield_start),
    cost_cents INTEGER CHECK (cost_cents IS NULL OR (typeof(cost_cents) = 'integer' AND cost_cents BETWEEN 1 AND 99999999999)),
    base_cents INTEGER NOT NULL CHECK (typeof(base_cents) = 'integer' AND base_cents BETWEEN 1 AND 99999999999),
    book_cents INTEGER NOT NULL CHECK (typeof(book_cents) = 'integer' AND book_cents BETWEEN 0 AND 99999999999),
    maturity TEXT CHECK (maturity IS NULL OR (typeof(maturity) = 'text' AND date(maturity) IS maturity)),
    grace_until TEXT CHECK (grace_until IS NULL OR (typeof(grace_until) = 'text' AND date(grace_until) IS grace_until)),
    retired INTEGER NOT NULL DEFAULT 0 CHECK (typeof(retired) = 'integer' AND retired IN (0, 1))
  )"#,
    r#"CREATE INDEX idx_investment_lots_account ON investment_lots(account_id, acquired_on)"#,
    r#"CREATE INDEX idx_investment_lots_event ON investment_lots(event_id)"#,
    // O percentual do CDI de um lote a partir de uma data (inclusive), até a próxima: a chave impede sobreposição.
    r#"CREATE TABLE investment_terms (
    lot_id INTEGER NOT NULL REFERENCES investment_lots(id) ON DELETE CASCADE CHECK (typeof(lot_id) = 'integer'),
    from_date TEXT NOT NULL CHECK (typeof(from_date) = 'text' AND date(from_date) IS from_date),
    cdi_bp INTEGER NOT NULL CHECK (typeof(cdi_bp) = 'integer' AND cdi_bp BETWEEN 1 AND 50000),
    PRIMARY KEY (lot_id, from_date)
  )"#,
    // Os lançamentos de um evento. `linked` = 1: o lançamento já existia (reverter só desfaz a ligação).
    r#"CREATE TABLE investment_postings (
    transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id),
    event_id INTEGER NOT NULL REFERENCES investment_events(id) ON DELETE CASCADE CHECK (typeof(event_id) = 'integer'),
    role TEXT NOT NULL CHECK (typeof(role) = 'text' AND role IN ('aporte', 'custo', 'rendimento', 'perda', 'provisorio')),
    linked INTEGER NOT NULL DEFAULT 0 CHECK (typeof(linked) = 'integer' AND linked IN (0, 1))
  )"#,
    r#"CREATE INDEX idx_investment_postings_event ON investment_postings(event_id)"#,
    // Quanto de cada lote saiu num resgate. Imposto e custo nulos: não se sabe.
    r#"CREATE TABLE redemption_allocations (
    event_id INTEGER NOT NULL REFERENCES investment_events(id) ON DELETE CASCADE CHECK (typeof(event_id) = 'integer'),
    lot_id INTEGER NOT NULL REFERENCES investment_lots(id) ON DELETE CASCADE CHECK (typeof(lot_id) = 'integer'),
    cost_cents INTEGER CHECK (cost_cents IS NULL OR (typeof(cost_cents) = 'integer' AND cost_cents BETWEEN 0 AND 99999999999)),
    base_cents INTEGER NOT NULL CHECK (typeof(base_cents) = 'integer' AND base_cents BETWEEN 0 AND 99999999999),
    book_cents INTEGER NOT NULL CHECK (typeof(book_cents) = 'integer' AND book_cents BETWEEN 0 AND 99999999999),
    gross_cents INTEGER NOT NULL CHECK (typeof(gross_cents) = 'integer' AND gross_cents BETWEEN 0 AND 99999999999),
    iof_cents INTEGER CHECK (iof_cents IS NULL OR (typeof(iof_cents) = 'integer' AND iof_cents BETWEEN 0 AND 99999999999)),
    ir_cents INTEGER CHECK (ir_cents IS NULL OR (typeof(ir_cents) = 'integer' AND ir_cents BETWEEN 0 AND 99999999999)),
    source TEXT NOT NULL CHECK (typeof(source) = 'text' AND source IN ('estimado', 'extrato')),
    PRIMARY KEY (event_id, lot_id)
  )"#,
    r#"CREATE INDEX idx_redemption_allocations_lot ON redemption_allocations(lot_id)"#,
    // As taxas publicadas, como texto decimal ("12.15"), a revisão em vigor e, à parte, as que foram corrigidas.
    r#"CREATE TABLE market_rates (
    series INTEGER NOT NULL CHECK (typeof(series) = 'integer'),
    date TEXT NOT NULL CHECK (typeof(date) = 'text' AND date(date) IS date),
    value TEXT NOT NULL CHECK (typeof(value) = 'text' AND length(value) BETWEEN 1 AND 20),
    unit TEXT NOT NULL CHECK (typeof(unit) = 'text' AND length(unit) BETWEEN 1 AND 20),
    source TEXT NOT NULL CHECK (typeof(source) = 'text' AND length(source) BETWEEN 1 AND 40),
    fetched_at TEXT NOT NULL CHECK (typeof(fetched_at) = 'text'),
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
    PRIMARY KEY (series, date)
  )"#,
    r#"CREATE TABLE market_rate_history (
    series INTEGER NOT NULL CHECK (typeof(series) = 'integer'),
    date TEXT NOT NULL CHECK (typeof(date) = 'text' AND date(date) IS date),
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
    value TEXT NOT NULL CHECK (typeof(value) = 'text' AND length(value) BETWEEN 1 AND 20),
    fetched_at TEXT NOT NULL CHECK (typeof(fetched_at) = 'text'),
    replaced_at TEXT NOT NULL CHECK (typeof(replaced_at) = 'text'),
    PRIMARY KEY (series, date, revision)
  )"#,
    // O que o extrato do banco disse numa data. `expected_cents`: o que o Grão calculava para a mesma data e base.
    r#"CREATE TABLE investment_snapshots (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES investment_profiles(account_id) ON DELETE CASCADE CHECK (typeof(account_id) = 'integer'),
    date TEXT NOT NULL CHECK (typeof(date) = 'text' AND date(date) IS date),
    basis TEXT NOT NULL CHECK (typeof(basis) = 'text' AND basis IN ('bruto', 'liquido')),
    value_cents INTEGER NOT NULL CHECK (typeof(value_cents) = 'integer' AND value_cents BETWEEN 0 AND 99999999999),
    expected_cents INTEGER CHECK (expected_cents IS NULL OR (typeof(expected_cents) = 'integer' AND expected_cents BETWEEN 0 AND 99999999999)),
    last_rate_date TEXT CHECK (last_rate_date IS NULL OR (typeof(last_rate_date) = 'text' AND date(last_rate_date) IS last_rate_date)),
    reason TEXT NOT NULL CHECK (typeof(reason) = 'text' AND length(reason) <= 500),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP CHECK (typeof(created_at) = 'text')
  )"#,
    r#"CREATE INDEX idx_investment_snapshots_account ON investment_snapshots(account_id, date)"#,
    // O plano de aportes de uma conta guardada (caixinha ou não).
    r#"CREATE TABLE contribution_plans (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    source_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL CHECK (source_account_id IS NULL OR typeof(source_account_id) = 'integer'),
    day INTEGER NOT NULL CHECK (typeof(day) = 'integer' AND day BETWEEN 1 AND 31),
    policy TEXT NOT NULL CHECK (typeof(policy) = 'text' AND policy IN ('antes', 'depois', 'mesmo'))
  )"#,
    // `once` = 0: o valor de `month` em diante; `once` = 1: só naquele mês (zero = pular).
    r#"CREATE TABLE contribution_amounts (
    account_id INTEGER NOT NULL REFERENCES contribution_plans(account_id) ON DELETE CASCADE CHECK (typeof(account_id) = 'integer'),
    month TEXT NOT NULL CHECK (typeof(month) = 'text' AND length(month) = 7 AND date(month || '-01') IS month || '-01'),
    once INTEGER NOT NULL CHECK (typeof(once) = 'integer' AND once IN (0, 1)),
    amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents BETWEEN 0 AND 99999999999),
    PRIMARY KEY (account_id, month, once)
  )"#,
    // Os avisos que a pessoa dispensou, pela chave da ocorrência (cada aviso aparece uma vez por ocorrência).
    r#"CREATE TABLE investment_alerts (
    key TEXT PRIMARY KEY NOT NULL CHECK (typeof(key) = 'text' AND length(key) BETWEEN 1 AND 120),
    dismissed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP CHECK (typeof(dismissed_at) = 'text')
  )"#,
    // A última consulta a cada série que deu certo (mesmo sem taxa nova).
    r#"CREATE TABLE market_checks (
    series INTEGER PRIMARY KEY CHECK (typeof(series) = 'integer'),
    checked_at TEXT NOT NULL CHECK (typeof(checked_at) = 'text')
  )"#,
];

fn up(db: &Db) -> Result<(), String> {
    for sql in STEPS {
        db.exec(sql).map_err(|e| error_message(&e))?;
    }
    Ok(())
}

pub const MIGRATION_006: Migration = Migration { version: 6, up };
