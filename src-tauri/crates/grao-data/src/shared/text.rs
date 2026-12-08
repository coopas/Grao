//! Texto como o JavaScript vê. As regras portadas medem, aparam e comparam texto do jeito do JS, que não é o
//! do Rust: `.length` conta unidades UTF-16 (um emoji vale 2), `trim()` tira U+FEFF e não tira U+0085, e
//! `Number(texto)` / `String(número)` têm gramática e formato próprios. Nunca `str::len`, `str::trim` nem
//! `chars().count()` numa regra portada.

/// Espaço para o `trim()` do JavaScript: WhiteSpace (TAB, VT, FF, ZWNBSP U+FEFF e todo Zs) mais
/// LineTerminator (LF, CR, U+2028, U+2029). Diferente de `char::is_whitespace`, que aceita U+0085 e não U+FEFF.
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `s.trim()` do JavaScript.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// `s.length` do JavaScript: unidades UTF-16.
pub fn js_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.toLocaleLowerCase('pt-BR')` (o português não tem regra própria: é o `toLowerCase` do Unicode, com o
/// sigma final).
///
/// Segue a versão do Unicode do Rust, não a do ICU do V8. As duas só divergem no contexto do sigma final
/// (Final_Sigma) junto de código recém-atribuído ou Case_Ignorable numa das versões: a revisão achou 302
/// textos assim, nenhum de um caractere só. Nomes e etiquetas reais não chegam perto disso.
pub fn lower(s: &str) -> String {
    s.to_lowercase()
}

/// `s.slice(start, end)` do JavaScript com índices não negativos, em unidades UTF-16. Um par substituto
/// cortado ao meio (que o JS deixaria como metade solta) vira U+FFFD: para `Number(...)`, o uso daqui, as duas
/// formas dão NaN.
pub fn js_slice(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let end = end.min(units.len());
    let start = start.min(end);
    String::from_utf16_lossy(&units[start..end])
}

/// `Number(s)` do JavaScript (StringToNumber): apara como `trim()`; vazio vale 0; aceita decimal com sinal,
/// ponto e expoente (`1.`, `.5`, `1e3`), `Infinity` com sinal e `0x`/`0o`/`0b` sem sinal; o resto é NaN.
pub fn js_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let prefixed = |radix: u32| radix_number(&t[2..], radix);
    match t.get(..2) {
        Some("0x" | "0X") => return prefixed(16),
        Some("0o" | "0O") => return prefixed(8),
        Some("0b" | "0B") => return prefixed(2),
        _ => {}
    }
    if is_decimal_literal(t) {
        // Mesma gramática (já conferida) e o mesmo arredondamento correto do JS.
        t.parse().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

/// Dígitos numa base (depois de `0x`, `0o` ou `0b`); vazio ou dígito fora da base é NaN.
fn radix_number(digits: &str, radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    let mut exact: Option<u128> = Some(0);
    let mut approx = 0.0_f64;
    for c in digits.chars() {
        let Some(d) = c.to_digit(radix) else {
            return f64::NAN;
        };
        exact = exact
            .and_then(|v| v.checked_mul(u128::from(radix)))
            .and_then(|v| v.checked_add(u128::from(d)));
        approx = approx * f64::from(radix) + f64::from(d);
    }
    // Até 2^128 o valor exato arredonda certo; além disso (mais de 32 dígitos hexadecimais), aproximado.
    exact.map_or(approx, |v| v as f64)
}

/// StrDecimalLiteral sem `Infinity`: `[+-]? (dígitos [. dígitos?] | . dígitos) ([eE] [+-]? dígitos)?`.
fn is_decimal_literal(t: &str) -> bool {
    let b = t.as_bytes();
    let mut i = usize::from(matches!(b.first(), Some(b'+' | b'-')));
    let digits = |i: &mut usize| {
        let start = *i;
        while b.get(*i).is_some_and(u8::is_ascii_digit) {
            *i += 1;
        }
        *i - start
    };
    let int = digits(&mut i);
    let mut frac = 0;
    if b.get(i) == Some(&b'.') {
        i += 1;
        frac = digits(&mut i);
    }
    if int + frac == 0 {
        return false;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        if digits(&mut i) == 0 {
            return false;
        }
    }
    i == b.len()
}

/// `String(n)` do JavaScript (Number::toString): `NaN`, `Infinity`, `-0` → `0`, inteiros sem `.0`, notação
/// exponencial (`1e+21`, `1e-7`) fora de 1e-6 ≤ |n| < 1e21, e os dígitos mais curtos com o desempate da
/// especificação (o mais perto do valor; empatado, o dígito par), que o `{:e}` do Rust não faz (ele arredonda
/// o empate para cima). Por isso o `ryu-js`, que implementa o Number::toString.
pub fn js_number_text(n: f64) -> String {
    ryu_js::Buffer::new().format(n).to_string()
}

#[cfg(test)]
mod tests {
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
}
