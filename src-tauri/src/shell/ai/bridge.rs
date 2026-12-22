//! `grao.exe --mcp`: o que o cliente da IA abre. Fala MCP pela entrada e saída padrão e repassa cada ferramenta ao
//! Grão aberto, pelo servidor local. Não abre janela, banco, log nem trava de instância única.
//!
//! Conectar e listar as ferramentas não precisa do app. A primeira chamada com o Grão fechado o abre só no ícone (no
//! Windows). Com o acesso desligado em Configurações › IA, nada é aberto.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use grao_data::ai::Reply;
use rmcp::ServiceExt;
use serde_json::{json, Value};

use super::config::Config;
use super::mcp::{Backend, Handler};
use super::server::{BRIDGE_PATH, MARK};
use crate::shell::data_dir;

/// O argumento da ponte. Sem os traços também vale: o PowerShell engole um `--` solto antes de um argumento assim.
const FLAGS: [&str; 2] = ["--mcp", "mcp"];
/// Quanto esperar o Grão abrir.
const OPEN_WAIT: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(250);
/// Quanto esperar a resposta de uma ferramenta.
const CALL_TIMEOUT: Duration = Duration::from_secs(120);

const OFF: &str = "O acesso da IA está desligado. A pessoa liga no Grão, em Configurações › IA.";
const CLOSED: &str =
    "O Grão está fechado e não deu para abri-lo. Peça à pessoa para abrir o Grão e tente de novo.";
const SILENT: &str = "O Grão não respondeu a tempo. A operação pode ter sido feita: confira com uma consulta antes de repetir.";

/// O processo foi aberto como ponte.
pub fn wanted(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter()
        .nth(1)
        .is_some_and(|a| FLAGS.contains(&a.as_str()))
}

/// Abre o Grão só no ícone; devolve se deu para pedir.
pub type Launcher = Box<dyn Fn() -> bool + Send + Sync>;

pub struct Remote {
    dir: PathBuf,
    launch: Launcher,
    wait: Duration,
    client: reqwest::Client,
    /// Duas chamadas ao mesmo tempo não abrem o app duas vezes.
    opening: tokio::sync::Mutex<()>,
}

/// O que uma tentativa deu.
enum Attempt {
    Answer(Box<Reply>),
    /// Ninguém escuta na porta, ou quem escuta não é o Grão.
    NotThere,
    /// A chave não vale mais.
    Refused,
}

impl Remote {
    pub fn new(dir: PathBuf, wait: Duration, launch: Launcher) -> Result<Remote, reqwest::Error> {
        crate::shell::banks::install_crypto();
        Ok(Remote {
            dir,
            launch,
            wait,
            // Sem proxy: o pedido (com a chave) nunca sai do computador.
            client: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(CALL_TIMEOUT)
                .build()?,
            opening: tokio::sync::Mutex::new(()),
        })
    }

    async fn attempt(&self, config: &Config, body: &str) -> Attempt {
        let sent = self
            .client
            .post(format!("http://127.0.0.1:{}{BRIDGE_PATH}", config.port))
            .bearer_auth(&config.key)
            .body(body.to_string())
            .send()
            .await;
        let response = match sent {
            Ok(response) => response,
            Err(e) if e.is_connect() => return Attempt::NotThere,
            // O pedido pode ter chegado: repetir poderia gravar duas vezes.
            Err(_) => return Attempt::Answer(Box::new(Reply::error(SILENT))),
        };
        if !response.headers().contains_key(MARK) {
            return Attempt::NotThere;
        }
        match response.status().as_u16() {
            200 => {}
            401 => return Attempt::Refused,
            403 => return Attempt::Answer(Box::new(Reply::error(OFF))),
            other => {
                let why = format!("O Grão recusou o pedido ({other}).");
                return Attempt::Answer(Box::new(Reply::error(why)));
            }
        }
        let reply = response
            .bytes()
            .await
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok());
        Attempt::Answer(Box::new(reply.unwrap_or_else(|| Reply::error(SILENT))))
    }

    /// Com a configuração de agora; uma chave trocada no meio do caminho é relida uma vez.
    async fn ask(&self, body: &str) -> Option<Reply> {
        for _ in 0..2 {
            let config = Config::load(&self.dir);
            if !config.enabled {
                return Some(Reply::error(OFF));
            }
            match self.attempt(&config, body).await {
                Attempt::Answer(reply) => return Some(*reply),
                Attempt::NotThere => return None,
                Attempt::Refused => {}
            }
        }
        Some(Reply::error(
            "O Grão não aceitou a chave do acesso da IA. Peça à pessoa para desligar e ligar o acesso em Configurações › IA.",
        ))
    }

    async fn relay(&self, name: String, args: Value) -> Reply {
        let body = json!({ "name": name, "arguments": args }).to_string();
        if let Some(reply) = self.ask(&body).await {
            return reply;
        }
        let _one = self.opening.lock().await;
        // Outra chamada pode ter aberto enquanto esta esperava a vez.
        if let Some(reply) = self.ask(&body).await {
            return reply;
        }
        if !(self.launch)() {
            return Reply::error(CLOSED);
        }
        let until = Instant::now() + self.wait;
        while Instant::now() < until {
            tokio::time::sleep(POLL).await;
            if let Some(reply) = self.ask(&body).await {
                return reply;
            }
        }
        Reply::error(CLOSED)
    }
}

impl Backend for Remote {
    fn may_write(&self) -> bool {
        Config::load(&self.dir).write
    }

    fn call(&self, name: String, args: Value) -> impl Future<Output = Reply> + Send {
        self.relay(name, args)
    }
}

/// A ponte inteira: até o cliente fechar a entrada. Não volta.
pub fn run() -> ! {
    std::process::exit(i32::from(!serve()))
}

fn serve() -> bool {
    let Some(config_dir) = dirs::config_dir() else {
        return false;
    };
    let dir = data_dir::data_dir(
        &config_dir,
        data_dir::override_from_env().as_deref(),
        cfg!(debug_assertions),
    );
    let exe = super::own_exe();
    let Ok(remote) = Remote::new(
        dir,
        OPEN_WAIT,
        Box::new(move || {
            // Em depuração, quem abre o app é quem desenvolve.
            !cfg!(debug_assertions) && open_app(&exe)
        }),
    ) else {
        return false;
    };
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return false;
    };
    runtime.block_on(async {
        let handler = Handler::new(Arc::new(remote), true);
        if let Ok(service) = handler.serve(rmcp::transport::stdio()).await {
            let _ = service.waiting().await;
        }
    });
    // Sair direto: a leitura da entrada padrão ainda prende um fio do tokio.
    true
}

/// Só no Windows: nos outros sistemas não há ícone, e a janela apareceria sozinha na frente da pessoa.
#[cfg(windows)]
pub fn open_app(exe: &Path) -> bool {
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

    // O Grão não pode herdar a entrada e a saída da ponte: o cliente ficaria esperando elas fecharem.
    for handle in [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ] {
        // SAFETY: só muda uma marca de um identificador deste processo; um nulo é recusado pelo sistema.
        unsafe { SetHandleInformation(handle.cast(), HANDLE_FLAG_INHERIT, 0) };
    }
    let start = |flags: u32| {
        let mut command = Command::new(exe);
        command
            .arg(crate::shell::background::FLAG)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | flags);
        // Fora da pasta em que o cliente trabalha, que ficaria presa enquanto o Grão estiver aberto.
        if let Some(folder) = exe.parent() {
            command.current_dir(folder);
        }
        command.spawn().is_ok()
    };
    // Fora do grupo de processos do cliente, que ao fechar encerraria o Grão junto; nem todo grupo deixa.
    start(CREATE_BREAKAWAY_FROM_JOB) || start(0)
}

#[cfg(not(windows))]
pub fn open_app(_: &Path) -> bool {
    false
}
