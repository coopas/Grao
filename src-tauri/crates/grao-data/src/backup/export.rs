//! Porta de `src/main/backup/export.ts`.

use super::files::write_via;
use crate::clock::LocalNow;
use crate::db::connection::Db;
use crate::repo::Res;
use std::path::Path;

/// `VACUUM INTO` o arquivo `temp`: a cópia consistente do banco, num arquivo só, fora do modo WAL.
pub(crate) fn vacuum_into(db: &Db, temp: &Path) -> Res<()> {
    db.run("VACUUM INTO ?", [temp.to_string_lossy().as_ref()])?;
    Ok(())
}

/// Cópia consistente do banco num arquivo só (`VACUUM INTO`, fora do modo WAL), com a versão do esquema no
/// cabeçalho. Falha se `dest` já existe; nunca grava pela metade com o nome final. `now` dá o nome do temporário
/// (no TS, `new Date()`).
pub fn export_backup(db: &Db, dest: &Path, now: &LocalNow) -> Res<()> {
    write_via(dest, now, |temp| vacuum_into(db, temp))
}
