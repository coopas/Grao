//! O servidor local para o celular: com ele ligado (Configurações › Celular), o PC serve a própria interface na
//! rede local e o celular abre no navegador, lendo e gravando direto no banco do PC por WebSocket. Nada sai da rede
//! local: sem VPS, sem servidor de terceiros. Desligado por padrão.
//!
//! - Pareamento: um token aleatório no QR (`config`), conferido na primeira mensagem do WebSocket.
//! - Quem conecta: só endereços da rede local (`net`).
//! - O que passa: só os canais de dados (`channels`).
//! - Coerência: o digest SHA-256 de cada tabela (`digest`) é conferido depois de cada gravação, de qualquer lado; o
//!   registro de 30 dias (`journal`) diz a um celular que volta o que mudou desde a última vez.

mod channels;
mod config;
mod digest;
mod hub;
mod journal;
mod net;
mod server;

use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use grao_data::ipc::Api;
use serde_json::{json, Value};
use tokio::sync::watch;

pub use channels::read_only;
pub use hub::{system_unix, Changed, UnixClock};
pub use server::{Assets, OnRemoteChange};

pub use config::{new_token, valid_token, write_atomic};
use config::{Config, DEFAULT_PORT};
use hub::Hub;
pub use net::same_secret;

/// Os canais da casca que controlam o servidor (só a janela do PC chama).
pub const STATUS: &str = "grao:lan.status";
pub const SET_ENABLED: &str = "grao:lan.setEnabled";
pub const ROTATE_TOKEN: &str = "grao:lan.rotateToken";
pub const CHANNELS: [&str; 3] = [STATUS, SET_ENABLED, ROTATE_TOKEN];

struct Running {
    port: u16,
    stop: watch::Sender<bool>,
}

pub struct Lan {
    dir: PathBuf,
    api: Arc<Api>,
    hub: Arc<Hub>,
    assets: Arc<dyn Assets>,
    on_remote_change: OnRemoteChange,
    config: Mutex<Config>,
    token: Arc<RwLock<String>>,
    running: Mutex<Option<Running>>,
    /// A falha da última tentativa de ligar (a porta, o firewall…), para a tela contar.
    error: Mutex<Option<String>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Lan {
    pub fn new(
        dir: PathBuf,
        api: Arc<Api>,
        assets: Arc<dyn Assets>,
        on_remote_change: OnRemoteChange,
        clock: UnixClock,
    ) -> Arc<Lan> {
        let config = Config::load(&dir);
        let token = Arc::new(RwLock::new(config.token.clone()));
        Arc::new(Lan {
            hub: Arc::new(Hub::new(dir.clone(), clock)),
            dir,
            api,
            assets,
            on_remote_change,
            config: Mutex::new(config),
            token,
            running: Mutex::new(None),
            error: Mutex::new(None),
        })
    }

    /// Na abertura do app: liga se estava ligado.
    pub fn start_if_enabled(&self) {
        if lock(&self.config).enabled {
            self.start();
        }
    }

    fn save_config(&self, config: &Config) {
        if let Err(error) = config.save(&self.dir) {
            grao_data::report!("lan: não deu para gravar a configuração: {error}");
        }
    }

    /// Escuta em todas as interfaces na porta salva (ou numa livre) e começa a servir. Precisa do runtime do Tauri.
    fn start(&self) {
        if lock(&self.running).is_some() {
            return;
        }
        let wanted = lock(&self.config).port;
        let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, wanted))
            .or_else(|_| TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)));
        let listener = match listener.and_then(|l| l.set_nonblocking(true).map(|()| l)) {
            Ok(listener) => listener,
            Err(error) => {
                grao_data::report!("lan: não deu para escutar: {error}");
                *lock(&self.error) = Some("Não deu para abrir a porta da rede local.".to_string());
                return;
            }
        };
        let port = listener.local_addr().map_or(wanted, |a| a.port());
        self.spawn(listener, port);
    }

    fn spawn(&self, listener: TcpListener, port: u16) {
        let (stop, shutdown) = watch::channel(false);
        let ctx = server::Ctx {
            api: self.api.clone(),
            hub: self.hub.clone(),
            assets: self.assets.clone(),
            token: self.token.clone(),
            on_remote_change: self.on_remote_change.clone(),
            shutdown,
        };
        let hub = self.hub.clone();
        let api = self.api.clone();
        tauri::async_runtime::spawn(async move {
            // A conferência inicial dos digests lê o banco inteiro: fora do laço de eventos.
            let _ = tokio::task::spawn_blocking(move || hub.resume(&api)).await;
            match tokio::net::TcpListener::from_std(listener) {
                Ok(listener) => server::serve(listener, ctx).await,
                Err(error) => grao_data::report!("lan: não deu para escutar: {error}"),
            }
        });
        *lock(&self.error) = None;
        *lock(&self.running) = Some(Running { port, stop });
        grao_data::report!("lan: servidor ligado na porta {port}");
    }

    fn stop(&self) {
        if let Some(running) = lock(&self.running).take() {
            let _ = running.stop.send(true);
            grao_data::report!("lan: servidor desligado");
        }
    }

    /// Liga ou desliga (e guarda a escolha para a próxima abertura).
    pub fn set_enabled(&self, enabled: bool) {
        let config = {
            let mut config = lock(&self.config);
            config.enabled = enabled;
            config.clone()
        };
        self.save_config(&config);
        if enabled {
            self.start();
        } else {
            self.stop();
        }
    }

    /// Um token novo: o QR antigo deixa de valer e todos os celulares são desconectados.
    pub fn rotate_token(&self) {
        let token = config::new_token();
        let config = {
            let mut config = lock(&self.config);
            config.token = token.clone();
            config.clone()
        };
        self.save_config(&config);
        if let Ok(mut current) = self.token.write() {
            *current = token;
        }
        if lock(&self.running).is_some() {
            self.stop();
            self.start();
        }
    }

    /// Depois de algo que o PC gravou (ou da virada do dia): confere os digests e avisa os celulares.
    pub fn after_local_write(&self) {
        if lock(&self.running).is_some() {
            self.hub.check(&self.api);
        }
    }

    /// Virou o dia: avisa os celulares (a tela deles muda de dia junto).
    pub fn day_changed(&self, date: &str) {
        if lock(&self.running).is_some() {
            self.hub
                .broadcast(json!({ "type": "day-changed", "date": date }).to_string());
        }
    }

    /// O estado para a aba Celular: ligado, o endereço, o QR, os celulares conectados e o último erro.
    pub fn status(&self) -> Value {
        let config = lock(&self.config).clone();
        let port = lock(&self.running).as_ref().map(|r| r.port);
        let ip = net::local_ipv4();
        let url = match (port, ip) {
            (Some(port), Some(ip)) => Some(net::pairing_url(ip, port, &config.token)),
            _ => None,
        };
        let qr = url.as_deref().and_then(qr_svg);
        let clients: Vec<Value> = self
            .hub
            .clients()
            .into_iter()
            .map(|c| json!({ "ip": c.ip.to_string(), "since": c.since }))
            .collect();
        json!({
            "enabled": config.enabled,
            "running": port.is_some(),
            "port": port.unwrap_or(config.port),
            "address": match (port, ip) {
                (Some(port), Some(ip)) => Some(SocketAddr::from((ip, port)).to_string()),
                _ => None,
            },
            "url": url,
            "qrSvg": qr,
            "clients": clients,
            "error": lock(&self.error).clone(),
            "defaultPort": DEFAULT_PORT,
        })
    }

    /// Os canais da aba Celular. `None`: o canal não é deste módulo.
    pub fn serve(&self, channel: &str, args: &[Value]) -> Option<Result<Value, String>> {
        Some(match channel {
            STATUS => Ok(self.status()),
            SET_ENABLED => match args.first() {
                Some(Value::Bool(enabled)) => {
                    self.set_enabled(*enabled);
                    Ok(self.status())
                }
                _ => Err("Dados inválidos: ligado.".to_string()),
            },
            ROTATE_TOKEN => {
                self.rotate_token();
                Ok(self.status())
            }
            _ => return None,
        })
    }

    /// Desliga ao sair do app.
    pub fn shutdown(&self) {
        self.stop();
    }
}

/// O QR do endereço, em SVG (preto no branco, com margem: lê em qualquer tema).
pub fn qr_svg(url: &str) -> Option<String> {
    use qrcode::render::svg;
    let code = qrcode::QrCode::new(url.as_bytes()).ok()?;
    Some(
        code.render::<svg::Color<'_>>()
            .min_dimensions(220, 220)
            .dark_color(svg::Color("#000000"))
            .light_color(svg::Color("#ffffff"))
            .build(),
    )
}

#[cfg(test)]
mod tests;
