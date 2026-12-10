//! O servidor HTTP e WebSocket na rede local.
//!
//! - `GET /…`: a interface compilada (a mesma que o app carrega), lida do próprio executável. O `index.html` sai
//!   com a marca `grao-lan` (a ponte do celular, `src/bridge/ws.ts`, só liga com ela) e com a CSP liberando o
//!   WebSocket deste endereço.
//! - `GET /ws`: o WebSocket. A primeira mensagem tem de ser `{"type":"hello","token":…}` em até 10 s; depois,
//!   `{"type":"call","id":n,"channel":…,"args":[…]}` → `{"type":"reply","id":n,"ok":…}`, o mesmo contrato do
//!   comando do Tauri. O servidor também manda `changed` (os dados mudaram) e `day-changed` (virou o dia).
//!
//! Só endereços da rede local conectam ([`super::net::is_local`]); fora isso, 403.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, State};
use axum::http::{header, HeaderValue, Response, StatusCode, Uri};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use grao_data::ipc::Api;
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};

use super::channels::{read_only, remote_allowed};
use super::hub::Hub;
use super::net::{is_local, same_secret};

/// O tempo para a primeira mensagem (o `hello`) chegar.
const HELLO_WITHIN: Duration = Duration::from_secs(10);
/// O maior texto aceito numa mensagem do celular.
const MAX_MESSAGE: usize = 1 << 20;
/// A CSP do `index.html` dentro do app, que o servidor troca pela da rede.
const APP_CONNECT_SRC: &str = "connect-src 'self' ipc: http://ipc.localhost";

/// Os arquivos da interface (no app, os embutidos no executável pelo Tauri).
pub trait Assets: Send + Sync {
    /// Os bytes e o tipo MIME de um caminho sem a barra inicial (`index.html`, `assets/…`).
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)>;
}

/// Quem o servidor avisa quando um celular mudou os dados (no app, a janela do PC).
pub type OnRemoteChange = Arc<dyn Fn(&super::hub::Changed) + Send + Sync>;

#[derive(Clone)]
pub struct Ctx {
    pub api: Arc<Api>,
    pub hub: Arc<Hub>,
    pub assets: Arc<dyn Assets>,
    pub token: Arc<std::sync::RwLock<String>>,
    pub on_remote_change: OnRemoteChange,
    pub shutdown: watch::Receiver<bool>,
}

pub fn router(ctx: Ctx) -> Router {
    Router::new()
        .route("/ws", get(ws))
        .fallback(get(asset))
        .with_state(ctx)
}

/// Serve até `shutdown` virar `true`.
pub async fn serve(listener: tokio::net::TcpListener, ctx: Ctx) {
    let mut shutdown = ctx.shutdown.clone();
    let app = router(ctx).into_make_service_with_connect_info::<SocketAddr>();
    let stop = async move {
        while !*shutdown.borrow() {
            if shutdown.changed().await.is_err() {
                break;
            }
        }
    };
    if let Err(error) = axum::serve(listener, app)
        .with_graceful_shutdown(stop)
        .await
    {
        grao_data::report!("lan: o servidor parou com erro: {error}");
    }
}

fn forbidden() -> Response<Body> {
    (StatusCode::FORBIDDEN, "Só a rede local.").into_response()
}

/// O `index.html` para a rede: a marca do servidor local e o WebSocket liberado na CSP.
pub fn lan_index(html: &str, host: &str) -> String {
    html.replacen(
        APP_CONNECT_SRC,
        &format!("connect-src 'self' ws://{host}"),
        1,
    )
    .replacen(
        "<head>",
        "<head>\n    <meta name=\"grao-lan\" content=\"1\" />",
        1,
    )
}

async fn asset(
    State(ctx): State<Ctx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: axum::http::HeaderMap,
    uri: Uri,
) -> Response<Body> {
    if !is_local(peer.ip()) {
        return forbidden();
    }
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let Some((bytes, mime)) = ctx.assets.get(path) else {
        return (StatusCode::NOT_FOUND, "Não encontrado.").into_response();
    };
    let body = if path == "index.html" {
        let host = headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .filter(|h| {
                h.chars()
                    .all(|c| c.is_ascii_alphanumeric() || ".:-[]".contains(c))
            })
            .unwrap_or("localhost");
        lan_index(&String::from_utf8_lossy(&bytes), host).into_bytes()
    } else {
        bytes
    };
    let mut response = Response::new(Body::from(body));
    if let Ok(value) = HeaderValue::from_str(&mime) {
        response.headers_mut().insert(header::CONTENT_TYPE, value);
    }
    // A página sempre do PC (uma versão nova do app chega no celular ao recarregar).
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

async fn ws(
    State(ctx): State<Ctx>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    upgrade: WebSocketUpgrade,
) -> Response<Body> {
    let ip = peer.ip();
    if !is_local(ip) {
        return forbidden();
    }
    upgrade
        .max_message_size(MAX_MESSAGE)
        .on_upgrade(move |socket| session(ctx, ip, socket))
}

fn text(value: Value) -> Message {
    Message::Text(value.to_string().into())
}

/// Espera o `hello` e confere o token. `Some((último instante, digest))` do celular se ele entrou.
async fn hello(
    ctx: &Ctx,
    ip: IpAddr,
    socket: &mut WebSocket,
) -> Option<(Option<u64>, Option<String>)> {
    if ctx.hub.blocked(ip) {
        let _ = socket
            .send(text(json!({ "type": "refused", "reason": "blocked" })))
            .await;
        return None;
    }
    let first = tokio::time::timeout(HELLO_WITHIN, socket.recv())
        .await
        .ok()??
        .ok()?;
    let Message::Text(first) = first else {
        return None;
    };
    let hello: Value = serde_json::from_str(first.as_str()).unwrap_or(Value::Null);
    let given = hello["token"].as_str().unwrap_or("");
    let expected = ctx.token.read().map(|t| t.clone()).unwrap_or_default();
    if hello["type"] != "hello" || expected.is_empty() || !same_secret(given, &expected) {
        ctx.hub.failed(ip);
        grao_data::report!("lan: token recusado de {ip}");
        let _ = socket
            .send(text(json!({ "type": "refused", "reason": "token" })))
            .await;
        return None;
    }
    ctx.hub.succeeded(ip);
    Some((
        hello["lastTs"].as_u64(),
        hello["digest"].as_str().map(str::to_string),
    ))
}

/// Uma chamada do celular, no pool bloqueante (o `Api` trava o banco). Depois de uma que pode ter gravado, confere
/// os digests e, se mudou, avisa o PC.
async fn call(ctx: &Ctx, message: &Value) -> Value {
    let id = message["id"].clone();
    let channel = message["channel"].as_str().unwrap_or("").to_string();
    if !remote_allowed(&channel) {
        return json!({ "type": "reply", "id": id, "ok": false, "error": "Disponível só no computador." });
    }
    let args = match &message["args"] {
        Value::Array(args) => args.clone(),
        Value::Null => Vec::new(),
        _ => {
            return json!({ "type": "reply", "id": id, "ok": false, "error": grao_data::ipc::envelope::GENERIC })
        }
    };
    let api = ctx.api.clone();
    let hub = ctx.hub.clone();
    let worker_channel = channel.clone();
    let worker = tokio::task::spawn_blocking(move || {
        let answer = api.call(&worker_channel, &args);
        let changed = if read_only(&worker_channel) {
            None
        } else {
            hub.check(&api)
        };
        (answer, changed)
    });
    match worker.await {
        Ok((answer, changed)) => {
            if let Some(changed) = changed {
                (ctx.on_remote_change)(&changed);
            }
            match answer {
                Ok(value) => json!({ "type": "reply", "id": id, "ok": true, "value": value }),
                Err(error) => json!({ "type": "reply", "id": id, "ok": false, "error": error }),
            }
        }
        Err(_) => {
            grao_data::report!("lan: falha inesperada em {channel}");
            json!({ "type": "reply", "id": id, "ok": false, "error": grao_data::ipc::envelope::GENERIC })
        }
    }
}

async fn session(ctx: Ctx, ip: IpAddr, mut socket: WebSocket) {
    let Some((last, digest)) = hello(&ctx, ip, &mut socket).await else {
        let _ = socket.send(Message::Close(None)).await;
        return;
    };
    // Inscrito nos avisos antes do retrato do welcome: uma gravação no meio do caminho chega como aviso, em vez de
    // se perder entre o retrato e a inscrição.
    let mut notices = ctx.hub.subscribe();
    let welcome = {
        let api = ctx.api.clone();
        let hub = ctx.hub.clone();
        tokio::task::spawn_blocking(move || hub.welcome(&api, last, digest.as_deref())).await
    };
    let Ok(welcome) = welcome else {
        return;
    };
    // Na lista dos conectados antes de o celular receber o welcome: quem o recebe já aparece nas Configurações.
    let id = ctx.hub.join(ip);
    if socket.send(text(welcome)).await.is_err() {
        ctx.hub.leave(id);
        return;
    }
    grao_data::report!("lan: celular conectado ({ip})");

    let mut shutdown = ctx.shutdown.clone();
    let (replies, mut outbox) = mpsc::channel::<Value>(64);
    loop {
        tokio::select! {
            incoming = socket.recv() => {
                let Some(Ok(message)) = incoming else { break };
                match message {
                    Message::Text(body) => {
                        let message: Value = serde_json::from_str(body.as_str()).unwrap_or(Value::Null);
                        match message["type"].as_str() {
                            Some("call") => {
                                let ctx = ctx.clone();
                                let replies = replies.clone();
                                tokio::spawn(async move {
                                    let _ = replies.send(call(&ctx, &message).await).await;
                                });
                            }
                            Some("check") => {
                                let api = ctx.api.clone();
                                let hub = ctx.hub.clone();
                                let replies = replies.clone();
                                tokio::spawn(async move {
                                    let digest = tokio::task::spawn_blocking(move || hub.digest(&api)).await.ok().flatten();
                                    let _ = replies.send(json!({ "type": "digest", "digest": digest })).await;
                                });
                            }
                            _ => {}
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            Some(reply) = outbox.recv() => {
                if socket.send(text(reply)).await.is_err() { break }
            }
            notice = notices.recv() => {
                match notice {
                    Ok(notice) => {
                        if socket.send(Message::Text(notice.into())).await.is_err() { break }
                    }
                    // Ficou para trás: pede para reler tudo.
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let resync = json!({ "type": "changed", "ts": ctx.hub.now(), "tables": Value::Null, "digest": Value::Null });
                        if socket.send(text(resync)).await.is_err() { break }
                    }
                    Err(_) => break,
                }
            }
            _ = shutdown.changed() => {
                if *shutdown.borrow() {
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
            }
        }
    }
    ctx.hub.leave(id);
    grao_data::report!("lan: celular desconectado ({ip})");
}
