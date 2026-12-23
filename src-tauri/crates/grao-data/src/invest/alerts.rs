//! Os avisos das caixinhas, só dentro do app e sem nenhum valor em reais no texto. Cada um tem a chave da ocorrência
//! (o mês, a aplicação, a meta): dispensado, não volta; a próxima ocorrência é outra chave.

use super::month::{saved_horizon, summary_in};
use super::plan;
use super::position::{positions, World};
use super::rates;
use crate::db::connection::Db;
use crate::repo::settings::get_ui_setting;
use crate::repo::Res;
use crate::shared::dates::add_days;
use serde::Serialize;
use std::collections::BTreeSet;

/// Quantos dias antes do aporte o lembrete aparece.
const REMIND_DAYS: i64 = 3;
/// Quantos dias antes do vencimento.
const MATURITY_DAYS: i64 = 7;
/// Dias úteis sem taxa para dizer que os dados estão atrasados.
const LATE_DAYS: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub key: String,
    /// `aporte`, `saldo`, `vencimento`, `meta` ou `dados`.
    pub kind: &'static str,
    pub account_id: Option<i64>,
    pub name: Option<String>,
    pub title: &'static str,
    pub date: Option<String>,
}

pub fn list(db: &Db, today: &str) -> Res<Vec<Alert>> {
    if get_ui_setting(db, "avisosInvestimentos")?.as_deref() == Some("nao") {
        return Ok(Vec::new());
    }
    let w = World::load(db, today)?;
    let plans = plan::list(db)?;
    let mut out = Vec::new();
    if w.book.profiles.is_empty() && plans.is_empty() {
        return Ok(out);
    }
    let month = &today[..7];
    let near = add_days(today, REMIND_DAYS);
    for p in &plans {
        let o = plan::occurrence(&w, p, month);
        if o.remaining_cents > 0 && o.date <= near {
            out.push(Alert {
                key: format!("aporte:{}:{month}", p.account_id),
                kind: "aporte",
                account_id: Some(p.account_id),
                name: w.account(p.account_id).ok().map(|a| a.name.clone()),
                title: "Aporte ainda pendente",
                date: Some(o.date),
            });
        }
    }
    let s = summary_in(db, &w, &plans, saved_horizon(db)?)?;
    if s.free_today_cents < 0 {
        out.push(Alert {
            key: format!("saldo:{month}"),
            kind: "saldo",
            account_id: None,
            name: None,
            title: "Saldo insuficiente",
            date: Some(s.until),
        });
    }
    let soon = add_days(today, MATURITY_DAYS);
    for p in positions(&w)? {
        let id = p.profile.account_id;
        for l in &p.lots {
            let Some(m) = l.maturity.as_deref().filter(|m| *m <= soon.as_str()) else {
                continue;
            };
            let done = m <= today;
            out.push(Alert {
                key: format!("{}:{}:{m}", if done { "venceu" } else { "vence" }, l.id),
                kind: "vencimento",
                account_id: Some(id),
                name: Some(p.name.clone()),
                title: if done {
                    "Aplicação vencida"
                } else if m == soon {
                    "Aplicação vence em sete dias"
                } else {
                    "Aplicação perto do vencimento"
                },
                date: Some(m.to_string()),
            });
        }
        if let (Some(goal), Some(100..)) = (p.goal_cents, p.goal_percent) {
            out.push(Alert {
                key: format!("meta:{id}:{goal}"),
                kind: "meta",
                account_id: Some(id),
                name: Some(p.name.clone()),
                title: "Meta atingida",
                date: None,
            });
        }
    }
    let r = rates::status(db, today)?;
    if r.missing_dates.len() >= LATE_DAYS {
        out.push(Alert {
            key: format!("dados:{}", r.missing_dates[0]),
            kind: "dados",
            account_id: None,
            name: None,
            title: "Dados de mercado atrasados",
            date: r.last_rate_date,
        });
    }
    let mut st = db.conn().prepare("SELECT key FROM investment_alerts")?;
    let gone: BTreeSet<String> = st
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    out.retain(|a| !gone.contains(&a.key));
    Ok(out)
}

/// Não mostrar mais este aviso (desta ocorrência).
pub fn dismiss(db: &Db, key: &str) -> Res<()> {
    let key = plan::valid_key(key)?;
    if key.is_empty() {
        return Err(crate::repo::AppError::Guard(
            "Dados inválidos: aviso.".into(),
        ));
    }
    db.run(
        "INSERT INTO investment_alerts (key) VALUES (?) ON CONFLICT (key) DO NOTHING",
        [key],
    )?;
    Ok(())
}
