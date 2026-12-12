//! Porta de `src/main/repo`: o que lê e grava as tabelas. Cada comando SQL é o do TS, como está (mesmas colunas,
//! mesmo `ORDER BY`, mesmos parâmetros na mesma ordem); cada `UPDATE` marca `updated_at` exatamente onde o TS
//! marca.

pub mod accounts;
pub mod budgets;
pub mod cards;
pub mod categories;
pub mod errors;
pub mod goals;
pub mod maintenance;
pub mod people;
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

/// Um valor de coluna como o `node:sqlite` o entrega ao TS, para as colunas que nenhuma CHECK prende a um tipo
/// (um arquivo mexido à mão pode guardar ali um REAL, um texto ou um blob). TEXT já decodificado como o V8
/// (UTF-8 inválido vira U+FFFD). Gravado de volta ([`ToSql`]), vai como o TS o mandaria: o texto decodificado,
/// os bytes do blob, o número.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum JsValue {
    Null,
    Int(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

impl JsValue {
    pub(crate) fn of(v: rusqlite::types::ValueRef<'_>) -> JsValue {
        use rusqlite::types::ValueRef;
        match v {
            ValueRef::Null => JsValue::Null,
            ValueRef::Integer(i) => JsValue::Int(i),
            ValueRef::Real(f) => JsValue::Real(f),
            ValueRef::Text(t) => JsValue::Text(String::from_utf8_lossy(t).into_owned()),
            ValueRef::Blob(b) => JsValue::Blob(b.to_vec()),
        }
    }

    pub(crate) fn at(r: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<JsValue> {
        Ok(JsValue::of(r.get_ref(idx)?))
    }

    /// `=== 1`.
    pub(crate) fn is_one(&self) -> bool {
        match self {
            JsValue::Int(i) => *i == 1,
            JsValue::Real(f) => *f == 1.0,
            _ => false,
        }
    }

    /// O número que `Number.isInteger` e companhia veriam: texto, blob e `null` não são números (NaN).
    pub(crate) fn number(&self) -> f64 {
        match self {
            JsValue::Int(i) => *i as f64,
            JsValue::Real(f) => *f,
            _ => f64::NAN,
        }
    }

    /// O texto, se o valor é uma string JS.
    pub(crate) fn text(&self) -> Option<&str> {
        match self {
            JsValue::Text(s) => Some(s),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            JsValue::Null => "null",
            JsValue::Int(_) => "inteiro",
            JsValue::Real(_) => "real",
            JsValue::Text(_) => "texto",
            JsValue::Blob(_) => "blob",
        }
    }

    /// Para um campo `string` do tipo compartilhado: o que não é texto o tipo não guarda (`Internal`).
    pub(crate) fn into_text(self, what: &str) -> Res<String> {
        match self {
            JsValue::Text(s) => Ok(s),
            other => Err(not_held(what, &other)),
        }
    }

    /// Para um campo `string | null`.
    pub(crate) fn into_opt_text(self, what: &str) -> Res<Option<String>> {
        match self {
            JsValue::Null => Ok(None),
            other => other.into_text(what).map(Some),
        }
    }

    /// Para um campo inteiro (`i64`): o número inteiro; um REAL sem parte quebrada é o mesmo número JS.
    pub(crate) fn to_int(&self, what: &str) -> Res<i64> {
        match self {
            JsValue::Int(i) => Ok(*i),
            JsValue::Real(f)
                if f.is_finite() && f.trunc() == *f && f.abs() <= 9_007_199_254_740_991.0 =>
            {
                Ok(*f as i64)
            }
            other => Err(not_held(what, other)),
        }
    }

    /// Para um campo `number | null` inteiro.
    pub(crate) fn to_opt_int(&self, what: &str) -> Res<Option<i64>> {
        match self {
            JsValue::Null => Ok(None),
            other => other.to_int(what).map(Some),
        }
    }
}

fn not_held(what: &str, v: &JsValue) -> AppError {
    AppError::Internal(format!(
        "{what}: valor gravado ({}) fora do que o tipo guarda",
        v.kind()
    ))
}

impl rusqlite::ToSql for JsValue {
    fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
        use rusqlite::types::{ToSqlOutput, ValueRef};
        Ok(ToSqlOutput::Borrowed(match self {
            JsValue::Null => ValueRef::Null,
            JsValue::Int(i) => ValueRef::Integer(*i),
            JsValue::Real(f) => ValueRef::Real(*f),
            JsValue::Text(s) => ValueRef::Text(s.as_bytes()),
            JsValue::Blob(b) => ValueRef::Blob(b),
        }))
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
