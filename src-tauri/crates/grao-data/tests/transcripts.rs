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
                        None
                    };
                    after_skipped_call = got.is_none();
                    match got {
                        None => r.skipped += 1,
                        Some(got) => {
                            r.checked += 1;
                            let expected = repo_calls::comparable(&s["result"]);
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
/// Só atende argumentos que a guarda do TS deixaria passar sem mudar nada; o resto devolve `None` (pulado).
/// Canais que em `ipc.ts` geram as cobranças antes (`fresh()`) não são atendidos; os que arquivam
/// (`archiving`) só são quando não há recorrência, porque aí a geração não faz nada.
mod repo_calls {
    use grao_data::db::connection::Db;
    use grao_data::repo::accounts::{create_account, update_account, AccountInput, AccountPatch};
    use grao_data::repo::cards::{create_card, update_card};
    use grao_data::repo::categories::{
        category_usage, create_category, list_categories, remove_category, set_category_archived,
        update_category, CategoryInput, CategoryPatch,
    };
    use grao_data::repo::settings::{get_setting, set_setting};
    use grao_data::repo::tags::{list_tags_with_usage, remove_tag, rename_tag};
    use grao_data::repo::{AppError, Res};
    use grao_data::shared::api::SETTING_KEYS;
    use grao_data::shared::text::{js_len, js_trim};
    use grao_data::shared::types::{AccountType, CardInput, CardPatch, CategoryKind};
    use serde::Serialize;
    use serde_json::{json, Map, Value};

    /// Os canais que este despacho atende.
    pub const CHANNELS: [&str; 15] = [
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
    ];

    /// O envelope sem a frase (`error` é da Tarefa 10).
    pub fn comparable(result: &Value) -> Value {
        match result {
            Value::Object(o) if o.contains_key("ok") => {
                let mut o = o.clone();
                o.remove("error");
                Value::Object(o)
            }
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
                let codes: Option<Vec<String>> = match &e {
                    AppError::Validation(c) => Some(c.clone()),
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

    fn no_recurrences(db: &Db) -> bool {
        db.conn()
            .query_row("SELECT COUNT(*) FROM recurrences", [], |r| {
                r.get::<_, i64>(0)
            })
            .is_ok_and(|n| n == 0)
    }

    /// `archiving(archived, ...)` sem efeito: `archived` ausente ou nenhuma recorrência.
    fn archiving_is_noop(db: &Db, archived: Option<bool>) -> bool {
        archived.is_none() || no_recurrences(db)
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

    /// O resultado comparável do canal, ou `None` se este despacho não o atende com esses argumentos.
    pub fn call(db: &Db, today: &str, channel: &str, args: &[Value]) -> Option<Value> {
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
                if !archiving_is_noop(db, p.archived) {
                    return None;
                }
                envelope(update_account(db, id, &p))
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
                if !archiving_is_noop(db, p.archived) {
                    return None;
                }
                envelope(update_category(db, id, &p))
            }
            "grao:categories.setArchived" if only(2) => {
                let (id, archived) = (id(a(0))?, a(1)?.as_bool()?);
                if !no_recurrences(db) {
                    return None;
                }
                envelope(set_category_archived(db, id, archived))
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
                if !archiving_is_noop(db, p.archived) {
                    return None;
                }
                envelope(update_card(db, id, &p, today))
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
