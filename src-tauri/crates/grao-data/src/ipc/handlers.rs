//! Porta de `buildHandlers` (`src/main/ipc.ts`): os canais de dados `grao:<grupo>.<método>` (os 46 do TS e, no fim,
//! os que vieram depois dele: pessoas, orçamento, metas, planejamento e, em [`super::invest`], as caixinhas). Cada um confere os
//! argumentos pelas guardas, na ordem do TS, gera as cobranças onde o TS gera (`fresh()` e `archiving`) e chama o
//! repositório ou a visão. Os canais com envelope (`safe`) resolvem `{ ok, value } | { ok: false, … }`; os simples
//! (`plain`) resolvem o valor ou rejeitam com a mensagem (`Err`).

use super::envelope::{explained, failure, ok, plain_error, GENERIC, REPEAT_TEXT, SETTLE_TEXT};
use super::guards as guard;
use crate::clock::Clock;
use crate::core::balances::account_balance;
use crate::db::connection::Db;
use crate::repo::accounts::{create_account, list_accounts, update_account};
use crate::repo::budgets::{list_budgets, set_budget};
use crate::repo::cards::{create_card, get_card, update_card};
use crate::repo::categories::{
    category_usage, create_category, list_categories, remove_category, set_category_archived,
    update_category,
};
use crate::repo::goals::{launch_yield, list_plans, list_yields, set_plan};
use crate::repo::maintenance::{apply as repair_apply, check as repair_check};
use crate::repo::people::{
    create_person, list_people, people_summary, person_usage, remove_person, rename_person,
};
use crate::repo::recurrences::{
    change_amount, create_recurrence, end_recurrence, from_transaction, generate_due,
    move_recurrence, prepare_archive, prepare_unarchive, remove_recurrence_rows, repair_recurrence,
    restore_recurrence, set_paused, settle_occurrence, update_recurrence,
};
use crate::repo::settings::{get_ui_setting, set_setting};
use crate::repo::tags::{list_tags_with_usage, remove_tag, rename_tag};
use crate::repo::transactions::{
    all_transactions, create_transaction, day_sums, list_tags, list_transactions, move_to_invoice,
    pay_invoice, remove_group, remove_transaction, restore_leftovers, restore_many,
    restore_transaction, update_group, update_transaction,
};
use crate::repo::{AppError, Res};
use crate::views::{
    calendar, card_invoices_with_people, card_payment_preview, card_summaries, dashboard,
    installments_in_progress, invoice_options, month_flows, recurrence_summaries,
};
use serde::Serialize;
use serde_json::{json, Value};

/// Os canais simples (`plain` em `buildHandlers`): rejeitam a promessa em vez de devolver envelope.
pub const PLAIN_CHANNELS: [&str; 19] = [
    "grao:accounts.list",
    "grao:categories.list",
    "grao:transactions.list",
    "grao:transactions.daySums",
    "grao:tags.list",
    "grao:tags.listWithUsage",
    "grao:cards.list",
    "grao:recurrences.list",
    "grao:calendar.get",
    "grao:dashboard.get",
    "grao:settings.get",
    "grao:settings.set",
    "grao:people.list",
    "grao:people.summary",
    "grao:budgets.list",
    "grao:goals.list",
    "grao:goals.yields",
    "grao:planning.months",
    "grao:cards.installments",
];

/// Quantos dos [`DATA_CHANNELS`] são os do TS (os primeiros); os que vêm depois não têm roteiro gravado.
pub const TS_DATA_CHANNELS: usize = 46;

/// Todos os canais de dados, na ordem de `buildHandlers` (os novos no fim).
pub const DATA_CHANNELS: [&str; 92] = [
    "grao:accounts.list",
    "grao:accounts.create",
    "grao:accounts.update",
    "grao:categories.list",
    "grao:categories.create",
    "grao:categories.update",
    "grao:categories.setArchived",
    "grao:categories.usage",
    "grao:categories.remove",
    "grao:transactions.list",
    "grao:transactions.create",
    "grao:transactions.update",
    "grao:transactions.remove",
    "grao:transactions.restore",
    "grao:transactions.updateGroup",
    "grao:transactions.removeGroup",
    "grao:transactions.restoreMany",
    "grao:transactions.daySums",
    "grao:transactions.move",
    "grao:tags.list",
    "grao:tags.listWithUsage",
    "grao:tags.rename",
    "grao:tags.remove",
    "grao:cards.list",
    "grao:cards.create",
    "grao:cards.update",
    "grao:cards.invoices",
    "grao:cards.choices",
    "grao:cards.previewPayment",
    "grao:cards.pay",
    "grao:recurrences.list",
    "grao:recurrences.create",
    "grao:recurrences.update",
    "grao:recurrences.setPaused",
    "grao:recurrences.end",
    "grao:recurrences.changeAmount",
    "grao:recurrences.move",
    "grao:recurrences.repair",
    "grao:recurrences.settle",
    "grao:recurrences.fromTransaction",
    "grao:recurrences.remove",
    "grao:recurrences.restore",
    "grao:calendar.get",
    "grao:dashboard.get",
    "grao:settings.get",
    "grao:settings.set",
    "grao:people.list",
    "grao:people.summary",
    "grao:people.create",
    "grao:people.rename",
    "grao:people.usage",
    "grao:people.remove",
    "grao:budgets.list",
    "grao:budgets.set",
    "grao:goals.list",
    "grao:goals.set",
    "grao:goals.yields",
    "grao:goals.launchYield",
    "grao:planning.months",
    "grao:cards.installments",
    "grao:repair.check",
    "grao:repair.apply",
    "grao:repair.undo",
    "grao:investments.overview",
    "grao:investments.detail",
    "grao:investments.curve",
    "grao:investments.previewLink",
    "grao:investments.link",
    "grao:investments.edit",
    "grao:investments.toManual",
    "grao:investments.unlink",
    "grao:investments.setClosed",
    "grao:investments.contribute",
    "grao:investments.simulate",
    "grao:investments.redeem",
    "grao:investments.settle",
    "grao:investments.reconcile",
    "grao:investments.revert",
    "grao:investments.check",
    "grao:investments.changeRate",
    "grao:investments.simulateGoal",
    "grao:investments.alerts",
    "grao:investments.dismissAlert",
    "grao:contributions.list",
    "grao:contributions.save",
    "grao:contributions.setMonth",
    "grao:contributions.postpone",
    "grao:contributions.remove",
    "grao:month.summary",
    "grao:month.simulatePurchase",
    "grao:rates.status",
    "grao:rates.list",
];

/// Um canal de `buildHandlers`. `db` `None` = manutenção: todo canal recusa antes de conferir os argumentos
/// (diferença de propósito). `Ok(valor)` é o que a promessa resolve (o envelope, nos canais `safe`);
/// `Err(mensagem)` é a rejeição dos canais simples (e de um canal que não é de dados).
pub fn call_data(
    db: Option<&Db>,
    clock: &dyn Clock,
    channel: &str,
    args: &[Value],
) -> Result<Value, String> {
    if !DATA_CHANNELS.contains(&channel) {
        return Err(format!("Canal desconhecido: {channel}"));
    }
    let result = match db {
        None => Err(AppError::Maintenance),
        Some(db) => serve(db, &clock.today(), channel, args),
    };
    if PLAIN_CHANNELS.contains(&channel) {
        result.map_err(|e| plain_error(&e))
    } else {
        Ok(match result {
            Ok(v) => ok(v),
            Err(e) => failure(&e, GENERIC),
        })
    }
}

fn to_json<T: Serialize>(v: T) -> Res<Value> {
    serde_json::to_value(v).map_err(|e| AppError::Internal(e.to_string()))
}

/// `fresh()`: as cobranças das recorrências em dia antes de ler.
fn fresh<'a>(db: &'a Db, today: &str) -> &'a Db {
    generate_due(db, today);
    db
}

/// `archiving(archived, apply)`: antes de arquivar, a geração com a referência ainda ativa; antes de
/// desarquivar, o cursor das bloqueadas anda sem cobrar; depois de desarquivar (se deu certo), a geração normal.
fn archiving<T>(
    db: &Db,
    today: &str,
    archived: Option<bool>,
    apply: impl FnOnce() -> Res<T>,
) -> Res<T> {
    match archived {
        Some(true) => prepare_archive(db, today),
        Some(false) => prepare_unarchive(db, today),
        None => {}
    }
    let result = apply()?;
    if archived == Some(false) {
        generate_due(db, today);
    }
    Ok(result)
}

/// `accounts.list`: as contas com o saldo de hoje.
fn account_list(db: &Db, today: &str) -> Res<Value> {
    let txs = all_transactions(db)?;
    let mut out = Vec::new();
    for a in list_accounts(db)? {
        let balance = account_balance(&a, &txs, today);
        let mut item = to_json(a)?;
        item["balanceCents"] = json!(balance);
        out.push(item);
    }
    Ok(Value::Array(out))
}

/// O valor do canal, ou o erro que o envelope (ou a rejeição) traduz. Argumento posicional que falta é
/// `undefined`; os a mais são ignorados (funções JS).
fn serve(db: &Db, today: &str, channel: &str, args: &[Value]) -> Res<Value> {
    let a = |k: usize| args.get(k);
    match channel {
        "grao:accounts.list" => account_list(fresh(db, today), today),
        "grao:accounts.create" => to_json(create_account(db, &guard::account_input(a(0))?)?),
        "grao:accounts.update" => {
            let id = guard::id(a(0), "identificador")?;
            let p = guard::account_patch(a(1))?;
            to_json(archiving(db, today, p.archived, || {
                update_account(db, id, &p)
            })?)
        }

        "grao:categories.list" => to_json(list_categories(db)?),
        "grao:categories.create" => to_json(create_category(db, &guard::category_input(a(0))?)?),
        "grao:categories.update" => {
            let id = guard::id(a(0), "identificador")?;
            let p = guard::category_patch(a(1))?;
            to_json(archiving(db, today, p.archived, || {
                update_category(db, id, &p)
            })?)
        }
        "grao:categories.setArchived" => {
            let id = guard::id(a(0), "identificador")?;
            let value = guard::bool(a(1), "arquivada")?;
            archiving(db, today, Some(value), || {
                set_category_archived(db, id, value)
            })?;
            Ok(Value::Null)
        }
        "grao:categories.usage" => to_json(category_usage(db, guard::id(a(0), "identificador")?)?),
        "grao:categories.remove" => {
            let id = guard::id(a(0), "identificador")?;
            let move_to = match a(1) {
                None => None,
                v => Some(guard::id(v, "categoria de destino")?),
            };
            remove_category(db, id, move_to)?;
            Ok(Value::Null)
        }

        "grao:transactions.list" => {
            let filter = guard::tx_filter(a(0))?;
            to_json(list_transactions(fresh(db, today), &filter)?)
        }
        "grao:transactions.create" => {
            to_json(create_transaction(db, &guard::transaction_input(a(0))?)?)
        }
        "grao:transactions.update" => {
            let id = guard::id(a(0), "identificador")?;
            to_json(update_transaction(
                db,
                id,
                &guard::transaction_input(a(1))?,
            )?)
        }
        "grao:transactions.remove" => {
            to_json(remove_transaction(db, guard::id(a(0), "identificador")?)?)
        }
        "grao:transactions.restore" => {
            to_json(restore_transaction(db, &guard::transaction(a(0))?)?)
        }
        "grao:transactions.updateGroup" => {
            let id = guard::id(a(0), "identificador")?;
            to_json(update_group(db, id, &guard::transaction_input(a(1))?)?)
        }
        "grao:transactions.removeGroup" => {
            to_json(remove_group(db, guard::id(a(0), "identificador")?)?)
        }
        "grao:transactions.restoreMany" => to_json(restore_many(db, &guard::transactions(a(0))?)?),
        "grao:transactions.daySums" => {
            let (from, to) = guard::calendar_range(a(0), a(1))?;
            to_json(day_sums(fresh(db, today), &from, &to)?)
        }
        "grao:transactions.move" => {
            let id = guard::id(a(0), "identificador")?;
            to_json(move_to_invoice(db, id, guard::direction(a(1))?)?)
        }

        "grao:tags.list" => to_json(list_tags(db)?),
        "grao:tags.listWithUsage" => to_json(list_tags_with_usage(db)?),
        "grao:tags.rename" => {
            let name = guard::tag_name(a(0), "etiqueta")?;
            let new_name = guard::tag_name(a(1), "novo nome")?;
            let merge = guard::flag(a(2), "juntar")?;
            let merged = rename_tag(db, &name, &new_name, merge)?;
            Ok(json!({ "merged": merged }))
        }
        "grao:tags.remove" => {
            let count = remove_tag(db, &guard::tag_name(a(0), "etiqueta")?)?;
            Ok(json!({ "count": count }))
        }

        "grao:cards.list" => to_json(card_summaries(fresh(db, today), today)?),
        "grao:cards.create" => to_json(create_card(db, &guard::card_input(a(0))?)?),
        "grao:cards.update" => {
            let id = guard::id(a(0), "identificador")?;
            let p = guard::card_patch(a(1))?;
            to_json(archiving(db, today, p.archived, || {
                update_card(db, id, &p, today)
            })?)
        }
        "grao:cards.invoices" => {
            let id = guard::id(a(0), "cartão")?;
            let db = fresh(db, today);
            to_json(card_invoices_with_people(db, &get_card(db, id)?, today)?)
        }
        "grao:cards.choices" => {
            let id = guard::id(a(0), "cartão")?;
            let date = guard::day(a(1), "data")?;
            to_json(invoice_options(db, id, &date)?)
        }
        "grao:cards.previewPayment" => {
            let id = guard::id(a(0), "cartão")?;
            let cents = guard::cents(a(1), "valor")?;
            let date = guard::day(a(2), "data")?;
            to_json(card_payment_preview(db, id, cents, &date, today)?)
        }
        "grao:cards.pay" => {
            let p = guard::payment_input(a(0), today)?;
            to_json(pay_invoice(db, &p, today)?)
        }

        "grao:recurrences.list" => to_json(recurrence_summaries(fresh(db, today), today)?),
        "grao:recurrences.create" => to_json(create_recurrence(
            db,
            &guard::recurrence_input(a(0))?,
            today,
        )?),
        "grao:recurrences.update" => {
            let id = guard::id(a(0), "identificador")?;
            to_json(update_recurrence(
                db,
                id,
                &guard::recurrence_patch(a(1))?,
                today,
            )?)
        }
        "grao:recurrences.setPaused" => {
            let id = guard::id(a(0), "identificador")?;
            to_json(set_paused(db, id, guard::bool(a(1), "pausada")?, today)?)
        }
        "grao:recurrences.end" => {
            let id = guard::id(a(0), "identificador")?;
            let last = guard::optional_date(a(1), "última cobrança")?;
            to_json(end_recurrence(db, id, last.as_deref(), today)?)
        }
        "grao:recurrences.changeAmount" => {
            let id = guard::id(a(0), "identificador")?;
            let from = guard::day(a(1), "a partir de")?;
            to_json(change_amount(db, id, &from, guard::cents(a(2), "valor")?)?)
        }
        "grao:recurrences.move" => {
            let id = guard::id(a(0), "identificador")?;
            to_json(move_recurrence(
                db,
                id,
                &guard::recurrence_move(a(1))?,
                today,
            )?)
        }
        "grao:recurrences.repair" => to_json(repair_recurrence(
            db,
            guard::id(a(0), "identificador")?,
            today,
        )?),
        "grao:recurrences.settle" => {
            let settled = (|| {
                let id = guard::id(a(0), "identificador")?;
                let occurrence = guard::day(a(1), "ocorrência")?;
                let pay = guard::settlement(a(2))?;
                settle_occurrence(db, id, &occurrence, &pay.date, pay.account_id, today)
            })();
            to_json(settled.map_err(|e| explained(e, &SETTLE_TEXT))?)
        }
        "grao:recurrences.fromTransaction" => {
            let made = (|| {
                let id = guard::id(a(0), "lançamento")?;
                let auto = guard::bool(a(1), "lançar automaticamente")?;
                from_transaction(db, id, auto, today)
            })();
            to_json(made.map_err(|e| explained(e, &REPEAT_TEXT))?)
        }
        "grao:recurrences.remove" => {
            let id = guard::id(a(0), "identificador")?;
            let remove_unpaid = guard::bool(a(1), "apagar os pendentes")?;
            // Terceiro argumento opcional: apagar também os pagos (ausente = manter).
            let remove_paid = match a(2) {
                None => false,
                v => guard::bool(v, "apagar os pagos")?,
            };
            to_json(remove_recurrence_rows(db, id, remove_unpaid, remove_paid)?)
        }
        "grao:recurrences.restore" => {
            to_json(restore_recurrence(db, &guard::recurrence_removal(a(0))?)?)
        }

        "grao:calendar.get" => {
            let (from, to) = guard::calendar_range(a(0), a(1))?;
            let days = guard::calendar_options(a(2))?;
            to_json(calendar(fresh(db, today), &from, &to, today, days)?)
        }
        "grao:dashboard.get" => {
            let kind = guard::period_kind(a(0))?;
            let reference = guard::iso_date(a(1))?;
            to_json(dashboard(fresh(db, today), kind, &reference, today)?)
        }

        "grao:settings.get" => to_json(get_ui_setting(db, &guard::setting_key(a(0))?)?),
        "grao:settings.set" => {
            let key = guard::setting_key(a(0))?;
            let value = guard::setting_value(a(1))?;
            set_setting(db, &key, &value)?;
            Ok(Value::Null)
        }
        "grao:people.list" => to_json(list_people(db)?),
        "grao:people.summary" => {
            let month = guard::month(a(0))?;
            to_json(people_summary(fresh(db, today), &month)?)
        }
        "grao:people.create" => to_json(create_person(db, &guard::person_name(a(0))?)?),
        "grao:people.rename" => {
            let id = guard::id(a(0), "identificador")?;
            to_json(rename_person(db, id, &guard::person_name(a(1))?)?)
        }
        "grao:people.usage" => to_json(person_usage(db, guard::id(a(0), "identificador")?)?),
        "grao:people.remove" => {
            let id = guard::id(a(0), "identificador")?;
            let remove_payments = guard::bool(a(1), "apagar os pagamentos")?;
            let removed = remove_person(db, id, remove_payments)?;
            Ok(json!({ "removedPayments": removed }))
        }
        "grao:budgets.list" => to_json(list_budgets(db)?),
        "grao:budgets.set" => {
            let id = guard::id(a(0), "categoria")?;
            let limit = guard::nullable_cents(a(1), "limite")?;
            to_json(set_budget(db, id, limit)?)
        }
        "grao:goals.list" => to_json(list_plans(db)?),
        "grao:goals.set" => {
            let id = guard::id(a(0), "conta")?;
            to_json(set_plan(db, id, &guard::plan_patch(a(1))?)?)
        }
        "grao:goals.yields" => to_json(list_yields(db)?),
        "grao:goals.launchYield" => {
            let id = guard::id(a(0), "conta")?;
            let month = guard::month(a(1))?;
            to_json(launch_yield(db, id, &month, today)?)
        }
        "grao:planning.months" => {
            let end = guard::month(a(0))?;
            let count = guard::month_count(a(1))?;
            to_json(month_flows(fresh(db, today), &end, count)?)
        }
        "grao:cards.installments" => to_json(installments_in_progress(db, today)?),
        "grao:repair.check" => to_json(repair_check(db, today)?),
        "grao:repair.apply" => to_json(repair_apply(db, &guard::fixes(a(0))?, today)?),
        "grao:repair.undo" => to_json(restore_leftovers(db, &guard::leftover_rows(a(0))?)?),
        other if super::invest::owns(other) => super::invest::serve(db, today, other, args),
        other => Err(AppError::Internal(format!("canal sem handler: {other}"))),
    }
}

#[cfg(test)]
mod tests;
