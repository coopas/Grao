//! Porta de `src/main/repo/settings.ts`.

use super::errors::Res;
use crate::db::connection::Db;
use rusqlite::OptionalExtension;

pub fn get_setting(db: &Db, key: &str) -> Res<Option<String>> {
    let value = db
        .conn()
        .query_row("SELECT value FROM settings WHERE key = ?", [key], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    Ok(value)
}

pub fn set_setting(db: &Db, key: &str, value: &str) -> Res<()> {
    db.run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::test_db::{mem, one};

    #[test]
    fn ausente_e_none_e_set_grava_e_sobrescreve() {
        let db = mem();
        assert_eq!(get_setting(&db, "tema").unwrap(), None);
        set_setting(&db, "tema", "escuro").unwrap();
        assert_eq!(get_setting(&db, "tema").unwrap().as_deref(), Some("escuro"));
        set_setting(&db, "tema", "claro").unwrap();
        assert_eq!(get_setting(&db, "tema").unwrap().as_deref(), Some("claro"));
        // Uma linha só, com o rowid da primeira gravação (ON CONFLICT ... DO UPDATE, não REPLACE).
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM settings"), 1);
        assert_eq!(one::<i64>(&db, "SELECT rowid FROM settings"), 1);
        assert_eq!(
            one::<String>(&db, "SELECT typeof(value) FROM settings"),
            "text"
        );
    }
}
