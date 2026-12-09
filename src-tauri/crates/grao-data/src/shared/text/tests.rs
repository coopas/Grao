use super::*;

#[test]
fn trim_do_js() {
    assert_eq!(js_trim("\u{FEFF} x \u{3000}"), "x");
    assert_eq!(js_trim("\u{0085}x"), "\u{0085}x");
    assert_eq!(js_trim("\u{2028}x\u{00A0}"), "x");
    assert_eq!(js_trim("\u{180E}x"), "\u{180E}x");
}

#[test]
fn tamanho_em_utf16() {
    assert_eq!(js_len("😀"), 2);
    assert_eq!(js_len("Açaí"), 4);
    assert_eq!(js_len(""), 0);
}

#[test]
fn number_do_js() {
    assert_eq!(js_number("2026"), 2026.0);
    assert_eq!(js_number(" 202"), 202.0);
    assert_eq!(js_number(""), 0.0);
    assert_eq!(js_number("  "), 0.0);
    assert_eq!(js_number("0x1F"), 31.0);
    assert!(js_number("-0x1").is_nan());
    assert_eq!(js_number("1e3"), 1000.0);
    assert_eq!(js_number(".5"), 0.5);
    assert_eq!(js_number("5."), 5.0);
    assert!(js_number(".").is_nan());
    assert!(js_number("inf").is_nan());
    assert!(js_number("NaN").is_nan());
    assert!(js_number("1_0").is_nan());
    assert!(js_number("２０").is_nan());
    assert_eq!(js_number("-Infinity"), f64::NEG_INFINITY);
    assert!(js_number("-0").is_sign_negative());
}

#[test]
fn string_do_js() {
    assert_eq!(js_number_text(-0.0), "0");
    assert_eq!(js_number_text(-3.0), "-3");
    assert_eq!(js_number_text(2026.0), "2026");
    assert_eq!(js_number_text(0.5), "0.5");
    assert_eq!(js_number_text(1.5e-7), "1.5e-7");
    assert_eq!(js_number_text(0.000001), "0.000001");
    assert_eq!(js_number_text(1e21), "1e+21");
    assert_eq!(
        js_number_text(123456789012345680000.0),
        "123456789012345680000"
    );
    assert_eq!(js_number_text(f64::NAN), "NaN");
    assert_eq!(js_number_text(f64::NEG_INFINITY), "-Infinity");
}

#[test]
fn string_do_js_nos_empates_e_nas_bordas() {
    // Esperado tirado do Node (`String(x)`).
    let cases: [(f64, &str); 11] = [
        (f64::from_bits(0xc231_c180_0124_c400), "-76260835620.76562"),
        (f64::from_bits(0x430c_6bf5_2634_0002), "1000000000000000.2"), // 1000000000000000.25
        (f64::from_bits(0x4265_e500_6f28_e100), "752290593095.0312"),  // 752290593095.03125
        (-0.0, "0"),
        (1e21, "1e+21"),
        (1e-7, "1e-7"),
        (5e-324, "5e-324"),
        (9007199254740992.0, "9007199254740992"),
        (f64::NAN, "NaN"),
        (f64::INFINITY, "Infinity"),
        (f64::NEG_INFINITY, "-Infinity"),
    ];
    for (n, text) in cases {
        assert_eq!(js_number_text(n), text, "bits {:016x}", n.to_bits());
    }
}

#[test]
fn slice_em_utf16() {
    assert_eq!(js_slice("2026-12-08", 5, 7), "12");
    assert_eq!(js_slice("😀2026", 0, 4), "😀20");
    assert_eq!(js_slice("😀", 0, 1), "\u{FFFD}");
    assert_eq!(js_slice("ab", 5, 9), "");
}
