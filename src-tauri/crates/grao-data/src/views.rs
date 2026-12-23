//! Porta de `src/main/views.ts`: o que as telas leem de uma vez (painel, cartões, calendário, recorrências),
//! montado dos agregados SQL dos repositórios e das regras puras de `core`. Os totais de cartão vêm de
//! `card_flows`/`invoice_sums`, nunca das linhas.
//!
//! Nenhuma visão gera as cobranças: quem gera antes de ler (`fresh()` de `ipc.ts`: `cards.list`,
//! `cards.invoices`, `recurrences.list`, `calendar.get` e `dashboard.get`) é o canal.
//!
//! Ordem como no JS:
//! - toda lista sai na ordem em que o TS a monta: as consultas com o `ORDER BY` delas, os `map`/`filter` na
//!   mesma ordem, e o calendário por [`agenda_cmp`] (ordenação estável, como o `sort` do JS);
//! - os `Set` do TS (`have`, `hidden`, `takenBetween`) e o `Map` de `charged` só são consultados, nunca
//!   percorridos para montar uma saída;
//! - as comparações de texto são de datas e meses (`AAAA-MM-DD`, `AAAA-MM`: ASCII), em que a ordem de bytes do
//!   Rust é a de unidades UTF-16 do JS.
//!
//! Nenhuma conta em ponto flutuante: todos os valores são centavos inteiros (`Math.max(0, x)` vira `x.max(0)`).

use crate::core::balances::total_balance;
use crate::core::cards::{
    card_position, cards_owed, invoice_views, is_due, preview_payment, PaymentPreview, PaymentProbe,
};
use crate::core::cycle::{
    add_months_to_key, closing_date, due_date, invoice_choices, invoice_month_for, CardDays,
    StoredCycle,
};
use crate::core::summary::{
    agenda, agenda_cmp, forecast, month_figures, net_worth_series, pending_shown, period_summary,
    spending_by_category, AgendaInput, Range, Taken,
};
use crate::db::connection::Db;
use crate::db::read::template_at;
use crate::repo::accounts::list_accounts;
use crate::repo::cards::{
    card_flows, ensure_invoice, get_card, invoice_credits, invoice_people_sums, invoice_sums,
    list_cards, list_invoices,
};
use crate::repo::categories::list_categories;
use crate::repo::goals::list_plans;
use crate::repo::recurrences::{list_recurrences, ATTENTION_REASON};
use crate::repo::transactions::{all_transactions, calendar_rows, day_sums};
use crate::repo::{AppError, Res};
use crate::shared::api::{
    AgendaItem, CalendarEntry, CardSummary, ClosingItem, Dashboard, DayItem, InvoiceChoice,
    RecurrenceSummary,
};
use crate::shared::dates::{add_days, period_range, PeriodKind};
use crate::shared::money::MAX_CENTS;
use crate::shared::types::{
    Card, CardPosition, Invoice, InvoiceState, InvoiceView, Transaction, TxKind, TxStatus,
};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;

/// A fatura em que uma compra cai (`rule`) e as três escolhas: anterior, regra e seguinte.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InvoiceOptions {
    pub rule: String,
    pub options: Vec<InvoiceChoice>,
}

fn cycles(invoices: &[Invoice]) -> Vec<StoredCycle> {
    invoices.iter().map(StoredCycle::from).collect()
}

/// Para onde iria um pagamento de `cents` na data `date` (até hoje): a regra das faturas (`preview_payment`) com
/// as faturas e os abatimentos do cartão como estão, lançado na aberta (ou, se ela não está guardada, na mais
/// recente). Só leitura: nada é gravado. Valor fora de 1..máximo → 'valor'; data depois de hoje → 'data'; o
/// cartão é procurado antes (`NotFound`).
pub fn card_payment_preview(
    db: &Db,
    card_id: i64,
    cents: i64,
    date: &str,
    today: &str,
) -> Res<PaymentPreview> {
    let card = get_card(db, card_id)?;
    let mut errors: Vec<&str> = Vec::new();
    if !(1..=MAX_CENTS).contains(&cents) {
        errors.push("valor");
    }
    if date > today {
        errors.push("data");
    }
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    let invoices = list_invoices(db, card.id)?;
    let open = invoice_month_for(today, card.closing_day, &cycles(&invoices));
    let into = invoices
        .iter()
        .find(|i| i.close_month == open)
        .or(invoices.last());
    let Some(into) = into else {
        return Ok(PaymentPreview {
            movements: Vec::new(),
            unallocated_cents: cents,
        });
    };
    let probe = PaymentProbe {
        invoice_id: into.id,
        date,
        cents,
    };
    Ok(preview_payment(
        &invoices,
        &invoice_sums(db, card.id, today)?,
        today,
        &invoice_credits(db, card.id, today)?,
        &probe,
    ))
}

/// Faturas do cartão, com saldo anterior, restante, o que pagar e estado de hoje. Cartão ativo grava uma linha
/// para cada mês da fatura mais antiga até a aberta (a cadeia de saldos nunca pula um mês). Se essa gravação
/// falhar, a leitura segue com o que há (a falha vai para o log), como o `try/catch` do TS: as faturas gravadas
/// antes da falha ficam.
pub fn card_invoices(db: &Db, card: &Card, today: &str) -> Res<Vec<InvoiceView>> {
    let mut invoices = list_invoices(db, card.id)?;
    if !card.archived {
        let open = invoice_month_for(today, card.closing_day, &cycles(&invoices));
        let first = match invoices.first() {
            Some(i) if i.close_month < open => i.close_month.clone(),
            _ => open.clone(),
        };
        let mut missing: Vec<String> = Vec::new();
        let mut m = first;
        while m <= open {
            if !invoices.iter().any(|i| i.close_month == m) {
                missing.push(m.clone());
            }
            let next = add_months_to_key(&m, 1);
            // Só sem avanço: a CHECK de `invoices.close_month` impede mês guardado fora do formato, e com a aberta
            // em 9999-12 `addMonthsToKey` dá '10000-0' e depois '1000-01' (os dois "antes" de '9999-12', no TS
            // também): o laço do TS (`views.ts:53`) não termina; este para aí, sem gravar nada a mais.
            if next <= m {
                break;
            }
            m = next;
        }
        if !missing.is_empty() {
            for m in &missing {
                if let Err(e) = ensure_invoice(db, card.id, m) {
                    crate::report!("faturas: não deu para gravar as faturas que faltavam; a leitura segue sem elas {e}");
                    break;
                }
            }
            invoices = list_invoices(db, card.id)?;
        }
    }
    let views = invoice_views(
        &invoices,
        &invoice_sums(db, card.id, today)?,
        today,
        Some(&invoice_credits(db, card.id, today)?),
    );
    Ok(views)
}

/// [`card_invoices`] com a parte de terceiros de cada fatura (`people_cents`): só o canal `cards.invoices` (a tela da
/// fatura) paga a consulta a mais; o painel, os cartões e o calendário não usam o número.
pub fn card_invoices_with_people(db: &Db, card: &Card, today: &str) -> Res<Vec<InvoiceView>> {
    let mut views = card_invoices(db, card, today)?;
    let people = invoice_people_sums(db, card.id)?;
    for v in &mut views {
        v.people_cents = people
            .iter()
            .find(|(id, _)| *id == v.invoice.id)
            .map_or(0, |(_, c)| *c);
    }
    Ok(views)
}

/// Cartões (arquivados inclusive, em ordem de id) com posição, fatura aberta e a fatura a pagar. Arquivado:
/// posição zerada (`available_cents` 0, não `None`), o mês aberto calculado, sem fatura aberta nem a pagar.
pub fn card_summaries(db: &Db, today: &str) -> Res<Vec<CardSummary>> {
    let flows = card_flows(db, today)?;
    let mut out = Vec::new();
    for card in list_cards(db)? {
        if card.archived {
            let open_month = invoice_month_for(
                today,
                card.closing_day,
                &cycles(&list_invoices(db, card.id)?),
            );
            out.push(CardSummary {
                card,
                position: CardPosition {
                    owed_cents: 0,
                    committed_cents: 0,
                    available_cents: Some(0),
                    open_month,
                },
                current: None,
                due: None,
                unallocated_cents: 0,
                advance_cents: 0,
            });
            continue;
        }
        let views = card_invoices(db, &card, today)?;
        let invoices: Vec<Invoice> = views.iter().map(|v| v.invoice.clone()).collect();
        let position = card_position(&card, &invoices, &flows, today);
        let current = views
            .iter()
            .find(|v| v.invoice.close_month == position.open_month)
            .cloned();
        let due = views.iter().find(|v| is_due(v)).cloned();
        let unallocated_cents = views.iter().map(|v| v.unallocated_cents).sum();
        // Abatimentos que a regra já pôs em faturas depois da aberta (as futuras): os que CHEGAM nelas.
        let advance_cents = views
            .iter()
            .filter(|v| v.invoice.close_month > position.open_month)
            .map(|v| {
                v.allocations
                    .iter()
                    .filter(|m| m.to_month == v.invoice.close_month)
                    .map(|m| m.cents)
                    .sum::<i64>()
            })
            .sum();
        out.push(CardSummary {
            card,
            position,
            current,
            due,
            unallocated_cents,
            advance_cents,
        });
    }
    Ok(out)
}

/// Fatura em que uma compra em `date` cai e as escolhas (anterior, regra, seguinte), com as datas guardadas ou,
/// se o mês não está guardado, as da regra. Não grava nada.
pub fn invoice_options(db: &Db, card_id: i64, date: &str) -> Res<InvoiceOptions> {
    let card = get_card(db, card_id)?;
    let stored = list_invoices(db, card_id)?;
    let choices = invoice_choices(date, card.closing_day, &cycles(&stored));
    let days = CardDays {
        closing_day: card.closing_day,
        due_day: card.due_day,
    };
    let options = [&choices.previous, &choices.rule, &choices.next]
        .into_iter()
        .map(|m| match stored.iter().find(|i| &i.close_month == m) {
            Some(s) => InvoiceChoice {
                close_month: m.clone(),
                closing_date: s.closing_date.clone(),
                due_date: s.due_date.clone(),
            },
            None => InvoiceChoice {
                close_month: m.clone(),
                closing_date: closing_date(m, card.closing_day),
                due_date: due_date(m, &days),
            },
        })
        .collect();
    Ok(InvoiceOptions {
        rule: choices.rule,
        options,
    })
}

/// Faturas dos cartões ativos (na ordem dos cartões e, em cada um, na de fechamento), com o nome do cartão.
fn active_invoices(db: &Db, cards: &[Card], today: &str) -> Res<Vec<(InvoiceView, String)>> {
    let mut out = Vec::new();
    for c in cards.iter().filter(|c| !c.archived) {
        for v in card_invoices(db, c, today)? {
            out.push((v, c.name.clone()));
        }
    }
    Ok(out)
}

/// Ids das contas arquivadas: os pendentes delas não contam como "a pagar". Só consulta.
fn hidden_accounts(db: &Db) -> Res<Vec<i64>> {
    Ok(list_accounts(db)?
        .into_iter()
        .filter(|a| a.archived)
        .map(|a| a.id)
        .collect())
}

/// Painel: lê os lançamentos uma vez; os cartões entram por agregados (o devido de cada data por `card_flows`).
pub fn dashboard(db: &Db, kind: PeriodKind, reference: &str, today: &str) -> Res<Dashboard> {
    let (from, to) = period_range(kind, reference);
    let range = Range {
        from: &from,
        to: &to,
    };
    let txs = all_transactions(db)?; // já vem da mais recente para a mais antiga
    let accounts = list_accounts(db)?;
    let cards = list_cards(db)?;
    let invoices = active_invoices(db, &cards, today)?;
    let plain: Vec<Invoice> = invoices.iter().map(|(v, _)| v.invoice.clone()).collect();
    let views: Vec<InvoiceView> = invoices.iter().map(|(v, _)| v.clone()).collect();
    let owed_at =
        |d: &str| -> Res<(i64, i64)> { Ok(cards_owed(&cards, &plain, &card_flows(db, d)?, d)) };
    let (cards_owed_cents, cards_committed_cents) = owed_at(today)?;
    // Dinheiro guardado: fora do saldo total, da evolução, das entradas e saídas e do a pagar e a receber.
    let saved = saved_accounts(db)?;
    let (kept, saved_list): (Vec<_>, Vec<_>) = accounts
        .iter()
        .cloned()
        .partition(|a| !saved.contains(&a.id));
    let accounts_cents = total_balance(&kept, &txs, today);
    let saved_cents = total_balance(&saved_list, &txs, today);
    let flows = outside_saved(&txs, &saved);
    let recurrences = list_recurrences(db, today)?;
    // Pendentes de contas arquivadas não contam como "a pagar" (nem no contador, nem na agenda).
    let hidden: Vec<i64> = accounts
        .iter()
        .filter(|a| a.archived)
        .map(|a| a.id)
        .collect();
    let mut hidden_or_saved = hidden.clone();
    hidden_or_saved.extend(saved.iter().copied());
    let everyday_recurrences: Vec<_> = recurrences
        .iter()
        .filter(|r| !r.recurrence.account_id.is_some_and(|a| saved.contains(&a)))
        .cloned()
        .collect();
    let month = month_figures(&txs, &everyday_recurrences, &views, today, &hidden_or_saved);
    let people_expected = people_expected(&txs, &everyday_recurrences, today, &hidden_or_saved);
    let (income_cents, expense_cents) = period_summary(&flows, &range);
    let by_category = spending_by_category(&flows, &list_categories(db)?, &range);
    // `netWorthSeries` chama `owedAt` uma vez por mês; o primeiro erro de leitura sai depois da série.
    let failed: RefCell<Option<AppError>> = RefCell::new(None);
    let net_worth = net_worth_series(&kept, &txs, 6, today, &|d| match owed_at(d) {
        Ok((owed, _)) => owed,
        Err(e) => {
            failed.borrow_mut().get_or_insert(e);
            0
        }
    });
    if let Some(e) = failed.into_inner() {
        return Err(e);
    }
    let recent = txs
        .iter()
        .filter(|t| t.status == TxStatus::Pago && t.date.as_str() <= today)
        .take(6)
        .cloned()
        .collect();
    // `shown.filter(pendente)`: os pendentes que não são de conta arquivada.
    let pending_count = txs.iter().filter(|t| pending_shown(t, &hidden)).count() as i64;
    let agenda = agenda(&AgendaInput {
        txs: &txs,
        recurrences: &recurrences,
        invoices: &invoices,
        today,
        days: 30,
        limit: 6,
        hidden_accounts: &hidden,
    });
    Ok(Dashboard {
        total_cents: accounts_cents - cards_owed_cents,
        income_cents,
        expense_cents,
        accounts_cents,
        cards_owed_cents,
        cards_committed_cents,
        agenda,
        month_to_pay_cents: month.to_pay_cents,
        overdue_before_month_cents: month.pay_overdue_before_month_cents,
        month_to_receive_cents: month.to_receive_cents,
        receive_overdue_before_month_cents: month.receive_overdue_before_month_cents,
        by_category,
        net_worth,
        recent,
        pending_count,
        saved_cents,
        saved_estimated_cents: crate::invest::overview::saved_estimated(db, today)?,
        people_expected,
    })
}

/// Ocorrências de recorrência (`id|data`) que já têm linha, com a data da ocorrência em `[from, to]`. Só
/// consulta (o `Set` do TS).
fn taken_between(db: &Db, from: &str, to: &str) -> Res<Taken> {
    let mut st = db.conn().prepare(
        "SELECT recurrence_id AS id, recurrence_date AS d FROM transactions
     WHERE recurrence_id IS NOT NULL AND recurrence_date BETWEEN ? AND ?",
    )?;
    let rows = st.query_map([from, to], |r| {
        Ok((r.get::<_, i64>(0)?, template_at(r, 1)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// A ordem do tipo no calendário (`CALENDAR_ORDER`): `dia`, `lancamento`, `previsto`, `fechamento`, `fatura`.
/// Cada item vira `(data, ordem do tipo, chave)`; a chave é o id do lançamento, da recorrência ou da fatura, e 0
/// no `dia` (`calendarKey`).
fn calendar_parts(i: &CalendarEntry) -> (&str, i64, i64) {
    match i {
        CalendarEntry::Day(d) => (&d.date, 0, 0),
        CalendarEntry::Agenda(AgendaItem::Lancamento { date, tx, .. }) => (date, 1, tx.id),
        CalendarEntry::Agenda(AgendaItem::Previsto {
            date,
            recurrence_id,
            ..
        }) => (date, 2, *recurrence_id),
        CalendarEntry::Closing(c) => (&c.date, 3, c.invoice_id),
        CalendarEntry::Agenda(AgendaItem::Fatura {
            date, invoice_id, ..
        }) => (date, 4, *invoice_id),
    }
}

/// Uma fatura sem nada (nem saldo anterior) não marca o calendário.
fn has_activity(v: &InvoiceView) -> bool {
    v.previous_cents != 0 || v.purchases_cents != 0 || v.credits_cents != 0 || v.payments_cents != 0
}

/// Itens dos dias de `from` a `to`: pendentes (menos os de contas arquivadas) e cobranças de recorrência já
/// lançadas, ocorrências previstas (de amanhã em diante), o fechamento e o vencimento das faturas dos cartões
/// ativos e, com `days`, o total de cada dia até hoje (`DayItem`). Em ordem de data, sem pôr vencidos na frente.
pub fn calendar(db: &Db, from: &str, to: &str, today: &str, days: bool) -> Res<Vec<CalendarEntry>> {
    let mut items: Vec<CalendarEntry> = Vec::new();
    // Pendente de conta arquivada não é algo a pagar ou receber (como na agenda e nos números do mês).
    let hidden = hidden_accounts(db)?;
    for tx in calendar_rows(db, from, to)? {
        if tx.status == TxStatus::Pendente && !pending_shown(&tx, &hidden) {
            continue;
        }
        // Paga antes do dia, com o pagamento fora da faixa: entra no dia da ocorrência ("paga em …").
        let date = if tx.date.as_str() >= from && tx.date.as_str() <= to {
            tx.date.clone()
        } else {
            tx.recurrence
                .as_ref()
                .map_or_else(|| tx.date.clone(), |r| r.date.clone())
        };
        items.push(CalendarEntry::Agenda(AgendaItem::Lancamento {
            date,
            amount_cents: tx.amount_cents,
            tx,
        }));
    }
    if days && from <= today {
        let until = if to < today { to } else { today };
        for d in day_sums(db, from, until)? {
            items.push(CalendarEntry::Day(DayItem {
                amount_cents: d.spent_cents,
                date: d.date,
                spent_cents: d.spent_cents,
                received_cents: d.received_cents,
                count: d.count,
            }));
        }
    }
    let tomorrow = add_days(today, 1);
    let recurrences = list_recurrences(db, today)?;
    let taken = taken_between(db, from, to)?;
    let start = if from > tomorrow.as_str() {
        from
    } else {
        &tomorrow
    };
    items.extend(
        forecast(&recurrences, &taken, start, to)
            .into_iter()
            .map(CalendarEntry::Agenda),
    );
    for (v, card_name) in active_invoices(db, &list_cards(db)?, today)? {
        if !has_activity(&v) {
            continue;
        }
        let inv = &v.invoice;
        // Até fechar, o fechamento leva quanto a fatura tem até agora: o mesmo valor do vencimento dela.
        let so_far_cents = if today >= inv.closing_date.as_str() {
            None
        } else if v.due_cents > 0 {
            Some(v.due_cents)
        } else {
            Some(v.own_remaining_cents.max(0))
        };
        if inv.closing_date.as_str() >= from && inv.closing_date.as_str() <= to {
            items.push(CalendarEntry::Closing(ClosingItem {
                date: inv.closing_date.clone(),
                card_id: inv.card_id,
                card_name: card_name.clone(),
                invoice_id: inv.id,
                so_far_cents,
                amount_cents: so_far_cents.unwrap_or(0),
            }));
        }
        // Vencimento com o que pagar por ela, nunca contando duas vezes. A que passou o resto para a seguinte não
        // marca vencimento: o que falta vence com a seguinte.
        if inv.due_date.as_str() < from || inv.due_date.as_str() > to || v.rolled_over {
            continue;
        }
        let closed = today >= inv.closing_date.as_str();
        if closed && v.due_cents == 0 && v.state != InvoiceState::Paga {
            continue;
        }
        let future = !closed && v.due_cents == 0;
        let amount_cents = if future {
            v.own_remaining_cents.max(0)
        } else {
            v.due_cents
        };
        items.push(CalendarEntry::Agenda(AgendaItem::Fatura {
            date: inv.due_date.clone(),
            card_id: inv.card_id,
            card_name,
            invoice_id: inv.id,
            amount_cents,
            state: v.state,
        }));
    }
    // `byAgendaOrder('0000-00-00', calendarKey, CALENDAR_ORDER)`: com esse "hoje" nada é vencido, então a
    // ordem é data, tipo e chave; estável como o `sort` do JS.
    items.sort_by(|a, b| agenda_cmp("0000-00-00", calendar_parts(a), calendar_parts(b)));
    Ok(items)
}

/// Recorrências (na ordem de `list_recurrences`) com o total do mês de hoje: o que já foi lançado nele (pela
/// data da ocorrência) mais o que ainda cai nele de amanhã em diante; e se pedem reparo.
pub fn recurrence_summaries(db: &Db, today: &str) -> Res<Vec<RecurrenceSummary>> {
    let (from, to) = period_range(PeriodKind::Mes, today);
    // `new Map(...)`: só consulta (numa chave repetida valeria a última; o GROUP BY não repete).
    let charged: Vec<(i64, i64)> = {
        let mut st = db.conn().prepare(
            "SELECT recurrence_id AS id, SUM(amount_cents) AS cents FROM transactions
     WHERE recurrence_id IS NOT NULL AND recurrence_date BETWEEN ? AND ? GROUP BY recurrence_id",
        )?;
        let rows = st.query_map([&from, &to], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let charged_of = |id: i64| {
        charged
            .iter()
            .rev()
            .find(|(k, _)| *k == id)
            .map_or(0, |(_, c)| *c)
    };
    let taken = taken_between(db, &from, &to)?;
    let rest = add_days(today, 1);
    Ok(list_recurrences(db, today)?
        .into_iter()
        .map(|r| {
            let ahead: i64 = forecast(std::slice::from_ref(&r), &taken, &rest, &to)
                .iter()
                .map(|f| match f {
                    AgendaItem::Previsto { amount_cents, .. } => *amount_cents,
                    _ => 0,
                })
                .sum();
            RecurrenceSummary {
                attention: r.paused_reason.as_deref() == Some(ATTENTION_REASON),
                month_cents: charged_of(r.recurrence.id) + ahead,
                view: r,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests;

/// O que entra no "a receber" do mês vindo de cada pessoa: receitas pendentes em conta com a pessoa até o fim do mês
/// (menos as de contas fora do dia a dia) e as previstas das contas fixas de receita com a pessoa, de amanhã ao fim
/// do mês. Em ordem de pessoa.
fn people_expected(
    txs: &[Transaction],
    recurrences: &[crate::shared::types::RecurrenceView],
    today: &str,
    hidden: &[i64],
) -> Vec<crate::shared::api::PersonCents> {
    let (_, to) = period_range(PeriodKind::Mes, today);
    let mut by: std::collections::BTreeMap<i64, i64> = std::collections::BTreeMap::new();
    for t in txs {
        if let Some(p) = t.person_id {
            if t.kind == TxKind::Receita
                && t.card_id.is_none()
                && pending_shown(t, hidden)
                && t.date <= to
            {
                *by.entry(p).or_default() += t.amount_cents;
            }
        }
    }
    let taken = crate::core::summary::taken_occurrences(txs);
    for r in recurrences {
        let Some(p) = r.recurrence.person_id else {
            continue;
        };
        if r.recurrence.kind != TxKind::Receita || r.recurrence.card_id.is_some() {
            continue;
        }
        for item in forecast(std::slice::from_ref(r), &taken, &add_days(today, 1), &to) {
            if let AgendaItem::Previsto { amount_cents, .. } = item {
                *by.entry(p).or_default() += amount_cents;
            }
        }
    }
    by.into_iter()
        .map(|(person_id, cents)| crate::shared::api::PersonCents { person_id, cents })
        .collect()
}

/// Ids das contas marcadas como dinheiro guardado (`account_plans.saved`). Só consulta.
pub fn saved_accounts(db: &Db) -> Res<Vec<i64>> {
    Ok(list_plans(db)?
        .into_iter()
        .filter(|p| p.saved)
        .map(|p| p.account_id)
        .collect())
}

/// Sem as receitas e despesas lançadas numa conta guardada: elas não são entradas nem saídas do dinheiro do dia a
/// dia. Transferências ficam (não entram nas entradas e saídas; o saldo de cada lado é da conta dele).
pub(crate) fn outside_saved(txs: &[Transaction], saved: &[i64]) -> Vec<Transaction> {
    txs.iter()
        .filter(|t| {
            t.kind == TxKind::Transferencia || !t.account_id.is_some_and(|a| saved.contains(&a))
        })
        .cloned()
        .collect()
}

/// As entradas e saídas de um mês (as mesmas de "Entradas e saídas" do Início: pagas, sem transferências; o estorno
/// no cartão abate as saídas).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthFlow {
    pub month: String,
    pub income_cents: i64,
    pub expense_cents: i64,
}

/// As entradas e saídas de `count` meses (1 a 24) até o mês `end`, do mais antigo para o mais recente. Lê os
/// lançamentos uma vez.
pub fn month_flows(db: &Db, end: &str, count: i64) -> Res<Vec<MonthFlow>> {
    let txs = outside_saved(&all_transactions(db)?, &saved_accounts(db)?);
    let mut out = Vec::new();
    for back in (0..count).rev() {
        let first = crate::shared::dates::add_months(&format!("{end}-01"), -back);
        let last = add_days(&crate::shared::dates::add_months(&first, 1), -1);
        let (income_cents, expense_cents) = period_summary(
            &txs,
            &Range {
                from: &first,
                to: &last,
            },
        );
        out.push(MonthFlow {
            month: first[..7].to_string(),
            income_cents,
            expense_cents,
        });
    }
    Ok(out)
}

/// Uma compra parcelada no cartão que ainda não terminou (ainda tem parcela com data depois de hoje).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallmentPlan {
    pub group: i64,
    pub card_id: i64,
    /// A primeira parcela que ainda existe (para abrir o lançamento).
    pub first_id: i64,
    pub description: String,
    pub category_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub person_id: Option<i64>,
    pub count: i64,
    /// A parcela de hoje: a última com data até hoje (0 se a primeira ainda não chegou).
    pub current: i64,
    /// O valor de cada parcela (o da última: os centavos que sobram ficam na primeira).
    pub installment_cents: i64,
    /// O que falta: as parcelas com data depois de hoje.
    pub remaining_cents: i64,
    /// Quantas parcelas faltam.
    pub remaining_count: i64,
    /// A data da última parcela e o vencimento da fatura dela (`AAAA-MM-DD`).
    pub last_date: String,
    pub last_due_date: String,
}

/// As compras parceladas ainda em andamento, das que terminam antes para as que terminam depois. Uma consulta.
pub fn installments_in_progress(db: &Db, today: &str) -> Res<Vec<InstallmentPlan>> {
    let mut st = db.conn().prepare(
        "SELECT t.installment_group, t.installment_number, t.installment_count, t.amount_cents, t.date, t.card_id,
           t.id, t.description, t.category_id, i.due_date,
           (SELECT tp.person_id FROM transaction_people tp WHERE tp.transaction_id = t.id)
         FROM transactions t JOIN invoices i ON i.id = t.invoice_id
         WHERE t.installment_group IS NOT NULL AND t.card_id IS NOT NULL
         ORDER BY t.installment_group, t.installment_number",
    )?;
    type Row = (
        i64,
        i64,
        i64,
        i64,
        String,
        i64,
        i64,
        String,
        Option<i64>,
        String,
        Option<i64>,
    );
    let rows = st.query_map([], |r| {
        Ok::<Row, rusqlite::Error>((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
            r.get(6)?,
            r.get(7)?,
            r.get(8)?,
            r.get(9)?,
            r.get(10)?,
        ))
    })?;
    let mut out: Vec<InstallmentPlan> = Vec::new();
    for row in rows {
        let (group, number, count, cents, date, card_id, id, description, category_id, due, person) =
            row?;
        let later = date.as_str() > today;
        match out.last_mut().filter(|p| p.group == group) {
            Some(p) => {
                if !later {
                    p.current = p.current.max(number);
                } else {
                    p.remaining_cents += cents;
                    p.remaining_count += 1;
                }
                p.installment_cents = cents;
                p.last_date = date;
                p.last_due_date = due;
            }
            None => out.push(InstallmentPlan {
                group,
                card_id,
                first_id: id,
                description,
                category_id,
                person_id: person,
                count,
                current: if later { 0 } else { number },
                installment_cents: cents,
                remaining_cents: if later { cents } else { 0 },
                remaining_count: i64::from(later),
                last_date: date,
                last_due_date: due,
            }),
        }
    }
    out.retain(|p| p.remaining_count > 0);
    out.sort_by(|a, b| {
        a.last_due_date
            .cmp(&b.last_due_date)
            .then(a.group.cmp(&b.group))
    });
    Ok(out)
}
