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
