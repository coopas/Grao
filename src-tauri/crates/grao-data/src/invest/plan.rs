//! O plano de aportes de uma conta guardada: quanto pôr em cada mês, em que dia e de qual conta. É só intenção: nada é
//! lançado e nada vira "feito" com o passar do tempo. O que foi feito sai sempre do livro: as transferências pagas do
//! mês, de contas do dia a dia para a caixinha (entre caixinhas não é dinheiro novo).

use super::link::valid_text;
use super::position::World;
use super::refuse;
use crate::core::business_days::is_business_day;
use crate::db::connection::Db;
use crate::repo::{AppError, Res};
use crate::shared::dates::{add_days, add_months, days_in_month};
use crate::shared::money::MAX_CENTS;
use crate::shared::types::{Transaction, TxKind, TxStatus};
use crate::shared::validate::is_month_key;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Quantos meses de uma vez.
pub const MONTHS_MAX: i64 = 120;

/// O que fazer quando o dia cai em fim de semana ou feriado.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Policy {
    Antes,
    Depois,
    Mesmo,
}

impl Policy {
    fn text(self) -> &'static str {
        match self {
            Policy::Antes => "antes",
            Policy::Depois => "depois",
            Policy::Mesmo => "mesmo",
        }
    }
    fn of(s: &str) -> Policy {
        match s {
            "antes" => Policy::Antes,
            "depois" => Policy::Depois,
            _ => Policy::Mesmo,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub from_month: String,
    pub amount_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub account_id: i64,
    pub source_account_id: Option<i64>,
    pub day: i64,
    pub policy: Policy,
    pub steps: Vec<Step>,
    /// Os meses com valor próprio (zero: pulado).
    pub only: Vec<Step>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanInput {
    pub account_id: i64,
    pub source_account_id: Option<i64>,
    pub day: i64,
    pub policy: Policy,
    /// Os valores do mês de hoje em diante (os de meses passados ficam como eram).
    pub steps: Vec<Step>,
}

/// O aporte de um mês.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Occurrence {
    pub account_id: i64,
    pub month: String,
    pub date: String,
    pub target_cents: i64,
    pub confirmed_cents: i64,
    pub remaining_cents: i64,
    /// `sem-aporte`, `feito`, `parcial`, `pendente`, `atrasado` (o dia passou) ou `futuro`.
    pub state: &'static str,
}

pub fn list(db: &Db) -> Res<Vec<Plan>> {
    let c = db.conn();
    let mut amounts: BTreeMap<i64, (Vec<Step>, Vec<Step>)> = BTreeMap::new();
    let mut st = c.prepare(
        "SELECT account_id, month, once, amount_cents FROM contribution_amounts ORDER BY account_id, month",
    )?;
    for r in st.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, i64>(2)?,
            Step {
                from_month: r.get(1)?,
                amount_cents: r.get(3)?,
            },
        ))
    })? {
        let (id, once, step) = r?;
        let entry = amounts.entry(id).or_default();
        if once == 1 {
            entry.1.push(step);
        } else {
            entry.0.push(step);
        }
    }
    let mut st = c.prepare(
        "SELECT account_id, source_account_id, day, policy FROM contribution_plans ORDER BY account_id",
    )?;
    let rows = st.query_map([], |r| {
        Ok(Plan {
            account_id: r.get(0)?,
            source_account_id: r.get(1)?,
            day: r.get(2)?,
            policy: Policy::of(&r.get::<_, String>(3)?),
            steps: Vec::new(),
            only: Vec::new(),
        })
    })?;
    let mut out = Vec::new();
    for p in rows {
        let mut p = p?;
        if let Some((steps, only)) = amounts.remove(&p.account_id) {
            p.steps = steps;
            p.only = only;
        }
        out.push(p);
    }
    Ok(out)
}

pub fn find(db: &Db, account_id: i64) -> Res<Option<Plan>> {
    Ok(list(db)?.into_iter().find(|p| p.account_id == account_id))
}

impl Plan {
    /// O valor planejado do mês.
    pub fn target(&self, month: &str) -> i64 {
        if let Some(s) = self.only.iter().find(|s| s.from_month == month) {
            return s.amount_cents;
        }
        self.steps
            .iter()
            .rfind(|s| s.from_month.as_str() <= month)
            .map_or(0, |s| s.amount_cents)
    }

    /// O dia do aporte no mês, sempre dentro dele.
    pub fn date_in(&self, month: &str) -> String {
        date_in(month, self.day, self.policy)
    }
}

/// O dia `day` do mês (preso ao último), ajustado pela regra do dia não útil sem sair do mês.
pub fn date_in(month: &str, day: i64, policy: Policy) -> String {
    let year: i64 = month[..4].parse().unwrap_or(0);
    let m: i64 = month[5..7].parse().unwrap_or(1);
    let date = format!("{month}-{:02}", day.clamp(1, days_in_month(year, m)));
    let walk = |step: i64| -> Option<String> {
        let mut d = date.clone();
        while !is_business_day(&d) {
            d = add_days(&d, step);
        }
        d.starts_with(month).then_some(d)
    };
    match policy {
        Policy::Mesmo => date,
        Policy::Antes => walk(-1).or_else(|| walk(1)).unwrap_or(date),
        Policy::Depois => walk(1).or_else(|| walk(-1)).unwrap_or(date),
    }
}

/// A transferência põe dinheiro novo na conta guardada: vem de uma conta do dia a dia.
pub fn is_contribution(w: &World, t: &Transaction, account_id: i64) -> bool {
    t.kind == TxKind::Transferencia
        && t.dest_account_id == Some(account_id)
        && t.account_id.is_some_and(|a| !w.is_saved(a))
}

/// O que já foi aportado no mês.
pub fn confirmed(w: &World, account_id: i64, month: &str) -> i64 {
    w.txs
        .iter()
        .filter(|t| {
            t.status == TxStatus::Pago
                && t.date.starts_with(month)
                && t.date.as_str() <= w.today.as_str()
                && is_contribution(w, t, account_id)
        })
        .map(|t| t.amount_cents)
        .sum()
}

pub fn occurrence(w: &World, p: &Plan, month: &str) -> Occurrence {
    let target = p.target(month);
    let done = confirmed(w, p.account_id, month);
    let date = p.date_in(month);
    let remaining = (target - done).max(0);
    let state = if target == 0 {
        "sem-aporte"
    } else if remaining == 0 {
        "feito"
    } else if month > &w.today[..7] {
        "futuro"
    } else if date < w.today {
        "atrasado"
    } else if done > 0 {
        "parcial"
    } else {
        "pendente"
    };
    Occurrence {
        account_id: p.account_id,
        month: month.to_string(),
        date,
        target_cents: target,
        confirmed_cents: done,
        remaining_cents: remaining,
        state,
    }
}

/// `count` meses do plano a partir de `month`.
pub fn schedule(w: &World, p: &Plan, month: &str, count: i64) -> Vec<Occurrence> {
    (0..count.clamp(0, MONTHS_MAX))
        .map(|k| occurrence(w, p, &add_months(&format!("{month}-01"), k)[..7]))
        .collect()
}

/// O plano de uma conta guardada com as ocorrências pedidas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanView {
    pub plan: Option<Plan>,
    pub schedule: Vec<Occurrence>,
}

pub fn view(db: &Db, account_id: i64, month: &str, count: i64, today: &str) -> Res<PlanView> {
    let w = World::load(db, today)?;
    w.account(account_id)?;
    let plan = find(db, account_id)?;
    Ok(PlanView {
        schedule: plan
            .as_ref()
            .map_or_else(Vec::new, |p| schedule(&w, p, month, count)),
        plan,
    })
}

fn valid_amount(c: i64) -> Res<()> {
    if !(0..=MAX_CENTS).contains(&c) {
        return Err(refuse(
            "valor",
            "Confira o valor do aporte: de zero (pular) em diante.",
        ));
    }
    Ok(())
}

fn valid_month(m: &str, today: &str) -> Res<()> {
    if !is_month_key(m) {
        return Err(refuse("mes", "Confira o mês do aporte."));
    }
    if m < &today[..7] {
        return Err(refuse("mes", "Meses que já passaram não mudam."));
    }
    Ok(())
}

/// Grava o plano inteiro: os valores de hoje em diante são trocados pelos dados; os de meses passados ficam.
pub fn save(db: &Db, i: &PlanInput, today: &str) -> Res<Plan> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        if w.account(i.account_id)?.archived {
            return Err(refuse("arquivada", "Esta conta está arquivada."));
        }
        if !w.is_saved(i.account_id) {
            return Err(refuse("guardado", "O plano de aportes vale para uma conta de dinheiro guardado."));
        }
        if let Some(s) = i.source_account_id {
            if s == i.account_id || w.account(s)?.archived || w.is_saved(s) {
                return Err(refuse("origem", "Escolha uma conta do dia a dia como origem dos aportes."));
            }
        }
        if !(1..=31).contains(&i.day) {
            return Err(refuse("dia", "O dia do aporte precisa ser de 1 a 31."));
        }
        if i.steps.is_empty() || i.steps.len() > MONTHS_MAX as usize {
            return Err(refuse("valor", "Informe pelo menos um valor de aporte."));
        }
        for (k, s) in i.steps.iter().enumerate() {
            valid_month(&s.from_month, today)?;
            valid_amount(s.amount_cents)?;
            if i.steps[..k].iter().any(|o| o.from_month == s.from_month) {
                return Err(refuse("mes", "O mesmo mês aparece duas vezes no plano."));
            }
        }
        db.run(
            "INSERT INTO contribution_plans (account_id, source_account_id, day, policy) VALUES (?, ?, ?, ?)
         ON CONFLICT (account_id) DO UPDATE SET source_account_id = excluded.source_account_id, day = excluded.day, policy = excluded.policy",
            params![i.account_id, i.source_account_id, i.day, i.policy.text()],
        )?;
        db.run(
            "DELETE FROM contribution_amounts WHERE account_id = ? AND month >= ?",
            params![i.account_id, &today[..7]],
        )?;
        for s in &i.steps {
            put(db, i.account_id, &s.from_month, false, s.amount_cents)?;
        }
        find(db, i.account_id)?.ok_or_else(|| AppError::Internal("plano sumiu".into()))
    })
}

fn put(db: &Db, account_id: i64, month: &str, once: bool, cents: i64) -> Res<()> {
    db.run(
        "INSERT INTO contribution_amounts (account_id, month, once, amount_cents) VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id, month, once) DO UPDATE SET amount_cents = excluded.amount_cents",
        params![account_id, month, i64::from(once), cents],
    )?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MonthInput {
    pub account_id: i64,
    pub month: String,
    /// O valor novo; zero pula o mês.
    pub amount_cents: i64,
    /// Também os meses seguintes ("este e os próximos").
    #[serde(default)]
    pub following: bool,
}

/// "Só este mês" ou "este e os próximos".
pub fn set_month(db: &Db, i: &MonthInput, today: &str) -> Res<Plan> {
    db.transaction(|| {
        find(db, i.account_id)?.ok_or(AppError::NotFound("Plano de aportes"))?;
        valid_month(&i.month, today)?;
        valid_amount(i.amount_cents)?;
        if i.following {
            db.run(
                "DELETE FROM contribution_amounts WHERE account_id = ? AND month >= ?",
                params![i.account_id, i.month],
            )?;
        }
        put(db, i.account_id, &i.month, !i.following, i.amount_cents)?;
        find(db, i.account_id)?.ok_or_else(|| AppError::Internal("plano sumiu".into()))
    })
}

/// Adiar: o que falta deste mês passa para o seguinte; os outros meses não mudam.
pub fn postpone(db: &Db, account_id: i64, month: &str, today: &str) -> Res<Plan> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        let p = find(db, account_id)?.ok_or(AppError::NotFound("Plano de aportes"))?;
        valid_month(month, today)?;
        let now = occurrence(&w, &p, month);
        if now.remaining_cents == 0 {
            return Err(refuse("valor", "Não falta nenhum aporte neste mês."));
        }
        let next = add_months(&format!("{month}-01"), 1)[..7].to_string();
        let sum = p.target(&next) + now.remaining_cents;
        valid_amount(sum)?;
        put(db, account_id, month, true, now.confirmed_cents)?;
        put(db, account_id, &next, true, sum)?;
        find(db, account_id)?.ok_or_else(|| AppError::Internal("plano sumiu".into()))
    })
}

/// Tira o plano. Os aportes já feitos são transferências do livro: não mudam.
pub fn remove(db: &Db, account_id: i64) -> Res<()> {
    let r = db.run(
        "DELETE FROM contribution_plans WHERE account_id = ?",
        [account_id],
    )?;
    if r.changes == 0 {
        return Err(AppError::NotFound("Plano de aportes"));
    }
    Ok(())
}

/// Guarda o nome de um aviso dispensado (ver [`super::alerts`]).
pub(crate) fn valid_key(key: &str) -> Res<String> {
    valid_text(key, 120, "Aviso")
}
