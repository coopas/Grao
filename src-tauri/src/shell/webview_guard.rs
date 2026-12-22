//! A guarda do WebView2: a janela toda preta que só voltava reiniciando o app.
//!
//! Todos os fundos do app são cinza (claro) ou grafite (escuro). Uma página que quebrou mostra esse fundo, nunca
//! preto. Uma janela inteira preta é o WebView2 que parou de pintar, e isso acontece em dois casos. No primeiro, um
//! processo dele morreu: o de renderização, o da GPU ou o do navegador. No segundo, a superfície se perdeu ao
//! minimizar e restaurar. Antes desta guarda o app não fazia nada em nenhum dos casos.
//!
//! - **Processo que caiu** (`ProcessFailed`): cada queda vai para o `grao.log`. Se foi a renderização, recarrega a
//!   página. Se foi o navegador inteiro, reinicia o app, porque o WebView não volta sem ele. A GPU o WebView2
//!   reabre sozinho, então a queda dela só é registrada.
//! - **Janela restaurada** (sai do minimizado): avisa o controlador da posição e alterna a visibilidade dele, para
//!   o WebView2 voltar a pintar.
//!
//! Só o Windows tem WebView2. Nos outros sistemas as funções não fazem nada.

// A regra das quedas compila (e é testada) em todo sistema, mas só o código do Windows a chama.
#![cfg_attr(not(windows), allow(dead_code))]

use tauri::{Manager, WebviewWindow};

/// O que fazer com uma queda, pelo tipo (`COREWEBVIEW2_PROCESS_FAILED_KIND`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// Só registrar: o WebView2 se recupera sozinho, ou a queda não afeta a página.
    Log,
    /// Recarregar a página.
    Reload,
    /// Reiniciar o app: o processo do navegador morreu e a janela não volta sem ele.
    Restart,
}

// Os valores de `COREWEBVIEW2_PROCESS_FAILED_KIND` (WebView2.h), aqui como números para a regra ser testada em
// qualquer sistema.
const BROWSER_PROCESS_EXITED: i32 = 0;
const RENDER_PROCESS_EXITED: i32 = 1;
const RENDER_PROCESS_UNRESPONSIVE: i32 = 2;
const FRAME_RENDER_PROCESS_EXITED: i32 = 3;
const GPU_PROCESS_EXITED: i32 = 6;

/// A regra: renderização morta ou travada recarrega, navegador morto reinicia, o resto só vai para o log.
pub fn action_for(kind: i32) -> Action {
    match kind {
        BROWSER_PROCESS_EXITED => Action::Restart,
        RENDER_PROCESS_EXITED | RENDER_PROCESS_UNRESPONSIVE => Action::Reload,
        _ => Action::Log,
    }
}

/// O nome da queda no log.
pub fn kind_name(kind: i32) -> &'static str {
    match kind {
        BROWSER_PROCESS_EXITED => "navegador saiu",
        RENDER_PROCESS_EXITED => "renderização saiu",
        RENDER_PROCESS_UNRESPONSIVE => "renderização travou",
        FRAME_RENDER_PROCESS_EXITED => "renderização de um quadro saiu",
        GPU_PROCESS_EXITED => "GPU saiu",
        _ => "outro processo saiu",
    }
}

/// Liga a guarda de quedas na janela. Chamada uma vez, logo depois de criar a janela.
pub fn install(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        let target = window.clone();
        let installed = window.with_webview(move |webview| {
            if let Err(error) = win::on_process_failed(&webview.controller(), target) {
                grao_data::report!("webview: não deu para ouvir as quedas: {error}");
            }
        });
        if let Err(error) = installed {
            grao_data::report!("webview: não deu para ouvir as quedas: {error}");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

/// Empurra o WebView2 a pintar de novo (a janela acabou de sair do minimizado).
pub fn repaint(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        let done = window.with_webview(|webview| win::nudge(&webview.controller()));
        if let Err(error) = done {
            grao_data::report!("webview: não deu para repintar: {error}");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

/// Aplica a ação de uma queda.
fn act(window: &WebviewWindow, kind: i32) {
    let action = action_for(kind);
    grao_data::report!("webview: {} ({kind}): {action:?}", kind_name(kind));
    match action {
        Action::Log => {}
        Action::Reload => {
            if let Err(error) = window.reload() {
                grao_data::report!("webview: não deu para recarregar: {error}");
            }
        }
        // `request_restart` passa pelo `RunEvent::Exit`: a cópia do dia e o fechamento do banco rodam antes.
        Action::Restart => {
            // O reinício repete os argumentos: se a janela estava à vista, volta à vista mesmo aberta com o Windows.
            if window.is_visible().unwrap_or(false) {
                if let Some(shell) = window.app_handle().try_state::<super::Shell>() {
                    shell.background.show_next_open();
                }
            }
            window.app_handle().request_restart()
        }
    }
}

#[cfg(windows)]
mod win {
    use tauri::WebviewWindow;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, COREWEBVIEW2_PROCESS_FAILED_KIND,
    };
    use webview2_com::ProcessFailedEventHandler;

    pub fn on_process_failed(
        controller: &ICoreWebView2Controller,
        window: WebviewWindow,
    ) -> Result<(), String> {
        // SAFETY: chamadas COM no fio da janela (o `with_webview` roda o fecho nele), sobre o controlador vivo que
        // o Tauri acabou de entregar. O manipulador fica registrado enquanto o WebView existir.
        unsafe {
            let webview = controller.CoreWebView2().map_err(|e| e.to_string())?;
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args {
                    args.ProcessFailedKind(&mut kind)?;
                }
                super::act(&window, kind.0);
                Ok(())
            }));
            let mut token = 0i64;
            webview
                .add_ProcessFailed(&handler, &mut token)
                .map_err(|e| e.to_string())
        }
    }

    pub fn nudge(controller: &ICoreWebView2Controller) {
        // SAFETY: no fio da janela, sobre o controlador vivo. Erros são ignorados: é só um empurrão.
        unsafe {
            let _ = controller.NotifyParentWindowPositionChanged();
            let _ = controller.SetIsVisible(false);
            let _ = controller.SetIsVisible(true);
        }
    }
}

#[cfg(test)]
mod tests;
