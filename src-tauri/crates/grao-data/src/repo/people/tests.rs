//! Pessoas pelos canais: cadastro, de quem é cada lançamento e conta fixa, as contas do mês e a exclusão.

use crate::clock::FixedClock;
use crate::db::connection::Db;
use crate::ipc::handlers::call_data;
use crate::repo::test_db::{mem, one};
use serde_json::{json, Value};

struct Env {
    db: Db,
    clock: FixedClock,
}

impl Env {
    /// 10/12/2026: a conta 1 ("Conta"), um cartão que fecha dia 1 e as pessoas Ana (1) e Bia (2).
    fn new() -> Env {
        let env = Env {
            db: mem(),
            clock: FixedClock::at("2026-12-10T09:00:00").unwrap(),
        };
        env.ok(
            "grao:accounts.create",
            json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
        );
        env.ok(
            "grao:cards.create",
            json!([{ "name": "Cartão", "limitCents": 100000, "closingDay": 1, "dueDay": 10, "payAccountId": 1 }]),
        );
        env.ok("grao:people.create", json!(["Bia"]));
        env.ok("grao:people.create", json!(["Ana"]));
        env
    }

    fn call(&self, channel: &str, args: Value) -> Value {
        match call_data(
            Some(&self.db),
            &self.clock,
            channel,
            args.as_array().unwrap(),
        ) {
            Ok(v) => v,
            Err(e) => json!({ "rejected": e }),
        }
    }

    fn ok(&self, channel: &str, args: Value) -> Value {
        let v = self.call(channel, args);
        assert_eq!(v["ok"], true, "{channel}: {v}");
        v["value"].clone()
    }

    fn codes(&self, channel: &str, args: Value) -> Value {
        let v = self.call(channel, args);
        assert_eq!(v["ok"], false, "{channel}: {v}");
        v["codes"].clone()
    }

    fn spend(&self, date: &str, cents: i64, person: Value) -> Value {
        self.ok(
            "grao:transactions.create",
            json!([{ "kind": "despesa", "status": "pago", "date": date, "amountCents": cents,
                "accountId": 1, "categoryId": 1, "personId": person }]),
        )
    }

    fn summary(&self, month: &str) -> Value {
        self.call("grao:people.summary", json!([month]))
    }
}

#[test]
fn cadastro_em_ordem_de_nome_sem_repetir() {
    let env = Env::new();
    let list = env.call("grao:people.list", json!([]));
    assert_eq!(
        list,
        json!([{ "id": 2, "name": "Ana" }, { "id": 1, "name": "Bia" }])
    );
    // Nome repetido (sem diferenciar maiúsculas) é recusado; o próprio nome no renomear, não.
    assert_eq!(
        env.codes("grao:people.create", json!(["  ana "])),
        json!(["existe"])
    );
    assert_eq!(
        env.ok("grao:people.rename", json!([2, "ANA"]))["name"],
        "ANA"
    );
    assert_eq!(
        env.codes("grao:people.rename", json!([2, "bia"])),
        json!(["existe"])
    );
    // Nome vazio ou longo demais: a guarda recusa.
    let v = env.call("grao:people.create", json!(["   "]));
    assert_eq!(v["error"], "Dados inválidos: nome da pessoa.");
    let v = env.call("grao:people.create", json!(["x".repeat(61)]));
    assert_eq!(v["error"], "Dados inválidos: nome da pessoa.");
    assert_eq!(
        env.ok("grao:people.create", json!(["  Caio  "]))["name"],
        "Caio"
    );
    assert_eq!(
        env.codes("grao:people.rename", json!([99, "Zé"])),
        json!(["nao-encontrado"])
    );
}

#[test]
fn lancamento_de_alguem_e_os_estados_do_campo() {
    let env = Env::new();
    let t = env.spend("2026-12-05", 1000, json!(2));
    assert_eq!(t["personId"], 2);
    // Sem pessoa, o campo nem aparece (as respostas de antes ficam iguais).
    let mine = env.spend("2026-12-05", 500, Value::Null);
    assert!(mine.get("personId").is_none(), "{mine}");
    // Editar sem `personId` mantém; `null` tira.
    let edit = |person: Option<Value>| {
        let mut input = json!({ "kind": "despesa", "status": "pago", "date": "2026-12-06", "amountCents": 1200,
            "accountId": 1, "categoryId": 1 });
        if let Some(p) = person {
            input["personId"] = p;
        }
        env.ok("grao:transactions.update", json!([t["id"], input]))
    };
    assert_eq!(edit(None)["personId"], 2);
    assert_eq!(edit(Some(json!(1)))["personId"], 1);
    assert!(edit(Some(Value::Null)).get("personId").is_none());
    // Pessoa que não existe, ou numa transferência: 'pessoa'.
    let bad = json!({ "kind": "despesa", "status": "pago", "date": "2026-12-06", "amountCents": 1,
        "accountId": 1, "categoryId": 1, "personId": 9 });
    assert_eq!(
        env.codes("grao:transactions.create", json!([bad])),
        json!(["pessoa"])
    );
    env.ok(
        "grao:accounts.create",
        json!([{ "name": "Poupança", "type": "poupanca", "initialBalanceCents": 0 }]),
    );
    let transfer = json!({ "kind": "transferencia", "status": "pago", "date": "2026-12-06", "amountCents": 1,
        "accountId": 1, "destAccountId": 2, "personId": 1 });
    let v = env.call("grao:transactions.create", json!([transfer]));
    assert_eq!(v["codes"], json!(["pessoa"]), "{v}");
    assert!(v["error"].as_str().unwrap().contains("a pessoa é inválida"));
    // O filtro da lista: só os dela.
    env.spend("2026-12-07", 300, json!(2));
    let page = env.call("grao:transactions.list", json!([{ "personId": 2 }]));
    assert_eq!(page["total"], 1);
    assert_eq!(page["rows"][0]["amountCents"], 300);
}

#[test]
fn compra_parcelada_de_alguem_toda_parcela_herda() {
    let env = Env::new();
    let first = env.ok(
        "grao:transactions.create",
        json!([{ "kind": "despesa", "status": "pago", "date": "2026-12-05", "amountCents": 3000,
            "accountId": null, "cardId": 1, "categoryId": 1, "installments": 3, "personId": 1 }]),
    );
    assert_eq!(first["personId"], 1);
    assert_eq!(
        one::<i64>(
            &env.db,
            "SELECT COUNT(*) FROM transaction_people WHERE person_id = 1"
        ),
        3
    );
    // "Esta e as próximas" troca a pessoa da 2 em diante.
    let page = env.call("grao:transactions.list", json!([{ "personId": 1 }]));
    let second = page["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["installment"]["number"] == 2)
        .unwrap()
        .clone();
    let input = json!({ "kind": "despesa", "status": "pago", "date": second["date"], "amountCents": 1000,
        "accountId": null, "cardId": 1, "categoryId": 1, "personId": 2 });
    let changed = env.ok(
        "grao:transactions.updateGroup",
        json!([second["id"], input]),
    );
    assert_eq!(changed.as_array().unwrap().len(), 2);
    assert!(changed
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t["personId"] == 2));
    // As contas de dezembro: a parcela 1 (de Bia) no mês; as outras duas (de Ana) a vir.
    let s = env.summary("2026-12");
    let ana = &s[0];
    let bia = &s[1];
    assert_eq!(
        (
            ana["name"].clone(),
            ana["monthCents"].clone(),
            ana["laterCents"].clone()
        ),
        (json!("Ana"), json!(0), json!(2000))
    );
    assert_eq!(bia["monthCents"], 1000);
    assert_eq!(bia["owedCents"], 1000);
    assert_eq!(ana["totalCents"], 2000);
}

#[test]
fn contas_do_mes_com_pagamento_estorno_e_credito() {
    let env = Env::new();
    env.spend("2026-11-20", 4000, json!(1)); // novembro: ainda devido em dezembro
    env.spend("2026-12-05", 1000, json!(1));
    env.spend("2027-01-05", 700, json!(1)); // depois do mês
                                            // Estorno no cartão marcado com ela: abate.
    env.ok(
        "grao:transactions.create",
        json!([{ "kind": "receita", "status": "pago", "date": "2026-12-06", "amountCents": 500,
            "accountId": null, "cardId": 1, "categoryId": 1, "personId": 1 }]),
    );
    // Pagamento dela (receita em conta, Reembolso).
    env.ok(
        "grao:transactions.create",
        json!([{ "kind": "receita", "status": "pago", "date": "2026-12-08", "amountCents": 2000,
            "accountId": 1, "categoryId": 29, "personId": 1 }]),
    );
    let s = env.summary("2026-12");
    let bia = s
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "Bia")
        .unwrap();
    assert_eq!(bia["monthCents"], 1000 - 500);
    assert_eq!(bia["owedCents"], 4000 + 1000 - 500 - 2000);
    assert_eq!(bia["laterCents"], 700);
    assert_eq!(bia["totalCents"], 4000 + 1000 - 500 - 2000 + 700);
    assert_eq!(bia["paidMonthCents"], 2000);
    // Um pagamento maior que o devido: crédito (abaixo de zero).
    env.ok(
        "grao:transactions.create",
        json!([{ "kind": "receita", "status": "pago", "date": "2026-12-09", "amountCents": 3000,
            "accountId": 1, "categoryId": 29, "personId": 1 }]),
    );
    let s = env.summary("2026-12");
    let bia = s
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "Bia")
        .unwrap();
    assert_eq!(bia["owedCents"], -500);
    // Quem não tem nada: zeros.
    let ana = s
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "Ana")
        .unwrap();
    assert_eq!(ana["totalCents"], 0);
    // Mês inválido: a guarda recusa.
    assert_eq!(
        env.call("grao:people.summary", json!(["2026-13"]))["rejected"],
        "Dados inválidos: mês."
    );
}

#[test]
fn apagar_a_pessoa_volta_tudo_para_meu_e_pergunta_dos_pagamentos() {
    for remove_payments in [false, true] {
        let env = Env::new();
        let t = env.spend("2026-12-05", 1000, json!(1));
        env.ok(
            "grao:transactions.create",
            json!([{ "kind": "receita", "status": "pago", "date": "2026-12-08", "amountCents": 600,
                "accountId": 1, "categoryId": 29, "personId": 1, "tags": ["pix"] }]),
        );
        env.ok(
            "grao:recurrences.create",
            json!([{ "kind": "despesa", "accountId": 1, "cardId": null, "destAccountId": null, "categoryId": 1,
                "description": "Academia", "unit": "mes", "every": 1, "startDate": "2027-01-05", "endDate": null,
                "auto": false, "amountCents": 9000, "personId": 1 }]),
        );
        let usage = env.ok("grao:people.usage", json!([1]));
        assert_eq!(
            usage,
            json!({ "charges": 1, "payments": 1, "paymentsCents": 600, "recurrences": 1 })
        );
        let out = env.ok("grao:people.remove", json!([1, remove_payments]));
        assert_eq!(out["removedPayments"], i64::from(remove_payments));
        // A despesa continua, sem a pessoa; a conta fixa também.
        let page = env.call("grao:transactions.list", json!([]));
        let spent = page["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == t["id"])
            .unwrap();
        assert!(spent.get("personId").is_none());
        assert_eq!(page["total"], if remove_payments { 1 } else { 2 });
        let recs = env.call("grao:recurrences.list", json!([]));
        assert!(recs[0].get("personId").is_none(), "{recs}");
        assert_eq!(
            one::<i64>(&env.db, "SELECT COUNT(*) FROM transaction_people"),
            0
        );
        assert_eq!(
            one::<i64>(&env.db, "SELECT COUNT(*) FROM transaction_tags"),
            i64::from(!remove_payments)
        );
        assert_eq!(
            env.codes("grao:people.remove", json!([1, false])),
            json!(["nao-encontrado"])
        );
    }
}

#[test]
fn desfazer_devolve_a_pessoa_se_ela_ainda_existe() {
    let env = Env::new();
    let t = env.spend("2026-12-05", 1000, json!(1));
    let removed = env.ok("grao:transactions.remove", json!([t["id"]]));
    assert_eq!(removed["personId"], 1);
    let back = env.ok("grao:transactions.restore", json!([removed.clone()]));
    assert_eq!(back["personId"], 1);
    let removed = env.ok("grao:transactions.remove", json!([back["id"]]));
    env.ok("grao:people.remove", json!([1, false]));
    let back = env.ok("grao:transactions.restore", json!([removed]));
    assert!(back.get("personId").is_none());
}

#[test]
fn conta_fixa_de_alguem_as_cobrancas_herdam() {
    let env = Env::new();
    let rec = |start: &str, person: Value| {
        json!({ "kind": "despesa", "accountId": 1, "cardId": null, "destAccountId": null, "categoryId": 1,
            "description": "Streaming", "unit": "mes", "every": 1, "startDate": start, "endDate": null,
            "auto": true, "amountCents": 4500, "personId": person })
    };
    let r = env.ok(
        "grao:recurrences.create",
        json!([rec("2026-11-10", json!(2))]),
    );
    assert_eq!(r["personId"], 2);
    // Novembro e dezembro já cobrados, os dois de Ana.
    let page = env.call("grao:transactions.list", json!([{ "personId": 2 }]));
    assert_eq!(page["total"], 2);
    // Pagar antes do dia a de janeiro: a linha também é dela.
    let paid = env.ok(
        "grao:recurrences.settle",
        json!([r["id"], "2027-01-10", { "date": "2026-12-10", "accountId": 1 }]),
    );
    assert_eq!(paid["personId"], 2);
    // Editar sem `personId` mantém; `null` tira (as cobranças já feitas continuam dela).
    let mut patch = rec("2026-11-10", json!(2));
    patch.as_object_mut().unwrap().remove("personId");
    patch.as_object_mut().unwrap().remove("amountCents");
    assert_eq!(
        env.ok("grao:recurrences.update", json!([r["id"], patch.clone()]))["personId"],
        2
    );
    patch["personId"] = Value::Null;
    let mine = env.ok("grao:recurrences.update", json!([r["id"], patch]));
    assert!(mine.get("personId").is_none());
    assert_eq!(
        env.call("grao:transactions.list", json!([{ "personId": 2 }]))["total"],
        3
    );
    // "Repetir todo mês" de um lançamento de alguém: a conta fixa é dela.
    let t = env.spend("2026-12-03", 2000, json!(1));
    let made = env.ok("grao:recurrences.fromTransaction", json!([t["id"], true]));
    assert_eq!(made["personId"], 1);
    // Mudar o dia: a nova continua de quem era.
    let moved = env.ok(
        "grao:recurrences.move",
        json!([made["id"], { "lastDate": "2026-12-09", "input": {
            "kind": "despesa", "accountId": 1, "cardId": null, "destAccountId": null, "categoryId": 1,
            "description": "Streaming", "unit": "mes", "every": 1, "startDate": "2027-01-15",
            "auto": true, "amountCents": 2000 }, "steps": [] }]),
    );
    assert_eq!(moved["personId"], 1);
    // Excluir e desfazer: volta com a pessoa.
    let removal = env.ok("grao:recurrences.remove", json!([moved["id"], false]));
    assert_eq!(removal["recurrence"]["personId"], 1);
    let back = env.ok("grao:recurrences.restore", json!([removal]));
    assert_eq!(back["personId"], 1);
    // Pessoa que não existe: 'pessoa'.
    assert_eq!(
        env.codes(
            "grao:recurrences.create",
            json!([rec("2027-02-01", json!(9))])
        ),
        json!(["pessoa"])
    );
}

#[test]
fn fatura_mostra_a_parte_de_terceiros() {
    let env = Env::new();
    let buy = |cents: i64, person: Value, kind: &str| {
        env.ok(
            "grao:transactions.create",
            json!([{ "kind": kind, "status": "pago", "date": "2026-12-05", "amountCents": cents,
                "accountId": null, "cardId": 1, "categoryId": 1, "personId": person }]),
        )
    };
    buy(3000, json!(1), "despesa");
    buy(2000, json!(2), "despesa");
    buy(500, Value::Null, "despesa");
    buy(400, json!(1), "receita"); // estorno de Bia
    let views = env.ok("grao:cards.invoices", json!([1]));
    let open = views
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["purchasesCents"] == 5500)
        .unwrap();
    assert_eq!(open["peopleCents"], 3000 + 2000 - 400);
    // Fatura sem nada de ninguém: o campo nem aparece.
    assert!(views
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["purchasesCents"] == 0)
        .all(|v| v.get("peopleCents").is_none()));
}

/// Uma receita pendente marcada com a pessoa (a cobrança de uma conta fixa "ela me paga" que ainda não entrou) não
/// abate o que ela deve; ao virar paga, abate.
#[test]
fn receita_pendente_da_pessoa_nao_conta_como_pagamento() {
    let env = Env::new();
    env.spend("2026-12-05", 3000, json!(1));
    let pay = env.ok(
        "grao:transactions.create",
        json!([{ "kind": "receita", "status": "pendente", "date": "2026-12-08", "amountCents": 3000,
            "accountId": 1, "categoryId": 29, "personId": 1 }]),
    );
    let bia = |env: &Env| {
        env.summary("2026-12")
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == "Bia")
            .unwrap()
            .clone()
    };
    let b = bia(&env);
    assert_eq!(
        (b["owedCents"].clone(), b["paidMonthCents"].clone()),
        (json!(3000), json!(0))
    );
    env.ok(
        "grao:transactions.update",
        json!([pay["id"], { "kind": "receita", "status": "pago", "date": "2026-12-08", "amountCents": 3000, "accountId": 1, "categoryId": 29, "personId": 1 }]),
    );
    let b = bia(&env);
    assert_eq!(
        (b["owedCents"].clone(), b["paidMonthCents"].clone()),
        (json!(0), json!(3000))
    );
}
