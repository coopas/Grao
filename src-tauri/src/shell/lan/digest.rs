//! O digest SHA-256 dos dados: um por tabela, sobre o retrato canônico do banco (`grao_data::db::dump`, o mesmo
//! JSON dos testes de conformidade, com as linhas em ordem de `rowid`), e um geral sobre os de cada tabela. O mesmo
//! banco dá sempre os mesmos digests; uma mudança troca o da tabela mudada e o geral.

use std::collections::BTreeMap;

use grao_data::db::connection::Db;
use sha2::{Digest, Sha256};

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// O digest de cada tabela. `Err` com o texto do SQLite se o retrato falhar.
pub fn table_digests(db: &Db) -> Result<BTreeMap<String, String>, String> {
    let dump = grao_data::db::dump::dump(db.conn(), false).map_err(|e| e.to_string())?;
    let tables = dump["tables"]
        .as_object()
        .ok_or_else(|| "retrato sem tabelas".to_string())?;
    Ok(tables
        .iter()
        .map(|(name, table)| (name.clone(), sha256_hex(table.to_string().as_bytes())))
        .collect())
}

/// O digest geral: o SHA-256 das linhas `tabela=digest`, em ordem de nome.
pub fn overall(digests: &BTreeMap<String, String>) -> String {
    let lines: String = digests
        .iter()
        .map(|(table, digest)| format!("{table}={digest}\n"))
        .collect();
    sha256_hex(lines.as_bytes())
}

/// As tabelas cujo digest mudou (entrou, saiu ou é outro), em ordem de nome.
pub fn changed_tables(
    before: &BTreeMap<String, String>,
    after: &BTreeMap<String, String>,
) -> Vec<String> {
    let mut names: Vec<&String> = before.keys().chain(after.keys()).collect();
    names.sort_unstable();
    names.dedup();
    names
        .into_iter()
        .filter(|name| before.get(*name) != after.get(*name))
        .cloned()
        .collect()
}
