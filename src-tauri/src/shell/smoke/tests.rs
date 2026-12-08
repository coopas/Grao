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

/// Os passos do `smoke.js` que só existem na página (a interface e o que é da casca, fora do `Api`); os outros
/// estão refeitos em [`run_script`].
const PAGE_ONLY_STEPS: [&str; 2] = ["pagina", "casca"];

/// Os passos `recuperacao` a `tela` do `smoke.js`, pelos mesmos canais e com as mesmas conferências, num dia
/// `today` (o passo `tela`, que lá anda pela interface, aqui é a chamada que o formulário faz). Devolve o relatório
/// que o roteiro mandaria ao `smoke_done` e os nomes dos passos que refez.
///
/// MUDAM JUNTOS: `src-tauri/smoke/smoke.js` e esta função (`nomes_dos_passos_iguais_aos_do_smoke_js` confere os nomes).
fn run_script(api: &Api, today: &str) -> (Value, Vec<&'static str>) {
    let mut steps = Vec::new();

    steps.push("recuperacao");
    assert_eq!(call(api, "grao:recovery.status", json!([])), Value::Null);

    steps.push("conta");
    let account = ok(
        api,
        "grao:accounts.create",
        json!([{ "name": "Conta da fumaça", "type": "corrente", "initialBalanceCents": 100000 }]),
    )["id"]
        .as_i64()
        .unwrap();

    steps.push("cartao");
    let card = ok(
        api,
        "grao:cards.create",
        json!([{ "name": "Cartão", "limitCents": 500000, "closingDay": 10, "dueDay": 20, "payAccountId": account, "artKey": null }]),
    )["id"]
        .as_i64()
        .unwrap();
    let cards = call(api, "grao:cards.list", json!([]));
    assert_eq!(
        (
            &cards[0]["id"],
            &cards[0]["closingDay"],
            &cards[0]["dueDay"],
            &cards[0]["payAccountId"]
        ),
        (&json!(card), &json!(10), &json!(20), &json!(account)),
        "{today}"
    );

    steps.push("compra");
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

    steps.push("conta-fixa");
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

    steps.push("conta-prazo");
    let start = add_days(today, 1);
    let dates: Vec<String> = (0..3).map(|k| add_months(&start, k)).collect();
    let term = ok(
        api,
        "grao:recurrences.create",
        json!([{
            "kind": "despesa", "accountId": account, "cardId": null, "destAccountId": null, "categoryId": category,
            "description": "Empréstimo da fumaça", "notes": "", "unit": "mes", "every": 1, "startDate": start,
            "endDate": dates[2], "auto": false, "amountCents": 50000
        }]),
    )["id"]
        .as_i64()
        .unwrap();
    let list = call(api, "grao:recurrences.list", json!([]));
    let row = list
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == term)
        .unwrap();
    assert_eq!(
        (&row["state"], &row["endDate"], &row["nextDate"]),
        (&json!("ativa"), &json!(dates[2]), &json!(dates[0])),
        "{today}"
    );
    let forecast = |from: &str, to: &str| -> Vec<String> {
        call(api, "grao:calendar.get", json!([from, to]))
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["type"] == "previsto" && i["recurrenceId"] == term)
            .map(|i| i["date"].as_str().unwrap().to_string())
            .collect()
    };
    let mut seen = forecast(&start, &add_days(&start, 40));
    seen.extend(forecast(&add_days(&start, 41), &add_days(&start, 102)));
    assert_eq!(seen, dates, "{today}: as 3 previstas e nenhuma 4ª");
    let charges = call(
        api,
        "grao:transactions.list",
        json!([{ "accountId": account }]),
    );
    assert_eq!(charges["total"], 1, "{today}: {charges}");

    steps.push("fatura");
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
    let numbers = |api: &Api| {
        let d = call(api, "grao:dashboard.get", json!(["mes", today]));
        json!([d["totalCents"], d["accountsCents"], d["cardsOwedCents"]])
    };
    assert_eq!(numbers(api), json!([86676, 90010, 3334]), "{today}");
    let payment = ok(
        api,
        "grao:cards.pay",
        json!([{ "cardId": card, "invoiceId": invoice, "accountId": account, "amountCents": 3334, "date": today }]),
    )["id"]
        .as_i64()
        .unwrap();
    assert_eq!(numbers(api), json!([86676, 86676, 0]), "{today}");

    steps.push("exportar");
    let backup = ok(api, "grao:backup.export", json!([]))["path"].clone();
    let csv = ok(api, "grao:backup.exportCsv", json!([]))["path"].clone();

    steps.push("apagar");
    let removed = purchases[2];
    ok(api, "grao:transactions.remove", json!([removed]));
    let (total, rows) = installments(api, card);
    assert_eq!((total, rows.len()), (3, 2), "{today}");

    steps.push("importar");
    let picked = call(api, "grao:backup.pick", json!([]));
    assert_eq!(picked["path"], backup);
    assert_eq!(picked["result"]["info"]["transactions"], 5, "{picked}");
    ok(api, "grao:backup.import", json!([backup]));

    steps.push("depois");
    let (total, rows) = installments(api, card);
    let ids: Vec<i64> = rows.iter().map(|t| t["id"].as_i64().unwrap()).collect();
    assert_eq!((total, &ids), (4, &purchases), "{today}");
    let accounts = call(api, "grao:accounts.list", json!([]));
    assert_eq!(accounts[0]["balanceCents"], 86676, "{today}");
    let d = call(api, "grao:dashboard.get", json!(["mes", today]));
    assert_eq!(
        (&d["accountsCents"], &d["cardsCommittedCents"]),
        (&json!(86676), &json!(6666)),
        "{today}: o que a tela Início mostra"
    );
    assert_eq!(
        call(api, "grao:backup.otherCopies", json!([])),
        1,
        "{today}"
    );

    // Na página, pelo formulário, depois da recarga: a mesma chamada que ele faz (valor, descrição, a conta padrão, a primeira
    // categoria de despesa, hoje, pago).
    steps.push("tela");
    let screen = ok(
        api,
        "grao:transactions.create",
        json!([{
            "kind": "despesa", "status": "pago", "date": today, "amountCents": 1234,
            "accountId": account, "cardId": null, "destAccountId": null, "categoryId": category,
            "description": "Lançamento pela tela", "notes": "", "tags": []
        }]),
    )["id"]
        .as_i64()
        .unwrap();

    let report = json!({
        "ok": true,
        "today": today,
        "created": {
            "accountId": account, "cardId": card, "categoryId": category, "purchaseIds": purchases,
            "invoiceId": invoice, "recurrenceId": recurrence, "termId": term, "chargeId": charge, "paymentId": payment,
            "removedId": removed, "screenTxId": screen
        },
        "files": { "backup": backup, "csv": csv }
    });
    (report, steps)
}

/// Os nomes dos passos do `smoke.js` (`step('nome', …)`), em ordem.
fn smoke_js_steps() -> Vec<String> {
    let mut names = Vec::new();
    let mut rest = SCRIPT;
    while let Some(at) = rest.find("step('") {
        rest = &rest[at + "step('".len()..];
        let end = rest.find('\'').unwrap();
        names.push(rest[..end].to_string());
    }
    names
}

#[test]
fn nomes_dos_passos_iguais_aos_do_smoke_js() {
    let in_js = smoke_js_steps();
    assert_eq!(
        in_js,
        [
            "pagina",
            "recuperacao",
            "casca",
            "conta",
            "cartao",
            "compra",
            "conta-fixa",
            "conta-prazo",
            "fatura",
            "exportar",
            "apagar",
            "importar",
            "depois",
            "tela"
        ]
    );
    let root = Root::new(ROOT_PREFIX);
    let api = api(&root, "2026-12-08");
    let (_, in_rust) = run_script(&api, "2026-12-08");
    api.close();
    let mirrored: Vec<&str> = in_js
        .iter()
        .map(String::as_str)
        .filter(|n| !PAGE_ONLY_STEPS.contains(n))
        .collect();
    assert_eq!(in_rust, mirrored, "smoke.js e run_script mudam juntos");
}

#[test]
fn roteiro_e_conferencia_passam_em_qualquer_dia() {
    // Hoje; o dia 1 e o 1º do ano; o fechamento (10) e os vizinhos; o vencimento (20) e os vizinhos; 29 a 31,
    // fevereiro (bissexto ou não) e 31 de dezembro.
    for today in [
        "2026-12-08",
        "2026-12-01",
        "2027-01-01",
        "2026-12-09",
        "2026-12-10",
        "2026-12-11",
        "2026-12-19",
        "2026-12-20",
        "2026-12-21",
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
        let (report, _) = run_script(&api, today);
        let seen =
            verify(&report, &api, &root.out(), today).unwrap_or_else(|e| panic!("{today}: {e}"));
        assert_eq!(seen["backup"]["transactions"], 5);
        assert_eq!(seen["transactions"].as_array().unwrap().len(), 6);
        assert_eq!(
            seen["copias"][1],
            json!(format!("auto-{today}.db")),
            "{today}"
        );
        // A saída do app tem de refazer a cópia do dia: a conferência a apaga.
        forget_day_copy(&api, today).unwrap();
        assert!(!root
            .data()
            .join(format!("backups/auto-{today}.db"))
            .exists());
        assert!(
            api.auto_backup().is_some(),
            "{today}: a saída refaz a cópia"
        );
        api.close();
    }
}

#[test]
fn conferencia_recusa_o_que_nao_bate() {
    let today = "2026-12-08";
    let root = Root::new(ROOT_PREFIX);
    let api = api(&root, today);
    let (report, _) = run_script(&api, today);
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
    has(
        broken(&|r| r["created"]["termId"] = r["created"]["recurrenceId"].clone()),
        "banco vivo: recurrences tem os ids",
    );
    has(
        broken(&|r| {
            r["created"].as_object_mut().unwrap().remove("termId");
        }),
        "created.termId",
    );
    has(
        broken(&|r| r["created"]["screenTxId"] = r["created"]["chargeId"].clone()),
        "banco vivo: transactions tem os ids",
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
fn progresso_diz_onde_o_roteiro_parou() {
    let mut p = Progress::default();
    assert_eq!(p.to_json()["conferencia"], "não começou");
    p.injected.push(json!({ "carga": 1, "eval": "ok" }));
    record_step(&mut p, json!({ "kind": "script", "stage": 1 }));
    record_step(&mut p, json!({ "kind": "start", "name": "pagina" }));
    record_step(&mut p, json!({ "kind": "ok", "name": "pagina" }));
    record_step(&mut p, json!({ "kind": "start", "name": "tela" }));
    record_step(
        &mut p,
        json!({ "kind": "fail", "name": "tela", "error": "x" }),
    );
    p.done_received = true;
    p.verify = "começou";
    assert_eq!(
        p.to_json(),
        json!({
            "cargas": [{ "carga": 1, "eval": "ok" }],
            "roteiroRodouNasCargas": [1],
            "ultimoPassoComecado": "tela",
            "passosFeitos": ["pagina"],
            "falha": { "kind": "fail", "name": "tela", "error": "x" },
            "smokeDoneRecebido": true,
            "conferencia": "começou",
        })
    );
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

#[test]
fn falha_final_encerra_na_hora_e_as_outras_so_registram() {
    let ev = |v: Value| final_failure(&v);
    assert_eq!(
        ev(
            json!({ "kind": "fail", "name": "smoke_done (envio)", "error": "negado", "final": true })
        ),
        Some("smoke_done (envio): negado".to_string())
    );
    assert_eq!(
        ev(json!({ "kind": "fail", "name": "tela", "error": "x" })),
        None
    );
    assert_eq!(
        ev(json!({ "kind": "fail", "name": "tela", "error": "x", "final": false })),
        None
    );
    assert_eq!(
        ev(json!({ "kind": "ok", "name": "tela", "final": true })),
        None
    );
}
