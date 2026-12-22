//! Baixar e apagar os logos dos bancos (Configurações › Bancos). Só a janela do PC chama: o celular só lê os logos
//! (`grao_data::banks`, pelos canais de dados).
//!
//! Os arquivos vêm só de um endereço, o repositório Tgentil/Bancos-em-SVG num commit fixo ([`BASE`]), e só os caminhos
//! de `src/shared/bank-list.json`. Cada um é conferido (`grao_data::banks::check_svg`) antes de ser gravado em
//! `<pasta de dados>/bancos/<id>.svg`, um por vez e de forma atômica: um logo que falhou não apaga o que já estava
//! baixado. Nada disso vai para o backup.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use grao_data::banks::{banks, check_svg, LOGOS_DIR, MAX_SVG};
use serde_json::{json, Value};

pub const DOWNLOAD: &str = "grao:banks.download";
pub const REMOVE: &str = "grao:banks.remove";
pub const CHANNELS: [&str; 2] = [DOWNLOAD, REMOVE];

/// O repositório dos logos, no commit em que a lista foi montada.
const BASE: &str =
    "https://raw.githubusercontent.com/Tgentil/Bancos-em-SVG/fe1d43f0cf379135bd01c987bc147a04fdf48c6d/";
/// Quantos downloads ao mesmo tempo.
const PARALLEL: usize = 6;
/// O tempo máximo de cada arquivo.
const TIMEOUT: Duration = Duration::from_secs(20);

/// O endereço do arquivo `path` (do `bank-list.json`), com cada pedaço do caminho codificado. `None` para um caminho
/// com `..`, `.` ou pedaço vazio.
pub fn url(path: &str) -> Option<String> {
    let parts: Vec<&str> = path.split('/').collect();
    if parts
        .iter()
        .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return None;
    }
    let mut u = reqwest::Url::parse(BASE).ok()?;
    {
        let mut segments = u.path_segments_mut().ok()?;
        segments.pop_if_empty();
        segments.extend(parts);
    }
    Some(u.to_string())
}

/// O que gravar (os que passaram na conferência) e os ids que falharam, na ordem em que vieram.
pub fn summarize(
    results: Vec<(String, Result<Vec<u8>, String>)>,
) -> (Vec<(String, Vec<u8>)>, Vec<String>) {
    let mut good = Vec::new();
    let mut failed = Vec::new();
    for (id, r) in results {
        match r {
            Ok(bytes) if check_svg(&bytes).is_ok() => good.push((id, bytes)),
            _ => failed.push(id),
        }
    }
    (good, failed)
}

fn logos_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(LOGOS_DIR)
}

/// Grava cada logo (arquivo temporário e `rename`), criando a pasta se faltar. Devolve quantos gravou.
pub fn save(data_dir: &Path, good: &[(String, Vec<u8>)]) -> Result<usize, String> {
    let dir = logos_dir(data_dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for (id, bytes) in good {
        let target = dir.join(format!("{id}.svg"));
        let tmp = dir.join(format!("{id}.svg.tmp"));
        std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    }
    Ok(good.len())
}

/// Apaga a pasta dos logos (sem a pasta, nada a fazer).
pub fn remove(data_dir: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(logos_dir(data_dir)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Um arquivo: o corpo, se a resposta é 200 e cabe em [`MAX_SVG`].
async fn fetch(client: &reqwest::Client, path: &str) -> Result<Vec<u8>, String> {
    let url = url(path).ok_or("caminho inválido")?;
    let response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_SVG as u64)
    {
        return Err("grande demais".into());
    }
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    Ok(bytes.to_vec())
}

/// O reqwest daqui não traz o provedor de criptografia (o mesmo arranjo do atualizador), e sem ele nenhum cliente
/// abre: instala o `ring` se ninguém instalou ainda.
pub fn install_crypto() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // O mesmo provedor que o `tauri-plugin-updater` instala neste processo (o primeiro a instalar vale para os
        // dois). Obsoleto desde o rustls 0.23.48 só por não ter algoritmos pós-quânticos; trocar pediria o aws-lc-rs,
        // uma crate nova.
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        let _ = provider.install_default();
    }
}

/// Todos os logos da lista, [`PARALLEL`] por vez, na ordem da lista.
async fn fetch_all() -> Vec<(String, Result<Vec<u8>, String>)> {
    install_crypto();
    let client = match reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(concat!("Grao/", env!("CARGO_PKG_VERSION")))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let why = e.to_string();
            return banks()
                .iter()
                .map(|b| (b.id.clone(), Err(why.clone())))
                .collect();
        }
    };
    let gate = Arc::new(tokio::sync::Semaphore::new(PARALLEL));
    let tasks: Vec<_> = banks()
        .iter()
        .map(|b| {
            let client = client.clone();
            let gate = gate.clone();
            let (id, path) = (b.id.clone(), b.path.clone());
            tauri::async_runtime::spawn(async move {
                let _permit = gate.acquire_owned().await;
                (id, fetch(&client, &path).await)
            })
        })
        .collect();
    let mut out = Vec::with_capacity(tasks.len());
    for (task, b) in tasks.into_iter().zip(banks()) {
        out.push(
            task.await
                .unwrap_or_else(|e| (b.id.clone(), Err(e.to_string()))),
        );
    }
    out
}

/// Os canais de [`CHANNELS`] (fora deles, `None`). Roda num fio do pool bloqueante (o `grao_call`).
pub fn serve(data_dir: &Path, channel: &str, _args: &[Value]) -> Option<Result<Value, String>> {
    match channel {
        DOWNLOAD => {
            let results = tauri::async_runtime::block_on(fetch_all());
            let (good, failed) = summarize(results);
            for id in &failed {
                grao_data::report!("bancos: o logo de {id} não veio");
            }
            Some(save(data_dir, &good).map(|saved| json!({ "saved": saved, "failed": failed })))
        }
        REMOVE => Some(remove(data_dir).map(|()| Value::Null)),
        _ => None,
    }
}

#[cfg(test)]
mod tests;
