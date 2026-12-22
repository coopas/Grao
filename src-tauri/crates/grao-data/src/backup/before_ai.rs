//! A cópia que o Grão guarda antes da primeira alteração da IA em cada dia (`antes-ia-AAAA-MM-DD.db`), à parte das
//! automáticas: a do dia pode ter sido feita de manhã, sem o que a pessoa lançou depois.

use super::auto::{copies_with_prefix, AUTO_KEEP};
use super::export::vacuum_into;
use super::files::{remove_file_force, write_via};
use crate::clock::LocalNow;
use crate::db::connection::Db;
use crate::repo::Res;
use crate::shared::backup::{copies_to_prune, has_data, AutoBackup, PruneCandidate};
use std::fs;
use std::io;
use std::path::Path;

pub const PREFIX: &str = "antes-ia-";

/// Garante a cópia de hoje. Só `Ok` com ela no lugar. As antigas além das 7 saem depois; se uma não sair, a cópia
/// nova já está feita e o resto fica para o próximo dia.
pub fn ensure(db: &Db, backups_dir: &Path, now: &LocalNow) -> Res<()> {
    let path = backups_dir.join(format!("{PREFIX}{}.db", now.date));
    if path.exists() {
        return Ok(());
    }
    fs::create_dir_all(backups_dir)?;
    write_via(&path, now, |temp| vacuum_into(db, temp))?;
    if let Err(e) = prune(backups_dir, &now.date) {
        crate::report!("ia: não deu para apagar uma cópia antiga: {e}");
    }
    Ok(())
}

/// As cópias de antes da IA, conferidas, da mais recente para a mais antiga (as com data no futuro no fim).
pub fn list(backups_dir: &Path, today: &str) -> io::Result<Vec<AutoBackup>> {
    let mut copies = copies_with_prefix(backups_dir, PREFIX, today)?;
    for copy in &mut copies {
        copy.before_ai = Some(true);
    }
    Ok(copies)
}

fn prune(backups_dir: &Path, today: &str) -> io::Result<()> {
    let candidates: Vec<PruneCandidate> = list(backups_dir, today)?
        .iter()
        .map(|b| PruneCandidate {
            path: b.path.clone(),
            has_data: has_data(b),
            future: b.future,
        })
        .collect();
    for gone in copies_to_prune(&candidates, AUTO_KEEP) {
        remove_file_force(Path::new(&gone))?;
    }
    Ok(())
}
