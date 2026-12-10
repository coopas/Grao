//! A barra de título (porta de `src/main/title-bar.ts`). O 0.2 desenhava os controles nativos por cima da
//! página (`titleBarOverlay`); o Tauri 2 não tem isso no Windows. Fica a barra nativa, com o título vazio,
//! pintada pelo DWM com a cor do fundo (Windows 11: `DWMWA_CAPTION_COLOR` e `DWMWA_TEXT_COLOR`), trocando de cor
//! quando o renderizador escurece o fundo (`window.titleBar(state, theme)`). No tema escuro o DWM também desenha
//! os botões claros (`DWMWA_USE_IMMERSIVE_DARK_MODE`), e o fundo da janela (o que aparece antes da página e ao
//! redimensionar) acompanha. No Windows 10 o DWM recusa as cores e a barra fica com a cor do sistema; no Linux
//! também; no macOS a barra é `Overlay` com o título escondido.

pub use grao_data::ipc::guards::{TitleBarState, WindowTheme};

/// `#rrggbb` em COLORREF (`0x00BBGGRR`).
const fn colorref(rgb: u32) -> u32 {
    let r = (rgb >> 16) & 0xff;
    let g = (rgb >> 8) & 0xff;
    let b = rgb & 0xff;
    (b << 16) | (g << 8) | r
}

/// O fundo da janela em cada tema: `--bg-top` de `tokens.css` (claro e escuro), em `#rrggbb`.
pub fn background_rgb(theme: WindowTheme) -> u32 {
    match theme {
        WindowTheme::Light => 0xbdbec2,
        WindowTheme::Dark => 0x1b1c1f,
    }
}

/// As cores da barra (fundo, símbolos), em COLORREF. Claro: as de `COLORS` em `title-bar.ts:18-22`. Escuro:
/// `--bg-top` escuro, sob `--scrim` (45% de preto) e `--scrim-reduced` (58%). Só o Windows pinta a barra.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn caption_colors(state: TitleBarState, theme: WindowTheme) -> (u32, u32) {
    match (theme, state) {
        // TITLE_BAR_COLOR (--bg-top) e SYMBOL_COLOR.
        (WindowTheme::Light, TitleBarState::Normal) => (colorref(0xbdbec2), colorref(0x232326)),
        // --bg-top sob --scrim (26% de #1c1c1f).
        (WindowTheme::Light, TitleBarState::Scrim) => (colorref(0x939498), colorref(0x1f1f22)),
        // --bg-top sob --scrim-reduced (38%).
        (WindowTheme::Light, TitleBarState::ScrimReduced) => {
            (colorref(0x808084), colorref(0x1f1f22))
        }
        (WindowTheme::Dark, TitleBarState::Normal) => (colorref(0x1b1c1f), colorref(0xececef)),
        (WindowTheme::Dark, TitleBarState::Scrim) => (colorref(0x0f0f11), colorref(0xa8a8ac)),
        (WindowTheme::Dark, TitleBarState::ScrimReduced) => {
            (colorref(0x0b0c0d), colorref(0xa8a8ac))
        }
    }
}

/// Pinta a barra nativa da janela e o fundo dela. Só Windows 11 aceita as cores; nos outros sistemas (e no
/// Windows 10, que devolve erro do DWM) só o fundo muda, como o `applyTitleBar` do TS no Mac.
pub fn apply(window: &tauri::WebviewWindow, state: TitleBarState, theme: WindowTheme) {
    let rgb = background_rgb(theme);
    let color = tauri::window::Color((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 0xff);
    if let Err(error) = window.set_background_color(Some(color)) {
        grao_data::report!("janela: não deu para trocar o fundo: {error}");
    }
    #[cfg(windows)]
    {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let (caption, text) = caption_colors(state, theme);
        dwm::set_colors(hwnd.0, theme == WindowTheme::Dark, caption, text);
    }
    #[cfg(not(windows))]
    {
        let _ = state;
    }
}

#[cfg(windows)]
mod dwm {
    use std::ffi::c_void;
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE,
    };

    /// `DwmSetWindowAttribute` com o modo escuro e as duas cores. O resultado (um `HRESULT` de erro no Windows
    /// 10) é ignorado: a barra fica com a cor do sistema.
    pub fn set_colors(hwnd: *mut c_void, dark: bool, caption: u32, text: u32) {
        let size = std::mem::size_of::<u32>() as u32;
        let attributes = [
            (DWMWA_USE_IMMERSIVE_DARK_MODE, u32::from(dark)),
            (DWMWA_CAPTION_COLOR, caption),
            (DWMWA_TEXT_COLOR, text),
        ];
        for (attribute, value) in attributes {
            // SAFETY: `hwnd` é a janela viva do app (acabou de vir do Tauri) e o ponteiro aponta para um `u32` que
            // vive durante a chamada, com o tamanho informado; o DWM só lê.
            unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    attribute as u32,
                    (&value as *const u32).cast::<c_void>(),
                    size,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests;
