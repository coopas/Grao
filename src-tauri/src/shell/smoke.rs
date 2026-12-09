//! A fumaça (só em depuração): roda `smoke/smoke.js` na página, numa janela que nunca aparece, e grava o resultado
//! em `GRAO_SMOKE`. Variáveis:
//!   GRAO_SMOKE         arquivo de resultado (.json); sem ela, o app abre normal
//!   GRAO_SMOKE_OUT     pasta para arquivos exportados (os "diálogos" da fumaça respondem caminhos dali)
//!   GRAO_USER_DATA     pasta de dados (o perfil do WebView vai para `<pasta>/webview`)
//!   GRAO_SMOKE_WINDOW  hidden (padrão) | offscreen
//! Códigos de saída: 0 verde, 1 o roteiro, a conferência ou a abertura falhou, 2 tempo esgotado, 3 variáveis erradas
//! (ou uma pasta que não é descartável).
//!
//! A fumaça só roda numa pasta descartável criada para ela ([`throwaway`]): as três variáveis dentro da mesma pasta
//! `grao-smoke-*` da pasta temporária do sistema, com as pastas de dados e de saída vazias. Senão sai antes de abrir
//! qualquer coisa: nunca a pasta de dados de verdade.
//!
//! O vigia do tempo começa antes de o app existir e não depende do laço de eventos: se o `app.exit` não encerrar o
//! processo, um `process::exit` encerra.
//!
//! No fim, antes de gravar o resultado, o Rust confere por conta própria o que o roteiro diz que fez ([`verify`]).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use grao_data::backup::files::open_read_only;
use grao_data::backup::inspect::inspect_backup;
use grao_data::clock::{Clock, SystemClock};
use grao_data::db::dump::dump;
use grao_data::ipc::{Api, BackupUi, SaveKind};
use grao_data::shared::backup::{BackupInfo, InspectResult};
use grao_data::shared::dates::{add_days, add_months};
use serde_json::{json, Value};
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use super::dialogs::reload_later;
use super::window::{Presentation, MAIN};
use super::Shell;

const SCRIPT: &str = include_str!("../../smoke/smoke.js");
const TIMEOUT: Duration = Duration::from_secs(120);
/// Depois de pedir a saída, quanto esperar o laço de eventos antes de encerrar à força.
const HARD_EXIT_AFTER: Duration = Duration::from_secs(15);
/// O começo do nome da pasta descartável que `scripts/smoke.mjs` cria (`mkdtemp`).
const ROOT_PREFIX: &str = "grao-smoke-";

pub struct Config {
    result: PathBuf,
    user_data: PathBuf,
    out_dir: PathBuf,
    presentation: Presentation,
}

impl Config {
    pub fn presentation(&self) -> Presentation {
        self.presentation
    }

    /// A pasta de dados descartável (a casca abre o banco só se a pasta resolvida for esta).
    pub fn user_data(&self) -> &Path {
        &self.user_data
    }

    pub fn out_dir(&self) -> &Path {
        &self.out_dir
    }
}

/// Lê as variáveis. Sem `GRAO_SMOKE`, `None`. Com ela e o resto errado, grava a falha e sai (código 3) antes de
/// criar qualquer janela ou abrir qualquer banco.
pub fn from_env() -> Option<Config> {
    let result = PathBuf::from(std::env::var_os("GRAO_SMOKE")?);
    let temp = std::env::temp_dir();
    // Nem a falha se grava num arquivo de resultado fora da pasta descartável.
    if let Err(why) = result_path_ok(&result, &temp) {
        eprintln!("fumaça: GRAO_SMOKE recusado: {why}");
        std::process::exit(3);
    }
    // A pasta de dados a casca lê com `data_dir::override_from_env` (texto UTF-8 não vazio); aqui a mesma leitura:
    // uma pasta que a casca não aceitaria faria a fumaça rodar na pasta de dados de verdade.
    let user_data = std::env::var("GRAO_USER_DATA")
        .ok()
        .filter(|v| !v.is_empty());
    let out_dir = std::env::var_os("GRAO_SMOKE_OUT").filter(|v| !v.is_empty());
    let (Some(user_data), Some(out_dir)) = (user_data, out_dir) else {
        fail_before_window(&result, "faltam GRAO_USER_DATA e GRAO_SMOKE_OUT", 3);
    };
    let (user_data, out_dir) = (PathBuf::from(user_data), PathBuf::from(out_dir));
    if let Err(why) = throwaway(&result, &user_data, &out_dir, &temp) {
        fail_before_window(&result, &format!("pasta da fumaça recusada: {why}"), 3);
    }
    let presentation = match std::env::var("GRAO_SMOKE_WINDOW").as_deref() {
        Err(_) | Ok("hidden") => Presentation::Hidden,
        Ok("offscreen") => Presentation::Offscreen,
        Ok(other) => {
            fail_before_window(&result, &format!("GRAO_SMOKE_WINDOW inválido: {other}"), 3)
        }
    };
    Some(Config {
        result,
        user_data,
        out_dir,
        presentation,
    })
}

/// O nome da pasta é o de uma pasta da fumaça e ela fica dentro da pasta temporária do sistema (sem ser ela).
fn smoke_root_ok(root: &Path, temp: &Path) -> Result<(), String> {
    let named = root
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with(ROOT_PREFIX));
    if !named {
        return Err(format!("{} não é uma pasta {ROOT_PREFIX}*", root.display()));
    }
    let canonical =
        |p: &Path| fs::canonicalize(p).map_err(|e| format!("{} não se resolve: {e}", p.display()));
    let (root_c, temp_c) = (canonical(root)?, canonical(temp)?);
    if root_c == temp_c || !root_c.starts_with(&temp_c) {
        return Err(format!(
            "{} não fica dentro da pasta temporária {}",
            root.display(),
            temp.display()
        ));
    }
    Ok(())
}

/// O arquivo de resultado: caminho absoluto, `.json` ainda inexistente, numa pasta da fumaça na pasta temporária.
fn result_path_ok(result: &Path, temp: &Path) -> Result<(), String> {
    if !result.is_absolute() || result.extension().and_then(|e| e.to_str()) != Some("json") {
        return Err(format!(
            "{} não é um caminho absoluto de .json",
            result.display()
        ));
    }
    if result.exists() {
        return Err(format!("{} já existe", result.display()));
    }
    let root = result
        .parent()
        .ok_or_else(|| format!("{} sem pasta", result.display()))?;
    smoke_root_ok(root, temp)
}

/// A pasta é descartável: as três variáveis são caminhos absolutos na mesma pasta `grao-smoke-*`, dentro da pasta
/// temporária `temp`; as pastas de dados e de saída existem e estão vazias (uma pasta com dados, a de verdade
/// inclusive, é recusada); o arquivo de resultado ainda não existe.
pub fn throwaway(
    result: &Path,
    user_data: &Path,
    out_dir: &Path,
    temp: &Path,
) -> Result<(), String> {
    for (name, path) in [
        ("GRAO_SMOKE", result),
        ("GRAO_USER_DATA", user_data),
        ("GRAO_SMOKE_OUT", out_dir),
    ] {
        if !path.is_absolute() {
            return Err(format!(
                "{name} não é um caminho absoluto: {}",
                path.display()
            ));
        }
    }
    let root = user_data
        .parent()
        .ok_or_else(|| format!("GRAO_USER_DATA sem pasta: {}", user_data.display()))?;
    if out_dir.parent() != Some(root) || result.parent() != Some(root) {
        return Err(format!(
            "GRAO_USER_DATA, GRAO_SMOKE_OUT e GRAO_SMOKE não estão todos em {}",
            root.display()
        ));
    }
    result_path_ok(result, temp)?;
    for (name, dir) in [("GRAO_USER_DATA", user_data), ("GRAO_SMOKE_OUT", out_dir)] {
        let mut entries = fs::read_dir(dir).map_err(|e| format!("{name}: {e}"))?;
        if entries.next().is_some() {
            return Err(format!("{name} não está vazia: {}", dir.display()));
        }
    }
    Ok(())
}

/// A pasta de dados que a casca resolveu é a descartável conferida ([`throwaway`]) e não é a de verdade
/// (`<config_dir>/grao`, a mesma do 0.2). Senão a abertura para antes do banco.
pub fn resolved_data_ok(data: &Path, smoke_dir: &Path, config_dir: &Path) -> Result<(), String> {
    let real = super::data_dir::data_dir(config_dir, None, false);
    // Só comparação de caminho: a pasta de verdade nem é consultada no disco (a descartável já foi resolvida e
    // conferida dentro da pasta temporária por `throwaway`).
    if data == real {
        return Err(format!(
            "a pasta de dados resolvida ({}) é a de verdade",
            data.display()
        ));
    }
    if data != smoke_dir {
        return Err(format!(
            "a pasta de dados resolvida ({}) não é a descartável",
            data.display()
        ));
    }
    Ok(())
}

/// Grava a falha e sai, sem janela nem caixa de mensagem (a fumaça nunca mostra nada).
pub fn fail_before_window(result: &Path, error: &str, code: i32) -> ! {
    write_result(result, &json!({ "ok": false, "error": error }));
    std::process::exit(code);
}

fn write_result(path: &Path, result: &Value) {
    let text = serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string());
    if let Err(error) = fs::write(path, text) {
        eprintln!("fumaça: não deu para gravar {}: {error}", path.display());
    }
}

/// Por onde o roteiro andou, contado pelo Rust (a carga da página e o `eval`) e pelo próprio roteiro (`smoke_step`):
/// vai em todo resultado, para um tempo esgotado dizer onde parou (o estado do roteiro vive na página).
#[derive(Default)]
struct Progress {
    /// Cada carga de página terminada: o número e se o `eval` do roteiro foi aceito.
    injected: Vec<Value>,
    /// As cargas em que o roteiro começou a rodar de fato (o primeiro aviso dele).
    ran: Vec<u64>,
    last_started: Option<String>,
    completed: Vec<String>,
    failed: Option<Value>,
    done_received: bool,
    /// "" (não começou), "começou" ou "terminou".
    verify: &'static str,
}

impl Progress {
    fn to_json(&self) -> Value {
        json!({
            "cargas": self.injected,
            "roteiroRodouNasCargas": self.ran,
            "ultimoPassoComecado": self.last_started,
            "passosFeitos": self.completed,
            "falha": self.failed,
            "smokeDoneRecebido": self.done_received,
            "conferencia": if self.verify.is_empty() { "não começou" } else { self.verify },
        })
    }
}

/// Estado da fumaça no app (só existe com ela ligada).
pub struct Smoke {
    config: Config,
    loads: AtomicU32,
    finished: AtomicBool,
    progress: Mutex<Progress>,
    /// O app, quando ele existir (o vigia começa antes).
    app: OnceLock<AppHandle>,
}

impl Smoke {
    pub fn new(config: Config) -> Arc<Self> {
        Arc::new(Self {
            config,
            loads: AtomicU32::new(0),
            finished: AtomicBool::new(false),
            progress: Mutex::new(Progress::default()),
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

    fn progress(&self) -> MutexGuard<'_, Progress> {
        self.progress.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// O modo de janela pedido (`GRAO_SMOKE_WINDOW`): configuração, não observação.
    fn window_mode(&self) -> &'static str {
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
            fields.insert("windowMode".into(), json!(self.window_mode()));
            fields.insert("loads".into(), json!(self.loads.load(Ordering::SeqCst)));
            fields.insert("progress".into(), self.progress().to_json());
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
            .permission("allow-smoke-done")
            .permission("allow-smoke-step"),
    )
}

/// O roteiro conta por onde anda: `{ kind: "script", stage }` quando começa a rodar numa carga, `{ kind: "start" |
/// "ok", name }` em cada passo e `{ kind: "fail", name, error }`. Só registra (para o diagnóstico de um tempo
/// esgotado); quem decide o resultado é `smoke_done`. A exceção é `{ kind: "fail", final: true }`: o envio do
/// `smoke_done` foi recusado, então ele nunca chega; a fumaça acaba na hora com código 1, sem esperar o vigia.
#[tauri::command]
pub fn smoke_step(smoke: State<'_, Arc<Smoke>>, event: Value) {
    let last = final_failure(&event);
    record_step(&mut smoke.progress(), event);
    if let Some(error) = last {
        smoke.finish(json!({ "ok": false, "error": error }), 1);
    }
}

/// O erro de um aviso `fail` marcado `final` (o roteiro não tem mais como chamar `smoke_done`).
fn final_failure(event: &Value) -> Option<String> {
    (event["kind"] == "fail" && event["final"] == true).then(|| {
        format!(
            "{}: {}",
            event["name"].as_str().unwrap_or("?"),
            event["error"].as_str().unwrap_or("?")
        )
    })
}

fn record_step(p: &mut Progress, event: Value) {
    let name = event["name"].as_str().map(str::to_string);
    match event["kind"].as_str() {
        Some("script") => p.ran.push(event["stage"].as_u64().unwrap_or(0)),
        Some("start") => p.last_started = name,
        Some("ok") => p.completed.extend(name),
        Some("fail") => p.failed = Some(event),
        _ => eprintln!("fumaça: aviso do roteiro desconhecido: {event}"),
    }
}

/// O fim do roteiro. Com `result.ok` verdadeiro, o Rust confere o banco e os arquivos ([`verify`]) e acrescenta o
/// passo `smoke_done` (com o que conferiu, ou o erro); sai com 0 só se tudo passou, senão com 1.
///
/// `async` e no pool bloqueante: a conferência espera o `Mutex` do banco e lê arquivos, nunca no fio principal.
#[tauri::command]
pub async fn smoke_done(app: AppHandle, result: Value) -> Result<(), String> {
    let smoke = app.state::<Arc<Smoke>>().inner().clone();
    smoke.progress().done_received = true;
    let worker = tauri::async_runtime::spawn_blocking(move || {
        let mut result = result;
        if result.get("ok") == Some(&Value::Bool(true)) {
            smoke.progress().verify = "começou";
            let today = SystemClock.today();
            let checked = match app.try_state::<Shell>() {
                Some(shell) => verify(&result, &shell.api, smoke.config().out_dir(), &today)
                    .and_then(|seen| forget_day_copy(&shell.api, &today).map(|()| seen)),
                None => Err("a casca não montou".to_string()),
            };
            smoke.progress().verify = "terminou";
            record_check(&mut result, checked);
        }
        let code = if result.get("ok") == Some(&Value::Bool(true)) {
            0
        } else {
            1
        };
        smoke.finish(result, code);
    });
    worker.await.map_err(|e| e.to_string())
}

/// Acrescenta o passo `smoke_done` ao resultado: o que a conferência viu, ou o erro (e então `ok: false`).
fn record_check(result: &mut Value, checked: Result<Value, String>) {
    let step = match checked {
        Ok(detail) => json!({ "name": "smoke_done", "ok": true, "detail": detail }),
        Err(error) => {
            result["ok"] = json!(false);
            result["error"] = json!(format!("smoke_done: {error}"));
            json!({ "name": "smoke_done", "ok": false, "error": error })
        }
    };
    if let Some(steps) = result.get_mut("steps").and_then(Value::as_array_mut) {
        steps.push(step);
    } else {
        result["ok"] = json!(false);
        result["steps"] = json!([step]);
    }
}

/// A cada carga de página, injeta o roteiro com o número da carga.
pub fn on_page_load(smoke: &Arc<Smoke>) -> impl Fn(&WebviewWindow) + Send + Sync + 'static {
    let smoke = smoke.clone();
    move |window| {
        let stage = smoke.loads.fetch_add(1, Ordering::SeqCst) + 1;
        let script = format!("window.__GRAO_SMOKE_STAGE__ = {stage};\n{SCRIPT}");
        let evaluated = window.eval(script);
        smoke.progress().injected.push(json!({
            "carga": stage,
            "eval": evaluated.as_ref().map_or_else(|e| e.to_string(), |()| "ok".to_string()),
        }));
        if let Err(error) = evaluated {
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

// --- A conferência do fim -----------------------------------------------------------------------------------

/// Quantos lançamentos o backup tem: as 3 parcelas, a cobrança da conta fixa e o pagamento da fatura (o lançado pela
/// tela vem depois da importação).
const BACKUP_TRANSACTIONS: i64 = 5;
/// As preferências que o formulário grava ao lançar (o último "Onde" e a última conta): as únicas que podem estar no
/// banco vivo e não no backup.
const FORM_SETTINGS: [&str; 2] = ["ultimoOnde", "ultimaConta"];
/// O lançamento feito pelo formulário da tela (passo `tela` do `smoke.js`, depois da importação).
const SCREEN_DESCRIPTION: &str = "Lançamento pela tela";
const SCREEN_CENTS: i64 = 1234;
/// O começo de toda falha que vem da virada do dia no meio da fumaça (o `scripts/smoke.mjs` roda de novo uma vez).
pub const DAY_CHANGED: &str = "a data mudou durante a fumaça: rode de novo";

/// O que o roteiro diz que criou e exportou (os ids vêm do relatório, nunca fixos).
struct Created {
    today: String,
    account: i64,
    card: i64,
    recurrence: i64,
    /// A conta fixa com prazo (3 vezes, todo mês a partir de amanhã).
    term: i64,
    /// Em ordem de parcela.
    purchases: Vec<i64>,
    charge: i64,
    payment: i64,
    removed: i64,
    /// O lançamento feito pelo formulário da tela.
    screen: i64,
    backup: PathBuf,
    csv: PathBuf,
}

fn created(report: &Value) -> Result<Created, String> {
    let c = &report["created"];
    let id = |key: &str| {
        c[key]
            .as_i64()
            .ok_or_else(|| format!("o relatório não traz created.{key}"))
    };
    let text = |v: &Value, what: &str| {
        v.as_str()
            .map(str::to_string)
            .ok_or_else(|| format!("o relatório não traz {what}"))
    };
    let purchases = c["purchaseIds"]
        .as_array()
        .map(|ids| ids.iter().filter_map(Value::as_i64).collect::<Vec<_>>())
        .filter(|ids| ids.len() == 3)
        .ok_or("o relatório não traz as 3 parcelas (created.purchaseIds)")?;
    Ok(Created {
        today: text(&report["today"], "today")?,
        account: id("accountId")?,
        card: id("cardId")?,
        recurrence: id("recurrenceId")?,
        term: id("termId")?,
        charge: id("chargeId")?,
        payment: id("paymentId")?,
        removed: id("removedId")?,
        screen: id("screenTxId")?,
        purchases,
        backup: PathBuf::from(text(&report["files"]["backup"], "files.backup")?),
        csv: PathBuf::from(text(&report["files"]["csv"], "files.csv")?),
    })
}

/// `path` é um arquivo direto da pasta de saída.
fn in_out_dir(path: &Path, out_dir: &Path, what: &str) -> Result<(), String> {
    let parent = path.parent().and_then(|p| fs::canonicalize(p).ok());
    if parent.is_none() || parent != fs::canonicalize(out_dir).ok() || !path.is_file() {
        return Err(format!(
            "{what}: {} não é um arquivo da pasta de saída {}",
            path.display(),
            out_dir.display()
        ));
    }
    Ok(())
}

/// As colunas e as linhas de uma tabela do retrato canônico.
fn table<'a>(snapshot: &'a Value, name: &str) -> Result<(Vec<&'a str>, &'a Vec<Value>), String> {
    let t = &snapshot["tables"][name];
    let columns = t["columns"]
        .as_array()
        .map(|cs| cs.iter().filter_map(Value::as_str).collect::<Vec<_>>())
        .ok_or_else(|| format!("o retrato não tem a tabela {name}"))?;
    let rows = t["rows"]
        .as_array()
        .ok_or_else(|| format!("o retrato não tem as linhas de {name}"))?;
    Ok((columns, rows))
}

/// Os valores de uma coluna, linha a linha.
fn column<'a>(snapshot: &'a Value, name: &str, col: &str) -> Result<Vec<&'a Value>, String> {
    let (columns, rows) = table(snapshot, name)?;
    let k = columns
        .iter()
        .position(|c| *c == col)
        .ok_or_else(|| format!("{name} não tem a coluna {col}"))?;
    Ok(rows.iter().map(|r| &r[k]).collect())
}

/// A tabela tem exatamente as linhas com estes ids.
fn expect_ids(snapshot: &Value, name: &str, expected: &[i64]) -> Result<(), String> {
    let mut ids: Vec<i64> = column(snapshot, name, "id")?
        .into_iter()
        .filter_map(Value::as_i64)
        .collect();
    ids.sort_unstable();
    let mut want = expected.to_vec();
    want.sort_unstable();
    if ids != want {
        return Err(format!(
            "banco vivo: {name} tem os ids {ids:?}, o roteiro criou {want:?}"
        ));
    }
    Ok(())
}

/// O valor de `col` na linha de `id`.
fn cell<'a>(snapshot: &'a Value, name: &str, id: i64, col: &str) -> Result<&'a Value, String> {
    let ids = column(snapshot, name, "id")?;
    let values = column(snapshot, name, col)?;
    ids.iter()
        .position(|v| v.as_i64() == Some(id))
        .map(|k| values[k])
        .ok_or_else(|| format!("{name} não tem a linha {id}"))
}

/// O resumo de um arquivo `.grao`/`.db` que tem de abrir como backup do Grão.
fn backup_info(path: &Path, what: &str) -> Result<BackupInfo, String> {
    match inspect_backup(path) {
        InspectResult::Ok(info) => Ok(info),
        InspectResult::Refused(reason) => {
            Err(format!("{what}: {} recusado ({reason:?})", path.display()))
        }
    }
}

/// O retrato canônico de um arquivo, aberto só para leitura.
fn file_dump(path: &Path) -> Result<Value, String> {
    let c = open_read_only(path).map_err(|e| format!("{}: {e}", path.display()))?;
    dump(&c, false).map_err(|e| format!("{}: {e}", path.display()))
}

/// Os arquivos da pasta `dir` cujo nome começa com `prefix` e termina com `suffix`.
fn files_like(dir: &Path, prefix: &str, suffix: &str) -> Result<Vec<PathBuf>, String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut found: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(prefix) && n.ends_with(suffix))
        })
        .collect();
    found.sort();
    Ok(found)
}

/// O CSV: BOM, só CRLF como fim de linha, cabeçalho + uma linha por lançamento.
fn check_csv(path: &Path, rows: usize) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| format!("csv: {}: {e}", path.display()))?;
    let text = bytes
        .strip_prefix(&[0xEF, 0xBB, 0xBF])
        .ok_or("csv: não começa com o BOM (EF BB BF)")?;
    let text = std::str::from_utf8(text).map_err(|e| format!("csv: não é UTF-8: {e}"))?;
    let lone = text.replace("\r\n", "");
    if lone.contains('\n') || lone.contains('\r') {
        return Err("csv: tem fim de linha que não é CRLF".into());
    }
    let lines = text.split("\r\n").filter(|l| !l.is_empty()).count();
    if lines != rows + 1 {
        return Err(format!(
            "csv: {lines} linhas, esperado {} (cabeçalho + {rows})",
            rows + 1
        ));
    }
    Ok(())
}

/// A conferência do fim, pelo Rust, sobre o que o roteiro relatou (`report`, o resultado do `smoke.js`):
/// - o dia não virou no meio (`today` do relatório = o do relógio);
/// - o banco vivo passa no `integrity_check` e tem exatamente as linhas que o roteiro criou (pelos ids que ele
///   relatou): 1 conta, 1 cartão, 2 contas fixas (a de todo mês e a de 3 vezes, que começa amanhã, todo mês, e
///   termina na 3ª cobrança) e 6 lançamentos (3 parcelas, a apagada de volta, a cobrança, o
///   pagamento e o lançado pelo formulário da tela, com a descrição e a conta dele) com os valores certos;
/// - o `.grao` exportado fica na pasta de saída, abre como backup do Grão (`inspect_backup`) com 5 lançamentos e
///   1 conta, e o banco vivo é igual a ele (retrato canônico) a menos do que a tela fez depois da importação (a
///   linha do lançamento da tela e as preferências [`FORM_SETTINGS`]): a importação trouxe exatamente o arquivo;
/// - o `.csv` fica na pasta de saída, com BOM, CRLF e 6 linhas (cabeçalho + 5);
/// - em `backups/`: uma cópia de antes de importar (com 4 lançamentos: a parcela apagada não estava) e a cópia
///   automática do dia (feita ao reabrir depois da importação, com os 5).
///
/// Devolve um resumo do que viu; o erro diz o que não bateu.
pub fn verify(report: &Value, api: &Api, out_dir: &Path, today: &str) -> Result<Value, String> {
    let c = created(report)?;
    if c.today != today {
        return Err(format!("{DAY_CHANGED} ({} → {today})", c.today));
    }
    in_out_dir(&c.backup, out_dir, "backup")?;
    in_out_dir(&c.csv, out_dir, "csv")?;

    let (integrity, live, backups_dir) = api.with_host(|host| {
        let db = host
            .db()
            .ok_or("banco vivo: fechado (manutenção ou recuperação)")?;
        let integrity: Vec<String> = db
            .conn()
            .prepare("PRAGMA integrity_check")
            .and_then(|mut s| s.query_map([], |r| r.get(0))?.collect())
            .map_err(|e| format!("banco vivo: integrity_check: {e}"))?;
        let live = dump(db.conn(), false).map_err(|e| format!("banco vivo: retrato: {e}"))?;
        Ok::<_, String>((integrity, live, host.backups_dir()))
    })?;
    if integrity != ["ok"] {
        return Err(format!("banco vivo: integrity_check = {integrity:?}"));
    }

    // Exatamente o que o roteiro criou.
    expect_ids(&live, "accounts", &[c.account])?;
    let name = cell(&live, "accounts", c.account, "name")?;
    let initial = cell(&live, "accounts", c.account, "initial_balance_cents")?;
    if name != "Conta da fumaça" || initial != 100000 {
        return Err(format!(
            "banco vivo: a conta {} é {name} com saldo inicial {initial}",
            c.account
        ));
    }
    expect_ids(&live, "cards", &[c.card])?;
    expect_ids(&live, "recurrences", &[c.recurrence, c.term])?;
    let start = add_days(today, 1);
    let term = [
        cell(&live, "recurrences", c.term, "start_date")?,
        cell(&live, "recurrences", c.term, "end_date")?,
        cell(&live, "recurrences", c.term, "unit")?,
        cell(&live, "recurrences", c.term, "every")?,
    ];
    let want = [
        &json!(start),
        &json!(add_months(&start, 2)),
        &json!("mes"),
        &json!(1),
    ];
    if term != want {
        return Err(format!(
            "banco vivo: a conta fixa com prazo ({}) tem início, fim, unidade e frequência {term:?}, esperado {want:?}",
            c.term
        ));
    }
    if !c.purchases.contains(&c.removed) {
        return Err(format!(
            "a parcela apagada ({}) não é uma das parcelas {:?}",
            c.removed, c.purchases
        ));
    }
    let expected = [
        (c.purchases[0], 3334),
        (c.purchases[1], 3333),
        (c.purchases[2], 3333),
        (c.charge, 9990),
        (c.payment, 3334),
        (c.screen, SCREEN_CENTS),
    ];
    let ids: Vec<i64> = expected.iter().map(|(id, _)| *id).collect();
    expect_ids(&live, "transactions", &ids)?;
    for (id, cents) in expected {
        let got = cell(&live, "transactions", id, "amount_cents")?;
        if got != cents {
            return Err(format!(
                "banco vivo: o lançamento {id} vale {got}, esperado {cents}"
            ));
        }
    }
    let description = cell(&live, "transactions", c.screen, "description")?;
    let account = cell(&live, "transactions", c.screen, "account_id")?;
    if description != SCREEN_DESCRIPTION || account != c.account {
        return Err(format!(
            "banco vivo: o lançamento da tela ({}) é {description} na conta {account}",
            c.screen
        ));
    }

    // O backup exportado: abre como backup e o banco vivo é igual a ele.
    let info = backup_info(&c.backup, "backup")?;
    if info.transactions != BACKUP_TRANSACTIONS || info.accounts != 1 {
        return Err(format!(
            "backup: {} lançamentos e {} contas, esperado {BACKUP_TRANSACTIONS} e 1",
            info.transactions, info.accounts
        ));
    }
    let exported = file_dump(&c.backup)?;
    if without_screen(&exported, c.screen) != without_screen(&live, c.screen) {
        let differs = live["tables"]
            .as_object()
            .into_iter()
            .flatten()
            .find(|(name, rows)| exported["tables"].get(name.as_str()) != Some(*rows))
            .map_or("versão ou lista de tabelas".to_string(), |(name, _)| {
                format!("tabela {name}")
            });
        return Err(format!(
            "o banco vivo não é igual ao backup importado ({differs})"
        ));
    }

    check_csv(&c.csv, BACKUP_TRANSACTIONS as usize)?;

    // As cópias guardadas: a de antes de importar (sem a parcela apagada) e a automática do dia.
    let pre = files_like(&backups_dir, "pre-importacao-", ".db")?;
    let [pre_import] = pre.as_slice() else {
        return Err(format!(
            "backups: {} cópias de antes de importar, esperado 1",
            pre.len()
        ));
    };
    let pre_info = backup_info(pre_import, "cópia de antes de importar")?;
    if pre_info.transactions != BACKUP_TRANSACTIONS - 1 {
        return Err(format!(
            "cópia de antes de importar: {} lançamentos, esperado {}",
            pre_info.transactions,
            BACKUP_TRANSACTIONS - 1
        ));
    }
    let autos = files_like(&backups_dir, "auto-", ".db")?;
    let auto = backups_dir.join(format!("auto-{today}.db"));
    if autos != [auto.clone()] {
        return Err(format!(
            "backups: cópias automáticas {autos:?}, esperado só {}",
            auto.display()
        ));
    }
    let auto_info = backup_info(&auto, "cópia automática do dia")?;
    if auto_info.transactions != BACKUP_TRANSACTIONS {
        return Err(format!(
            "cópia automática do dia: {} lançamentos, esperado {BACKUP_TRANSACTIONS}",
            auto_info.transactions
        ));
    }

    let name_of = |p: &Path| {
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    Ok(json!({
        "integrity": "ok",
        "transactions": ids,
        "backup": { "file": name_of(&c.backup), "transactions": info.transactions, "accounts": info.accounts, "igualAoBancoVivo": true },
        "csv": { "file": name_of(&c.csv), "linhas": BACKUP_TRANSACTIONS + 1 },
        "copias": [name_of(pre_import), name_of(&auto)],
    }))
}

/// O retrato sem o que a tela fez depois da importação: a linha `screen` de `transactions` e as preferências
/// [`FORM_SETTINGS`] (o formulário as grava sem esperar, então podem ou não ter chegado ao banco).
fn without_screen(snapshot: &Value, screen: i64) -> Value {
    let mut out = snapshot.clone();
    let mut drop_rows = |name: &str, col: &str, keep: &dyn Fn(&Value) -> bool| {
        let t = &mut out["tables"][name];
        let Some(k) = t["columns"]
            .as_array()
            .and_then(|cs| cs.iter().position(|c| c == col))
        else {
            return;
        };
        if let Some(rows) = t["rows"].as_array_mut() {
            rows.retain(|r| keep(&r[k]));
        }
    };
    drop_rows("transactions", "id", &|id| id != screen);
    drop_rows("settings", "key", &|key| {
        !FORM_SETTINGS.iter().any(|k| key == *k)
    });
    out
}

/// Apaga a cópia automática do dia (já conferida por [`verify`]), para a saída do app ter de fazê-la de novo: o
/// `scripts/smoke.mjs` confere depois que ela voltou (prova de que a saída roda a cópia e fecha o banco). Só na
/// pasta descartável.
pub fn forget_day_copy(api: &Api, today: &str) -> Result<(), String> {
    let path = api.with_host(|host| host.backups_dir().join(format!("auto-{today}.db")));
    fs::remove_file(&path)
        .map_err(|e| format!("apagar {} para a saída refazer: {e}", path.display()))
}

#[cfg(test)]
mod tests;
