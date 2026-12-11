//! Dias úteis bancários (sem contrapartida no TS do 0.2; o par em TypeScript é `src/core/businessDays.ts`, com os
//! mesmos vetores de teste). Dia útil = segunda a sexta, menos os feriados bancários nacionais: 1/1, Carnaval
//! (segunda e terça), Sexta-feira Santa, 21/4, 1/5, Corpus Christi, 7/9, 12/10, 2/11, 15/11, 20/11 (a partir de
//! 2024), 25/12 e 31/12 (sem expediente bancário ao público). A Páscoa sai do algoritmo de Meeus/Butcher.

use crate::shared::dates::{add_days, day_number, days_in_month};

/// O "último dia útil do mês" na regra da conta fixa.
pub const LAST_BUSINESS_DAY: i64 = -1;
/// O maior N-ésimo dia útil aceito (fevereiro com Carnaval tem 18; acima do que o mês tem, vale o último).
pub const BUSINESS_DAY_MAX: i64 = 20;

/// A regra é aceita: o último (-1) ou o N-ésimo de 1 a [`BUSINESS_DAY_MAX`].
pub fn valid_rule(n: i64) -> bool {
    n == LAST_BUSINESS_DAY || (1..=BUSINESS_DAY_MAX).contains(&n)
}

/// O domingo de Páscoa do ano (gregoriano), pelo algoritmo de Meeus/Butcher: `AAAA-MM-DD`.
pub fn easter(year: i64) -> String {
    let a = year.rem_euclid(19);
    let b = year.div_euclid(100);
    let c = year.rem_euclid(100);
    let d = b / 4;
    let e = b % 4;
    let f = (b + 8) / 25;
    let g = (b - f + 1) / 3;
    let h = (19 * a + b - d - g + 15).rem_euclid(30);
    let i = c / 4;
    let k = c % 4;
    let l = (32 + 2 * e + 2 * i - h - k).rem_euclid(7);
    let m = (a + 11 * h + 22 * l) / 451;
    let month = (h + l - 7 * m + 114) / 31;
    let day = (h + l - 7 * m + 114) % 31 + 1;
    format!("{year:04}-{month:02}-{day:02}")
}

/// Os feriados bancários nacionais do ano, em ordem de data.
pub fn bank_holidays(year: i64) -> Vec<String> {
    let e = easter(year);
    let mut out: Vec<String> = [
        "01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "12-25", "12-31",
    ]
    .iter()
    .map(|md| format!("{year:04}-{md}"))
    .collect();
    if year >= 2024 {
        out.push(format!("{year:04}-11-20"));
    }
    for offset in [-48, -47, -2, 60] {
        out.push(add_days(&e, offset));
    }
    out.sort();
    out
}

/// Segunda a sexta (1970-01-01, o dia 0, foi uma quinta).
fn weekday(date: &str) -> i64 {
    (day_number(date) + 4).rem_euclid(7) // 0 = domingo
}

/// O dia é útil: segunda a sexta e não é feriado bancário.
pub fn is_business_day(date: &str) -> bool {
    let w = weekday(date);
    if w == 0 || w == 6 {
        return false;
    }
    let year: i64 = date[..4].parse().unwrap_or(0);
    !bank_holidays(year).iter().any(|h| h == date)
}

/// O N-ésimo dia útil do mês `AAAA-MM` (N de 1 em diante; acima do que o mês tem, o último) ou o último
/// ([`LAST_BUSINESS_DAY`]).
pub fn business_day_of(month: &str, n: i64) -> String {
    let year: i64 = month[..4].parse().unwrap_or(0);
    let m: i64 = month[5..7].parse().unwrap_or(1);
    let holidays = bank_holidays(year);
    let days: Vec<String> = (1..=days_in_month(year, m))
        .map(|d| format!("{month}-{d:02}"))
        .filter(|d| {
            let w = weekday(d);
            w != 0 && w != 6 && !holidays.contains(d)
        })
        .collect();
    let last = days
        .last()
        .cloned()
        .unwrap_or_else(|| format!("{month}-01"));
    if n == LAST_BUSINESS_DAY {
        return last;
    }
    usize::try_from(n - 1)
        .ok()
        .and_then(|k| days.get(k).cloned())
        .unwrap_or(last)
}

#[cfg(test)]
mod tests;
