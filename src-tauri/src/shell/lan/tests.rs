use super::config::Config;
use super::digest::{changed_tables, overall, sha256_hex, table_digests};
use super::hub::Hub;
use super::journal::{Catchup, Journal, WINDOW_SECS};
use super::net::{is_local, pairing_url, same_secret};
use super::server::{self, lan_index, Assets, Ctx};
use super::*;

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use futures_util::{SinkExt, StreamExt};
use grao_data::clock::FixedClock;
use grao_data::ipc::{BackupUi, SaveKind};
use tokio_tungstenite::tungstenite::Message as WsMessage;

// ---- Apoio ----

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

/// Uma pasta descartável (nunca a de verdade).
struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-lan-{name}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn api(dir: &Temp) -> Arc<Api> {
    let clock = Arc::new(FixedClock::at("2026-12-08T12:00:00").unwrap());
    let api = Arc::new(Api::new(dir.0.join("dados"), clock, Arc::new(NoUi)));
    api.start();
    api
}

fn create_account(api: &Api, name: &str) {
    let created = api
        .call(
            "grao:accounts.create",
            &[json!({ "name": name, "type": "corrente", "initialBalanceCents": 0 })],
        )
        .unwrap();
    assert_eq!(created["ok"], true, "{created}");
}

/// Um relógio unix que o teste empurra.
fn clock_at(start: u64) -> (Arc<AtomicU64>, UnixClock) {
    let now = Arc::new(AtomicU64::new(start));
    let read = now.clone();
    (now, Arc::new(move || read.load(Ordering::SeqCst)))
}

const DAY: u64 = 24 * 60 * 60;
const T0: u64 = 1_800_000_000;

// ---- Configuração ----

#[test]
fn configuracao_comeca_desligada_com_token_novo() {
    let dir = Temp::new("config");
    let config = Config::load(&dir.0);
    assert!(!config.enabled);
    assert_eq!(config.port, config::DEFAULT_PORT);
    assert_eq!(config.token.len(), 64);
    assert_ne!(
        config.token,
        Config::load(&dir.0).token,
        "cada token é novo"
    );
    config.save(&dir.0).unwrap();
    assert_eq!(Config::load(&dir.0), config);
}

#[test]
fn configuracao_estragada_recomeca() {
    assert_eq!(Config::parse("não é json"), None);
    assert_eq!(Config::parse(r#"{"enabled":true,"token":"curto"}"#), None);
    let token = "a".repeat(64);
    let config = Config::parse(&format!(
        r#"{{"enabled":true,"port":80,"token":"{token}"}}"#
    ))
    .unwrap();
    assert!(config.enabled);
    assert_eq!(
        config.port,
        config::DEFAULT_PORT,
        "porta abaixo de 1024 volta à padrão"
    );
}

// ---- Rede ----

#[test]
fn so_a_rede_local_conecta() {
    for local in [
        "10.0.0.5",
        "172.16.0.1",
        "172.31.255.255",
        "192.168.1.20",
        "169.254.3.4",
        "127.0.0.1",
        "::1",
        "fd12:3456::1",
        "fe80::1",
        "::ffff:192.168.0.9",
    ] {
        assert!(is_local(local.parse::<IpAddr>().unwrap()), "{local}");
    }
    for outside in [
        "8.8.8.8",
        "172.32.0.1",
        "100.64.0.1",
        "200.1.2.3",
        "2001:4860::8888",
        "::ffff:8.8.8.8",
    ] {
        assert!(!is_local(outside.parse::<IpAddr>().unwrap()), "{outside}");
    }
}

#[test]
fn token_comparado_por_inteiro() {
    assert!(same_secret("abc", "abc"));
    assert!(!same_secret("abc", "abd"));
    assert!(!same_secret("abc", "ab"));
    assert!(!same_secret("", "a"));
}

#[test]
fn endereco_do_qr_leva_o_token_no_fragmento() {
    let url = pairing_url("192.168.0.7".parse().unwrap(), 47800, "f00");
    assert_eq!(url, "http://192.168.0.7:47800/#t=f00");
    let svg = qr_svg(&url).unwrap();
    assert!(svg.contains("<svg"));
}

// ---- Canais ----

#[test]
fn pela_rede_so_os_canais_de_dados() {
    let text = include_str!("../../../../src/bridge/channels.json");
    let map: serde_json::Map<String, Value> = serde_json::from_str(text).unwrap();
    for channel in map.values().map(|v| v.as_str().unwrap()) {
        let data = grao_data::ipc::handlers::DATA_CHANNELS.contains(&channel)
            || grao_data::banks::BANK_CHANNELS.contains(&channel);
        assert_eq!(channels::remote_allowed(channel), data, "{channel}");
    }
    for refused in [
        "grao:backup.export",
        "grao:backup.import",
        "grao:recovery.startFresh",
        "grao:window.titleBar",
        "grao:log.report",
        "grao:lan.setEnabled",
        "grao:lan.rotateToken",
        "grao:update.status",
        "grao:update.check",
        "grao:update.install",
        "grao:update.setAuto",
        "grao:update.openPage",
        "grao:background.status",
        "grao:background.setKeep",
        "grao:background.setAutostart",
        "grao:background.hide",
        "grao:background.quit",
        "grao:ai.status",
        "grao:ai.setEnabled",
        "grao:ai.setWrite",
        "grao:ai.rotateKey",
        "grao:banks.download",
        "grao:banks.remove",
        "grao:rates.refresh",
    ] {
        assert!(!channels::remote_allowed(refused), "{refused}");
    }
}

#[test]
fn leituras_nao_conferem_os_digests_e_gravacoes_conferem() {
    assert!(read_only("grao:accounts.list"));
    assert!(read_only("grao:dashboard.get"));
    assert!(!read_only("grao:accounts.create"));
    assert!(!read_only("grao:transactions.remove"));
    assert!(!read_only("grao:backup.import"));
    // Toda leitura da lista é um canal de verdade.
    let text = include_str!("../../../../src/bridge/channels.json");
    let map: serde_json::Map<String, Value> = serde_json::from_str(text).unwrap();
    let all: Vec<&str> = map.values().map(|v| v.as_str().unwrap()).collect();
    for channel in channels::READ_ONLY {
        assert!(all.contains(&channel), "{channel}");
    }
}

// ---- Digest ----

#[test]
fn digest_estavel_e_so_a_tabela_mudada_troca() {
    let dir = Temp::new("digest");
    let api = api(&dir);
    let before = api
        .with_host(|h| h.db().map(table_digests))
        .unwrap()
        .unwrap();
    let again = api
        .with_host(|h| h.db().map(table_digests))
        .unwrap()
        .unwrap();
    assert_eq!(before, again, "o mesmo banco, os mesmos digests");
    assert!(before.contains_key("accounts"));
    assert_eq!(before["accounts"].len(), 64);

    create_account(&api, "Carteira");
    let after = api
        .with_host(|h| h.db().map(table_digests))
        .unwrap()
        .unwrap();
    assert_eq!(
        changed_tables(&before, &after),
        vec!["accounts".to_string()]
    );
    assert_ne!(overall(&before), overall(&after));
}

/// As tabelas da migração 3 entram no digest como as outras: cadastrar uma pessoa e marcar um lançamento com ela
/// avisa os celulares de `people` e de `transaction_people`.
#[test]
fn digest_tem_as_tabelas_novas() {
    let dir = Temp::new("digest-v3");
    let api = api(&dir);
    let digests = || {
        api.with_host(|h| h.db().map(table_digests))
            .unwrap()
            .unwrap()
    };
    let before = digests();
    for table in [
        "people",
        "transaction_people",
        "recurrence_people",
        "recurrence_rules",
        "category_budgets",
        "account_plans",
        "account_yields",
    ] {
        assert!(before.contains_key(table), "{table}");
    }
    let made = api.call("grao:people.create", &[json!("Ana")]).unwrap();
    assert_eq!(made["ok"], true, "{made}");
    let after = digests();
    assert_eq!(changed_tables(&before, &after), vec!["people".to_string()]);
    create_account(&api, "Carteira");
    let spent = api
        .call(
            "grao:transactions.create",
            &[json!({ "kind": "despesa", "status": "pago", "date": "2026-12-01", "amountCents": 100,
                "accountId": 1, "categoryId": 1, "personId": made["value"]["id"] })],
        )
        .unwrap();
    assert_eq!(spent["ok"], true, "{spent}");
    let last = digests();
    assert_eq!(
        changed_tables(&after, &last),
        vec![
            "accounts".to_string(),
            "transaction_people".to_string(),
            "transactions".to_string()
        ]
    );
    assert!(channels::remote_allowed("grao:people.summary"));
    assert!(read_only("grao:people.summary"));
    assert!(!read_only("grao:people.create"));
}

#[test]
fn tabelas_mudadas_contam_as_que_entram_e_saem() {
    let a: BTreeMap<String, String> = [("x".into(), "1".into()), ("y".into(), "2".into())].into();
    let b: BTreeMap<String, String> = [("y".into(), "3".into()), ("z".into(), "4".into())].into();
    assert_eq!(changed_tables(&a, &b), vec!["x", "y", "z"]);
    assert!(changed_tables(&a, &a).is_empty());
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

// ---- Registro de 30 dias ----

#[test]
fn registro_esquece_o_que_passou_de_30_dias() {
    let mut journal = Journal::starting(T0);
    journal.record(T0 + 10, &["accounts".into()]);
    journal.record(T0 + 20 * DAY, &["transactions".into()]);
    journal.record(T0 + 31 * DAY, &["cards".into()]);
    let tables: Vec<&str> = journal.entries.iter().map(|(_, t)| t.as_str()).collect();
    assert_eq!(tables, ["transactions", "cards"]);
    assert_eq!(journal.since, T0 + 31 * DAY - WINDOW_SECS);
}

#[test]
fn celular_que_volta_sabe_o_que_mudou() {
    let mut journal = Journal::starting(T0);
    journal.record(T0 + 100, &["accounts".into()]);
    journal.record(T0 + 200, &["transactions".into(), "accounts".into()]);
    let now = T0 + 300;
    assert_eq!(
        journal.changed_since(Some(T0 + 150), now),
        Catchup::Tables(vec!["accounts".into(), "transactions".into()])
    );
    assert_eq!(journal.changed_since(Some(T0 + 250), now), Catchup::Nothing);
    // Antes do começo do registro, fora da janela, no futuro ou sem instante: relê tudo.
    assert_eq!(
        journal.changed_since(Some(T0 - 1), now),
        Catchup::Everything
    );
    assert_eq!(journal.changed_since(None, now), Catchup::Everything);
    assert_eq!(
        journal.changed_since(Some(now + 5), now),
        Catchup::Everything
    );
    let late = T0 + 40 * DAY;
    assert_eq!(
        journal.changed_since(Some(T0 + 150), late),
        Catchup::Everything
    );
}

#[test]
fn registro_volta_igual_do_arquivo() {
    let dir = Temp::new("registro");
    let mut journal = Journal::starting(T0);
    journal.record(T0 + 1, &["accounts".into()]);
    journal.digests.insert("accounts".into(), "abc".into());
    journal.save(&dir.0).unwrap();
    assert_eq!(Journal::load(&dir.0, T0 + 5), journal);
    std::fs::write(dir.0.join(journal::FILE), "estragado").unwrap();
    assert_eq!(Journal::load(&dir.0, T0 + 5), Journal::starting(T0 + 5));
}

// ---- Hub ----

#[test]
fn hub_anota_avisa_e_responde_o_hello() {
    let dir = Temp::new("hub");
    let api = api(&dir);
    let (now, clock) = clock_at(T0);
    let hub = Hub::new(dir.0.clone(), clock);
    hub.resume(&api);
    let digest0 = hub.digest(&api).unwrap();
    let mut notices = hub.subscribe();

    // Um celular atualizado não relê nada.
    let welcome = hub.welcome(&api, Some(T0), Some(&digest0));
    assert_eq!(welcome["tables"], json!([]));

    now.store(T0 + 60, Ordering::SeqCst);
    create_account(&api, "Carteira");
    let changed = hub.check(&api).unwrap();
    assert_eq!(changed.tables, vec!["accounts".to_string()]);
    assert_eq!(changed.ts, T0 + 60);
    let notice: Value = serde_json::from_str(&notices.try_recv().unwrap()).unwrap();
    assert_eq!(notice["type"], "changed");
    assert_eq!(notice["tables"], json!(["accounts"]));
    assert!(hub.check(&api).is_none(), "sem gravação nova, nada muda");

    // O celular que ficou em T0 relê só as contas; um sem instante relê tudo.
    let welcome = hub.welcome(&api, Some(T0), Some(&digest0));
    assert_eq!(welcome["tables"], json!(["accounts"]));
    assert_eq!(welcome["digest"], json!(changed.digest));
    assert_eq!(hub.welcome(&api, None, None)["tables"], Value::Null);

    // O registro fica no arquivo.
    let saved = Journal::load(&dir.0, T0 + 60);
    assert!(saved.entries.contains(&(T0 + 60, "accounts".to_string())));
}

#[test]
fn erros_de_token_seguidos_bloqueiam_o_endereco() {
    let dir = Temp::new("bloqueio");
    let (_, clock) = clock_at(T0);
    let hub = Hub::new(dir.0.clone(), clock);
    let ip: IpAddr = "192.168.0.9".parse().unwrap();
    for _ in 0..hub::MAX_FAILURES - 1 {
        hub.failed(ip);
    }
    assert!(!hub.blocked(ip));
    hub.failed(ip);
    assert!(hub.blocked(ip));
    assert!(!hub.blocked("192.168.0.10".parse().unwrap()));
    hub.succeeded(ip);
    assert!(!hub.blocked(ip));
}

// ---- Página ----

#[test]
fn a_pagina_da_rede_tem_a_marca_e_libera_o_websocket() {
    let html = r#"<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' ipc: http://ipc.localhost" />"#;
    let lan = lan_index(html, "192.168.0.7:47800");
    assert!(lan.contains(r#"<meta name="grao-lan" content="1" />"#));
    assert!(lan.contains("connect-src 'self' ws://192.168.0.7:47800"));
    assert!(!lan.contains("ipc.localhost"));
    // A CSP do index.html de verdade tem o trecho que o servidor troca.
    let real = include_str!("../../../../src/renderer/index.html");
    assert!(real.contains("connect-src 'self' ipc: http://ipc.localhost"));
}

// ---- Servidor, de ponta a ponta (só no 127.0.0.1) ----

struct FakeAssets;

impl Assets for FakeAssets {
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        (path == "index.html")
            .then(|| (b"<head><title>g</title>".to_vec(), "text/html".to_string()))
    }
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn next_json(socket: &mut Socket) -> Value {
    loop {
        let message = tokio::time::timeout(std::time::Duration::from_secs(10), socket.next())
            .await
            .expect("resposta a tempo")
            .expect("conexão aberta")
            .expect("mensagem");
        if let WsMessage::Text(text) = message {
            return serde_json::from_str(text.as_str()).unwrap();
        }
    }
}

async fn send(socket: &mut Socket, value: Value) {
    socket
        .send(WsMessage::Text(value.to_string().into()))
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn servidor_pareia_atende_recusa_e_avisa() {
    let dir = Temp::new("servidor");
    let api = api(&dir);
    let (_, clock) = clock_at(T0);
    let hub = Arc::new(Hub::new(dir.0.clone(), clock));
    hub.resume(&api);
    let token = "b".repeat(64);
    let remote_changes = Arc::new(AtomicUsize::new(0));
    let seen = remote_changes.clone();
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let ctx = Ctx {
        api: api.clone(),
        hub: hub.clone(),
        assets: Arc::new(FakeAssets),
        token: Arc::new(RwLock::new(token.clone())),
        on_remote_change: Arc::new(move |_| {
            seen.fetch_add(1, Ordering::SeqCst);
        }),
        shutdown,
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(server::serve(listener, ctx));
    let url = format!("ws://127.0.0.1:{port}/ws");

    // Token errado: recusado.
    let (mut wrong, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    send(
        &mut wrong,
        json!({ "type": "hello", "token": "c".repeat(64) }),
    )
    .await;
    assert_eq!(next_json(&mut wrong).await["type"], "refused");

    // Token certo: entra, lista, não faz backup, grava e recebe o aviso.
    let (mut phone, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
    send(
        &mut phone,
        json!({ "type": "hello", "token": token, "lastTs": null, "digest": null }),
    )
    .await;
    let welcome = next_json(&mut phone).await;
    assert_eq!(welcome["type"], "welcome");
    assert_eq!(welcome["tables"], Value::Null, "sem instante, relê tudo");
    assert_eq!(hub.clients().len(), 1);

    send(
        &mut phone,
        json!({ "type": "call", "id": 1, "channel": "grao:accounts.list", "args": [] }),
    )
    .await;
    let reply = next_json(&mut phone).await;
    assert_eq!(reply["id"], 1);
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["value"], json!([]));

    send(
        &mut phone,
        json!({ "type": "call", "id": 2, "channel": "grao:backup.export", "args": [] }),
    )
    .await;
    let reply = next_json(&mut phone).await;
    assert_eq!(reply["ok"], false);
    assert_eq!(reply["error"], "Disponível só no computador.");

    send(
        &mut phone,
        json!({ "type": "call", "id": 3, "channel": "grao:accounts.create",
                "args": [{ "name": "Carteira", "type": "corrente", "initialBalanceCents": 0 }] }),
    )
    .await;
    let mut got_reply = false;
    let mut got_notice = false;
    while !(got_reply && got_notice) {
        let message = next_json(&mut phone).await;
        match message["type"].as_str() {
            Some("reply") => {
                assert_eq!(message["id"], 3);
                assert_eq!(message["value"]["ok"], true);
                got_reply = true;
            }
            Some("changed") => {
                assert_eq!(message["tables"], json!(["accounts"]));
                got_notice = true;
            }
            other => panic!("mensagem inesperada: {other:?}"),
        }
    }
    assert_eq!(remote_changes.load(Ordering::SeqCst), 1, "o PC foi avisado");

    // O digest conferido bate com o do servidor.
    send(&mut phone, json!({ "type": "check" })).await;
    let digest = next_json(&mut phone).await;
    assert_eq!(digest["type"], "digest");
    assert_eq!(digest["digest"], json!(hub.digest(&api)));

    // Desligar fecha a conexão.
    stop.send(true).unwrap();
    let closed = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            match phone.next().await {
                None | Some(Err(_)) | Some(Ok(WsMessage::Close(_))) => break,
                _ => {}
            }
        }
    })
    .await;
    assert!(closed.is_ok(), "a conexão fecha ao desligar");
    tokio::time::timeout(std::time::Duration::from_secs(10), server)
        .await
        .expect("o servidor para")
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn servidor_entrega_a_pagina_com_a_marca() {
    let dir = Temp::new("pagina");
    let api = api(&dir);
    let (_, clock) = clock_at(T0);
    let (_stop, shutdown) = tokio::sync::watch::channel(false);
    let ctx = Ctx {
        api,
        hub: Arc::new(Hub::new(dir.0.clone(), clock)),
        assets: Arc::new(FakeAssets),
        token: Arc::new(RwLock::new("d".repeat(64))),
        on_remote_change: Arc::new(|_| {}),
        shutdown,
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(server::serve(listener, ctx));
    let get = |path: &'static str| async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let request =
            format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    };
    let page = get("/").await;
    assert!(page.starts_with("HTTP/1.1 200"), "{page}");
    assert!(page.contains("grao-lan"));
    assert!(get("/nada.js").await.starts_with("HTTP/1.1 404"));
}
