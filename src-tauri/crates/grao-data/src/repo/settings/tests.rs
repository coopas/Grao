use super::*;
use crate::repo::errors::AppError;
use crate::repo::test_db::{mem, one};

// Esperado do TS: `getSetting` devolve o texto com U+FFFD; um blob volta como Uint8Array, que o tipo não guarda.
#[test]
fn valor_que_nao_e_utf8_ou_e_blob_le_como_no_ts() {
    let db = mem();
    db.exec("INSERT INTO settings (key, value) VALUES ('a', CAST(X'35FF' AS TEXT)), ('b', X'35')")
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
