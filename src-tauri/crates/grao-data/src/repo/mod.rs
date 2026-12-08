//! Porta de `src/main/repo`: o que lê e grava as tabelas. Cada comando SQL é o do TS, como está (mesmas colunas,
//! mesmo `ORDER BY`, mesmos parâmetros na mesma ordem); cada `UPDATE` marca `updated_at` exatamente onde o TS
//! marca.

pub mod accounts;
pub mod cards;
pub mod categories;
pub mod errors;
pub mod recurrences;
pub mod sequence;
pub mod settings;
pub mod tags;
pub mod transactions;

pub use errors::{AppError, Res};

use rusqlite::types::Value;

/// `r.archived === 1` do TS: só o número 1 (uma coluna sem CHECK pode guardar outra coisa).
pub(crate) fn is_one(v: &Value) -> bool {
    match v {
        Value::Integer(i) => *i == 1,
        Value::Real(r) => *r == 1.0,
        _ => false,
    }
}

#[cfg(test)]
pub(crate) mod test_db {
    use crate::db::connection::Db;
    use crate::db::migrate::{migrate, migrations};
    use rusqlite::functions::FunctionFlags;
    use std::sync::{Arc, Mutex};

    /// `:memory:` migrado, como o `makeEnv` dos testes TS.
    pub fn mem() -> Db {
        let db = Db::open_memory().unwrap();
        migrate(&db, migrations()).unwrap();
        db
    }

    /// O texto que `current_timestamp` devolve no banco de [`with_clock`].
    #[derive(Clone)]
    pub struct Stamp(Arc<Mutex<String>>);

    impl Stamp {
        pub fn set(&self, s: &str) {
            *self.0.lock().unwrap() = s.to_string();
        }
    }

    /// Como [`mem`], com `current_timestamp` controlado (para ver onde `updated_at` muda).
    pub fn with_clock() -> (Db, Stamp) {
        let db = Db::open_memory().unwrap();
        let stamp = Stamp(Arc::new(Mutex::new("2026-12-01 08:00:00".to_string())));
        let s = stamp.clone();
        db.conn()
            .create_scalar_function(
                "current_timestamp",
                0,
                FunctionFlags::SQLITE_UTF8,
                move |_| Ok(s.0.lock().unwrap().clone()),
            )
            .unwrap();
        migrate(&db, migrations()).unwrap();
        (db, stamp)
    }

    /// Um valor de uma consulta de uma linha só.
    pub fn one<T: rusqlite::types::FromSql>(db: &Db, sql: &str) -> T {
        db.conn().query_row(sql, [], |r| r.get(0)).unwrap()
    }
}
