//! As ferramentas que gravam. [`run`] já roda dentro de uma transação: qualquer `Err` desfaz tudo. [`destroy`] roda
//! duas vezes, uma na prévia (desfeita) e outra na confirmação.

use super::money::brl;
use super::{Cx, Done, Fail, Outcome, Undo};
use crate::core::recurrence::{amount_on, occurrences, Schedule};
use crate::repo::maintenance::LEFTOVERS;
use crate::repo::recurrences::{list_recurrences, restore_recurrence};
use crate::repo::settings::{get_setting, set_setting};
use crate::repo::transactions::{
    get_transaction, list_transactions, remove_group, remove_transaction, restore_leftovers,
    restore_many,
};
use crate::repo::AppError;
use crate::shared::dates::{add_days, is_tx_date};
use crate::shared::types::{RecurrenceUnit, RecurrenceView, Transaction, TxFilter, TxKind};
use serde_json::{json, Map, Value};

/// Onde ficam os pedidos já atendidos (a tela nunca lê nem grava chaves `interno.*`).
const REQUESTS_KEY: &str = "interno.ia.pedidos";
const REQUEST_SECONDS: u64 = 24 * 60 * 60;
const REQUEST_ID_MAX: usize = 100;
/// Quantos itens a prévia mostra.
const SAMPLE: usize = 10;

pub fn run(cx: &Cx, name: &str, args: &Value, undo: Option<&Undo>) -> Done {
    match name {
        "lancar" => once(cx, name, args, || launch(cx, args)),
        "alterar_lancamento" => {
            let id = int(args, "id")?;
            let entry = changed_entry(cx, id, &args["changes"])?;
            let saved = cx.call("grao:transactions.update", json!([id, entry]))?;
            Ok(json!({ "transaction": saved }))
        }
        "mover_para_fatura" => {
            let step = if args["direction"] == "anterior" {
                -1
            } else {
                1
            };
            let moved = cx.call("grao:transactions.move", json!([args["id"], step]))?;
            Ok(json!({ "moved": moved }))
        }
        "pagar_fatura" => once(cx, name, args, || pay(cx, args)),
        "salvar_conta" => save(cx, args, "accounts", "account", &["name", "type"], |o| {
            o.entry("initialBalanceCents").or_insert(json!(0));
        }),
        "salvar_cartao" => save(
            cx,
            args,
            "cards",
            "card",
            &["name", "limitCents", "closingDay", "dueDay"],
            |_| {},
        ),
        "salvar_categoria" => save_category(cx, args),
        "salvar_pessoa" => {
            let person = if args["id"].is_null() {
                cx.call("grao:people.create", json!([args["name"]]))?
            } else {
                cx.call("grao:people.rename", json!([args["id"], args["name"]]))?
            };
            Ok(json!({ "person": person }))
        }
        "renomear_etiqueta" => {
            cx.call("grao:tags.rename", json!([args["name"], args["newName"], false]))
                .map_err(|f| {
                    if f.codes == ["existe"] {
                        Fail::new("Já existe uma etiqueta com o nome novo. Para juntar as duas, use juntar_etiquetas.")
                            .code("existe")
                    } else {
                        f
                    }
                })?;
            Ok(json!({ "name": args["newName"] }))
        }
        "salvar_conta_fixa" => bill(cx, args),
        "quitar_conta_fixa" => {
            let pay = json!({
                "date": args["date"].as_str().unwrap_or(&cx.today),
                "accountId": args["accountId"],
            });
            let paid = cx.call(
                "grao:recurrences.settle",
                json!([args["id"], args["occurrenceDate"], pay]),
            )?;
            Ok(json!({ "transaction": paid }))
        }
        "definir_planejamento" => plan(cx, args),
        "lancar_rendimento" => {
            let saved = cx.call(
                "grao:goals.launchYield",
                json!([args["accountId"], args["month"]]),
            )?;
            Ok(json!({ "transaction": saved }))
        }
        "desfazer" => restore(cx, undo),
        other => Err(Fail::new(format!("Ferramenta sem execução: {other}."))),
    }
}

fn wrong(message: impl Into<String>) -> Fail {
    Fail::new(message).code("argumentos")
}

fn int(args: &Value, key: &str) -> Done<i64> {
    args[key]
        .as_i64()
        .ok_or_else(|| wrong(format!("{key}: campo obrigatório.")))
}

/// Exige os campos `keys` nesta operação (o formato geral não sabe que eles dependem de outro campo).
fn need(args: &Value, keys: &[&str], when: &str) -> Done<()> {
    for key in keys {
        if args[key].is_null() {
            let shown = key.replace("Cents", "Reais");
            return Err(wrong(format!("{shown}: campo obrigatório {when}.")));
        }
    }
    Ok(())
}

fn find(cx: &Cx, id: i64) -> Done<Transaction> {
    Ok(get_transaction(cx.db, id)?.ok_or(AppError::NotFound("Lançamento"))?)
}

/// A situação de um lançamento que não a informa: no cartão é sempre pago; na conta, pago até hoje.
pub fn default_status(cx: &Cx, date: &str, on_card: bool) -> &'static str {
    if on_card || date <= cx.today.as_str() {
        "pago"
    } else {
        "pendente"
    }
}

/// O pedido `requestId` só grava uma vez em 24 horas. O registro vai na mesma transação dos lançamentos.
fn once(cx: &Cx, tool: &str, args: &Value, act: impl FnOnce() -> Done<(Value, Vec<i64>)>) -> Done {
    let Some(id) = args["requestId"].as_str() else {
        return Ok(act()?.0);
    };
    if id.trim().is_empty() || id.chars().count() > REQUEST_ID_MAX {
        return Err(wrong(format!(
            "requestId: de 1 a {REQUEST_ID_MAX} caracteres."
        )));
    }
    let mut print = args.clone();
    if let Some(o) = print.as_object_mut() {
        o.remove("requestId");
        o.remove("acceptDuplicates");
    }
    let print = format!("{:016x}", fnv(&format!("{tool}{print}")));
    let stored = get_setting(cx.db, REQUESTS_KEY)?.unwrap_or_default();
    let mut known: Vec<Value> = serde_json::from_str(&stored).unwrap_or_default();
    known.retain(|r| {
        let at = r["at"].as_u64().unwrap_or(0);
        cx.unix >= at && cx.unix - at < REQUEST_SECONDS
    });
    if let Some(done) = known.iter().find(|r| r["id"] == id) {
        if done["print"] != print.as_str() {
            return Err(Fail::new(
                "Este requestId já foi usado num pedido diferente. Use outro identificador.",
            )
            .code("pedido"));
        }
        let mut rows = Vec::new();
        for tx in done["ids"].as_array().into_iter().flatten() {
            if let Some(t) = get_transaction(cx.db, tx.as_i64().unwrap_or(0))? {
                rows.push(t);
            }
        }
        return Ok(json!({ "alreadyDone": true, "created": rows }));
    }
    let (value, ids) = act()?;
    known.push(json!({ "id": id, "at": cx.unix, "print": print, "ids": ids }));
    set_setting(cx.db, REQUESTS_KEY, &Value::Array(known).to_string())?;
    Ok(value)
}

/// FNV-1a de 64 bits: o mesmo resultado em qualquer versão do app.
fn fnv(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    })
}

fn launch(cx: &Cx, args: &Value) -> Done<(Value, Vec<i64>)> {
    let empty = Vec::new();
    let items = args["items"].as_array().unwrap_or(&empty);
    let at = |i: usize, f: Fail| {
        Fail {
            message: format!(
                "Item {} da lista: {} Nenhum item foi gravado.",
                i + 1,
                f.message
            ),
            ..f
        }
        .with("item", json!(i))
    };
    // Os parecidos são procurados antes de gravar qualquer um: dois iguais no mesmo pedido não são repetição.
    if args["acceptDuplicates"] != true {
        let mut similar = Vec::new();
        for (i, item) in items.iter().enumerate() {
            let date = item["date"].as_str().unwrap_or_default();
            if !is_tx_date(date) {
                return Err(at(i, wrong("date: use uma data real, AAAA-MM-DD.")));
            }
            for t in alike(cx, item, date)? {
                similar.push(json!({ "item": i, "existing": t }));
            }
        }
        if !similar.is_empty() {
            return Err(Fail::new("Já existe lançamento parecido (mesmo valor, tipo e conta ou cartão, a até um dia de diferença). Nada foi gravado. Mostre à pessoa; se não for repetido, chame de novo com acceptDuplicates true.")
                .code("duplicado")
                .with("similar", Value::Array(similar)));
        }
    }
    let mut created = Vec::new();
    let mut ids = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let mut entry = item.clone();
        if entry["status"].is_null() {
            let date = item["date"].as_str().unwrap_or_default();
            entry["status"] = json!(default_status(cx, date, !item["cardId"].is_null()));
        }
        let saved = cx
            .call("grao:transactions.create", json!([entry]))
            .map_err(|f| at(i, f))?;
        ids.extend(saved["id"].as_i64());
        created.push(saved);
    }
    Ok((json!({ "created": created }), ids))
}

/// Os lançamentos parecidos com `item`: mesmo valor, tipo e conta ou cartão, a até um dia de diferença. Numa compra
/// parcelada, o valor comparado é o total das parcelas.
fn alike(cx: &Cx, item: &Value, date: &str) -> Done<Vec<Transaction>> {
    let id = |key: &str| item[key].as_i64();
    let mut st = cx.db.conn().prepare(
        "SELECT id FROM transactions t
          WHERE kind = ?1 AND account_id IS ?2 AND card_id IS ?3 AND dest_account_id IS ?4
            AND date BETWEEN ?5 AND ?6
            AND COALESCE(installment_number, 1) = 1
            AND COALESCE(installment_count, 1) = ?7
            AND ?8 = CASE WHEN installment_group IS NULL THEN amount_cents ELSE
              (SELECT SUM(amount_cents) FROM transactions g WHERE g.installment_group = t.installment_group) END
          ORDER BY id LIMIT 5",
    )?;
    let rows = st.query_map(
        rusqlite::params![
            item["kind"].as_str(),
            id("accountId"),
            id("cardId"),
            id("destAccountId"),
            add_days(date, -1),
            add_days(date, 1),
            id("installments").unwrap_or(1),
            id("amountCents"),
        ],
        |r| r.get::<_, i64>(0),
    )?;
    let ids = rows.collect::<rusqlite::Result<Vec<i64>>>()?;
    ids.into_iter().map(|id| find(cx, id)).collect()
}

fn pay(cx: &Cx, args: &Value) -> Done<(Value, Vec<i64>)> {
    let date = args["date"].as_str().unwrap_or(&cx.today);
    if !is_tx_date(date) {
        return Err(wrong("date: use uma data real, AAAA-MM-DD."));
    }
    if args["acceptDuplicates"] != true {
        let filter = TxFilter {
            invoice_id: Some(int(args, "invoiceId")?),
            kind: Some(TxKind::Transferencia),
            from: Some(add_days(date, -1)),
            to: Some(add_days(date, 1)),
            ..TxFilter::default()
        };
        let mut same = list_transactions(cx.db, &filter)?.rows;
        same.retain(|t| Some(t.amount_cents) == args["amountCents"].as_i64());
        if !same.is_empty() {
            return Err(Fail::new("Esta fatura já tem um pagamento de mesmo valor a até um dia de diferença. Nada foi gravado. Mostre à pessoa; se não for repetido, chame de novo com acceptDuplicates true.")
                .code("duplicado")
                .with("similar", json!(same)));
        }
    }
    let payment = json!({
        "cardId": args["cardId"], "invoiceId": args["invoiceId"], "accountId": args["accountId"],
        "amountCents": args["amountCents"], "date": date,
    });
    let saved = cx.call("grao:cards.pay", json!([payment]))?;
    let ids = saved["id"].as_i64().into_iter().collect();
    Ok((json!({ "created": [saved] }), ids))
}

/// O lançamento `id` como a tela o reenviaria, com os campos de `changes` por cima. Trocar de conta para cartão (ou
/// o contrário) limpa o outro lado.
fn changed_entry(cx: &Cx, id: i64, changes: &Value) -> Done {
    let changes = changes.as_object().cloned().unwrap_or_default();
    if changes.is_empty() {
        return Err(wrong("changes: informe ao menos um campo."));
    }
    let stored = serde_json::to_value(find(cx, id)?).unwrap_or_default();
    let mut entry = Map::new();
    for key in [
        "kind",
        "status",
        "date",
        "amountCents",
        "accountId",
        "cardId",
        "destAccountId",
        "categoryId",
        "description",
        "notes",
        "tags",
    ] {
        entry.insert(key.into(), stored[key].clone());
    }
    other_side(&changes, &mut entry);
    entry.extend(changes);
    Ok(Value::Object(entry))
}

fn other_side(changes: &Map<String, Value>, entry: &mut Map<String, Value>) {
    let given = |key: &str| changes.get(key).is_some_and(|v| !v.is_null());
    if given("cardId") {
        entry.insert("accountId".into(), Value::Null);
    } else if given("accountId") {
        entry.insert("cardId".into(), Value::Null);
    }
}

/// Cria (sem `id`) ou edita um cadastro pelos canais `create` e `update` do grupo.
fn save(
    cx: &Cx,
    args: &Value,
    group: &str,
    label: &str,
    needed: &[&str],
    defaults: impl FnOnce(&mut Map<String, Value>),
) -> Done {
    let mut fields = args.as_object().cloned().unwrap_or_default();
    let saved = match fields.remove("id").filter(|v| !v.is_null()) {
        Some(id) => {
            if fields.is_empty() {
                return Err(wrong("Informe ao menos um campo para mudar."));
            }
            cx.call(&format!("grao:{group}.update"), json!([id, fields]))?
        }
        None => {
            need(args, needed, "ao criar")?;
            if fields.contains_key("archived") {
                return Err(wrong("archived: só vale com id."));
            }
            defaults(&mut fields);
            cx.call(&format!("grao:{group}.create"), json!([fields]))?
        }
    };
    let mut out = Map::new();
    out.insert(label.into(), saved);
    Ok(Value::Object(out))
}

/// Arquivar passa pelo canal próprio, que leva as subcategorias junto.
fn save_category(cx: &Cx, args: &Value) -> Done {
    let mut args = args.clone();
    let editing = !args["id"].is_null();
    if editing && !args["kind"].is_null() {
        return Err(wrong("kind: o tipo de uma categoria não muda. Crie outra."));
    }
    let archived = args
        .as_object_mut()
        .filter(|_| editing)
        .and_then(|o| o.remove("archived"));
    let id = args["id"].clone();
    let only_archive = archived.is_some() && args.as_object().is_some_and(|o| o.len() == 1);
    let mut out = if only_archive {
        json!({})
    } else {
        save(
            cx,
            &args,
            "categories",
            "category",
            &["name", "kind"],
            |_| {},
        )?
    };
    if let Some(archived) = archived {
        cx.call("grao:categories.setArchived", json!([id, archived]))?;
        let all = cx.call("grao:categories.list", json!([]))?;
        let found = all.as_array().into_iter().flatten().find(|c| c["id"] == id);
        out["category"] = found.cloned().unwrap_or_default();
    }
    Ok(out)
}

fn stored_bill(cx: &Cx, args: &Value) -> Done<RecurrenceView> {
    let id = int(args, "id")?;
    list_recurrences(cx.db, &cx.today)?
        .into_iter()
        .find(|r| r.recurrence.id == id)
        .ok_or_else(|| AppError::NotFound("Conta fixa").into())
}

const BILL_FIELDS: [&str; 14] = [
    "kind",
    "accountId",
    "cardId",
    "destAccountId",
    "categoryId",
    "description",
    "notes",
    "unit",
    "every",
    "startDate",
    "endDate",
    "auto",
    "personId",
    "businessDay",
];

/// Os campos que valem para a conta fixa, dos argumentos.
fn bill_changes(args: &Value) -> Map<String, Value> {
    BILL_FIELDS
        .iter()
        .filter_map(|k| Some(((*k).to_string(), args.get(*k)?.clone())))
        .collect()
}

/// A conta fixa guardada com as mudanças por cima, no formato dos canais.
fn bill_with(stored: &RecurrenceView, changes: Map<String, Value>) -> Map<String, Value> {
    let now = serde_json::to_value(&stored.recurrence).unwrap_or_default();
    let mut input: Map<String, Value> = BILL_FIELDS
        .iter()
        .filter_map(|k| Some(((*k).to_string(), now.get(*k)?.clone())))
        .collect();
    other_side(&changes, &mut input);
    // Um dia útil só existe no mensal.
    if changes.get("unit").is_some_and(|u| u != "mes") {
        input.insert("businessDay".into(), Value::Null);
    }
    input.extend(changes);
    input
}

fn bill(cx: &Cx, args: &Value) -> Done {
    let action = args["action"].as_str().unwrap_or_default();
    let id = &args["id"];
    let when = format!("para {action}");
    let needs = |keys: &[&str]| need(args, keys, &when);
    let saved = match action {
        "criar" => {
            needs(&["kind", "description", "amountCents", "unit", "startDate"])?;
            let mut input = bill_changes(args);
            input.insert("amountCents".into(), args["amountCents"].clone());
            input.entry("every").or_insert(json!(1));
            input.entry("auto").or_insert(json!(false));
            cx.call("grao:recurrences.create", json!([input]))?
        }
        "editar" => {
            needs(&["id"])?;
            if !args["amountCents"].is_null() {
                return Err(wrong("amountReais: para mudar o valor, use mudar_valor."));
            }
            let changes = bill_changes(args);
            if changes.is_empty() {
                return Err(wrong("Informe ao menos um campo para mudar."));
            }
            let input = bill_with(&stored_bill(cx, args)?, changes);
            cx.call("grao:recurrences.update", json!([id, input]))?
        }
        "pausar" | "retomar" => {
            needs(&["id"])?;
            cx.call(
                "grao:recurrences.setPaused",
                json!([id, action == "pausar"]),
            )?
        }
        "encerrar" => {
            needs(&["id"])?;
            if args.get("lastDate").is_none() {
                return Err(wrong(
                    "lastDate: campo obrigatório para encerrar (null reativa).",
                ));
            }
            cx.call("grao:recurrences.end", json!([id, args["lastDate"]]))?
        }
        "mudar_valor" => {
            needs(&["id", "amountCents", "startDate"])?;
            cx.call(
                "grao:recurrences.changeAmount",
                json!([id, args["startDate"], args["amountCents"]]),
            )?
        }
        "mudar_dia" => {
            needs(&["id", "startDate"])?;
            move_bill(cx, args)?
        }
        "repetir_lancamento" => {
            needs(&["transactionId"])?;
            let auto = args["auto"].as_bool().unwrap_or(false);
            cx.call(
                "grao:recurrences.fromTransaction",
                json!([args["transactionId"], auto]),
            )?
        }
        "voltar_a_cobrar" => {
            needs(&["id"])?;
            cx.call("grao:recurrences.repair", json!([id]))?
        }
        other => return Err(wrong(format!("action desconhecida: {other}."))),
    };
    let all = cx.call("grao:recurrences.list", json!([]))?;
    let shown = all
        .as_array()
        .into_iter()
        .flatten()
        .find(|r| r["id"] == saved["id"]);
    Ok(json!({ "bill": shown.unwrap_or(&saved) }))
}

/// "Mudar o dia ou onde cobra", como a tela faz (`movePlan.ts`): sem nenhuma cobrança feita, a mesma conta fixa muda;
/// senão a antiga para (ontem; hoje, se a de hoje já entrou ou se ela não é de todo mês) e uma nova continua.
fn move_bill(cx: &Cx, args: &Value) -> Done {
    let stored = stored_bill(cx, args)?;
    let r = &stored.recurrence;
    let start = args["startDate"].as_str().unwrap_or_default();
    if !is_tx_date(start) {
        return Err(wrong("startDate: use uma data real, AAAA-MM-DD."));
    }
    let mut input = bill_with(&stored, bill_changes(args));
    let through = r.generated_through.as_deref();
    let charged = through.is_some_and(|g| g >= r.start_date.as_str());
    if !charged {
        return cx.call("grao:recurrences.update", json!([r.id, input]));
    }
    let today = cx.today.as_str();
    let monthly = r.unit == RecurrenceUnit::Mes && r.every == 1;
    let charged_today = through.is_some_and(|g| g >= today)
        && !occurrences(&Schedule::from(r), today, today).is_empty();
    let last = if charged_today || !monthly {
        today.to_string()
    } else {
        add_days(today, -1)
    };
    if start <= last.as_str() {
        return Err(wrong(format!(
            "startDate: a primeira cobrança no dia novo precisa ser depois de {last}."
        )));
    }
    let amount = args["amountCents"]
        .as_i64()
        .unwrap_or_else(|| amount_on(&r.amounts, start));
    input.insert("amountCents".into(), json!(amount));
    // As mudanças de valor já marcadas para depois do início passam para a nova.
    let steps: Vec<_> = r
        .amounts
        .iter()
        .filter(|a| a.from_date.as_str() > start)
        .collect();
    cx.call(
        "grao:recurrences.move",
        json!([r.id, { "lastDate": last, "input": input, "steps": steps }]),
    )
}

fn plan(cx: &Cx, args: &Value) -> Done {
    if args.as_object().is_none_or(Map::is_empty) {
        return Err(wrong("Informe budgets, accounts ou monthlySavingsReais."));
    }
    for b in args["budgets"].as_array().into_iter().flatten() {
        cx.call(
            "grao:budgets.set",
            json!([b["categoryId"], b["limitCents"]]),
        )?;
    }
    for a in args["accounts"].as_array().into_iter().flatten() {
        let mut patch = a.clone();
        if let Some(o) = patch.as_object_mut() {
            o.remove("accountId");
        }
        cx.call("grao:goals.set", json!([a["accountId"], patch]))?;
    }
    if let Some(goal) = args.get("monthlySavingsCents") {
        if goal.as_i64().is_some_and(|g| g <= 0) {
            return Err(wrong(
                "monthlySavingsReais: precisa ser maior que zero (null limpa).",
            ));
        }
        let text = goal.as_i64().map(|g| g.to_string()).unwrap_or_default();
        cx.call("grao:settings.set", json!(["metaEconomia", text]))?;
    }
    super::read::run(cx, "planejamento", &json!({}))
}

fn restore(cx: &Cx, undo: Option<&Undo>) -> Done {
    match undo {
        None => Err(Fail::new("Não há exclusão da IA para desfazer desde que o Grão abriu.")
            .code("nada-a-desfazer")),
        Some(Undo::Never(what)) => Err(Fail::new(format!(
            "A última exclusão da IA foi de {what}, que não volta por aqui. A pessoa pode restaurar a cópia de antes da IA em Configurações › Backup."
        ))
        .code("sem-volta")),
        Some(Undo::Rows(rows)) => Ok(json!({ "restored": restore_many(cx.db, rows)? })),
        Some(Undo::Leftovers(rows)) => Ok(json!({ "restored": restore_leftovers(cx.db, rows)? })),
        Some(Undo::Recurrence(removal)) => Ok(json!({
            "bill": restore_recurrence(cx.db, removal)?,
            "restored": removal.removed.len(),
        })),
    }
}

// ---- Com confirmação ----

fn br_date(date: &str) -> String {
    let parts: Vec<&str> = date.split('-').collect();
    match parts.as_slice() {
        [y, m, d] => format!("{d}/{m}/{y}"),
        _ => date.to_string(),
    }
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// "Mercado (R$ 50,00 em 12/12/2026)".
fn entry_words(t: &Transaction) -> String {
    let name = if t.description.trim().is_empty() {
        "Sem descrição"
    } else {
        t.description.trim()
    };
    format!("{name} ({} em {})", brl(t.amount_cents), br_date(&t.date))
}

/// Os três primeiros por extenso e quantos faltam.
fn listing(rows: &[Transaction]) -> String {
    let mut words: Vec<String> = rows.iter().take(3).map(entry_words).collect();
    if rows.len() > 3 {
        words.push(format!("e mais {}", rows.len() - 3));
    }
    words.join(", ")
}

/// Os primeiros itens e os totais, para a prévia.
fn sample(rows: &[Transaction]) -> Value {
    json!({
        "count": rows.len(),
        "sumCents": rows.iter().map(|t| t.amount_cents).sum::<i64>(),
        "items": rows.iter().take(SAMPLE).collect::<Vec<_>>(),
    })
}

pub fn destroy(cx: &Cx, name: &str, args: &Value) -> Done<Outcome> {
    match name {
        "alterar_parcelas" => {
            let id = int(args, "id")?;
            let before = find(cx, id)?;
            let entry = changed_entry(cx, id, &args["changes"])?;
            let after = cx.call("grao:transactions.updateGroup", json!([id, entry]))?;
            let n = after.as_array().map_or(0, Vec::len);
            Ok(Outcome {
                message: format!(
                    "Mudar {} a partir de {}.",
                    plural(n, "parcela", "parcelas"),
                    entry_words(&before)
                ),
                affected: json!([before, after]),
                preview: json!({ "from": before, "after": after }),
                result: json!({ "updated": after }),
                undo: None,
            })
        }
        "excluir_lancamentos" => delete_entries(cx, args),
        "excluir_conta_fixa" => {
            let stored = stored_bill(cx, args)?;
            let (pending, paid) = (args["deletePending"] == true, args["deletePaid"] == true);
            let gone = cx.call(
                "grao:recurrences.remove",
                json!([args["id"], pending, paid]),
            )?;
            let removal: crate::shared::types::RecurrenceRemoval =
                serde_json::from_value(gone.clone())
                    .map_err(|e| AppError::Internal(e.to_string()))?;
            let rows = &removal.removed;
            let mut message = format!("Excluir a conta fixa {}", stored.recurrence.description);
            if rows.is_empty() {
                message.push_str(". Os lançamentos dela ficam.");
            } else {
                message.push_str(&format!(
                    " e {}: {}.",
                    plural(rows.len(), "lançamento dela", "lançamentos dela"),
                    listing(rows)
                ));
            }
            Ok(Outcome {
                message,
                preview: json!({
                    "bill": stored,
                    "deletedTransactions": sample(rows),
                    "keptTransactions": removal.unlinked.len(),
                }),
                result: json!({ "deleted": true, "deletedTransactions": rows.len() }),
                affected: gone,
                undo: Some(Undo::Recurrence(Box::new(removal))),
            })
        }
        "excluir_categoria" => {
            let id = &args["id"];
            let all = cx.call("grao:categories.list", json!([]))?;
            let named = |id: &Value| {
                let found = all
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|c| c["id"] == *id);
                found.cloned().unwrap_or_default()
            };
            let (category, target) = (named(id), named(&args["moveToId"]));
            let usage = cx.call("grao:categories.usage", json!([id]))?;
            let call = if args["moveToId"].is_null() {
                json!([id])
            } else {
                json!([id, args["moveToId"]])
            };
            cx.call("grao:categories.remove", call)?;
            let mut message = format!(
                "Excluir a categoria {}",
                category["name"].as_str().unwrap_or("?")
            );
            if let Some(to) = target["name"].as_str() {
                message.push_str(&format!(
                    " e passar para {to}: {} lançamentos, {} subcategorias e {} contas fixas",
                    usage["transactions"], usage["children"], usage["recurrences"]
                ));
            }
            message.push_str(". Isto não volta com desfazer.");
            let preview = json!({ "category": category, "moveTo": target, "usage": usage });
            Ok(Outcome {
                message,
                affected: preview.clone(),
                preview,
                result: json!({ "deleted": true }),
                undo: Some(Undo::Never("uma categoria")),
            })
        }
        "excluir_etiqueta" => {
            let gone = cx.call("grao:tags.remove", json!([args["name"]]))?;
            Ok(Outcome {
                message: format!(
                    "Tirar a etiqueta {} de {} lançamentos. Os lançamentos ficam. Isto não volta com desfazer.",
                    args["name"].as_str().unwrap_or("?"),
                    gone["count"]
                ),
                affected: gone.clone(),
                preview: gone.clone(),
                result: gone,
                undo: Some(Undo::Never("uma etiqueta")),
            })
        }
        "juntar_etiquetas" => {
            let tags = cx.call("grao:tags.listWithUsage", json!([]))?;
            let (from, into) = (&args["name"], &args["intoName"]);
            let joined = cx.call("grao:tags.rename", json!([from, into, true]))?;
            if joined["merged"] != true {
                return Err(wrong(
                    "intoName: essa etiqueta não existe. Para só trocar o nome, use renomear_etiqueta.",
                ));
            }
            let count = |name: &Value| {
                let wanted = name.as_str().unwrap_or_default().trim().to_lowercase();
                let mut all = tags.as_array().into_iter().flatten();
                all.find(|t| {
                    t["name"]
                        .as_str()
                        .is_some_and(|n| n.to_lowercase() == wanted)
                })
                .map_or(json!(0), |t| t["count"].clone())
            };
            let affected = json!({ "name": count(from), "intoName": count(into) });
            Ok(Outcome {
                message: format!(
                    "Juntar a etiqueta {} ({} lançamentos) em {}. Isto não volta com desfazer.",
                    from.as_str().unwrap_or("?"),
                    affected["name"],
                    into.as_str().unwrap_or("?")
                ),
                preview: json!({ "transactions": affected.clone() }),
                affected,
                result: json!({ "merged": true }),
                undo: Some(Undo::Never("uma etiqueta")),
            })
        }
        "excluir_pessoa" => {
            let id = &args["id"];
            let payments = args["deletePayments"] == true;
            let people = cx.call("grao:people.list", json!([]))?;
            let person = people
                .as_array()
                .into_iter()
                .flatten()
                .find(|p| p["id"] == *id);
            let person = person.cloned().unwrap_or_default();
            let usage = cx.call("grao:people.usage", json!([id]))?;
            let gone = cx.call("grao:people.remove", json!([id, payments]))?;
            let kept = if payments {
                "apagados"
            } else {
                "mantidos como receitas comuns"
            };
            let preview = json!({ "person": person, "usage": usage });
            Ok(Outcome {
                message: format!(
                    "Excluir a pessoa {}: {} despesas e {} contas fixas dela passam a ser de quem usa o Grão, e {} pagamentos são {kept}. Isto não volta com desfazer.",
                    person["name"].as_str().unwrap_or("?"),
                    usage["charges"], usage["recurrences"], usage["payments"]
                ),
                affected: preview.clone(),
                preview,
                result: gone,
                undo: Some(Undo::Never("uma pessoa")),
            })
        }
        "corrigir_dados" => {
            let found = cx.call("grao:repair.check", json!([]))?;
            let done = cx.call("grao:repair.apply", json!([args["fixes"]]))?;
            let removed: Vec<Transaction> = serde_json::from_value(done["removed"].clone())
                .map_err(|e| AppError::Internal(e.to_string()))?;
            let mut words = Vec::new();
            for f in done["fixed"].as_array().into_iter().flatten() {
                words.push(if f["key"] == LEFTOVERS {
                    format!(
                        "apagar {} lançamentos que sobraram de contas fixas excluídas",
                        f["count"]
                    )
                } else {
                    format!(
                        "fazer {} contas fixas paradas voltarem a cobrar",
                        f["count"]
                    )
                });
            }
            let undo = if removed.is_empty() {
                None
            } else {
                Some(Undo::Leftovers(removed.clone()))
            };
            Ok(Outcome {
                message: format!("Corrigir os dados: {}.", words.join(" e ")),
                affected: json!([found, done]),
                preview: json!({ "fixed": done["fixed"], "deletedTransactions": sample(&removed) }),
                result: json!({ "fixed": done["fixed"] }),
                undo,
            })
        }
        other => Err(Fail::new(format!("Ferramenta sem execução: {other}."))),
    }
}

fn delete_entries(cx: &Cx, args: &Value) -> Done<Outcome> {
    let mut ids: Vec<i64> = Vec::new();
    for id in args["ids"].as_array().into_iter().flatten() {
        let id = id.as_i64().unwrap_or(0);
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let rows = if args["withNextInstallments"] == true {
        let [id] = ids.as_slice() else {
            return Err(wrong("withNextInstallments: só vale com um id em ids."));
        };
        remove_group(cx.db, *id)?
    } else {
        let mut rows = Vec::new();
        for id in ids {
            rows.push(remove_transaction(cx.db, id).map_err(|e| {
                let f = Fail::from(e);
                Fail {
                    message: format!("Lançamento {id}: {} Nada foi excluído.", f.message),
                    ..f
                }
            })?);
        }
        rows
    };
    let sum: i64 = rows.iter().map(|t| t.amount_cents).sum();
    Ok(Outcome {
        message: format!(
            "Excluir {}, somando {}: {}.",
            plural(rows.len(), "lançamento", "lançamentos"),
            brl(sum),
            listing(&rows)
        ),
        affected: json!(rows),
        preview: sample(&rows),
        result: json!({ "deleted": rows.len() }),
        undo: Some(Undo::Rows(rows)),
    })
}
