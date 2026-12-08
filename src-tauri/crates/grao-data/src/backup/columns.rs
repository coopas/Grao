//! Porta de `src/main/backup/columns.ts`: o tipo de cada coluna de cada tabela, num lugar só. A importação confere
//! cada valor de cada linha do backup contra isto antes de gravar (o esquema do arquivo pode ter aceitado texto numa
//! coluna de inteiro, bytes numa de texto ou uma data que não existe). Coluna nova numa migração entra aqui também:
//! um teste compara esta lista com as tabelas do app e falha se faltar (ou sobrar) uma coluna.
//!
//! O valor é julgado como o JavaScript o veria pelo `node:sqlite` ([`JsValue`]): inteiro e real viram o mesmo
//! número (um REAL `1000.0` é um inteiro); um inteiro além de ±(2^53−1) nem chega a ser lido (o `node:sqlite` lança
//! `ERR_OUT_OF_RANGE`); texto que não é UTF-8 chega com U+FFFD; blob nunca é texto.

use crate::shared::dates::is_iso_date;
use crate::shared::money::MAX_CENTS;
use crate::shared::validate::is_month_key;
use rusqlite::types::{Value, ValueRef};

/// `Number.MAX_SAFE_INTEGER`.
pub const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// O tipo declarado de uma coluna (`ColumnType` do TS).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColumnType {
    /// `int`: inteiro.
    Int,
    /// `int?`: inteiro ou nulo.
    IntOpt,
    /// `bool`: 0 ou 1.
    Bool,
    /// `day`: 1 a 31.
    Day,
    /// `text`.
    Text,
    /// `text?`.
    TextOpt,
    /// `date`: `AAAA-MM-DD` de um dia que existe.
    Date,
    /// `date?`.
    DateOpt,
    /// `month`: `AAAA-MM`.
    Month,
    /// `cents+`: de 1 a `MAX_CENTS`.
    CentsPositive,
    /// `cents0`: de 0 a `MAX_CENTS`.
    CentsZero,
    /// `cents±`: até `MAX_CENTS`, com sinal.
    CentsSigned,
    /// Lista: um dos valores.
    OneOf(&'static [&'static str]),
}

use ColumnType::*;

const ACCOUNT_TYPES: &[&str] = &[
    "corrente",
    "poupanca",
    "dinheiro",
    "carteira",
    "investimento",
];
const CATEGORY_KINDS: &[&str] = &["despesa", "receita"];
const RECURRENCE_UNITS: &[&str] = &["dia", "semana", "mes", "ano"];
const TX_KINDS: &[&str] = &["despesa", "receita", "transferencia"];
const TX_STATUS: &[&str] = &["pago", "pendente"];

/// `COLUMN_SPEC`, na ordem do TS.
pub const COLUMN_SPEC: &[(&str, &[(&str, ColumnType)])] = &[
    (
        "accounts",
        &[
            ("id", Int),
            ("name", Text),
            ("type", OneOf(ACCOUNT_TYPES)),
            ("initial_balance_cents", CentsSigned),
            ("archived", Bool),
        ],
    ),
    (
        "categories",
        &[
            ("id", Int),
            ("name", Text),
            ("kind", OneOf(CATEGORY_KINDS)),
            ("parent_id", IntOpt),
            ("art_key", TextOpt),
            ("archived", Bool),
        ],
    ),
    ("tags", &[("id", Int), ("name", Text)]),
    (
        "transaction_tags",
        &[("transaction_id", Int), ("tag_id", Int)],
    ),
    ("settings", &[("key", Text), ("value", Text)]),
    (
        "cards",
        &[
            ("id", Int),
            ("name", Text),
            ("limit_cents", CentsZero),
            ("closing_day", Day),
            ("due_day", Day),
            ("pay_account_id", IntOpt),
            ("art_key", TextOpt),
            ("archived", Bool),
        ],
    ),
    (
        "invoices",
        &[
            ("id", Int),
            ("card_id", Int),
            ("close_month", Month),
            ("closing_date", Date),
            ("due_date", Date),
        ],
    ),
    (
        "recurrences",
        &[
            ("id", Int),
            ("kind", OneOf(TX_KINDS)),
            ("account_id", IntOpt),
            ("card_id", IntOpt),
            ("dest_account_id", IntOpt),
            ("category_id", IntOpt),
            ("description", Text),
            ("notes", Text),
            ("unit", OneOf(RECURRENCE_UNITS)),
            ("every", Int),
            ("start_date", Date),
            ("end_date", DateOpt),
            ("auto", Bool),
            ("paused", Bool),
            ("generated_through", DateOpt),
            ("created_at", Text),
        ],
    ),
    (
        "recurrence_amounts",
        &[
            ("recurrence_id", Int),
            ("from_date", Date),
            ("amount_cents", CentsPositive),
        ],
    ),
    (
        "transactions",
        &[
            ("id", Int),
            ("kind", OneOf(TX_KINDS)),
            ("status", OneOf(TX_STATUS)),
            ("date", Date),
            ("amount_cents", CentsPositive),
            ("account_id", IntOpt),
            ("dest_account_id", IntOpt),
            ("category_id", IntOpt),
            ("description", Text),
            ("notes", Text),
            ("created_at", Text),
            ("updated_at", Text),
            ("card_id", IntOpt),
            ("dest_card_id", IntOpt),
            ("invoice_id", IntOpt),
            ("invoice_moved", Bool),
            ("installment_group", IntOpt),
            ("installment_number", IntOpt),
            ("installment_count", IntOpt),
            ("recurrence_id", IntOpt),
            ("recurrence_date", DateOpt),
        ],
    ),
];

/// As colunas declaradas de uma tabela.
pub fn table_spec(table: &str) -> Option<&'static [(&'static str, ColumnType)]> {
    COLUMN_SPEC
        .iter()
        .find(|(t, _)| *t == table)
        .map(|(_, cols)| *cols)
}

/// Um valor lido do SQLite como o `node:sqlite` o entrega ao JavaScript.
#[derive(Debug, Clone, PartialEq)]
pub enum JsValue {
    Null,
    /// `number`: INTEGER (até ±(2^53−1)) ou REAL.
    Number(f64),
    /// `string`: o texto, com U+FFFD no lugar de cada sequência que não é UTF-8.
    Text(String),
    /// `Uint8Array`.
    Blob(Vec<u8>),
}

/// O inteiro não cabe num número do JavaScript sem perder precisão: o `node:sqlite` recusa a linha inteira
/// (`ERR_OUT_OF_RANGE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutOfRange;

impl JsValue {
    /// O que o `node:sqlite` devolveria para o valor (ou a recusa de um inteiro fora de ±(2^53−1)).
    pub fn read(v: ValueRef<'_>) -> Result<JsValue, OutOfRange> {
        Ok(match v {
            ValueRef::Null => JsValue::Null,
            ValueRef::Integer(i) if i.unsigned_abs() > MAX_SAFE_INTEGER as u64 => {
                return Err(OutOfRange)
            }
            ValueRef::Integer(i) => JsValue::Number(i as f64),
            ValueRef::Real(f) => JsValue::Number(f),
            ValueRef::Text(t) => JsValue::Text(String::from_utf8_lossy(t).into_owned()),
            ValueRef::Blob(b) => JsValue::Blob(b.to_vec()),
        })
    }

    /// O valor ligado de volta pelo `node:sqlite`: número JS vira REAL (`sqlite3_bind_double`; numa coluna de
    /// afinidade INTEGER, e no rowid, um REAL inteiro é guardado como INTEGER), texto vira TEXT, nulo vira NULL.
    pub fn bound(&self) -> Value {
        match self {
            JsValue::Null => Value::Null,
            JsValue::Number(f) => Value::Real(*f),
            JsValue::Text(s) => Value::Text(s.clone()),
            JsValue::Blob(b) => Value::Blob(b.clone()),
        }
    }
}

/// `Number.isSafeInteger`.
fn is_int(v: &JsValue) -> Option<i64> {
    match v {
        JsValue::Number(f)
            if f.is_finite() && f.trunc() == *f && f.abs() <= MAX_SAFE_INTEGER as f64 =>
        {
            Some(*f as i64)
        }
        _ => None,
    }
}

/// `fitsColumn`: o valor serve para o tipo declarado da coluna.
pub fn fits_column(ty: ColumnType, v: &JsValue) -> bool {
    if let OneOf(list) = ty {
        return matches!(v, JsValue::Text(s) if list.contains(&s.as_str()));
    }
    let optional = matches!(ty, IntOpt | TextOpt | DateOpt);
    if *v == JsValue::Null {
        return optional;
    }
    let text = match v {
        JsValue::Text(s) => Some(s.as_str()),
        _ => None,
    };
    let cents = |min: i64| is_int(v).is_some_and(|n| n >= min && n <= MAX_CENTS);
    match ty {
        Int | IntOpt => is_int(v).is_some(),
        Bool => is_int(v).is_some_and(|n| n == 0 || n == 1),
        Day => is_int(v).is_some_and(|n| (1..=31).contains(&n)),
        Text | TextOpt => text.is_some(),
        Date | DateOpt => text.is_some_and(is_iso_date),
        Month => text.is_some_and(is_month_key),
        CentsPositive => cents(1),
        CentsZero => cents(0),
        CentsSigned => is_int(v).is_some_and(|n| n.abs() <= MAX_CENTS),
        OneOf(_) => false,
    }
}

/// Uma coluna de uma linha do backup (`badColumn`, coluna por coluna): `Ok(true)` se o valor não serve para o tipo
/// declarado. `rowid` (o das tabelas sem `INTEGER PRIMARY KEY`) só precisa ser um inteiro seguro. `Err`: a tabela ou
/// a coluna não tem tipo declarado (erro do app, não do backup).
pub fn bad_column(table: &str, column: &str, value: ValueRef<'_>) -> Result<bool, String> {
    let spec = table_spec(table).ok_or_else(|| {
        format!("importação: a tabela {table} não tem os tipos das colunas declarados")
    })?;
    let Ok(v) = JsValue::read(value) else {
        return Ok(true);
    };
    if column == "rowid" {
        return Ok(is_int(&v).is_none());
    }
    let ty = spec
        .iter()
        .find(|(c, _)| *c == column)
        .map(|(_, t)| *t)
        .ok_or_else(|| format!("importação: a coluna {table}.{column} não tem tipo declarado"))?;
    Ok(!fits_column(ty, &v))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bad(table: &str, column: &str, v: ValueRef<'_>) -> bool {
        bad_column(table, column, v).unwrap()
    }

    #[test]
    fn valor_julgado_como_o_javascript_o_ve() {
        // REAL de valor inteiro é inteiro; fração, não.
        assert!(!bad("accounts", "id", ValueRef::Real(7.0)));
        assert!(bad("accounts", "id", ValueRef::Real(7.5)));
        // Os inteiros seguros do JavaScript, nas duas pontas, em qualquer coluna e no rowid.
        assert!(!bad(
            "transactions",
            "installment_group",
            ValueRef::Integer(MAX_SAFE_INTEGER)
        ));
        assert!(!bad(
            "transactions",
            "installment_group",
            ValueRef::Integer(-MAX_SAFE_INTEGER)
        ));
        assert!(bad(
            "transactions",
            "installment_group",
            ValueRef::Integer(MAX_SAFE_INTEGER + 1)
        ));
        assert!(bad(
            "transactions",
            "installment_group",
            ValueRef::Integer(-MAX_SAFE_INTEGER - 1)
        ));
        assert!(bad("settings", "rowid", ValueRef::Integer(1 << 53)));
        assert!(!bad(
            "settings",
            "rowid",
            ValueRef::Integer(MAX_SAFE_INTEGER)
        ));
        assert!(bad("settings", "rowid", ValueRef::Real(2.0f64.powi(53))));
        // Centavos param no MAX_CENTS (com sinal onde aceita negativo).
        assert!(!bad(
            "accounts",
            "initial_balance_cents",
            ValueRef::Integer(-MAX_CENTS)
        ));
        assert!(bad(
            "accounts",
            "initial_balance_cents",
            ValueRef::Integer(-MAX_CENTS - 1)
        ));
        assert!(!bad(
            "transactions",
            "amount_cents",
            ValueRef::Integer(MAX_CENTS)
        ));
        assert!(bad(
            "transactions",
            "amount_cents",
            ValueRef::Integer(MAX_CENTS + 1)
        ));
        assert!(bad("transactions", "amount_cents", ValueRef::Integer(0)));
        assert!(!bad("cards", "limit_cents", ValueRef::Integer(0)));
        assert!(bad("cards", "limit_cents", ValueRef::Integer(-1)));
        // Texto com bytes inválidos chega com U+FFFD e não é recusado; blob nunca é texto; número não é texto.
        assert!(!bad("tags", "name", ValueRef::Text(b"a\xffb")));
        assert!(bad("tags", "name", ValueRef::Blob(b"abc")));
        assert!(bad("tags", "name", ValueRef::Integer(5)));
        assert!(bad("tags", "name", ValueRef::Null));
        assert!(!bad("categories", "art_key", ValueRef::Null));
        // Datas, mês, lista, bool e dia.
        assert!(bad(
            "invoices",
            "closing_date",
            ValueRef::Text(b"2026-02-30")
        ));
        assert!(!bad("invoices", "close_month", ValueRef::Text(b"2026-02")));
        assert!(bad("invoices", "close_month", ValueRef::Text(b"2026-13")));
        assert!(bad("accounts", "type", ValueRef::Text(b"cofre")));
        assert!(!bad("accounts", "type", ValueRef::Text(b"poupanca")));
        assert!(bad("accounts", "archived", ValueRef::Integer(2)));
        assert!(!bad("accounts", "archived", ValueRef::Real(1.0)));
        assert!(bad("cards", "closing_day", ValueRef::Integer(32)));
        assert!(bad(
            "transactions",
            "recurrence_date",
            ValueRef::Integer(20270101)
        ));
    }

    #[test]
    fn coluna_sem_tipo_declarado_e_erro_do_app() {
        assert!(bad_column("nada", "x", ValueRef::Null).is_err());
        assert_eq!(
            bad_column("accounts", "extra", ValueRef::Null),
            Err("importação: a coluna accounts.extra não tem tipo declarado".to_string())
        );
    }

    #[test]
    fn valor_lido_e_ligado_como_no_node() {
        assert_eq!(JsValue::read(ValueRef::Integer(1 << 60)), Err(OutOfRange));
        assert_eq!(
            JsValue::read(ValueRef::Text(b"\xc3(")).unwrap(),
            JsValue::Text("\u{FFFD}(".into())
        );
        assert_eq!(JsValue::Number(3.0).bound(), Value::Real(3.0));
    }
}
