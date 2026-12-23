//! "Quanto falta por mês?" e "Quando chego lá?". A primeira conta é sem rendimento nenhum; a segunda repete uma taxa
//! anual constante, como hipótese, e desconta o imposto estimado de cada aporte.

use super::month::{summary_in, Horizon};
use super::plan::{self, date_in, Policy};
use super::position::{position, World};
use super::refuse;
use super::store::Mode;
use crate::core::di::{daily_e8, final_factor, grow, parse_annual, step, Series, ACC_ONE};
use crate::core::tax::taxes;
use crate::db::connection::Db;
use crate::repo::{AppError, Res};
use crate::shared::dates::{add_months, day_number, is_tx_date};
use crate::shared::money::MAX_CENTS;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Até onde se projeta.
pub const HORIZON_MONTHS: i64 = 360;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GoalInput {
    /// A conta: dela vêm a meta, o saldo e o plano que não forem dados.
    #[serde(default)]
    pub account_id: Option<i64>,
    #[serde(default)]
    pub goal_cents: Option<i64>,
    #[serde(default)]
    pub goal_date: Option<String>,
    /// Um valor fixo por mês no lugar do plano.
    #[serde(default)]
    pub monthly_cents: Option<i64>,
    /// % ao ano, em texto ("13.65"); ausente: a última taxa do CDI guardada.
    #[serde(default)]
    pub annual_pct: Option<String>,
}

/// Um cenário.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Arrival {
    /// O dia do aporte em que a meta é alcançada; `None`: não chega em 30 anos.
    pub date: Option<String>,
    pub months: Option<i64>,
    /// Quanto se tem nesse dia (líquido estimado, no cenário com rendimento).
    pub amount_cents: Option<i64>,
    /// Quanto foi aportado até lá.
    pub contributed_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalSimulation {
    pub goal_cents: i64,
    pub goal_date: Option<String>,
    pub saved_cents: i64,
    /// `liquido` ou `principal` (sem líquido estimado).
    pub saved_basis: &'static str,
    pub left_cents: i64,
    pub reached: bool,
    /// A data da meta já passou.
    pub past_date: bool,
    /// Aportes que ainda cabem até a data da meta.
    pub contributions_left: Option<i64>,
    /// Quanto por aporte, sem contar rendimento.
    pub per_month_cents: Option<i64>,
    /// Quanto `per_month_cents` passa do livre de hoje.
    pub over_free_cents: Option<i64>,
    pub free_today_cents: i64,
    pub without_yield: Arrival,
    pub with_yield: Option<Arrival>,
    /// A taxa anual repetida na hipótese e o percentual dela que a caixinha paga.
    pub annual_pct: Option<String>,
    pub cdi_bp: Option<i64>,
    /// Uma data possível, quando a da meta passou ou não dá.
    pub suggested_date: Option<String>,
    pub horizon_months: i64,
}

struct Pot {
    base: i64,
    cost: i64,
    /// Idade fiscal: conta deste dia.
    since: i64,
    /// Quando começou a render na projeção.
    from: i64,
}

pub fn simulate(db: &Db, i: &GoalInput, today: &str) -> Res<GoalSimulation> {
    let w = World::load(db, today)?;
    let plans = plan::list(db)?;
    let plan = i
        .account_id
        .and_then(|id| plans.iter().find(|p| p.account_id == id));
    let settings = i.account_id.and_then(|id| w.plan(id));
    if let Some(id) = i.account_id {
        w.account(id)?;
    }
    let goal = i
        .goal_cents
        .or(settings.and_then(|p| p.goal_cents))
        .filter(|g| (1..=MAX_CENTS).contains(g))
        .ok_or_else(|| refuse("meta", "Informe uma meta maior que zero."))?;
    let goal_date = i
        .goal_date
        .clone()
        .or_else(|| settings.and_then(|p| p.goal_date.clone()));
    if goal_date.as_deref().is_some_and(|d| !is_tx_date(d)) {
        return Err(refuse("data", "Confira a data da meta."));
    }
    if i.monthly_cents
        .is_some_and(|c| !(0..=MAX_CENTS).contains(&c))
    {
        return Err(refuse("valor", "Confira o valor por mês."));
    }
    let profile = i.account_id.and_then(|id| w.book.profile(id).ok());
    let now = profile.map(|p| position(&w, p)).transpose()?;
    let (saved, basis) = match (&now, i.account_id) {
        (Some(p), _) => match (p.net_cents, p.principal_cents) {
            (Some(n), _) => (n, "liquido"),
            (None, Some(c)) => (c, "principal"),
            (None, None) => (p.book_cents, "principal"),
        },
        (None, Some(id)) => (w.ledger(id, today), "liquido"),
        (None, None) => (0, "liquido"),
    };
    let saved = saved.max(0);
    let left = (goal - saved).max(0);

    // Os aportes: o plano, ou o valor fixo, no dia do plano (sem plano, no dia de hoje), a partir de hoje.
    let day = plan.map_or_else(|| today[8..10].parse().unwrap_or(1), |p| p.day);
    let policy = plan.map_or(Policy::Mesmo, |p| p.policy);
    let first = format!("{}-01", &today[..7]);
    let flows: Vec<(String, i64)> = (0..=HORIZON_MONTHS)
        .map(|k| add_months(&first, k)[..7].to_string())
        .map(|m| {
            let amount = match (i.monthly_cents, plan) {
                (Some(c), _) => c,
                (None, Some(p)) => plan::occurrence(&w, p, &m).remaining_cents,
                (None, None) => 0,
            };
            (date_in(&m, day, policy), amount)
        })
        // Um aporte atrasado deste mês ainda pode ser feito hoje.
        .map(|(d, a)| (d.max(today.to_string()), a))
        .skip(usize::from(
            i.monthly_cents.is_some() && date_in(&today[..7], day, policy).as_str() < today,
        ))
        .collect();

    let past = goal_date.as_deref().is_some_and(|d| d < today);
    let slots = goal_date
        .as_deref()
        .filter(|_| !past)
        .map(|g| flows.iter().filter(|(d, _)| d.as_str() <= g).count() as i64);
    let per_month = match slots {
        _ if left == 0 => Some(0),
        Some(n) if n > 0 => Some((left + n - 1) / n),
        Some(_) => Some(left),
        None => None,
    };
    let free = summary_in(db, &w, &plans, Horizon::Mes)?;
    // O que já está separado para esta caixinha no mês também pode ser usado para ela.
    let own = free
        .contributions
        .iter()
        .find(|c| Some(c.occurrence.account_id) == i.account_id)
        .map_or(0, |c| c.occurrence.remaining_cents);
    let spare = free.free_today_cents + own;

    let plain = arrive(goal, saved, &flows, |_, total| total);
    let annual = match &i.annual_pct {
        Some(t) => Some((
            t.clone(),
            parse_annual(t).ok_or_else(|| {
                refuse("taxa", "Confira a taxa ao ano, em % (por exemplo, 13.65).")
            })?,
        )),
        None => super::rates::status(db, today)?
            .last_rate_pct
            .and_then(|t| parse_annual(&t).map(|v| (t, v))),
    };
    let bp = match (profile, &i.annual_pct) {
        (Some(p), None) if p.mode == Mode::Cdi => p.cdi_bp.unwrap_or(10_000),
        _ => 10_000,
    };
    let with_yield = match &annual {
        Some((_, rate)) if left > 0 => {
            let pots = match &now {
                Some(p) if p.net_cents.is_some() && !p.lots.is_empty() => p
                    .lots
                    .iter()
                    .map(|l| Pot {
                        base: l.gross_cents,
                        cost: l.cost_cents.unwrap_or(l.gross_cents),
                        since: l
                            .acquired_on
                            .as_deref()
                            .map_or_else(|| day_number(today), day_number),
                        from: day_number(today),
                    })
                    .collect(),
                _ => vec![Pot {
                    base: saved,
                    cost: saved,
                    since: day_number(today),
                    from: day_number(today),
                }],
            };
            Some(project(goal, pots, &flows, daily_e8(*rate), bp, today)?)
        }
        Some(_) => Some(plain.clone()),
        None => None,
    };
    let late = |a: &Arrival| match (&a.date, &goal_date) {
        (Some(d), Some(g)) => d > g,
        _ => goal_date.is_some(),
    };
    Ok(GoalSimulation {
        goal_cents: goal,
        saved_cents: saved,
        saved_basis: basis,
        left_cents: left,
        reached: left == 0,
        past_date: past && left > 0,
        contributions_left: slots,
        per_month_cents: per_month,
        over_free_cents: per_month
            .map(|p| (p - spare.max(0)).max(0))
            .filter(|c| *c > 0),
        free_today_cents: free.free_today_cents,
        suggested_date: if left > 0 && (past || late(&plain)) {
            plain.date.clone()
        } else {
            None
        },
        without_yield: plain,
        with_yield,
        annual_pct: annual.map(|(t, _)| t),
        cdi_bp: profile.filter(|p| p.mode == Mode::Cdi).map(|_| bp),
        goal_date,
        horizon_months: HORIZON_MONTHS,
    })
}

/// O primeiro aporte em que o valor (`worth`, a partir do total aportado) alcança a meta.
fn arrive(
    goal: i64,
    saved: i64,
    flows: &[(String, i64)],
    mut worth: impl FnMut(usize, i64) -> i64,
) -> Arrival {
    let mut total = saved;
    if saved >= goal {
        return Arrival {
            date: None,
            months: Some(0),
            amount_cents: Some(saved),
            contributed_cents: 0,
        };
    }
    for (k, (date, amount)) in flows.iter().enumerate() {
        total = total.saturating_add(*amount);
        let v = worth(k, total);
        if v >= goal {
            return Arrival {
                date: Some(date.clone()),
                months: Some(k as i64),
                amount_cents: Some(v),
                contributed_cents: total - saved,
            };
        }
    }
    Arrival {
        date: None,
        months: None,
        amount_cents: None,
        contributed_cents: total - saved,
    }
}

fn project(
    goal: i64,
    mut pots: Vec<Pot>,
    flows: &[(String, i64)],
    daily: i64,
    bp: i64,
    today: &str,
) -> Res<Arrival> {
    let end = flows
        .last()
        .map(|(d, _)| d.clone())
        .ok_or_else(|| AppError::Internal("projeção sem meses".into()))?;
    let count = Series::new(&BTreeMap::new(), today, &end).business_count();
    let first = day_number(today);
    let days = |n: i64| -> usize {
        usize::try_from(n - first)
            .ok()
            .and_then(|k| count.get(k).copied())
            .unwrap_or(0)
    };
    // O fator de `n` dias úteis à taxa constante.
    let mut table = vec![ACC_ONE];
    for _ in 0..count.last().copied().unwrap_or(0) {
        let last = table[table.len() - 1];
        table.push(step(last, daily, bp));
    }
    // Taxas altas por 30 anos passam do que os centavos guardam: daí em diante vale o teto.
    let net = |pots: &[Pot], at: i64| -> i64 {
        pots.iter()
            .map(|p| {
                let acc = table[days(at) - days(p.from)];
                let gross = grow(p.base, final_factor(acc)).min(MAX_CENTS);
                taxes(gross, p.cost, at - p.since).map_or(gross, |t| t.net_cents)
            })
            .fold(0i64, i64::saturating_add)
    };
    let mut contributed = 0;
    for (k, (date, amount)) in flows.iter().enumerate() {
        let at = day_number(date);
        if *amount > 0 {
            contributed += amount;
            pots.push(Pot {
                base: *amount,
                cost: *amount,
                since: at,
                from: at,
            });
        }
        let v = net(&pots, at);
        if v >= goal {
            return Ok(Arrival {
                date: Some(date.clone()),
                months: Some(k as i64),
                amount_cents: Some(v),
                contributed_cents: contributed,
            });
        }
    }
    Ok(Arrival {
        date: None,
        months: None,
        amount_cents: None,
        contributed_cents: contributed,
    })
}
