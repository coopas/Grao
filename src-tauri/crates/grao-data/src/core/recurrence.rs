//! Porta de `src/core/recurrence.ts`: datas de uma recorrência, valor numa data e o que gerar hoje.
//!
//! O TS confere a agenda em `validSchedule` (frequência conhecida, `every` inteiro >= 1, datas reais, fim não
//! antes do início). Aqui a frequência é um enum e `every` é `i64`; sobram `every >= 1` e as datas.

use crate::shared::dates::{add_days, add_months, day_number, is_iso_date};
use crate::shared::text::{js_number, js_slice};
use crate::shared::types::{AmountStep, Recurrence, RecurrenceUnit};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Schedule {
    pub unit: RecurrenceUnit,
    pub every: i64,
    pub start_date: String,
    pub end_date: Option<String>,
}

/// A agenda de uma recorrência (o TS passa a própria `Recurrence` como `Schedule`).
impl From<&Recurrence> for Schedule {
    fn from(r: &Recurrence) -> Self {
        Schedule {
            unit: r.unit,
            every: r.every,
            start_date: r.start_date.clone(),
            end_date: r.end_date.clone(),
        }
    }
}

/// O que `due_for_generation` manda fazer: as datas a cobrar e até onde o cursor anda.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GenPlan {
    pub create: Vec<String>,
    pub through: String,
}

/// `+d.slice(0, 4) * 12 + +d.slice(5, 7) - 1` (só chamada com data real: inteiro exato).
fn month_number(d: &str) -> i64 {
    (js_number(&js_slice(d, 0, 4)) * 12.0 + js_number(&js_slice(d, 5, 7)) - 1.0) as i64
}

/// Agenda utilizável: `every` >= 1, datas reais e fim não antes do início.
fn valid_schedule(s: &Schedule) -> bool {
    s.every >= 1
        && is_iso_date(&s.start_date)
        && s.end_date
            .as_deref()
            .is_none_or(|e| is_iso_date(e) && e >= s.start_date.as_str())
}

/// A k-ésima data (k >= 0); mês e ano contam a partir do início, sem acumular o dia preso.
fn nth(s: &Schedule, k: i64) -> String {
    match s.unit {
        RecurrenceUnit::Mes => add_months(&s.start_date, k * s.every),
        RecurrenceUnit::Ano => add_months(&s.start_date, k * s.every * 12),
        RecurrenceUnit::Semana => add_days(&s.start_date, k * s.every * 7),
        RecurrenceUnit::Dia => add_days(&s.start_date, k * s.every),
    }
}

/// Um k seguro (nunca depois) de onde começar a procurar a data `from`.
fn first_index(s: &Schedule, from: &str) -> i64 {
    if from <= s.start_date.as_str() {
        return 0;
    }
    let (step, span) = match s.unit {
        RecurrenceUnit::Mes => (s.every, month_number(from) - month_number(&s.start_date)),
        RecurrenceUnit::Ano => (
            s.every * 12,
            month_number(from) - month_number(&s.start_date),
        ),
        RecurrenceUnit::Semana => (s.every * 7, day_number(from) - day_number(&s.start_date)),
        RecurrenceUnit::Dia => (s.every, day_number(from) - day_number(&s.start_date)),
    };
    // `Math.floor(span / step)` com `step` > 0.
    (span.div_euclid(step) - 1).max(0)
}

/// Datas em [from, to], ambas inclusivas. Mês e ano contam a partir de `start_date` (k·every), sem acumular o
/// dia preso: dia 31 → 28/02 → 31/03.
pub fn occurrences(s: &Schedule, from: &str, to: &str) -> Vec<String> {
    if !valid_schedule(s) || !is_iso_date(from) || !is_iso_date(to) {
        return Vec::new();
    }
    let last = match s.end_date.as_deref() {
        Some(e) if e < to => e,
        _ => to,
    };
    let mut out = Vec::new();
    // segunda barreira: `every >= 1`, então nunca há mais datas que dias na janela
    let cap = (day_number(last) - day_number(from)).max(0) + 3;
    for k in (first_index(s, from)..).take(usize::try_from(cap).unwrap_or(0)) {
        let d = nth(s, k);
        if d.as_str() > last {
            break;
        }
        if d.as_str() >= from {
            out.push(d);
        }
    }
    out
}

/// Próxima data estritamente depois de `after`, ou `None` se a data final já passou.
pub fn next_occurrence(s: &Schedule, after: &str) -> Option<String> {
    if !valid_schedule(s) || !is_iso_date(after) {
        return None;
    }
    for k in (first_index(s, after)..).take(1000) {
        let d = nth(s, k);
        if s.end_date.as_deref().is_some_and(|e| d.as_str() > e) {
            return None;
        }
        if d.as_str() > after {
            return Some(d);
        }
    }
    None
}

/// O passo mais recente com `from_date <= date` (a lista pode vir fora de ordem; em empate de data vale o
/// último da lista; antes do primeiro, vale o primeiro — em empate, também o último da lista). Lista vazia: 0.
pub fn amount_on(amounts: &[AmountStep], date: &str) -> i64 {
    let mut best: Option<&AmountStep> = None;
    let mut first: Option<&AmountStep> = None;
    for a in amounts {
        if first.is_none_or(|f| a.from_date <= f.from_date) {
            first = Some(a);
        }
        if a.from_date.as_str() <= date && best.is_none_or(|b| a.from_date >= b.from_date) {
            best = Some(a);
        }
    }
    best.or(first).map_or(0, |a| a.amount_cents)
}

/// O que gerar hoje. Ativa: as ocorrências em (generated_through, min(today, end_date)] (sem cursor, desde
/// `start_date`). Pausada ou bloqueada (conta/cartão/categoria arquivados): nada, e o cursor avança — o período
/// nunca é cobrado depois. Relógio voltado (today < cursor): nada, e o cursor não volta.
pub fn due_for_generation(
    schedule: &Schedule,
    generated_through: Option<&str>,
    paused: bool,
    blocked: bool,
    today: &str,
) -> GenPlan {
    let nothing = |through: &str| GenPlan {
        create: Vec::new(),
        through: through.to_string(),
    };
    if let Some(cursor) = generated_through {
        if !is_iso_date(cursor) {
            return nothing(today);
        }
        if today < cursor {
            return nothing(cursor);
        }
    }
    if paused || blocked {
        return nothing(today);
    }
    let from = match generated_through {
        None => schedule.start_date.clone(),
        Some(cursor) => add_days(cursor, 1),
    };
    GenPlan {
        create: occurrences(schedule, &from, today),
        through: today.to_string(),
    }
}

/// Uma recorrência para `monthly_total`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonthlyItem {
    pub schedule: Schedule,
    pub amounts: Vec<AmountStep>,
    pub active: bool,
}

/// `/^\d{4}-\d{2}$/` (dígitos ASCII; o `$` do JS sem `m` não aceita `\n` no fim).
fn month_shape(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
}

/// Soma das ocorrências do mês, para as recorrências ativas dadas. Só os testes do TS usam (a lista soma no
/// repositório); portada para os vetores de `recurrence.json` rodarem todos.
pub fn monthly_total(items: &[MonthlyItem], month: &str) -> i64 {
    let from = format!("{month}-01");
    if !month_shape(month) || !is_iso_date(&from) {
        return 0;
    }
    let to = add_days(&add_months(&from, 1), -1);
    let mut total = 0;
    for it in items.iter().filter(|it| it.active) {
        for d in occurrences(&it.schedule, &from, &to) {
            total += amount_on(&it.amounts, &d);
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monthly(start: &str) -> Schedule {
        Schedule {
            unit: RecurrenceUnit::Mes,
            every: 1,
            start_date: start.into(),
            end_date: None,
        }
    }

    #[test]
    fn dia_31_volta_para_31() {
        assert_eq!(
            occurrences(&monthly("2026-01-31"), "2026-01-01", "2026-04-30"),
            ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]
        );
    }

    #[test]
    fn pausada_anda_o_cursor_e_relogio_voltado_nao_volta() {
        let s = monthly("2026-01-10");
        let p = due_for_generation(&s, Some("2026-02-10"), true, false, "2026-05-01");
        assert_eq!((p.create.len(), p.through.as_str()), (0, "2026-05-01"));
        let p = due_for_generation(&s, Some("2026-05-10"), false, false, "2026-05-01");
        assert_eq!((p.create.len(), p.through.as_str()), (0, "2026-05-10"));
    }

    #[test]
    fn valor_em_empate_vale_o_ultimo_da_lista() {
        let step = |d: &str, c| AmountStep {
            from_date: d.into(),
            amount_cents: c,
        };
        let list = [
            step("2026-03-01", 300),
            step("2026-01-01", 100),
            step("2026-03-01", 350),
        ];
        assert_eq!(amount_on(&list, "2026-03-01"), 350);
        assert_eq!(amount_on(&list, "2025-12-31"), 100);
        assert_eq!(amount_on(&[], "2026-03-01"), 0);
    }
}
