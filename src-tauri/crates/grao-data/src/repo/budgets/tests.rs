use crate::clock::FixedClock;
use crate::ipc::handlers::call_data;
use crate::repo::test_db::mem;
use serde_json::{json, Value};

fn call(db: &crate::db::connection::Db, channel: &str, args: Value) -> Value {
    let clock = FixedClock::at("2026-12-10T09:00:00").unwrap();
    match call_data(Some(db), &clock, channel, args.as_array().unwrap()) {
        Ok(v) => v,
        Err(e) => json!({ "rejected": e }),
    }
}

#[test]
fn limite_so_em_categoria_principal_de_despesa() {
    let db = mem();
    // 1 = Mercado (despesa, principal); 25 = Salário (receita).
    let v = call(&db, "grao:budgets.set", json!([1, 80000]));
    assert_eq!(
        v,
        json!({ "ok": true, "value": { "categoryId": 1, "limitCents": 80000 } })
    );
    // Trocar o valor regrava; tirar com null.
    call(&db, "grao:budgets.set", json!([1, 90000]));
    assert_eq!(
        call(&db, "grao:budgets.list", json!([])),
        json!([{ "categoryId": 1, "limitCents": 90000 }])
    );
    assert_eq!(
        call(&db, "grao:budgets.set", json!([25, 1000]))["codes"],
        json!(["orcamento"])
    );
    assert_eq!(
        call(&db, "grao:budgets.set", json!([1, 0]))["codes"],
        json!(["valor"])
    );
    assert!(call(&db, "grao:budgets.set", json!([1, 0]))["error"]
        .as_str()
        .unwrap()
        .contains("o valor precisa ser maior que zero"));
    assert_eq!(
        call(&db, "grao:budgets.set", json!([999, 10]))["codes"],
        json!(["nao-encontrado"])
    );
    assert_eq!(
        call(&db, "grao:budgets.set", json!([1, "10"]))["error"],
        "Dados inválidos: limite."
    );
    assert_eq!(
        call(&db, "grao:budgets.set", json!([1, null])),
        json!({ "ok": true })
    );
    assert_eq!(call(&db, "grao:budgets.list", json!([])), json!([]));
}

#[test]
fn virar_subcategoria_ou_apagar_tira_o_limite() {
    let db = mem();
    call(&db, "grao:budgets.set", json!([2, 30000]));
    call(&db, "grao:budgets.set", json!([3, 20000]));
    // 2 vira subcategoria de 1: o limite sai.
    let v = call(&db, "grao:categories.update", json!([2, { "parentId": 1 }]));
    assert_eq!(v["ok"], true, "{v}");
    // 3 é apagada (sem uso): o limite vai junto.
    let v = call(&db, "grao:categories.remove", json!([3]));
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(call(&db, "grao:budgets.list", json!([])), json!([]));
    // Categoria arquivada: não ganha limite.
    call(&db, "grao:categories.setArchived", json!([4, true]));
    assert_eq!(
        call(&db, "grao:budgets.set", json!([4, 100]))["codes"],
        json!(["orcamento"])
    );
}
