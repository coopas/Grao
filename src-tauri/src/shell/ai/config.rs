//! A configuração do acesso da IA, em `<dados>/ia.json`: ligado ou não, se pode alterar, a porta, a chave e o último
//! acesso. Fora da tabela `settings`, como `lan.json`: a chave não pode ir parar num backup, e o celular não muda nada
//! daqui. A ponte (outro processo) lê este arquivo a cada chamada.

use std::path::Path;

use serde_json::{json, Value};

use crate::shell::lan::{new_token, valid_token, write_atomic};

/// A porta de sempre (o endereço guardado num cliente continua valendo). Ocupada, o servidor pega uma livre e a guarda.
pub const DEFAULT_PORT: u16 = 47810;
pub const FILE: &str = "ia.json";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub enabled: bool,
    /// "Consultar e alterar"; falso, "Só consultar".
    pub write: bool,
    pub port: u16,
    pub key: String,
    /// O último pedido atendido, em segundos unix.
    pub last_access: Option<u64>,
}

impl Config {
    fn fresh() -> Config {
        Config {
            enabled: false,
            write: false,
            port: DEFAULT_PORT,
            key: new_token(),
            last_access: None,
        }
    }

    /// Ausente, ilegível ou com a chave estragada: desligado, com uma chave nova.
    pub fn load(dir: &Path) -> Config {
        std::fs::read_to_string(dir.join(FILE))
            .ok()
            .and_then(|text| Config::parse(&text))
            .unwrap_or_else(Config::fresh)
    }

    fn parse(text: &str) -> Option<Config> {
        let v: Value = serde_json::from_str(text).ok()?;
        let key = v["key"].as_str().filter(|k| valid_token(k))?.to_string();
        Some(Config {
            enabled: v["enabled"].as_bool().unwrap_or(false),
            write: v["write"].as_bool().unwrap_or(false),
            port: v["port"]
                .as_u64()
                .and_then(|p| u16::try_from(p).ok())
                .filter(|p| *p >= 1024)
                .unwrap_or(DEFAULT_PORT),
            key,
            last_access: v["lastAccess"].as_u64(),
        })
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        let text = json!({
            "enabled": self.enabled,
            "write": self.write,
            "port": self.port,
            "key": self.key,
            "lastAccess": self.last_access,
        })
        .to_string();
        write_atomic(&dir.join(FILE), text.as_bytes())
    }
}
