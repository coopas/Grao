//! A pasta de dados: a mesma do Electron (`app.getPath('userData')` com o nome `grao`), para o 0.3 abrir os
//! dados do 0.2 sem migração nem pergunta. **Nunca** `app_data_dir()` do Tauri, que usaria o identificador
//! `app.grao.desktop`.

use std::path::{Path, PathBuf};

/// O nome do app no Electron (o `package.json` empacotado não tem `productName`): o último trecho do `userData`.
const APP_NAME: &str = "grao";

/// `<config_dir>/grao`. `config_dir` é o `appData` do Electron: `%APPDATA%` (`AppData\Roaming`) no Windows,
/// `~/Library/Application Support` no macOS, `$XDG_CONFIG_HOME` ou `~/.config` no Linux — o que o
/// `PathResolver::config_dir` do Tauri devolve. `override_dir` (`GRAO_USER_DATA`, testes e fumaça) só vale com
/// `debug` verdadeiro e não vazio, como o `!app.isPackaged && process.env['GRAO_USER_DATA']` do TS.
pub fn data_dir(config_dir: &Path, override_dir: Option<&str>, debug: bool) -> PathBuf {
    match override_dir {
        Some(dir) if debug && !dir.is_empty() => PathBuf::from(dir),
        _ => config_dir.join(APP_NAME),
    }
}

/// `GRAO_USER_DATA`, lido só em build de depuração: em release a variável nem é consultada.
pub fn override_from_env() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        std::env::var("GRAO_USER_DATA")
            .ok()
            .filter(|dir| !dir.is_empty())
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

#[cfg(test)]
mod tests;
