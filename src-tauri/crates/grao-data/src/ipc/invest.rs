//! Os canais das caixinhas, do plano de aportes, do "Meu mês" e das taxas do CDI (sem contrapartida no TS). Todos com
//! envelope. Os pacotes são lidos direto nos tipos do módulo [`crate::invest`], que recusam campo desconhecido, tipo
//! errado e campo que falta; os valores são conferidos lá, com a frase de cada recusa.

use super::guards as guard;
use crate::db::connection::Db;
use crate::invest::{alerts, goal, link, month, moves, overview, plan, rates, redeem};
use crate::repo::recurrences::generate_due;
use crate::repo::{AppError, Res};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Um pacote maior do que isto não é de nenhuma tela (o maior é um vínculo com centenas de aplicações).
const PACK_MAX: usize = 100_000;

fn to_json<T: Serialize>(v: T) -> Res<Value> {
    serde_json::to_value(v).map_err(|e| AppError::Internal(e.to_string()))
}

/// O argumento no tipo `T`; ausente vale `null`.
fn pack<T: DeserializeOwned>(v: Option<&Value>, what: &str) -> Res<T> {
    let bad = || AppError::Guard(format!("Dados inválidos: {what}."));
    let v = v.unwrap_or(&Value::Null);
    if v.to_string().len() > PACK_MAX {
        return Err(bad());
    }
    T::deserialize(v).map_err(|_| bad())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RateChange {
    account_id: i64,
    from: String,
    cdi_bp: i64,
    existing: bool,
}

/// O canal é deste arquivo.
pub(super) fn owns(channel: &str) -> bool {
    [
        "grao:investments.",
        "grao:contributions.",
        "grao:month.",
        "grao:rates.",
    ]
    .iter()
    .any(|p| channel.starts_with(p))
}

/// O valor do canal, ou o erro que o envelope traduz.
pub(super) fn serve(db: &Db, today: &str, channel: &str, args: &[Value]) -> Res<Value> {
    let a = |k: usize| args.get(k);
    let fresh = || {
        generate_due(db, today);
        db
    };
    let id = |k: usize| guard::id(a(k), "identificador");
    match channel {
        "grao:investments.overview" => to_json(overview::overview(fresh(), today)?),
        "grao:investments.detail" => {
            let account = id(0)?;
            let page: Option<u32> = pack(a(1), "página")?;
            to_json(overview::detail(
                fresh(),
                account,
                page.unwrap_or(0) as usize,
                today,
            )?)
        }
        "grao:investments.curve" => {
            let account: Option<i64> = pack(a(0), "conta")?;
            let range = pack(a(1), "período")?;
            to_json(overview::curve(fresh(), account, range, today)?)
        }
        "grao:investments.previewLink" => {
            to_json(link::preview_link(db, &pack(a(0), "caixinha")?, today)?)
        }
        "grao:investments.link" => to_json(link::link(db, &pack(a(0), "caixinha")?, today)?),
        "grao:investments.edit" => to_json(link::edit(db, &pack(a(0), "caixinha")?, today)?),
        "grao:investments.toManual" => {
            let account = id(0)?;
            let verified: Option<link::Verified> = pack(a(1), "saldo do extrato")?;
            to_json(link::to_manual(db, account, verified.as_ref(), today)?)
        }
        "grao:investments.unlink" => {
            link::unlink(db, id(0)?, today)?;
            Ok(Value::Null)
        }
        "grao:investments.setClosed" => {
            let account = id(0)?;
            to_json(moves::set_closed(
                db,
                account,
                guard::bool(a(1), "encerrada")?,
                today,
            )?)
        }
        "grao:investments.contribute" => {
            to_json(moves::contribute(db, &pack(a(0), "aporte")?, today)?)
        }
        "grao:investments.simulate" => {
            to_json(redeem::simulate(fresh(), &pack(a(0), "resgate")?, today)?)
        }
        "grao:investments.redeem" => to_json(redeem::redeem(db, &pack(a(0), "resgate")?, today)?),
        "grao:investments.settle" => to_json(redeem::settle(db, &pack(a(0), "resgate")?, today)?),
        "grao:investments.reconcile" => {
            to_json(redeem::reconcile(db, &pack(a(0), "resgate")?, today)?)
        }
        "grao:investments.revert" => {
            let event = id(0)?;
            let reason: String = pack(a(1), "motivo")?;
            let expected: Option<i64> = pack(a(2), "versão")?;
            to_json(moves::revert(db, event, &reason, expected, today)?)
        }
        "grao:investments.check" => to_json(moves::check(db, &pack(a(0), "conferência")?, today)?),
        "grao:investments.changeRate" => {
            let c: RateChange = pack(a(0), "percentual")?;
            to_json(moves::change_rate(
                db,
                c.account_id,
                &c.from,
                c.cdi_bp,
                c.existing,
                today,
            )?)
        }
        "grao:investments.simulateGoal" => {
            to_json(goal::simulate(fresh(), &pack(a(0), "meta")?, today)?)
        }
        "grao:investments.alerts" => to_json(alerts::list(fresh(), today)?),
        "grao:investments.dismissAlert" => {
            alerts::dismiss(db, &pack::<String>(a(0), "aviso")?)?;
            Ok(Value::Null)
        }
        "grao:contributions.list" => {
            let account = id(0)?;
            let month = guard::month(a(1))?;
            let count = guard::month_count(a(2))?;
            to_json(plan::view(fresh(), account, &month, count, today)?)
        }
        "grao:contributions.save" => to_json(plan::save(db, &pack(a(0), "plano")?, today)?),
        "grao:contributions.setMonth" => {
            to_json(plan::set_month(db, &pack(a(0), "aporte do mês")?, today)?)
        }
        "grao:contributions.postpone" => {
            let account = id(0)?;
            to_json(plan::postpone(db, account, &guard::month(a(1))?, today)?)
        }
        "grao:contributions.remove" => {
            plan::remove(db, id(0)?)?;
            Ok(Value::Null)
        }
        "grao:month.summary" => {
            let horizon = pack(a(0), "até quando")?;
            to_json(month::summary(fresh(), horizon, today)?)
        }
        "grao:month.simulatePurchase" => to_json(month::simulate_purchase(
            fresh(),
            &pack(a(0), "compra")?,
            today,
        )?),
        "grao:rates.status" => to_json(rates::status(db, today)?),
        "grao:rates.list" => {
            let (from, to) = (guard::day(a(0), "de")?, guard::day(a(1), "até")?);
            to_json(rates::list(db, &from, &to)?)
        }
        _ => Err(AppError::Internal(format!("canal sem handler: {channel}"))),
    }
}
