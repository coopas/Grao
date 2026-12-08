//! A janela única do app, criada aqui (não no tauri.conf.json) para a fumaça trocar os sinais.

use std::path::PathBuf;

use tauri::webview::PageLoadEvent;
use tauri::window::Color;
use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Rótulo da janela; a capability `main` vale só para ela.
pub const MAIN: &str = "main";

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
    /// Perfil do WebView fora do lugar padrão (só a fumaça usa).
    pub data_directory: Option<PathBuf>,
}

impl Options {
    pub fn normal() -> Self {
        Self {
            presentation: Presentation::Normal,
            data_directory: None,
        }
    }
}

/// Cria a janela `main`. `on_load` roda a cada carga de página terminada.
pub fn create<F>(app: &AppHandle, options: Options, on_load: F) -> tauri::Result<WebviewWindow>
where
    F: Fn(&WebviewWindow) + Send + Sync + 'static,
{
    let presentation = options.presentation;
    let mut builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("")
        .inner_size(1280.0, 820.0)
        .min_inner_size(1040.0, 680.0)
        .background_color(Color(0xbd, 0xbe, 0xc2, 0xff))
        .visible(false)
        .on_page_load(move |window, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            if presentation == Presentation::Normal {
                if let Err(error) = window.show() {
                    eprintln!("grao: não deu para mostrar a janela: {error}");
                }
            }
            on_load(&window);
        });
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
