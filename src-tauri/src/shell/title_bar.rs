//! A barra de título (porta de `src/main/title-bar.ts`). O Electron desenhava os controles nativos por cima da
//! página (`titleBarOverlay`); o Tauri 2 não tem isso no Windows. Fica a barra nativa, com o título vazio,
//! pintada pelo DWM com a cor do fundo (Windows 11: `DWMWA_CAPTION_COLOR` e `DWMWA_TEXT_COLOR`), trocando de cor
//! quando o renderizador escurece o fundo (`window.titleBar(state)`). No Windows 10 o DWM recusa os atributos e a
//! barra fica com a cor do sistema; no Linux também; no macOS a barra é `Overlay` com o título escondido.

pub use grao_data::ipc::guards::TitleBarState;

/// `#rrggbb` em COLORREF (`0x00BBGGRR`).
const fn colorref(rgb: u32) -> u32 {
    let r = (rgb >> 16) & 0xff;
    let g = (rgb >> 8) & 0xff;
    let b = rgb & 0xff;
    (b << 16) | (g << 8) | r
}

/// As cores de `COLORS` em `title-bar.ts:18-22` (fundo, símbolos), em COLORREF. Só o Windows pinta a barra.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn caption_colors(state: TitleBarState) -> (u32, u32) {
    match state {
        // TITLE_BAR_COLOR (--bg-top) e SYMBOL_COLOR.
        TitleBarState::Normal => (colorref(0xbdbec2), colorref(0x232326)),
        // --bg-top sob --scrim (26% de #1c1c1f).
        TitleBarState::Scrim => (colorref(0x939498), colorref(0x1f1f22)),
        // --bg-top sob --scrim-reduced (38%).
        TitleBarState::ScrimReduced => (colorref(0x808084), colorref(0x1f1f22)),
    }
}

/// Pinta a barra nativa da janela. Só Windows 11 aceita; nos outros sistemas (e no Windows 10, que devolve erro
/// do DWM) não faz nada, como o `applyTitleBar` do TS no Mac.
pub fn apply(window: &tauri::WebviewWindow, state: TitleBarState) {
    #[cfg(windows)]
    {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let (caption, text) = caption_colors(state);
        dwm::set_colors(hwnd.0, caption, text);
    }
    #[cfg(not(windows))]
    {
        let _ = (window, state);
    }
}

#[cfg(windows)]
mod dwm {
    use std::ffi::c_void;
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
    };

    /// `DwmSetWindowAttribute` com as duas cores. O resultado (um `HRESULT` de erro no Windows 10) é ignorado: a
    /// barra fica com a cor do sistema.
    pub fn set_colors(hwnd: *mut c_void, caption: u32, text: u32) {
        let size = std::mem::size_of::<u32>() as u32;
        for (attribute, color) in [(DWMWA_CAPTION_COLOR, caption), (DWMWA_TEXT_COLOR, text)] {
            // SAFETY: `hwnd` é a janela viva do app (acabou de vir do Tauri) e o ponteiro aponta para um `u32` que
            // vive durante a chamada, com o tamanho informado; o DWM só lê.
            unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    attribute as u32,
                    (&color as *const u32).cast::<c_void>(),
                    size,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cores_da_barra_iguais_as_do_electron() {
        assert_eq!(
            caption_colors(TitleBarState::Normal),
            (0x00c2bebd, 0x00262323)
        );
        assert_eq!(caption_colors(TitleBarState::Scrim).0, 0x00989493);
        assert_eq!(caption_colors(TitleBarState::ScrimReduced).0, 0x00848080);
        assert_eq!(caption_colors(TitleBarState::Scrim).1, 0x00221f1f);
        assert_eq!(caption_colors(TitleBarState::ScrimReduced).1, 0x00221f1f);
    }
}
