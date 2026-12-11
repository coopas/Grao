use super::*;

#[test]
fn formula_neutralizada_como_no_ts() {
    for v in [
        "=1",
        "+1",
        "-2",
        "@x",
        "\t=1",
        "\r=2",
        " =1",
        "\u{a0}=1",
        "\u{feff}=1",
        "\u{3000}+1",
        "\u{2028}-1",
        "\u{FF1D}1",
        "\u{FF0B}1",
        "\u{FF0D}1",
        "\u{FF20}x",
        "\tqualquer",
        "\rqualquer",
        " \u{FF20}x",
    ] {
        assert!(formula_start(v), "{v:?}");
    }
    // U+0085 e U+180E não são `\s` no JavaScript; `\n` no começo também não é fórmula sozinho.
    for v in [
        "\u{85}=1",
        "\u{180e}=1",
        "a=1",
        "",
        " ",
        "\nx",
        "1-2",
        "\u{200b}=1",
    ] {
        assert!(!formula_start(v), "{v:?}");
    }
    assert_eq!(text("=SOMA(A1);\"teste\""), "\"'=SOMA(A1);\"\"teste\"\"\"");
    assert_eq!(text("\t=1+1"), "'\t=1+1");
    assert_eq!(text("\r=2"), "\"'\r=2\"");
    assert_eq!(text("linha 1\nlinha 2"), "\"linha 1\nlinha 2\"");
}

#[test]
fn centavos_e_datas() {
    assert_eq!(cents(8640, true), "-86,40");
    assert_eq!(cents(5, false), "0,05");
    assert_eq!(cents(123_456_789, false), "1234567,89");
    assert_eq!(br_date("2026-12-03"), "03/12/2026");
    assert_eq!(br_month("2026-12"), "12/2026");
}

#[test]
fn a_pessoa_vai_na_ultima_coluna() {
    let db = crate::repo::test_db::mem();
    db.exec(
        "INSERT INTO accounts (id, name, type) VALUES (1, 'Conta', 'corrente');
         INSERT INTO people (id, name) VALUES (1, 'Ana; irmã'), (2, '=Bia');
         INSERT INTO transactions (id, kind, status, date, amount_cents, account_id, category_id, description)
           VALUES (1, 'despesa', 'pago', '2026-12-01', 1000, 1, 1, 'Mercado'),
                  (2, 'receita', 'pago', '2026-12-02', 500, 1, 29, 'Pix'),
                  (3, 'despesa', 'pago', '2026-12-03', 200, 1, 1, 'Meu');
         INSERT INTO transaction_people VALUES (1, 1), (2, 2);",
    )
    .unwrap();
    let csv = transactions_csv(&db).unwrap();
    let lines: Vec<&str> = csv.trim_start_matches('\u{feff}').split("\r\n").collect();
    assert!(lines[0].ends_with(";conta_fixa;pessoa"), "{}", lines[0]);
    assert!(lines[1].ends_with(";\"Ana; irmã\""), "{}", lines[1]);
    assert!(lines[2].ends_with(";'=Bia"), "{}", lines[2]);
    assert!(lines[3].ends_with(";;"), "{}", lines[3]);
    assert_eq!(
        lines[1].matches(';').count(),
        lines[3].matches(';').count() + 1
    );
}
