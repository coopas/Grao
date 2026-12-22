//! O ícone perto do relógio: o clique esquerdo mostra a janela; o direito abre o menu (Abrir o Grão, Sair).

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;

const OPEN: &str = "abrir";
const QUIT: &str = "sair";

pub fn create(app: &AppHandle, open: fn(&AppHandle)) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, OPEN, "Abrir o Grão", true, None::<&str>)?,
            &MenuItem::with_id(app, QUIT, "Sair", true, None::<&str>)?,
        ],
    )?;
    let mut builder = TrayIconBuilder::with_id("grao")
        .tooltip("Grão")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            OPEN => open(app),
            // Passa pelo `RunEvent::Exit`: a cópia do dia, o banco fechado e a atualização pendente.
            QUIT => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                open(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app).map(|_| ())
}
