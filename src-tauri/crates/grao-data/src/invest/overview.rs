//! A visão geral das caixinhas, o detalhe de uma e a curva (principal que resta e posição bruta).

use super::moves::{event_view, EventView};
use super::plan::{self, Occurrence, Plan};
use super::position::{born, lot_accrual, manual_value_over, position, Position, World};
use super::rates::{self, RatesStatus};
use super::refuse;
use super::store::{EventKind, Mode, ProfileState, Snapshot};
use crate::core::balances::account_balance;
use crate::core::di::{accrue_each, final_factor, grow, ACC_ONE};
use crate::db::connection::Db;
use crate::repo::goals::in_reserve;
use crate::repo::settings::get_ui_setting;
use crate::repo::Res;
use crate::shared::dates::{add_days, add_months, day_number};
use crate::shared::types::{Transaction, TxKind, TxStatus};
use crate::views::month_flows;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};

/// Pontos da curva, sem contar os dias com movimento.
const POINTS: i64 = 90;
/// Movimentos por página no detalhe.
pub const EVENTS_PAGE: usize = 50;

/// Uma conta guardada que não é caixinha (pode virar uma).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loose {
    pub account_id: i64,
    pub name: String,
    pub balance_cents: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub principal_cents: i64,
    /// O bruto, com os resgates a caminho.
    pub gross_cents: i64,
    /// O líquido das que têm estimativa.
    pub net_cents: i64,
    /// O bruto das que não têm (fora de `net_cents`).
    pub without_net_cents: i64,
    pub without_net_count: i64,
    pub available_cents: i64,
    pub blocked_cents: i64,
    pub in_transit_cents: i64,
    pub in_transit_on: Option<String>,
    pub month_yield_cents: i64,
    /// Há caixinha com resgate a conciliar, taxa atrasada ou lacuna: o total não está completo.
    pub incomplete: bool,
}

/// A reserva de emergência em meses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReserveView {
    /// O que dá para usar hoje, das contas marcadas.
    pub accessible_cents: i64,
    /// Contas da reserva sem líquido estimado (fora da soma).
    pub unknown_count: i64,
    pub monthly_cents: Option<i64>,
    /// `informado`, `media` (dos três meses inteiros anteriores) ou nada.
    pub monthly_source: Option<&'static str>,
    /// Décimos de mês (25 = 2,5 meses), para baixo.
    pub tenths: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub date: String,
    pub positions: Vec<Position>,
    pub closed: Vec<Position>,
    pub loose: Vec<Loose>,
    pub totals: Totals,
    pub reserve: ReserveView,
    pub rates: RatesStatus,
    pub plans: Vec<Plan>,
}

fn totals(list: &[Position]) -> Totals {
    let mut t = Totals::default();
    for p in list {
        t.principal_cents += p.principal_cents.unwrap_or(p.book_cents);
        t.gross_cents += p.gross_cents + p.in_transit_cents;
        match p.net_cents {
            Some(n) => t.net_cents += n,
            None => {
                t.without_net_cents += p.gross_cents;
                t.without_net_count += 1;
            }
        }
        t.available_cents += p.available_cents.unwrap_or(0);
        t.blocked_cents += p.blocked_cents;
        t.in_transit_cents += p.in_transit_cents;
        t.in_transit_on = [t.in_transit_on.take(), p.in_transit_on.clone()]
            .into_iter()
            .flatten()
            .min();
        t.month_yield_cents += p.month_yield_cents;
        t.incomplete |= p.to_reconcile || matches!(p.status, "atrasada" | "lacuna" | "sem-taxa");
    }
    t
}

fn reserve(db: &Db, w: &World, list: &[Position]) -> Res<ReserveView> {
    let mut accessible = 0;
    let mut unknown = 0;
    for a in w
        .accounts
        .iter()
        .filter(|a| !a.archived && in_reserve(a.kind, w.plan(a.id).and_then(|p| p.reserve)))
    {
        match list.iter().find(|p| p.profile.account_id == a.id) {
            Some(p) => match p.available_cents {
                Some(c) => accessible += c,
                None => unknown += 1,
            },
            None => accessible += w.ledger(a.id, &w.today).max(0),
        }
    }
    let informed = get_ui_setting(db, "gastoEssencial")?
        .and_then(|t| t.parse::<i64>().ok())
        .filter(|c| *c > 0);
    let average = || -> Res<Option<i64>> {
        let last = add_months(&format!("{}-01", &w.today[..7]), -1);
        let spent: Vec<i64> = month_flows(db, &last[..7], 3)?
            .iter()
            .map(|m| m.expense_cents.max(0))
            .collect();
        // Um mês sem nenhum gasto não é um mês de verdade: sem os três, a pessoa informa.
        Ok(spent
            .iter()
            .all(|c| *c > 0)
            .then(|| spent.iter().sum::<i64>() / 3))
    };
    let (monthly, source) = match informed {
        Some(c) => (Some(c), Some("informado")),
        None => match average()? {
            Some(c) => (Some(c), Some("media")),
            None => (None, None),
        },
    };
    Ok(ReserveView {
        accessible_cents: accessible,
        unknown_count: unknown,
        monthly_cents: monthly,
        monthly_source: source,
        tenths: monthly
            .filter(|m| *m > 0)
            .map(|m| accessible.max(0).saturating_mul(10) / m),
    })
}

pub fn overview(db: &Db, today: &str) -> Res<Overview> {
    let w = World::load(db, today)?;
    let mut open = Vec::new();
    let mut closed = Vec::new();
    for p in &w.book.profiles {
        let v = position(&w, p)?;
        if p.state == ProfileState::Encerrada || v.archived {
            closed.push(v);
        } else {
            open.push(v);
        }
    }
    let loose = w
        .accounts
        .iter()
        .filter(|a| !a.archived && w.book.profile(a.id).is_err())
        .filter(|a| {
            w.is_saved(a.id)
                || matches!(
                    a.kind,
                    crate::shared::types::AccountType::Poupanca
                        | crate::shared::types::AccountType::Investimento
                )
        })
        .map(|a| Loose {
            account_id: a.id,
            name: a.name.clone(),
            balance_cents: w.ledger(a.id, today),
        })
        .collect();
    Ok(Overview {
        date: today.to_string(),
        totals: totals(&open),
        reserve: reserve(db, &w, &open)?,
        rates: rates::status(db, today)?,
        plans: plan::list(db)?,
        positions: open,
        closed,
        loose,
    })
}

/// O dinheiro guardado pelo valor de hoje (ver `Dashboard::saved_estimated_cents`); `None` sem nenhuma caixinha.
pub fn saved_estimated(db: &Db, today: &str) -> Res<Option<i64>> {
    let any: bool = db.conn().query_row(
        "SELECT EXISTS (SELECT 1 FROM investment_profiles)",
        [],
        |r| r.get(0),
    )?;
    if !any {
        return Ok(None);
    }
    let w = World::load(db, today)?;
    let mut sum = 0;
    for a in w
        .accounts
        .iter()
        .filter(|a| !a.archived && w.is_saved(a.id))
    {
        sum += match w.book.profile(a.id) {
            Ok(p) => {
                let v = position(&w, p)?;
                v.gross_cents + v.in_transit_cents
            }
            Err(_) => w.ledger(a.id, today),
        };
    }
    Ok(Some(sum))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub position: Position,
    /// Do mais recente para o mais antigo.
    pub events: Vec<EventView>,
    pub events_total: usize,
    pub checks: Vec<Snapshot>,
    pub plan: Option<Plan>,
    /// Os próximos 12 meses do plano, com o de hoje.
    pub schedule: Vec<Occurrence>,
    /// Transferências para a caixinha sem aporte ligado.
    pub unlinked: Vec<Transaction>,
}

pub fn detail(db: &Db, account_id: i64, page: usize, today: &str) -> Res<Detail> {
    let w = World::load(db, today)?;
    let p = w.book.profile(account_id)?;
    let events: Vec<_> = w
        .book
        .events_of(account_id)
        .rev()
        .map(|e| event_view(&w.book, e))
        .collect();
    let plan = plan::find(db, account_id)?;
    Ok(Detail {
        position: position(&w, p)?,
        events_total: events.len(),
        events: events
            .into_iter()
            .skip(page.saturating_mul(EVENTS_PAGE))
            .take(EVENTS_PAGE)
            .collect(),
        checks: w
            .book
            .snapshots
            .iter()
            .rev()
            .filter(|s| s.account_id == account_id)
            .cloned()
            .collect(),
        schedule: plan
            .as_ref()
            .map_or_else(Vec::new, |x| plan::schedule(&w, x, &today[..7], 12)),
        plan,
        unlinked: w
            .txs
            .iter()
            .filter(|t| {
                t.kind == TxKind::Transferencia
                    && t.dest_account_id == Some(account_id)
                    && !w.book.postings.contains_key(&t.id)
                    && (t.status == TxStatus::Pendente || t.id > p.cut_tx_id)
            })
            .take(20)
            .cloned()
            .collect(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Range {
    #[serde(rename = "30d")]
    Month,
    #[serde(rename = "6m")]
    Half,
    #[serde(rename = "1a")]
    Year,
    #[serde(rename = "tudo")]
    All,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub date: String,
    pub principal_cents: i64,
    pub gross_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Flow {
    pub date: String,
    pub account_id: i64,
    pub kind: EventKind,
    pub amount_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Curve {
    pub points: Vec<Point>,
    pub flows: Vec<Flow>,
    /// Faltou taxa: o fim da curva repete o último valor calculado.
    pub partial: bool,
}

/// A curva de uma caixinha (ou de todas as ativas). O principal sem custo conhecido usa o valor de partida.
pub fn curve(db: &Db, account_id: Option<i64>, range: Range, today: &str) -> Res<Curve> {
    let w = World::load(db, today)?;
    let chosen: Vec<_> = match account_id {
        Some(id) => vec![w.book.profile(id)?],
        None => w
            .book
            .profiles
            .iter()
            .filter(|p| p.state == ProfileState::Ativa)
            .collect(),
    };
    let mine = |id: i64| chosen.iter().any(|p| p.account_id == id);
    let oldest = chosen
        .iter()
        .map(|p| p.cut_date.clone())
        .min()
        .unwrap_or_else(|| today.to_string());
    let wanted = match range {
        Range::Month => add_days(today, -30),
        Range::Half => add_months(today, -6),
        Range::Year => add_months(today, -12),
        Range::All => oldest.clone(),
    };
    let from = wanted.max(oldest);
    if from.as_str() > today {
        return Err(refuse(
            "data",
            "Confira a data de hoje no computador: a caixinha foi criada depois dela.",
        ));
    }
    let flows: Vec<Flow> = w
        .book
        .events
        .values()
        .filter(|e| e.live() && mine(e.account_id) && e.kind != EventKind::Abertura)
        .filter(|e| e.requested_on >= from && e.requested_on.as_str() <= today)
        .map(|e| Flow {
            date: e.requested_on.clone(),
            account_id: e.account_id,
            kind: e.kind,
            amount_cents: e.amount_cents,
        })
        .collect();
    let span = day_number(today) - day_number(&from);
    let step = (span / POINTS).max(1);
    let mut dates: BTreeSet<String> = (0..=span / step)
        .map(|k| add_days(&from, k * step))
        .collect();
    dates.insert(today.to_string());
    dates.extend(flows.iter().map(|f| f.date.clone()));
    let mut sums: Vec<(String, i64, i64)> = dates.into_iter().map(|d| (d, 0, 0)).collect();
    // A posição de cada data da curva, pelo número do dia.
    let marks: HashMap<i64, usize> = sums
        .iter()
        .enumerate()
        .map(|(k, s)| (day_number(&s.0), k))
        .collect();
    let mut partial = false;
    for p in &chosen {
        let account = w.account(p.account_id)?;
        if p.mode == Mode::Manual {
            let own: Vec<Transaction> = w
                .txs
                .iter()
                .filter(|t| {
                    t.account_id == Some(account.id) || t.dest_account_id == Some(account.id)
                })
                .cloned()
                .collect();
            for (d, principal, gross) in &mut sums {
                *principal += account_balance(account, &own, d);
                *gross += manual_value_over(&w.book, account, &own, d);
            }
            continue;
        }
        for l in w.book.lots_of(p.account_id) {
            let since = born(&w.book, l);
            // O acumulador em cada data da curva, numa passada só pelas taxas.
            let mut at: Vec<Option<i128>> = vec![None; sums.len()];
            let end = l
                .maturity
                .as_deref()
                .filter(|m| *m < today)
                .unwrap_or(today);
            let done = accrue_each(&w.market.series, &l.terms, &l.yield_start, end, |n, acc| {
                if let Some(k) = marks.get(&n) {
                    at[*k] = Some(acc);
                }
            });
            partial |= lot_accrual(&w.market.series, l, today).partial;
            let start = l.yield_start.as_str();
            for ((d, principal, gross), known) in sums.iter_mut().zip(&at) {
                if d.as_str() < since {
                    continue;
                }
                let acc = if d.as_str() <= start {
                    ACC_ONE
                } else {
                    known.unwrap_or(done.acc)
                };
                let open = w.book.open(l, Some(d));
                *principal += open.cost_cents.unwrap_or(open.base_cents);
                *gross += grow(open.base_cents, final_factor(acc));
            }
        }
    }
    Ok(Curve {
        points: sums
            .into_iter()
            .map(|(date, principal_cents, gross_cents)| Point {
                date,
                principal_cents,
                gross_cents,
            })
            .collect(),
        flows,
        partial,
    })
}
