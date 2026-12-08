//! O executor dos roteiros de canais (`conformance/transcripts/*.json`, README "Replay conforme").
//!
//! Hoje (Tarefa 6) ele entende `load`, `dump` e `sql`, e atende os `call` dos canais cujos repositórios já
//! existem em Rust (contas, categorias, etiquetas, configurações e cartões, sem as visões) por um despacho
//! provisório ([`repo_calls`]), que confere `ok`, `value` e `codes` do envelope (a frase da tela é da Tarefa 10).
//! Um `call` que ele não atende é pulado; como o gravador só escreve `dump` quando o banco mudou, um `dump` logo
//! depois de um `call` pulado é carregado (o banco volta ao estado gravado) em vez de comparado. Assim cada
//! roteiro roda inteiro e confere tudo o que os módulos portados até aqui fazem.
//!
//! Como cresce: as Tarefas 7–9 acrescentam canais a [`repo_calls`]; a Tarefa 10 troca [`repo_calls`] pelo
//! `ipc::handlers::call_data` (envelope inteiro, `threw` dos canais simples, nenhum `call` pulado); a Tarefa 11
//! acrescenta o passo `csv`.

mod common;

use common::json_eq;
use common::replay::{dump_difference, fresh_db, SqlClock, TempDir};
use grao_data::clock::{Clock, FixedClock};
use grao_data::db::connection::{error_message, Db};
use grao_data::db::dump::{dump, load};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// O que um replay viu.
#[derive(Debug, Default)]
pub struct ReplayReport {
    /// Passos `call`.
    pub calls: usize,
    /// `call` atendidos e comparados.
    pub checked: usize,
    /// `call` pulados (canal fora de `only` ou ainda não portado).
    pub skipped: usize,
    /// `dump` comparados.
    pub dumps: usize,
    /// `dump` carregados no lugar de comparados (logo depois de um `call` pulado).
    pub resynced: usize,
    /// Passos `sql`.
    pub sql: usize,
    /// Passos que este executor ainda não entende (`csv`, Tarefa 11).
    pub unsupported: usize,
    /// Uma linha por divergência: passo, canal ou tabela, esperado e obtido.
    pub divergences: Vec<String>,
    /// Por canal, na ordem da primeira chamada: (canal, conferidas, puladas).
    pub by_channel: Vec<(String, usize, usize)>,
    /// Por canal e motivo, as puladas: (canal, motivo, quantas).
    pub skip_reasons: Vec<(String, String, usize)>,
}

impl ReplayReport {
    fn skip_reason(&mut self, channel: &str, reason: &str) {
        match self
            .skip_reasons
            .iter_mut()
            .find(|(c, r, _)| c == channel && r == reason)
        {
            Some(e) => e.2 += 1,
            None => self
                .skip_reasons
                .push((channel.to_string(), reason.to_string(), 1)),
        }
    }

    fn tally(&mut self, channel: &str, checked: bool) {
        let i = match self.by_channel.iter().position(|(c, _, _)| c == channel) {
            Some(i) => i,
            None => {
                self.by_channel.push((channel.to_string(), 0, 0));
                self.by_channel.len() - 1
            }
        };
        if checked {
            self.by_channel[i].1 += 1;
        } else {
            self.by_channel[i].2 += 1;
        }
    }
}

/// O banco em memória do replay, com o relógio do SQLite e o do app.
pub struct Replay {
    db: Db,
    sql_clock: SqlClock,
    clock: FixedClock,
}

impl Replay {
    fn new() -> Replay {
        let (db, sql_clock) = fresh_db();
        let clock = FixedClock::at("2026-12-08T12:00:00").expect("hora inicial");
        Replay {
            db,
            sql_clock,
            clock,
        }
    }

    /// Refaz o roteiro do arquivo. `only`: prefixos dos canais atendidos (vazio = todos os que o executor
    /// conhece). `Err` só para roteiro ilegível ou que não é de dados (fluxo de backup, casca).
    pub fn run(path: &Path, only: &[&str]) -> Result<ReplayReport, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let t: Value =
            serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        let source = t["source"].as_str().unwrap_or("");
        if source == "fluxo de backup" || source == "casca" {
            return Err(format!(
                "{}: roteiro de {source}, não de dados",
                path.display()
            ));
        }
        let steps = t["steps"]
            .as_array()
            .ok_or_else(|| format!("{}: sem steps", path.display()))?;
        Replay::new().replay(steps, only)
    }

    fn replay(&mut self, steps: &[Value], only: &[&str]) -> Result<ReplayReport, String> {
        let mut r = ReplayReport::default();
        let mut after_skipped_call = false;
        for (i, s) in steps.iter().enumerate() {
            let op = s["op"].as_str().unwrap_or("");
            match op {
                "load" => {
                    load(&self.db, &s["tables"]).map_err(|e| format!("passo {i}: load: {e}"))?
                }
                "sql" => {
                    let (sql, now) = (text(s, "sql", i)?, text(s, "now", i)?);
                    self.sql_clock
                        .during(now, || self.db.exec(sql))
                        .map_err(|e| format!("passo {i}: sql: {}", error_message(&e)))?;
                    r.sql += 1;
                }
                "dump" if after_skipped_call => {
                    self.reload(&s["tables"])
                        .map_err(|e| format!("passo {i}: ressincronizar: {e}"))?;
                    r.resynced += 1;
                }
                "dump" => {
                    let got =
                        dump(self.db.conn(), false).map_err(|e| format!("passo {i}: dump: {e}"))?;
                    if let Some(d) = dump_difference(&got, &s["tables"]) {
                        r.divergences.push(format!("passo {i} (dump): {d}"));
                        // Segue do estado gravado, para as próximas comparações não herdarem esta.
                        self.reload(&s["tables"])
                            .map_err(|e| format!("passo {i}: recarregar: {e}"))?;
                    }
                    r.dumps += 1;
                }
                "call" => {
                    r.calls += 1;
                    let channel = text(s, "channel", i)?;
                    let now = text(s, "now", i)?;
                    let none = Vec::new();
                    let args = s["args"].as_array().unwrap_or(&none);
                    let wanted = only.is_empty() || only.iter().any(|p| channel.starts_with(p));
                    self.clock.set(now)?;
                    let today = self.clock.today();
                    let got = if wanted {
                        self.sql_clock
                            .during(now, || repo_calls::call(&self.db, &today, channel, args))
                    } else {
                        Err("fora de `only`")
                    };
                    after_skipped_call = got.is_err();
                    r.tally(channel, got.is_ok());
                    match got {
                        Err(reason) => {
                            r.skipped += 1;
                            r.skip_reason(channel, reason);
                        }
                        Ok(got) => {
                            r.checked += 1;
                            let expected = repo_calls::comparable(channel, &s["result"]);
                            if s.get("threw").is_some() || !json_eq(&got, &expected) {
                                r.divergences.push(format!(
                                    "passo {i} {channel} {}:\n    esperado {}\n    obtido   {got}",
                                    Value::Array(args.clone()),
                                    s.get("threw").map_or(expected, |t| json!({ "threw": t }))
                                ));
                            }
                        }
                    }
                    continue;
                }
                "csv" => r.unsupported += 1,
                other => {
                    return Err(format!(
                        "passo {i}: op {other:?} fora dos roteiros de dados"
                    ))
                }
            }
            after_skipped_call = false;
        }
        Ok(r)
    }
}

impl Replay {
    /// Volta ao estado de um `dump` gravado. Diferente do passo `load`, aceita linha fora das CHECKs: um passo
    /// `sql` pode ter gravado uma com `PRAGMA ignore_check_constraints` (cursor estragado), e o `dump` seguinte a
    /// traz.
    fn reload(&self, tables: &Value) -> Result<(), String> {
        self.db
            .exec("PRAGMA ignore_check_constraints = ON")
            .map_err(|e| error_message(&e))?;
        let r = load(&self.db, tables);
        let off = self.db.exec("PRAGMA ignore_check_constraints = OFF");
        r?;
        off.map_err(|e| error_message(&e))
    }
}

fn text<'a>(s: &'a Value, key: &str, i: usize) -> Result<&'a str, String> {
    s[key]
        .as_str()
        .ok_or_else(|| format!("passo {i}: sem {key}"))
}

/// Despacho provisório dos canais cujos repositórios já estão em Rust (até a Tarefa 10 trazer `call_data`).
/// Só atende argumentos que a guarda do TS deixaria passar sem mudar nada; o resto devolve `Err(motivo)`
/// (pulado). Os canais que em `ipc.ts` geram as cobranças antes (`fresh()`) geram aqui também, depois da guarda,
/// como no TS; os que arquivam passam por [`archiving`] (`prepareArchive`/`prepareUnarchive`).
mod repo_calls {
    use grao_data::core::balances::account_balance;
    use grao_data::db::connection::Db;
    use grao_data::repo::accounts::{
        create_account, list_accounts, update_account, AccountInput, AccountPatch,
    };
    use grao_data::repo::cards::{create_card, update_card};
    use grao_data::repo::categories::{
        category_usage, create_category, list_categories, remove_category, set_category_archived,
        update_category, CategoryInput, CategoryPatch,
    };
    use grao_data::repo::recurrences::{
        change_amount, create_recurrence, end_recurrence, from_transaction, generate_due,
        list_recurrences, move_recurrence, prepare_archive, prepare_unarchive, remove_recurrence,
        repair_recurrence, restore_recurrence, set_paused, settle_occurrence, update_recurrence,
        ATTENTION_REASON,
    };
    use grao_data::repo::settings::{get_setting, set_setting};
    use grao_data::repo::tags::{list_tags_with_usage, remove_tag, rename_tag};
    use grao_data::repo::transactions::{
        all_transactions, create_transaction, day_sums, list_tags, list_transactions,
        move_to_invoice, pay_invoice, remove_group, remove_transaction, restore_many,
        restore_transaction, update_group, update_transaction,
    };
    use grao_data::repo::{AppError, Res};
    use grao_data::shared::api::SETTING_KEYS;
    use grao_data::shared::dates::{add_days, is_iso_date, is_tx_date};
    use grao_data::shared::limits::{
        CALENDAR_SPAN_MAX, INSTALLMENTS_MAX, NOTES_MAX, RESTORE_ROWS_MAX, SEARCH_MAX,
        TAGS_PER_TX_MAX, TAG_MAX,
    };
    use grao_data::shared::text::{js_len, js_trim};
    use grao_data::shared::types::{
        AccountType, AmountStep, CardInput, CardPatch, CategoryKind, Installment, PaymentInput,
        Recurrence, RecurrenceInput, RecurrenceLink, RecurrenceMove, RecurrenceMoveInput,
        RecurrencePatch, RecurrenceRemoval, RecurrenceUnit, Transaction, TransactionInput,
        TxFilter, TxKind, TxStatus,
    };
    use grao_data::shared::validate::is_month_key;
    use serde::Serialize;
    use serde_json::{json, Map, Value};

    /// Motivo de uma chamada pulada: a guarda do TS recusou (a recusa e a frase são da Tarefa 10).
    pub const GUARD: &str = "guarda recusou (Tarefa 10)";
    /// Motivo de uma chamada pulada: visão (`views.ts`, Tarefa 9).
    pub const VIEW: &str = "visão (Tarefa 9)";
    /// Motivo de uma chamada pulada: canal que nenhum repositório portado atende.
    pub const NOT_PORTED: &str = "canal não portado";

    /// As visões da Tarefa 9. As que geram antes (`fresh()`) também gravam faturas (`cardInvoices`), então o
    /// retrato seguinte é carregado, não comparado.
    const VIEWS: [&str; 6] = [
        "grao:cards.list",
        "grao:cards.invoices",
        "grao:cards.choices",
        "grao:cards.previewPayment",
        "grao:calendar.get",
        "grao:dashboard.get",
    ];

    /// Os canais que este despacho atende.
    pub const CHANNELS: [&str; 40] = [
        "grao:accounts.create",
        "grao:accounts.update",
        "grao:categories.list",
        "grao:categories.create",
        "grao:categories.update",
        "grao:categories.setArchived",
        "grao:categories.usage",
        "grao:categories.remove",
        "grao:tags.listWithUsage",
        "grao:tags.rename",
        "grao:tags.remove",
        "grao:settings.get",
        "grao:settings.set",
        "grao:cards.create",
        "grao:cards.update",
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
        "grao:cards.pay",
        "grao:accounts.list",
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
    ];

    /// O que se compara do resultado gravado. Envelope: sem a frase (`error` é da Tarefa 10), menos a de
    /// 'valor-data', que traz a primeira data aceita e é montada aqui como em `failure()`. `recurrences.list`:
    /// sem `monthCents` (o total do mês é de `recurrenceSummaries`, Tarefa 9).
    pub fn comparable(channel: &str, result: &Value) -> Value {
        match result {
            Value::Object(o) if o.contains_key("ok") => {
                let mut o = o.clone();
                let amount_date = o
                    .get("codes")
                    .and_then(Value::as_array)
                    .is_some_and(|c| c.iter().any(|x| x == "valor-data"));
                if !amount_date {
                    o.remove("error");
                }
                Value::Object(o)
            }
            Value::Array(items) if channel == "grao:recurrences.list" => Value::Array(
                items
                    .iter()
                    .map(|i| {
                        let mut i = i.clone();
                        if let Some(o) = i.as_object_mut() {
                            o.remove("monthCents");
                        }
                        i
                    })
                    .collect(),
            ),
            other => other.clone(),
        }
    }

    fn envelope<T: Serialize>(r: Res<T>) -> Value {
        match r {
            Ok(v) => match serde_json::to_value(v) {
                Ok(Value::Null) => json!({ "ok": true }),
                Ok(v) => json!({ "ok": true, "value": v }),
                Err(e) => json!({ "ok": true, "serde": e.to_string() }),
            },
            Err(e) => {
                if let AppError::AmountDate {
                    first_allowed,
                    codes,
                } = &e
                {
                    // `failure()` de `ipc.ts`.
                    let (y, m, d) = (
                        &first_allowed[0..4],
                        &first_allowed[5..7],
                        &first_allowed[8..10],
                    );
                    let extra = if codes.iter().any(|c| c == "valor") {
                        " E o valor precisa ser maior que zero."
                    } else {
                        ""
                    };
                    return json!({
                        "ok": false,
                        "error": format!("O novo valor só vale para cobranças ainda não feitas: ele pode valer a partir de {d}/{m}/{y}.{extra}"),
                        "codes": codes
                    });
                }
                let codes: Option<Vec<String>> = match &e {
                    AppError::Validation(c) => Some(c.clone()),
                    AppError::Expected { codes, .. } => Some(codes.clone()),
                    AppError::NotFound(_) => Some(vec!["nao-encontrado".into()]),
                    AppError::TagExists(_) => Some(vec!["existe".into()]),
                    AppError::InvalidDestination => Some(vec!["destino".into()]),
                    AppError::CategoryInUse(_) => None,
                    other => return json!({ "ok": false, "rust": other.to_string() }),
                };
                match codes {
                    Some(c) => json!({ "ok": false, "codes": c }),
                    None => json!({ "ok": false }),
                }
            }
        }
    }

    // As guardas de `ipc-guards.ts`, só o caminho que aceita.

    fn obj(v: Option<&Value>) -> Option<&Map<String, Value>> {
        v?.as_object()
    }

    fn safe_int(v: &Value) -> Option<i64> {
        if let Some(i) = v.as_i64() {
            return (i.abs() <= 9_007_199_254_740_991).then_some(i);
        }
        let f = v.as_f64()?;
        (f.trunc() == f && f.abs() <= 9_007_199_254_740_991.0).then_some(f as i64)
    }

    fn id(v: Option<&Value>) -> Option<i64> {
        safe_int(v?).filter(|i| *i >= 1)
    }

    fn string(v: Option<&Value>, max: usize) -> Option<String> {
        let s = v?.as_str()?;
        (js_len(s) <= max).then(|| s.to_string())
    }

    /// `nullableId`: ausente ou `null` → `None`.
    fn nullable_id(v: Option<&Value>) -> Option<Option<i64>> {
        match v {
            None | Some(Value::Null) => Some(None),
            v => id(v).map(Some),
        }
    }

    /// `artKey`: `null` ou texto até 64.
    fn art_key(v: &Value) -> Option<Option<String>> {
        match v {
            Value::Null => Some(None),
            v => string(Some(v), 64).map(Some),
        }
    }

    fn account_type(v: Option<&Value>) -> Option<AccountType> {
        serde_json::from_value(v?.clone()).ok()
    }

    fn tag_name(v: Option<&Value>) -> Option<String> {
        let s = v?.as_str()?;
        (1..=40)
            .contains(&js_len(js_trim(s)))
            .then(|| s.to_string())
    }

    fn setting_key(v: Option<&Value>) -> Option<String> {
        let k = string(v, 64)?;
        (!k.starts_with("interno.") && SETTING_KEYS.contains(&k.as_str())).then_some(k)
    }

    /// `archiving(archived, apply)` de `ipc.ts`: antes de arquivar, a geração com a referência ativa; antes de
    /// desarquivar, a geração com ela ainda bloqueada; depois de desarquivar (se `apply` deu certo), a normal.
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

    /// `fresh()` de `ipc.ts`: as cobranças em dia antes de ler.
    fn fresh<'a>(db: &'a Db, today: &str) -> &'a Db {
        generate_due(db, today);
        db
    }

    // As guardas das recorrências (`recurrencePatch`, `recurrenceInput`, `recurrenceMove`, `recurrenceRemoval`,
    // `settlement`...), só o caminho que aceita.

    /// `nullableDate`: ausente ou `null` → `None`; senão data na faixa dos lançamentos.
    fn nullable_tx_date(v: Option<&Value>) -> Option<Option<String>> {
        match v {
            None | Some(Value::Null) => Some(None),
            v => tx_date(v).map(Some),
        }
    }

    fn recurrence_patch(v: Option<&Value>) -> Option<RecurrencePatch> {
        let o = obj(v)?;
        Some(RecurrencePatch {
            kind: one_of::<TxKind>(o.get("kind"))?,
            account_id: nullable_id(o.get("accountId"))?,
            card_id: nullable_id(o.get("cardId"))?,
            dest_account_id: nullable_id(o.get("destAccountId"))?,
            category_id: nullable_id(o.get("categoryId"))?,
            description: string(o.get("description"), 200)?,
            notes: text_or_empty(o.get("notes"), NOTES_MAX)?,
            unit: one_of::<RecurrenceUnit>(o.get("unit"))?,
            every: safe_int(o.get("every")?)?,
            start_date: tx_date(o.get("startDate"))?,
            end_date: nullable_tx_date(o.get("endDate"))?,
            auto: o.get("auto")?.as_bool()?,
        })
    }

    fn recurrence_input(v: Option<&Value>) -> Option<RecurrenceInput> {
        let p = recurrence_patch(v)?;
        let amount_cents = safe_int(obj(v)?.get("amountCents")?)?;
        Some(RecurrenceInput {
            kind: p.kind,
            account_id: p.account_id,
            card_id: p.card_id,
            dest_account_id: p.dest_account_id,
            category_id: p.category_id,
            description: p.description,
            notes: p.notes,
            unit: p.unit,
            every: p.every,
            start_date: p.start_date,
            end_date: p.end_date,
            auto: p.auto,
            amount_cents,
        })
    }

    fn amount_steps(v: Option<&Value>, min: usize) -> Option<Vec<AmountStep>> {
        let list = v?
            .as_array()
            .filter(|l| (min..=RESTORE_ROWS_MAX).contains(&l.len()))?;
        list.iter()
            .map(|s| {
                let o = obj(Some(s))?;
                Some(AmountStep {
                    from_date: tx_date(o.get("fromDate"))?,
                    amount_cents: safe_int(o.get("amountCents")?)?,
                })
            })
            .collect()
    }

    /// `recurrenceMove`: a nova vem sem data final (`{ ...input, endDate: null }`).
    fn recurrence_move(v: Option<&Value>) -> Option<RecurrenceMove> {
        let o = obj(v)?;
        let mut input = obj(o.get("input"))?.clone();
        input.insert("endDate".into(), Value::Null);
        let i = recurrence_input(Some(&Value::Object(input)))?;
        Some(RecurrenceMove {
            last_date: tx_date(o.get("lastDate"))?,
            input: RecurrenceMoveInput {
                kind: i.kind,
                account_id: i.account_id,
                card_id: i.card_id,
                dest_account_id: i.dest_account_id,
                category_id: i.category_id,
                description: i.description,
                notes: i.notes,
                unit: i.unit,
                every: i.every,
                start_date: i.start_date,
                auto: i.auto,
                amount_cents: i.amount_cents,
            },
            steps: amount_steps(o.get("steps"), 0)?,
        })
    }

    fn recurrence(v: Option<&Value>) -> Option<Recurrence> {
        let o = obj(v)?;
        let id = id(o.get("id"))?;
        let p = recurrence_patch(v)?;
        Some(Recurrence {
            id,
            kind: p.kind,
            account_id: p.account_id,
            card_id: p.card_id,
            dest_account_id: p.dest_account_id,
            category_id: p.category_id,
            description: p.description,
            notes: p.notes,
            unit: p.unit,
            every: p.every,
            start_date: p.start_date,
            end_date: p.end_date,
            auto: p.auto,
            paused: o.get("paused")?.as_bool()?,
            generated_through: match o.get("generatedThrough") {
                None | Some(Value::Null) => None,
                g => Some(iso_date(g)?),
            },
            amounts: amount_steps(o.get("amounts"), 1)?,
        })
    }

    /// `recurrenceRemoval`; o pacote grande demais (a recusa com frase própria) fica de fora.
    fn recurrence_removal(v: Option<&Value>) -> Option<RecurrenceRemoval> {
        let o = obj(v)?;
        let list = |k: &str| o.get(k)?.as_array().filter(|l| l.len() <= RESTORE_ROWS_MAX);
        Some(RecurrenceRemoval {
            recurrence: recurrence(o.get("recurrence"))?,
            removed: list("removed")?
                .iter()
                .map(|t| transaction(Some(t)))
                .collect::<Option<_>>()?,
            unlinked: list("unlinked")?
                .iter()
                .map(|x| id(Some(x)))
                .collect::<Option<_>>()?,
        })
    }

    /// `recurrences.list` sem o `monthCents` de `recurrenceSummaries` (Tarefa 9): a lista e `attention`.
    fn recurrence_list(db: &Db, today: &str) -> Res<Value> {
        let mut out = Vec::new();
        for v in list_recurrences(db, today)? {
            let attention = v.paused_reason.as_deref() == Some(ATTENTION_REASON);
            let mut item =
                serde_json::to_value(v).map_err(|e| AppError::Internal(e.to_string()))?;
            item["attention"] = json!(attention);
            out.push(item);
        }
        Ok(Value::Array(out))
    }

    /// `accounts.list`: as contas com o saldo de hoje.
    fn account_list(db: &Db, today: &str) -> Res<Value> {
        let txs = all_transactions(db)?;
        let mut out = Vec::new();
        for a in list_accounts(db)? {
            let balance = account_balance(&a, &txs, today);
            let mut item =
                serde_json::to_value(a).map_err(|e| AppError::Internal(e.to_string()))?;
            item["balanceCents"] = json!(balance);
            out.push(item);
        }
        Ok(Value::Array(out))
    }

    fn account_patch(v: Option<&Value>) -> Option<AccountPatch> {
        let o = obj(v)?;
        let mut p = AccountPatch::default();
        if let Some(n) = o.get("name") {
            p.name = Some(string(Some(n), 200)?);
        }
        if let Some(t) = o.get("type") {
            p.type_ = Some(account_type(Some(t))?);
        }
        if let Some(b) = o.get("initialBalanceCents") {
            p.initial_balance_cents = Some(b.as_f64()?);
        }
        if let Some(a) = o.get("archived") {
            p.archived = Some(a.as_bool()?);
        }
        Some(p)
    }

    fn category_patch(v: Option<&Value>) -> Option<CategoryPatch> {
        let o = obj(v)?;
        let mut p = CategoryPatch::default();
        if let Some(n) = o.get("name") {
            p.name = Some(string(Some(n), 200)?);
        }
        if o.contains_key("parentId") {
            p.parent_id = Some(nullable_id(o.get("parentId"))?);
        }
        if let Some(a) = o.get("artKey") {
            p.art_key = Some(art_key(a)?);
        }
        if let Some(a) = o.get("archived") {
            p.archived = Some(a.as_bool()?);
        }
        Some(p)
    }

    fn card_input(v: Option<&Value>) -> Option<CardInput> {
        let o = obj(v)?;
        Some(CardInput {
            name: string(o.get("name"), 200)?,
            limit_cents: safe_int(o.get("limitCents")?)?,
            closing_day: safe_int(o.get("closingDay")?)?,
            due_day: safe_int(o.get("dueDay")?)?,
            pay_account_id: nullable_id(o.get("payAccountId"))?,
            art_key: match o.get("artKey") {
                None => None,
                Some(a) => art_key(a)?,
            },
        })
    }

    fn card_patch(v: Option<&Value>) -> Option<CardPatch> {
        let o = obj(v)?;
        let mut p = CardPatch::default();
        if let Some(n) = o.get("name") {
            p.name = Some(string(Some(n), 200)?);
        }
        if let Some(n) = o.get("limitCents") {
            p.limit_cents = Some(safe_int(n)?);
        }
        if let Some(n) = o.get("closingDay") {
            p.closing_day = Some(safe_int(n)?);
        }
        if let Some(n) = o.get("dueDay") {
            p.due_day = Some(safe_int(n)?);
        }
        if o.contains_key("payAccountId") {
            p.pay_account_id = Some(nullable_id(o.get("payAccountId"))?);
        }
        if let Some(a) = o.get("artKey") {
            p.art_key = Some(art_key(a)?);
        }
        if let Some(a) = o.get("archived") {
            p.archived = Some(a.as_bool()?);
        }
        Some(p)
    }

    // As guardas dos lançamentos (`txFields`, `transactionInput`, `transaction`, `txFilter`...), só o caminho
    // que aceita, com os mesmos padrões (`description ?? ''`, `tags` ausente = `[]`...).

    fn one_of<T: serde::de::DeserializeOwned>(v: Option<&Value>) -> Option<T> {
        v?.as_str()?;
        serde_json::from_value(v?.clone()).ok()
    }

    fn iso_date(v: Option<&Value>) -> Option<String> {
        let s = v?.as_str()?;
        is_iso_date(s).then(|| s.to_string())
    }

    fn tx_date(v: Option<&Value>) -> Option<String> {
        let s = v?.as_str()?;
        is_tx_date(s).then(|| s.to_string())
    }

    /// `str(o.x ?? '', ...)`.
    fn text_or_empty(v: Option<&Value>, max: usize) -> Option<String> {
        match v {
            None | Some(Value::Null) => Some(String::new()),
            v => string(v, max),
        }
    }

    fn tx_tags(v: Option<&Value>) -> Option<Vec<String>> {
        let Some(v) = v else {
            return Some(Vec::new());
        };
        let list = v.as_array().filter(|l| l.len() <= TAGS_PER_TX_MAX)?;
        list.iter()
            .map(|t| {
                let s = t.as_str()?;
                (1..=TAG_MAX)
                    .contains(&js_len(js_trim(s)))
                    .then(|| s.to_string())
            })
            .collect()
    }

    /// Os campos comuns (`txFields`) já como `TransactionInput` sem fatura nem parcelas.
    fn tx_fields(o: &Map<String, Value>) -> Option<TransactionInput> {
        Some(TransactionInput {
            kind: one_of::<TxKind>(o.get("kind"))?,
            status: one_of::<TxStatus>(o.get("status"))?,
            date: iso_date(o.get("date"))?,
            amount_cents: safe_int(o.get("amountCents")?)?,
            account_id: nullable_id(o.get("accountId"))?,
            card_id: nullable_id(o.get("cardId"))?,
            dest_account_id: nullable_id(o.get("destAccountId"))?,
            category_id: nullable_id(o.get("categoryId"))?,
            description: text_or_empty(o.get("description"), 1000)?,
            notes: text_or_empty(o.get("notes"), NOTES_MAX)?,
            tags: tx_tags(o.get("tags"))?,
            invoice_month: None,
            installments: None,
        })
    }

    fn transaction_input(v: Option<&Value>) -> Option<TransactionInput> {
        let o = obj(v)?;
        let mut i = tx_fields(o)?;
        if let Some(m) = o.get("invoiceMonth") {
            i.invoice_month = Some(match m {
                Value::Null => None,
                m => Some(m.as_str().filter(|s| is_month_key(s))?.to_string()),
            });
        }
        if let Some(n) = o.get("installments") {
            i.installments = Some(safe_int(n)?);
        }
        Some(i)
    }

    fn installment(v: Option<&Value>) -> Option<Option<Installment>> {
        match v {
            None | Some(Value::Null) => Some(None),
            v => {
                let o = obj(v)?;
                let count = safe_int(o.get("count")?)?;
                let number = safe_int(o.get("number")?)?;
                if !(2..=INSTALLMENTS_MAX).contains(&count) || number < 1 || number > count {
                    return None;
                }
                let group = id(o.get("group"))?;
                Some(Some(Installment {
                    group,
                    number,
                    count,
                }))
            }
        }
    }

    fn recurrence_link(v: Option<&Value>) -> Option<Option<RecurrenceLink>> {
        match v {
            None | Some(Value::Null) => Some(None),
            v => {
                let o = obj(v)?;
                Some(Some(RecurrenceLink {
                    id: id(o.get("id"))?,
                    date: tx_date(o.get("date"))?,
                }))
            }
        }
    }

    fn transaction(v: Option<&Value>) -> Option<Transaction> {
        let o = obj(v)?;
        let id = id(o.get("id"))?;
        let f = tx_fields(o)?;
        Some(Transaction {
            id,
            kind: f.kind,
            status: f.status,
            date: f.date,
            amount_cents: f.amount_cents,
            account_id: f.account_id,
            card_id: f.card_id,
            dest_account_id: f.dest_account_id,
            dest_card_id: nullable_id(o.get("destCardId"))?,
            invoice_id: nullable_id(o.get("invoiceId"))?,
            invoice_moved: match o.get("invoiceMoved") {
                None => false,
                Some(b) => b.as_bool()?,
            },
            installment: installment(o.get("installment"))?,
            recurrence: recurrence_link(o.get("recurrence"))?,
            category_id: f.category_id,
            description: f.description,
            notes: f.notes,
            tags: f.tags,
        })
    }

    fn transactions(v: Option<&Value>) -> Option<Vec<Transaction>> {
        let list = v?
            .as_array()
            .filter(|l| (1..=INSTALLMENTS_MAX as usize).contains(&l.len()))?;
        list.iter().map(|t| transaction(Some(t))).collect()
    }

    fn count(v: &Value, min: i64) -> Option<i64> {
        safe_int(v).filter(|n| *n >= min)
    }

    fn tx_filter(v: Option<&Value>) -> Option<TxFilter> {
        let o = match v {
            None | Some(Value::Null) => return Some(TxFilter::default()),
            v => obj(v)?,
        };
        let mut f = TxFilter::default();
        if o.contains_key("from") {
            f.from = Some(iso_date(o.get("from"))?);
        }
        if o.contains_key("to") {
            f.to = Some(iso_date(o.get("to"))?);
        }
        if o.contains_key("accountId") {
            f.account_id = Some(id(o.get("accountId"))?);
        }
        if o.contains_key("categoryId") {
            f.category_id = Some(id(o.get("categoryId"))?);
        }
        if o.contains_key("cardId") {
            f.card_id = Some(id(o.get("cardId"))?);
        }
        if o.contains_key("invoiceId") {
            f.invoice_id = Some(id(o.get("invoiceId"))?);
        }
        if o.contains_key("tag") {
            f.tag = Some(string(o.get("tag"), TAG_MAX)?);
        }
        if o.contains_key("kind") {
            f.kind = Some(one_of(o.get("kind"))?);
        }
        if o.contains_key("status") {
            f.status = Some(one_of(o.get("status"))?);
        }
        if o.contains_key("search") {
            f.search = Some(string(o.get("search"), SEARCH_MAX)?);
        }
        if let Some(n) = o.get("limit") {
            f.limit = Some(count(n, 1)?);
        }
        if let Some(n) = o.get("offset") {
            f.offset = Some(count(n, 0)?);
        }
        Some(f)
    }

    fn calendar_range(from: Option<&Value>, to: Option<&Value>) -> Option<(String, String)> {
        let (f, t) = (tx_date(from)?, tx_date(to)?);
        (t >= f && add_days(&f, CALENDAR_SPAN_MAX - 1) >= t).then_some((f, t))
    }

    fn direction(v: Option<&Value>) -> Option<i64> {
        let n = v?.as_f64()?;
        (n == 1.0 || n == -1.0).then_some(n as i64)
    }

    /// `paymentInput`: `Err` é a recusa da própria guarda por data depois de hoje (`ValidationError(['data'])`).
    fn payment_input(v: Option<&Value>, today: &str) -> Option<Res<PaymentInput>> {
        let o = obj(v)?;
        let p = PaymentInput {
            card_id: id(o.get("cardId"))?,
            invoice_id: id(o.get("invoiceId"))?,
            account_id: id(o.get("accountId"))?,
            amount_cents: safe_int(o.get("amountCents")?)?,
            date: tx_date(o.get("date"))?,
        };
        Some(if p.date.as_str() > today {
            Err(AppError::validation(&["data"]))
        } else {
            Ok(p)
        })
    }

    /// Canal simples: o valor, ou a falha à mostra (vira divergência).
    fn plain<T: Serialize>(r: Res<T>) -> Option<Value> {
        Some(match r {
            Ok(v) => serde_json::to_value(v).ok()?,
            Err(e) => json!({ "rust": e.to_string() }),
        })
    }

    /// O resultado comparável do canal, ou o motivo de não atender ([`GUARD`], [`VIEW`], [`NOT_PORTED`]).
    pub fn call(
        db: &Db,
        today: &str,
        channel: &str,
        args: &[Value],
    ) -> Result<Value, &'static str> {
        if VIEWS.contains(&channel) {
            return Err(VIEW);
        }
        if !CHANNELS.contains(&channel) {
            return Err(NOT_PORTED);
        }
        serve(db, today, channel, args).ok_or(GUARD)
    }

    /// O resultado comparável de um canal de [`CHANNELS`], ou `None` se a guarda do TS recusaria os argumentos.
    fn serve(db: &Db, today: &str, channel: &str, args: &[Value]) -> Option<Value> {
        let a = |k: usize| args.get(k);
        let only = |n: usize| args.len() <= n;
        Some(match channel {
            "grao:accounts.create" if only(1) => {
                let o = obj(a(0))?;
                let i = AccountInput {
                    name: string(o.get("name"), 200)?,
                    type_: account_type(o.get("type"))?,
                    initial_balance_cents: o.get("initialBalanceCents")?.as_f64()?,
                };
                envelope(create_account(db, &i))
            }
            "grao:accounts.update" if only(2) => {
                let (id, p) = (id(a(0))?, account_patch(a(1))?);
                envelope(archiving(db, today, p.archived, || {
                    update_account(db, id, &p)
                }))
            }
            "grao:categories.list" if only(0) => {
                serde_json::to_value(list_categories(db).ok()?).ok()?
            }
            "grao:categories.create" if only(1) => {
                let o = obj(a(0))?;
                let i = CategoryInput {
                    name: string(o.get("name"), 200)?,
                    kind: serde_json::from_value::<CategoryKind>(o.get("kind")?.clone()).ok()?,
                    parent_id: nullable_id(o.get("parentId"))?,
                    art_key: match o.get("artKey") {
                        None => None,
                        Some(v) => art_key(v)?,
                    },
                };
                envelope(create_category(db, &i))
            }
            "grao:categories.update" if only(2) => {
                let (id, p) = (id(a(0))?, category_patch(a(1))?);
                envelope(archiving(db, today, p.archived, || {
                    update_category(db, id, &p)
                }))
            }
            "grao:categories.setArchived" if only(2) => {
                let (id, archived) = (id(a(0))?, a(1)?.as_bool()?);
                envelope(archiving(db, today, Some(archived), || {
                    set_category_archived(db, id, archived)
                }))
            }
            "grao:categories.usage" if only(1) => envelope(category_usage(db, id(a(0))?)),
            "grao:categories.remove" if only(2) => {
                let move_to = match a(1) {
                    None => None,
                    v => Some(id(v)?),
                };
                envelope(remove_category(db, id(a(0))?, move_to))
            }
            "grao:tags.listWithUsage" if only(0) => {
                serde_json::to_value(list_tags_with_usage(db).ok()?).ok()?
            }
            "grao:tags.rename" if only(3) => {
                let (from, to) = (tag_name(a(0))?, tag_name(a(1))?);
                let merge = match a(2) {
                    None => false,
                    Some(v) => v.as_bool()?,
                };
                envelope(
                    rename_tag(db, &from, &to, merge).map(|merged| json!({ "merged": merged })),
                )
            }
            "grao:tags.remove" if only(1) => {
                envelope(remove_tag(db, &tag_name(a(0))?).map(|count| json!({ "count": count })))
            }
            "grao:settings.get" if only(1) => match get_setting(db, &setting_key(a(0))?) {
                Ok(v) => json!(v),
                Err(e) => json!({ "rust": e.to_string() }),
            },
            "grao:settings.set" if only(2) => {
                let (k, v) = (setting_key(a(0))?, string(a(1), 4000)?);
                match set_setting(db, &k, &v) {
                    Ok(()) => Value::Null,
                    Err(e) => json!({ "rust": e.to_string() }),
                }
            }
            "grao:cards.create" if only(1) => envelope(create_card(db, &card_input(a(0))?)),
            "grao:cards.update" if only(2) => {
                let (id, p) = (id(a(0))?, card_patch(a(1))?);
                envelope(archiving(db, today, p.archived, || {
                    update_card(db, id, &p, today)
                }))
            }
            // Os dos lançamentos: o handler TS ignora argumentos a mais. `list` e `daySums` geram as cobranças antes
            // (`fresh()`), depois da guarda.
            "grao:transactions.list" => {
                let filter = tx_filter(a(0))?;
                plain(list_transactions(fresh(db, today), &filter))?
            }
            "grao:transactions.daySums" => {
                let (from, to) = calendar_range(a(0), a(1))?;
                plain(day_sums(fresh(db, today), &from, &to))?
            }
            "grao:accounts.list" => plain(account_list(fresh(db, today), today))?,
            // As das recorrências.
            "grao:recurrences.list" => plain(recurrence_list(fresh(db, today), today))?,
            "grao:recurrences.create" => {
                envelope(create_recurrence(db, &recurrence_input(a(0))?, today))
            }
            "grao:recurrences.update" => {
                let (id, p) = (id(a(0))?, recurrence_patch(a(1))?);
                envelope(update_recurrence(db, id, &p, today))
            }
            "grao:recurrences.setPaused" => {
                let (id, paused) = (id(a(0))?, a(1)?.as_bool()?);
                envelope(set_paused(db, id, paused, today))
            }
            "grao:recurrences.end" => {
                let (id, last) = (id(a(0))?, nullable_tx_date(a(1))?);
                envelope(end_recurrence(db, id, last.as_deref(), today))
            }
            "grao:recurrences.changeAmount" => {
                let (id, from) = (id(a(0))?, tx_date(a(1))?);
                let cents = safe_int(a(2)?)?;
                envelope(change_amount(db, id, &from, cents))
            }
            "grao:recurrences.move" => {
                let (id, m) = (id(a(0))?, recurrence_move(a(1))?);
                envelope(move_recurrence(db, id, &m, today))
            }
            "grao:recurrences.repair" => envelope(repair_recurrence(db, id(a(0))?, today)),
            "grao:recurrences.settle" => {
                // `settlement`: `{ date, accountId }`.
                let pay = obj(a(2))?;
                let (date, account) = (tx_date(pay.get("date"))?, id(pay.get("accountId"))?);
                let (id, occurrence) = (id(a(0))?, tx_date(a(1))?);
                envelope(settle_occurrence(
                    db,
                    id,
                    &occurrence,
                    &date,
                    account,
                    today,
                ))
            }
            "grao:recurrences.fromTransaction" => {
                let (id, auto) = (id(a(0))?, a(1)?.as_bool()?);
                envelope(from_transaction(db, id, auto, today))
            }
            "grao:recurrences.remove" => {
                let (id, remove_unpaid) = (id(a(0))?, a(1)?.as_bool()?);
                envelope(remove_recurrence(db, id, remove_unpaid))
            }
            "grao:recurrences.restore" => {
                envelope(restore_recurrence(db, &recurrence_removal(a(0))?))
            }
            "grao:tags.list" => plain(list_tags(db))?,
            "grao:transactions.create" => {
                envelope(create_transaction(db, &transaction_input(a(0))?))
            }
            "grao:transactions.update" => {
                let (id, i) = (id(a(0))?, transaction_input(a(1))?);
                envelope(update_transaction(db, id, &i))
            }
            "grao:transactions.remove" => envelope(remove_transaction(db, id(a(0))?)),
            "grao:transactions.restore" => envelope(restore_transaction(db, &transaction(a(0))?)),
            "grao:transactions.updateGroup" => {
                let (id, i) = (id(a(0))?, transaction_input(a(1))?);
                envelope(update_group(db, id, &i))
            }
            "grao:transactions.removeGroup" => envelope(remove_group(db, id(a(0))?)),
            "grao:transactions.restoreMany" => envelope(restore_many(db, &transactions(a(0))?)),
            "grao:transactions.move" => {
                let (id, d) = (id(a(0))?, direction(a(1))?);
                envelope(move_to_invoice(db, id, d))
            }
            "grao:cards.pay" => {
                envelope(payment_input(a(0), today)?.and_then(|p| pay_invoice(db, &p, today)))
            }
            _ => return None,
        })
    }
}

/// Os roteiros de dados: tudo em `conformance/transcripts` menos os fluxos de backup e a casca.
fn data_transcripts() -> Vec<PathBuf> {
    let dir = common::conformance_dir().join("transcripts");
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter(|p| {
            let name = p.file_name().unwrap().to_string_lossy();
            !name.starts_with("backup-") && !name.starts_with("casca-")
        })
        .collect();
    paths.sort();
    paths
}

/// Um roteiro escrito à mão numa pasta temporária.
fn write_transcript(dir: &TempDir, steps: Value) -> PathBuf {
    let path = dir.path().join("roteiro.json");
    let t = json!({ "name": "teste", "source": "roteiro", "steps": steps });
    std::fs::write(&path, t.to_string()).unwrap();
    path
}

fn fresh_dump() -> Value {
    let (db, _) = fresh_db();
    dump(db.conn(), false).unwrap()
}

/// O retrato com uma linha a mais em `settings`.
fn with_setting(base: &Value, key: &str, value: &str) -> Value {
    let mut d = base.clone();
    d["tables"]["settings"]["rows"]
        .as_array_mut()
        .unwrap()
        .push(json!([1, key, value]));
    d
}

#[test]
fn sql_usa_o_relogio_do_passo_e_o_retrato_e_conferido() {
    let dir = TempDir::new("t6-sql");
    let base = fresh_dump();
    let path = write_transcript(
        &dir,
        json!([
            { "op": "load", "tables": base },
            { "op": "sql", "now": "2026-12-09T10:11:12", "sql": "INSERT INTO settings (key, value) VALUES ('k', current_timestamp)" },
            { "op": "dump", "tables": with_setting(&base, "k", "2026-12-09 10:11:12") }
        ]),
    );
    let r = Replay::run(&path, &[]).unwrap();
    assert_eq!((r.sql, r.dumps, r.resynced), (1, 1, 0));
    assert!(r.divergences.is_empty(), "{:?}", r.divergences);
}

#[test]
fn retrato_diferente_vira_divergencia_com_a_tabela_e_a_linha() {
    let dir = TempDir::new("t6-div");
    let base = fresh_dump();
    let path = write_transcript(
        &dir,
        json!([
            { "op": "sql", "now": "2026-12-09T10:11:12", "sql": "INSERT INTO settings (key, value) VALUES ('k', current_timestamp)" },
            { "op": "dump", "tables": with_setting(&base, "k", "2026-12-09 10:11:13") },
            // Depois da divergência, segue do estado gravado: esta comparação passa.
            { "op": "dump", "tables": with_setting(&base, "k", "2026-12-09 10:11:13") }
        ]),
    );
    let r = Replay::run(&path, &[]).unwrap();
    assert_eq!(r.divergences.len(), 1, "{:?}", r.divergences);
    assert!(
        r.divergences[0].contains("settings linha 0"),
        "{}",
        r.divergences[0]
    );
    assert_eq!(r.dumps, 2);
}

#[test]
fn chamada_pulada_carrega_o_retrato_seguinte_em_vez_de_comparar() {
    let dir = TempDir::new("t6-skip");
    let base = fresh_dump();
    let changed = with_setting(&base, "k", "v");
    let path = write_transcript(
        &dir,
        json!([
            { "op": "call", "channel": "grao:nao.portado", "args": [], "now": "2026-12-09T10:00:00", "result": null },
            { "op": "dump", "tables": changed },
            { "op": "call", "channel": "grao:settings.get", "args": ["ultimaConta"], "now": "2026-12-09T10:00:00", "result": null },
            { "op": "call", "channel": "grao:settings.set", "args": ["ultimaConta", "1"], "now": "2026-12-09T10:00:00", "result": null },
            { "op": "dump", "tables": {
                "userVersion": changed["userVersion"], "applicationId": changed["applicationId"],
                "tables": { "settings": { "columns": ["rowid", "key", "value"], "rows": [[1, "k", "v"], [2, "ultimaConta", "1"]] } } } }
        ]),
    );
    let r = Replay::run(&path, &[]).unwrap();
    assert_eq!(
        (r.calls, r.checked, r.skipped, r.resynced, r.dumps),
        (3, 2, 1, 1, 1)
    );
    // O retrato final só tem `settings`: a comparação acusa as tabelas, não a linha.
    assert_eq!(r.divergences.len(), 1, "{:?}", r.divergences);
    assert!(r.divergences[0].contains("tabelas"), "{}", r.divergences[0]);
    // Com `only`, o canal fica de fora e o retrato seguinte é carregado.
    let r = Replay::run(&path, &["grao:accounts."]).unwrap();
    assert_eq!((r.checked, r.skipped, r.resynced, r.dumps), (0, 3, 2, 0));
    assert!(r.divergences.is_empty());
}

#[test]
fn roteiro_que_nao_e_de_dados_e_recusado() {
    let path = common::conformance_dir().join("transcripts/casca-titlebar.json");
    assert!(Replay::run(&path, &[]).is_err());
}

#[test]
fn roteiros_de_dados_nos_canais_desta_tarefa() {
    let mut total = ReplayReport::default();
    let mut divergences = Vec::new();
    let mut files = 0;
    let mut checked_by_file = Vec::new();
    for path in data_transcripts() {
        let name = path.file_stem().unwrap().to_string_lossy().to_string();
        let r = Replay::run(&path, &repo_calls::CHANNELS).unwrap_or_else(|e| panic!("{name}: {e}"));
        files += 1;
        total.calls += r.calls;
        total.checked += r.checked;
        total.skipped += r.skipped;
        total.dumps += r.dumps;
        total.resynced += r.resynced;
        total.sql += r.sql;
        checked_by_file.push((name.clone(), r.checked));
        divergences.extend(r.divergences.into_iter().map(|d| format!("{name}: {d}")));
    }
    eprintln!(
        "roteiros: {files} arquivos, {} chamadas ({} conferidas, {} puladas), {} retratos conferidos, {} recarregados, {} sql, {} divergências",
        total.calls,
        total.checked,
        total.skipped,
        total.dumps,
        total.resynced,
        total.sql,
        divergences.len()
    );
    assert!(divergences.is_empty(), "{}", divergences.join("\n"));
    let checked = |n: &str| {
        checked_by_file
            .iter()
            .find(|(f, _)| f == n)
            .map_or(0, |(_, c)| *c)
    };
    // O roteiro desta tarefa e o dos carimbos de hora têm de ser conferidos de verdade, não só pulados.
    assert!(
        checked("contas-categorias-etiquetas") >= 80,
        "{checked_by_file:?}"
    );
    assert!(checked("carimbos-de-hora") > 0, "{checked_by_file:?}");
    assert!(total.checked > 200, "{}", total.checked);
}

/// Os canais do repositório de lançamentos (Tarefa 7).
const TRANSACTION_CHANNELS: [&str; 12] = [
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
    "grao:cards.pay",
];

#[test]
fn roteiros_nos_canais_de_lancamentos() {
    let mut per_channel: Vec<(String, usize, usize)> = Vec::new();
    let mut per_file = Vec::new();
    let mut divergences = Vec::new();
    for path in data_transcripts() {
        let name = path.file_stem().unwrap().to_string_lossy().to_string();
        let r = Replay::run(&path, &repo_calls::CHANNELS).unwrap_or_else(|e| panic!("{name}: {e}"));
        divergences.extend(r.divergences.iter().map(|d| format!("{name}: {d}")));
        let mut checked = 0;
        for (c, ok, skip) in r.by_channel {
            if !TRANSACTION_CHANNELS.contains(&c.as_str()) {
                continue;
            }
            checked += ok;
            match per_channel.iter_mut().find(|(x, _, _)| *x == c) {
                Some(e) => {
                    e.1 += ok;
                    e.2 += skip;
                }
                None => per_channel.push((c, ok, skip)),
            }
        }
        per_file.push((name, checked));
    }
    let (ok, skip) = per_channel
        .iter()
        .fold((0, 0), |(a, b), (_, x, y)| (a + x, b + y));
    eprintln!("canais de lançamentos: {ok} conferidas, {skip} puladas");
    for (c, x, y) in &per_channel {
        eprintln!("  {c}: {x} conferidas, {y} puladas");
    }
    assert!(
        divergences.is_empty(),
        "{}",
        divergences.join(
            "
"
        )
    );
    let checked = |n: &str| per_file.iter().find(|(f, _)| f == n).map_or(0, |(_, c)| *c);
    // Os roteiros deste módulo são conferidos de verdade, não só pulados.
    for name in [
        "lancamentos",
        "cartao-compras-parcelas",
        "faturas-pagamentos-estornos",
        "carimbos-de-hora",
    ] {
        assert!(checked(name) >= 10, "{name}: {per_file:?}");
    }
    // Todo canal deste módulo aparece conferido em algum roteiro.
    for c in TRANSACTION_CHANNELS {
        assert!(
            per_channel.iter().any(|(x, ok, _)| x == c && *ok > 0),
            "{c}: {per_channel:?}"
        );
    }
}

/// Os canais do repositório de recorrências (Tarefa 8).
const RECURRENCE_CHANNELS: [&str; 12] = [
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
];

/// Os canais de dados que passam pela geração das cobranças (`fresh()` ou `archiving`) e não são visões.
const GENERATION_CHANNELS: [&str; 7] = [
    "grao:transactions.list",
    "grao:transactions.daySums",
    "grao:accounts.list",
    "grao:accounts.update",
    "grao:categories.update",
    "grao:categories.setArchived",
    "grao:cards.update",
];

#[test]
fn roteiros_nos_canais_de_recorrencias_e_da_geracao() {
    let mut per_channel: Vec<(String, usize, usize)> = Vec::new();
    let mut reasons: Vec<(String, String, usize)> = Vec::new();
    let mut per_file = Vec::new();
    let mut divergences = Vec::new();
    for path in data_transcripts() {
        let name = path.file_stem().unwrap().to_string_lossy().to_string();
        let r = Replay::run(&path, &[]).unwrap_or_else(|e| panic!("{name}: {e}"));
        divergences.extend(r.divergences.iter().map(|d| format!("{name}: {d}")));
        let mut checked = 0;
        for (c, ok, skip) in r.by_channel {
            if RECURRENCE_CHANNELS.contains(&c.as_str()) {
                checked += ok;
            }
            match per_channel.iter_mut().find(|(x, _, _)| *x == c) {
                Some(e) => {
                    e.1 += ok;
                    e.2 += skip;
                }
                None => per_channel.push((c, ok, skip)),
            }
        }
        for (c, why, n) in r.skip_reasons {
            match reasons.iter_mut().find(|(x, y, _)| *x == c && *y == why) {
                Some(e) => e.2 += n,
                None => reasons.push((c, why, n)),
            }
        }
        per_file.push((name, checked));
    }
    per_channel.sort();
    reasons.sort();
    eprintln!("por canal (conferidas, puladas):");
    for (c, x, y) in &per_channel {
        eprintln!("  {c}: {x} conferidas, {y} puladas");
    }
    eprintln!("puladas por motivo:");
    for (c, why, n) in &reasons {
        eprintln!("  {c}: {n} ({why})");
    }
    assert!(divergences.is_empty(), "{}", divergences.join("\n"));
    // Todo canal de recorrência é conferido de verdade em algum roteiro.
    for c in RECURRENCE_CHANNELS {
        assert!(
            per_channel.iter().any(|(x, ok, _)| x == c && *ok > 0),
            "{c}: {per_channel:?}"
        );
    }
    // Nos canais de recorrência e nos que geram, só a guarda (Tarefa 10) ainda pula.
    for (c, why, n) in &reasons {
        if RECURRENCE_CHANNELS.contains(&c.as_str()) || GENERATION_CHANNELS.contains(&c.as_str()) {
            assert_eq!(why, repo_calls::GUARD, "{c}: {n} puladas por {why}");
        }
    }
    let checked = |n: &str| per_file.iter().find(|(f, _)| f == n).map_or(0, |(_, c)| *c);
    for name in ["contas-fixas", "geracao-e-relogio"] {
        assert!(checked(name) >= 20, "{name}: {per_file:?}");
    }
}
