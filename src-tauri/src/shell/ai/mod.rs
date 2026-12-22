//! O acesso de uma IA (Claude Code, Claude Desktop e outros) aos dados, pelo protocolo MCP. Desligado por padrão, e só
//! para consultar até a pessoa liberar as alterações em Configurações › IA.
//!
//! - As ferramentas e as proteções das gravações moram em `grao_data::ai`; aqui só o caminho até elas.
//! - O servidor (`server`) escuta só no próprio computador (127.0.0.1), com uma chave.
//! - A ponte (`bridge`): `grao.exe --mcp` fala o protocolo pela entrada e saída padrão, que é o que a maioria dos
//!   clientes sabe abrir, e repassa ao servidor. Com o Grão fechado, ela o abre só no ícone.
//! - O log nunca recebe argumento nem resposta de ferramenta.

pub mod bridge;
mod config;
mod mcp;
mod server;

use std::net::{Ipv4Addr, TcpListener};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::Duration;

use grao_data::ai::{Assistant, Reply};
use grao_data::ipc::envelope::GENERIC;
use grao_data::ipc::Api;
use serde_json::{json, Value};
use tokio::sync::watch;

use config::Config;

/// Os canais da casca (só a janela do PC chama).
pub const STATUS: &str = "grao:ai.status";
pub const SET_ENABLED: &str = "grao:ai.setEnabled";
pub const SET_WRITE: &str = "grao:ai.setWrite";
pub const ROTATE_KEY: &str = "grao:ai.rotateKey";
pub const CHANNELS: [&str; 4] = [STATUS, SET_ENABLED, SET_WRITE, ROTATE_KEY];

/// De quanto em quanto tempo o último acesso vai para o arquivo.
const ACCESS_EVERY: u64 = 60;

/// Chamado quando uma ferramenta pode ter mudado os dados.
pub type OnChange = Arc<dyn Fn() + Send + Sync>;
type Unix = Arc<dyn Fn() -> u64 + Send + Sync>;

/// O que o servidor usa a cada pedido.
struct Core {
    dir: PathBuf,
    api: Arc<Api>,
    assistant: Assistant,
    on_change: OnChange,
    unix: Unix,
    config: Mutex<Config>,
}

impl Core {
    fn config(&self) -> MutexGuard<'_, Config> {
        self.config.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Muda a configuração e grava; se não gravar, nada muda.
    fn change(&self, f: impl FnOnce(&mut Config)) -> Result<(), String> {
        let mut config = self.config();
        let mut next = config.clone();
        f(&mut next);
        if let Err(error) = next.save(&self.dir) {
            grao_data::report!("ia: não deu para gravar a configuração: {error}");
            return Err(GENERIC.to_string());
        }
        *config = next;
        Ok(())
    }

    fn touch(&self) {
        let now = (self.unix)();
        let last = self.config().last_access;
        if last.is_none_or(|at| now < at || now - at >= ACCESS_EVERY) {
            let _ = self.change(|c| c.last_access = Some(now));
        } else {
            self.config().last_access = Some(now);
        }
    }

    /// Executa uma ferramenta. Bloqueia (banco): nunca no laço do servidor.
    fn call(&self, name: &str, args: Value) -> Reply {
        self.touch();
        let write = self.config().write;
        let reply = self.assistant.call(&self.api, write, name, args);
        if reply.changed {
            (self.on_change)();
        }
        reply
    }
}

struct Running {
    port: u16,
    stop: watch::Sender<bool>,
    /// Avisa quando a porta foi solta.
    done: mpsc::Receiver<()>,
}

pub struct Ai {
    core: Arc<Core>,
    /// O executável que a pessoa põe no cliente da IA.
    exe: PathBuf,
    running: Mutex<Option<Running>>,
    error: Mutex<Option<String>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Ai {
    pub fn new(
        dir: PathBuf,
        api: Arc<Api>,
        exe: PathBuf,
        on_change: OnChange,
        unix: impl Fn() -> u64 + Send + Sync + 'static,
    ) -> Ai {
        let unix: Unix = Arc::new(unix);
        let clock = unix.clone();
        Ai {
            core: Arc::new(Core {
                config: Mutex::new(Config::load(&dir)),
                dir,
                api,
                assistant: Assistant::new(move || clock()),
                on_change,
                unix,
            }),
            exe,
            running: Mutex::new(None),
            error: Mutex::new(None),
        }
    }

    /// Na abertura do app: liga se estava ligado.
    pub fn start_if_enabled(&self) {
        let enabled = self.core.config().enabled;
        if enabled {
            self.start();
        }
    }

    fn start(&self) {
        let mut running = lock(&self.running);
        if running.is_some() {
            return;
        }
        let wanted = self.core.config().port;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, wanted))
            .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))
            .and_then(|l| l.set_nonblocking(true).map(|()| l))
            .and_then(|l| l.local_addr().map(|a| (l, a.port())));
        let (listener, port) = match listener {
            Ok(found) => found,
            Err(error) => {
                grao_data::report!("ia: não deu para escutar: {error}");
                *lock(&self.error) =
                    Some("Não deu para abrir a porta do acesso da IA.".to_string());
                return;
            }
        };
        // A ponte acha a porta pelo arquivo: sem gravar a nova, ela não chegaria aqui.
        if port != wanted && self.core.change(|c| c.port = port).is_err() {
            *lock(&self.error) = Some("Não deu para abrir a porta do acesso da IA.".to_string());
            return;
        }
        let (stop, shutdown) = watch::channel(false);
        let (finished, done) = mpsc::channel();
        let core = self.core.clone();
        tauri::async_runtime::spawn(async move {
            server::serve(listener, core, shutdown).await;
            let _ = finished.send(());
        });
        *lock(&self.error) = None;
        *running = Some(Running { port, stop, done });
        grao_data::report!("ia: acesso ligado na porta {port}");
    }

    /// `wait`: espera a porta ficar livre (ligar de novo em seguida usa a mesma).
    fn stop(&self, wait: bool) {
        let Some(running) = lock(&self.running).take() else {
            return;
        };
        let _ = running.stop.send(true);
        if wait {
            let _ = running.done.recv_timeout(Duration::from_secs(2));
        }
        grao_data::report!("ia: acesso desligado");
    }

    /// Ao sair do app.
    pub fn shutdown(&self) {
        self.stop(false);
    }

    /// O estado para a aba IA.
    fn status(&self) -> Value {
        let config = self.core.config().clone();
        let port = lock(&self.running).as_ref().map(|r| r.port);
        json!({
            "enabled": config.enabled,
            "write": config.write,
            "running": port.is_some(),
            "url": server::url(port.unwrap_or(config.port)),
            "key": config.key,
            "command": self.exe.to_string_lossy(),
            "opensApp": cfg!(windows),
            "lastAccess": config.last_access,
            "error": lock(&self.error).clone(),
        })
    }

    /// Os canais da aba IA. `None`: o canal não é deste módulo.
    pub fn serve(&self, channel: &str, args: &[Value]) -> Option<Result<Value, String>> {
        let flag = || match args.first() {
            Some(Value::Bool(on)) => Ok(*on),
            _ => Err("Dados inválidos: ligado.".to_string()),
        };
        let done = match channel {
            STATUS => Ok(()),
            SET_ENABLED => flag().and_then(|on| {
                self.core.change(|c| c.enabled = on)?;
                if on {
                    self.start();
                } else {
                    self.stop(true);
                }
                Ok(())
            }),
            SET_WRITE => flag().and_then(|on| self.core.change(|c| c.write = on)),
            // Conferida a cada pedido: a antiga deixa de valer na hora.
            ROTATE_KEY => self.core.change(|c| c.key = crate::shell::lan::new_token()),
            _ => return None,
        };
        Some(done.map(|()| self.status()))
    }
}

/// O executável para o cliente da IA. No AppImage, o arquivo dele (o de dentro some quando o app fecha).
pub fn own_exe() -> PathBuf {
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE") {
        return PathBuf::from(image);
    }
    std::env::current_exe().unwrap_or_default()
}

#[cfg(test)]
mod tests;
