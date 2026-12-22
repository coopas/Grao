//! "Abrir com o Windows": a entrada do usuário em `HKCU\…\CurrentVersion\Run` (sem senha de administrador). O nome é
//! o do produto, que o desinstalador do Tauri já apaga (e preserva numa atualização).

use std::path::{Path, PathBuf};

use super::FLAG;

/// A inicialização do sistema (de mentira nos testes, que nunca tocam o registro).
pub trait Startup: Send + Sync {
    /// O comando gravado, se há.
    fn command(&self) -> Option<String>;
    /// A pessoa desativou a entrada no Gerenciador de Tarefas.
    fn blocked(&self) -> bool;
    fn write(&self, command: &str) -> Result<(), String>;
    fn remove(&self) -> Result<(), String>;
}

/// O comando da entrada: o executável entre aspas e o pedido de abrir só no ícone.
pub fn command_for(exe: &Path) -> String {
    format!("\"{}\" {FLAG}", exe.display())
}

/// O executável de um comando gravado por [`command_for`].
pub fn exe_of(command: &str) -> Option<PathBuf> {
    let (exe, _) = command.strip_prefix('"')?.split_once('"')?;
    Some(PathBuf::from(exe))
}

/// O valor de `StartupApproved\Run`: o primeiro byte ímpar é "desativado" (o Gerenciador de Tarefas grava 3).
pub fn disabled(approved: &[u8]) -> bool {
    approved.first().is_some_and(|b| b & 1 == 1)
}

/// A deste processo. Em depuração, nenhuma: o `npm run dev` não pode registrar o executável de teste.
pub fn system() -> Option<Box<dyn Startup>> {
    #[cfg(all(windows, not(debug_assertions)))]
    {
        Some(Box::new(registry::Run))
    }
    #[cfg(not(all(windows, not(debug_assertions))))]
    {
        None
    }
}

#[cfg(windows)]
#[cfg_attr(debug_assertions, allow(dead_code))]
mod registry {
    use windows_registry::CURRENT_USER;

    const NAME: &str = "Grão";
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    pub struct Run;

    impl super::Startup for Run {
        fn command(&self) -> Option<String> {
            CURRENT_USER.open(RUN).ok()?.get_string(NAME).ok()
        }

        fn blocked(&self) -> bool {
            CURRENT_USER
                .open(APPROVED)
                .and_then(|key| key.get_value(NAME))
                .is_ok_and(|value| super::disabled(&value))
        }

        fn write(&self, command: &str) -> Result<(), String> {
            CURRENT_USER
                .create(RUN)
                .and_then(|key| key.set_string(NAME, command))
                .map_err(|e| e.to_string())
        }

        fn remove(&self) -> Result<(), String> {
            if self.command().is_none() {
                return Ok(());
            }
            CURRENT_USER
                .create(RUN)
                .and_then(|key| key.remove_value(NAME))
                .map_err(|e| e.to_string())
        }
    }
}
