//! O servidor do acesso da IA, só em 127.0.0.1: `/mcp` (o protocolo, para clientes que falam HTTP) e `/ponte` (uma
//! chamada por pedido, para `grao.exe --mcp`). Todo pedido traz a chave.

use std::future::Future;
use std::net::TcpListener;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Router;
use grao_data::ai::Reply;
use grao_data::ipc::envelope::GENERIC;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use serde_json::Value;
use tokio::sync::watch;

use super::mcp::{Backend, Handler};
use super::Core;
use crate::shell::lan::same_secret;

pub const BRIDGE_PATH: &str = "/ponte";
/// Toda resposta traz esta marca: a ponte sabe que quem respondeu é o Grão, e não outro programa na mesma porta.
pub const MARK: HeaderName = HeaderName::from_static("x-grao");

pub fn url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

/// O nome é deste computador, com ou sem porta.
fn loopback(authority: &str) -> bool {
    authority
        .parse::<axum::http::uri::Authority>()
        .is_ok_and(|a| matches!(a.host(), "127.0.0.1" | "localhost" | "[::1]"))
}

/// Uma página aberta no navegador não entra: nem pela origem dela, nem por um nome dela que aponte para cá.
fn from_here(headers: &HeaderMap) -> bool {
    let text = |name| headers.get(name).map(|v: &HeaderValue| v.to_str().ok());
    let host = matches!(text(header::HOST), Some(Some(h)) if loopback(h));
    let origin = match text(header::ORIGIN) {
        None => true,
        Some(origin) => origin
            .and_then(|o| o.parse::<Uri>().ok())
            .and_then(|u| u.authority().map(|a| loopback(a.as_str())))
            .unwrap_or(false),
    };
    host && origin
}

async fn guard(State(core): State<Arc<Core>>, request: Request, next: Next) -> Response {
    let mut response = if !from_here(request.headers()) {
        StatusCode::FORBIDDEN.into_response()
    } else {
        let (enabled, key) = {
            let config = core.config();
            (config.enabled, config.key.clone())
        };
        let given = request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .unwrap_or_default();
        if !enabled {
            // Desligado, uma conexão que ficou aberta não serve mais nada.
            StatusCode::FORBIDDEN.into_response()
        } else if !same_secret(given, &key) {
            StatusCode::UNAUTHORIZED.into_response()
        } else {
            next.run(request).await
        }
    };
    response
        .headers_mut()
        .insert(MARK, HeaderValue::from_static("1"));
    response
}

/// As ferramentas dentro do próprio app.
struct Local(Arc<Core>);

impl Backend for Local {
    fn may_write(&self) -> bool {
        self.0.config().write
    }

    fn call(&self, name: String, args: Value) -> impl Future<Output = Reply> + Send {
        run(self.0.clone(), name, args)
    }
}

async fn run(core: Arc<Core>, name: String, args: Value) -> Reply {
    tokio::task::spawn_blocking(move || core.call(&name, args))
        .await
        .unwrap_or_else(|_| {
            grao_data::report!("ia: falha inesperada");
            Reply::error(GENERIC)
        })
}

/// `{ name, arguments }` → a resposta da ferramenta.
async fn bridge(State(core): State<Arc<Core>>, body: Bytes) -> Response {
    let Ok(mut call) = serde_json::from_slice::<Value>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Some(name) = call["name"].as_str().map(str::to_string) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let reply = run(core, name, call["arguments"].take()).await;
    (
        [(header::CONTENT_TYPE, "application/json")],
        serde_json::to_string(&reply).unwrap_or_default(),
    )
        .into_response()
}

fn router(core: Arc<Core>) -> Router {
    let backend = Arc::new(Local(core.clone()));
    // Sem sessão: cada pedido se basta, e reiniciar o Grão não derruba o cliente.
    let mcp = StreamableHttpService::new(
        move || Ok(Handler::new(backend.clone(), false)),
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_legacy_session_mode(false)
            .with_json_response(true),
    );
    Router::new()
        .route(BRIDGE_PATH, post(bridge))
        .route_service("/mcp", mcp)
        .layer(middleware::from_fn_with_state(core.clone(), guard))
        .with_state(core)
}

pub async fn serve(listener: TcpListener, core: Arc<Core>, mut stop: watch::Receiver<bool>) {
    let listener = match tokio::net::TcpListener::from_std(listener) {
        Ok(listener) => listener,
        Err(error) => {
            grao_data::report!("ia: não deu para escutar: {error}");
            return;
        }
    };
    let app = router(core);
    // Desligar solta a porta na hora; uma chamada em andamento termina na conexão dela.
    tokio::select! {
        served = async { axum::serve(listener, app).await } => {
            if let Err(error) = served {
                grao_data::report!("ia: o servidor parou: {error}");
            }
        }
        _ = stop.wait_for(|stop| *stop) => {}
    }
}
