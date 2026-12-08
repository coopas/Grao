//! De `src/main/backup/import.ts`, só a conferência de um arquivo antes de importar (`inspectBackup` e o que ela
//! usa: `looksLikeSqlite`, `hasPendingWal`, `integrityOf`, `summary`). A importação em si fica em `backup::import`.

use super::files::{open_read_only, side_files};
use crate::db::connection::sqlite_codes;
use crate::db::migrate::{APP_ID, SCHEMA_VERSION};
use crate::db::read::js_string;
use crate::shared::backup::{BackupInfo, InspectReason, InspectResult};
use rusqlite::types::ValueRef;
use rusqlite::Connection;
use std::fs;
use std::io::Read;
use std::path::Path;

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
/// `SQLITE_CORRUPT`: só o código simples (o `errcode` do `node:sqlite` é o estendido, e o TS compara com 11).
const SQLITE_CORRUPT: i32 = 11;

/// Começa com o cabeçalho do SQLite (100 bytes, os 16 primeiros o texto mágico)? Lido direto do disco, sem abrir
/// como banco. Pasta, arquivo que não existe ou que não abre: não.
pub(crate) fn looks_like_sqlite(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let mut head = [0u8; 100];
    let mut got = 0;
    while got < head.len() {
        match f.read(&mut head[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(_) => return false,
        }
    }
    got == 100 && head[..16] == SQLITE_MAGIC[..]
}

/// Há um `-wal` com bytes ao lado: cópia crua de um banco aberto.
pub(crate) fn has_pending_wal(path: &Path) -> bool {
    let [wal, _, _] = side_files(path);
    fs::metadata(wal).is_ok_and(|m| m.len() > 0)
}

/// O que o `integrity_check` achou.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Integrity {
    Ok,
    /// Só linhas que não passam numa regra (CHECK, NOT NULL), com a primeira tabela: o arquivo está inteiro, os
    /// dados é que não servem (a importação diz isso depois).
    Rule(String),
    Damaged,
}

/// `RULE_LINE`: `^(?:CHECK constraint failed in|NULL value in) "?([A-Za-z_][\w]*)` → a tabela.
fn rule_table(line: &str) -> Option<&str> {
    let rest = line
        .strip_prefix("CHECK constraint failed in ")
        .or_else(|| line.strip_prefix("NULL value in "))?;
    let rest = rest.strip_prefix('"').unwrap_or(rest);
    let b = rest.as_bytes();
    if !b
        .first()
        .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
    {
        return None;
    }
    let end = b
        .iter()
        .position(|c| !(c.is_ascii_alphanumeric() || *c == b'_'))
        .unwrap_or(b.len());
    Some(&rest[..end])
}

/// `integrityOf`: `ok` sozinho; todas as linhas de regra (a primeira tabela); ou estragado.
pub fn integrity_of(rows: &[String]) -> Integrity {
    if rows.len() == 1 && rows[0] == "ok" {
        return Integrity::Ok;
    }
    let tables: Option<Vec<&str>> = rows.iter().map(|r| rule_table(r)).collect();
    match tables {
        Some(t) if !t.is_empty() => Integrity::Rule(t[0].to_string()),
        _ => Integrity::Damaged,
    }
}

/// `pragma(db, name)`: o primeiro valor da linha como número (`Number(...)`), 0 sem linha.
fn pragma(c: &Connection, name: &str) -> rusqlite::Result<f64> {
    let mut stmt = c.prepare(&format!("PRAGMA {name}"))?;
    let mut rows = stmt.query([])?;
    Ok(match rows.next()? {
        None => 0.0,
        Some(r) => match r.get_ref(0)? {
            ValueRef::Integer(i) => i as f64,
            ValueRef::Real(f) => f,
            ValueRef::Null => 0.0,
            v => crate::shared::text::js_number(&js_string(v).unwrap_or_default()),
        },
    })
}

fn has_table(c: &Connection, name: &str) -> rusqlite::Result<bool> {
    let mut stmt = c.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")?;
    let mut rows = stmt.query([name])?;
    Ok(rows.next()?.is_some())
}

/// `Number(...)` de uma contagem.
fn count(c: &Connection, table: &str) -> rusqlite::Result<i64> {
    if !has_table(c, table)? {
        return Ok(0);
    }
    c.query_row(&format!("SELECT COUNT(*) AS n FROM {table}"), [], |r| {
        r.get::<_, i64>(0)
    })
}

fn summary(c: &Connection, schema_version: i64) -> rusqlite::Result<BackupInfo> {
    let transactions = count(c, "transactions")?;
    let accounts = count(c, "accounts")?;
    let (first_date, last_date) = if has_table(c, "transactions")? {
        c.query_row(
            "SELECT MIN(date) AS first, MAX(date) AS last FROM transactions",
            [],
            |r| Ok((js_string(r.get_ref(0)?), js_string(r.get_ref(1)?))),
        )?
    } else {
        (None, None)
    };
    Ok(BackupInfo {
        schema_version,
        transactions,
        accounts,
        first_date,
        last_date,
    })
}

fn integrity_rows(c: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = c.prepare("PRAGMA integrity_check(100)")?;
    let rows = stmt.query_map([], |r| Ok(js_string(r.get_ref(0)?).unwrap_or_default()))?;
    rows.collect()
}

fn inspect_open(path: &Path) -> rusqlite::Result<InspectResult> {
    let c = open_read_only(path)?;
    if pragma(&c, "application_id")? != APP_ID as f64 {
        return Ok(InspectResult::Refused(InspectReason::NaoEGrao));
    }
    let version = pragma(&c, "user_version")?;
    if version > f64::from(SCHEMA_VERSION) {
        return Ok(InspectResult::Refused(InspectReason::VersaoMaisNova));
    }
    if integrity_of(&integrity_rows(&c)?) == Integrity::Damaged {
        return Ok(InspectResult::Refused(InspectReason::Corrompido));
    }
    // `user_version` é um inteiro de 32 bits: a conversão é exata.
    Ok(InspectResult::Ok(summary(&c, version as i64)?))
}

/// Confere um arquivo antes de importar. Abre só para leitura, sem trava e sem WAL: não cria nada ao lado do
/// arquivo nem muda um byte dele. Nunca falha: sem cabeçalho do SQLite → `ilegivel`; `-wal` com bytes ao lado →
/// `incompleto`; de outro programa → `nao-e-grao`; versão maior → `versao-mais-nova`; `integrity_check` com algo
/// além de linhas de regra → `corrompido`; erro do SQLite `CORRUPT` → `corrompido`, qualquer outro → `ilegivel`.
///
/// Não tem guarda própria contra nomes que terminam em ponto ou espaço (o Windows leria outro arquivo, o sem o
/// ponto): quem chama passa antes por `assert_importable` (`backup::import`) ou pelo `pick` dos canais
/// (`ipc::backup_handlers`), que recusam esses nomes.
pub fn inspect_backup(path: &Path) -> InspectResult {
    if !looks_like_sqlite(path) {
        return InspectResult::Refused(InspectReason::Ilegivel);
    }
    // Cópia crua de um banco aberto: o que está no -wal ao lado não entraria (o arquivo é aberto imutável).
    if has_pending_wal(path) {
        return InspectResult::Refused(InspectReason::Incompleto);
    }
    match inspect_open(path) {
        Ok(r) => r,
        // Cabeçalho do SQLite, mas o resto não se lê: páginas estragadas (CORRUPT) ou não é banco (NOTADB).
        Err(e) => InspectResult::Refused(match sqlite_codes(&e) {
            Some((_, extended)) if extended == SQLITE_CORRUPT => InspectReason::Corrompido,
            _ => InspectReason::Ilegivel,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integridade_como_no_ts() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(integrity_of(&s(&["ok"])), Integrity::Ok);
        assert_eq!(integrity_of(&s(&[])), Integrity::Damaged);
        assert_eq!(integrity_of(&s(&["ok", "ok"])), Integrity::Damaged);
        assert_eq!(
            integrity_of(&s(&[
                "CHECK constraint failed in transactions",
                "NULL value in \"accounts\".name"
            ])),
            Integrity::Rule("transactions".into())
        );
        assert_eq!(
            integrity_of(&s(&["NULL value in accounts.name"])),
            Integrity::Rule("accounts".into())
        );
        assert_eq!(
            integrity_of(&s(&[
                "CHECK constraint failed in accounts",
                "row 3 missing from index x"
            ])),
            Integrity::Damaged
        );
        // `[A-Za-z_]` no começo; `\w` é só ASCII.
        assert_eq!(
            integrity_of(&s(&["NULL value in 1abc"])),
            Integrity::Damaged
        );
        assert_eq!(
            integrity_of(&s(&["NULL value in _tábua"])),
            Integrity::Rule("_t".into())
        );
        assert_eq!(
            integrity_of(&s(&["CHECK constraint failed in  x"])),
            Integrity::Damaged
        );
    }
}
