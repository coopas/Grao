//! O app Grão: a casca Tauri (`shell`) sobre a camada de dados (`grao_data`).

mod shell;

// A camada de dados ainda não é chamada: o comando responde com o backend falso até a Tarefa 13.
use grao_data as _;

/// Monta e roda o app. Com a fumaça ligada (só em depuração), a janela nunca aparece.
pub fn run() {
    if let Err(error) = shell::run() {
        eprintln!("grao: {error}");
        std::process::exit(1);
    }
}
