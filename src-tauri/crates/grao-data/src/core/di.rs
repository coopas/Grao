//! O CDI: o calendário de dias úteis do DI, a taxa diária a partir da anual (base 252) e o fator acumulado por
//! percentual do CDI, na metodologia da B3. Tudo em inteiros: nenhum resultado passa por ponto flutuante.
//!
//! - taxa anual `a`: texto decimal em % a.a. ("12.15"), guardada em milionésimos de ponto ([`parse_annual`]);
//! - taxa diária `d` = arredondar((1 + a)^(1/252) − 1, 8 casas), meio sobe: a raiz sai de uma estimativa conferida
//!   com inteiros grandes ([`daily_e8`]), então o arredondamento é exato;
//! - acumulador = truncar(acumulador × (1 + d × percentual), 16 casas); o fator final arredonda para 8 casas.

use super::business_days::{bank_holidays, is_business_day};
use crate::shared::dates::{add_days, day_number};
use std::collections::BTreeMap;

/// A versão das regras do calendário do DI (muda quando a B3 mudar uma exceção).
pub const CALENDAR_VERSION: &str = "di-2026.1";
/// A maior taxa anual aceita (% a.a.): acima disso é erro de unidade ou de leitura.
pub const ANNUAL_MAX_PCT: i64 = 1000;
/// O acumulador vale 1 com este valor (16 casas).
pub const ACC_ONE: i128 = 10_000_000_000_000_000;
/// O fator final vale 1 com este valor (8 casas).
pub const FACTOR_ONE: i128 = 100_000_000;

/// Dia útil do segmento DI: os dias úteis bancários e mais 31 de dezembro, quando cai de segunda a sexta (sem
/// expediente ao público, mas com taxa publicada).
pub fn is_di_day(date: &str) -> bool {
    if date.get(5..) == Some("12-31") {
        let w = (day_number(date) + 4).rem_euclid(7);
        return w != 0 && w != 6;
    }
    is_business_day(date)
}

/// O próprio dia, se é dia útil do DI, ou o próximo que for.
pub fn di_day_on_or_after(date: &str) -> String {
    let mut d = date.to_string();
    while !is_di_day(&d) {
        d = add_days(&d, 1);
    }
    d
}

/// O dia útil do DI anterior a `date`.
pub fn di_day_before(date: &str) -> String {
    let mut d = add_days(date, -1);
    while !is_di_day(&d) {
        d = add_days(&d, -1);
    }
    d
}

/// `n` dias úteis do DI depois de `date` (0: o próprio dia, útil ou não).
pub fn add_di_days(date: &str, n: i64) -> String {
    let mut d = date.to_string();
    for _ in 0..n {
        d = di_day_on_or_after(&add_days(&d, 1));
    }
    d
}

/// "12.15" → 12 150 000 (milionésimos de ponto percentual). Só dígitos e um ponto, até 6 casas, de 0 a
/// [`ANNUAL_MAX_PCT`]; vírgula, sinal, expoente e texto são recusados.
pub fn parse_annual(text: &str) -> Option<i64> {
    let (int, frac) = text.split_once('.').unwrap_or((text, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if int.is_empty() || int.len() > 4 || frac.len() > 6 || !digits(int) || !digits(frac) {
        return None;
    }
    if text.ends_with('.') {
        return None;
    }
    let whole: i64 = int.parse().ok()?;
    let part: i64 = format!("{frac:0<6}").parse().ok()?;
    let v = whole * 1_000_000 + part;
    (v <= ANNUAL_MAX_PCT * 1_000_000).then_some(v)
}

/// Um inteiro grande sem sinal, o bastante para `x^252`: palavras de 64 bits, da menos para a mais significativa.
#[derive(Clone, PartialEq, Eq)]
struct Big(Vec<u64>);

impl Big {
    fn of(v: u64) -> Big {
        Big(vec![v])
    }
    fn times(mut self, m: u64) -> Big {
        let mut carry: u128 = 0;
        for w in &mut self.0 {
            let v = u128::from(*w) * u128::from(m) + carry;
            *w = v as u64;
            carry = v >> 64;
        }
        if carry > 0 {
            self.0.push(carry as u64);
        }
        self
    }
    fn pow252(base: u64) -> Big {
        (0..252).fold(Big::of(1), |acc, _| acc.times(base))
    }
    /// `self <= other` (sem zeros à esquerda: só se multiplica por valores positivos).
    fn le(&self, other: &Big) -> bool {
        match self.0.len().cmp(&other.0.len()) {
            std::cmp::Ordering::Equal => self.0.iter().rev().le(other.0.iter().rev()),
            o => o.is_lt(),
        }
    }
}

/// A taxa diária em 8 casas (×1e8) da anual em milionésimos de ponto: o maior `d` com
/// `1 + (d − 0,5)/1e8 <= (1 + a)^(1/252)`, comparado sem nenhum erro: `(2e8 + 2d − 1)^252 × 1e8 <=
/// (1e8 + a) × (2e8)^252`.
pub fn daily_e8(annual_e6: i64) -> i64 {
    let a = annual_e6.max(0);
    if a == 0 {
        return 0;
    }
    let right = Big::pow252(200_000_000).times(100_000_000 + a as u64);
    let fits = |d: i64| {
        Big::pow252((200_000_000 + 2 * d - 1) as u64)
            .times(100_000_000)
            .le(&right)
    };
    // A estimativa só escolhe por onde começar; quem decide é a comparação exata.
    let guess = ((1.0 + a as f64 / 1e8).powf(1.0 / 252.0) - 1.0) * 1e8;
    let mut d = (guess.round() as i64).max(0);
    while d > 0 && !fits(d) {
        d -= 1;
    }
    while fits(d + 1) {
        d += 1;
    }
    d
}

/// O que se sabe de um dia do calendário.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Day {
    /// Taxa publicada (diária, ×1e8). Vale mesmo num dia que o calendário chama de feriado.
    Rate(i64),
    /// Não é dia útil do DI: não rende.
    Closed,
    /// Dia útil sem taxa: a conta para aqui.
    Missing,
}

/// As taxas dia a dia, num intervalo contínuo do calendário.
#[derive(Debug, Clone, Default)]
pub struct Series {
    first: i64,
    days: Vec<Day>,
}

impl Series {
    /// De `from` até `to` (exclusive) com as taxas anuais publicadas (data → milionésimos de ponto).
    pub fn new(annual: &BTreeMap<String, i64>, from: &str, to: &str) -> Series {
        let first = day_number(from);
        let mut days = Vec::new();
        let mut cache: BTreeMap<i64, i64> = BTreeMap::new();
        let mut holidays: (i64, Vec<String>) = (i64::MIN, Vec::new());
        let mut date = from.to_string();
        while date.as_str() < to {
            let day = match annual.get(&date) {
                Some(a) => Day::Rate(*cache.entry(*a).or_insert_with(|| daily_e8(*a))),
                None => {
                    let year: i64 = date[..4].parse().unwrap_or(0);
                    if holidays.0 != year {
                        holidays = (year, bank_holidays(year));
                    }
                    let w = (day_number(&date) + 4).rem_euclid(7);
                    let off = w == 0
                        || w == 6
                        || (!date.ends_with("-12-31") && holidays.1.contains(&date));
                    if off {
                        Day::Closed
                    } else {
                        Day::Missing
                    }
                }
            };
            days.push(day);
            date = add_days(&date, 1);
        }
        Series { first, days }
    }

    fn at(&self, number: i64) -> Day {
        usize::try_from(number - self.first)
            .ok()
            .and_then(|k| self.days.get(k).copied())
            .unwrap_or(Day::Missing)
    }

    /// Os dias úteis sem taxa em `[from, to)`.
    pub fn missing(&self, from: &str, to: &str) -> Vec<String> {
        let start = day_number(from);
        (start..day_number(to))
            .filter(|n| self.at(*n) == Day::Missing)
            .map(|n| add_days(from, n - start))
            .collect()
    }

    /// O mesmo intervalo, esticado até `to` (exclusive): os dias a mais, pelo calendário, ainda sem taxa.
    pub fn until(mut self, to: &str) -> Series {
        let end = self.first + self.days.len() as i64;
        let start = add_days("1970-01-01", end);
        self.days
            .extend(Series::new(&BTreeMap::new(), &start, to).days);
        self
    }

    /// HIPÓTESE, só para simular o futuro: os dias úteis sem taxa depois da última publicada (ou de `from`)
    /// passam a ter a taxa diária `daily`. As lacunas de dentro do histórico continuam lacunas.
    pub fn assuming(mut self, daily: i64) -> Series {
        let last = self
            .days
            .iter()
            .rposition(|d| matches!(d, Day::Rate(_)))
            .map_or(0, |k| k + 1);
        for d in &mut self.days[last..] {
            if *d == Day::Missing {
                *d = Day::Rate(daily);
            }
        }
        self
    }

    /// Quantos dias úteis do DI há do começo do intervalo até cada dia (exclusive).
    pub fn business_count(&self) -> Vec<usize> {
        let mut n = 0;
        let mut out = vec![0];
        for d in &self.days {
            n += usize::from(*d != Day::Closed);
            out.push(n);
        }
        out
    }
}

/// O fator de um lote até uma data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accrual {
    /// O acumulador truncado (16 casas), para continuar a conta.
    pub acc: i128,
    /// Até que data (exclusive) a conta vale: o fim pedido, ou o primeiro dia útil sem taxa.
    pub through: String,
    /// A data da última taxa usada.
    pub last_rate: Option<String>,
    /// Parou antes do fim por falta de taxa.
    pub partial: bool,
}

impl Accrual {
    /// O fator final, em 8 casas (meio sobe).
    pub fn factor_e8(&self) -> i128 {
        final_factor(self.acc)
    }
}

/// O fator final (8 casas) de um acumulador.
pub fn final_factor(acc: i128) -> i128 {
    (acc + 50_000_000) / FACTOR_ONE
}

/// `centavos × fator`, para o centavo mais perto (meio sobe).
pub fn grow(cents: i64, factor_e8: i128) -> i64 {
    let v = (i128::from(cents) * factor_e8 + FACTOR_ONE / 2) / FACTOR_ONE;
    i64::try_from(v).unwrap_or(i64::MAX)
}

/// Um passo do acumulador: `truncar(acc × (1 + diaria × percentual), 16)`.
pub fn step(acc: i128, daily: i64, cdi_bp: i64) -> i128 {
    const UNIT: i128 = 1_000_000_000_000; // 1e8 da diária × 1e4 do percentual
    acc * (UNIT + i128::from(daily) * i128::from(cdi_bp)) / UNIT
}

/// Acumula `[start, end)`. `terms`: `(a partir de, percentual)` em ordem de data; antes do primeiro vale ele mesmo.
/// `each(data exclusive, acumulador)` recebe o valor depois de cada dia (para as curvas).
pub fn accrue_each(
    series: &Series,
    terms: &[(String, i64)],
    start: &str,
    end: &str,
    mut each: impl FnMut(i64, i128),
) -> Accrual {
    let from = day_number(start);
    let to = day_number(end);
    let changes: Vec<(i64, i64)> = terms.iter().map(|(d, bp)| (day_number(d), *bp)).collect();
    let mut acc = ACC_ONE;
    let mut last = None;
    let mut n = from;
    while n < to {
        match series.at(n) {
            Day::Closed => {}
            Day::Missing => break,
            Day::Rate(daily) => {
                let bp = changes
                    .iter()
                    .rev()
                    .find(|(d, _)| *d <= n)
                    .or(changes.first())
                    .map_or(0, |(_, bp)| *bp);
                acc = step(acc, daily, bp);
                last = Some(n);
            }
        }
        n += 1;
        each(n, acc);
    }
    let through = n.max(from).min(to.max(from));
    Accrual {
        acc,
        through: add_days(start, through - from),
        last_rate: last.map(|l| add_days(start, l - from)),
        partial: n < to,
    }
}

/// [`accrue_each`] sem a curva.
pub fn accrue(series: &Series, terms: &[(String, i64)], start: &str, end: &str) -> Accrual {
    accrue_each(series, terms, start, end, |_, _| {})
}

#[cfg(test)]
mod tests;
