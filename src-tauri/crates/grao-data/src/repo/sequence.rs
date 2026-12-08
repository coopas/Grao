//! Porta de `src/main/repo/sequence.ts`: contadores que nunca voltam atrás, guardados em `settings` (vão junto
//! no backup; a ponte não expõe as chaves `interno.*`). Servem de identidade para o que pode ser excluído e
//! voltar pelo "Desfazer": o id de linha não serve, porque o SQLite reaproveita ids depois de excluir.

use super::errors::Res;
use super::settings::{set_setting, setting_value};
use super::JsValue;
use crate::db::connection::Db;
use crate::shared::text::js_number;

/// `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Valor guardado, se for um inteiro válido (>= 1): `Number(getSetting(...))` do JS, inteiro seguro. Senão `None`
/// (a chave ausente também: `Number(null)` é 0). Um blob guardado entra como no JS: `Number(Uint8Array)` lê os
/// bytes em decimal separados por vírgula (`X'35'` vale 53; dois bytes já dão NaN).
pub(crate) fn stored(db: &Db, key: &str) -> Res<Option<i64>> {
    let n = match setting_value(db, key)? {
        None | Some(JsValue::Null) => return Ok(None),
        Some(JsValue::Text(t)) => js_number(&t),
        Some(JsValue::Blob(b)) => js_number(
            &b.iter()
                .map(|x| x.to_string())
                .collect::<Vec<_>>()
                .join(","),
        ),
        Some(v) => v.number(),
    };
    let safe = n.is_finite() && n.trunc() == n && n.abs() <= MAX_SAFE_INTEGER;
    Ok(if safe && n >= 1.0 {
        Some(n as i64)
    } else {
        None
    })
}

/// Entrega o próximo valor de `key` e avança o contador. `floor` dá o primeiro valor livre pelo que já existe
/// no banco (por exemplo, o maior id + 1): vale quando a chave falta ou ficou atrás. Chamar dentro da transação
/// que usa o valor: se ela falhar, o avanço é desfeito junto.
pub fn next_in_sequence(db: &Db, key: &str, floor: impl FnOnce() -> Res<i64>) -> Res<i64> {
    // A ordem do TS: o guardado primeiro, depois o piso.
    let current = stored(db, key)?.unwrap_or(1);
    let value = current.max(floor()?);
    // `String(value + 1)`: texto, não número (no `node:sqlite` um número iria como REAL).
    set_setting(db, key, &value.saturating_add(1).to_string())?;
    Ok(value)
}

/// Depois de pôr de volta algo com o valor `used`: o contador fica depois dele (nunca volta atrás).
pub fn keep_sequence_above(db: &Db, key: &str, used: i64) -> Res<()> {
    match stored(db, key)? {
        Some(current) if current > used => Ok(()),
        _ => set_setting(db, key, &used.saturating_add(1).to_string()),
    }
}

#[cfg(test)]
mod tests {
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
}
