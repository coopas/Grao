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
