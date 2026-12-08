//! Porta de `src/shared/dates.ts`. Datas são texto `AAAA-MM-DD` (comparar datas é comparar texto); a conta
//! de calendário repete a do JavaScript, inclusive as manias do `Date.UTC`:
//! - ano de 0 a 99 é lido como 1900 + ano (`isISODate('0000-02-29')` é falso: 1900 não é bissexto;
//!   `addDays('0050-01-01', 1)` dá `'1950-01-02'`);
//! - os pedaços saem de `Number(d.slice(...))`, e um pedaço que não é número vira NaN, que se espalha até o
//!   texto (`'0NaN-NaN-NaN'`), como no TS.
//!
//! As contas internas são em `f64`, como as do JS (NaN incluído); a API pública recebe inteiros.

use super::text::{js_number, js_number_text, js_slice};
use serde::{Deserialize, Serialize};

/// Faixa aceita para a data de um lançamento (o campo de data e a validação usam a mesma).
pub const TX_DATE_MIN: &str = "1900-01-01";
pub const TX_DATE_MAX: &str = "2999-12-31";

const MS_PER_DAY: f64 = 86_400_000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PeriodKind {
    Dia,
    Semana,
    Mes,
}

/// `String(n).padStart(w, '0')`: `-3` com 4 vira `'00-3'`, NaN vira `'0NaN'`.
fn pad(n: f64, w: usize) -> String {
    let s = js_number_text(n);
    format!("{}{s}", "0".repeat(w.saturating_sub(s.len())))
}

fn fmt(y: f64, m: f64, d: f64) -> String {
    format!("{}-{}-{}", pad(y, 4), pad(m, 2), pad(d, 2))
}

fn parts(d: &str) -> (f64, f64, f64) {
    (
        js_number(&js_slice(d, 0, 4)),
        js_number(&js_slice(d, 5, 7)),
        js_number(&js_slice(d, 8, 10)),
    )
}

/// `Math.min(a, b)`: com NaN, NaN (o `f64::min` do Rust devolveria o outro).
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `MakeDay` do V8 (`builtins-date.cc`): ano em ±1 000 000 e mês em ±10 000 000, senão NaN; ano e mês truncados,
/// o mês fora de 0..11 passa para o ano; o dia, truncado, soma a partir do dia 1.
fn make_day(year: f64, month: f64, date: f64) -> f64 {
    if !((-1_000_000.0..=1_000_000.0).contains(&year)
        && (-10_000_000.0..=10_000_000.0).contains(&month)
        && date.is_finite())
    {
        return f64::NAN;
    }
    let mut y = year.trunc() as i64;
    let mut m = month.trunc() as i64;
    y += m / 12;
    m %= 12;
    if m < 0 {
        m += 12;
        y -= 1;
    }
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    const COMMON: [i64; 12] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    const LEAP: [i64; 12] = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
    let table = if leap { &LEAP } else { &COMMON };
    let month_start = days_from_year(y) + table[m as usize];
    month_start as f64 + date.trunc() - 1.0
}

/// Dias de 1970-01-01 até 1º de janeiro do ano `y`, com a fórmula do V8 (`MakeDay`): `kYearDelta = 399999` e
/// divisão inteira que TRUNCA. Para anos abaixo de −399 999 o termo `y + kYearDelta` fica negativo e a
/// truncagem dá um dia a mais que o calendário proléptico: o V8 erra ali, e o TS herda (`addDays('-9e5-01-01',
/// 330000000)` dá `'3509-04-26'`).
fn days_from_year(y: i64) -> i64 {
    const YEAR_DELTA: i64 = 399_999;
    const BASE_DAY: i64 = 365 * (1970 + YEAR_DELTA) + (1970 + YEAR_DELTA) / 4
        - (1970 + YEAR_DELTA) / 100
        + (1970 + YEAR_DELTA) / 400;
    let yd = y + YEAR_DELTA;
    365 * yd + yd / 4 - yd / 100 + yd / 400 - BASE_DAY
}

/// `Date.UTC(y, m, d)` em milissegundos (NaN fora da faixa do `Date`): ano de 0 a 99 vira 1900 + ano; `TimeClip`.
pub fn date_utc(y: f64, m: f64, d: f64) -> f64 {
    let mut year = y;
    if !year.is_nan() {
        let yi = year.trunc();
        if (0.0..=99.0).contains(&yi) {
            year = 1900.0 + yi;
        }
    }
    let t = make_day(year, m, d) * MS_PER_DAY;
    if t.is_finite() && t.abs() <= 8.64e15 {
        t.trunc() + 0.0
    } else {
        f64::NAN
    }
}

/// Ano, mês (0 a 11), dia do mês e dia da semana (0 = domingo) em UTC de um instante de `Date.UTC`
/// (`getUTCFullYear`, `getUTCMonth`, `getUTCDate`, `getUTCDay`); tudo NaN se o instante é NaN.
pub fn utc_parts(t: f64) -> (f64, f64, f64, f64) {
    if t.is_nan() {
        return (f64::NAN, f64::NAN, f64::NAN, f64::NAN);
    }
    let days = (t / MS_PER_DAY).floor() as i64;
    let weekday = (days + 4).rem_euclid(7);
    // civil_from_days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year as f64, (month - 1) as f64, day as f64, weekday as f64)
}

/// `new Date(Date.UTC(y, m, 0)).getUTCDate()`: dias do mês `m` (1 a 12; fora disso, normalizado) do ano `y`.
fn days_in_month_f(y: f64, m: f64) -> f64 {
    utc_parts(date_utc(y, m, 0.0)).2
}

/// Dias do mês `m` (1 a 12) do ano `y`, com o ano de 0 a 99 lido como 1900 + ano. Fora da faixa do `Date` do
/// JS (anos além de ±271 821), onde o TS daria NaN, devolve 0.
pub fn days_in_month(y: i64, m: i64) -> i64 {
    let n = days_in_month_f(y as f64, m as f64);
    if n.is_nan() {
        0
    } else {
        n as i64
    }
}

/// Aceita só datas reais no formato `AAAA-MM-DD` (dígitos ASCII).
pub fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    let shape = b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        });
    if !shape {
        return false;
    }
    let (y, m, d) = parts(s);
    (1.0..=12.0).contains(&m) && (1.0..=days_in_month_f(y, m)).contains(&d)
}

/// Data real dentro da faixa de lançamentos.
pub fn is_tx_date(s: &str) -> bool {
    // Texto ASCII (já conferido): a ordem dos bytes é a ordem do JS.
    is_iso_date(s) && (TX_DATE_MIN..=TX_DATE_MAX).contains(&s)
}

/// Soma meses preservando o dia, preso ao último dia do mês de destino.
pub fn add_months(d: &str, n: i64) -> String {
    let (y, m, day) = parts(d);
    let idx = y * 12.0 + (m - 1.0) + n as f64;
    let ny = (idx / 12.0).floor();
    let nm = (idx % 12.0 + 12.0) % 12.0 + 1.0;
    fmt(ny, nm, js_min(day, days_in_month_f(ny, nm)))
}

/// Soma dias a uma data de calendário (texto, sem fuso).
pub fn add_days(d: &str, n: i64) -> String {
    add_days_f(d, n as f64)
}

fn add_days_f(d: &str, n: f64) -> String {
    let (y, m, day) = parts(d);
    let (ty, tm, td, _) = utc_parts(date_utc(y, m - 1.0, day + n));
    fmt(ty, tm + 1.0, td)
}

/// Dias desde 1970-01-01 (`Date.UTC(...) / 86 400 000`, de `src/core/recurrence.ts`), para medir distâncias.
/// Só faz sentido para uma data real (quem chama confere antes, como o TS); onde o TS daria NaN, devolve 0.
pub fn day_number(d: &str) -> i64 {
    let (y, m, day) = parts(d);
    let n = date_utc(y, m - 1.0, day) / MS_PER_DAY;
    if n.is_nan() {
        0
    } else {
        n as i64
    }
}

/// Intervalo `(de, até)` do dia, da semana (domingo a sábado) ou do mês que contém `reference`.
pub fn period_range(kind: PeriodKind, reference: &str) -> (String, String) {
    match kind {
        PeriodKind::Dia => (reference.to_string(), reference.to_string()),
        PeriodKind::Mes => {
            let (y, m, _) = parts(reference);
            (fmt(y, m, 1.0), fmt(y, m, days_in_month_f(y, m)))
        }
        PeriodKind::Semana => {
            let (y, m, day) = parts(reference);
            let dow = utc_parts(date_utc(y, m - 1.0, day)).3;
            let from = add_days_f(reference, -dow);
            let to = add_days_f(&from, 6.0);
            (from, to)
        }
    }
}

/// `d.slice(0, 7)`: as 7 primeiras unidades UTF-16 (um par substituto que ficaria cortado ao meio fica de fora).
pub fn month_key(d: &str) -> &str {
    let mut units = 0;
    for (i, c) in d.char_indices() {
        units += c.len_utf16();
        if units > 7 {
            return &d[..i];
        }
    }
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anos_de_0_a_99_sao_1900_mais_ano() {
        assert!(!is_iso_date("0000-02-29"));
        assert!(is_iso_date("0004-02-29"));
        assert_eq!(add_days("0050-01-01", 1), "1950-01-02");
        assert_eq!(days_in_month(0, 2), 28);
        assert_eq!(days_in_month(2000, 2), 29);
        assert_eq!(days_in_month(2100, 2), 28);
    }

    #[test]
    fn meses_e_dias() {
        assert_eq!(add_months("2026-01-31", 1), "2026-02-28");
        assert_eq!(add_months("2028-02-29", 12), "2029-02-28");
        assert_eq!(add_months("0001-01-31", -40), "00-3-09-30");
        assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
        assert_eq!(add_days("2028-03-01", -1), "2028-02-29");
    }

    #[test]
    fn semana_de_domingo_a_sabado() {
        // 2026-12-08 é terça.
        assert_eq!(
            period_range(PeriodKind::Semana, "2026-12-08"),
            ("2026-12-06".into(), "2026-12-12".into())
        );
        assert_eq!(
            period_range(PeriodKind::Mes, "2028-02-10"),
            ("2028-02-01".into(), "2028-02-29".into())
        );
    }

    #[test]
    fn texto_que_nao_e_data_vira_nan_como_no_js() {
        assert_eq!(add_days("lixo", 1), "0NaN-NaN-NaN");
        assert_eq!(add_months("lixo", 1), "0NaN-NaN-NaN");
        assert_eq!(add_days("2026-02-30", 0), "2026-03-02");
        assert_eq!(day_number("1970-01-02"), 1);
        assert_eq!(day_number("1969-12-31"), -1);
    }

    #[test]
    fn ano_de_cinco_digitos_como_no_js() {
        // Valores tirados do TS: os pedaços são '1000', '-0' e '-0'.
        let s = "10000-01-01";
        assert!(!is_iso_date(s) && !is_tx_date(s));
        assert_eq!(add_days(s, 1), "0999-12-01");
        assert_eq!(add_months(s, 1), "1000-01-00");
        assert_eq!(
            period_range(PeriodKind::Semana, s),
            ("0999-11-24".into(), "0999-11-30".into())
        );
        assert_eq!(
            period_range(PeriodKind::Mes, s),
            ("1000-00-01".into(), "1000-00-31".into())
        );
        assert_eq!(month_key(s), "10000-0");
    }

    #[test]
    fn anos_muito_negativos_com_a_truncagem_do_v8() {
        // Esperado tirado do Node.
        assert_eq!(add_days("-9e5-01-01", 330_000_000), "3509-04-26");
        assert_eq!(add_days("-5e5-01-01", 183_000_000), "1036-12-26");
        assert_eq!(
            date_utc(-1_000_000.0, 0.0, 400_000_000.0),
            2_940_880_780_800_000.0
        );
    }

    #[test]
    fn chave_do_mes() {
        assert_eq!(month_key("2026-12-08"), "2026-12");
        assert_eq!(month_key("2026"), "2026");
        assert_eq!(month_key("😀😀😀😀"), "😀😀😀");
    }
}
