//! Porta de `src/main/backup/recover.ts`: as saídas da tela de recuperação. O banco que não abre nunca é apagado: é
//! renomeado ao lado, junto com os seus `-wal`/`-shm`, e continua na pasta dos dados.

use super::files::{free_path, remove_with_side_files, rename_retrying, side_files};
use super::import::{assert_importable, caught, data_at_risk, stage_replacement, swap_in};
use crate::clock::LocalNow;
use crate::repo::errors::RiskStage;
use crate::repo::{AppError, Res};
use std::io;
use std::path::{Path, PathBuf};

/// O banco e os seus anexos, na ordem do TS (`[livePath, ...sideFiles(livePath)]`).
fn with_sides(path: &Path) -> [PathBuf; 4] {
    let [wal, shm, journal] = side_files(path);
    [path.to_path_buf(), wal, shm, journal]
}

/// Renomeia o banco e os anexos do SQLite para `<prefixo>-AAAAMMDD-HHMMSS.db` (e `.db-wal`...) na mesma pasta.
/// Anexos sem o banco (sobras de um banco que sumiu) também vão: nada é apagado. Devolve o nome usado, ou `None` se
/// não havia nada para guardar.
pub fn set_aside(live: &Path, now: &LocalNow, prefix: &str) -> io::Result<Option<PathBuf>> {
    let from = with_sides(live);
    let present: Vec<bool> = from.iter().map(|p| p.exists()).collect();
    if !present.iter().any(|&p| p) {
        return Ok(None);
    }
    let dir = live.parent().unwrap_or(Path::new(""));
    let aside = free_path(dir, &format!("{prefix}-{}", now.stamp()));
    let targets = with_sides(&aside);
    for (i, f) in from.iter().enumerate() {
        if present[i] {
            rename_retrying(f, &targets[i])?;
        }
    }
    Ok(Some(aside))
}

/// Desfaz [`set_aside`].
fn put_back(aside: &Path, live: &Path) -> io::Result<()> {
    let targets = with_sides(live);
    for (i, f) in with_sides(aside).iter().enumerate() {
        if f.exists() {
            rename_retrying(f, &targets[i])?;
        }
    }
    Ok(())
}

/// Troca o banco que não abre por uma cópia (ou por um backup escolhido). A cópia é preparada e conferida antes de
/// mexer no banco; depois o banco é guardado de lado (`<prefix>-…`) e a cópia entra no lugar. Se a troca falhar, o
/// banco guardado volta para o lugar. Devolve o nome com que o banco foi guardado (`None`: não havia banco).
pub fn recover_from_backup(
    live: &Path,
    backup: &Path,
    now: &LocalNow,
    prefix: &str,
) -> Res<Option<PathBuf>> {
    assert_importable(backup, live)?;
    // Uma cópia que não migra para esta versão já volta como a recusa `migracao` (ver `stage_replacement`).
    let temp = stage_replacement(backup, live, now, true)?;
    let mut aside: Option<PathBuf> = None;
    let swapped = caught(|| -> Res<()> {
        aside = set_aside(live, now, prefix)?;
        swap_in(&temp, live, now)
    });
    if let Err(e) = swapped {
        crate::report!("recuperação: a troca falhou: {e}");
        remove_with_side_files(&temp)?;
        let Some(aside) = aside else {
            return Err(e); // nada foi movido
        };
        if live.exists() {
            // Não deveria acontecer: algo ocupou o lugar.
            return Err(data_at_risk(&aside, RiskStage::Recuperacao));
        }
        if let Err(back) = put_back(&aside, live) {
            crate::report!("recuperação: não foi possível devolver o arquivo: {back}");
            return Err(data_at_risk(&aside, RiskStage::Recuperacao));
        }
        return Err(AppError::ReplaceUndone(
            "A cópia não pôde ser colocada no lugar. O arquivo de dados ficou como estava."
                .to_string(),
        ));
    }
    Ok(aside)
}

/// "Começar do zero": guarda o banco de lado; a próxima abertura cria um banco vazio.
pub fn start_fresh(live: &Path, now: &LocalNow, prefix: &str) -> Res<Option<PathBuf>> {
    let aside = set_aside(live, now, prefix)?;
    if super::files::failpoint::hit("fresh-panic") {
        panic!("pânico simulado depois de guardar o banco de lado");
    }
    Ok(aside)
}

#[cfg(test)]
mod tests;
