//! Porta de `src/main/backup/auto.ts`: a cópia automática do dia (`auto-AAAA-MM-DD.db`) e a rotação das 7.

use super::export::vacuum_into;
use super::files::{remove_file_force, write_via};
use super::inspect::inspect_backup;
use crate::clock::LocalNow;
use crate::db::connection::Db;
use crate::repo::Res;
use crate::shared::backup::{copies_to_prune, has_data, AutoBackup, PruneCandidate};
use rusqlite::OptionalExtension;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Quantas cópias automáticas ficam guardadas.
pub const AUTO_KEEP: usize = 7;

/// `^auto-(\d{4}-\d{2}-\d{2})\.db$` → a data.
fn auto_date(name: &str) -> Option<&str> {
    let date = name.strip_prefix("auto-")?.strip_suffix(".db")?;
    let b = date.as_bytes();
    let shape = b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        });
    shape.then_some(date)
}

/// Cópias `auto-AAAA-MM-DD.db` pelo nome, da mais recente para a mais antiga, sem abrir nenhuma. Pasta que não
/// existe: nenhuma. Um arquivo no lugar da pasta, ou pasta que não se lê: erro (o `readdirSync` do TS lança).
fn auto_files(backups_dir: &Path) -> io::Result<Vec<(PathBuf, String)>> {
    if !backups_dir.exists() {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    for entry in fs::read_dir(backups_dir)? {
        let name = entry?.file_name();
        let name = name.to_string_lossy();
        if let Some(date) = auto_date(&name) {
            list.push((backups_dir.join(name.as_ref()), date.to_string()));
        }
    }
    // `b.date.localeCompare(a.date)`: datas de mesmo formato, a ordem do texto.
    list.sort_by(|a, b| b.1.cmp(&a.1));
    Ok(list)
}

/// As cópias com o caminho de verdade (o `path` de [`AutoBackup`] é texto).
fn checked(backups_dir: &Path, today: &str) -> io::Result<Vec<(PathBuf, AutoBackup)>> {
    let all: Vec<(PathBuf, AutoBackup)> = auto_files(backups_dir)?
        .into_iter()
        .map(|(path, date)| {
            let b = AutoBackup {
                path: path.to_string_lossy().into_owned(),
                check: inspect_backup(&path),
                future: (date.as_str() > today).then_some(true),
                date,
            };
            (path, b)
        })
        .collect();
    let (now, future): (Vec<_>, Vec<_>) = all.into_iter().partition(|(_, b)| b.future.is_none());
    Ok(now.into_iter().chain(future).collect())
}

/// Cópias automáticas conferidas (resumo de cada uma; as que não abrem vêm com o motivo), da mais recente para a
/// mais antiga. As com data depois de `today` vão para o fim, marcadas `future`. As `pre-*` ficam de fora.
pub fn list_auto_backups(backups_dir: &Path, today: &str) -> io::Result<Vec<AutoBackup>> {
    Ok(checked(backups_dir, today)?
        .into_iter()
        .map(|(_, b)| b)
        .collect())
}

/// O banco tem alguma conta ou algum lançamento.
fn has_rows(db: &Db) -> Res<bool> {
    let one = |sql: &str| db.conn().query_row(sql, [], |_| Ok(())).optional();
    Ok(one("SELECT 1 FROM accounts LIMIT 1")?.is_some()
        || one("SELECT 1 FROM transactions LIMIT 1")?.is_some())
}

/// Uma cópia por dia (`auto-AAAA-MM-DD.db`, via `VACUUM INTO`). Devolve o caminho criado, ou `None` se a de hoje já
/// existe ou se o banco não tem nenhuma conta nem lançamento (uma cópia vazia só empurraria uma boa para fora da
/// rotação). A rotação só roda depois que a cópia nova está no lugar: uma cópia que falha não apaga nenhuma.
pub fn run_auto_backup(db: &Db, backups_dir: &Path, now: &LocalNow) -> Res<Option<PathBuf>> {
    let path = backups_dir.join(format!("auto-{}.db", now.date));
    if path.exists() || !has_rows(db)? {
        return Ok(None);
    }
    fs::create_dir_all(backups_dir)?;
    write_via(&path, now, |temp| vacuum_into(db, temp))?;
    prune_auto_backups(backups_dir, &now.date)?;
    Ok(Some(path))
}

/// Mantém as [`AUTO_KEEP`] cópias mais recentes. Exceções, para não perder a última cópia boa: uma cópia com dados
/// nunca sai se todas as mais novas forem vazias ou inutilizáveis; e as com data no futuro não contam nem saem.
/// Para no primeiro arquivo que não sai (ocupado, sem permissão), como o `rmSync` do TS.
pub fn prune_auto_backups(backups_dir: &Path, today: &str) -> io::Result<()> {
    let list = checked(backups_dir, today)?;
    let candidates: Vec<PruneCandidate> = list
        .iter()
        .map(|(_, b)| PruneCandidate {
            path: b.path.clone(),
            has_data: has_data(b),
            future: b.future,
        })
        .collect();
    for gone in copies_to_prune(&candidates, AUTO_KEEP) {
        if let Some((path, _)) = list.iter().find(|(_, b)| b.path == gone) {
            remove_file_force(path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nome_da_automatica() {
        assert_eq!(auto_date("auto-2026-12-07.db"), Some("2026-12-07"));
        for n in [
            "auto-2026-12-7.db",
            "auto-2026-12-07.db-wal",
            "auto-2026-12-07.DB",
            "Auto-2026-12-07.db",
            "auto-2026_12-07.db",
            "auto-２026-12-07.db",
            "xauto-2026-12-07.db",
        ] {
            assert_eq!(auto_date(n), None, "{n}");
        }
    }
}
