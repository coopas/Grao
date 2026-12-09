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
