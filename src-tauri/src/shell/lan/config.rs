//! A configuração do servidor local, em `<dados>/lan.json`: ligado ou não, a porta e o token do pareamento. Fica
//! fora da tabela `settings` de propósito: o token não pode ir parar num backup `.grao` que circula por aí.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// A porta de sempre (o QR continua valendo entre aberturas). Ocupada, o servidor pega uma livre.
pub const DEFAULT_PORT: u16 = 47800;
pub const FILE: &str = "lan.json";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
}

/// Um token novo: 32 bytes aleatórios do sistema, em hexadecimal (64 caracteres).
pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("o sistema não deu bytes aleatórios");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Um token que parece válido (64 caracteres hexadecimais).
pub fn valid_token(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Config {
    fn fresh() -> Config {
        Config {
            enabled: false,
            port: DEFAULT_PORT,
            token: new_token(),
        }
    }

    /// Lê o arquivo; ausente, ilegível ou com o token estragado, começa desligado com um token novo.
    pub fn load(dir: &Path) -> Config {
        let text = match std::fs::read_to_string(path(dir)) {
            Ok(text) => text,
            Err(_) => return Config::fresh(),
        };
        Config::parse(&text).unwrap_or_else(Config::fresh)
    }

    pub fn parse(text: &str) -> Option<Config> {
        let value: Value = serde_json::from_str(text).ok()?;
        let token = value["token"].as_str()?.to_string();
        if !valid_token(&token) {
            return None;
        }
        let port = value["port"]
            .as_u64()
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p >= 1024)
            .unwrap_or(DEFAULT_PORT);
        Some(Config {
            enabled: value["enabled"].as_bool().unwrap_or(false),
            port,
            token,
        })
    }

    pub fn to_json(&self) -> String {
        json!({ "enabled": self.enabled, "port": self.port, "token": self.token }).to_string()
    }

    /// Grava por cima, num arquivo temporário trocado de uma vez.
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        write_atomic(&path(dir), self.to_json().as_bytes())
    }
}

fn path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

/// Escreve num `.tmp` ao lado e renomeia por cima (o arquivo nunca fica pela metade).
pub fn write_atomic(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = target.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, target)
}
