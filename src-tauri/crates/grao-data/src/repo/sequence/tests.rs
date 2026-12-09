use super::*;
use crate::repo::errors::AppError;
use crate::repo::settings::get_setting;
use crate::repo::test_db::mem;

const KEY: &str = "interno.teste";

fn stored(db: &Db) -> Option<String> {
    get_setting(db, KEY).unwrap()
}

#[test]
fn contador_nunca_volta_e_usa_o_piso() {
    let db = mem();
    // Chave ausente: max(1, piso).
    assert_eq!(next_in_sequence(&db, KEY, || Ok(0)).unwrap(), 1);
    assert_eq!(stored(&db).as_deref(), Some("2"));
    assert_eq!(next_in_sequence(&db, KEY, || Ok(7)).unwrap(), 7);
    assert_eq!(next_in_sequence(&db, KEY, || Ok(7)).unwrap(), 8);
    assert_eq!(stored(&db).as_deref(), Some("9"));
    // O piso caiu (algo foi excluído): o contador não volta.
    assert_eq!(next_in_sequence(&db, KEY, || Ok(1)).unwrap(), 9);
    // Chave atrás do piso (backup antigo, chave mexida): vale o piso.
    set_setting(&db, KEY, "2").unwrap();
    assert_eq!(next_in_sequence(&db, KEY, || Ok(10)).unwrap(), 10);
    assert_eq!(stored(&db).as_deref(), Some("11"));
    // keep_sequence_above não diminui; empurra para depois do usado.
    keep_sequence_above(&db, KEY, 4).unwrap();
    assert_eq!(stored(&db).as_deref(), Some("11"));
    keep_sequence_above(&db, KEY, 11).unwrap();
    assert_eq!(stored(&db).as_deref(), Some("12"));
    keep_sequence_above(&db, "interno.outra", 4).unwrap();
    assert_eq!(
        get_setting(&db, "interno.outra").unwrap().as_deref(),
        Some("5")
    );
}

#[test]
fn guardado_que_nao_e_inteiro_de_um_para_cima_conta_como_ausente() {
    let db = mem();
    for bad in ["abc", "0", "-3", "1.5", "", "9007199254740992", "NaN"] {
        set_setting(&db, KEY, bad).unwrap();
        assert_eq!(next_in_sequence(&db, KEY, || Ok(3)).unwrap(), 3, "{bad:?}");
        set_setting(&db, KEY, bad).unwrap();
        keep_sequence_above(&db, KEY, 1).unwrap();
        assert_eq!(stored(&db).as_deref(), Some("2"), "{bad:?}");
    }
    // `Number(texto)` do JS: apara, aceita "5.0", expoente e hexadecimal.
    for (text, value) in [(" 7 ", 7), ("5.0", 5), ("1e1", 10), ("0x10", 16)] {
        set_setting(&db, KEY, text).unwrap();
        assert_eq!(
            next_in_sequence(&db, KEY, || Ok(1)).unwrap(),
            value,
            "{text:?}"
        );
    }
}

#[test]
fn dentro_de_uma_transacao_que_falha_o_avanco_e_desfeito() {
    let db = mem();
    next_in_sequence(&db, KEY, || Ok(1)).unwrap();
    let r: Res<()> = db.transaction(|| {
        next_in_sequence(&db, KEY, || Ok(1))?;
        Err(AppError::Internal("falha".into()))
    });
    assert!(r.is_err());
    assert_eq!(stored(&db).as_deref(), Some("2"));
}

#[test]
fn o_piso_e_consultado_depois_do_guardado_e_seu_erro_volta() {
    let db = mem();
    let r = next_in_sequence(&db, KEY, || Err(AppError::Internal("piso".into())));
    assert!(matches!(r, Err(AppError::Internal(m)) if m == "piso"));
    assert_eq!(stored(&db), None);
}

// Esperados do TS (`nextInSequence`/`keepSequenceAbove` sobre as mesmas linhas).
#[test]
fn valor_em_blob_ou_que_nao_e_utf8_conta_como_no_ts() {
    for (value, next, after) in [
        ("X'35'", 53, "54"),
        ("X'3536'", 2, "3"),
        ("CAST(X'35FF' AS TEXT)", 2, "3"),
    ] {
        let db = mem();
        db.exec(&format!(
            "INSERT INTO settings (key, value) VALUES ('{KEY}', {value})"
        ))
        .unwrap();
        assert_eq!(
            next_in_sequence(&db, KEY, || Ok(2)).unwrap(),
            next,
            "{value}"
        );
        assert_eq!(stored(&db).as_deref(), Some(after), "{value}");
    }
    // `keepSequenceAbove`: o blob X'39' vale 57 > 4, e fica como está.
    let db = mem();
    db.exec(&format!(
        "INSERT INTO settings (key, value) VALUES ('{KEY}', X'39')"
    ))
    .unwrap();
    keep_sequence_above(&db, KEY, 4).unwrap();
    assert_eq!(
        crate::repo::test_db::one::<String>(&db, "SELECT typeof(value) FROM settings"),
        "blob"
    );
}
