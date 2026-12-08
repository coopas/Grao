//! Porta de `src/core/cycle.ts`: o ciclo do cartão (fechamento, vencimento e a fatura de uma compra).
//!
//! Os pedaços do mês saem de `Number(m.slice(...))` e o último dia do mês de `Date.UTC(y, m, 0)`, em `f64`
//! como no JS (`js_number`, `date_utc`, `utc_parts`); o dia sai com `String(n).padStart(2, '0')`
//! (`js_number_text`). Com um mês bem formado tudo isso é inteiro exato.

use crate::shared::dates::{add_months, date_utc, month_key, utc_parts};
use crate::shared::text::{js_number, js_number_text, js_slice};
use crate::shared::types::Invoice;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardDays {
    pub closing_day: i64,
    pub due_day: i64,
}

/// O ciclo guardado de uma fatura: o mês e a data em que ela fecha.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredCycle {
    pub close_month: String,
    pub closing_date: String,
}

impl From<&Invoice> for StoredCycle {
    fn from(inv: &Invoice) -> Self {
        StoredCycle {
            close_month: inv.close_month.clone(),
            closing_date: inv.closing_date.clone(),
        }
    }
}

/// Fatura anterior, a da regra e a seguinte.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InvoiceChoices {
    pub previous: String,
    pub rule: String,
    pub next: String,
}

/// `String(n).padStart(2, '0')`.
fn pad2(n: f64) -> String {
    let s = js_number_text(n);
    if s.len() < 2 {
        format!("0{s}")
    } else {
        s
    }
}

/// `Math.min(a, b)`: com NaN, NaN.
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

pub fn add_months_to_key(m: &str, n: i64) -> String {
    month_key(&add_months(&format!("{m}-01"), n)).to_string()
}

/// Dia `day` do mês `m`, preso ao último dia do mês.
pub fn day_in_month(m: &str, day: i64) -> String {
    let y = js_number(&js_slice(m, 0, 4));
    let mo = js_number(&js_slice(m, 5, 7));
    let last = utc_parts(date_utc(y, mo, 0.0)).2;
    format!("{m}-{}", pad2(js_min(day as f64, last)))
}

pub fn closing_date(m: &str, closing_day: i64) -> String {
    day_in_month(m, closing_day)
}

/// Primeiro `due_day` (preso ao fim do mês) estritamente depois do fechamento de `m`.
pub fn due_date(m: &str, days: &CardDays) -> String {
    let same_month = day_in_month(m, days.due_day);
    if same_month > closing_date(m, days.closing_day) {
        same_month
    } else {
        day_in_month(&add_months_to_key(m, 1), days.due_day)
    }
}

/// Antes do fechamento do próprio mês → esse mês; no dia ou depois → o seguinte.
pub fn invoice_month_by_rule(date: &str, closing_day: i64) -> String {
    let m = month_key(date);
    if date < closing_date(m, closing_day).as_str() {
        m.to_string()
    } else {
        add_months_to_key(m, 1)
    }
}

/// Fechamento de `m`: o guardado, se houver (o primeiro da lista com esse mês); senão o da regra.
fn closing_of(m: &str, closing_day: i64, stored: &[StoredCycle]) -> String {
    match stored.iter().find(|s| s.close_month == m) {
        Some(s) => s.closing_date.clone(),
        None => closing_date(m, closing_day),
    }
}

/// Igual, mas um mês com fatura guardada usa o fechamento guardado: a primeira entre regra−1, regra e regra+1
/// cujo fechamento é depois de `date`.
pub fn invoice_month_for(date: &str, closing_day: i64, stored: &[StoredCycle]) -> String {
    let rule = invoice_month_by_rule(date, closing_day);
    for m in [add_months_to_key(&rule, -1), rule.clone()] {
        if closing_of(&m, closing_day, stored).as_str() > date {
            return m;
        }
    }
    add_months_to_key(&rule, 1)
}

/// Fatura anterior, a da regra e a seguinte (o "mover" do formulário).
pub fn invoice_choices(date: &str, closing_day: i64, stored: &[StoredCycle]) -> InvoiceChoices {
    let rule = invoice_month_for(date, closing_day, stored);
    InvoiceChoices {
        previous: add_months_to_key(&rule, -1),
        next: add_months_to_key(&rule, 1),
        rule,
    }
}

/// Véspera de `d`, em aritmética de texto.
fn day_before(d: &str) -> String {
    let m = month_key(d);
    let day = js_number(&js_slice(d, 8, 10));
    if day > 1.0 {
        format!("{m}-{}", pad2(day - 1.0))
    } else {
        day_in_month(&add_months_to_key(m, -1), 31)
    }
}

/// Compras de `from` (fechamento anterior) a `to` (véspera do fechamento): `(from, to)`. Só os testes do TS
/// usam; portada para os vetores de `cycle.json` rodarem todos.
pub fn cycle_range(m: &str, closing_day: i64, stored: &[StoredCycle]) -> (String, String) {
    (
        closing_of(&add_months_to_key(m, -1), closing_day, stored),
        day_before(&closing_of(m, closing_day, stored)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dia_preso_ao_fim_do_mes() {
        assert_eq!(day_in_month("2026-02", 31), "2026-02-28");
        assert_eq!(day_in_month("2028-02", 30), "2028-02-29");
        assert_eq!(day_in_month("2026-04", 31), "2026-04-30");
        assert_eq!(day_in_month("2026-12", 5), "2026-12-05");
    }

    #[test]
    fn vencimento_estritamente_depois_do_fechamento() {
        let d = CardDays {
            closing_day: 10,
            due_day: 10,
        };
        assert_eq!(due_date("2026-12", &d), "2027-01-10");
        let d = CardDays {
            closing_day: 31,
            due_day: 30,
        };
        // Fevereiro: fecha 28, vence 28 → não é depois; vai para março.
        assert_eq!(due_date("2026-02", &d), "2026-03-30");
    }

    #[test]
    fn compra_no_dia_do_fechamento_vai_para_a_seguinte() {
        assert_eq!(invoice_month_by_rule("2026-12-09", 10), "2026-12");
        assert_eq!(invoice_month_by_rule("2026-12-10", 10), "2027-01");
    }
}
