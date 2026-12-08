//! A fumaça (só em depuração): roda `smoke/smoke.js` na página, numa janela que nunca aparece, e grava o resultado
//! em `GRAO_SMOKE`. Variáveis:
//!   GRAO_SMOKE         arquivo de resultado (.json); sem ela, o app abre normal
//!   GRAO_SMOKE_OUT     pasta para arquivos exportados (os "diálogos" da fumaça respondem caminhos dali)
//!   GRAO_USER_DATA     pasta de dados (o perfil do WebView vai para `<pasta>/webview`)
//!   GRAO_SMOKE_WINDOW  hidden (padrão) | offscreen
//! Códigos de saída: 0 verde, 1 o roteiro (ou a abertura) falhou, 2 tempo esgotado, 3 variáveis erradas.
//!
//! O vigia do tempo começa antes de o app existir e não depende do laço de eventos: se o `app.exit` não encerrar o
//! processo, um `process::exit` encerra.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use grao_data::ipc::{BackupUi, SaveKind};
use serde_json::{json, Value};
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use super::dialogs::reload_later;
use super::window::{Presentation, MAIN};

const SCRIPT: &str = include_str!("../../smoke/smoke.js");
const TIMEOUT: Duration = Duration::from_secs(120);
/// Depois de pedir a saída, quanto esperar o laço de eventos antes de encerrar à força.
const HARD_EXIT_AFTER: Duration = Duration::from_secs(15);

pub struct Config {
    result: PathBuf,
    out_dir: PathBuf,
    presentation: Presentation,
}

impl Config {
    pub fn presentation(&self) -> Presentation {
        self.presentation
    }

    pub fn out_dir(&self) -> &Path {
        &self.out_dir
    }
}

/// Lê as variáveis. Sem `GRAO_SMOKE`, `None`. Com ela e o resto errado, grava a falha e sai (código 3) antes de
/// criar qualquer janela.
pub fn from_env() -> Option<Config> {
    let result = PathBuf::from(std::env::var_os("GRAO_SMOKE")?);
    // A pasta de dados a casca lê com `data_dir::override_from_env` (texto UTF-8 não vazio); aqui a mesma leitura:
    // uma pasta que a casca não aceitaria faria a fumaça rodar na pasta de dados de verdade.
    let user_data = std::env::var("GRAO_USER_DATA")
        .ok()
        .filter(|v| !v.is_empty());
    let out_dir = std::env::var_os("GRAO_SMOKE_OUT").filter(|v| !v.is_empty());
    let (Some(_), Some(out_dir)) = (user_data, out_dir) else {
        fail_before_window(&result, "faltam GRAO_USER_DATA e GRAO_SMOKE_OUT", 3);
    };
    let presentation = match std::env::var("GRAO_SMOKE_WINDOW").as_deref() {
        Err(_) | Ok("hidden") => Presentation::Hidden,
        Ok("offscreen") => Presentation::Offscreen,
        Ok(other) => {
            fail_before_window(&result, &format!("GRAO_SMOKE_WINDOW inválido: {other}"), 3)
        }
    };
    Some(Config {
        result,
        out_dir: PathBuf::from(out_dir),
        presentation,
    })
}

/// Grava a falha e sai, sem janela nem caixa de mensagem (a fumaça nunca mostra nada).
pub fn fail_before_window(result: &Path, error: &str, code: i32) -> ! {
    write_result(result, &json!({ "ok": false, "error": error }));
    std::process::exit(code);
}

fn write_result(path: &Path, result: &Value) {
    let text = serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string());
    if let Err(error) = std::fs::write(path, text) {
        eprintln!("fumaça: não deu para gravar {}: {error}", path.display());
    }
}

/// Estado da fumaça no app (só existe com ela ligada).
pub struct Smoke {
    config: Config,
    loads: AtomicU32,
    finished: AtomicBool,
    /// O app, quando ele existir (o vigia começa antes).
    app: OnceLock<AppHandle>,
}

impl Smoke {
    pub fn new(config: Config) -> Arc<Self> {
        Arc::new(Self {
            config,
            loads: AtomicU32::new(0),
            finished: AtomicBool::new(false),
            app: OnceLock::new(),
        })
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    /// O app existe: o fim pode passar pelo `app.exit` (que roda a saída: cópia do dia e fechamento do banco).
    pub fn attach(&self, app: &AppHandle) {
        let _ = self.app.set(app.clone());
    }

    fn window_name(&self) -> &'static str {
        match self.config.presentation {
            Presentation::Offscreen => "offscreen",
            _ => "hidden",
        }
    }

    /// Grava o resultado e encerra o app; só a primeira chamada vale (roteiro × vigia × abertura). Se o laço de
    /// eventos não encerrar em [`HARD_EXIT_AFTER`], encerra o processo com o mesmo código.
    pub fn finish(&self, mut result: Value, code: i32) {
        if self.finished.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Value::Object(fields) = &mut result {
            fields.insert("window".into(), json!(self.window_name()));
            fields.insert("loads".into(), json!(self.loads.load(Ordering::SeqCst)));
        }
        write_result(&self.config.result, &result);
        let spawned = std::thread::Builder::new()
            .name("fumaca-saida".into())
            .spawn(move || {
                std::thread::sleep(HARD_EXIT_AFTER);
                eprintln!("fumaça: o app não saiu sozinho; saindo à força com código {code}");
                std::process::exit(code);
            });
        match (self.app.get(), spawned) {
            (Some(app), Ok(_)) => app.exit(code),
            _ => std::process::exit(code),
        }
    }
}

/// Liga o vigia do tempo: depois de [`TIMEOUT`], código 2 e `tempo esgotado`. Começa antes de o app existir.
pub fn start_watchdog(smoke: &Arc<Smoke>) {
    let smoke = smoke.clone();
    let spawned = std::thread::Builder::new()
        .name("fumaca-vigia".into())
        .spawn(move || {
            std::thread::sleep(TIMEOUT);
            smoke.finish(json!({ "ok": false, "error": "tempo esgotado" }), 2);
        });
    if let Err(error) = spawned {
        eprintln!("fumaça: não deu para ligar o vigia: {error}");
        std::process::exit(2);
    }
}

/// Dá à janela `main` a permissão de `smoke_done`, só na fumaça (a capability do app não a tem: em release o
/// comando nem existe).
pub fn grant(app: &AppHandle) -> tauri::Result<()> {
    app.add_capability(
        CapabilityBuilder::new("smoke")
            .window(MAIN)
            .permission("allow-smoke-done"),
    )
}

/// O fim do roteiro: `result.ok` verdadeiro sai com 0, qualquer outra coisa com 1.
#[tauri::command]
pub fn smoke_done(smoke: State<'_, Arc<Smoke>>, result: Value) {
    let code = if result.get("ok") == Some(&Value::Bool(true)) {
        0
    } else {
        1
    };
    smoke.finish(result, code);
}

/// A cada carga de página, injeta o roteiro com o número da carga.
pub fn on_page_load(smoke: &Arc<Smoke>) -> impl Fn(&WebviewWindow) + Send + Sync + 'static {
    let smoke = smoke.clone();
    move |window| {
        let stage = smoke.loads.fetch_add(1, Ordering::SeqCst) + 1;
        let script = format!("window.__GRAO_SMOKE_STAGE__ = {stage};\n{SCRIPT}");
        if let Err(error) = window.eval(script) {
            smoke.finish(
                json!({ "ok": false, "error": format!("eval do roteiro: {error}") }),
                1,
            );
        }
    }
}

/// Os "diálogos" da fumaça: nunca abrem nada. Salvar responde `<GRAO_SMOKE_OUT>/<nome sugerido>`; abrir responde o
/// último backup salvo; abrir a pasta só registra; recarregar recarrega de verdade (a fumaça confere a recarga).
pub struct SmokeUi {
    app: AppHandle,
    out_dir: PathBuf,
    last_backup: Mutex<Option<PathBuf>>,
}

impl SmokeUi {
    pub fn new(app: AppHandle, out_dir: &Path) -> Self {
        Self {
            app,
            out_dir: out_dir.to_path_buf(),
            last_backup: Mutex::new(None),
        }
    }
}

impl BackupUi for SmokeUi {
    fn choose_save_path(&self, kind: SaveKind, suggested_name: &str) -> Option<PathBuf> {
        let path = self.out_dir.join(suggested_name);
        if kind == SaveKind::Backup {
            *self.last_backup.lock().unwrap_or_else(|e| e.into_inner()) = Some(path.clone());
        }
        Some(path)
    }

    fn choose_backup_file(&self) -> Option<PathBuf> {
        self.last_backup
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn open_folder(&self, path: &Path) {
        eprintln!("fumaça: abriria a pasta {}", path.display());
    }

    fn reload(&self) {
        reload_later(&self.app);
    }
}
