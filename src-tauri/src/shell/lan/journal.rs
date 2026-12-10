//! O registro das mudanças: o instante unix (segundos) e a tabela de cada mudança que o servidor viu, só dos
//! últimos 30 dias, em `<dados>/sincronizacao.json`. Um celular que volta conta desde quando está atualizado; se for
//! dentro da janela e o registro cobrir esse tempo, ele sabe exatamente o que mudou. Senão, relê tudo.
//!
//! Junto vão os digests de cada tabela da última conferência: na abertura, uma tabela diferente (mudada com o app
//! fechado, como um backup importado por fora) entra no registro como mudada agora.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// A janela do registro: 30 dias.
pub const WINDOW_SECS: u64 = 30 * 24 * 60 * 60;
pub const FILE: &str = "sincronizacao.json";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Journal {
    /// Desde quando o registro cobre tudo (antes disso, não se sabe o que mudou).
    pub since: u64,
    /// `(instante, tabela)`, em ordem de chegada.
    pub entries: Vec<(u64, String)>,
    /// Os digests de cada tabela na última conferência.
    pub digests: BTreeMap<String, String>,
}

/// O que um celular precisa reler.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Catchup {
    /// Nada: os dados dele são os de agora.
    Nothing,
    /// Só estas tabelas mudaram.
    Tables(Vec<String>),
    /// Tudo (fora da janela, antes do registro, ou sem como saber).
    Everything,
}

impl Journal {
    /// Um registro novo, que cobre a partir de `now`.
    pub fn starting(now: u64) -> Journal {
        Journal {
            since: now,
            ..Journal::default()
        }
    }

    /// Anota as tabelas mudadas em `now` e esquece o que passou da janela.
    pub fn record(&mut self, now: u64, tables: &[String]) {
        self.entries
            .extend(tables.iter().map(|table| (now, table.clone())));
        self.prune(now);
    }

    /// Esquece as mudanças de mais de 30 dias; o registro passa a cobrir só a janela.
    pub fn prune(&mut self, now: u64) {
        let oldest = now.saturating_sub(WINDOW_SECS);
        self.entries.retain(|(ts, _)| *ts >= oldest);
        self.since = self.since.max(oldest);
    }

    /// O que mudou depois de `last` (o instante em que o celular ficou atualizado).
    pub fn changed_since(&self, last: Option<u64>, now: u64) -> Catchup {
        let Some(last) = last else {
            return Catchup::Everything;
        };
        if last < self.since || last > now || now.saturating_sub(last) > WINDOW_SECS {
            return Catchup::Everything;
        }
        let tables: BTreeSet<&String> = self
            .entries
            .iter()
            .filter(|(ts, _)| *ts >= last)
            .map(|(_, table)| table)
            .collect();
        if tables.is_empty() {
            Catchup::Nothing
        } else {
            Catchup::Tables(tables.into_iter().cloned().collect())
        }
    }

    pub fn to_json(&self) -> String {
        let entries: Vec<Value> = self
            .entries
            .iter()
            .map(|(ts, table)| json!([ts, table]))
            .collect();
        json!({ "version": 1, "since": self.since, "entries": entries, "digests": self.digests })
            .to_string()
    }

    pub fn parse(text: &str) -> Option<Journal> {
        let value: Value = serde_json::from_str(text).ok()?;
        if value["version"].as_u64() != Some(1) {
            return None;
        }
        let since = value["since"].as_u64()?;
        let entries = value["entries"]
            .as_array()?
            .iter()
            .map(|entry| Some((entry[0].as_u64()?, entry[1].as_str()?.to_string())))
            .collect::<Option<Vec<_>>>()?;
        let digests = value["digests"]
            .as_object()?
            .iter()
            .map(|(table, digest)| Some((table.clone(), digest.as_str()?.to_string())))
            .collect::<Option<BTreeMap<_, _>>>()?;
        Some(Journal {
            since,
            entries,
            digests,
        })
    }

    /// Lê o arquivo; ausente ou estragado, um registro novo a partir de `now`.
    pub fn load(dir: &Path, now: u64) -> Journal {
        std::fs::read_to_string(path(dir))
            .ok()
            .and_then(|text| Journal::parse(&text))
            .unwrap_or_else(|| Journal::starting(now))
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        super::config::write_atomic(&path(dir), self.to_json().as_bytes())
    }
}

fn path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}
