//! O app Grão: a casca Tauri (`shell`) sobre a camada de dados (`grao_data`).

mod shell;

/// Monta e roda o app. Com a fumaça ligada (só em depuração), a janela nunca aparece. Não volta: sai com o código
/// do app (1 numa abertura que falhou, depois da caixa de erro).
pub fn run() {
    shell::run()
}
