//! Porta de `src/main/db/migrate.ts`: a lista de migrações, a conferência dela e o `migrate`.

use crate::db::connection::{error_message, Db};
use crate::db::migrations::m001_init::MIGRATION_001;
use crate::db::migrations::m002_cartoes::MIGRATION_002;
use std::fmt;

/// O carimbo do Grão no cabeçalho do arquivo ('GRAO').
pub const APP_ID: i64 = 0x4752_414f;

/// Uma migração: a versão a que ela leva e o que ela faz. `Err` leva a mensagem do erro (o `e.message` do TS).
#[derive(Clone, Copy)]
pub struct Migration {
    pub version: u32,
    pub up: fn(&Db) -> Result<(), String>,
}

// As migrações em ./migrations/ — leia antes de mexer:
// - O texto de uma migração publicada fica congelado: nunca edite 001, 002…; mudança de esquema é sempre uma
//   migração nova, com o próximo número (os bancos já migrados nunca rodam a antiga de novo).
// - Apertar uma restrição (um CHECK, um NOT NULL, um tipo) exige consertar as linhas que não passam nela na
//   MESMA migração, antes de criar a restrição: um banco antigo com uma linha fora da regra não pode deixar de abrir.
// - Coluna nova também entra em `COLUMN_SPEC` (backup/columns), o tipo que a importação confere.
static MIGRATIONS: [Migration; 2] = [MIGRATION_001, MIGRATION_002];

/// As migrações do app, em ordem.
pub fn migrations() -> &'static [Migration] {
    &MIGRATIONS
}

/// A maior versão de [`migrations`] (um teste confere).
pub const SCHEMA_VERSION: u32 = 2;

/// Por que o `migrate` recusou ou falhou. O `Display` é o `message` do erro TS correspondente.
#[derive(Debug)]
pub enum MigrateError {
    /// A lista não é 1..N sem repetição nem buraco. Leva a frase inteira ("Lista de migrações inválida: …").
    InvalidList(String),
    /// `NewerDatabaseError`: o arquivo foi gravado por uma versão mais nova do Grão.
    Newer(i64),
    /// `ForeignDatabaseError`: um SQLite com dados de outro programa (nada foi criado nem carimbado nele).
    Foreign,
    /// `MigrationError`: a migração `version` falhou e foi desfeita.
    Failed { version: u32, message: String },
    /// Erro do SQLite fora de uma migração (ao ler `user_version`, por exemplo). No TS ele sobe cru.
    Sqlite(rusqlite::Error),
}

impl fmt::Display for MigrateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            MigrateError::InvalidList(why) => f.write_str(why),
            MigrateError::Newer(v) => write!(f, "Banco na versão {v}, mais nova que a deste app"),
            MigrateError::Foreign => f.write_str("O arquivo não é um banco do Grão"),
            MigrateError::Failed { version, message } => {
                write!(f, "Falha na migração {version}: {message}")
            }
            MigrateError::Sqlite(e) => f.write_str(&error_message(e)),
        }
    }
}

impl std::error::Error for MigrateError {}

impl From<rusqlite::Error> for MigrateError {
    fn from(e: rusqlite::Error) -> Self {
        MigrateError::Sqlite(e)
    }
}

/// Versões 1..N, sem repetição nem buraco, em qualquer ordem. `Err("Lista de migrações inválida: …")`.
pub fn assert_migration_list(list: &[Migration]) -> Result<(), String> {
    let fail = |why: String| Err(format!("Lista de migrações inválida: {why}"));
    if list.is_empty() {
        return fail("vazia".to_string());
    }
    for m in list {
        if m.version < 1 {
            return fail(format!(
                "versão {} não é um inteiro a partir de 1",
                m.version
            ));
        }
    }
    let mut seen: Vec<u32> = Vec::with_capacity(list.len());
    for m in list {
        if seen.contains(&m.version) {
            return fail(format!("versão {} repetida", m.version));
        }
        seen.push(m.version);
    }
    for v in 1..=list.len() {
        if !seen.iter().any(|&s| s as usize == v) {
            return fail(format!("falta a versão {v}"));
        }
    }
    Ok(())
}

fn pragma_int(db: &Db, name: &str) -> rusqlite::Result<i64> {
    db.conn()
        .query_row(&format!("PRAGMA {name}"), [], |r| r.get(0))
}

fn is_empty(db: &Db) -> rusqlite::Result<bool> {
    let mut stmt = db.conn().prepare("SELECT 1 FROM sqlite_master LIMIT 1")?;
    Ok(!stmt.exists([])?)
}

/// O erro de dentro da transação de uma migração, já como o texto que o `MigrationError` leva.
struct Fail(String);

impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Self {
        Fail(error_message(&e))
    }
}

/// Leva o banco à versão mais recente da lista. Só mexe em banco novo (vazio, sem carimbo) ou já do Grão;
/// banco de versão mais nova é recusado antes de qualquer escrita. `user_version` e o carimbo do Grão
/// (`application_id`) entram na mesma transação de cada migração: se ela falha, nada fica carimbado.
/// Devolve `(de, para)`; `user_version` é um inteiro de 32 bits com sinal, por isso `i64`.
pub fn migrate(db: &Db, list: &[Migration]) -> Result<(i64, i64), MigrateError> {
    assert_migration_list(list).map_err(MigrateError::InvalidList)?;
    let from = pragma_int(db, "user_version")?;
    let latest = list.iter().map(|m| i64::from(m.version)).max().unwrap_or(0);
    if from > latest {
        return Err(MigrateError::Newer(from));
    }
    let app_id = pragma_int(db, "application_id")?;
    let stamped = app_id == APP_ID;
    if !stamped && (app_id != 0 || !is_empty(db)?) {
        return Err(MigrateError::Foreign);
    }

    let mut to = from;
    let mut pending: Vec<&Migration> = list
        .iter()
        .filter(|m| i64::from(m.version) > from)
        .collect();
    pending.sort_by_key(|m| m.version);
    for m in pending {
        // user_version e application_id vivem no cabeçalho do arquivo e são revertidos junto com a transação.
        db.transaction(|| -> Result<(), Fail> {
            (m.up)(db).map_err(Fail)?;
            db.exec(&format!("PRAGMA user_version = {}", m.version))?;
            if !stamped {
                db.exec(&format!("PRAGMA application_id = {APP_ID}"))?;
            }
            Ok(())
        })
        .map_err(|Fail(message)| MigrateError::Failed {
            version: m.version,
            message,
        })?;
        to = i64::from(m.version);
    }
    Ok((from, to))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lista_do_app_e_valida_e_schema_version_e_a_maior() {
        assert_eq!(assert_migration_list(migrations()), Ok(()));
        assert_eq!(
            migrations().iter().map(|m| m.version).max(),
            Some(SCHEMA_VERSION)
        );
    }

    #[test]
    fn frases_dos_erros_iguais_as_do_ts() {
        assert_eq!(
            MigrateError::Newer(3).to_string(),
            "Banco na versão 3, mais nova que a deste app"
        );
        assert_eq!(
            MigrateError::Foreign.to_string(),
            "O arquivo não é um banco do Grão"
        );
        let failed = MigrateError::Failed {
            version: 2,
            message: "quebrou".into(),
        };
        assert_eq!(failed.to_string(), "Falha na migração 2: quebrou");
        let none = |_: &Db| Ok(());
        let m = |version| Migration { version, up: none };
        assert_eq!(
            assert_migration_list(&[m(0)]),
            Err("Lista de migrações inválida: versão 0 não é um inteiro a partir de 1".into())
        );
    }
}
