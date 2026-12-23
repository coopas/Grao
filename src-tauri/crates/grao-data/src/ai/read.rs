//! As ferramentas de consulta. Cada uma junta o que uma pergunta costuma precisar, em vez de um canal por chamada.

use super::{analysis, Cx, Done, Fail};
use crate::db::connection::Db;
use crate::ipc::guards;
use crate::repo::accounts::list_accounts;
use crate::repo::cards::list_cards;
use crate::repo::categories::list_categories;
use crate::repo::people::{list_people, month_bounds};
use crate::repo::settings::get_ui_setting;
use crate::repo::transactions::{create_transaction, list_transactions};
use crate::shared::dates::{is_tx_date, month_key};
use crate::shared::types::{CategoryKind, Transaction, TxFilter, TxKind, TxStatus};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

pub fn run(cx: &Cx, name: &str, args: &Value) -> Done {
    match name {
        "visao_geral" => {
            let period = args["period"].as_str().unwrap_or("mes");
            let date = args["date"].as_str().unwrap_or(&cx.today);
            cx.call("grao:dashboard.get", json!([period, date]))
        }
        "listar_cadastros" => records(cx, args),
        "buscar_lancamentos" => search(cx, args),
        "analisar_gastos" => analysis::run(cx, args),
        "calendario" => {
            let options = json!({ "days": true });
            let items = cx.call(
                "grao:calendar.get",
                json!([args["from"], args["to"], options]),
            )?;
            Ok(json!({ "items": items }))
        }
        "cartoes_e_faturas" => cards(cx, args),
        "contas_fixas" => Ok(json!({ "bills": cx.call("grao:recurrences.list", json!([]))? })),
        "pessoas" => {
            let month = month_of(cx, args);
            let people = cx.call("grao:people.summary", json!([month]))?;
            Ok(json!({ "month": month, "people": people }))
        }
        "planejamento" => planning(cx, args),
        "simular_compra" => simulate(cx, args),
        "prever_pagamento_fatura" => {
            let date = args["date"].as_str().unwrap_or(&cx.today);
            cx.call(
                "grao:cards.previewPayment",
                json!([args["cardId"], args["amountCents"], date]),
            )
        }
        "verificar_dados" => Ok(json!({ "findings": cx.call("grao:repair.check", json!([]))? })),
        other => Err(Fail::new(format!("Ferramenta sem execução: {other}."))),
    }
}

fn month_of(cx: &Cx, args: &Value) -> String {
    args["month"]
        .as_str()
        .unwrap_or(month_key(&cx.today))
        .to_string()
}

fn records(cx: &Cx, args: &Value) -> Done {
    let archived = args["archived"].as_bool().unwrap_or(false);
    let wants = |what: &str| match args["include"].as_array() {
        Some(list) => list.iter().any(|v| v == what),
        None => what != "bancos",
    };
    let shown = |v: Value| -> Value {
        match v {
            Value::Array(items) => items
                .into_iter()
                .filter(|i| archived || i["archived"] != true)
                .collect(),
            other => other,
        }
    };
    let mut out = Map::new();
    if wants("contas") {
        out.insert(
            "accounts".into(),
            shown(cx.call("grao:accounts.list", json!([]))?),
        );
    }
    if wants("cartoes") {
        let cards = serde_json::to_value(list_cards(cx.db)?).unwrap_or_default();
        out.insert("cards".into(), shown(cards));
    }
    if wants("categorias") {
        out.insert(
            "categories".into(),
            shown(cx.call("grao:categories.list", json!([]))?),
        );
    }
    if wants("etiquetas") {
        out.insert(
            "tags".into(),
            cx.call("grao:tags.listWithUsage", json!([]))?,
        );
    }
    if wants("pessoas") {
        out.insert("people".into(), cx.call("grao:people.list", json!([]))?);
    }
    if wants("bancos") {
        let banks: Vec<Value> = crate::banks::banks()
            .iter()
            .map(|b| json!({ "id": b.id, "name": b.name }))
            .collect();
        out.insert("banks".into(), Value::Array(banks));
    }
    Ok(Value::Object(out))
}

/// Tudo o que casa com o filtro (a leitura das telas vem em páginas).
fn every_match(db: &Db, mut filter: TxFilter) -> Done<Vec<Transaction>> {
    filter.limit = Some(500);
    let mut rows = Vec::new();
    loop {
        filter.offset = Some(rows.len() as i64);
        let page = list_transactions(db, &filter)?;
        let last = page.rows.is_empty();
        rows.extend(page.rows);
        if last || rows.len() as i64 >= page.total {
            return Ok(rows);
        }
    }
}

fn search(cx: &Cx, args: &Value) -> Done {
    let mut filter = args.clone();
    let limit = args["limit"].as_u64().unwrap_or(50) as usize;
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    if let Some(o) = filter.as_object_mut() {
        o.remove("limit");
        o.remove("offset");
    }
    let filter = guards::tx_filter(Some(&filter))?;
    crate::repo::recurrences::generate_due(cx.db, &cx.today);
    let all = every_match(cx.db, filter)?;
    // Os totais de tudo o que casa: pagos e pendentes à parte, com o estorno no cartão abatendo as saídas.
    let (mut paid, mut pending) = ((0, 0), (0, 0));
    for t in &all {
        let sums = match t.status {
            TxStatus::Pago => &mut paid,
            TxStatus::Pendente => &mut pending,
        };
        match t.kind {
            TxKind::Despesa => sums.1 += t.amount_cents,
            TxKind::Receita if t.card_id.is_some() => sums.1 -= t.amount_cents,
            TxKind::Receita => sums.0 += t.amount_cents,
            TxKind::Transferencia => {}
        }
    }
    let rows: Vec<_> = all.iter().skip(offset).take(limit).collect();
    let next = offset + rows.len();
    let more = next < all.len() && !rows.is_empty();
    Ok(json!({
        "count": all.len(),
        "totals": {
            "incomeCents": paid.0, "expenseCents": paid.1,
            "pendingIncomeCents": pending.0, "pendingExpenseCents": pending.1,
        },
        "rows": rows,
        "nextOffset": more.then_some(next),
    }))
}

fn cards(cx: &Cx, args: &Value) -> Done {
    let mut out = json!({
        "cards": cx.call("grao:cards.list", json!([]))?,
        "installments": cx.call("grao:cards.installments", json!([]))?,
    });
    if !args["cardId"].is_null() {
        out["invoices"] = cx.call("grao:cards.invoices", json!([args["cardId"]]))?;
    }
    Ok(out)
}

fn planning(cx: &Cx, args: &Value) -> Done {
    let month = month_of(cx, args);
    if !crate::shared::validate::is_month_key(&month) {
        return Err(Fail::new("month: use AAAA-MM.").code("argumentos"));
    }
    let count = args["months"].as_i64().unwrap_or(6);
    let flows = cx.call("grao:planning.months", json!([month, count]))?;
    let (from, to) = month_bounds(&month);
    let spent = analysis::run(
        cx,
        &json!({ "from": from, "to": to, "groupBy": "categoria" }),
    )?;
    let mut budgets = cx.call("grao:budgets.list", json!([]))?;
    for b in budgets.as_array_mut().into_iter().flatten() {
        let groups = spent["groups"].as_array().into_iter().flatten();
        let used = groups
            .filter(|g| g["id"] == b["categoryId"])
            .find_map(|g| g["expenseCents"].as_i64())
            .unwrap_or(0);
        b["spentCents"] = json!(used);
        b["leftCents"] = json!(b["limitCents"].as_i64().unwrap_or(0) - used);
    }
    let goal = get_ui_setting(cx.db, "metaEconomia")?.and_then(|t| t.parse::<i64>().ok());
    Ok(json!({
        "month": month,
        "budgets": budgets,
        "accounts": cx.call("grao:goals.list", json!([]))?,
        "yields": cx.call("grao:goals.yields", json!([]))?,
        "monthlySavingsCents": goal,
        "months": flows,
    }))
}

/// Os números que uma compra pode mudar.
fn picture(cx: &Cx, card: &Value) -> Done<(Value, Value)> {
    let d = cx.call("grao:dashboard.get", json!(["mes", cx.today]))?;
    let mut now = json!({
        "totalCents": d["totalCents"],
        "accountsCents": d["accountsCents"],
        "cardsOwedCents": d["cardsOwedCents"],
        "cardsCommittedCents": d["cardsCommittedCents"],
        "monthToPayCents": d["monthToPayCents"],
    });
    if card.is_null() {
        return Ok((now, json!([])));
    }
    let cards = cx.call("grao:cards.list", json!([]))?;
    let found = cards
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["id"] == *card);
    if let Some(c) = found {
        now["availableLimitCents"] = c["position"]["availableCents"].clone();
    }
    Ok((now, cx.call("grao:cards.invoices", json!([card]))?))
}

fn simulate(cx: &Cx, args: &Value) -> Done {
    let (card, account) = (&args["cardId"], &args["accountId"]);
    if card.is_null() == account.is_null() {
        return Err(Fail::new("Informe cardId ou accountId, um dos dois.").code("argumentos"));
    }
    let date = args["date"].as_str().unwrap_or(&cx.today);
    if !is_tx_date(date) {
        return Err(Fail::new("date: use AAAA-MM-DD.").code("argumentos"));
    }
    let (before, invoices_before) = picture(cx, card)?;
    // Toda despesa tem categoria; nesta, que é desfeita, qualquer uma serve.
    let category = list_categories(cx.db)?
        .into_iter()
        .find(|c| c.kind == CategoryKind::Despesa && !c.archived)
        .map(|c| c.id);
    let mut entry = json!({
        "categoryId": category, "kind": "despesa", "date": date, "amountCents": args["amountCents"],
        "status": super::write::default_status(cx, date, !card.is_null()),
        "accountId": account, "cardId": card, "description": "Simulação",
    });
    if !args["installments"].is_null() {
        entry["installments"] = args["installments"].clone();
    }
    let (after, invoices_after) = cx.dry(|| {
        create_transaction(cx.db, &guards::transaction_input(Some(&entry))?)?;
        picture(cx, card)
    })?;
    let empty = Vec::new();
    let earlier = invoices_before.as_array().unwrap_or(&empty);
    let invoices: Vec<Value> = invoices_after
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .filter_map(|i| {
            let was = earlier
                .iter()
                .find(|b| b["closeMonth"] == i["closeMonth"])
                .and_then(|b| b["purchasesCents"].as_i64())
                .unwrap_or(0);
            let is = i["purchasesCents"].as_i64().unwrap_or(0);
            (is != was).then(|| {
                json!({
                    "closeMonth": i["closeMonth"], "dueDate": i["dueDate"], "state": i["state"],
                    "purchasesBeforeCents": was, "purchasesAfterCents": is, "addedCents": is - was,
                })
            })
        })
        .collect();
    // O efeito no livre de cada mês (e no aporte, se pedido). Num cartão, o mês é o do vencimento da fatura.
    let first = invoices
        .first()
        .and_then(|i| i["dueDate"].as_str())
        .map(|d| month_key(d).to_string())
        .filter(|m| m.as_str() >= month_key(&cx.today));
    let mut purchase = json!({
        "amountCents": args["amountCents"],
        "installments": args["installments"].as_i64().unwrap_or(1),
        "reduceContribution": !args["reduceContributionOf"].is_null(),
        "accountId": args["reduceContributionOf"],
    });
    if let Some(first) = first {
        purchase["firstMonth"] = json!(first);
    }
    let month = cx.call("grao:month.simulatePurchase", json!([purchase]))?;
    Ok(
        json!({ "saved": false, "before": before, "after": after, "invoices": invoices, "month": month }),
    )
}

/// Os campos de id e o nome que cada um ganha ao lado.
const NAMED: [(&str, &str, &str); 7] = [
    ("accountId", "accountName", "conta"),
    ("destAccountId", "destAccountName", "conta"),
    ("payAccountId", "payAccountName", "conta"),
    ("cardId", "cardName", "cartao"),
    ("destCardId", "destCardName", "cartao"),
    ("categoryId", "categoryName", "categoria"),
    ("personId", "personName", "pessoa"),
];

/// Põe o nome ao lado de cada id da resposta.
pub fn with_names(db: &Db, value: Value) -> Done {
    let mut names: HashMap<(&str, i64), String> = HashMap::new();
    names.extend(
        list_accounts(db)?
            .into_iter()
            .map(|a| (("conta", a.id), a.name)),
    );
    names.extend(
        list_cards(db)?
            .into_iter()
            .map(|c| (("cartao", c.id), c.name)),
    );
    names.extend(
        list_people(db)?
            .into_iter()
            .map(|p| (("pessoa", p.id), p.name)),
    );
    let categories = list_categories(db)?;
    for c in &categories {
        let parent = categories.iter().find(|p| Some(p.id) == c.parent_id);
        let name = match parent {
            Some(p) => format!("{} › {}", p.name, c.name),
            None => c.name.clone(),
        };
        names.insert(("categoria", c.id), name);
    }
    Ok(name_all(value, &names))
}

fn name_all(value: Value, names: &HashMap<(&str, i64), String>) -> Value {
    match value {
        Value::Array(items) => items.into_iter().map(|v| name_all(v, names)).collect(),
        Value::Object(fields) => {
            let mut out: Map<String, Value> = fields
                .into_iter()
                .map(|(k, v)| (k, name_all(v, names)))
                .collect();
            for (id, label, what) in NAMED {
                let name = out
                    .get(id)
                    .and_then(Value::as_i64)
                    .and_then(|i| names.get(&(what, i)));
                if let Some(name) = name {
                    out.entry(label).or_insert_with(|| json!(name));
                }
            }
            Value::Object(out)
        }
        other => other,
    }
}
