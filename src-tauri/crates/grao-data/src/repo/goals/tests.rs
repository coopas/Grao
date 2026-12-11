use super::*;
use crate::clock::FixedClock;
use crate::ipc::handlers::call_data;
use crate::repo::test_db::mem;
use serde_json::{json, Value};

/// Os vetores do rendimento, iguais aos de `tests/regras/core/planning.test.ts` (`yieldCents`).
pub const YIELD_VECTORS: [(i64, i64, i64); 9] = [
    (100_000, 100, 1_000),                   // R$ 1.000,00 a 1% = R$ 10,00
    (123_456, 85, 1_049),                    // 1049,376 → 1049
    (10_050, 50, 50),                        // 50,25 → 50
    (10_100, 50, 51),                        // 50,5 → 51 (meio sobe)
    (1, 1, 0),                               // 0,0001 → 0
    (0, 100, 0),                             // sem saldo
    (-5_000, 100, 0),                        // saldo negativo
    (99_999_999_999, 1_000, 10_000_000_000), // o teto: 9.999.999.999,9 → 10.000.000.000
    (50_000, 0, 0),                          // sem taxa
];

#[test]
fn rendimento_para_o_centavo_mais_perto() {
    for (balance, bp, want) in YIELD_VECTORS {
        assert_eq!(yield_cents(balance, bp), want, "{balance} × {bp}");
    }
}

#[test]
fn reserva_pelo_tipo_ou_pela_marca() {
    assert!(in_reserve(AccountType::Poupanca, None));
    assert!(in_reserve(AccountType::Investimento, None));
    assert!(!in_reserve(AccountType::Corrente, None));
    assert!(in_reserve(AccountType::Corrente, Some(true)));
    assert!(!in_reserve(AccountType::Poupanca, Some(false)));
}

struct Env {
    db: crate::db::connection::Db,
    clock: FixedClock,
}

impl Env {
    fn new() -> Env {
        let env = Env {
            db: mem(),
            clock: FixedClock::at("2026-12-10T09:00:00").unwrap(),
        };
        for (name, kind, cents) in [("Conta", "corrente", 500_000), ("Caixinha", "poupanca", 0)] {
            env.ok(
                "grao:accounts.create",
                json!([{ "name": name, "type": kind, "initialBalanceCents": cents }]),
            );
        }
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
}

#[test]
fn meta_rendimento_e_reserva_no_plano_da_conta() {
    let env = Env::new();
    let plan = env.ok(
        "grao:goals.set",
        json!([2, { "goalCents": 1_000_000, "goalDate": "2027-12-31", "goalArt": "metas/viagem", "yieldBp": 85 }]),
    );
    assert_eq!(
        plan,
        json!({ "accountId": 2, "goalCents": 1_000_000, "goalDate": "2027-12-31", "goalArt": "metas/viagem",
            "yieldBp": 85, "reserve": null })
    );
    // Só a reserva muda; o resto fica.
    let plan = env.ok("grao:goals.set", json!([2, { "reserve": false }]));
    assert_eq!(
        (plan["reserve"].clone(), plan["yieldBp"].clone()),
        (json!(false), json!(85))
    );
    // Valores fora: códigos.
    let v = env.call(
        "grao:goals.set",
        json!([2, { "goalCents": 0, "goalArt": "categorias/mercado", "yieldBp": 1001 }]),
    );
    assert_eq!(v["codes"], json!(["valor", "arte", "rendimento"]), "{v}");
    let v = env.call("grao:goals.set", json!([2, { "goalDate": "2026-02-30" }]));
    assert_eq!(v["error"], "Dados inválidos: data da meta.");
    assert_eq!(
        env.call("grao:goals.set", json!([9, {}]))["codes"],
        json!(["nao-encontrado"])
    );
    // Tudo limpo: a linha sai.
    env.ok(
        "grao:goals.set",
        json!([2, { "goalCents": null, "goalDate": null, "goalArt": null, "yieldBp": null, "reserve": null }]),
    );
    assert_eq!(env.call("grao:goals.list", json!([])), json!([]));
}

#[test]
fn rendimento_do_mes_uma_vez_por_conta_e_mes() {
    let env = Env::new();
    env.ok("grao:goals.set", json!([2, { "yieldBp": 100 }]));
    // Guardar R$ 1.000,00 em novembro: o saldo no fim de novembro é a base de dezembro.
    env.ok(
        "grao:transactions.create",
        json!([{ "kind": "transferencia", "status": "pago", "date": "2026-11-20", "amountCents": 100_000,
            "accountId": 1, "destAccountId": 2 }]),
    );
    // Novembro: o saldo no fim de outubro era zero.
    let v = env.call("grao:goals.launchYield", json!([2, "2026-11"]));
    assert_eq!(v["codes"], json!(["rendimento"]), "{v}");
    let t = env.ok("grao:goals.launchYield", json!([2, "2026-12"]));
    assert_eq!(
        (
            t["amountCents"].clone(),
            t["date"].clone(),
            t["kind"].clone(),
            t["categoryId"].clone(),
            t["description"].clone()
        ),
        (
            json!(1_000),
            json!("2026-12-10"),
            json!("receita"),
            json!(27),
            json!("Rendimento de dezembro")
        )
    );
    assert_eq!(
        t["notes"],
        "1,00% ao mês sobre R$ 1.000,00 (saldo no fim do mês anterior)"
    );
    // De novo no mesmo mês: explica e não duplica.
    let v = env.call("grao:goals.launchYield", json!([2, "2026-12"]));
    assert_eq!(v["codes"], json!(["rendimento-lancado"]));
    assert_eq!(
        v["error"],
        "O rendimento de dezembro desta conta já foi lançado (R$ 10,00 em 10/12). Para lançar de novo, apague esse lançamento."
    );
    assert_eq!(
        env.call("grao:goals.yields", json!([])),
        json!([{ "accountId": 2, "month": "2026-12", "transactionId": t["id"] }])
    );
    // Mês depois do de hoje: não.
    assert_eq!(
        env.call("grao:goals.launchYield", json!([2, "2027-01"]))["codes"],
        json!(["rendimento"])
    );
    // Apagar o lançamento libera o mês.
    env.ok("grao:transactions.remove", json!([t["id"]]));
    assert_eq!(env.call("grao:goals.yields", json!([])), json!([]));
    env.ok("grao:goals.launchYield", json!([2, "2026-12"]));
}

#[test]
fn rendimento_de_um_mes_que_passou_vai_no_ultimo_dia_dele() {
    let env = Env::new();
    env.ok("grao:goals.set", json!([1, { "yieldBp": 50 }]));
    // A conta 1 tem R$ 5.000,00 desde sempre: novembro rende 0,5% = R$ 25,00, em 30/11.
    let t = env.ok("grao:goals.launchYield", json!([1, "2026-11"]));
    assert_eq!(
        (t["amountCents"].clone(), t["date"].clone()),
        (json!(2_500), json!("2026-11-30"))
    );
    // Sem a categoria Rendimentos (arquivada): 'categoria'.
    env.ok("grao:categories.setArchived", json!([27, true]));
    let v = env.call("grao:goals.launchYield", json!([1, "2026-10"]));
    assert_eq!(v["codes"], json!(["categoria"]), "{v}");
}
