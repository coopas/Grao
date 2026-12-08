//! Porta de `src/main/repo/settings.ts`.

use super::errors::Res;
use super::JsValue;
use crate::db::connection::Db;
use rusqlite::OptionalExtension;

/// O valor guardado como o `node:sqlite` o entrega (`value` é TEXT sem CHECK de tipo: um arquivo mexido pode ter
/// um blob ali; texto que não é UTF-8 vem com U+FFFD).
pub(crate) fn setting_value(db: &Db, key: &str) -> Res<Option<JsValue>> {
    Ok(db
        .conn()
        .query_row("SELECT value FROM settings WHERE key = ?", [key], |r| {
            JsValue::at(r, 0)
        })
        .optional()?)
}

/// Um blob guardado (o TS devolveria um Uint8Array) o tipo `String` não guarda: `Internal`.
pub fn get_setting(db: &Db, key: &str) -> Res<Option<String>> {
    match setting_value(db, key)? {
        None => Ok(None),
        Some(v) => v.into_opt_text(&format!("configuração {key}")),
    }
}

/// Uma preferência da tela (`settings.get`): o texto guardado, ou `None` se não há ou se o valor não é texto (um
/// blob gravado por fora). Diferença declarada do 0.2, que entregava o `Uint8Array` à tela (onde quebraria): com
/// `null` a tela usa o padrão dela, como numa preferência nunca gravada. Só para as chaves da tela; os contadores
/// `interno.*` têm a leitura deles (`repo::sequence`).
pub fn get_ui_setting(db: &Db, key: &str) -> Res<Option<String>> {
    Ok(match setting_value(db, key)? {
        Some(JsValue::Text(t)) => Some(t),
        _ => None,
    })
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
    use crate::repo::errors::AppError;
    use crate::repo::test_db::{mem, one};

    // Esperado do TS: `getSetting` devolve o texto com U+FFFD; um blob volta como Uint8Array, que o tipo não guarda.
    #[test]
    fn valor_que_nao_e_utf8_ou_e_blob_le_como_no_ts() {
        let db = mem();
        db.exec(
            "INSERT INTO settings (key, value) VALUES ('a', CAST(X'35FF' AS TEXT)), ('b', X'35')",
        )
        .unwrap();
        assert_eq!(get_setting(&db, "a").unwrap().as_deref(), Some("5\u{FFFD}"));
        assert!(matches!(get_setting(&db, "b"), Err(AppError::Internal(_))));
    }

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
