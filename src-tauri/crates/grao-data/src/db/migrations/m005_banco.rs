//! Migração 5. Nunca editar depois de publicada.
//!
//! O banco da conta (`accounts.bank`): o `id` de um banco de `src/shared/bank-list.json` (`nubank`, `itau`…), para a
//! tela mostrar o logo dele no lugar da arte do tipo. `NULL` = sem banco. Sem CHECK: a lista é do app e pode mudar
//! entre versões; um id que saiu dela é tratado como sem banco na tela, mas não é apagado. Coluna nova numa tabela
//! da v2: um banco da v4 continua com tudo o que tinha, e toda conta fica sem banco.

use crate::db::connection::{error_message, Db};
use crate::db::migrate::Migration;

/// Os comandos da migração 5, em ordem.
pub const STEPS: [&str; 1] = [r#"ALTER TABLE accounts ADD COLUMN bank TEXT"#];

fn up(db: &Db) -> Result<(), String> {
    // Um arquivo com o carimbo do Grão mas sem `accounts` (só tabelas estranhas) não é do Grão: a conferência da forma,
    // depois das migrações, o recusa com `nao-e-grao`. Sem a tabela, a migração não tem o que mudar.
    let has_accounts: i64 = db
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'accounts'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| error_message(&e))?;
    if has_accounts == 0 {
        return Ok(());
    }
    for sql in STEPS {
        db.exec(sql).map_err(|e| error_message(&e))?;
    }
    Ok(())
}

pub const MIGRATION_005: Migration = Migration { version: 5, up };
