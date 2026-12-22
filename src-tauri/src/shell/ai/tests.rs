//! O acesso da IA de ponta a ponta, sem janela: o servidor de verdade em 127.0.0.1, a ponte falando com ele e o
//! protocolo em JSON, como um cliente mandaria. A pasta é descartável e nenhum app é aberto.

use super::bridge::{wanted, Remote};
use super::mcp::{visible, Backend, Handler};
use super::*;
use grao_data::clock::SystemClock;
use grao_data::ipc::{BackupUi, SaveKind};
use rmcp::ServiceExt;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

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

struct App {
    dir: PathBuf,
    ai: Arc<Ai>,
    changes: Arc<AtomicUsize>,
}

impl Drop for App {
    fn drop(&mut self) {
        self.ai.stop(true);
        self.ai.core.api.close();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn folder(tag: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let n = N.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("grao-ia-{tag}-{}-{n}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Uma porta que estava livre agora há pouco (nunca a de sempre, que pode ser a do app de quem usa o computador).
fn free_port() -> u16 {
    let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    l.local_addr().unwrap().port()
}

fn app(tag: &str) -> App {
    let dir = folder(tag);
    let mut config = Config::load(&dir);
    config.port = free_port();
    config.save(&dir).unwrap();
    let api = Arc::new(Api::new(dir.clone(), Arc::new(SystemClock), Arc::new(NoUi)));
    api.start();
    api.call(
        "grao:accounts.create",
        &[json!({ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 })],
    )
    .unwrap();
    let changes = Arc::new(AtomicUsize::new(0));
    let seen = changes.clone();
    let on_change: OnChange = Arc::new(move || {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    let ai = Ai::new(dir.clone(), api, "C:/x/grao.exe".into(), on_change, || {
        1_000
    });
    App {
        dir,
        ai: Arc::new(ai),
        changes,
    }
}

impl App {
    async fn channel(&self, channel: &'static str, args: Value) -> Value {
        let ai = self.ai.clone();
        tokio::task::spawn_blocking(move || {
            ai.serve(channel, args.as_array().unwrap())
                .unwrap()
                .unwrap()
        })
        .await
        .unwrap()
    }
    async fn on(tag: &str, write: bool) -> App {
        let app = app(tag);
        app.channel(SET_WRITE, json!([write])).await;
        app.channel(SET_ENABLED, json!([true])).await;
        app
    }
    fn config(&self) -> Config {
        Config::load(&self.dir)
    }
    fn remote(&self, launch: bridge::Launcher) -> Remote {
        Remote::new(self.dir.clone(), Duration::from_secs(5), launch).unwrap()
    }
    fn count(&self) -> i64 {
        self.ai.core.api.with_host(|h| {
            h.db()
                .unwrap()
                .conn()
                .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
                .unwrap()
        })
    }
}

fn never() -> bridge::Launcher {
    Box::new(|| panic!("não era para abrir o app"))
}

fn entry(reais: &str) -> Value {
    json!({ "items": [{ "kind": "despesa", "date": "2026-01-10", "amountReais": reais, "accountId": 1, "categoryId": 1, "description": "Pão" }] })
}

fn http() -> reqwest::Client {
    crate::shell::banks::install_crypto();
    reqwest::Client::builder().no_proxy().build().unwrap()
}

#[test]
fn configuracao_comeca_desligada_e_so_consulta() {
    let dir = folder("config");
    let fresh = Config::load(&dir);
    assert!(!fresh.enabled && !fresh.write);
    assert_eq!((fresh.port, fresh.key.len()), (config::DEFAULT_PORT, 64));
    let saved = Config {
        enabled: true,
        write: true,
        port: 5000,
        last_access: Some(7),
        ..fresh
    };
    saved.save(&dir).unwrap();
    assert_eq!(Config::load(&dir), saved);
    for broken in ["", "{", r#"{"enabled":true,"write":true,"key":"curta"}"#] {
        std::fs::write(dir.join(config::FILE), broken).unwrap();
        let c = Config::load(&dir);
        assert!(!c.enabled && !c.write && c.key != saved.key, "{broken}");
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn so_o_argumento_da_ponte() {
    let args = |list: &[&str]| wanted(list.iter().map(|a| a.to_string()));
    assert!(args(&["grao.exe", "--mcp"]) && args(&["grao.exe", "mcp"]));
    assert!(!args(&["grao.exe"]) && !args(&["mcp"]) && !args(&["grao.exe", "--segundo-plano"]));
}

#[tokio::test(flavor = "multi_thread")]
async fn sem_chave_ou_vindo_de_uma_pagina_nao_entra() {
    let app = App::on("guarda", false).await;
    let c = app.config();
    let http = http();
    let ask = |key: String, headers: Vec<(&'static str, &'static str)>, path: &'static str| {
        let mut r = http
            .post(format!("http://127.0.0.1:{}{path}", c.port))
            .bearer_auth(key)
            .body(r#"{"name":"visao_geral"}"#);
        for (k, v) in headers {
            r = r.header(k, v);
        }
        async move { r.send().await.unwrap().status().as_u16() }
    };
    let key = || c.key.clone();
    assert_eq!(ask(key(), vec![], "/ponte").await, 200);
    for path in ["/ponte", "/mcp"] {
        assert_eq!(ask("x".repeat(64), vec![], path).await, 401);
        assert_eq!(ask(String::new(), vec![], path).await, 401);
        for origin in [
            "https://exemplo.com",
            "http://127.0.0.1.exemplo.com",
            "null",
        ] {
            assert_eq!(
                ask(key(), vec![("origin", origin)], path).await,
                403,
                "{origin}"
            );
        }
        assert_eq!(
            ask(key(), vec![("host", "exemplo.com:47810")], path).await,
            403
        );
    }
    assert_eq!(
        ask(key(), vec![("origin", "http://localhost:3000")], "/ponte").await,
        200
    );

    // A chave nova vale na hora, e a antiga não entra mais.
    app.channel(ROTATE_KEY, json!([])).await;
    assert_eq!(ask(key(), vec![], "/ponte").await, 401);
    assert_eq!(ask(app.config().key, vec![], "/ponte").await, 200);
    // Desligado, ninguém escuta (nem a conexão que ficou aberta responde).
    app.channel(SET_ENABLED, json!([false])).await;
    let r = http
        .post(format!("http://127.0.0.1:{}/ponte", c.port))
        .bearer_auth(app.config().key)
        .send()
        .await;
    assert!(r.map_or(true, |r| r.status() == 403));
}

#[tokio::test(flavor = "multi_thread")]
async fn ligar_de_novo_usa_a_mesma_porta_e_a_ocupada_troca() {
    let app = App::on("porta", false).await;
    let port = app.config().port;
    app.channel(SET_ENABLED, json!([false])).await;
    let busy = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).expect("a porta ficou livre");
    let status = app.channel(SET_ENABLED, json!([true])).await;
    let other = app.config().port;
    assert_ne!(other, port);
    assert_eq!(status["url"], format!("http://127.0.0.1:{other}/mcp"));
    assert_eq!(status["running"], true);
    assert!(
        app.remote(never())
            .call("visao_geral".into(), json!({}))
            .await
            .ok
    );
    drop(busy);
    app.channel(SET_ENABLED, json!([false])).await;
    app.channel(SET_ENABLED, json!([true])).await;
    assert_eq!(app.config().port, other);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_ponte_repassa_e_o_nivel_vale_no_app() {
    let app = App::on("ponte", false).await;
    let remote = app.remote(never());
    let r = remote.call("lancar".into(), entry("5.00")).await;
    assert_eq!(r.value["codes"], json!(["so-consultar"]));
    assert_eq!((app.count(), app.changes.load(Ordering::SeqCst)), (0, 0));
    app.channel(SET_WRITE, json!([true])).await;
    let r = remote.call("lancar".into(), entry("5.00")).await;
    assert!(r.ok, "{}", r.value);
    assert_eq!((app.count(), app.changes.load(Ordering::SeqCst)), (1, 1));
    assert_eq!(app.channel(STATUS, json!([])).await["lastAccess"], 1_000);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_ponte_abre_o_app_uma_vez_e_nunca_com_o_acesso_desligado() {
    let app = app("abrir");
    let r = app
        .remote(never())
        .call("visao_geral".into(), json!({}))
        .await;
    assert!(r.value["error"]
        .as_str()
        .unwrap()
        .contains("Configurações › IA"));

    // Ligado na configuração, mas com o app "fechado": o abridor liga o servidor um pouco depois.
    app.ai.core.change(|c| c.enabled = true).unwrap();
    let opened = Arc::new(AtomicUsize::new(0));
    let (times, ai) = (opened.clone(), app.ai.clone());
    let remote = app.remote(Box::new(move || {
        times.fetch_add(1, Ordering::SeqCst);
        let ai = ai.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            ai.start_if_enabled();
        });
        true
    }));
    let (a, b) = tokio::join!(
        remote.call("visao_geral".into(), json!({})),
        remote.call("contas_fixas".into(), json!({}))
    );
    assert!(a.ok && b.ok, "{} {}", a.value, b.value);
    assert_eq!(opened.load(Ordering::SeqCst), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_ponte_nao_confunde_outro_programa_com_o_grao() {
    let app = app("outro");
    app.ai.core.change(|c| c.enabled = true).unwrap();
    let other = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, app.config().port))
        .await
        .unwrap();
    tokio::spawn(async move {
        let page = axum::Router::new().fallback(|| async { "oi" });
        axum::serve(other, page).await.unwrap();
    });
    let r = app
        .remote(Box::new(|| false))
        .call("visao_geral".into(), json!({}))
        .await;
    assert!(
        r.value["error"].as_str().unwrap().contains("está fechado"),
        "{}",
        r.value
    );
}

/// Um cliente pela entrada e saída padrão (aqui, um cano em memória).
struct Client {
    read: tokio::io::Lines<BufReader<tokio::io::ReadHalf<tokio::io::DuplexStream>>>,
    write: tokio::io::WriteHalf<tokio::io::DuplexStream>,
}

impl Client {
    async fn connect(app: &App, capabilities: Value) -> Client {
        let (ours, theirs) = tokio::io::duplex(1 << 20);
        let handler = Handler::new(Arc::new(app.remote(never())), true);
        tokio::spawn(async move {
            let (r, w) = tokio::io::split(theirs);
            if let Ok(s) = handler.serve((r, w)).await {
                let _ = s.waiting().await;
            }
        });
        let (r, write) = tokio::io::split(ours);
        let mut client = Client {
            read: BufReader::new(r).lines(),
            write,
        };
        client
            .send(
                json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
                "protocolVersion": "2025-06-18", "capabilities": capabilities,
                "clientInfo": { "name": "teste", "version": "1" } } }),
            )
            .await;
        let hello = client.next().await;
        assert_eq!(hello["result"]["serverInfo"]["name"], "grao", "{hello}");
        assert!(hello["result"]["instructions"].is_string());
        client
            .send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .await;
        client
    }
    async fn send(&mut self, v: Value) {
        self.write
            .write_all(format!("{v}\n").as_bytes())
            .await
            .unwrap();
    }
    async fn next(&mut self) -> Value {
        let line = tokio::time::timeout(Duration::from_secs(10), self.read.next_line());
        serde_json::from_str(&line.await.unwrap().unwrap().unwrap()).unwrap()
    }
    async fn call(&mut self, name: &str, args: Value) {
        self.send(json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": name, "arguments": args } })).await;
    }
}

fn content(answer: &Value) -> Value {
    serde_json::from_str(answer["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lista_segue_o_nivel() {
    let app = App::on("lista", false).await;
    let reading = visible(false).count();
    for (write, want) in [(false, reading), (true, grao_data::ai::TOOLS.len())] {
        app.channel(SET_WRITE, json!([write])).await;
        let mut client = Client::connect(&app, json!({})).await;
        client
            .send(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
            .await;
        let list = client.next().await;
        let tools = list["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), want);
        let first = &tools[0];
        assert_eq!(first["inputSchema"]["type"], "object");
        assert_eq!(first["annotations"]["readOnlyHint"], true);
        let deletes = tools.iter().find(|t| t["name"] == "excluir_lancamentos");
        assert_eq!(deletes.is_some(), write);
        if let Some(t) = deletes {
            assert_eq!(t["annotations"]["destructiveHint"], true);
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn excluir_pergunta_a_pessoa_quando_o_cliente_sabe() {
    let app = App::on("pergunta", true).await;
    let mut client = Client::connect(&app, json!({ "elicitation": {} })).await;
    client.call("lancar", entry("5.00")).await;
    let made = content(&client.next().await);
    let id = made["created"][0]["id"].clone();
    for (answer, left) in [
        (json!({ "action": "decline" }), 1),
        (json!({ "action": "cancel" }), 1),
        // Aceitou sem marcar: não é um sim.
        (json!({ "action": "accept", "content": {} }), 1),
        (
            json!({ "action": "accept", "content": { "confirmar": false } }),
            1,
        ),
        (
            json!({ "action": "accept", "content": { "confirmar": true } }),
            0,
        ),
    ] {
        client
            .call("excluir_lancamentos", json!({ "ids": [id] }))
            .await;
        let ask = client.next().await;
        assert_eq!(ask["method"], "elicitation/create", "{ask}");
        let message = ask["params"]["message"].as_str().unwrap();
        assert!(message.contains("Excluir 1 lançamento") && message.contains("R$ 5,00"));
        client
            .send(json!({ "jsonrpc": "2.0", "id": ask["id"], "result": answer }))
            .await;
        let done = client.next().await;
        // O código não passa pela IA quando a pessoa é perguntada.
        assert!(!done.to_string().contains("confirmationCode"), "{done}");
        assert_eq!(app.count(), left, "{answer}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn sem_saber_perguntar_vem_o_codigo() {
    let app = App::on("codigo", true).await;
    let mut client = Client::connect(&app, json!({})).await;
    client.call("lancar", entry("5.00")).await;
    let id = content(&client.next().await)["created"][0]["id"].clone();
    client
        .call("excluir_lancamentos", json!({ "ids": [id] }))
        .await;
    let preview = content(&client.next().await);
    assert_eq!(
        (app.count(), preview["confirmationRequired"].clone()),
        (1, json!(true))
    );
    client
        .call(
            "excluir_lancamentos",
            json!({ "ids": [id], "confirmationCode": preview["confirmationCode"] }),
        )
        .await;
    assert_eq!(content(&client.next().await)["deleted"], 1);
    client
        .call("excluir_lancamentos", json!({ "ids": [id] }))
        .await;
    assert_eq!(client.next().await["result"]["isError"], true);
}

/// O protocolo novo, por HTTP e sem sessão: a pergunta volta como resposta, e a chamada se repete com o sim.
#[tokio::test(flavor = "multi_thread")]
async fn por_http_no_protocolo_novo() {
    let app = App::on("http", true).await;
    let c = app.config();
    let http = http();
    let ask = |method: &str, mut params: Value| {
        let name = params["name"].as_str().map(str::to_string);
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { "name": "teste", "version": "1" },
            "io.modelcontextprotocol/clientCapabilities": { "elicitation": { "form": {} } }
        });
        let mut r = http
            .post(format!("http://127.0.0.1:{}/mcp", c.port))
            .bearer_auth(&c.key)
            .header("accept", "application/json, text/event-stream")
            .header("content-type", "application/json")
            .header("mcp-protocol-version", "2026-07-28")
            .header("mcp-method", method);
        if let Some(name) = name {
            r = r.header("mcp-name", name);
        }
        let r = r.body(
            json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string(),
        );
        async move {
            let text = r.send().await.unwrap().text().await.unwrap();
            serde_json::from_str::<Value>(&text).unwrap_or_else(|_| panic!("{text}"))
        }
    };
    let list = ask("tools/list", json!({})).await;
    assert_eq!(
        list["result"]["tools"].as_array().map(Vec::len),
        Some(grao_data::ai::TOOLS.len()),
        "{list}"
    );
    let made = ask(
        "tools/call",
        json!({ "name": "lancar", "arguments": entry("5.00") }),
    )
    .await;
    let id = content(&made)["created"][0]["id"].clone();
    let delete = json!({ "name": "excluir_lancamentos", "arguments": { "ids": [id] } });
    for (yes, left) in [(false, 1), (true, 0)] {
        let asked = ask("tools/call", delete.clone()).await;
        assert_eq!(asked["result"]["resultType"], "input_required", "{asked}");
        assert!(asked["result"]["inputRequests"]["confirmar"].is_object());
        let mut again = delete.clone();
        again["requestState"] = asked["result"]["requestState"].clone();
        again["inputResponses"] =
            json!({ "confirmar": { "action": "accept", "content": { "confirmar": yes } } });
        let done = ask("tools/call", again).await;
        assert_eq!(app.count(), left, "{done}");
    }
}

/// O protocolo de antes, por HTTP: sem como perguntar, vale o código.
#[tokio::test(flavor = "multi_thread")]
async fn por_http_no_protocolo_antigo() {
    let app = App::on("http-antigo", true).await;
    let c = app.config();
    let http = http();
    let ask = |method: &str, params: Value| {
        let r = http
            .post(format!("http://127.0.0.1:{}/mcp", c.port))
            .bearer_auth(&c.key)
            .header("accept", "application/json, text/event-stream")
            .header("content-type", "application/json")
            .body(
                json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })
                    .to_string(),
            );
        async move {
            let text = r.send().await.unwrap().text().await.unwrap();
            serde_json::from_str::<Value>(&text).unwrap_or_else(|_| panic!("{text}"))
        }
    };
    let hello = ask("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": { "elicitation": {} }, "clientInfo": { "name": "t", "version": "1" } })).await;
    assert_eq!(hello["result"]["serverInfo"]["name"], "grao", "{hello}");
    let made = ask(
        "tools/call",
        json!({ "name": "lancar", "arguments": entry("5.00") }),
    )
    .await;
    let id = content(&made)["created"][0]["id"].clone();
    let asked = ask(
        "tools/call",
        json!({ "name": "excluir_lancamentos", "arguments": { "ids": [id] } }),
    )
    .await;
    assert!(content(&asked)["confirmationCode"].is_string(), "{asked}");
}

/// Abre um processo de verdade, mas inofensivo e sem janela: este mesmo binário de testes, que recusa o argumento e sai.
#[cfg(windows)]
#[test]
fn abrir_o_executavel() {
    assert!(bridge::open_app(&std::env::current_exe().unwrap()));
    assert!(!bridge::open_app(Path::new("C:/nao-existe/grao.exe")));
}
