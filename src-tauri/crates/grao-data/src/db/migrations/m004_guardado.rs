//! Migração 4. Nunca editar depois de publicada.
//!
//! A marca "dinheiro guardado" no plano da conta (`account_plans.saved`): uma caixinha, uma poupança ou qualquer
//! conta cujo propósito é guardar. O saldo dela não entra no saldo total do Início (nem na evolução), e as receitas e
//! despesas lançadas nela não entram nas entradas e saídas: o painel mostra o guardado à parte. Sem linha, ou
//! `NULL`/0: a conta conta como sempre contou. Coluna nova numa tabela da migração 3: um banco da v3 continua com
//! tudo o que tinha e nenhuma conta muda de comportamento.

use crate::db::connection::{error_message, Db};
use crate::db::migrate::Migration;

/// Os comandos da migração 4, em ordem.
pub const STEPS: [&str; 1] = [
    r#"ALTER TABLE account_plans ADD COLUMN saved INTEGER CHECK (saved IS NULL OR saved IN (0, 1))"#,
];

fn up(db: &Db) -> Result<(), String> {
    for sql in STEPS {
        db.exec(sql).map_err(|e| error_message(&e))?;
    }
    Ok(())
}

pub const MIGRATION_004: Migration = Migration { version: 4, up };
