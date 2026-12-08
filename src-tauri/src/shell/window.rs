//! A janela única do app, criada aqui (não no tauri.conf.json) para a fumaça trocar os sinais, e as regras de
//! segurança de `src/main/index.ts`: só a página do próprio app navega, nenhuma janela nova, nada de soltar arquivo
//! na janela, e o menu (só no macOS, `app-menu.ts`).

use std::path::PathBuf;

use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Rótulo da janela; a capability `main` vale só para ela, e o comando só atende ela.
pub const MAIN: &str = "main";

/// A frase da caixa de erro quando falta o WebView2.
#[cfg_attr(not(windows), allow(dead_code))]
const NO_WEBVIEW2: &str = "O Grão precisa do WebView2 da Microsoft para abrir, e ele não foi encontrado neste computador. Instale o \"WebView2 Runtime\" (no Windows 11 ele já vem instalado) e abra o Grão de novo. Seus dados não foram alterados.";

/// O sistema, para escolher a origem da página do app (o Tauri serve `http://tauri.localhost` no Windows, sem
/// `useHttpsScheme`, e `tauri://localhost` no macOS e no Linux: `tauri::protocol::origin`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Platform {
    Windows,
    MacOs,
    Linux,
}

impl Platform {
    pub fn current() -> Platform {
        if cfg!(windows) {
            Platform::Windows
        } else if cfg!(target_os = "macos") {
            Platform::MacOs
        } else {
            Platform::Linux
        }
    }

    /// Esquema e servidor da página do app neste sistema.
    fn app_origin(self) -> (&'static str, &'static str) {
        match self {
            Platform::Windows => ("http", "tauri.localhost"),
            Platform::MacOs | Platform::Linux => ("tauri", "localhost"),
        }
    }
}

/// A página do app neste sistema (ver [`is_app_url_on`]).
pub fn is_app_url(url: &Url, dev_url: Option<&str>) -> bool {
    is_app_url_on(Platform::current(), url, dev_url)
}

/// A página do app: só a origem que o Tauri usa no sistema (`http://tauri.localhost` no Windows,
/// `tauri://localhost` no macOS e no Linux), sem porta nem usuário; e, se houver `dev_url` (só em depuração rodando
/// do servidor do Vite, ver [`dev_origin`]), também a origem dele. Porta de `isTrustedSender`/`will-navigate` do TS,
/// que confiava só no próprio `index.html` (e no servidor de desenvolvimento fora do pacote).
pub fn is_app_url_on(platform: Platform, url: &Url, dev_url: Option<&str>) -> bool {
    let bare = url.port().is_none() && url.username().is_empty() && url.password().is_none();
    let (scheme, host) = platform.app_origin();
    let app = bare && url.scheme() == scheme && url.host_str() == Some(host);
    app || dev_url
        .and_then(|dev| Url::parse(dev).ok())
        .is_some_and(|dev| matches!(dev.scheme(), "http" | "https") && dev.origin() == url.origin())
}

/// O `devUrl` do tauri.conf.json, só quando o app roda dele: build de depuração **e** sem o protocolo embutido
/// (`tauri::is_dev()`). `None` em release e em `tauri build --debug` (a fumaça), que servem a página de dentro do
/// executável.
pub fn dev_origin(debug: bool, is_dev: bool, configured: Option<&str>) -> Option<String> {
    if debug && is_dev {
        configured.map(str::to_string)
    } else {
        None
    }
}

/// [`dev_origin`] deste build.
pub fn dev_url(app: &AppHandle) -> Option<String> {
    let configured = app.config().build.dev_url.as_ref().map(|u| u.to_string());
    dev_origin(
        cfg!(debug_assertions),
        tauri::is_dev(),
        configured.as_deref(),
    )
}

/// Frase para a caixa de erro quando o app não pode abrir (`tauri::webview_version()` com erro: sem o WebView2
/// Runtime); `None` = pode. Só o Windows chama (nos outros sistemas o WebView é do sistema).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn startup_blocker(webview: Result<String, String>) -> Option<&'static str> {
    match webview {
        Ok(_) => None,
        Err(_) => Some(NO_WEBVIEW2),
    }
}

/// Como a janela se mostra.
#[cfg_attr(not(debug_assertions), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presentation {
    /// O app de verdade: escondida até a página carregar, depois `show()`.
    Normal,
    /// Fumaça: nunca aparece.
    Hidden,
    /// Fumaça, se a escondida não carregar: "visível" fora de qualquer tela, sem foco nem barra de tarefas.
    Offscreen,
}

pub struct Options {
    pub presentation: Presentation,
    /// Perfil do WebView fora do lugar padrão (só com `GRAO_USER_DATA`, em depuração).
    pub data_directory: Option<PathBuf>,
    /// A origem do servidor de desenvolvimento, se o app roda dele (ver [`dev_url`]).
    pub dev_url: Option<String>,
}

/// Cria a janela `main`. `on_load` roda a cada carga de página terminada.
pub fn create<F>(app: &AppHandle, options: Options, on_load: F) -> tauri::Result<WebviewWindow>
where
    F: Fn(&WebviewWindow) + Send + Sync + 'static,
{
    let presentation = options.presentation;
    let dev_url = options.dev_url;
    let mut builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("")
        .inner_size(1280.0, 820.0)
        .min_inner_size(1040.0, 680.0)
        .background_color(Color(0xbd, 0xbe, 0xc2, 0xff))
        .visible(false)
        // `will-navigate` com `preventDefault` no TS: aqui só a página do app (a carga inicial e o recarregar).
        .on_navigation(move |url| {
            let allowed = is_app_url(url, dev_url.as_deref());
            if !allowed {
                // Só o esquema e o servidor: o resto do endereço pode trazer o que estava na tela.
                grao_data::report!(
                    "janela: navegação recusada para {}://{}",
                    url.scheme(),
                    url.host_str().unwrap_or("")
                );
            }
            allowed
        })
        // `setWindowOpenHandler(() => ({ action: 'deny' }))`.
        .on_new_window(|_, _| NewWindowResponse::Deny)
        // Soltar um arquivo na janela não faz nada: sem o manipulador do Tauri, o WebView2 tentaria navegar até o
        // arquivo, e `on_navigation` recusa (como o `will-navigate` do Electron).
        .disable_drag_drop_handler()
        .on_page_load(move |window, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            if presentation == Presentation::Normal && !window.is_visible().unwrap_or(false) {
                if let Err(error) = window.show() {
                    grao_data::report!("grao: não deu para mostrar a janela: {error}");
                }
            }
            on_load(&window);
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }
    if let Some(dir) = options.data_directory {
        builder = builder.data_directory(dir);
    }
    builder = match presentation {
        Presentation::Normal => builder.center(),
        Presentation::Hidden => builder.focused(false).skip_taskbar(true).focusable(false),
        Presentation::Offscreen => builder
            .focused(false)
            .skip_taskbar(true)
            .focusable(false)
            .position(-32000.0, -32000.0)
            .visible(true),
    };
    builder.build()
}

/// O menu do app (`appMenuTemplate` de `app-menu.ts`): no macOS, só Grão, Editar e Janela (lá os atalhos de
/// edição dependem do menu); no Windows e no Linux, nenhum (o Tauri não põe menu padrão neles). Compilado em todo
/// sistema para o compilador conferir; só o macOS usa.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
    let grao = Submenu::with_items(
        app,
        "Grão",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Editar",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Janela",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&grao, &edit, &window])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn so_a_pagina_do_app_e_confiavel() {
        let common_bad = [
            "https://exemplo.com",
            "http://tauri.localhost.evil.com/",
            "http://evil.com/tauri.localhost",
            "http://tauri.localhost:8080/",
            "http://x@tauri.localhost/",
            "tauri://localhost.evil.com",
            "tauri://evil",
            "tauri://localhost:1/",
            "file:///x",
            "file:///C:/x/index.html",
            "about:blank",
            "data:text/html,oi",
            "http://localhost/",
            "http://evil.localhost/",
            "https://evil.localhost/",
            "http://localhost:5173/",
            "ipc://localhost/grao_call",
            "https://tauri.localhost/index.html",
        ];
        let windows_ok = [
            "http://tauri.localhost/index.html",
            "http://tauri.localhost/",
        ];
        let unix_ok = ["tauri://localhost", "tauri://localhost/index.html"];
        for (platform, ok, other) in [
            (Platform::Windows, windows_ok, unix_ok),
            (Platform::MacOs, unix_ok, windows_ok),
            (Platform::Linux, unix_ok, windows_ok),
        ] {
            for u in ok {
                assert!(is_app_url_on(platform, &url(u), None), "{platform:?} {u}");
            }
            // A origem do outro sistema é só um endereço de rede local aqui.
            for u in other.iter().chain(common_bad.iter()) {
                assert!(!is_app_url_on(platform, &url(u), None), "{platform:?} {u}");
            }
        }
        let w = Platform::Windows;
        let dev = Some("http://localhost:5173");
        assert!(is_app_url_on(w, &url("http://localhost:5173/"), dev));
        assert!(is_app_url_on(
            w,
            &url("http://localhost:5173/src/main.tsx"),
            dev
        ));
        assert!(!is_app_url_on(w, &url("http://localhost:5174/"), dev));
        assert!(!is_app_url_on(w, &url("https://localhost:5173/"), dev));
        assert!(!is_app_url_on(w, &url("http://127.0.0.1:5173/"), dev));
        assert!(!is_app_url_on(w, &url("http://localhost/"), dev));
        assert!(is_app_url_on(w, &url("http://tauri.localhost/"), dev));
        // Um devUrl estranho nunca abre portas para tudo.
        assert!(!is_app_url_on(w, &url("file:///x"), Some("file:///x")));
        assert!(!is_app_url_on(
            w,
            &url("http://localhost:5173/"),
            Some("lixo")
        ));
        assert_eq!(
            is_app_url(&url("http://tauri.localhost/"), None),
            is_app_url_on(Platform::current(), &url("http://tauri.localhost/"), None)
        );
    }

    #[test]
    fn servidor_de_desenvolvimento_so_em_depuracao_rodando_dele() {
        let vite = Some("http://localhost:5173/");
        assert_eq!(dev_origin(true, true, vite).as_deref(), vite);
        // Release (com ou sem o protocolo embutido) nunca aceita a origem do servidor.
        assert_eq!(dev_origin(false, true, vite), None);
        assert_eq!(dev_origin(false, false, vite), None);
        // `tauri build --debug` (a fumaça): a página vem de dentro do executável.
        assert_eq!(dev_origin(true, false, vite), None);
        assert_eq!(dev_origin(true, true, None), None);
    }

    #[test]
    fn sem_webview2_avisa_em_portugues() {
        assert!(startup_blocker(Err("x".into()))
            .unwrap()
            .contains("WebView2"));
        assert_eq!(startup_blocker(Err("x".into())), Some(NO_WEBVIEW2));
        assert!(startup_blocker(Ok("157.0".into())).is_none());
    }
}
