//! As ferramentas da IA sobre um banco de verdade numa pasta descartável: o resultado confere com os canais das telas,
//! e cada proteção (só consultar, prévia, repetido, pedido, cópia) é provocada.

use super::*;
use crate::clock::FixedClock;
use crate::ipc::handlers::DATA_CHANNELS;
use crate::ipc::{BackupUi, SaveKind};
use crate::startup::tests::{names, Scratch};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

struct NoUi;
impl BackupUi for NoUi {
    fn choose_save_path(&self, _: SaveKind, _: &str) -> Option<PathBuf> {
        None
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        None
    }
    fn open_folder(&self, _: &Path) {}
    fn reload(&self) {}
}

/// O app numa pasta descartável em 22/12/2026, com uma conta (1), uma poupança (2) e um cartão (1) que fecha no dia
/// 28 e vence no 5.
struct App {
    s: Scratch,
    api: Api,
    clock: Arc<FixedClock>,
    unix: Arc<AtomicU64>,
    ai: Assistant,
}

fn app(tag: &str) -> App {
    let s = Scratch::new(tag);
    let clock = Arc::new(FixedClock::at("2026-12-22T10:00:00").unwrap());
    let api = Api::new(s.path().to_path_buf(), clock.clone(), Arc::new(NoUi));
    api.start();
    let unix = Arc::new(AtomicU64::new(1_000_000));
    let u = unix.clone();
    let ai = Assistant::new(move || u.load(Ordering::SeqCst));
    let app = App {
        s,
        api,
        clock,
        unix,
        ai,
    };
    app.channel(
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 100_000 }]),
    );
    app.channel(
        "grao:accounts.create",
        json!([{ "name": "Poupança", "type": "poupanca", "initialBalanceCents": 0 }]),
    );
    app.channel(
        "grao:cards.create",
        json!([{ "name": "Cartão", "limitCents": 500_000, "closingDay": 28, "dueDay": 5, "payAccountId": 1 }]),
    );
    // A primeira leitura da tela cria a fatura aberta do cartão.
    app.channel("grao:dashboard.get", json!(["mes", "2026-12-22"]));
    app
}

impl App {
    /// Um canal da tela, sem o envelope.
    fn channel(&self, channel: &str, args: Value) -> Value {
        let v = self.api.call(channel, args.as_array().unwrap()).unwrap();
        if !crate::ipc::has_envelope(channel) {
            return v;
        }
        assert_eq!(v["ok"], true, "{channel}: {v}");
        v["value"].clone()
    }
    fn call(&self, name: &str, args: Value) -> Reply {
        self.ai.call(&self.api, true, name, args)
    }
    fn ok(&self, name: &str, args: Value) -> Value {
        let r = self.call(name, args);
        assert!(r.ok, "{name}: {}", r.value);
        r.value
    }
    fn refused(&self, name: &str, args: Value) -> Value {
        let r = self.call(name, args);
        assert!(!r.ok, "{name}: {}", r.value);
        r.value
    }
    /// A prévia e a confirmação.
    fn confirmed(&self, name: &str, mut args: Value) -> Value {
        let preview = self.ok(name, args.clone());
        assert_eq!(preview["confirmationRequired"], true, "{preview}");
        args[tools::CODE] = preview["confirmationCode"].clone();
        self.ok(name, args)
    }
    fn count(&self) -> i64 {
        self.api.with_host(|h| {
            h.db()
                .unwrap()
                .conn()
                .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
                .unwrap()
        })
    }
    /// O retrato de todas as tabelas.
    fn dump(&self) -> String {
        self.api.with_host(|h| {
            format!(
                "{:?}",
                crate::db::dump::dump(h.db().unwrap().conn(), false).unwrap()
            )
        })
    }
    fn spend(&self, reais: &str, date: &str) -> i64 {
        let v = self.ok(
            "lancar",
            json!({ "acceptDuplicates": true, "items": [{
                "kind": "despesa", "date": date, "amountReais": reais, "accountId": 1, "categoryId": 1,
                "description": "Mercado"
            }] }),
        );
        v["created"][0]["id"].as_i64().unwrap()
    }
}

#[test]
fn dinheiro_so_no_formato_certo() {
    let cents = |v: Value| money::to_cents(json!({ "amountReais": v }), "");
    for (given, want) in [
        (json!("1234.56"), 123_456),
        (json!("-5"), -500),
        (json!("0.5"), 50),
        (json!(12.5), 1250),
        (json!(40), 4000),
    ] {
        assert_eq!(cents(given).unwrap(), json!({ "amountCents": want }));
    }
    for bad in [
        json!("1.234,56"),
        json!("1,5"),
        json!("1.234"),
        json!(0.001),
        json!("R$ 5"),
        json!(""),
        json!("--1"),
        json!(1e20),
    ] {
        let why = cents(bad.clone()).unwrap_err();
        assert!(why.starts_with("amountReais: use reais"), "{bad}: {why}");
    }
    let inside = json!({ "a": [{ "limitCents": 5, "cents": -123_456, "yieldBp": 85, "goalCents": null, "n": 1 }] });
    let outside = money::to_reais(inside.clone());
    assert_eq!(
        outside,
        json!({ "a": [{ "limitReais": "0.05", "reais": "-1234.56", "yieldPercent": "0.85", "goalReais": null, "n": 1 }] })
    );
    assert_eq!(money::to_cents(outside, "").unwrap(), inside);
    assert_eq!(money::brl(123_456_789), "R$ 1.234.567,89");
    assert_eq!(money::brl(-5), "-R$ 0,05");
}

#[test]
fn argumento_errado_diz_qual() {
    let app = app("ia-args");
    let item = |extra: Value| {
        let mut i = json!({ "kind": "despesa", "date": "2026-12-20", "amountReais": "10", "accountId": 1, "categoryId": 1 });
        for (k, v) in extra.as_object().unwrap() {
            i[k] = v.clone();
        }
        json!({ "items": [i] })
    };
    for (args, want) in [
        (
            item(json!({ "amount": "10" })),
            "items[0].amount: campo desconhecido",
        ),
        (
            item(json!({ "amountCents": 10 })),
            "items[0].amountCents: campo desconhecido",
        ),
        (
            item(json!({ "kind": "gasto" })),
            "items[0].kind: precisa ser um destes",
        ),
        (
            item(json!({ "accountId": "1" })),
            "items[0].accountId: precisa ser número inteiro ou null",
        ),
        (
            item(json!({ "amountReais": "1.234,56" })),
            "items[0].amountReais: use reais",
        ),
        (
            item(json!({ "installments": 25 })),
            "items[0].installments: precisa ser de 1 a 24",
        ),
        (
            json!({ "items": [] }),
            "items: precisa ter de 1 a 200 itens",
        ),
        (json!({}), "items: campo obrigatório"),
        (json!([]), "argumentos: precisa ser objeto"),
    ] {
        let v = app.refused("lancar", args);
        assert!(v["error"].as_str().unwrap().starts_with(want), "{v}");
    }
    assert_eq!(app.count(), 0);
    assert!(app.refused("inventada", json!({}))["error"]
        .as_str()
        .unwrap()
        .contains("desconhecida"));
}

/// Cada canal de dados das telas tem uma ferramenta que o alcança, ou um motivo para ficar de fora.
#[test]
fn nenhum_canal_de_dados_esquecido() {
    let covered: [(&str, &str); 81] = [
        ("grao:accounts.list", "listar_cadastros"),
        ("grao:accounts.create", "salvar_conta"),
        ("grao:accounts.update", "salvar_conta"),
        ("grao:categories.list", "listar_cadastros"),
        ("grao:categories.create", "salvar_categoria"),
        ("grao:categories.update", "salvar_categoria"),
        ("grao:categories.setArchived", "salvar_categoria"),
        ("grao:categories.usage", "excluir_categoria"),
        ("grao:categories.remove", "excluir_categoria"),
        ("grao:transactions.list", "buscar_lancamentos"),
        ("grao:transactions.create", "lancar"),
        ("grao:transactions.update", "alterar_lancamento"),
        ("grao:transactions.remove", "excluir_lancamentos"),
        ("grao:transactions.restore", "desfazer"),
        ("grao:transactions.updateGroup", "alterar_parcelas"),
        ("grao:transactions.removeGroup", "excluir_lancamentos"),
        ("grao:transactions.restoreMany", "desfazer"),
        ("grao:transactions.move", "mover_para_fatura"),
        ("grao:tags.list", "listar_cadastros"),
        ("grao:tags.listWithUsage", "listar_cadastros"),
        ("grao:tags.rename", "renomear_etiqueta"),
        ("grao:tags.remove", "excluir_etiqueta"),
        ("grao:cards.list", "cartoes_e_faturas"),
        ("grao:cards.create", "salvar_cartao"),
        ("grao:cards.update", "salvar_cartao"),
        ("grao:cards.invoices", "cartoes_e_faturas"),
        ("grao:cards.choices", "simular_compra"),
        ("grao:cards.previewPayment", "prever_pagamento_fatura"),
        ("grao:cards.pay", "pagar_fatura"),
        ("grao:cards.installments", "cartoes_e_faturas"),
        ("grao:recurrences.list", "contas_fixas"),
        ("grao:recurrences.create", "salvar_conta_fixa"),
        ("grao:recurrences.update", "salvar_conta_fixa"),
        ("grao:recurrences.setPaused", "salvar_conta_fixa"),
        ("grao:recurrences.end", "salvar_conta_fixa"),
        ("grao:recurrences.changeAmount", "salvar_conta_fixa"),
        ("grao:recurrences.move", "salvar_conta_fixa"),
        ("grao:recurrences.repair", "salvar_conta_fixa"),
        ("grao:recurrences.fromTransaction", "salvar_conta_fixa"),
        ("grao:recurrences.settle", "quitar_conta_fixa"),
        ("grao:recurrences.remove", "excluir_conta_fixa"),
        ("grao:recurrences.restore", "desfazer"),
        ("grao:calendar.get", "calendario"),
        ("grao:dashboard.get", "visao_geral"),
        ("grao:people.list", "listar_cadastros"),
        ("grao:people.summary", "pessoas"),
        ("grao:people.create", "salvar_pessoa"),
        ("grao:people.rename", "salvar_pessoa"),
        ("grao:people.usage", "excluir_pessoa"),
        ("grao:people.remove", "excluir_pessoa"),
        ("grao:budgets.list", "planejamento"),
        ("grao:budgets.set", "definir_planejamento"),
        ("grao:goals.list", "planejamento"),
        ("grao:goals.set", "definir_planejamento"),
        ("grao:goals.yields", "planejamento"),
        ("grao:goals.launchYield", "lancar_rendimento"),
        ("grao:planning.months", "planejamento"),
        ("grao:repair.check", "verificar_dados"),
        ("grao:repair.apply", "corrigir_dados"),
        ("grao:repair.undo", "desfazer"),
        ("grao:investments.overview", "listar_investimentos"),
        ("grao:investments.alerts", "listar_investimentos"),
        ("grao:investments.detail", "detalhar_caixinha"),
        ("grao:investments.curve", "detalhar_caixinha"),
        ("grao:investments.simulate", "simular_resgate"),
        ("grao:investments.simulateGoal", "simular_meta"),
        ("grao:investments.contribute", "registrar_aporte"),
        ("grao:investments.redeem", "registrar_resgate"),
        ("grao:investments.check", "conciliar_investimento"),
        ("grao:investments.settle", "conciliar_investimento"),
        ("grao:investments.reconcile", "conciliar_investimento"),
        ("grao:investments.revert", "conciliar_investimento"),
        ("grao:contributions.list", "salvar_plano_aporte"),
        ("grao:contributions.save", "salvar_plano_aporte"),
        ("grao:contributions.setMonth", "salvar_plano_aporte"),
        ("grao:contributions.postpone", "salvar_plano_aporte"),
        ("grao:contributions.remove", "salvar_plano_aporte"),
        ("grao:month.summary", "resumo_mensal"),
        ("grao:month.simulatePurchase", "simular_compra"),
        ("grao:rates.status", "consultar_cdi"),
        ("grao:rates.list", "consultar_cdi"),
    ];
    // O total por dia vem no `calendario`; das preferências de tela, só a meta de economia é dado financeiro, e ela
    // entra em `planejamento` e `definir_planejamento`. O contrato de uma caixinha (vincular, editar, mudar o
    // percentual, encerrar) é decidido na tela, com a prévia dos saldos; dispensar um aviso é da pessoa.
    let excluded = [
        "grao:transactions.daySums",
        "grao:settings.get",
        "grao:settings.set",
        "grao:investments.previewLink",
        "grao:investments.link",
        "grao:investments.edit",
        "grao:investments.toManual",
        "grao:investments.unlink",
        "grao:investments.setClosed",
        "grao:investments.changeRate",
        "grao:investments.dismissAlert",
    ];
    for channel in DATA_CHANNELS {
        let tool = covered.iter().find(|(c, _)| *c == channel);
        assert!(
            tool.is_some() != excluded.contains(&channel),
            "{channel} sem ferramenta nem motivo"
        );
        if let Some((_, tool)) = tool {
            assert!(find(tool).is_some(), "{tool} não existe");
        }
    }
    assert_eq!(covered.len() + excluded.len(), DATA_CHANNELS.len());
}

#[test]
fn catalogo_bem_formado() {
    let mut seen = Vec::new();
    for t in &TOOLS {
        assert!(!seen.contains(&t.name), "{} repetida", t.name);
        seen.push(t.name);
        assert!(t.name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
        let schema = t.schema();
        assert_eq!(schema["type"], "object", "{}", t.name);
        assert!(!schema.to_string().contains("Cents"), "{}", t.name);
        assert_eq!(
            schema["properties"].get(tools::CODE).is_some(),
            t.kind == Kind::Confirm
        );
    }
}

#[test]
fn so_consultar_nao_grava() {
    let app = app("ia-consulta");
    let before = app.dump();
    for t in &TOOLS {
        let r = app.ai.call(&app.api, false, t.name, json!({}));
        let blocked = r.value["codes"] == json!(["so-consultar"]);
        assert_eq!(blocked, t.kind != Kind::Read, "{}: {}", t.name, r.value);
    }
    assert_eq!(app.dump(), before);
    assert!(names(&app.s.join("backups"))
        .iter()
        .all(|n| !n.starts_with("antes-ia-")));
}

#[test]
fn consultas_conferem_com_as_telas() {
    let app = app("ia-leitura");
    app.spend("50.00", "2026-12-10");
    app.spend("30.00", "2026-11-10");
    app.ok("lancar", json!({ "items": [
        { "kind": "receita", "date": "2026-12-05", "amountReais": "3000", "accountId": 1, "categoryId": 31, "description": "Salário" },
        { "kind": "despesa", "date": "2026-12-15", "amountReais": "300", "cardId": 1, "categoryId": 2, "installments": 3, "tags": ["Casa"] },
        { "kind": "receita", "date": "2026-12-16", "amountReais": "20", "cardId": 1, "categoryId": 2 }
    ] }));

    let screen = app.channel("grao:dashboard.get", json!(["mes", "2026-12-22"]));
    let v = app.ok("visao_geral", json!({}));
    assert_eq!(v["today"], "2026-12-22");
    assert_eq!(
        v["totalReais"],
        money::to_reais(screen.clone())["totalReais"]
    );
    assert_eq!(v["incomeReais"], "3000.00");

    let a = app.ok(
        "analisar_gastos",
        json!({
            "from": "2026-12-01", "to": "2026-12-31", "groupBy": "categoria",
            "compareFrom": "2026-11-01", "compareTo": "2026-11-30"
        }),
    );
    let spent = |v: &Value| money::to_reais(json!({ "x": v["expenseCents"] }))["x"].clone();
    assert_eq!(spent(&json!({})), Value::Null);
    assert_eq!(a["total"]["expenseReais"], v["expenseReais"]);
    for c in screen["byCategory"].as_array().unwrap() {
        let g = a["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["id"] == c["categoryId"])
            .unwrap();
        assert_eq!(
            g["expenseReais"],
            money::decimal(c["cents"].as_i64().unwrap())
        );
        assert_eq!(g["name"], c["name"]);
    }
    let market = a["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == 1)
        .unwrap();
    assert_eq!(market["previousExpenseReais"], "30.00");
    assert_eq!(market["expenseChangeReais"], "20.00");
    for (by, name) in [
        ("subcategoria", "id"),
        ("mes", "2026-12"),
        ("conta", "No cartão"),
        ("cartao", "Cartão"),
        ("pessoa", "Sem pessoa (de quem usa o Grão)"),
        ("etiqueta", "Casa"),
    ] {
        let v = app.ok(
            "analisar_gastos",
            json!({ "from": "2026-12-01", "to": "2026-12-31", "groupBy": by }),
        );
        let mut groups = v["groups"].as_array().unwrap().iter();
        assert!(
            by == "subcategoria" || groups.any(|g| g["name"] == name),
            "{by}: {v}"
        );
    }

    let found = app.ok(
        "buscar_lancamentos",
        json!({ "limit": 2, "from": "2026-12-01", "to": "2026-12-31" }),
    );
    assert_eq!(found["rows"].as_array().unwrap().len(), 2);
    assert_eq!(found["nextOffset"], 2);
    assert_eq!(found["totals"]["incomeReais"], "3000.00");
    let one = app.ok(
        "buscar_lancamentos",
        json!({ "search": "mercado", "from": "2026-12-01" }),
    );
    assert_eq!(one["count"], 1);
    assert_eq!(one["rows"][0]["accountName"], "Conta");
    assert!(one["rows"][0]["categoryName"].is_string());
    assert_eq!(one["nextOffset"], Value::Null);

    let all = app.ok("listar_cadastros", json!({}));
    assert_eq!(
        all["accounts"][0]["balanceReais"],
        money::to_reais(app.channel("grao:accounts.list", json!([])))[0]["balanceReais"]
    );
    assert_eq!(all["tags"][0]["name"], "Casa");
    assert!(all.get("banks").is_none());
    assert!(
        !app.ok("listar_cadastros", json!({ "include": ["bancos"] }))["banks"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let cards = app.ok("cartoes_e_faturas", json!({ "cardId": 1 }));
    assert_eq!(cards["installments"][0]["count"], 3);
    assert!(cards["invoices"].as_array().unwrap().len() >= 3);
    assert!(app.ok(
        "calendario",
        json!({ "from": "2026-12-01", "to": "2026-12-31" })
    )["items"]
        .is_array());
    app.refused(
        "calendario",
        json!({ "from": "2026-01-01", "to": "2026-12-31" }),
    );
    assert_eq!(app.ok("contas_fixas", json!({}))["bills"], json!([]));
    assert_eq!(app.ok("pessoas", json!({}))["month"], "2026-12");
    assert_eq!(app.ok("verificar_dados", json!({}))["findings"], json!([]));
    assert!(app.ok(
        "prever_pagamento_fatura",
        json!({ "cardId": 1, "amountReais": "10" })
    )["movements"]
        .is_array());
}

#[test]
fn totais_da_busca_passam_de_uma_pagina_interna() {
    let app = app("ia-paginas");
    app.api.with_host(|h| {
        let db = h.db().unwrap();
        db.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1200)
                 INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description)
                 SELECT 'despesa', 'pago', '2026-12-01', 100, 1, 1, 'x' FROM n").unwrap();
    });
    let v = app.ok("buscar_lancamentos", json!({}));
    assert_eq!(
        (&v["count"], &v["totals"]["expenseReais"]),
        (&json!(1200), &json!("1200.00"))
    );
    let last = app.ok("buscar_lancamentos", json!({ "offset": 1190 }));
    assert_eq!(last["rows"].as_array().unwrap().len(), 10);
    assert_eq!(last["nextOffset"], Value::Null);
}

#[test]
fn simular_nao_grava_nada() {
    let app = app("ia-simular");
    app.spend("50.00", "2026-12-10");
    let before = app.dump();
    let r = app.call(
        "simular_compra",
        json!({ "amountReais": "600", "cardId": 1, "installments": 3 }),
    );
    assert!(r.ok, "{}", r.value);
    assert!(!r.changed);
    let v = r.value;
    assert_eq!(v["invoices"].as_array().unwrap().len(), 3);
    assert_eq!(v["invoices"][0]["addedReais"], "200.00");
    assert_eq!(v["before"]["availableLimitReais"], "5000.00");
    assert_eq!(v["after"]["availableLimitReais"], "4400.00");
    let v = app.ok(
        "simular_compra",
        json!({ "amountReais": "100", "accountId": 1 }),
    );
    assert_eq!(
        (&v["before"]["totalReais"], &v["after"]["totalReais"]),
        (&json!("950.00"), &json!("850.00"))
    );
    app.refused("simular_compra", json!({ "amountReais": "100" }));
    app.refused(
        "simular_compra",
        json!({ "amountReais": "100", "accountId": 1, "cardId": 1 }),
    );
    assert_eq!(app.dump(), before);
}

#[test]
fn lancar_grava_como_a_tela_e_tudo_ou_nada() {
    let app = app("ia-lancar");
    let r = app.call("lancar", json!({ "items": [
        { "kind": "despesa", "date": "2026-12-20", "amountReais": "12.34", "accountId": 1, "categoryId": 1, "description": "Pão" },
        { "kind": "despesa", "date": "2027-01-10", "amountReais": "9", "accountId": 1, "categoryId": 1 },
        { "kind": "transferencia", "date": "2026-12-21", "amountReais": "100", "accountId": 1, "destAccountId": 2 }
    ] }));
    assert!(r.ok && r.changed, "{}", r.value);
    assert_eq!(r.value["created"][0]["amountReais"], "12.34");
    assert_eq!(r.value["created"][0]["status"], "pago");
    assert_eq!(r.value["created"][1]["status"], "pendente");
    assert_eq!(r.value["created"][2]["destAccountName"], "Poupança");
    assert_eq!(app.count(), 3);

    let r = app.call("lancar", json!({ "items": [
        { "kind": "despesa", "date": "2026-12-01", "amountReais": "1", "accountId": 1, "categoryId": 1 },
        { "kind": "despesa", "date": "2026-12-02", "amountReais": "2", "accountId": 99, "categoryId": 1 }
    ] }));
    assert!(!r.ok && !r.changed);
    assert_eq!(r.value["item"], 1);
    assert!(r.value["error"]
        .as_str()
        .unwrap()
        .starts_with("Item 2 da lista: Confira os dados: a conta é inválida."));
    assert_eq!(app.count(), 3);
}

#[test]
fn parecido_e_recusado_ate_a_pessoa_aceitar() {
    let app = app("ia-repetido");
    app.spend("50.00", "2026-12-10");
    let item = |date: &str, reais: &str| json!([{ "kind": "despesa", "date": date, "amountReais": reais, "accountId": 1, "categoryId": 1 }]);
    let v = app.refused("lancar", json!({ "items": item("2026-12-11", "50") }));
    assert_eq!(v["codes"], json!(["duplicado"]));
    assert_eq!(v["similar"][0]["existing"]["description"], "Mercado");
    assert_eq!(app.count(), 1);
    app.ok("lancar", json!({ "items": item("2026-12-12", "50") }));
    app.ok("lancar", json!({ "items": item("2026-12-10", "50.01") }));
    app.ok(
        "lancar",
        json!({ "items": item("2026-12-11", "50"), "acceptDuplicates": true }),
    );
    assert_eq!(app.count(), 4);

    // Dois iguais no mesmo pedido são duas compras; e a parcelada é comparada pelo total.
    let two = json!({ "kind": "despesa", "date": "2026-12-15", "amountReais": "100", "cardId": 1, "categoryId": 1, "installments": 3 });
    app.ok("lancar", json!({ "items": [two, two] }));
    assert_eq!(
        app.refused("lancar", json!({ "items": [two] }))["codes"],
        json!(["duplicado"])
    );
}

#[test]
fn o_mesmo_pedido_nao_grava_duas_vezes() {
    let app = app("ia-pedido");
    let order = |id: &str, reais: &str| {
        json!({ "requestId": id, "items": [
        { "kind": "despesa", "date": "2026-12-10", "amountReais": reais, "accountId": 1, "categoryId": 1 }] })
    };
    let first = app.ok("lancar", order("a", "10"));
    let again = app.ok("lancar", order("a", "10"));
    assert_eq!(again["alreadyDone"], true);
    assert_eq!(again["created"][0]["id"], first["created"][0]["id"]);
    assert_eq!(app.count(), 1);
    assert_eq!(
        app.refused("lancar", order("a", "11"))["codes"],
        json!(["pedido"])
    );
    // Um pedido que falhou não fica marcado como feito.
    app.refused("lancar", order("b", "10"));
    let mut accepted = order("b", "10");
    accepted["acceptDuplicates"] = json!(true);
    app.ok("lancar", accepted);
    assert_eq!(app.count(), 2);
    app.unix.fetch_add(24 * 60 * 60, Ordering::SeqCst);
    assert_eq!(
        app.refused("lancar", order("a", "10"))["codes"],
        json!(["duplicado"])
    );
}

#[test]
fn alterar_muda_so_o_informado() {
    let app = app("ia-alterar");
    let id = app.spend("50.00", "2026-12-10");
    let v = app.ok(
        "alterar_lancamento",
        json!({ "id": id, "changes": { "amountReais": "60", "tags": ["Feira"] } }),
    );
    let t = &v["transaction"];
    assert_eq!(
        (&t["amountReais"], &t["description"], &t["date"]),
        (&json!("60.00"), &json!("Mercado"), &json!("2026-12-10"))
    );
    // Da conta para o cartão: a conta sai sozinha.
    let t = app.ok(
        "alterar_lancamento",
        json!({ "id": id, "changes": { "cardId": 1 } }),
    )["transaction"]
        .clone();
    assert_eq!(
        (&t["accountId"], &t["cardName"]),
        (&Value::Null, &json!("Cartão"))
    );
    let moved = app.ok(
        "mover_para_fatura",
        json!({ "id": id, "direction": "seguinte" }),
    );
    assert_eq!(moved["moved"][0]["invoiceMoved"], true);
    app.refused("alterar_lancamento", json!({ "id": id, "changes": {} }));
    assert_eq!(
        app.refused(
            "alterar_lancamento",
            json!({ "id": 99, "changes": { "notes": "x" } })
        )["codes"],
        json!(["nao-encontrado"])
    );
}

#[test]
fn pagar_fatura_uma_vez() {
    let app = app("ia-fatura");
    app.ok("lancar", json!({ "items": [{ "kind": "despesa", "date": "2026-11-10", "amountReais": "80", "cardId": 1, "categoryId": 1 }] }));
    let cards = app.ok("cartoes_e_faturas", json!({ "cardId": 1 }));
    let invoice = cards["cards"][0]["due"]["id"].clone();
    let pay = json!({ "cardId": 1, "invoiceId": invoice, "accountId": 1, "amountReais": "80" });
    app.ok("pagar_fatura", pay.clone());
    assert_eq!(
        app.refused("pagar_fatura", pay)["codes"],
        json!(["duplicado"])
    );
    assert_eq!(
        app.ok("cartoes_e_faturas", json!({}))["cards"][0]["due"],
        Value::Null
    );
}

#[test]
fn cadastros() {
    let app = app("ia-cadastros");
    let v = app.ok(
        "salvar_conta",
        json!({ "name": "Carteira", "type": "carteira" }),
    );
    assert_eq!(v["account"]["initialBalanceReais"], "0.00");
    let id = v["account"]["id"].clone();
    app.ok("salvar_conta", json!({ "id": id, "archived": true }));
    assert_eq!(
        app.ok("listar_cadastros", json!({}))["accounts"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        app.ok("listar_cadastros", json!({ "archived": true }))["accounts"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert!(app.refused("salvar_conta", json!({ "name": "X" }))["error"]
        .as_str()
        .unwrap()
        .starts_with("type: campo obrigatório"));
    app.refused("salvar_conta", json!({ "id": 1 }));

    app.ok(
        "salvar_cartao",
        json!({ "name": "Outro", "limitReais": "1000", "closingDay": 5, "dueDay": 12 }),
    );
    let v = app.ok("salvar_cartao", json!({ "id": 1, "limitReais": "7000" }));
    assert_eq!(v["card"]["limitReais"], "7000.00");
    assert!(
        app.refused("salvar_cartao", json!({ "name": "X" }))["error"]
            .as_str()
            .unwrap()
            .starts_with("limitReais")
    );

    let v = app.ok(
        "salvar_categoria",
        json!({ "name": "Pets", "kind": "despesa" }),
    );
    let pets = v["category"]["id"].clone();
    let v = app.ok(
        "salvar_categoria",
        json!({ "name": "Ração", "kind": "despesa", "parentId": pets }),
    );
    let food = v["category"]["id"].clone();
    let v = app.ok(
        "salvar_categoria",
        json!({ "id": pets, "archived": true, "name": "Bichos" }),
    );
    assert_eq!(
        (&v["category"]["archived"], &v["category"]["name"]),
        (&json!(true), &json!("Bichos"))
    );
    let all = app.channel("grao:categories.list", json!([]));
    let child = all
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == food)
        .unwrap();
    assert_eq!(child["archived"], true, "a subcategoria vai junto");

    let v = app.ok("salvar_pessoa", json!({ "name": "Bia" }));
    let v = app.ok(
        "salvar_pessoa",
        json!({ "id": v["person"]["id"], "name": "Beatriz" }),
    );
    assert_eq!(v["person"]["name"], "Beatriz");
}

#[test]
fn etiquetas() {
    let app = app("ia-etiquetas");
    let tagged = |tag: &str, reais: &str| json!({ "kind": "despesa", "date": "2026-12-10", "amountReais": reais, "accountId": 1, "categoryId": 1, "tags": [tag] });
    app.ok(
        "lancar",
        json!({ "items": [tagged("Casa", "1"), tagged("Lar", "2"), tagged("Rua", "3")] }),
    );
    app.ok(
        "renomear_etiqueta",
        json!({ "name": "Rua", "newName": "Fora" }),
    );
    let v = app.refused(
        "renomear_etiqueta",
        json!({ "name": "Lar", "newName": "Casa" }),
    );
    assert!(v["error"].as_str().unwrap().contains("juntar_etiquetas"));
    app.refused(
        "juntar_etiquetas",
        json!({ "name": "Lar", "intoName": "Nova" }),
    );
    app.confirmed(
        "juntar_etiquetas",
        json!({ "name": "Lar", "intoName": "Casa" }),
    );
    app.confirmed("excluir_etiqueta", json!({ "name": "Fora" }));
    let tags = app.ok("listar_cadastros", json!({ "include": ["etiquetas"] }))["tags"].clone();
    assert_eq!(tags, json!([{ "name": "Casa", "count": 2 }]));
    assert_eq!(app.count(), 3);
}

#[test]
fn conta_fixa_do_comeco_ao_fim() {
    let app = app("ia-fixa");
    let v = app.ok("salvar_conta_fixa", json!({
        "action": "criar", "kind": "despesa", "description": "Aluguel", "amountReais": "1500", "accountId": 1,
        "categoryId": 1, "unit": "mes", "startDate": "2026-12-10", "auto": true
    }));
    let id = v["bill"]["id"].clone();
    assert_eq!(v["bill"]["nextDate"], "2027-01-10");
    assert_eq!(app.count(), 1);
    let act = |action: &str, extra: Value| {
        let mut args = json!({ "action": action, "id": id });
        for (k, v) in extra.as_object().unwrap() {
            args[k] = v.clone();
        }
        app.ok("salvar_conta_fixa", args)["bill"].clone()
    };
    assert_eq!(
        act("editar", json!({ "description": "Casa" }))["description"],
        "Casa"
    );
    assert_eq!(act("pausar", json!({}))["state"], "pausada");
    assert_eq!(act("retomar", json!({}))["state"], "ativa");
    act(
        "mudar_valor",
        json!({ "amountReais": "1600", "startDate": "2027-01-10" }),
    );
    act(
        "mudar_valor",
        json!({ "amountReais": "1700", "startDate": "2027-06-10" }),
    );
    app.ok(
        "quitar_conta_fixa",
        json!({ "id": id, "occurrenceDate": "2027-01-10", "accountId": 1 }),
    );
    let moved = act(
        "mudar_dia",
        json!({ "startDate": "2027-02-15", "cardId": 1 }),
    );
    assert_ne!(moved["id"], id);
    assert_eq!(
        (&moved["nextDate"], &moved["accountId"], &moved["cardId"]),
        (&json!("2027-02-15"), &Value::Null, &json!(1))
    );
    let steps: Vec<_> = moved["amounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["amountReais"].clone())
        .collect();
    assert_eq!(steps, ["1600.00", "1700.00"]);
    let old = app.ok("contas_fixas", json!({}))["bills"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == id)
        .unwrap()
        .clone();
    assert_eq!(old["state"], "encerrada");
    app.refused(
        "salvar_conta_fixa",
        json!({ "action": "encerrar", "id": id }),
    );
    app.refused(
        "salvar_conta_fixa",
        json!({ "action": "criar", "description": "X" }),
    );

    let tx = app.spend("20", "2026-12-20");
    let v = app.ok(
        "salvar_conta_fixa",
        json!({ "action": "repetir_lancamento", "transactionId": tx }),
    );
    assert_eq!(v["bill"]["nextDate"], "2027-01-20");
}

#[test]
fn planejamento_e_rendimento() {
    let app = app("ia-plano");
    app.spend("50.00", "2026-12-10");
    app.channel("grao:transactions.create", json!([{ "kind": "transferencia", "status": "pago", "date": "2026-11-02", "amountCents": 50_000, "accountId": 1, "destAccountId": 2 }]));
    let v = app.ok("definir_planejamento", json!({
        "budgets": [{ "categoryId": 1, "limitReais": "200" }],
        "accounts": [{ "accountId": 2, "goalReais": "10000", "goalDate": "2027-12-31", "yieldPercent": "0.85" }],
        "monthlySavingsReais": "300"
    }));
    assert_eq!(
        (
            &v["budgets"][0]["spentReais"],
            &v["budgets"][0]["leftReais"]
        ),
        (&json!("50.00"), &json!("150.00"))
    );
    assert_eq!(v["monthlySavingsReais"], "300.00");
    assert_eq!(v["accounts"][0]["yieldPercent"], "0.85");
    let y = app.ok(
        "lancar_rendimento",
        json!({ "accountId": 2, "month": "2026-12" }),
    );
    assert_eq!(y["transaction"]["amountReais"], "4.25");
    let v = app.ok("definir_planejamento", json!({ "budgets": [{ "categoryId": 1, "limitReais": null }], "monthlySavingsReais": null }));
    assert_eq!(
        (&v["budgets"], &v["monthlySavingsReais"]),
        (&json!([]), &Value::Null)
    );
    // Um erro no meio desfaz o que veio antes.
    app.refused("definir_planejamento", json!({ "monthlySavingsReais": "5", "budgets": [{ "categoryId": 1, "limitReais": "9" }, { "categoryId": 9999, "limitReais": "9" }] }));
    assert_eq!(app.ok("planejamento", json!({}))["budgets"], json!([]));
}

#[test]
fn excluir_pede_confirmacao_e_o_codigo_vale_uma_vez() {
    let app = app("ia-excluir");
    let (a, b) = (
        app.spend("50.00", "2026-12-10"),
        app.spend("70.00", "2026-12-11"),
    );
    let args = json!({ "ids": [a, b] });
    let r = app.call("excluir_lancamentos", args.clone());
    assert!(r.ok && !r.changed);
    let confirm = r.confirm.unwrap();
    assert_eq!(confirm.message, "Excluir 2 lançamentos, somando R$ 120,00: Mercado (R$ 50,00 em 10/12/2026), Mercado (R$ 70,00 em 11/12/2026).");
    assert_eq!(r.value["preview"]["sumReais"], "120.00");
    assert_eq!(app.count(), 2);

    let with = |ids: Value, code: &str| json!({ "ids": ids, "confirmationCode": code });
    // De outros dados: recusa, e o código se gasta.
    assert_eq!(
        app.refused("excluir_lancamentos", with(json!([a]), &confirm.code))["codes"],
        json!(["codigo"])
    );
    assert_eq!(
        app.refused("excluir_lancamentos", with(json!([a, b]), &confirm.code))["codes"],
        json!(["codigo"])
    );
    // Vencido.
    let code = app
        .call("excluir_lancamentos", args.clone())
        .confirm
        .unwrap()
        .code;
    app.unix.fetch_add(301, Ordering::SeqCst);
    assert_eq!(
        app.refused("excluir_lancamentos", with(json!([a, b]), &code))["codes"],
        json!(["codigo"])
    );
    // De outra operação.
    let code = app
        .call("excluir_lancamentos", args.clone())
        .confirm
        .unwrap()
        .code;
    app.refused(
        "excluir_etiqueta",
        json!({ "name": "x", "confirmationCode": code }),
    );
    // Os dados mudaram desde a prévia: outra prévia, nada excluído.
    let code = app
        .call("excluir_lancamentos", args.clone())
        .confirm
        .unwrap()
        .code;
    app.ok(
        "alterar_lancamento",
        json!({ "id": a, "changes": { "amountReais": "55" } }),
    );
    let r = app.call("excluir_lancamentos", with(json!([a, b]), &code));
    assert_eq!(r.value["changedSincePreview"], true, "{}", r.value);
    assert_eq!(app.count(), 2);
    let r = app.call(
        "excluir_lancamentos",
        with(json!([a, b]), &r.confirm.unwrap().code),
    );
    assert!(r.ok && r.changed);
    assert_eq!(app.count(), 0);
    // Um id que não existe derruba a prévia inteira.
    app.refused("excluir_lancamentos", json!({ "ids": [a] }));
}

#[test]
fn desfazer_traz_de_volta_a_ultima_exclusao() {
    let app = app("ia-desfazer");
    assert_eq!(
        app.refused("desfazer", json!({}))["codes"],
        json!(["nada-a-desfazer"])
    );
    app.ok("lancar", json!({ "items": [{ "kind": "despesa", "date": "2026-12-15", "amountReais": "100", "cardId": 1, "categoryId": 1, "installments": 4, "tags": ["Casa"] }] }));
    let rows = app.channel("grao:transactions.list", json!([]))["rows"].clone();
    let first = rows
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_i64().unwrap())
        .min()
        .unwrap();
    app.confirmed(
        "excluir_lancamentos",
        json!({ "ids": [first], "withNextInstallments": true }),
    );
    assert_eq!(app.count(), 0);
    app.ok("desfazer", json!({}));
    assert_eq!(
        app.channel("grao:transactions.list", json!([]))["rows"],
        rows
    );
    assert_eq!(
        app.refused("desfazer", json!({}))["codes"],
        json!(["nada-a-desfazer"])
    );

    let bill = app.ok("salvar_conta_fixa", json!({ "action": "criar", "kind": "despesa", "description": "Luz", "amountReais": "90", "accountId": 1, "categoryId": 1, "unit": "mes", "startDate": "2026-12-01" }));
    app.confirmed(
        "excluir_conta_fixa",
        json!({ "id": bill["bill"]["id"], "deletePending": true }),
    );
    assert_eq!(app.ok("contas_fixas", json!({}))["bills"], json!([]));
    app.ok("desfazer", json!({}));
    assert_eq!(
        app.ok("contas_fixas", json!({}))["bills"][0]["description"],
        "Luz"
    );
    assert_eq!(app.count(), 5);

    // Mudar parcelas não é exclusão: o desfazer de antes continua; excluir categoria não tem volta.
    app.confirmed("excluir_lancamentos", json!({ "ids": [first] }));
    app.confirmed(
        "alterar_parcelas",
        json!({ "id": first + 1, "changes": { "description": "Sofá" } }),
    );
    app.ok("desfazer", json!({}));
    let new = app.ok(
        "salvar_categoria",
        json!({ "name": "Nova", "kind": "despesa" }),
    );
    app.confirmed("excluir_categoria", json!({ "id": new["category"]["id"] }));
    assert_eq!(
        app.refused("desfazer", json!({}))["codes"],
        json!(["sem-volta"])
    );
}

#[test]
fn excluir_categoria_e_pessoa() {
    let app = app("ia-pessoa");
    let id = app.spend("50.00", "2026-12-10");
    let v = app.refused("excluir_categoria", json!({ "id": 1 }));
    assert!(
        v["error"]
            .as_str()
            .unwrap()
            .contains("Escolha outra categoria"),
        "{v}"
    );
    let preview = app.ok("excluir_categoria", json!({ "id": 1, "moveToId": 2 }));
    assert_eq!(preview["preview"]["usage"]["transactions"], 1);
    app.confirmed("excluir_categoria", json!({ "id": 1, "moveToId": 2 }));
    let person = app.ok("salvar_pessoa", json!({ "name": "Bia" }))["person"]["id"].clone();
    app.ok(
        "alterar_lancamento",
        json!({ "id": id, "changes": { "personId": person } }),
    );
    app.confirmed("excluir_pessoa", json!({ "id": person }));
    let t = app.ok("buscar_lancamentos", json!({}))["rows"][0].clone();
    assert_eq!(
        (&t["categoryId"], t["personId"].is_null()),
        (&json!(2), true)
    );
}

#[test]
fn trocar_o_banco_esquece_previas_e_desfazer() {
    let app = app("ia-troca");
    let (a, b) = (
        app.spend("50.00", "2026-12-10"),
        app.spend("70.00", "2026-12-11"),
    );
    app.confirmed("excluir_lancamentos", json!({ "ids": [a] }));
    let code = app
        .call("excluir_lancamentos", json!({ "ids": [b] }))
        .confirm
        .unwrap()
        .code;
    app.api.start(); // o mesmo que uma troca faz: o banco abre de novo
    assert_eq!(
        app.refused("desfazer", json!({}))["codes"],
        json!(["nada-a-desfazer"])
    );
    assert_eq!(
        app.refused(
            "excluir_lancamentos",
            json!({ "ids": [b], "confirmationCode": code })
        )["codes"],
        json!(["codigo"])
    );
    app.api.close();
    assert!(app.refused("visao_geral", json!({}))["error"].is_string());
}

#[test]
fn copia_antes_da_primeira_alteracao_do_dia() {
    let app = app("ia-copia");
    let copies = || -> Vec<String> {
        names(&app.s.join("backups"))
            .into_iter()
            .filter(|n| n.starts_with("antes-ia-"))
            .collect()
    };
    app.ok("visao_geral", json!({}));
    assert!(copies().is_empty());
    app.spend("50.00", "2026-12-10");
    app.spend("60.00", "2026-12-10");
    assert_eq!(copies(), ["antes-ia-2026-12-22.db"]);
    // Aparece no Backup, marcada, e restaura o que havia antes da primeira alteração.
    let listed = app.channel("grao:backup.listAuto", json!([]));
    let copy = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["beforeAi"] == true)
        .unwrap()
        .clone();
    assert_eq!(copy["check"]["info"]["transactions"], 0);
    assert_eq!(
        app.api
            .call("grao:backup.restoreAuto", &[copy["path"].clone()])
            .unwrap()["ok"],
        true
    );
    assert_eq!(app.count(), 0);
    for day in 23..=31 {
        app.clock.set(&format!("2026-12-{day}T10:00:00")).unwrap();
        app.spend("1", "2026-12-10");
    }
    assert_eq!(copies().len(), 7);
    assert_eq!(copies()[6], "antes-ia-2026-12-31.db");
}

#[test]
fn sem_a_copia_nada_muda() {
    let app = app("ia-copia-falha");
    let dir = app.s.join("backups");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::write(&dir, b"no lugar da pasta").unwrap();
    let v = app.refused("lancar", json!({ "items": [{ "kind": "despesa", "date": "2026-12-10", "amountReais": "1", "accountId": 1, "categoryId": 1 }] }));
    assert_eq!(v["codes"], json!(["copia"]));
    assert_eq!(app.count(), 0);
}

#[test]
fn consulta_que_lanca_cobranca_conta_como_mudanca() {
    let app = app("ia-cobranca");
    app.ok("salvar_conta_fixa", json!({ "action": "criar", "kind": "despesa", "description": "Luz", "amountReais": "90", "accountId": 1, "categoryId": 1, "unit": "mes", "startDate": "2027-01-01" }));
    assert!(!app.call("visao_geral", json!({})).changed);
    app.clock.set("2027-01-01T08:00:00").unwrap();
    assert!(app.call("visao_geral", json!({})).changed);
    assert!(!app.call("visao_geral", json!({})).changed);
}

/// T16 e T11 pela IA: os mesmos centavos da tela, em reais; a prévia não grava, a confirmação grava uma vez e a
/// reversão volta tudo.
#[test]
fn caixinhas_pela_ia() {
    let app = app("ia-caixinhas");
    let made = app.channel(
        "grao:investments.link",
        json!([{ "name": "Reserva", "profile": { "product": "cdb", "liquidity": "diaria", "cdiBp": 11000 },
            "goalCents": 1_000_000, "goalDate": "2027-12-31" }]),
    );
    let id = made["accountId"].clone();
    let plan = json!({ "accountId": id, "sourceAccountId": 1, "day": 28, "steps": [{ "fromMonth": "2026-12", "amountReais": "800.00" }] });
    let v = app.confirmed("salvar_plano_aporte", plan);
    assert_eq!(v["schedule"][0]["targetReais"], "800.00");
    let before = app.dump();
    let put = json!({ "accountId": id, "sourceAccountId": 1, "amountReais": "300.00", "allowNegative": true, "requestId": "p1" });
    let preview = app.ok("registrar_aporte", put.clone());
    assert_eq!(app.dump(), before, "a prévia não grava");
    assert!(preview["message"].as_str().unwrap().contains("R$ 300,00"));
    let done = app.confirmed("registrar_aporte", put.clone());
    assert_eq!(done["event"]["accountName"], "Reserva");
    // O mesmo pedido de novo: nada além do que já estava.
    let rows = app.count();
    assert_eq!(app.confirmed("registrar_aporte", put)["repeated"], true);
    assert_eq!(app.count(), rows);
    let month = app.ok("resumo_mensal", json!({}));
    assert_eq!(month["plannedContributionReais"], "800.00");
    assert_eq!(month["confirmedContributionReais"], "300.00");
    assert_eq!(month["remainingContributionReais"], "500.00");
    assert_eq!(month["status"], "parcial");
    let screen = app.channel("grao:month.summary", json!([]));
    assert_eq!(
        month["freeTodayReais"],
        money::to_reais(screen)["freeTodayReais"]
    );
    let list = app.ok("listar_investimentos", json!({ "accountId": id }));
    let p = &list["positions"][0];
    assert_eq!(
        (&p["grossReais"], &p["netReais"], &p["netReason"]),
        (&json!("300.00"), &json!("300.00"), &Value::Null)
    );
    assert_eq!(p["cdiPercent"], "110.00");
    let sim = app.ok(
        "simular_resgate",
        json!({ "accountId": id, "want": "liquido", "amountReais": "100.00" }),
    );
    assert_eq!(sim["grossReais"], "100.00");
    let goal = app.ok("simular_meta", json!({ "accountId": id }));
    assert_eq!(
        (&goal["leftReais"], &goal["withYield"]),
        (&json!("9700.00"), &Value::Null)
    );
    let check = app.confirmed(
        "conciliar_investimento",
        json!({ "action": "conferir", "accountId": id, "basis": "bruto", "valueReais": "300.07" }),
    );
    assert_eq!(check["differenceReais"], "0.07");
    let out = app.confirmed(
        "registrar_resgate",
        json!({ "accountId": id, "destAccountId": 1, "want": "total", "settledOn": "2026-12-22" }),
    );
    assert_eq!(out["position"]["grossReais"], "0.00");
    let e = app.refused(
        "conciliar_investimento",
        json!({ "action": "reverter", "eventId": done["event"]["id"] }),
    );
    assert_eq!(e["codes"], json!(["sem-cobertura"]));
    for event in [&out, &done] {
        app.confirmed(
            "conciliar_investimento",
            json!({ "action": "reverter", "eventId": event["event"]["id"], "reason": "teste" }),
        );
    }
    assert_eq!(app.count(), rows - 1);
    let detail = app.ok(
        "detalhar_caixinha",
        json!({ "accountId": id, "range": "30d" }),
    );
    assert_eq!(
        (&detail["eventsTotal"], &detail["events"][0]["state"]),
        (&json!(2), &json!("revertido"))
    );
    assert!(detail["curve"]["points"].is_array());
    assert_eq!(app.ok("consultar_cdi", json!({}))["rates"], json!([]));
}
