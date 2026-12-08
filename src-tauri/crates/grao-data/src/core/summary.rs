//! Porta de `src/core/summary.ts`: entradas e saídas, gasto por categoria, patrimônio, previstos, agenda e os
//! números do mês.
//!
//! Ordem como no JS: o `Map` de totais por categoria vira um `Vec` na ordem de primeira aparição, ordenado
//! depois por valor decrescente com `sort_by` (estável); a agenda é montada na mesma ordem (pendentes,
//! previstos, faturas) e ordenada de forma estável por [`agenda_cmp`]. O `Set` de ocorrências já lançadas
//! ([`Taken`]) só é consultado.

use super::balances::total_balance;
use super::cards::is_due;
use super::recurrence::{amount_on, occurrences, Schedule};
use crate::shared::api::{AgendaItem, CalendarEntry, CategorySpending, NetWorthPoint};
use crate::shared::dates::{add_days, add_months, month_key, period_range, PeriodKind};
use crate::shared::text::js_slice;
use crate::shared::types::{
    Account, Category, CategoryKind, InvoiceState, InvoiceView, RecurrenceState, RecurrenceView,
    Transaction, TxKind, TxStatus,
};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

/// Período fechado `[from, to]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Range<'a> {
    pub from: &'a str,
    pub to: &'a str,
}

/// Uma linha do gasto por categoria (o mesmo tipo de `Dashboard.by_category`).
pub type CategorySpend = CategorySpending;

/// Ocorrências que já têm linha: `(recorrência, data da ocorrência)` (a chave `id|data` do TS); só consulta,
/// a ordem não importa.
pub type Taken = std::collections::BTreeSet<(i64, String)>;

fn in_range(t: &Transaction, r: &Range) -> bool {
    t.status == TxStatus::Pago && t.date.as_str() >= r.from && t.date.as_str() <= r.to
}

/// Estorno (ou crédito) no cartão: receita no cartão. Não é entrada: abate as Saídas e o gasto da categoria.
pub fn is_refund(kind: TxKind, card_id: Option<i64>) -> bool {
    kind == TxKind::Receita && card_id.is_some()
}

/// Entradas e Saídas pagas no período: `(entradas, saídas)`; o estorno no cartão abate as Saídas, que podem
/// ficar abaixo de zero.
pub fn period_summary(txs: &[Transaction], r: &Range) -> (i64, i64) {
    let mut income = 0;
    let mut expense = 0;
    for t in txs.iter().filter(|t| in_range(t, r)) {
        if is_refund(t.kind, t.card_id) {
            expense -= t.amount_cents;
        } else if t.kind == TxKind::Receita {
            income += t.amount_cents;
        } else if t.kind == TxKind::Despesa {
            expense += t.amount_cents;
        }
    }
    (income, expense)
}

/// Despesas pagas por categoria, menos os estornos no cartão; a subcategoria soma na mãe. Categoria ausente da
/// lista (ou de receita) vira "Sem categoria" (id 0); total zero some; maior gasto primeiro, empate na ordem de
/// primeira aparição.
pub fn spending_by_category(
    txs: &[Transaction],
    cats: &[Category],
    r: &Range,
) -> Vec<CategorySpend> {
    // `new Map(cats.map(...))`: num id repetido vale a última.
    let by_id = |id: i64| cats.iter().rev().find(|c| c.id == id);
    let mut totals: Vec<(i64, i64)> = Vec::new();
    for t in txs {
        let refund = is_refund(t.kind, t.card_id);
        if (t.kind != TxKind::Despesa && !refund) || !in_range(t, r) {
            continue;
        }
        let own = t
            .category_id
            .and_then(by_id)
            .filter(|c| c.kind == CategoryKind::Despesa);
        let id = match own {
            Some(c) => match c.parent_id {
                Some(p) if by_id(p).is_some() => p,
                _ => c.id,
            },
            None => 0,
        };
        let cents = if refund {
            -t.amount_cents
        } else {
            t.amount_cents
        };
        match totals.iter_mut().find(|(k, _)| *k == id) {
            Some((_, sum)) => *sum += cents,
            None => totals.push((id, cents)),
        }
    }
    let mut out: Vec<CategorySpend> = totals
        .into_iter()
        .filter(|(_, cents)| *cents != 0)
        .map(|(id, cents)| {
            let c = by_id(id);
            CategorySpending {
                category_id: id,
                name: c.map_or_else(|| "Sem categoria".to_string(), |c| c.name.clone()),
                art_key: c.and_then(|c| c.art_key.clone()),
                cents,
            }
        })
        .collect();
    // Estável (como o `sort` do JS): no empate fica a ordem de primeira aparição.
    out.sort_by_key(|c| std::cmp::Reverse(c.cents));
    out
}

/// `months` pontos (menos o devido em cartões na data, `owed_at`), do mais antigo ao mês de `as_of`; cada um no
/// último dia do mês (o último usa `as_of`). Sem devido (o `owedAt` ausente do TS): `&|_| 0`.
pub fn net_worth_series(
    accounts: &[Account],
    txs: &[Transaction],
    months: i64,
    as_of: &str,
    owed_at: &dyn Fn(&str) -> i64,
) -> Vec<NetWorthPoint> {
    let mut series = Vec::new();
    for back in (0..months).rev() {
        let reference = add_months(as_of, -back);
        let date = if back == 0 {
            as_of.to_string()
        } else {
            period_range(PeriodKind::Mes, &reference).1
        };
        series.push(NetWorthPoint {
            month: month_key(&reference).to_string(),
            cents: total_balance(accounts, txs, &date) - owed_at(&date),
        });
    }
    series
}

fn forecast_of<'a>(
    recurrences: impl Iterator<Item = &'a RecurrenceView>,
    taken: &Taken,
    from: &str,
    to: &str,
) -> Vec<AgendaItem> {
    let mut out = Vec::new();
    if from > to {
        return out;
    }
    for v in recurrences.filter(|v| v.state == RecurrenceState::Ativa) {
        let r = &v.recurrence;
        for date in occurrences(&Schedule::from(r), from, to) {
            if taken.contains(&(r.id, date.clone())) {
                continue;
            }
            out.push(AgendaItem::Previsto {
                amount_cents: amount_on(&r.amounts, &date),
                date,
                recurrence_id: r.id,
                kind: r.kind,
                description: r.description.clone(),
                account_id: r.account_id,
                card_id: r.card_id,
                dest_account_id: r.dest_account_id,
                category_id: r.category_id,
                auto: r.card_id.is_some() || r.auto,
            });
        }
    }
    out
}

/// Ocorrências ainda não lançadas das recorrências ativas em `[from, to]` (só a variante `Previsto`): as que já
/// têm linha (`taken`) ficam de fora. Em cartão é sempre automática.
pub fn forecast(
    recurrences: &[RecurrenceView],
    taken: &Taken,
    from: &str,
    to: &str,
) -> Vec<AgendaItem> {
    forecast_of(recurrences.iter(), taken, from, to)
}

/// As ocorrências que já têm linha.
pub fn taken_occurrences(txs: &[Transaction]) -> Taken {
    txs.iter()
        .filter_map(|t| t.recurrence.as_ref())
        .map(|r| (r.id, r.date.clone()))
        .collect()
}

/// A ordem de `byAgendaOrder`: vencidos (antes de `today`) primeiro, depois a data, a ordem do tipo e a chave.
/// Cada lado é `(data, ordem do tipo, chave)`. Usada pela agenda e pelo calendário (Tarefa 9).
pub fn agenda_cmp(today: &str, a: (&str, i64, i64), b: (&str, i64, i64)) -> Ordering {
    let overdue = |d: &str| i64::from(d >= today);
    overdue(a.0)
        .cmp(&overdue(b.0))
        .then(a.0.cmp(b.0))
        .then(a.1.cmp(&b.1))
        .then(a.2.cmp(&b.2))
}

/// `(data, ordem do tipo, chave)` de um item da agenda: lançamentos, faturas e previstas, nessa ordem; a chave é
/// o id do lançamento, da fatura ou da recorrência.
fn agenda_parts(i: &AgendaItem) -> (&str, i64, i64) {
    match i {
        AgendaItem::Lancamento { date, tx, .. } => (date, 0, tx.id),
        AgendaItem::Fatura {
            date, invoice_id, ..
        } => (date, 1, *invoice_id),
        AgendaItem::Previsto {
            date,
            recurrence_id,
            ..
        } => (date, 2, *recurrence_id),
    }
}

/// Pendente que aparece como "a pagar": não é de uma conta arquivada (`hidden`).
pub fn pending_shown(t: &Transaction, hidden: &[i64]) -> bool {
    t.status == TxStatus::Pendente && !t.account_id.is_some_and(|a| hidden.contains(&a))
}

/// O que `agenda` recebe. `invoices`: cada fatura com o nome do cartão.
#[derive(Debug, Clone, Copy)]
pub struct AgendaInput<'a> {
    pub txs: &'a [Transaction],
    pub recurrences: &'a [RecurrenceView],
    pub invoices: &'a [(InvoiceView, String)],
    pub today: &'a str,
    pub days: i64,
    pub limit: usize,
    pub hidden_accounts: &'a [i64],
}

/// "Próximas contas": pendentes até hoje + `days` (vencidos inclusive), previstas das recorrências ativas de
/// amanhã até hoje + `days` e a fatura fechada a pagar de cada cartão (`is_due`). A fatura aberta nunca entra:
/// fica de fora antes do limite. Vencidos primeiro, depois por data; no máximo `limit`.
pub fn agenda(input: &AgendaInput) -> Vec<AgendaItem> {
    let today = input.today;
    let end = add_days(today, input.days);
    let mut items: Vec<AgendaItem> = Vec::new();
    for t in input.txs {
        if pending_shown(t, input.hidden_accounts) && t.date <= end {
            items.push(AgendaItem::Lancamento {
                date: t.date.clone(),
                tx: t.clone(),
                amount_cents: t.amount_cents,
            });
        }
    }
    items.extend(forecast(
        input.recurrences,
        &taken_occurrences(input.txs),
        &add_days(today, 1),
        &end,
    ));
    for (v, card_name) in input.invoices {
        if !is_due(v) {
            continue;
        }
        items.push(AgendaItem::Fatura {
            date: v.invoice.due_date.clone(),
            card_id: v.invoice.card_id,
            card_name: card_name.clone(),
            invoice_id: v.invoice.id,
            amount_cents: v.due_cents,
            state: v.state,
        });
    }
    items.sort_by(|a, b| agenda_cmp(today, agenda_parts(a), agenda_parts(b)));
    items.truncate(input.limit);
    items
}

/// O mês de hoje em números: a pagar e a receber, cada um com a parte vencida antes do dia 1.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthFigures {
    /// = `monthToPay` do TS (ver `summary.ts`).
    pub to_pay_cents: i64,
    /// Parte de `to_pay_cents` de antes do mês.
    pub pay_overdue_before_month_cents: i64,
    pub to_receive_cents: i64,
    /// Parte de `to_receive_cents` com data antes do dia 1.
    pub receive_overdue_before_month_cents: i64,
}

/// Ainda a pagar e a receber até o fim do mês de `today` (ver o comentário de `monthToPay`/`MonthFigures` em
/// `summary.ts`, que vale aqui).
pub fn month_figures(
    txs: &[Transaction],
    recurrences: &[RecurrenceView],
    invoices: &[InvoiceView],
    today: &str,
    hidden_accounts: &[i64],
) -> MonthFigures {
    let (from, to) = period_range(PeriodKind::Mes, today);
    let mut f = MonthFigures::default();
    for t in txs {
        if !pending_shown(t, hidden_accounts) || t.date > to {
            continue;
        }
        let before = t.date < from;
        match t.kind {
            TxKind::Despesa => {
                f.to_pay_cents += t.amount_cents;
                if before {
                    f.pay_overdue_before_month_cents += t.amount_cents;
                }
            }
            TxKind::Receita => {
                f.to_receive_cents += t.amount_cents;
                if before {
                    f.receive_overdue_before_month_cents += t.amount_cents;
                }
            }
            TxKind::Transferencia => {}
        }
    }
    let on_account = recurrences
        .iter()
        .filter(|r| r.recurrence.card_id.is_none() && r.recurrence.kind != TxKind::Transferencia);
    for p in forecast_of(
        on_account,
        &taken_occurrences(txs),
        &add_days(today, 1),
        &to,
    ) {
        if let AgendaItem::Previsto {
            kind, amount_cents, ..
        } = p
        {
            if kind == TxKind::Despesa {
                f.to_pay_cents += amount_cents;
            } else {
                f.to_receive_cents += amount_cents;
            }
        }
    }
    for v in invoices {
        let due = v.invoice.due_date.as_str();
        // A fechada a pagar conta se venceu (mesmo em outro mês) ou vence neste mês; a aberta, se vence neste mês.
        let counts = if is_due(v) {
            due <= to.as_str()
        } else {
            v.state == InvoiceState::Aberta
                && v.due_cents > 0
                && due >= from.as_str()
                && due <= to.as_str()
        };
        if counts {
            f.to_pay_cents += v.due_cents;
            if is_due(v) && due < from.as_str() {
                f.pay_overdue_before_month_cents += v.due_cents;
            }
        }
    }
    f
}

/// Os números de um mês qualquer a partir dos itens do calendário desse mês: `(a pagar, a receber)`. Só o
/// renderizador usa no TS; portada para os vetores de `summary.json` rodarem todos.
pub fn calendar_month_totals(items: &[CalendarEntry], month: &str) -> (i64, i64) {
    let mut to_pay = 0;
    let mut to_receive = 0;
    for i in items {
        let date = match i {
            CalendarEntry::Agenda(a) => agenda_parts(a).0,
            CalendarEntry::Closing(c) => c.date.as_str(),
            CalendarEntry::Day(d) => d.date.as_str(),
        };
        if js_slice(date, 0, 7) != month {
            continue;
        }
        match i {
            CalendarEntry::Agenda(AgendaItem::Lancamento { tx, .. })
                if tx.status == TxStatus::Pendente =>
            {
                match tx.kind {
                    TxKind::Despesa => to_pay += tx.amount_cents,
                    TxKind::Receita => to_receive += tx.amount_cents,
                    TxKind::Transferencia => {}
                }
            }
            CalendarEntry::Agenda(AgendaItem::Previsto {
                card_id: None,
                kind,
                amount_cents,
                ..
            }) => match kind {
                TxKind::Despesa => to_pay += amount_cents,
                TxKind::Receita => to_receive += amount_cents,
                TxKind::Transferencia => {}
            },
            CalendarEntry::Agenda(AgendaItem::Fatura {
                state,
                amount_cents,
                ..
            }) if *state != InvoiceState::Paga => to_pay += amount_cents,
            _ => {}
        }
    }
    (to_pay, to_receive)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vencidos_primeiro_depois_data_tipo_e_chave() {
        let mut list = vec![
            ("2026-12-09", 0, 1),
            ("2026-12-01", 2, 9),
            ("2026-12-08", 2, 1),
            ("2026-12-08", 0, 7),
            ("2026-12-08", 0, 3),
        ];
        list.sort_by(|a, b| agenda_cmp("2026-12-08", *a, *b));
        assert_eq!(
            list,
            [
                ("2026-12-01", 2, 9),
                ("2026-12-08", 0, 3),
                ("2026-12-08", 0, 7),
                ("2026-12-08", 2, 1),
                ("2026-12-09", 0, 1),
            ]
        );
    }

    #[test]
    fn estorno_no_cartao_nao_e_entrada() {
        assert!(is_refund(TxKind::Receita, Some(1)));
        assert!(!is_refund(TxKind::Receita, None));
        assert!(!is_refund(TxKind::Despesa, Some(1)));
    }
}
