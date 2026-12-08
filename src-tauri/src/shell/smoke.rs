//! A fumaça (só em depuração): roda `smoke/smoke.js` na página, numa janela que nunca aparece, e
//! grava o resultado em `GRAO_SMOKE`. Variáveis:
//!   GRAO_SMOKE         arquivo de resultado (.json); sem ela, o app abre normal
//!   GRAO_SMOKE_OUT     pasta para arquivos exportados
//!   GRAO_USER_DATA     pasta de dados (o perfil do WebView vai para `<pasta>/webview`)
//!   GRAO_SMOKE_WINDOW  hidden (padrão) | offscreen
//! Códigos de saída: 0 verde, 1 o roteiro falhou, 2 tempo esgotado, 3 variáveis erradas.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::window::{Options, Presentation};

const SCRIPT: &str = include_str!("../../smoke/smoke.js");
const TIMEOUT: Duration = Duration::from_secs(120);

pub struct Config {
    result: PathBuf,
    user_data: PathBuf,
    presentation: Presentation,
}

impl Config {
    pub fn window_options(&self) -> Options {
        Options {
            presentation: self.presentation,
            data_directory: Some(self.user_data.join("webview")),
        }
    }
}

/// Lê as variáveis. Sem `GRAO_SMOKE`, `None`. Com ela e o resto errado, grava a falha e sai (código 3)
/// antes de criar qualquer janela.
pub fn from_env() -> Option<Config> {
    let result = PathBuf::from(std::env::var_os("GRAO_SMOKE")?);
    let user_data = std::env::var_os("GRAO_USER_DATA");
    let out_dir = std::env::var_os("GRAO_SMOKE_OUT");
    let (Some(user_data), Some(_)) = (user_data, out_dir) else {
        fail_before_window(&result, "faltam GRAO_USER_DATA e GRAO_SMOKE_OUT");
    };
    let presentation = match std::env::var("GRAO_SMOKE_WINDOW").as_deref() {
        Err(_) | Ok("hidden") => Presentation::Hidden,
        Ok("offscreen") => Presentation::Offscreen,
        Ok(other) => fail_before_window(&result, &format!("GRAO_SMOKE_WINDOW inválido: {other}")),
    };
    Some(Config {
        result,
        user_data: PathBuf::from(user_data),
        presentation,
    })
}

fn fail_before_window(result: &Path, error: &str) -> ! {
    write_result(result, &json!({ "ok": false, "error": error }));
    std::process::exit(3);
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
}

impl Smoke {
    pub fn new(config: Config) -> Self {
        Self {
            config,
            loads: AtomicU32::new(0),
            finished: AtomicBool::new(false),
        }
    }

    fn window_name(&self) -> &'static str {
        match self.config.presentation {
            Presentation::Offscreen => "offscreen",
            _ => "hidden",
        }
    }

    /// Grava o resultado e encerra o app; só a primeira chamada vale (roteiro × vigia).
    fn finish(&self, app: &AppHandle, mut result: Value, code: i32) {
        if self.finished.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Value::Object(fields) = &mut result {
            fields.insert("window".into(), json!(self.window_name()));
            fields.insert("loads".into(), json!(self.loads.load(Ordering::SeqCst)));
        }
        write_result(&self.config.result, &result);
        app.exit(code);
    }
}

/// O fim do roteiro: `result.ok` verdadeiro sai com 0, qualquer outra coisa com 1.
#[tauri::command]
pub fn smoke_done(app: AppHandle, result: Value) {
    let Some(smoke) = app.try_state::<Smoke>() else {
        return;
    };
    let code = if result.get("ok") == Some(&Value::Bool(true)) {
        0
    } else {
        1
    };
    smoke.finish(&app, result, code);
}

/// A cada carga de página, injeta o roteiro com o número da carga.
pub fn on_page_load(app: &AppHandle) -> impl Fn(&WebviewWindow) + Send + Sync + 'static {
    let app = app.clone();
    move |window| {
        let Some(smoke) = app.try_state::<Smoke>() else {
            return;
        };
        let stage = smoke.loads.fetch_add(1, Ordering::SeqCst) + 1;
        let script = format!("window.__GRAO_SMOKE_STAGE__ = {stage};\n{SCRIPT}");
        if let Err(error) = window.eval(script) {
            smoke.finish(
                &app,
                json!({ "ok": false, "error": format!("eval do roteiro: {error}") }),
                1,
            );
        }
    }
}

/// Encerra com código 2 se o roteiro não terminar em 120 s.
pub fn start_watchdog(app: &AppHandle) {
    if app.try_state::<Smoke>().is_none() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(TIMEOUT);
        if let Some(smoke) = app.try_state::<Smoke>() {
            smoke.finish(&app, json!({ "ok": false, "error": "tempo esgotado" }), 2);
        }
    });
}
