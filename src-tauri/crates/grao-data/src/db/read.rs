//! Ler valores do SQLite como o TypeScript os vê pelo `node:sqlite`, para as Tarefas 6 a 12 usarem.
//!
//! O `rusqlite` recusa (`Err`) o que o `node:sqlite` aceita: texto que não é UTF-8 lido como `String`, e um
//! REAL ou um INTEGER numa coluna que o código Rust lê como texto. O `node:sqlite` devolve uma string JS (cada
//! sequência inválida vira U+FFFD) ou um número, e o TS segue em frente. Toda leitura de TEXT que o TS faria
//! como string JS passa por aqui. As leituras de inteiro que ficam com `get::<_, i64>` são de PRAGMAs, que
//! sempre devolvem inteiro.

use crate::shared::text::js_number_text;
use rusqlite::types::ValueRef;
use rusqlite::{Row, RowIndex};

/// `String(v)` de um valor lido pelo `node:sqlite`, ou `None` para NULL. Texto que não é UTF-8 vira U+FFFD
/// (o mesmo decodificador do V8). Número sai como o `String(número)` do JS. Blob sai como `String(Uint8Array)`
/// (os bytes em decimal, separados por vírgula).
pub fn js_string(v: ValueRef<'_>) -> Option<String> {
    match v {
        ValueRef::Null => None,
        ValueRef::Integer(i) => Some(i.to_string()),
        ValueRef::Real(f) => Some(js_number_text(f)),
        ValueRef::Text(t) => Some(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Some(
            b.iter()
                .map(|x| x.to_string())
                .collect::<Vec<_>>()
                .join(","),
        ),
    }
}

/// [`js_string`] da coluna `idx` da linha.
pub fn text_at<I: RowIndex>(row: &Row<'_>, idx: I) -> rusqlite::Result<Option<String>> {
    Ok(js_string(row.get_ref(idx)?))
}

/// O valor dentro de um template literal do JS (`${x}`): NULL vira `"null"`.
pub fn js_template(v: Option<String>) -> String {
    v.unwrap_or_else(|| "null".to_string())
}

/// [`js_template`] da coluna `idx` da linha: o `${r.coluna}` do TS.
pub fn template_at<I: RowIndex>(row: &Row<'_>, idx: I) -> rusqlite::Result<String> {
    Ok(js_template(text_at(row, idx)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn como_o_node_le() {
        assert_eq!(js_string(ValueRef::Null), None);
        assert_eq!(
            js_string(ValueRef::Text(b"a\xffb")).as_deref(),
            Some("a\u{FFFD}b")
        );
        assert_eq!(js_string(ValueRef::Integer(-3)).as_deref(), Some("-3"));
        assert_eq!(js_string(ValueRef::Real(1000.0)).as_deref(), Some("1000"));
        assert_eq!(js_string(ValueRef::Real(0.5)).as_deref(), Some("0.5"));
        assert_eq!(
            js_string(ValueRef::Blob(&[1, 255])).as_deref(),
            Some("1,255")
        );
        assert_eq!(js_template(None), "null");
    }
}
