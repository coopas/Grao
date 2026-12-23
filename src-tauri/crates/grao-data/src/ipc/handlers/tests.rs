use super::*;
use crate::clock::FixedClock;
use crate::repo::test_db::{mem, one};

fn call(db: &Db, clock: &FixedClock, channel: &str, args: Value) -> Result<Value, String> {
    call_data(Some(db), clock, channel, args.as_array().unwrap())
}

/// Uma conta, um cartão e uma conta fixa automática que cobra a partir de 10/12, criados em 08/12 (nada gerado).
fn with_recurrence() -> (Db, FixedClock) {
    let db = mem();
    let clock = FixedClock::at("2026-12-08T09:00:00").unwrap();
    let account = call(
        &db,
        &clock,
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
    )
    .unwrap();
    let account = account["value"]["id"].clone();
    let cats = call(&db, &clock, "grao:categories.list", json!([])).unwrap();
    let cat = cats
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["kind"] == "despesa" && c["parentId"].is_null())
        .unwrap()["id"]
        .clone();
    let card = call(&db, &clock, "grao:cards.create", json!([{ "name": "Cartão", "limitCents": 100000, "closingDay": 1, "dueDay": 10, "payAccountId": null }])).unwrap();
    assert_eq!(card["ok"], true, "{card}");
    let r = call(&db, &clock, "grao:recurrences.create", json!([{
        "kind": "despesa", "accountId": account, "cardId": null, "destAccountId": null, "categoryId": cat,
        "description": "Aluguel", "unit": "mes", "every": 1, "startDate": "2026-12-10", "endDate": null,
        "auto": true, "amountCents": 5000
    }]))
    .unwrap();
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(generated(&db), 0);
    clock.set("2026-12-10T09:00:00").unwrap();
    (db, clock)
}

fn generated(db: &Db) -> i64 {
    one(
        db,
        "SELECT COUNT(*) FROM transactions WHERE recurrence_id IS NOT NULL",
    )
}

#[test]
fn leitura_depois_da_virada_do_dia_ve_as_cobrancas_geradas() {
    let reads: [(&str, Value); 8] = [
        ("grao:accounts.list", json!([])),
        ("grao:transactions.list", json!([])),
        (
            "grao:transactions.daySums",
            json!(["2026-12-01", "2026-12-31"]),
        ),
        ("grao:cards.list", json!([])),
        ("grao:cards.invoices", json!([1])),
        ("grao:recurrences.list", json!([])),
        ("grao:calendar.get", json!(["2026-12-01", "2026-12-31"])),
        ("grao:dashboard.get", json!(["mes", "2026-12-10"])),
    ];
    for (channel, args) in reads {
        let (db, clock) = with_recurrence();
        let got = call(&db, &clock, channel, args).unwrap();
        assert_eq!(generated(&db), 1, "{channel}");
        if channel == "grao:transactions.list" {
            assert_eq!(got["total"], 1);
            assert_eq!(got["rows"][0]["date"], "2026-12-10");
        }
    }
}

#[test]
fn canais_que_nao_geram_nao_geram() {
    let reads: [(&str, Value); 8] = [
        ("grao:categories.list", json!([])),
        ("grao:tags.list", json!([])),
        ("grao:tags.listWithUsage", json!([])),
        ("grao:cards.choices", json!([1, "2026-12-10"])),
        ("grao:cards.previewPayment", json!([1, 100, "2026-12-10"])),
        ("grao:settings.get", json!(["ultimaConta"])),
        ("grao:settings.set", json!(["ultimaConta", "1"])),
        ("grao:categories.usage", json!([1])),
    ];
    for (channel, args) in reads {
        let (db, clock) = with_recurrence();
        call(&db, &clock, channel, args).unwrap();
        assert_eq!(generated(&db), 0, "{channel}");
    }
    // A guarda recusa antes de gerar.
    let (db, clock) = with_recurrence();
    let got = call(&db, &clock, "grao:transactions.list", json!([[]]));
    assert_eq!(got, Err("Dados inválidos: filtro.".to_string()));
    assert_eq!(generated(&db), 0);
}

#[test]
fn manutencao_recusa_com_envelope_ou_rejeicao() {
    let clock = FixedClock::at("2026-12-08T09:00:00").unwrap();
    let msg = AppError::Maintenance.to_string();
    for channel in DATA_CHANNELS {
        // Argumentos errados de propósito: a manutenção vem antes da guarda.
        let got = call_data(None, &clock, channel, &[json!("x")]);
        if PLAIN_CHANNELS.contains(&channel) {
            assert_eq!(got, Err(msg.clone()), "{channel}");
        } else {
            assert_eq!(
                got,
                Ok(json!({ "ok": false, "error": msg, "codes": ["manutencao"] })),
                "{channel}"
            );
        }
    }
}

#[test]
fn simples_rejeitam_e_com_envelope_resolvem() {
    let db = mem();
    let clock = FixedClock::at("2026-12-08T09:00:00").unwrap();
    assert_eq!(
        call(
            &db,
            &clock,
            "grao:settings.get",
            json!(["interno.proximoGrupoParcelas"])
        ),
        Err("Dados inválidos: chave de configuração.".to_string())
    );
    assert_eq!(
        call(
            &db,
            &clock,
            "grao:settings.set",
            json!(["ultimaConta", "1"])
        ),
        Ok(Value::Null)
    );
    assert_eq!(
        call(&db, &clock, "grao:settings.get", json!(["ultimaConta"])),
        Ok(json!("1"))
    );
    assert_eq!(
        call(&db, &clock, "grao:categories.usage", json!(["1"])),
        Ok(json!({ "ok": false, "error": "Dados inválidos: identificador." }))
    );
    assert_eq!(
        call(&db, &clock, "grao:categories.usage", json!([99999])),
        Ok(
            json!({ "ok": false, "error": "Esse item já não existe.", "codes": ["nao-encontrado"] })
        )
    );
    // `Result<void>`: `{ ok: true }` sem `value`.
    assert_eq!(
        call(&db, &clock, "grao:categories.setArchived", json!([1, true])),
        Ok(json!({ "ok": true }))
    );
    // `categories.remove`: destino ausente não move; `null` é recusado.
    assert_eq!(
        call(&db, &clock, "grao:categories.remove", json!([1, null])),
        Ok(json!({ "ok": false, "error": "Dados inválidos: categoria de destino." }))
    );
    assert!(call_data(Some(&db), &clock, "grao:backup.export", &[]).is_err());
    // A lista dos simples é parte da dos canais de dados.
    assert!(PLAIN_CHANNELS.iter().all(|c| DATA_CHANNELS.contains(c)));
}

#[test]
fn pagamento_com_data_futura_tem_codigo_e_explicado_troca_a_frase() {
    let (db, clock) = with_recurrence();
    let got = call(&db, &clock, "grao:cards.pay", json!([{ "cardId": 1, "invoiceId": 1, "accountId": 1, "amountCents": 100, "date": "2026-12-11" }])).unwrap();
    assert_eq!(
        got,
        json!({ "ok": false, "error": "Confira os dados: a data é inválida.", "codes": ["data"] })
    );
    // Pagar antes uma ocorrência com data de pagamento futura: a frase própria de `SETTLE_TEXT`.
    let got = call(
        &db,
        &clock,
        "grao:recurrences.settle",
        json!([1, "2027-01-10", { "date": "2026-12-11", "accountId": 1 }]),
    )
    .unwrap();
    assert_eq!(got["codes"], json!(["data"]), "{got}");
    assert!(
        got["error"]
            .as_str()
            .unwrap()
            .starts_with("Confira as datas:"),
        "{got}"
    );
}

/// As leituras que geram antes (`fresh()`, `ipc.ts:150-154` e os handlers que a chamam; as oito do TS e as
/// visões novas que somam lançamentos do mês).
const GENERATING_READS: [&str; 19] = [
    "grao:accounts.list",
    "grao:transactions.list",
    "grao:transactions.daySums",
    "grao:cards.list",
    "grao:cards.invoices",
    "grao:recurrences.list",
    "grao:calendar.get",
    "grao:dashboard.get",
    "grao:people.summary",
    "grao:planning.months",
    "grao:investments.overview",
    "grao:investments.detail",
    "grao:investments.curve",
    "grao:investments.simulate",
    "grao:investments.simulateGoal",
    "grao:investments.alerts",
    "grao:contributions.list",
    "grao:month.summary",
    "grao:month.simulatePurchase",
];

/// Um banco de 08/12 com tudo o que os 46 canais precisam para uma chamada que passa nas guardas: a conta 1 com
/// a conta fixa automática que cobra em 10/12 (a única cuja cobrança se conta), a conta 2, um cartão com uma
/// compra parcelada, um lançamento com etiqueta, uma conta fixa futura na conta 2 e os pacotes de desfazer de
/// um lançamento, de um grupo e de uma conta fixa. Depois, o relógio vai para 12/12 (a cobrança de 10/12 é
/// devida e ainda não foi gerada).
struct Fixture {
    db: Db,
    clock: FixedClock,
    cat: Value,
    spare_cats: Vec<Value>,
    card: Value,
    group_tx: Value,
    invoice: Value,
    tx: Value,
    future_rec: Value,
    removed_tx: Value,
    removed_group: Value,
    removed_rec: Value,
}

fn value(v: Value) -> Value {
    assert_eq!(v["ok"], true, "{v}");
    v["value"].clone()
}

fn recurrence_input(account: i64, cat: &Value, start: &str, auto: bool) -> Value {
    json!({
        "kind": "despesa", "accountId": account, "cardId": null, "destAccountId": null, "categoryId": cat,
        "description": "Conta fixa", "unit": "mes", "every": 1, "startDate": start, "endDate": null,
        "auto": auto, "amountCents": 5000
    })
}

fn fixture() -> Fixture {
    let db = mem();
    let clock = FixedClock::at("2026-12-08T09:00:00").unwrap();
    let c = |channel: &str, args: Value| call(&db, &clock, channel, args).unwrap();
    for name in ["Conta", "Outra"] {
        value(c(
            "grao:accounts.create",
            json!([{ "name": name, "type": "corrente", "initialBalanceCents": 0 }]),
        ));
    }
    let cats = c("grao:categories.list", json!([]));
    let roots: Vec<Value> = cats
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == "despesa" && c["parentId"].is_null())
        .map(|c| c["id"].clone())
        .collect();
    let cat = roots[0].clone();
    let spare_cats = vec![
        value(c(
            "grao:categories.create",
            json!([{ "name": "Sobra 1", "kind": "despesa" }]),
        ))["id"]
            .clone(),
        value(c(
            "grao:categories.create",
            json!([{ "name": "Sobra 2", "kind": "despesa" }]),
        ))["id"]
            .clone(),
    ];
    let card = value(c(
        "grao:cards.create",
        json!([{ "name": "Cartão", "limitCents": 1000000, "closingDay": 1, "dueDay": 10, "payAccountId": 2 }]),
    ))["id"]
        .clone();
    let buy = |installments: i64| {
        value(c(
            "grao:transactions.create",
            json!([{ "kind": "despesa", "status": "pago", "date": "2026-12-01", "amountCents": 3000,
                "accountId": null, "cardId": card, "categoryId": cat, "installments": installments }]),
        ))
    };
    let group = buy(3);
    let group_tx = group["id"].clone();
    let invoice = group["invoiceId"].clone();
    let spend = || {
        value(c(
            "grao:transactions.create",
            json!([{ "kind": "despesa", "status": "pago", "date": "2026-12-01", "amountCents": 100,
                "accountId": 2, "categoryId": cat, "tags": ["casa"] }]),
        ))
    };
    let tx = spend()["id"].clone();
    let gone = spend()["id"].clone();
    let removed_tx = value(c("grao:transactions.remove", json!([gone])));
    let other_group = buy(2)["id"].clone();
    let removed_group = value(c("grao:transactions.removeGroup", json!([other_group])));
    let r = value(c(
        "grao:recurrences.create",
        json!([recurrence_input(1, &cat, "2026-12-10", true)]),
    ));
    assert_eq!(r["id"], 1);
    let future_rec = value(c(
        "grao:recurrences.create",
        json!([recurrence_input(2, &cat, "2027-06-01", false)]),
    ))["id"]
        .clone();
    let gone_rec = value(c(
        "grao:recurrences.create",
        json!([recurrence_input(2, &cat, "2027-06-05", false)]),
    ))["id"]
        .clone();
    let removed_rec = value(c("grao:recurrences.remove", json!([gone_rec, false])));
    value(c("grao:people.create", json!(["Ana"])));
    assert_eq!(charges(&db), 0);
    clock.set("2026-12-12T09:00:00").unwrap();
    Fixture {
        db,
        clock,
        cat,
        spare_cats,
        card,
        group_tx,
        invoice,
        tx,
        future_rec,
        removed_tx,
        removed_group,
        removed_rec,
    }
}

/// As cobranças da conta fixa 1 (a devida).
fn charges(db: &Db) -> i64 {
    one(
        db,
        "SELECT COUNT(*) FROM transactions WHERE recurrence_id = 1",
    )
}

/// Uma chamada que passa nas guardas, para cada canal de dados.
fn valid_args(f: &Fixture, channel: &str) -> Value {
    let rec = |start: &str| recurrence_input(2, &f.cat, start, false);
    let spend = json!({ "kind": "despesa", "status": "pago", "date": "2026-12-11", "amountCents": 100,
        "accountId": 2, "categoryId": f.cat });
    let on_card = json!({ "kind": "despesa", "status": "pago", "date": "2026-12-01", "amountCents": 3000,
        "accountId": null, "cardId": f.card, "categoryId": f.cat });
    match channel {
        "grao:accounts.list" => json!([]),
        "grao:accounts.create" => {
            json!([{ "name": "Nova", "type": "corrente", "initialBalanceCents": 0 }])
        }
        "grao:accounts.update" => json!([2, { "name": "Outra 2" }]),
        "grao:categories.list" => json!([]),
        "grao:categories.create" => json!([{ "name": "Nova", "kind": "despesa" }]),
        "grao:categories.update" => json!([f.cat, { "name": "Renomeada" }]),
        "grao:categories.setArchived" => json!([f.spare_cats[0], true]),
        "grao:categories.usage" => json!([f.cat]),
        "grao:categories.remove" => json!([f.spare_cats[1]]),
        "grao:transactions.list" => json!([]),
        "grao:transactions.create" => json!([spend]),
        "grao:transactions.update" => json!([f.tx, spend]),
        "grao:transactions.remove" => json!([f.tx]),
        "grao:transactions.restore" => json!([f.removed_tx]),
        "grao:transactions.updateGroup" => json!([f.group_tx, on_card]),
        "grao:transactions.removeGroup" => json!([f.group_tx]),
        "grao:transactions.restoreMany" => json!([f.removed_group]),
        "grao:transactions.daySums" => json!(["2026-12-01", "2026-12-31"]),
        "grao:transactions.move" => json!([f.group_tx, 1]),
        "grao:tags.list" | "grao:tags.listWithUsage" => json!([]),
        "grao:tags.rename" => json!(["casa", "lar"]),
        "grao:tags.remove" => json!(["casa"]),
        "grao:cards.list" => json!([]),
        "grao:cards.create" => {
            json!([{ "name": "Outro", "limitCents": 1000, "closingDay": 5, "dueDay": 15,
            "payAccountId": null }])
        }
        "grao:cards.update" => json!([f.card, { "name": "Novo nome" }]),
        "grao:cards.invoices" => json!([f.card]),
        "grao:cards.choices" => json!([f.card, "2026-12-11"]),
        "grao:cards.previewPayment" => json!([f.card, 100, "2026-12-11"]),
        "grao:cards.pay" => json!([{ "cardId": f.card, "invoiceId": f.invoice, "accountId": 2,
            "amountCents": 100, "date": "2026-12-11" }]),
        "grao:recurrences.list" => json!([]),
        "grao:recurrences.create" => json!([rec("2027-07-01")]),
        "grao:recurrences.update" => json!([f.future_rec, rec("2027-06-01")]),
        "grao:recurrences.setPaused" => json!([f.future_rec, true]),
        "grao:recurrences.end" => json!([f.future_rec]),
        "grao:recurrences.changeAmount" => json!([f.future_rec, "2027-07-01", 200]),
        "grao:recurrences.move" => {
            json!([f.future_rec, { "lastDate": "2027-06-01", "input": rec("2027-08-01"), "steps": [] }])
        }
        "grao:recurrences.repair" => json!([f.future_rec]),
        "grao:recurrences.settle" => {
            json!([f.future_rec, "2027-06-01", { "date": "2026-12-11", "accountId": 2 }])
        }
        "grao:recurrences.fromTransaction" => json!([f.tx, false]),
        "grao:recurrences.remove" => json!([f.future_rec, false]),
        "grao:recurrences.restore" => json!([f.removed_rec]),
        "grao:calendar.get" => json!(["2026-12-01", "2026-12-31"]),
        "grao:dashboard.get" => json!(["mes", "2026-12-12"]),
        "grao:settings.get" => json!(["ultimaConta"]),
        "grao:settings.set" => json!(["ultimaConta", "1"]),
        "grao:people.list" => json!([]),
        "grao:people.summary" => json!(["2026-12"]),
        "grao:people.create" => json!(["Bia"]),
        "grao:people.rename" => json!([1, "Ana Maria"]),
        "grao:people.usage" => json!([1]),
        "grao:people.remove" => json!([1, false]),
        "grao:budgets.list" => json!([]),
        "grao:budgets.set" => json!([f.cat, 50000]),
        "grao:goals.list" | "grao:goals.yields" => json!([]),
        "grao:goals.set" => json!([2, { "goalCents": 100000, "yieldBp": 85 }]),
        "grao:goals.launchYield" => json!([2, "2026-12"]),
        "grao:planning.months" => json!(["2026-12", 6]),
        "grao:cards.installments" | "grao:repair.check" => json!([]),
        "grao:repair.apply" => json!([[{ "key": "sobras-de-contas-fixas", "ids": [1] }]]),
        "grao:repair.undo" => json!([[f.removed_tx]]),
        "grao:investments.overview" | "grao:investments.alerts" | "grao:rates.status" => json!([]),
        "grao:month.summary" => json!([null]),
        "grao:investments.detail"
        | "grao:investments.toManual"
        | "grao:investments.unlink"
        | "grao:contributions.remove" => json!([2]),
        "grao:investments.curve" => json!([null, "6m"]),
        "grao:investments.previewLink" | "grao:investments.link" => {
            json!([{ "accountId": 2, "profile": { "product": "manual", "liquidity": "diaria" } }])
        }
        "grao:investments.edit" => {
            json!([{ "accountId": 2, "profile": { "product": "manual", "liquidity": "diaria" } }])
        }
        "grao:investments.setClosed" => json!([2, true]),
        "grao:investments.contribute" => {
            json!([{ "accountId": 2, "sourceAccountId": 1, "amountCents": 100, "date": "2026-12-11" }])
        }
        "grao:investments.simulate" => json!([{ "accountId": 2, "want": "total" }]),
        "grao:investments.redeem" => {
            json!([{ "accountId": 2, "destAccountId": 1, "date": "2026-12-11", "want": "total" }])
        }
        "grao:investments.settle" => json!([{ "eventId": 1, "settledOn": "2026-12-11" }]),
        "grao:investments.reconcile" => json!([{ "eventId": 1 }]),
        "grao:investments.revert" => json!([1, ""]),
        "grao:investments.check" => {
            json!([{ "accountId": 2, "date": "2026-12-11", "basis": "bruto", "valueCents": 100 }])
        }
        "grao:investments.changeRate" => {
            json!([{ "accountId": 2, "from": "2026-12-11", "cdiBp": 11000, "existing": false }])
        }
        "grao:investments.simulateGoal" => json!([{ "goalCents": 100000 }]),
        "grao:investments.dismissAlert" => json!(["saldo:2026-12"]),
        "grao:contributions.list" => json!([2, "2026-12", 12]),
        "grao:contributions.save" => {
            json!([{ "accountId": 2, "sourceAccountId": 1, "day": 5, "policy": "antes",
            "steps": [{ "fromMonth": "2026-12", "amountCents": 100 }] }])
        }
        "grao:contributions.setMonth" => {
            json!([{ "accountId": 2, "month": "2026-12", "amountCents": 0 }])
        }
        "grao:contributions.postpone" => json!([2, "2026-12"]),
        "grao:month.simulatePurchase" => json!([{ "amountCents": 20000 }]),
        "grao:rates.list" => json!(["2026-12-01", "2026-12-11"]),
        other => panic!("sem argumentos para {other}"),
    }
}

/// A guarda recusou: a rejeição de um simples, ou o envelope sem códigos com "Dados inválidos".
fn guard_refused(got: &Result<Value, String>) -> bool {
    match got {
        Err(m) => m.starts_with("Dados inválidos"),
        Ok(v) => {
            v["ok"] == false
                && v.get("codes").is_none()
                && v["error"]
                    .as_str()
                    .is_some_and(|e| e.starts_with("Dados inválidos"))
        }
    }
}

#[test]
fn so_as_leituras_que_somam_geram_e_so_depois_da_guarda() {
    // O arquivamento também gera (`archiving`): `categories.setArchived` sempre passa por ele; os outros três
    // canais que arquivam são chamados sem `archived` e não geram.
    const ARCHIVING: [&str; 1] = ["grao:categories.setArchived"];
    for channel in DATA_CHANNELS {
        let f = fixture();
        let got = call(&f.db, &f.clock, channel, valid_args(&f, channel));
        assert!(!guard_refused(&got), "{channel}: {got:?}");
        let generates = GENERATING_READS.contains(&channel) || ARCHIVING.contains(&channel);
        assert_eq!(charges(&f.db), i64::from(generates), "{channel}: {got:?}");
    }
    // Recusada pela guarda, uma leitura que gera não gera (as três sem argumento não têm guarda).
    let refused: [(&str, Value); 5] = [
        ("grao:transactions.list", json!([[]])),
        ("grao:transactions.daySums", json!([null, "2026-12-31"])),
        ("grao:cards.invoices", json!([null])),
        ("grao:calendar.get", json!(["2026-12-01", null])),
        ("grao:dashboard.get", json!([null, "2026-12-12"])),
    ];
    for (channel, args) in refused {
        let f = fixture();
        let before = crate::db::dump::dump(f.db.conn(), false).unwrap();
        let got = call(&f.db, &f.clock, channel, args);
        assert!(guard_refused(&got), "{channel}: {got:?}");
        assert_eq!(
            crate::db::dump::dump(f.db.conn(), false).unwrap(),
            before,
            "{channel}"
        );
    }
}

/// Conta 2 com uma conta fixa automática que cobra em 10/12, arquivada em 08/12; o relógio em 10/12 (o dia
/// da cobrança: desarquivando hoje, ela entra uma vez).
fn archived_with_charge_today() -> (Db, FixedClock) {
    let db = mem();
    let clock = FixedClock::at("2026-12-08T09:00:00").unwrap();
    let c = |channel: &str, args: Value| call(&db, &clock, channel, args).unwrap();
    value(c(
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
    ));
    let cats = c("grao:categories.list", json!([]));
    let cat = cats
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["kind"] == "despesa" && c["parentId"].is_null())
        .unwrap()["id"]
        .clone();
    value(c(
        "grao:recurrences.create",
        json!([recurrence_input(1, &cat, "2026-12-10", true)]),
    ));
    value(c("grao:accounts.update", json!([1, { "archived": true }])));
    clock.set("2026-12-10T09:00:00").unwrap();
    (db, clock)
}

#[test]
fn desarquivar_que_falha_nao_gera_e_o_que_da_certo_gera() {
    let (db, clock) = archived_with_charge_today();
    let got = call(
        &db,
        &clock,
        "grao:accounts.update",
        json!([1, { "archived": false, "name": "" }]),
    )
    .unwrap();
    assert_eq!(got["codes"], json!(["nome"]), "{got}");
    assert_eq!(charges(&db), 0);
    // Categoria que não existe: nada muda.
    let got = call(
        &db,
        &clock,
        "grao:categories.setArchived",
        json!([99999, false]),
    )
    .unwrap();
    assert_eq!(got["codes"], json!(["nao-encontrado"]), "{got}");
    assert_eq!(charges(&db), 0);
    // Desarquivar de verdade no dia da cobrança: a geração depois do `apply` cobra o dia.
    let got = call(
        &db,
        &clock,
        "grao:accounts.update",
        json!([1, { "archived": false }]),
    )
    .unwrap();
    assert_eq!(got["ok"], true, "{got}");
    assert_eq!(charges(&db), 1);
}

#[test]
fn pagar_antes_com_dois_codigos_nao_troca_a_frase() {
    // `explained` só troca com UM código: com dois, a frase de "Confira os dados".
    let f = fixture();
    value(
        call(
            &f.db,
            &f.clock,
            "grao:categories.setArchived",
            json!([f.cat, true]),
        )
        .unwrap(),
    );
    let got = call(
        &f.db,
        &f.clock,
        "grao:recurrences.settle",
        json!([f.future_rec, "2027-06-01", { "date": "2026-12-11", "accountId": 999 }]),
    )
    .unwrap();
    assert_eq!(
        got,
        json!({ "ok": false, "error": "Confira os dados: a conta é inválida; a categoria é inválida.", "codes": ["conta", "categoria"] })
    );
}

/// As caixinhas pela ponte, do vínculo ao resgate, com os nomes que a tela usa; pacotes errados param na guarda.
#[test]
fn caixinha_pela_ponte() {
    let db = mem();
    let clock = FixedClock::at("2026-12-22T09:00:00").unwrap();
    let c = |channel: &str, args: Value| call(&db, &clock, channel, args).unwrap();
    value(c(
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 500000 }]),
    ));
    let profile = json!({ "product": "cdb", "liquidity": "diaria", "cdiBp": 10000 });
    let pack = json!([{ "name": "Reserva", "profile": profile, "goalCents": 1000000 }]);
    let preview = value(c("grao:investments.previewLink", pack.clone()));
    assert_eq!(preview["position"]["grossCents"], 0);
    assert_eq!(
        value(c("grao:investments.overview", json!([])))["positions"],
        json!([])
    );
    let made = value(c("grao:investments.link", pack));
    let id = made["accountId"].clone();
    assert_eq!(
        (&made["mode"], &made["goalPercent"], &made["saved"]),
        (&json!("cdi"), &json!(0), &json!(true))
    );
    let put = json!([{ "accountId": id, "sourceAccountId": 1, "amountCents": 80000, "date": "2026-12-22", "requestId": "a", "expectedVersion": made["version"] }]);
    let moved = value(c("grao:investments.contribute", put.clone()));
    assert_eq!(moved["repeated"], false);
    assert_eq!(
        value(c("grao:investments.contribute", put))["repeated"],
        true
    );
    let d = c("grao:dashboard.get", json!(["mes", "2026-12-22"]));
    assert_eq!(
        (&d["savedCents"], &d["savedEstimatedCents"]),
        (&json!(80000), &json!(80000))
    );
    let detail = value(c("grao:investments.detail", json!([id, 0])));
    assert_eq!(detail["events"][0]["kind"], "aporte");
    let out = value(c(
        "grao:investments.redeem",
        json!([{ "accountId": id, "destAccountId": 1, "date": "2026-12-22", "want": "bruto", "amountCents": 30000, "settledOn": "2026-12-22" }]),
    ));
    assert_eq!(out["event"]["amountCents"], 30000);
    assert_eq!(
        value(c("grao:month.summary", json!([])))["cashSettledCents"],
        450000
    );
    value(c(
        "grao:investments.revert",
        json!([out["event"]["id"], "engano", null]),
    ));
    for (channel, args, what) in [
        (
            "grao:investments.contribute",
            json!([{ "accountId": id, "amountCents": 1.5, "date": "2026-12-22" }]),
            "aporte",
        ),
        (
            "grao:investments.contribute",
            json!([{ "accountId": id, "amountCents": 1, "date": "2026-12-22", "extra": 1 }]),
            "aporte",
        ),
        ("grao:investments.redeem", json!([]), "resgate"),
        (
            "grao:investments.link",
            json!([{ "profile": { "product": "fundo", "liquidity": "diaria" } }]),
            "caixinha",
        ),
        ("grao:month.summary", json!(["ano"]), "até quando"),
        ("grao:investments.curve", json!([id, "10a"]), "período"),
        ("grao:rates.list", json!(["2026-13-01", "2026-12-01"]), "de"),
    ] {
        assert_eq!(
            c(channel, args),
            json!({ "ok": false, "error": format!("Dados inválidos: {what}.") }),
            "{channel}"
        );
    }
}
