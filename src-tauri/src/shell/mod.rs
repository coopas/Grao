//! A casca: cria a janela e atende o comando único da ponte (`src/bridge/tauri.ts`).

#[cfg(debug_assertions)]
mod smoke;
mod window;

use serde_json::Value;

/// O comando único da ponte: `channel` é o canal do preload (`grao:accounts.list`…), `args` os
/// argumentos posicionais sem os `undefined` do fim. Tarefa 1: backend falso.
#[tauri::command(async)]
fn grao_call(
    window: tauri::WebviewWindow,
    channel: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    if window.label() != window::MAIN {
        return Err(format!("canal recusado fora da janela do app: {channel}"));
    }
    fake_backend(&channel, &args)
}

/// Até a camada de dados chegar: o banco "abriu" (sem recuperação) e todo o resto falha.
fn fake_backend(channel: &str, _args: &[Value]) -> Result<Value, String> {
    match channel {
        "grao:recovery.status" => Ok(Value::Null),
        _ => Err("backend falso".to_string()),
    }
}

/// Monta o app e roda até a janela fechar (ou a fumaça terminar).
pub fn run() -> tauri::Result<()> {
    #[cfg(debug_assertions)]
    let smoke = smoke::from_env();

    let builder = tauri::Builder::default();

    #[cfg(debug_assertions)]
    let (builder, options) = match smoke {
        Some(config) => {
            let options = config.window_options();
            let builder = builder
                .manage(smoke::Smoke::new(config))
                .invoke_handler(tauri::generate_handler![grao_call, smoke::smoke_done]);
            (builder, options)
        }
        None => (
            builder.invoke_handler(tauri::generate_handler![grao_call]),
            window::Options::normal(),
        ),
    };
    #[cfg(not(debug_assertions))]
    let (builder, options) = (
        builder.invoke_handler(tauri::generate_handler![grao_call]),
        window::Options::normal(),
    );

    builder
        .setup(move |app| {
            let handle = app.handle().clone();
            #[cfg(debug_assertions)]
            let on_load = smoke::on_page_load(&handle);
            #[cfg(not(debug_assertions))]
            let on_load = |_: &tauri::WebviewWindow| {};
            window::create(&handle, options, on_load)?;
            #[cfg(debug_assertions)]
            smoke::start_watchdog(&handle);
            Ok(())
        })
        .run(tauri::generate_context!())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backend_falso_so_responde_a_recuperacao() {
        assert_eq!(fake_backend("grao:recovery.status", &[]), Ok(Value::Null));
        assert_eq!(
            fake_backend("grao:accounts.list", &[]),
            Err("backend falso".to_string())
        );
    }
}
