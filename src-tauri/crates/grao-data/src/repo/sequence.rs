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
mod tests;
