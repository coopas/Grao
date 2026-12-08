use super::*;
use grao_data::clock::FixedClock;
use std::sync::atomic::AtomicUsize;

/// Uma pasta `grao-smoke-teste-*` na pasta temporária, com `dados` e `saida` vazias, apagada no fim.
struct Root(PathBuf);

impl Root {
    fn new(prefix: &str) -> Root {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "{prefix}teste-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("dados")).unwrap();
        fs::create_dir_all(dir.join("saida")).unwrap();
        Root(dir)
    }

    fn data(&self) -> PathBuf {
        self.0.join("dados")
    }

    fn out(&self) -> PathBuf {
        self.0.join("saida")
    }

    fn result(&self) -> PathBuf {
        self.0.join("resultado.json")
    }

    fn check(&self) -> Result<(), String> {
        throwaway(
            &self.result(),
            &self.data(),
            &self.out(),
            &std::env::temp_dir(),
        )
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn refused(r: Result<(), String>, part: &str) {
    match r {
        Err(e) => assert!(e.contains(part), "{e:?} devia conter {part:?}"),
        Ok(()) => panic!("devia recusar ({part})"),
    }
}

#[test]
fn pasta_descartavel_e_aceita() {
    let root = Root::new(ROOT_PREFIX);
    assert_eq!(root.check(), Ok(()));
}

#[test]
fn pasta_de_dados_com_algo_dentro_e_recusada() {
    // A pasta de dados de verdade tem o banco: nunca passa por descartável.
    let root = Root::new(ROOT_PREFIX);
    fs::write(root.data().join("grao.db"), b"dados de verdade").unwrap();
    refused(root.check(), "GRAO_USER_DATA não está vazia");
    let root = Root::new(ROOT_PREFIX);
    fs::write(root.out().join("x.grao"), b"").unwrap();
    refused(root.check(), "GRAO_SMOKE_OUT não está vazia");
}

#[test]
fn pasta_fora_da_temporaria_ou_sem_o_nome_da_fumaca_e_recusada() {
    let root = Root::new("outra-pasta-");
    refused(root.check(), "não é uma pasta grao-smoke-*");

    // A mesma pasta, com outra "pasta temporária" (que não a contém).
    let root = Root::new(ROOT_PREFIX);
    let elsewhere = Root::new(ROOT_PREFIX);
    refused(
        throwaway(&root.result(), &root.data(), &root.out(), &elsewhere.0),
        "não fica dentro da pasta temporária",
    );
    // A própria pasta temporária não serve de pasta da fumaça.
    refused(
        throwaway(&root.result(), &root.data(), &root.out(), &root.0),
        "não fica dentro da pasta temporária",
    );
}

#[test]
fn variaveis_espalhadas_ou_relativas_sao_recusadas() {
    let root = Root::new(ROOT_PREFIX);
    let other = Root::new(ROOT_PREFIX);
    refused(
        throwaway(
            &root.result(),
            &root.data(),
            &other.out(),
            &std::env::temp_dir(),
        ),
        "não estão todos em",
    );
    refused(
        throwaway(
            &other.result(),
            &root.data(),
            &root.out(),
            &std::env::temp_dir(),
        ),
        "não estão todos em",
    );
    refused(
        throwaway(
            &root.result(),
            Path::new("dados"),
            &root.out(),
            &std::env::temp_dir(),
        ),
        "GRAO_USER_DATA não é um caminho absoluto",
    );
    // A pasta de dados do Electron (`%APPDATA%\grao`) nunca está na pasta da fumaça.
    let appdata = std::env::var_os("APPDATA").map_or_else(
        || PathBuf::from("/home/x/.config/grao"),
        |d| PathBuf::from(d).join("grao"),
    );
    refused(
        throwaway(&root.result(), &appdata, &root.out(), &std::env::temp_dir()),
        "não estão todos em",
    );
}

#[test]
fn resultado_que_ja_existe_ou_nao_e_json_e_recusado() {
    let root = Root::new(ROOT_PREFIX);
    fs::write(root.result(), b"{}").unwrap();
    refused(root.check(), "já existe");
    let root = Root::new(ROOT_PREFIX);
    refused(
        result_path_ok(&root.0.join("grao.db"), &std::env::temp_dir()),
        "não é um caminho absoluto de .json",
    );
}

// --- A conferência do fim, com o roteiro refeito em Rust pelos mesmos canais --------------------------------

/// Os "diálogos" da fumaça sem o app: salvar na pasta de saída, abrir o último backup, recarregar não faz nada.
struct Ui {
    out: PathBuf,
    last: Mutex<Option<PathBuf>>,
}

impl BackupUi for Ui {
    fn choose_save_path(&self, kind: SaveKind, name: &str) -> Option<PathBuf> {
        let path = self.out.join(name);
        if kind == SaveKind::Backup {
            *self.last.lock().unwrap() = Some(path.clone());
        }
        Some(path)
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        self.last.lock().unwrap().clone()
    }
    fn open_folder(&self, _: &Path) {}
    fn reload(&self) {}
}

fn api(root: &Root, today: &str) -> Api {
    let clock = Arc::new(FixedClock::at(&format!("{today}T12:00:00")).unwrap());
    let api = Api::new(
        root.data(),
        clock,
        Arc::new(Ui {
            out: root.out(),
            last: Mutex::new(None),
        }),
    );
    api.start();
    api
}

fn call(api: &Api, channel: &str, args: Value) -> Value {
    let args = args.as_array().cloned().unwrap_or_default();
    api.call(channel, &args)
        .unwrap_or_else(|e| panic!("{channel} rejeitou: {e}"))
}

/// O `value` de um envelope `{ ok: true }`.
fn ok(api: &Api, channel: &str, args: Value) -> Value {
    let r = call(api, channel, args);
    assert_eq!(r["ok"], true, "{channel}: {r}");
    r["value"].clone()
}

/// As parcelas do cartão em ordem de parcela, e o total da lista (que também traz o pagamento).
fn installments(api: &Api, card: i64) -> (i64, Vec<Value>) {
    let list = call(api, "grao:transactions.list", json!([{ "cardId": card }]));
    let mut rows: Vec<Value> = list["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| !t["installment"].is_null())
        .cloned()
        .collect();
    rows.sort_by_key(|t| t["installment"]["number"].as_i64());
    (list["total"].as_i64().unwrap(), rows)
}

/// Os passos 3 a 11 do `smoke.js`, com as mesmas conferências, num dia `today`; devolve o relatório que o roteiro
/// mandaria ao `smoke_done`.
fn run_script(api: &Api, today: &str) -> Value {
    assert_eq!(call(api, "grao:recovery.status", json!([])), Value::Null);
    let account = ok(
        api,
        "grao:accounts.create",
        json!([{ "name": "Conta da fumaça", "type": "corrente", "initialBalanceCents": 100000 }]),
    )["id"]
        .as_i64()
        .unwrap();
    let card = ok(
        api,
        "grao:cards.create",
        json!([{ "name": "Cartão", "limitCents": 500000, "closingDay": 10, "dueDay": 20, "payAccountId": account, "artKey": null }]),
    )["id"]
        .as_i64()
        .unwrap();

    // compra
    let categories = call(api, "grao:categories.list", json!([]));
    let category = categories
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["kind"] == "despesa")
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    ok(
        api,
        "grao:transactions.create",
        json!([{
            "kind": "despesa", "status": "pago", "date": today, "amountCents": 10000,
            "accountId": null, "cardId": card, "destAccountId": null, "categoryId": category,
            "description": "Compra da fumaça", "notes": "", "tags": [], "installments": 3
        }]),
    );
    let (total, rows) = installments(api, card);
    assert_eq!(total, 3, "{today}");
    let amounts: Vec<i64> = rows
        .iter()
        .map(|t| t["amountCents"].as_i64().unwrap())
        .collect();
    assert_eq!(amounts, [3334, 3333, 3333], "{today}");
    assert_eq!(rows[0]["date"], today);
    let purchases: Vec<i64> = rows.iter().map(|t| t["id"].as_i64().unwrap()).collect();
    let invoice = rows[0]["invoiceId"].as_i64().unwrap();

    // conta-fixa
    let recurrence = ok(
        api,
        "grao:recurrences.create",
        json!([{
            "kind": "despesa", "accountId": account, "cardId": null, "destAccountId": null, "categoryId": category,
            "description": "Conta fixa da fumaça", "notes": "", "unit": "mes", "every": 1, "startDate": today,
            "endDate": null, "auto": true, "amountCents": 9990
        }]),
    )["id"]
        .as_i64()
        .unwrap();
    let list = call(api, "grao:recurrences.list", json!([]));
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["state"], "ativa", "{today}");
    let charges = call(
        api,
        "grao:transactions.list",
        json!([{ "accountId": account }]),
    );
    assert_eq!(charges["total"], 1, "{today}: {charges}");
    let charge = &charges["rows"][0];
    assert_eq!(
        (
            &charge["recurrence"]["id"],
            &charge["date"],
            &charge["status"],
            &charge["amountCents"]
        ),
        (
            &json!(recurrence),
            &json!(today),
            &json!("pago"),
            &json!(9990)
        ),
        "{today}"
    );
    let charge = charge["id"].as_i64().unwrap();

    // fatura
    let invoices = ok(api, "grao:cards.invoices", json!([card]));
    let open = invoices
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == invoice)
        .unwrap();
    assert_eq!(open["state"], "aberta", "{today}");
    let preview = ok(api, "grao:cards.previewPayment", json!([card, 3334, today]));
    let moved: i64 = preview["movements"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["cents"].as_i64().unwrap())
        .sum();
    assert_eq!(
        (moved, &preview["unallocatedCents"]),
        (3334, &json!(0)),
        "{today}"
    );
    let total_cents =
        |api: &Api| call(api, "grao:dashboard.get", json!(["mes", today]))["totalCents"].clone();
    assert_eq!(total_cents(api), 86676, "{today}");
    let payment = ok(
        api,
        "grao:cards.pay",
        json!([{ "cardId": card, "invoiceId": invoice, "accountId": account, "amountCents": 3334, "date": today }]),
    )["id"]
        .as_i64()
        .unwrap();
    assert_eq!(total_cents(api), 86676, "{today}");

    // exportar
    let backup = ok(api, "grao:backup.export", json!([]))["path"].clone();
    let csv = ok(api, "grao:backup.exportCsv", json!([]))["path"].clone();

    // apagar
    let removed = purchases[2];
    ok(api, "grao:transactions.remove", json!([removed]));
    let (total, rows) = installments(api, card);
    assert_eq!((total, rows.len()), (3, 2), "{today}");

    // importar
    let picked = call(api, "grao:backup.pick", json!([]));
    assert_eq!(picked["path"], backup);
    assert_eq!(picked["result"]["info"]["transactions"], 5, "{picked}");
    ok(api, "grao:backup.import", json!([backup]));

    // depois
    let (total, rows) = installments(api, card);
    let ids: Vec<i64> = rows.iter().map(|t| t["id"].as_i64().unwrap()).collect();
    assert_eq!((total, &ids), (4, &purchases), "{today}");
    assert_eq!(
        call(api, "grao:backup.otherCopies", json!([])),
        1,
        "{today}"
    );

    json!({
        "ok": true,
        "today": today,
        "created": {
            "accountId": account, "cardId": card, "categoryId": category, "purchaseIds": purchases,
            "invoiceId": invoice, "recurrenceId": recurrence, "chargeId": charge, "paymentId": payment,
            "removedId": removed
        },
        "files": { "backup": backup, "csv": csv }
    })
}

#[test]
fn roteiro_e_conferencia_passam_em_qualquer_dia() {
    // Hoje, o dia do fechamento (10) e os seguintes, 29 a 31, fevereiro (bissexto ou não) e 31 de dezembro.
    for today in [
        "2026-12-08",
        "2026-12-09",
        "2026-12-10",
        "2026-12-11",
        "2026-12-31",
        "2027-01-29",
        "2027-01-31",
        "2027-02-28",
        "2028-02-29",
        "2027-03-30",
        "2027-11-30",
    ] {
        let root = Root::new(ROOT_PREFIX);
        let api = api(&root, today);
        let report = run_script(&api, today);
        let seen =
            verify(&report, &api, &root.out(), today).unwrap_or_else(|e| panic!("{today}: {e}"));
        assert_eq!(seen["backup"]["transactions"], 5);
        assert_eq!(
            seen["copias"][1],
            json!(format!("auto-{today}.db")),
            "{today}"
        );
        api.close();
    }
}

#[test]
fn conferencia_recusa_o_que_nao_bate() {
    let today = "2026-12-08";
    let root = Root::new(ROOT_PREFIX);
    let api = api(&root, today);
    let report = run_script(&api, today);
    assert!(verify(&report, &api, &root.out(), today).is_ok());

    let broken = |edit: &dyn Fn(&mut Value)| {
        let mut r = report.clone();
        edit(&mut r);
        verify(&r, &api, &root.out(), today).unwrap_err()
    };
    let has = |e: String, part: &str| assert!(e.contains(part), "{e:?} devia conter {part:?}");

    has(
        verify(&report, &api, &root.out(), "2026-12-09").unwrap_err(),
        "a data mudou",
    );
    has(
        broken(&|r| r["created"]["paymentId"] = json!(999)),
        "banco vivo: transactions tem os ids",
    );
    has(
        broken(&|r| r["created"]["accountId"] = json!(999)),
        "banco vivo: accounts",
    );
    has(
        broken(&|r| {
            let ids = r["created"]["purchaseIds"].as_array_mut().unwrap();
            ids.swap(0, 1);
        }),
        "vale 3333, esperado 3334",
    );
    has(
        broken(&|r| {
            r["created"].as_object_mut().unwrap().remove("chargeId");
        }),
        "created.chargeId",
    );
    // O CSV no lugar do backup e o backup no lugar do CSV.
    has(
        broken(&|r| r["files"]["backup"] = r["files"]["csv"].clone()),
        "backup:",
    );
    has(
        broken(&|r| r["files"]["csv"] = r["files"]["backup"].clone()),
        "csv: não começa com o BOM",
    );
    // Um arquivo fora da pasta de saída.
    has(
        broken(&|r| r["files"]["csv"] = json!(root.0.join("resultado.json"))),
        "não é um arquivo da pasta de saída",
    );

    // O banco vivo deixa de ser igual ao backup.
    ok(
        &api,
        "grao:accounts.update",
        json!([report["created"]["accountId"], { "name": "Outra" }]),
    );
    has(
        verify(&report, &api, &root.out(), today).unwrap_err(),
        "banco vivo: a conta",
    );
    api.close();
}

#[test]
fn passo_smoke_done_entra_no_resultado() {
    let mut r = json!({ "ok": true, "steps": [{ "name": "depois", "ok": true }] });
    record_check(&mut r, Ok(json!({ "integrity": "ok" })));
    assert_eq!(r["ok"], true);
    assert_eq!(r["steps"][1]["name"], "smoke_done");
    assert_eq!(r["steps"][1]["ok"], true);

    let mut r = json!({ "ok": true, "steps": [] });
    record_check(&mut r, Err("csv: sem BOM".into()));
    assert_eq!(r["ok"], false);
    assert_eq!(r["error"], "smoke_done: csv: sem BOM");
    assert_eq!(
        r["steps"][0],
        json!({ "name": "smoke_done", "ok": false, "error": "csv: sem BOM" })
    );
}

// --- A recusa antes de abrir qualquer coisa ------------------------------------------------------------------------

/// A pasta que a casca resolveu tem de ser a descartável, e nunca a de verdade (`<config_dir>/grao`). Só caminhos de
/// mentira: a pasta de verdade nunca é tocada num teste.
#[test]
fn pasta_resolvida_de_verdade_ou_outra_e_recusada() {
    let config = Path::new("/c/config-de-mentira");
    let smoke_dir = Path::new("/tmp/grao-smoke-x/dados");
    assert_eq!(resolved_data_ok(smoke_dir, smoke_dir, config), Ok(()));
    refused(
        resolved_data_ok(&config.join("grao"), smoke_dir, config),
        "é a de verdade",
    );
    // Mesmo que a "descartável" conferida fosse a de verdade, a abertura para.
    refused(
        resolved_data_ok(&config.join("grao"), &config.join("grao"), config),
        "é a de verdade",
    );
    refused(
        resolved_data_ok(Path::new("/tmp/outra"), smoke_dir, config),
        "não é a descartável",
    );
}

/// Variável que o processo filho lê para rodar só `from_env` (e nada do app).
const CHILD: &str = "GRAO_TESTE_FILHO_FROM_ENV";

/// O processo filho: só lê as variáveis da fumaça. Se `from_env` aceitar, sai com 99 (nunca abre app nem janela).
#[test]
fn filho_le_as_variaveis_da_fumaca() {
    if std::env::var_os(CHILD).is_none() {
        return;
    }
    let config = from_env();
    std::process::exit(if config.is_some() { 99 } else { 98 });
}

/// Roda este mesmo binário de testes só com `filho_le_as_variaveis_da_fumaca`, com as variáveis dadas.
fn child(vars: &[(&str, Option<&Path>)]) -> (Option<i32>, String) {
    let exe = std::env::current_exe().unwrap();
    let mut cmd = std::process::Command::new(exe);
    cmd.args([
        "shell::smoke::tests::filho_le_as_variaveis_da_fumaca",
        "--exact",
        "--test-threads=1",
    ])
    .env(CHILD, "1")
    .env_remove("GRAO_SMOKE_WINDOW")
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null());
    for (name, value) in vars {
        match value {
            Some(v) => cmd.env(name, v),
            None => cmd.env_remove(name),
        };
    }
    let status = cmd.status().unwrap();
    let result = vars
        .iter()
        .find(|(n, _)| *n == "GRAO_SMOKE")
        .and_then(|(_, p)| *p)
        .and_then(|p| fs::read_to_string(p).ok())
        .unwrap_or_default();
    (status.code(), result)
}

/// A fumaça sem `GRAO_USER_DATA` (ou com uma pasta que não é a descartável) sai com 3 e grava o motivo, antes de
/// qualquer janela ou banco: o processo filho só chama `from_env`.
#[test]
fn fumaca_sem_pasta_descartavel_sai_com_3_antes_de_tudo() {
    let root = Root::new(ROOT_PREFIX);
    let (out, result) = (root.out(), root.result());
    let (code, text) = child(&[
        ("GRAO_SMOKE", Some(&result)),
        ("GRAO_USER_DATA", None),
        ("GRAO_SMOKE_OUT", Some(&out)),
    ]);
    assert_eq!(code, Some(3), "{text}");
    assert!(text.contains("faltam GRAO_USER_DATA"), "{text}");

    let root = Root::new(ROOT_PREFIX);
    let (data2, out2, result2) = (root.data(), root.out(), root.result());
    fs::write(data2.join("grao.db"), b"dados").unwrap();
    let (code, text) = child(&[
        ("GRAO_SMOKE", Some(&result2)),
        ("GRAO_USER_DATA", Some(&data2)),
        ("GRAO_SMOKE_OUT", Some(&out2)),
    ]);
    assert_eq!(code, Some(3), "{text}");
    assert!(text.contains("não está vazia"), "{text}");

    // A pasta descartável de verdade é aceita (o filho sai com 99 sem abrir nada).
    let root = Root::new(ROOT_PREFIX);
    let (code, _) = child(&[
        ("GRAO_SMOKE", Some(&root.result())),
        ("GRAO_USER_DATA", Some(&root.data())),
        ("GRAO_SMOKE_OUT", Some(&root.out())),
    ]);
    assert_eq!(code, Some(99));
}
