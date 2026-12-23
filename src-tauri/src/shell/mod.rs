//! A casca (porta de `src/main/index.ts` e do registro de `src/main/ipc.ts:479-494`): a pasta de dados, o comando
//! único da ponte (`src/bridge/tauri.ts`) sobre `grao_data::ipc::Api`, os diálogos, a barra de título, o vigia do
//! dia, a instância única, a atualização automática (`update`) e as caixas de erro da abertura.
//!
//! Fios e travas: o laço de eventos (fio principal) nunca espera o `Mutex` do `Api`, a não ser na saída
//! (`RunEvent::Exit`: cópia do dia e fechamento, como o `will-quit` síncrono do 0.2). `grao_call` é um comando
//! `async` que passa o trabalho para o pool de fios bloqueantes do Tauri (`spawn_blocking`); o vigia é um fio próprio
//! que o foco da janela só acorda. Nada que segura o `Mutex` espera o fio principal: os diálogos abrem sem ele e o
//! `reload` só agenda a recarga num fio à parte.

mod ai;
mod background;
mod banks;
mod data_dir;
mod dialogs;
mod lan;
mod log;
mod rates;
#[cfg(debug_assertions)]
mod smoke;
mod title_bar;
mod update;
mod watch;
mod webview_guard;
mod window;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use grao_data::clock::{Clock, SystemClock};
use grao_data::ipc::envelope::{plain_error, GENERIC};
use grao_data::ipc::guards::{theme_pref, title_bar_state, window_theme, WindowTheme};
use grao_data::ipc::has_envelope;
use grao_data::ipc::{Api, BackupUi};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Url, WebviewWindow, WindowEvent};

use title_bar::TitleBarState;
use window::{is_app_url, Presentation, MAIN};

/// A recusa de quem não é a janela do app (`registerIpc`).
pub const NOT_TRUSTED: &str = "Origem não autorizada.";
/// Os canais que são da casca, não do `Api`.
const TITLE_BAR: &str = "grao:window.titleBar";
const LOG_REPORT: &str = "grao:log.report";
/// Todos os canais da casca (a ponte e os testes conferem contra esta lista).
#[cfg_attr(not(test), allow(dead_code))]
pub const SHELL_CHANNELS: [&str; 22] = [
    TITLE_BAR,
    LOG_REPORT,
    lan::STATUS,
    lan::SET_ENABLED,
    lan::ROTATE_TOKEN,
    update::STATUS,
    update::CHECK,
    update::INSTALL,
    update::SET_AUTO,
    update::OPEN_PAGE,
    banks::DOWNLOAD,
    banks::REMOVE,
    background::STATUS,
    background::SET_KEEP,
    background::SET_AUTOSTART,
    background::HIDE,
    background::QUIT,
    ai::STATUS,
    ai::SET_ENABLED,
    ai::SET_WRITE,
    ai::ROTATE_KEY,
    rates::REFRESH,
];
/// O aviso para a janela do PC de que um celular ou a IA mudou os dados (a tela relê).
const DATA_CHANGED: &str = "grao:data-changed";
/// O tamanho máximo de um relato da página no log (o resto é cortado).
const LOG_REPORT_MAX: usize = 2000;

/// O relato de erro da página, como vai para o log: só uma linha (quebras viram ` | `), sem caracteres de controle,
/// cortado em [`LOG_REPORT_MAX`] caracteres. Qualquer valor que não seja texto vira `?`.
pub fn log_line(value: Option<&Value>) -> String {
    let text = value.and_then(Value::as_str).unwrap_or("?");
    let mut line: String = text
        .replace("\r\n", "\n")
        .split('\n')
        .collect::<Vec<_>>()
        .join(" | ")
        .chars()
        .filter(|c| !c.is_control())
        .take(LOG_REPORT_MAX)
        .collect();
    if text.chars().count() > LOG_REPORT_MAX {
        line.push('…');
    }
    line
}

/// O estado da casca que o comando e a saída usam.
struct Shell {
    api: Arc<Api>,
    watch: Arc<watch::Watch>,
    lan: Arc<lan::Lan>,
    update: Arc<update::Updater>,
    background: Arc<background::Background>,
    ai: Arc<ai::Ai>,
    rates: Arc<rates::Rates>,
    /// A pasta de dados (os logos dos bancos ficam em `bancos/`).
    data: PathBuf,
    dev_url: Option<String>,
    /// A janela estava minimizada no último `Resized` (para repintar o WebView quando ela volta).
    minimized: AtomicBool,
    /// A saída já rodou (pela instalação de uma atualização, antes do `RunEvent::Exit`).
    closed: ExitOnce,
}

impl Shell {
    /// A saída do app, uma vez só: desliga os servidores locais, faz a cópia do dia e fecha o banco. Roda no
    /// `RunEvent::Exit` e, antes, quando uma atualização vai ser instalada (no Windows o atualizador encerra o
    /// processo sem passar pelo `Exit`).
    fn close(&self) {
        self.closed.run(|| {
            self.rates.stop();
            self.ai.shutdown();
            self.lan.shutdown();
            on_exit(&self.watch, &self.api);
        });
    }
}

/// Algo que roda uma vez só, mesmo chamado de dois lugares (a instalação e o `Exit` que vem depois do reinício).
#[derive(Default)]
struct ExitOnce(AtomicBool);

impl ExitOnce {
    /// Roda `f` se ainda não rodou; devolve se rodou agora.
    fn run(&self, f: impl FnOnce()) -> bool {
        if self.0.swap(true, Ordering::SeqCst) {
            return false;
        }
        f();
        true
    }
}

/// A resposta para o que não chegou a rodar por uma falha inesperada (argumentos que não dá para ler, um pânico
/// fora do `Api`): a mesma de uma falha inesperada no canal. Envelope com a frase genérica nos canais com envelope,
/// rejeição com a frase genérica nos outros. Texto do serde ou do Rust nunca chega à tela.
fn unexpected(channel: &str) -> Result<Value, String> {
    if has_envelope(channel) {
        Ok(json!({ "ok": false, "error": GENERIC }))
    } else {
        Err(GENERIC.to_string())
    }
}

/// Quem chamou: o rótulo da janela e a URL da página nela.
///
/// Quadros (iframes): `url` é a da página de cima (`WebviewWindow::url`), não a do quadro que chamou; esta
/// conferência não vê quadros. Quem barra um quadro de outra origem é o Tauri, antes do comando: o ACL resolve a
/// origem pela URL da própria requisição (`Webview::on_message` usa `request.url`, o cabeçalho `Origin` do `fetch` do
/// IPC: tauri-2.13.0 `src/webview/mod.rs` 2159-2202 e `src/ipc/protocol.rs` 487-495), e a capacidade `main` só vale
/// para `local: true`; um quadro de outra origem é `Origin::Remote` e não tem `grao_call`. Antes disso, a CSP
/// (`default-src 'self'`, sem `frame-src`) não carrega quadro de outra origem, e a navegação para fora é bloqueada.
/// Atenção: no Windows os scripts de inicialização do Tauri (`__TAURI_INTERNALS__` e o `invoke`) entram também nos
/// quadros, apesar do `for_main_frame_only: true` (tauri-2.13.0 `src/manager/webview.rs` 164-200; wry-0.58.2
/// `src/lib.rs` 1030: "Windows: scripts are always added to subframes"). Nada disso tem teste sem um WebView de
/// verdade.
struct Caller<'a> {
    label: &'a str,
    url: Option<&'a Url>,
}

/// Quem chamou é a janela do app, na página do app.
fn trusted(caller: &Caller<'_>, dev_url: Option<&str>) -> bool {
    caller.label == MAIN && caller.url.is_some_and(|url| is_app_url(url, dev_url))
}

/// O comando, sem o Tauri: confere quem chamou, lê os argumentos (o texto JSON da lista que a ponte mandou) e
/// despacha. `grao:window.titleBar` é atendido aqui (guarda → `title_bar` → `null`); o resto vai para o `Api`.
fn serve(
    caller: &Caller<'_>,
    dev_url: Option<&str>,
    channel: &str,
    args_json: &str,
    api: &Api,
    title_bar: impl FnOnce(TitleBarState, WindowTheme),
) -> Result<Value, String> {
    if !trusted(caller, dev_url) {
        grao_data::report!("ipc: chamada recusada em {channel} (origem não autorizada)");
        return Err(NOT_TRUSTED.to_string());
    }
    let args = match serde_json::from_str::<Vec<Value>>(args_json) {
        Ok(args) => args,
        Err(error) => {
            grao_data::report!("ipc: argumentos ilegíveis em {channel}: {error}");
            return unexpected(channel);
        }
    };
    if channel == LOG_REPORT {
        grao_data::report!("página: {}", log_line(args.first()));
        return Ok(Value::Null);
    }
    if channel == TITLE_BAR {
        let state = title_bar_state(args.first()).map_err(|e| plain_error(&e))?;
        let theme = window_theme(args.get(1)).map_err(|e| plain_error(&e))?;
        title_bar(state, theme);
        return Ok(Value::Null);
    }
    api.call(channel, &args)
}

/// O comando único da ponte: `channel` é o canal (`grao:accounts.list`…, a lista em `src/bridge/channels.json`),
/// `args` o texto JSON da lista de argumentos posicionais sem os `undefined` do fim (a ponte o monta com `JSON.stringify`, para um argumento que o
/// serde não lê — número fora do `f64`, aninhamento fundo demais, metade de um par substituto — chegar aqui e virar
/// a resposta genérica, em vez de a desserialização do Tauri rejeitar com o texto em inglês do serde).
///
/// `async`: roda fora do fio principal; o trabalho (que pode esperar o `Mutex` do `Api` durante uma troca do
/// arquivo, ou um diálogo aberto) vai para o pool bloqueante.
#[tauri::command]
async fn grao_call(
    window: WebviewWindow,
    shell: State<'_, Shell>,
    channel: String,
    args: String,
) -> Result<Value, String> {
    let api = shell.api.clone();
    let lan = shell.lan.clone();
    let updater = shell.update.clone();
    let data = shell.data.clone();
    let background = shell.background.clone();
    let ai = shell.ai.clone();
    let rates = shell.rates.clone();
    let dev_url = shell.dev_url.clone();
    let worker_channel = channel.clone();
    let worker = tauri::async_runtime::spawn_blocking(move || {
        let url = window.url().ok();
        let caller = Caller {
            label: window.label(),
            url: url.as_ref(),
        };
        if lan::CHANNELS.contains(&worker_channel.as_str()) {
            if !trusted(&caller, dev_url.as_deref()) {
                return Err(NOT_TRUSTED.to_string());
            }
            let args = serde_json::from_str::<Vec<Value>>(&args).unwrap_or_default();
            return lan
                .serve(&worker_channel, &args)
                .unwrap_or_else(|| unexpected(&worker_channel));
        }
        if ai::CHANNELS.contains(&worker_channel.as_str()) {
            if !trusted(&caller, dev_url.as_deref()) {
                return Err(NOT_TRUSTED.to_string());
            }
            let args = serde_json::from_str::<Vec<Value>>(&args).unwrap_or_default();
            return ai
                .serve(&worker_channel, &args)
                .unwrap_or_else(|| unexpected(&worker_channel));
        }
        if worker_channel == rates::REFRESH {
            if !trusted(&caller, dev_url.as_deref()) {
                return Err(NOT_TRUSTED.to_string());
            }
            return Ok(rates.refresh(true));
        }
        if banks::CHANNELS.contains(&worker_channel.as_str()) {
            if !trusted(&caller, dev_url.as_deref()) {
                return Err(NOT_TRUSTED.to_string());
            }
            let args = serde_json::from_str::<Vec<Value>>(&args).unwrap_or_default();
            return banks::serve(&data, &worker_channel, &args)
                .unwrap_or_else(|| unexpected(&worker_channel));
        }
        if background::CHANNELS.contains(&worker_channel.as_str()) {
            if !trusted(&caller, dev_url.as_deref()) {
                return Err(NOT_TRUSTED.to_string());
            }
            let args = serde_json::from_str::<Vec<Value>>(&args).unwrap_or_default();
            let Some((answer, effect)) = background.serve(&worker_channel, &args) else {
                return unexpected(&worker_channel);
            };
            match effect {
                background::Effect::None => {}
                background::Effect::Hide => hide(&window),
                background::Effect::Quit => window.app_handle().exit(0),
            }
            return answer;
        }
        if update::CHANNELS.contains(&worker_channel.as_str()) {
            if !trusted(&caller, dev_url.as_deref()) {
                return Err(NOT_TRUSTED.to_string());
            }
            let args = serde_json::from_str::<Vec<Value>>(&args).unwrap_or_default();
            let app = window.app_handle().clone();
            let close = || {
                if let Some(shell) = app.try_state::<Shell>() {
                    shell.background.show_next_open();
                    shell.close();
                }
            };
            return update::serve(&app, &updater, &worker_channel, &args, close)
                .unwrap_or_else(|| unexpected(&worker_channel));
        }
        let answer = serve(
            &caller,
            dev_url.as_deref(),
            &worker_channel,
            &args,
            &api,
            // No fio da janela: o DWM repinta a moldura enquanto o WebView2 anima o modal, e mexer na moldura de
            // outro fio pode deixar a superfície do WebView sem pintar.
            |state, theme| {
                let target = window.clone();
                if let Err(error) =
                    window.run_on_main_thread(move || title_bar::apply(&target, state, theme))
                {
                    grao_data::report!("janela: não deu para pintar a barra: {error}");
                }
            },
        );
        // Algo que pode ter gravado: com o servidor local ligado, os celulares ficam sabendo.
        if answer.is_ok() && !lan::read_only(&worker_channel) {
            lan.after_local_write();
        }
        answer
    });
    match worker.await {
        Ok(answer) => answer,
        Err(error) => {
            grao_data::report!("ipc: falha inesperada em {channel}: {error}");
            unexpected(&channel)
        }
    }
}

/// Traz a janela do app para a frente (a segunda instância, o `second-instance` do 0.2).
fn bring_to_front(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        // Escondida, a superfície do WebView2 pode ter se perdido (como ao minimizar).
        webview_guard::repaint(&window);
    }
}

/// Fecha para o ícone: a janela some (também da barra de tarefas) e a página continua carregada.
fn hide(window: &WebviewWindow) {
    if let Err(error) = window.hide() {
        grao_data::report!("segundo plano: não deu para esconder a janela: {error}");
    }
}

/// Cria o ícone perto do relógio. Sem ele, fechar encerra o app.
#[cfg(windows)]
fn create_tray(app: &AppHandle, background: &background::Background) {
    match background::tray::create(app, bring_to_front) {
        Ok(()) => background.tray_ready(),
        Err(error) => grao_data::report!("segundo plano: não deu para criar o ícone: {error}"),
    }
}

/// Como a abertura falha: a caixa nativa (ou, na fumaça, o arquivo de resultado) e a saída com código 1.
#[derive(Clone)]
struct Failure {
    #[cfg(debug_assertions)]
    smoke_result: Option<Arc<smoke::Smoke>>,
}

impl Failure {
    fn fail(&self, title: &str, text: &str) -> ! {
        #[cfg(debug_assertions)]
        if let Some(smoke) = &self.smoke_result {
            smoke.finish(
                json!({ "ok": false, "error": format!("{title}: {text}") }),
                1,
            );
            // `finish` encerra o processo (ou o laço de eventos, que não roda mais nada daqui).
            std::process::exit(1);
        }
        dialogs::error_box(title, text);
        std::process::exit(1);
    }

    fn unexpected(&self, detail: &str) -> ! {
        grao_data::report!("abertura: {detail}");
        self.fail(dialogs::UNEXPECTED_TITLE, dialogs::UNEXPECTED_TEXT)
    }
}

/// A montagem dentro do `setup`: pasta, banco, vigia, janela. Erro = a caixa de "falha inesperada".
fn open(
    app: &AppHandle,
    user_data: Option<&str>,
    presentation: Presentation,
    #[cfg(debug_assertions)] smoke: Option<&Arc<smoke::Smoke>>,
) -> Result<(), String> {
    let config_dir = app.path().config_dir().map_err(|e| e.to_string())?;
    let data = data_dir::data_dir(&config_dir, user_data, cfg!(debug_assertions));
    // A fumaça só abre o banco na pasta descartável que ela conferiu (`smoke::throwaway`).
    #[cfg(debug_assertions)]
    if let Some(smoke) = smoke {
        smoke::resolved_data_ok(&data, smoke.config().user_data(), &config_dir)
            .map_err(|why| format!("fumaça: {why}"))?;
    }
    // O arquivo de diagnóstico na pasta dos dados (depois da conferência da fumaça, que exige a pasta vazia).
    log::install(&data);

    #[cfg(debug_assertions)]
    let ui: Arc<dyn BackupUi> = match smoke {
        Some(smoke) => Arc::new(smoke::SmokeUi::new(app.clone(), smoke.config().out_dir())),
        None => Arc::new(dialogs::NativeUi::new(app.clone())),
    };
    #[cfg(not(debug_assertions))]
    let ui: Arc<dyn BackupUi> = Arc::new(dialogs::NativeUi::new(app.clone()));

    // Se o banco não abrir, `recovery.status()` conta o motivo e a janela mostra só a tela de recuperação.
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let lan_dir = data.clone();
    let update_dir = data.clone();
    let banks_dir = data.clone();
    let background_dir = data.clone();
    let ai_dir = data.clone();
    let api = Arc::new(Api::new(data, clock.clone(), ui));
    api.start();
    let now = clock.now();
    let recovery = api.with_host(|host| host.status(&now));
    let db_open = recovery.is_none();
    if let Some(status) = recovery {
        let status = serde_json::to_value(&status).unwrap_or(Value::Null);
        grao_data::report!(
            "banco: {}: {}",
            status["reason"].as_str().unwrap_or("?"),
            status["detail"].as_str().unwrap_or("?")
        );
    }
    let watch = watch::spawn(app.clone(), api.clone(), clock);
    let dev_url = window::dev_url(app);
    let lan = lan::Lan::new(
        lan_dir,
        api.clone(),
        Arc::new(TauriAssets(app.clone())),
        remote_change_notice(app),
        Arc::new(lan::system_unix),
    );
    // Em depuração (o `npm run dev`, a fumaça) o modo é `Off`: nada vai à rede.
    let updater = update::Updater::new(
        update::detect(),
        &app.package_info().version.to_string(),
        update_dir,
        update::window_notifier(app),
    );
    // Na fumaça não há ícone (nada aparece na tela de quem usa o computador): fechar encerra.
    #[cfg(debug_assertions)]
    let in_background = smoke.is_none();
    #[cfg(not(debug_assertions))]
    let in_background = true;
    let background = Arc::new(background::Background::new(
        background_dir,
        std::env::current_exe().unwrap_or_default(),
        in_background.then(background::startup::system).flatten(),
    ));
    #[cfg(windows)]
    if in_background {
        create_tray(app, &background);
    }
    let ai = Arc::new(ai::Ai::new(
        ai_dir,
        api.clone(),
        ai::own_exe(),
        ai_change_notice(app, &lan),
        lan::system_unix,
    ));
    // Na fumaça nada vai à rede.
    #[cfg(debug_assertions)]
    let online = smoke.is_none();
    #[cfg(not(debug_assertions))]
    let online = true;
    let rates = rates::Rates::new(api.clone(), online, ai_change_notice(app, &lan));
    let args: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let start_hidden = background.start_hidden(&args, db_open);
    app.manage(Shell {
        api,
        watch,
        lan: lan.clone(),
        update: updater.clone(),
        background: background.clone(),
        ai: ai.clone(),
        rates: rates.clone(),
        data: banks_dir,
        dev_url: dev_url.clone(),
        minimized: AtomicBool::new(false),
        closed: ExitOnce::default(),
    });

    #[cfg(debug_assertions)]
    let on_load: Box<dyn Fn(&WebviewWindow) + Send + Sync> = match smoke {
        Some(smoke) => {
            smoke::grant(app).map_err(|e| e.to_string())?;
            Box::new(smoke::on_page_load(smoke))
        }
        None => Box::new(|_: &WebviewWindow| {}),
    };
    #[cfg(not(debug_assertions))]
    let on_load = |_: &WebviewWindow| {};

    let options = window::Options {
        presentation,
        // O perfil do WebView fica onde o Tauri põe (`%LOCALAPPDATA%\app.grao.desktop\EBWebView`), fora da pasta de
        // dados; com `GRAO_USER_DATA` (depuração), dentro da pasta descartável.
        data_directory: user_data.map(|dir| PathBuf::from(dir).join("webview")),
        dev_url,
        start_hidden,
    };
    let window = window::create(app, options, on_load).map_err(|e| e.to_string())?;
    webview_guard::install(&window);
    // O tema da abertura, antes de a página carregar (a janela ainda está escondida): o salvo em Configurações ou,
    // em Sistema, o do Windows. A página confirma pelo `window.titleBar` assim que monta.
    let saved = shell_theme_setting(app);
    let theme = theme_pref(saved.as_deref()).unwrap_or_else(|| match window.theme() {
        Ok(tauri::Theme::Dark) => WindowTheme::Dark,
        _ => WindowTheme::Light,
    });
    title_bar::apply(&window, TitleBarState::Normal, theme);
    // Na fumaça os servidores locais nunca ligam (a pasta é descartável, e nada abre porta num teste).
    #[cfg(debug_assertions)]
    let start_lan = smoke.is_none();
    #[cfg(not(debug_assertions))]
    let start_lan = true;
    if start_lan {
        lan.start_if_enabled();
        ai.start_if_enabled();
    }
    update::spawn(app.clone(), updater);
    rates::spawn(rates);
    Ok(())
}

/// A interface embutida no executável, para o servidor local servir ao celular.
struct TauriAssets(AppHandle);

impl lan::Assets for TauriAssets {
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        let asset = self.0.asset_resolver().get(path.to_string())?;
        Some((asset.bytes, asset.mime_type))
    }
}

/// Um celular mudou os dados: avisa a janela do PC, que relê.
fn remote_change_notice(app: &AppHandle) -> lan::OnRemoteChange {
    let app = app.clone();
    Arc::new(move |changed: &lan::Changed| {
        let payload = json!({ "ts": changed.ts, "tables": changed.tables });
        if let Err(error) = app.emit_to(MAIN, DATA_CHANGED, payload) {
            grao_data::report!("lan: não deu para avisar a janela: {error}");
        }
    })
}

/// A IA (ou uma taxa nova do CDI) mudou os dados: avisa a janela do PC e os celulares, que releem.
fn ai_change_notice(app: &AppHandle, lan: &Arc<lan::Lan>) -> Arc<dyn Fn() + Send + Sync> {
    let (app, lan) = (app.clone(), lan.clone());
    Arc::new(move || {
        let payload = json!({ "ts": lan::system_unix(), "tables": null });
        if let Err(error) = app.emit_to(MAIN, DATA_CHANGED, payload) {
            grao_data::report!("dados: não deu para avisar a janela: {error}");
        }
        lan.after_local_write();
    })
}

/// A configuração `tema` salva, se o banco abriu.
fn shell_theme_setting(app: &AppHandle) -> Option<String> {
    let shell = app.try_state::<Shell>()?;
    shell.api.with_host(|host| {
        host.db()
            .and_then(|db| grao_data::repo::settings::get_ui_setting(db, "tema").ok())
            .flatten()
    })
}

/// Monta o app e roda até a janela fechar (ou a fumaça terminar). Não volta.
pub fn run() {
    // Aberto por um cliente de IA: só a ponte, antes e sem nada do app.
    if ai::bridge::wanted(std::env::args_os().map(|a| a.to_string_lossy().into_owned())) {
        ai::bridge::run();
    }
    #[cfg(debug_assertions)]
    let smoke = smoke::from_env().map(smoke::Smoke::new);
    #[cfg(debug_assertions)]
    if let Some(smoke) = &smoke {
        // Antes de tudo: nem uma abertura travada segura a fumaça além do tempo.
        smoke::start_watchdog(smoke);
    }
    let failure = Failure {
        #[cfg(debug_assertions)]
        smoke_result: smoke.clone(),
    };

    // Sem o WebView2 Runtime, a frase em português antes de qualquer janela.
    #[cfg(windows)]
    if let Some(text) = window::startup_blocker(tauri::webview_version().map_err(|e| e.to_string()))
    {
        failure.fail(dialogs::UNEXPECTED_TITLE, text);
    }

    let user_data = data_dir::override_from_env();
    #[cfg(debug_assertions)]
    let in_smoke = smoke.is_some();
    #[cfg(not(debug_assertions))]
    let in_smoke = false;
    let single_instance = match wants_single_instance(user_data.as_deref(), in_smoke) {
        Ok(single) => single,
        Err(why) => failure.fail("fumaça", why),
    };
    #[cfg(debug_assertions)]
    let presentation = smoke
        .as_ref()
        .map_or(Presentation::Normal, |s| s.config().presentation());
    #[cfg(not(debug_assertions))]
    let presentation = Presentation::Normal;

    let mut builder = tauri::Builder::default();
    // Registrada antes de o `setup` abrir o banco (o Tauri inicia os plugins no `build`): a camada de dados não trava
    // o arquivo, e só isso impede dois processos de abrirem a mesma pasta.
    if single_instance {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // Quem abriu com o Windows e achou o Grão já aberto não põe a janela na frente de ninguém.
            if !background::has_flag(&args) {
                bring_to_front(app)
            }
        }));
    }
    builder = builder.plugin(tauri_plugin_dialog::init());
    // O atualizador é chamado só pelo Rust (`shell/update.rs`): a janela não tem nenhuma permissão `updater:*`.
    builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(window::mac_menu);
    }

    #[cfg(debug_assertions)]
    let builder = match &smoke {
        Some(smoke) => builder
            .manage(smoke.clone())
            .invoke_handler(tauri::generate_handler![
                grao_call,
                smoke::smoke_done,
                smoke::smoke_step
            ]),
        None => builder.invoke_handler(tauri::generate_handler![grao_call]),
    };
    #[cfg(not(debug_assertions))]
    let builder = builder.invoke_handler(tauri::generate_handler![grao_call]);

    let setup_failure = failure.clone();
    #[cfg(debug_assertions)]
    let setup_smoke = smoke.clone();
    let builder = builder.setup(move |app| {
        let handle = app.handle().clone();
        #[cfg(debug_assertions)]
        if let Some(smoke) = &setup_smoke {
            smoke.attach(&handle);
        }
        let opened = catch_unwind(AssertUnwindSafe(|| {
            open(
                &handle,
                user_data.as_deref(),
                presentation,
                #[cfg(debug_assertions)]
                setup_smoke.as_ref(),
            )
        }));
        match opened {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => {
                if let Some(shell) = handle.try_state::<Shell>() {
                    shell.watch.stop();
                    shell.api.close();
                }
                setup_failure.unexpected(&error)
            }
            Err(_) => setup_failure.unexpected("pânico na montagem"),
        }
    });

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(error) => failure.unexpected(&error.to_string()),
    };
    app.run(|app, event| match event {
        // Fechar: encerra, explica (a primeira vez) ou deixa só o ícone.
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if label == MAIN => {
            let (Some(shell), Some(window)) =
                (app.try_state::<Shell>(), app.get_webview_window(MAIN))
            else {
                return;
            };
            match shell.background.close_requested() {
                background::CloseAction::Exit => {}
                background::CloseAction::Hide => {
                    api.prevent_close();
                    hide(&window);
                }
                background::CloseAction::Notice => {
                    api.prevent_close();
                    if let Err(error) = app.emit_to(MAIN, background::NOTICE, ()) {
                        grao_data::report!("segundo plano: não deu para avisar a janela: {error}");
                    }
                }
            }
        }
        // Janela em foco: confere a virada do dia na hora (só acorda o vigia).
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Focused(true),
            ..
        } if label == MAIN => {
            if let Some(shell) = app.try_state::<Shell>() {
                shell.watch.check_now();
            }
        }
        // A janela saiu do minimizado: empurra o WebView2 a pintar de novo (ver `webview_guard`).
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Resized(_),
            ..
        } if label == MAIN => {
            let (Some(shell), Some(window)) =
                (app.try_state::<Shell>(), app.get_webview_window(MAIN))
            else {
                return;
            };
            let now = window.is_minimized().unwrap_or(false);
            let was = shell.minimized.swap(now, Ordering::Relaxed);
            if was && !now {
                webview_guard::repaint(&window);
            }
        }
        RunEvent::Exit => {
            if let Some(shell) = app.try_state::<Shell>() {
                shell.close();
                // Uma versão baixada e não instalada ("Depois"): instala agora, com o banco já fechado. No Windows o
                // instalador abre em modo passivo e não abre o app de novo (a pessoa o fechou).
                // Com o Windows desligando, não: o instalador seria cortado no meio. A versão é achada de novo depois.
                if shell.update.kind() == update::Kind::Install
                    && !background::system_shutting_down()
                {
                    if let Some(pending) = shell.update.take_pending() {
                        if let Err(error) = update::install(pending, false) {
                            grao_data::report!(
                                "atualização: a instalação na saída falhou: {error}"
                            );
                        }
                    }
                }
            }
        }
        _ => {}
    });
    // `App::run` não volta no desktop: o laço de eventos do tao encerra o processo com o código do `app.exit`.
}

/// A saída (`will-quit`): para o vigia, faz a cópia do dia se faltar e fecha o banco. Roda no laço de eventos:
/// um pânico ali não pode subir (atravessaria o laço do sistema e derrubaria o processo sem fechar o banco), então a
/// cópia e o fechamento têm cada um a sua proteção, e o fechamento roda mesmo se a cópia falhar.
fn on_exit(watch: &watch::Watch, api: &Api) {
    watch.stop();
    if catch_unwind(AssertUnwindSafe(|| api.auto_backup())).is_err() {
        grao_data::report!("saída: a cópia do dia falhou (pânico)");
    }
    if catch_unwind(AssertUnwindSafe(|| api.close())).is_err() {
        grao_data::report!("saída: o banco não fechou (pânico)");
    }
}

/// Se a instância única é registrada: em release sempre (lá `user_data` é sempre `None`); em depuração, não com uma
/// pasta de dados de teste (`GRAO_USER_DATA`) nem na fumaça, senão um teste traria para a frente a janela do app que
/// o dono está usando e sairia. A fumaça sem pasta de dados de teste é recusada (nunca a pasta de verdade).
fn wants_single_instance(user_data: Option<&str>, smoke: bool) -> Result<bool, &'static str> {
    match (user_data, smoke) {
        (None, true) => Err("sem GRAO_USER_DATA"),
        (None, false) => Ok(true),
        (Some(_), _) => Ok(false),
    }
}

#[cfg(test)]
mod tests;
