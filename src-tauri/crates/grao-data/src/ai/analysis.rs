//! `analisar_gastos`: entradas e saídas pagas somadas por um critério, com a mesma regra da tela Início (sem
//! transferências nem contas guardadas; o estorno no cartão abate o gasto).

use super::{Cx, Done, Fail};
use crate::core::summary::is_refund;
use crate::repo::accounts::list_accounts;
use crate::repo::cards::list_cards;
use crate::repo::categories::list_categories;
use crate::repo::people::list_people;
use crate::repo::transactions::all_transactions;
use crate::shared::dates::month_key;
use crate::shared::text::js_trim;
use crate::shared::types::{Category, CategoryKind, Transaction, TxKind, TxStatus};
use crate::views::{outside_saved, saved_accounts};
use serde_json::{json, Value};

/// Um grupo: a chave (id ou texto), o nome e as somas do período e do período de comparação.
struct Group {
    id: Value,
    name: String,
    now: Sums,
    before: Sums,
}

#[derive(Default, Clone, Copy)]
struct Sums {
    income: i64,
    expense: i64,
    count: i64,
}

impl Sums {
    fn add(&mut self, t: &Transaction) {
        if t.kind == TxKind::Despesa {
            self.expense += t.amount_cents;
        } else if is_refund(t.kind, t.card_id) {
            self.expense -= t.amount_cents;
        } else {
            self.income += t.amount_cents;
        }
        self.count += 1;
    }
}

/// A categoria em que o lançamento conta, ou `None` ("Sem categoria"): um estorno só conta numa de despesa.
fn category_of<'a>(t: &Transaction, cats: &'a [Category], main: bool) -> Option<&'a Category> {
    let find = |id: i64| cats.iter().find(|c| c.id == id);
    let spending = t.kind == TxKind::Despesa || is_refund(t.kind, t.card_id);
    let own = t
        .category_id
        .and_then(find)
        .filter(|c| (c.kind == CategoryKind::Despesa) == spending)?;
    match own.parent_id.and_then(find) {
        Some(parent) if main => Some(parent),
        _ => Some(own),
    }
}

fn named(id: Option<i64>, name: Option<&str>, none: &str) -> (Value, String) {
    match id {
        Some(id) => (json!(id), name.unwrap_or("?").to_string()),
        None => (Value::Null, none.to_string()),
    }
}

pub fn run(cx: &Cx, args: &Value) -> Done {
    let day = |key: &str| args[key].as_str();
    let range = |from: &str, to: &str| -> Done<(String, String)> {
        let (Some(a), Some(b)) = (day(from), day(to)) else {
            return Err(Fail::new(format!("Informe {from} e {to} juntos.")).code("argumentos"));
        };
        let valid = crate::shared::dates::is_iso_date(a) && crate::shared::dates::is_iso_date(b);
        if !valid || a > b {
            return Err(Fail::new(format!(
                "{from} e {to} precisam ser datas AAAA-MM-DD, com {from} antes de {to}."
            ))
            .code("argumentos"));
        }
        Ok((a.to_string(), b.to_string()))
    };
    let now = range("from", "to")?;
    let before = if day("compareFrom").is_some() || day("compareTo").is_some() {
        Some(range("compareFrom", "compareTo")?)
    } else {
        None
    };
    // As cobranças vencidas entram antes de somar, como nas telas.
    crate::repo::recurrences::generate_due(cx.db, &cx.today);
    let cats = list_categories(cx.db)?;
    let accounts = list_accounts(cx.db)?;
    let cards = list_cards(cx.db)?;
    let people = list_people(cx.db)?;
    let txs = outside_saved(&all_transactions(cx.db)?, &saved_accounts(cx.db)?);
    let by = args["groupBy"].as_str().unwrap_or("categoria");
    let id = |key: &str| args[key].as_i64();
    let tag = args["tag"].as_str().map(|t| js_trim(t).to_lowercase());

    let keys = |t: &Transaction| -> Vec<(Value, String)> {
        match by {
            "categoria" | "subcategoria" => {
                let c = category_of(t, &cats, by == "categoria");
                vec![named(
                    c.map(|c| c.id),
                    c.map(|c| c.name.as_str()),
                    "Sem categoria",
                )]
            }
            "mes" => {
                let month = month_key(&t.date).to_string();
                vec![(json!(month), month)]
            }
            "conta" => {
                let a = accounts.iter().find(|a| Some(a.id) == t.account_id);
                vec![named(t.account_id, a.map(|a| a.name.as_str()), "No cartão")]
            }
            "cartao" => {
                let c = cards.iter().find(|c| Some(c.id) == t.card_id);
                vec![named(
                    t.card_id,
                    c.map(|c| c.name.as_str()),
                    "Fora do cartão",
                )]
            }
            "pessoa" => {
                let p = people.iter().find(|p| Some(p.id) == t.person_id);
                vec![named(
                    t.person_id,
                    p.map(|p| p.name.as_str()),
                    "Sem pessoa (de quem usa o Grão)",
                )]
            }
            _ if t.tags.is_empty() => vec![(Value::Null, "Sem etiqueta".into())],
            _ => t.tags.iter().map(|g| (json!(g), g.clone())).collect(),
        }
    };
    let wanted = |t: &Transaction| {
        let in_category = |c: i64| {
            t.category_id == Some(c)
                || cats
                    .iter()
                    .any(|k| Some(k.id) == t.category_id && k.parent_id == Some(c))
        };
        t.status == TxStatus::Pago
            && t.kind != TxKind::Transferencia
            && id("accountId").is_none_or(|a| t.account_id == Some(a))
            && id("cardId").is_none_or(|c| t.card_id == Some(c))
            && id("personId").is_none_or(|p| t.person_id == Some(p))
            && id("categoryId").is_none_or(in_category)
            && tag
                .as_ref()
                .is_none_or(|g| t.tags.iter().any(|x| x.to_lowercase() == *g))
    };
    let within = |t: &Transaction, r: &(String, String)| t.date >= r.0 && t.date <= r.1;

    let mut groups: Vec<Group> = Vec::new();
    let mut total = Group {
        id: Value::Null,
        name: String::new(),
        now: Sums::default(),
        before: Sums::default(),
    };
    for t in txs.iter().filter(|t| wanted(t)) {
        let (in_now, in_before) = (
            within(t, &now),
            before.as_ref().is_some_and(|b| within(t, b)),
        );
        if !in_now && !in_before {
            continue;
        }
        let add = |g: &mut Group| {
            if in_now {
                g.now.add(t);
            }
            if in_before {
                g.before.add(t);
            }
        };
        add(&mut total);
        for (key, name) in keys(t) {
            let at = groups.iter().position(|g| g.id == key).unwrap_or_else(|| {
                groups.push(Group {
                    id: key,
                    name,
                    now: Sums::default(),
                    before: Sums::default(),
                });
                groups.len() - 1
            });
            add(&mut groups[at]);
        }
    }
    if by == "mes" {
        groups.sort_by(|a, b| a.name.cmp(&b.name));
    } else {
        groups.sort_by_key(|g| std::cmp::Reverse((g.now.expense, g.now.income)));
    }
    let show = |g: &Group| {
        let mut v = json!({
            "expenseCents": g.now.expense,
            "incomeCents": g.now.income,
            "count": g.now.count,
        });
        if before.is_some() {
            v["previousExpenseCents"] = json!(g.before.expense);
            v["previousIncomeCents"] = json!(g.before.income);
            v["expenseChangeCents"] = json!(g.now.expense - g.before.expense);
            v["incomeChangeCents"] = json!(g.now.income - g.before.income);
        }
        v
    };
    let rows: Vec<Value> = groups
        .iter()
        .map(|g| {
            let mut v = show(g);
            v["id"] = g.id.clone();
            v["name"] = json!(g.name);
            v
        })
        .collect();
    Ok(json!({ "groupBy": by, "total": show(&total), "groups": rows }))
}
