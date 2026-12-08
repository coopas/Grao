//! Porta do retrato canônico de `conformance/generator/canon.ts` (`dumpWith`) e do `load` do replay
//! (`conformance/generator/replay.gen.test.ts`), no formato descrito em `conformance/README.md`:
//!
//! `{ "userVersion": n, "applicationId": n, "tables": { "<tabela>": { "columns": [...], "rows": [[...], ...] } } }`
//!
//! - tabelas: as de `sqlite_master` que não começam com `sqlite_`, em ordem por unidade UTF-16;
//! - colunas: as de `PRAGMA table_xinfo` sem as escondidas, com `rowid` na frente quando a tabela não tem uma
//!   única coluna `INTEGER` na chave primária;
//! - linhas: `ORDER BY rowid`;
//! - valores: inteiro e real → número (como o `JSON.stringify` do JS: `1000.0` sai `1000`, infinito sai `null`),
//!   texto → string (o que não é UTF-8 vira U+FFFD, como o `node:sqlite` lê), NULL → `null`,
//!   blob → `{"blob": "<hex em minúsculas>"}`.

use crate::db::connection::{error_message, Db};
use crate::db::read::{js_string, template_at};
use crate::db::schema::js_cmp;
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::Connection;
use serde_json::{json, Map, Number, Value};

/// Colunas cujo valor vem do relógio do SQLite: com `mask_volatile`, saem como `"<ts>"` (nenhuma fixture usa).
const VOLATILE: [(&str, &[&str]); 2] = [
    ("transactions", &["created_at", "updated_at"]),
    ("recurrences", &["created_at"]),
];

fn quote_id(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Um número como o JavaScript o escreve em JSON e o `serde_json` o lê de volta.
fn js_number(n: f64) -> Value {
    if !n.is_finite() {
        return Value::Null; // JSON.stringify(Infinity) === 'null'
    }
    if n == n.trunc() {
        // Inteiro exato: o texto do JS não tem ponto, e o `serde_json` o lê como inteiro.
        if n.abs() < 9_223_372_036_854_775_808.0 {
            return Value::from(n as i64); // -0 vira 0
        }
        if (0.0..18_446_744_073_709_551_616.0).contains(&n) {
            return Value::from(n as u64);
        }
    }
    Number::from_f64(n).map_or(Value::Null, Value::Number)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn cell(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => js_number(f),
        ValueRef::Text(_) => Value::String(js_string(v).unwrap_or_default()),
        ValueRef::Blob(b) => json!({ "blob": hex(b) }),
    }
}

fn pragma(c: &Connection, name: &str) -> rusqlite::Result<i64> {
    c.query_row(&format!("PRAGMA {name}"), [], |r| r.get(0))
}

/// O retrato canônico do banco.
pub fn dump(c: &Connection, mask_volatile: bool) -> rusqlite::Result<Value> {
    let mut names: Vec<String> = {
        let mut stmt = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
        // Como o `String(r.name)` do TS: texto que não é UTF-8 vira U+FFFD (e a tabela, que então não acha pelo
        // nome, falha adiante com o mesmo "no such table" do TS).
        let rows = stmt.query_map([], |r| template_at(r, 0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    names.retain(|n| !n.starts_with("sqlite_"));
    names.sort_by(|a, b| js_cmp(a, b));

    let mut tables = Map::new();
    for name in names {
        let mut stmt = c.prepare(&format!("PRAGMA table_xinfo({})", quote_id(&name)))?;
        let info = stmt
            .query_map([], |r| {
                Ok((
                    template_at(r, "name")?,
                    template_at(r, "type")?,
                    // Os números do PRAGMA são sempre inteiros.
                    r.get::<_, i64>("pk")?,
                    r.get::<_, i64>("hidden")?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let pks: Vec<_> = info.iter().filter(|c| c.2 > 0).collect();
        let aliased = pks.len() == 1 && pks[0].1.to_uppercase() == "INTEGER";
        let mut columns: Vec<String> = Vec::new();
        if !aliased {
            columns.push("rowid".to_string());
        }
        columns.extend(info.iter().filter(|c| c.3 == 0).map(|c| c.0.clone()));
        let select = columns
            .iter()
            .enumerate()
            .map(|(i, col)| {
                if col == "rowid" && i == 0 && !aliased {
                    format!("rowid AS c{i}")
                } else {
                    format!("{} AS c{i}", quote_id(col))
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        let masked: &[&str] = if mask_volatile {
            VOLATILE
                .iter()
                .find(|(t, _)| *t == name)
                .map_or(&[], |(_, cols)| cols)
        } else {
            &[]
        };
        let mut stmt = c.prepare(&format!(
            "SELECT {select} FROM {} ORDER BY rowid",
            quote_id(&name)
        ))?;
        let mut rows_out = Vec::new();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let mut values = Vec::with_capacity(columns.len());
            for (i, col) in columns.iter().enumerate() {
                values.push(if masked.contains(&col.as_str()) {
                    Value::String("<ts>".to_string())
                } else {
                    cell(row.get_ref(i)?)
                });
            }
            rows_out.push(Value::Array(values));
        }
        tables.insert(name, json!({ "columns": columns, "rows": rows_out }));
    }
    Ok(json!({
        "userVersion": pragma(c, "user_version")?,
        "applicationId": pragma(c, "application_id")?,
        "tables": tables,
    }))
}

/// Um valor do retrato de volta ao SQLite (`{"blob": hex}` volta a ser bytes). Inteiro vai como inteiro e
/// número quebrado como real: as linhas voltam com a classe que tinham (o replay TS passa todo número como
/// real, o que dá o mesmo em toda coluna INTEGER/REAL das migrações).
fn sql_value(v: &Value) -> Result<SqlValue, String> {
    match v {
        Value::Null => Ok(SqlValue::Null),
        Value::String(s) => Ok(SqlValue::Text(s.clone())),
        Value::Number(n) => match (n.as_i64(), n.as_f64()) {
            (Some(i), _) => Ok(SqlValue::Integer(i)),
            (None, Some(f)) => Ok(SqlValue::Real(f)),
            _ => Err(format!("número fora do alcance no retrato: {n}")),
        },
        Value::Object(o) => match o.get("blob") {
            Some(Value::String(h)) => unhex(h).map(SqlValue::Blob),
            _ => Err(format!("valor que o retrato não tem: {v}")),
        },
        other => Err(format!("valor que o retrato não tem: {other}")),
    }
}

fn unhex(h: &str) -> Result<Vec<u8>, String> {
    if !h.len().is_multiple_of(2) || !h.is_ascii() {
        return Err(format!("blob com hex inválido: {h}"));
    }
    (0..h.len())
        .step_by(2)
        .map(|i| {
            u8::from_str_radix(&h[i..i + 2], 16).map_err(|_| format!("blob com hex inválido: {h}"))
        })
        .collect()
}

/// O passo `load` do replay: `PRAGMA foreign_keys = OFF`, `DELETE FROM` cada tabela do retrato, as linhas com as
/// colunas dele (`rowid` inclusive) e `PRAGMA foreign_keys = ON` (mesmo se falhar). `dump` é o retrato inteiro
/// (`{userVersion, applicationId, tables}`, o campo `tables` do passo); `userVersion` e `applicationId` não são
/// gravados.
///
/// Diferença consciente do `load` do replay TS: aqui tudo vai numa transação. Com sucesso o resultado é o
/// mesmo; se uma linha falha, nada do retrato fica (o TS deixaria a carga pela metade).
pub fn load(db: &Db, dump: &Value) -> Result<(), String> {
    let tables = dump
        .get("tables")
        .and_then(Value::as_object)
        .ok_or("retrato sem \"tables\"")?;
    db.exec("PRAGMA foreign_keys = OFF")
        .map_err(|e| error_message(&e))?;
    let result = db.transaction(|| -> Result<(), LoadError> {
        for name in tables.keys() {
            db.exec(&format!("DELETE FROM {}", quote_id(name)))?;
        }
        for (name, table) in tables {
            let columns = table
                .get("columns")
                .and_then(Value::as_array)
                .ok_or_else(|| format!("{name}: sem \"columns\""))?;
            let columns = columns
                .iter()
                .map(|c| c.as_str().map(quote_id))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| format!("{name}: coluna que não é texto"))?;
            let sql = format!(
                "INSERT INTO {} ({}) VALUES ({})",
                quote_id(name),
                columns.join(", "),
                vec!["?"; columns.len()].join(", ")
            );
            let rows = table
                .get("rows")
                .and_then(Value::as_array)
                .ok_or_else(|| format!("{name}: sem \"rows\""))?;
            let mut stmt = db.conn().prepare(&sql)?;
            for row in rows {
                let values = row
                    .as_array()
                    .ok_or_else(|| format!("{name}: linha que não é lista"))?
                    .iter()
                    .map(sql_value)
                    .collect::<Result<Vec<_>, _>>()?;
                stmt.execute(rusqlite::params_from_iter(values))?;
            }
        }
        Ok(())
    });
    let on = db.exec("PRAGMA foreign_keys = ON");
    result.map_err(|LoadError(e)| e)?;
    on.map_err(|e| error_message(&e))
}

struct LoadError(String);

impl From<rusqlite::Error> for LoadError {
    fn from(e: rusqlite::Error) -> Self {
        LoadError(error_message(&e))
    }
}

impl From<String> for LoadError {
    fn from(e: String) -> Self {
        LoadError(e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numero_como_o_json_do_js() {
        assert_eq!(js_number(1000.0), json!(1000));
        assert_eq!(js_number(-0.0), json!(0));
        assert_eq!(js_number(1.5), json!(1.5));
        assert_eq!(js_number(f64::INFINITY), Value::Null);
        assert_eq!(js_number(1e19), Value::from(10_000_000_000_000_000_000_u64));
        assert_eq!(js_number(1e300), Value::from(1e300));
    }

    #[test]
    fn hex_ida_e_volta() {
        assert_eq!(hex(&[0, 0xab, 0x10]), "00ab10");
        assert_eq!(unhex("00ab10"), Ok(vec![0, 0xab, 0x10]));
        assert!(unhex("abc").is_err());
        assert!(unhex("zz").is_err());
    }
}
