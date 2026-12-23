//! Camada de dados do Grão: tudo o que tem regra, sem Tauri.

pub mod ai;
pub mod backup;
pub mod banks;
pub mod clock;
pub mod core;
pub mod data_host;
pub mod day_watch;
pub mod db;
pub mod invest;
pub mod ipc;
pub mod log;
pub mod repo;
pub mod shared;
pub mod startup;
pub mod views;

/// Versão do pacote, a mesma do app.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests;
