//! "Meu mês": as contas do mês, o que vai para a caixinha e o livre para gastar.
//!
//! livre hoje = dinheiro das contas do dia a dia − compromissos em aberto até o horizonte − aportes ainda planejados −
//! margem. Não entram salário futuro, limite do cartão, dinheiro guardado nem resgate a caminho. Pagar uma conta ou
//! fazer um aporte tira o mesmo valor dos dois lados: o livre não muda.
//!
//! As regras do que está em aberto são as de `month_figures` (o "a pagar" do painel): um teste compara os dois.

use super::goal::{self, GoalInput};
use super::link::{dry, valid_cents};
use super::plan::{self, is_contribution, MonthInput, Occurrence, Plan};
use super::position::World;
use super::refuse;
use crate::core::cards::is_due;
use crate::core::installments::split_installments;
use crate::core::summary::{forecast, pending_shown, taken_occurrences};
use crate::db::connection::Db;
use crate::repo::cards::list_cards;
use crate::repo::recurrences::list_recurrences;
use crate::repo::settings::get_ui_setting;
use crate::repo::Res;
use crate::shared::api::AgendaItem;
use crate::shared::dates::{add_days, add_months, period_range, PeriodKind};
use crate::shared::money::MAX_CENTS;
use crate::shared::types::{InvoiceState, InvoiceView, RecurrenceView, TxKind, TxStatus};
use crate::views::card_invoices;
use serde::{Deserialize, Serialize};

/// Até quando reservar dinheiro.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Horizon {
    /// O fim do mês (padrão).
    Mes,
    /// A véspera da próxima entrada prevista; sem nenhuma, o fim do mês.
    ProximaRenda,
}

/// Uma conta do mês.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bill {
    pub date: String,
    pub description: String,
    pub amount_cents: i64,
    pub paid: bool,
    pub overdue: bool,
    /// `lancamento`, `prevista` ou `fatura`.
    pub kind: &'static str,
    pub transaction_id: Option<i64>,
    pub recurrence_id: Option<i64>,
    pub invoice_id: Option<i64>,
    pub card_id: Option<i64>,
}

/// O saldo de uma conta do dia a dia.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CashAccount {
    pub account_id: i64,
    pub name: String,
    pub balance_cents: i64,
}

/// O aporte do mês de uma caixinha.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contribution {
    #[serde(flatten)]
    pub occurrence: Occurrence,
    pub name: String,
    pub source_account_id: Option<i64>,
    pub goal_cents: Option<i64>,
    pub saved_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthSummary {
    pub month: String,
    pub horizon: Horizon,
    /// O último dia que entra na conta do livre.
    pub until: String,
    pub cash_settled_cents: i64,
    pub cash: Vec<CashAccount>,
    /// As contas do mês inteiro: pagas e em aberto.
    pub bills_total_cents: i64,
    pub bills_paid_cents: i64,
    /// Em aberto até `until` (vencidas inclusive).
    pub bills_pending_cents: i64,
    pub bills: Vec<Bill>,
    pub planned_contribution_cents: i64,
    pub confirmed_contribution_cents: i64,
    pub remaining_contribution_cents: i64,
    pub contributions: Vec<Contribution>,
    pub margin_cents: i64,
    /// Negativo: faltam.
    pub free_today_cents: i64,
    /// Entradas que ainda devem chegar até o fim do mês (hipótese; não contam no livre).
    pub expected_income_cents: i64,
    /// O livre no fim do mês, se essas entradas chegarem.
    pub month_end_cents: i64,
    pub next_income_on: Option<String>,
    /// Já comprometido no mês seguinte (fora do livre).
    pub next_month_bills_cents: i64,
    /// Resgates que ainda não caíram (fora do livre).
    pub in_transit_cents: i64,
    /// `sem-plano`, `pendente`, `parcial` ou `feito`.
    pub status: &'static str,
}

struct Reader<'a> {
    w: &'a World,
    hidden: Vec<i64>,
    recurrences: Vec<RecurrenceView>,
    invoices: Vec<(InvoiceView, String)>,
}

impl<'a> Reader<'a> {
    fn load(db: &Db, w: &'a World) -> Res<Reader<'a>> {
        let mut invoices = Vec::new();
        for c in list_cards(db)?.iter().filter(|c| !c.archived) {
            for v in card_invoices(db, c, &w.today)? {
                invoices.push((v, c.name.clone()));
            }
        }
        let hidden: Vec<i64> = w
            .accounts
            .iter()
            .filter(|a| a.archived || w.is_saved(a.id))
            .map(|a| a.id)
            .collect();
        Ok(Reader {
            recurrences: list_recurrences(db, &w.today)?
                .into_iter()
                .filter(|r| !r.recurrence.account_id.is_some_and(|a| hidden.contains(&a)))
                .collect(),
            hidden,
            w,
            invoices,
        })
    }

    /// O que ainda sai (ou, com `income`, ainda entra) das contas do dia a dia até `until`; o que tem data antes de
    /// `from` só entra se `overdue`.
    fn open(&self, kind: TxKind, from: &str, until: &str, overdue: bool) -> Vec<Bill> {
        let today = self.w.today.as_str();
        let mut out: Vec<Bill> = Vec::new();
        for t in &self.w.txs {
            let ahead = t.status == TxStatus::Pago
                && t.date.as_str() > today
                && t.card_id.is_none()
                && !t.account_id.is_some_and(|a| self.hidden.contains(&a));
            if t.kind != kind
                || t.date.as_str() > until
                || (t.date.as_str() < from && !overdue)
                || !(ahead || pending_shown(t, &self.hidden))
            {
                continue;
            }
            out.push(Bill {
                date: t.date.clone(),
                description: t.description.clone(),
                amount_cents: t.amount_cents,
                paid: false,
                overdue: t.date.as_str() < today,
                kind: "lancamento",
                transaction_id: Some(t.id),
                recurrence_id: t.recurrence.as_ref().map(|r| r.id),
                invoice_id: None,
                card_id: None,
            });
        }
        let start = add_days(today, 1).max(from.to_string());
        for i in forecast(
            &self.recurrences,
            &taken_occurrences(&self.w.txs),
            &start,
            until,
        ) {
            if let AgendaItem::Previsto {
                date,
                recurrence_id,
                kind: k,
                description,
                amount_cents,
                card_id: None,
                ..
            } = i
            {
                if k == kind {
                    out.push(Bill {
                        date,
                        description,
                        amount_cents,
                        paid: false,
                        overdue: false,
                        kind: "prevista",
                        transaction_id: None,
                        recurrence_id: Some(recurrence_id),
                        invoice_id: None,
                        card_id: None,
                    });
                }
            }
        }
        if kind == TxKind::Despesa {
            for (v, card) in &self.invoices {
                let due = v.invoice.due_date.as_str();
                let cents = if is_due(v) {
                    v.due_cents
                } else {
                    (v.due_cents + v.later_purchases_cents - v.unallocated_cents).max(0)
                };
                let counts = if is_due(v) {
                    due <= until && (due >= from || overdue)
                } else {
                    v.state == InvoiceState::Aberta && due >= from && due <= until
                };
                if counts && cents > 0 {
                    out.push(Bill {
                        date: due.to_string(),
                        description: format!("Fatura {card}"),
                        amount_cents: cents,
                        paid: false,
                        overdue: due < today,
                        kind: "fatura",
                        transaction_id: None,
                        recurrence_id: None,
                        invoice_id: Some(v.invoice.id),
                        card_id: Some(v.invoice.card_id),
                    });
                }
            }
        }
        out.sort_by(|a, b| a.date.cmp(&b.date));
        out
    }

    /// As contas já pagas no mês: contas fixas e pagamentos de fatura.
    fn paid(&self, from: &str) -> Vec<Bill> {
        let mut out: Vec<Bill> = self
            .w
            .txs
            .iter()
            .filter(|t| {
                t.status == TxStatus::Pago
                    && t.date.as_str() >= from
                    && t.date.as_str() <= self.w.today.as_str()
                    && t.account_id.is_some_and(|a| !self.hidden.contains(&a))
                    && (t.dest_card_id.is_some()
                        || (t.kind == TxKind::Despesa && t.recurrence.is_some()))
            })
            .map(|t| Bill {
                date: t.date.clone(),
                description: match t.dest_card_id {
                    Some(c) => format!(
                        "Fatura {}",
                        self.invoices
                            .iter()
                            .find(|(v, _)| v.invoice.card_id == c)
                            .map_or("do cartão", |(_, n)| n)
                    ),
                    None => t.description.clone(),
                },
                amount_cents: t.amount_cents,
                paid: true,
                overdue: false,
                kind: if t.dest_card_id.is_some() {
                    "fatura"
                } else {
                    "lancamento"
                },
                transaction_id: Some(t.id),
                recurrence_id: t.recurrence.as_ref().map(|r| r.id),
                invoice_id: t.invoice_id,
                card_id: t.dest_card_id,
            })
            .collect();
        out.sort_by(|a, b| a.date.cmp(&b.date));
        out
    }

    /// Transferências já marcadas (pendentes ou previstas) de uma conta do dia a dia para a guardada `id`, no mês
    /// `month` e até `until`.
    fn marked(&self, id: i64, month: &str, until: &str) -> i64 {
        let pending: i64 = self
            .w
            .txs
            .iter()
            .filter(|t| {
                is_contribution(self.w, t, id)
                    && t.date.starts_with(month)
                    && t.date.as_str() <= until
                    && (t.status == TxStatus::Pendente || t.date.as_str() > self.w.today.as_str())
            })
            .map(|t| t.amount_cents)
            .sum();
        let start = add_days(&self.w.today, 1);
        let next: i64 = forecast(
            &self.recurrences,
            &taken_occurrences(&self.w.txs),
            &start,
            until,
        )
        .iter()
        .filter_map(|i| match i {
            AgendaItem::Previsto {
                date,
                kind: TxKind::Transferencia,
                dest_account_id: Some(d),
                amount_cents,
                ..
            } if *d == id && date.starts_with(month) => Some(*amount_cents),
            _ => None,
        })
        .sum();
        pending + next
    }
}

fn setting_cents(db: &Db, key: &str) -> Res<i64> {
    Ok(get_ui_setting(db, key)?
        .and_then(|t| t.parse::<i64>().ok())
        .filter(|c| (0..=MAX_CENTS).contains(c))
        .unwrap_or(0))
}

/// O horizonte guardado nas preferências.
pub fn saved_horizon(db: &Db) -> Res<Horizon> {
    Ok(match get_ui_setting(db, "horizonteLivre")?.as_deref() {
        Some("proxima-renda") => Horizon::ProximaRenda,
        _ => Horizon::Mes,
    })
}

pub fn summary(db: &Db, horizon: Option<Horizon>, today: &str) -> Res<MonthSummary> {
    let w = World::load(db, today)?;
    let horizon = match horizon {
        Some(h) => h,
        None => saved_horizon(db)?,
    };
    summary_in(db, &w, &plan::list(db)?, horizon)
}

pub fn summary_in(db: &Db, w: &World, plans: &[Plan], horizon: Horizon) -> Res<MonthSummary> {
    let today = w.today.as_str();
    let r = Reader::load(db, w)?;
    let (from, month_end) = period_range(PeriodKind::Mes, today);
    let month = today[..7].to_string();
    let next_from = add_days(&month_end, 1);
    let next_end = period_range(PeriodKind::Mes, &next_from).1;
    // Procura até dois meses à frente; atrasada não é "próxima".
    let search = period_range(PeriodKind::Mes, &add_months(&from, 2)).1;
    let next_income_on = r
        .open(TxKind::Receita, &add_days(today, 1), &search, false)
        .first()
        .map(|b| b.date.clone());
    let until = match (horizon, &next_income_on) {
        (Horizon::ProximaRenda, Some(d)) => add_days(d, -1),
        _ => month_end.clone(),
    };
    let cash: Vec<CashAccount> = w
        .accounts
        .iter()
        .filter(|a| !r.hidden.contains(&a.id))
        .map(|a| CashAccount {
            account_id: a.id,
            name: a.name.clone(),
            balance_cents: w.ledger(a.id, today),
        })
        .collect();
    let cash_settled: i64 = cash.iter().map(|c| c.balance_cents).sum();
    let sum = |b: &[Bill]| -> i64 { b.iter().map(|x| x.amount_cents).sum() };
    let month_open = r.open(TxKind::Despesa, &from, &month_end, true);
    let pending = if until == month_end {
        sum(&month_open)
    } else {
        sum(&r.open(TxKind::Despesa, &from, &until, true))
    };
    let paid = r.paid(&from);

    let mut contributions = Vec::new();
    let mut planned = 0;
    let mut confirmed = 0;
    let mut remaining = 0;
    let mut reserved = 0;
    for a in w
        .accounts
        .iter()
        .filter(|a| !a.archived && w.is_saved(a.id))
    {
        let plan = plans.iter().find(|p| p.account_id == a.id);
        // O que falta de um mês até `end`: o do plano ou o que já está marcado para sair, o maior (nunca os dois).
        let by_plan = |m: &str, end: &str| -> i64 {
            plan.map_or(0, |p| {
                let o = plan::occurrence(w, p, m);
                if o.date.as_str() <= end || o.date.as_str() <= today {
                    o.remaining_cents
                } else {
                    0
                }
            })
        };
        let left = |m: &str, end: &str| by_plan(m, end).max(r.marked(a.id, m, end));
        let this_month = left(&month, &month_end);
        let done = plan::confirmed(w, a.id, &month);
        remaining += this_month;
        confirmed += done;
        reserved += if until == month_end {
            this_month
        } else if until > month_end {
            this_month + left(&next_from[..7], &until)
        } else {
            left(&month, &until)
        };
        let target = if this_month > by_plan(&month, &month_end) {
            done + this_month
        } else {
            plan.map_or(0, |p| p.target(&month))
        };
        planned += target;
        if target > 0 || plan.is_some() {
            let mut occurrence = plan.map_or_else(
                || Occurrence {
                    account_id: a.id,
                    month: month.clone(),
                    date: month_end.clone(),
                    target_cents: target,
                    confirmed_cents: done,
                    remaining_cents: this_month,
                    state: if this_month == 0 {
                        "feito"
                    } else if done > 0 {
                        "parcial"
                    } else {
                        "pendente"
                    },
                },
                |p| plan::occurrence(w, p, &month),
            );
            occurrence.target_cents = target;
            occurrence.remaining_cents = this_month;
            contributions.push(Contribution {
                occurrence,
                name: a.name.clone(),
                source_account_id: plan.and_then(|p| p.source_account_id),
                goal_cents: w.plan(a.id).and_then(|p| p.goal_cents),
                saved_cents: match w.book.profile(a.id) {
                    Ok(p) => super::position::value_at(w, p, today),
                    Err(_) => w.ledger(a.id, today),
                },
            });
        }
    }
    let margin = setting_cents(db, "margemProtegida")?;
    let expected = sum(&r.open(TxKind::Receita, &from, &month_end, true));
    let mut bills = paid;
    let bills_paid = sum(&bills);
    let month_pending = sum(&month_open);
    bills.extend(month_open);
    Ok(MonthSummary {
        month,
        horizon,
        until,
        cash_settled_cents: cash_settled,
        cash,
        bills_total_cents: bills_paid + month_pending,
        bills_paid_cents: bills_paid,
        bills_pending_cents: pending,
        bills,
        status: if planned == 0 {
            "sem-plano"
        } else if remaining == 0 {
            "feito"
        } else if confirmed > 0 {
            "parcial"
        } else {
            "pendente"
        },
        planned_contribution_cents: planned,
        confirmed_contribution_cents: confirmed,
        remaining_contribution_cents: remaining,
        contributions,
        margin_cents: margin,
        free_today_cents: cash_settled - pending - reserved - margin,
        expected_income_cents: expected,
        month_end_cents: cash_settled - month_pending - remaining - margin + expected,
        next_income_on,
        next_month_bills_cents: sum(&r.open(TxKind::Despesa, &next_from, &next_end, false)),
        in_transit_cents: w
            .book
            .events
            .values()
            .filter(|e| e.state == super::store::EventState::Transito)
            .map(|e| e.amount_cents)
            .sum(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PurchaseInput {
    pub amount_cents: i64,
    /// Em quantos meses, a partir deste (1: à vista).
    #[serde(default = "one")]
    pub installments: i64,
    /// O primeiro mês que paga (num cartão, o do vencimento da fatura); ausente: este.
    #[serde(default)]
    pub first_month: Option<String>,
    /// Tirar do aporte planejado (só se a pessoa escolher).
    #[serde(default)]
    pub reduce_contribution: bool,
    /// A caixinha cujo aporte diminui (e cujo prazo da meta é refeito).
    #[serde(default)]
    pub account_id: Option<i64>,
}

fn one() -> i64 {
    1
}

/// A parte de um mês numa compra simulada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseMonth {
    pub month: String,
    pub amount_cents: i64,
    /// Quanto sai do aporte do mês.
    pub from_contribution_cents: i64,
    /// Quanto o livre do mês diminui.
    pub from_free_cents: i64,
    /// O aporte do mês da caixinha escolhida, depois da compra.
    pub contribution_cents: Option<i64>,
}

/// "E se eu comprar agora?". Nada é gravado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseSimulation {
    pub free_before_cents: i64,
    pub free_after_cents: i64,
    pub months: Vec<PurchaseMonth>,
    /// Quando a meta da caixinha é alcançada, sem contar rendimento, antes e depois.
    pub goal_before: Option<String>,
    pub goal_after: Option<String>,
}

pub fn simulate_purchase(db: &Db, i: &PurchaseInput, today: &str) -> Res<PurchaseSimulation> {
    valid_cents(i.amount_cents, "da compra")?;
    let parts = match i.installments {
        1 => Some(vec![i.amount_cents]),
        2..=24 => split_installments(i.amount_cents, i.installments),
        _ => None,
    }
    .ok_or_else(|| {
        refuse(
            "parcelas",
            "Escolha de 1 a 24 meses, com pelo menos 1 centavo em cada um.",
        )
    })?;
    if i.reduce_contribution && i.account_id.is_none() {
        return Err(refuse("conta", "Escolha de qual caixinha tirar."));
    }
    let w = World::load(db, today)?;
    let before = summary(db, None, today)?;
    let plan = match i.account_id {
        Some(id) => {
            w.account(id)?;
            plan::find(db, id)?
        }
        None => None,
    };
    let start = i.first_month.as_deref().unwrap_or(&today[..7]);
    if !crate::shared::validate::is_month_key(start) || start < &today[..7] {
        return Err(refuse("mes", "Confira o primeiro mês do pagamento."));
    }
    let first = format!("{start}-01");
    let months: Vec<PurchaseMonth> = parts
        .into_iter()
        .zip(0..)
        .map(|(amount, k)| {
            let month = add_months(&first, k)[..7].to_string();
            let left = plan
                .as_ref()
                .map(|p| plan::occurrence(&w, p, &month).remaining_cents);
            let cut = if i.reduce_contribution {
                amount.min(left.unwrap_or(0))
            } else {
                0
            };
            PurchaseMonth {
                month,
                amount_cents: amount,
                from_contribution_cents: cut,
                from_free_cents: amount - cut,
                contribution_cents: left.map(|l| l - cut),
            }
        })
        .collect();
    let arrival = || -> Res<Option<String>> {
        let has_goal = i
            .account_id
            .and_then(|id| w.plan(id))
            .is_some_and(|p| p.goal_cents.is_some());
        if !has_goal {
            return Ok(None);
        }
        let g = goal::simulate(
            db,
            &GoalInput {
                account_id: i.account_id,
                ..GoalInput::default()
            },
            today,
        )?;
        Ok(g.without_yield.date)
    };
    let goal_before = arrival()?;
    let goal_after = match (&plan, i.reduce_contribution) {
        (Some(p), true) => dry(db, || {
            for m in months.iter().filter(|m| m.from_contribution_cents > 0) {
                let amount = p.target(&m.month) - m.from_contribution_cents;
                plan::set_month(
                    db,
                    &MonthInput {
                        account_id: p.account_id,
                        month: m.month.clone(),
                        amount_cents: amount.max(0),
                        following: false,
                    },
                    today,
                )?;
            }
            arrival()
        })?,
        _ => goal_before.clone(),
    };
    Ok(PurchaseSimulation {
        free_before_cents: before.free_today_cents,
        free_after_cents: before.free_today_cents
            - months
                .iter()
                .filter(|m| today.starts_with(&m.month))
                .map(|m| m.from_free_cents)
                .sum::<i64>(),
        months,
        goal_before,
        goal_after,
    })
}
