//! Porta de `src/main/backup/kept.ts`: todas as cópias que o Grão guarda, para a tela de recuperação. A cópia de
//! "logo antes" de uma troca que deu errado pode ser a única com as mudanças do dia, e precisa aparecer junto das
//! automáticas.

use super::auto::list_auto_backups;
use super::inspect::inspect_backup;
use crate::shared::backup::{AutoBackup, CopyKind, InspectResult, KeptCopy};
use chrono::{DateTime, Datelike, Local, Timelike};
use std::fs;
use std::io;
use std::path::Path;

/// `AAAA-MM-DDTHH:MM:SS` local da hora de modificação do arquivo.
fn mtime_at(path: &Path) -> io::Result<String> {
    let d: DateTime<Local> = fs::metadata(path)?.modified()?.into();
    Ok(format!(
        "{}-{:02}-{:02}T{:02}:{:02}:{:02}",
        d.year(),
        d.month(),
        d.day(),
        d.hour(),
        d.minute(),
        d.second().min(59)
    ))
}

/// `AAAAMMDD-HHMMSS` do nome em `AAAA-MM-DDTHH:MM:SS`.
fn stamp_at(s: &str) -> String {
    format!(
        "{}-{}-{}T{}:{}:{}",
        &s[0..4],
        &s[4..6],
        &s[6..8],
        &s[9..11],
        &s[11..13],
        &s[13..15]
    )
}

fn digits(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|c| c.is_ascii_digit())
}

/// `-\d+`.
fn dash_number(s: &str) -> bool {
    s.strip_prefix('-')
        .is_some_and(|d| !d.is_empty() && d.bytes().all(|c| c.is_ascii_digit()))
}

/// `(\d{8}-\d{6})(-\d+)?\.db$` depois do prefixo → o carimbo.
fn stamped_tail(rest: &str) -> Option<&str> {
    let rest = rest.strip_suffix(".db")?;
    let stamp = rest.get(..15).filter(|s| s.is_ascii())?;
    let ok = digits(&stamp[..8], 8) && stamp.as_bytes()[8] == b'-' && digits(&stamp[9..], 6);
    let extra = &rest[15..];
    (ok && (extra.is_empty() || dash_number(extra))).then_some(stamp)
}

/// `STAMPED`: `^pre-importacao-(\d{8}-\d{6})(-\d+)?\.db$` e `^(?:anterior|corrompido)-(\d{8}-\d{6})(-\d+)?\.db$`.
fn stamped(name: &str) -> Option<(CopyKind, &str)> {
    if let Some(rest) = name.strip_prefix("pre-importacao-") {
        return stamped_tail(rest).map(|s| (CopyKind::PreImportacao, s));
    }
    let rest = name
        .strip_prefix("anterior-")
        .or_else(|| name.strip_prefix("corrompido-"))?;
    stamped_tail(rest).map(|s| (CopyKind::Anterior, s))
}

/// `PRE_MIGRATION`: `^pre-migracao-v\d+(-\d{8}-\d{6})?(-\d+)?\.db$`.
fn pre_migration(name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix("pre-migracao-v")
        .and_then(|r| r.strip_suffix(".db"))
    else {
        return false;
    };
    let n = rest.bytes().take_while(u8::is_ascii_digit).count();
    if n == 0 {
        return false;
    }
    let tail = &rest[n..];
    // `(-\d+)?` sozinho, ou o carimbo e depois `(-\d+)?`.
    let without_stamp = tail.is_empty() || dash_number(tail);
    let with_stamp = tail.get(..16).is_some_and(|s| {
        s.is_ascii()
            && s.as_bytes()[0] == b'-'
            && digits(&s[1..9], 8)
            && s.as_bytes()[9] == b'-'
            && digits(&s[10..], 6)
    }) && {
        let after = &tail[16..];
        after.is_empty() || dash_number(after)
    };
    without_stamp || with_stamp
}

/// Os nomes de uma pasta; pasta que não existe ou não se lê: nenhum.
fn list(dir: &Path) -> Vec<String> {
    match fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// Cópias guardadas, da mais nova para a mais antiga. Automáticas aparecem mesmo inutilizáveis (com o motivo); as
/// outras só se abrirem como banco do Grão (um arquivo estragado guardado de lado não é cópia de nada). As com
/// data depois de `today` vão para o fim. Erro só quando a lista das automáticas não se lê (um arquivo no lugar
/// da pasta de cópias), como no TS.
pub fn list_kept_copies(
    data_dir: &Path,
    backups_dir: &Path,
    today: &str,
) -> io::Result<Vec<KeptCopy>> {
    let mut copies: Vec<KeptCopy> = list_auto_backups(backups_dir, today)?
        .into_iter()
        .map(|b| {
            let mut at = format!("{}T00:00:00", b.date);
            // A hora vem do arquivo; a data, do nome.
            if let Ok(m) = mtime_at(Path::new(&b.path)) {
                if m.starts_with(&b.date) {
                    at = m;
                }
            }
            KeptCopy {
                backup: b,
                kind: CopyKind::Auto,
                at,
            }
        })
        .collect();

    let mut add = |path: &Path, kind: CopyKind, at: String| {
        let check = inspect_backup(path);
        if !matches!(check, InspectResult::Ok(_)) {
            return;
        }
        let date = at.chars().take(10).collect::<String>();
        // Relógio errado quando a cópia foi feita: como nas automáticas, vai para o fim e nunca é sugerida.
        let future = (date.as_str() > today).then_some(true);
        copies.push(KeptCopy {
            backup: AutoBackup {
                path: path.to_string_lossy().into_owned(),
                date,
                check,
                future,
            },
            kind,
            at,
        });
    };
    for dir in [backups_dir, data_dir] {
        // `dir === backupsDir` do TS: o mesmo texto (as duas pastas iguais passam as duas vezes por aqui).
        let is_backups = dir.as_os_str() == backups_dir.as_os_str();
        for name in list(dir) {
            let path = dir.join(&name);
            if let Some((kind, stamp)) = stamped(&name) {
                add(&path, kind, stamp_at(stamp));
            }
            if is_backups && pre_migration(&name) {
                // Sumiu no meio: fica de fora.
                if let Ok(at) = mtime_at(&path) {
                    add(&path, CopyKind::PreMigracao, at);
                }
            }
        }
    }
    // Mais nova primeiro; as com data no futuro ficam no fim (ordenação estável, como a do JS).
    copies.sort_by(|a, b| {
        let fa = a.backup.future.unwrap_or(false);
        let fb = b.backup.future.unwrap_or(false);
        fa.cmp(&fb).then_with(|| b.at.cmp(&a.at))
    });
    Ok(copies)
}

/// Quantas cópias guardadas além das automáticas, só pelos nomes (sem abrir nenhuma): é o número da aba Backup,
/// que não pode conferir arquivo por arquivo a cada vez que abre.
pub fn count_kept_copies(data_dir: &Path, backups_dir: &Path) -> usize {
    let mut n = 0;
    for dir in [backups_dir, data_dir] {
        let is_backups = dir.as_os_str() == backups_dir.as_os_str();
        for name in list(dir) {
            if stamped(&name).is_some() || (is_backups && pre_migration(&name)) {
                n += 1;
            }
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nomes_das_copias() {
        assert_eq!(
            stamped("pre-importacao-20261207-093000.db"),
            Some((CopyKind::PreImportacao, "20261207-093000"))
        );
        assert_eq!(
            stamped("pre-importacao-20261207-093000-12.db"),
            Some((CopyKind::PreImportacao, "20261207-093000"))
        );
        assert_eq!(
            stamped("corrompido-20261205-120000.db"),
            Some((CopyKind::Anterior, "20261205-120000"))
        );
        assert_eq!(
            stamped("anterior-20261207-101500.db").map(|x| x.0),
            Some(CopyKind::Anterior)
        );
        for n in [
            "anterior-20261207-101500.db-wal",
            "anterior-20261207-101500-.db",
            "anterior-2026120-101500.db",
            "anterior-20261207_101500.db",
            "pre-importacao-20261207-093000-x.db",
            "auto-2026-12-07.db",
        ] {
            assert_eq!(stamped(n), None, "{n}");
        }
        for n in [
            "pre-migracao-v1.db",
            "pre-migracao-v12-3.db",
            "pre-migracao-v1-20261208-101010.db",
            "pre-migracao-v1-20261208-101010-2.db",
            "pre-migracao-v2-20261208.db",
        ] {
            assert!(pre_migration(n), "{n}");
        }
        for n in [
            "pre-migracao-v.db",
            "pre-migracao-1.db",
            "pre-migracao-v1-.db",
            "pre-migracao-v1-20261208-10101.db",
            "pre-migracao-v1.db-wal",
            "pre-migracao-v1-20261208-101010-.db",
        ] {
            assert!(!pre_migration(n), "{n}");
        }
        assert_eq!(stamp_at("20261207-093000"), "2026-12-07T09:30:00");
    }
}
