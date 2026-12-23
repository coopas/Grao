//! O backend de verdade para as capturas de tela (`npm run capturas`, `tools/capturas/capturar.mjs`), sem Tauri e
//! sem janela: abre o [`Api`] do `grao-data` numa pasta descartável e atende os canais pela entrada e saída padrão,
//! uma linha JSON por chamada. Nenhuma porta, nenhuma rede.
//!
//! Só existe como exemplo da crate `grao` (`cargo build --example capturas`): nada disto entra no executável do
//! app nem no instalador.
//!
//! Uso: `capturas <pasta> <agora>`
//!   <pasta>  caminho absoluto de uma pasta `grao-capturas-*` vazia, dentro da pasta temporária do sistema
//!            (qualquer outra é recusada, com código 3: nunca a pasta de dados de verdade)
//!   <agora>  a hora local parada do relógio, `AAAA-MM-DDTHH:MM:SS`
//!
//! Entrada: `{"id": n, "channel": "grao:…", "args": "<a lista de argumentos como texto JSON>"}` por linha, como o
//! comando `grao_call` da casca recebe da ponte (`src/bridge/tauri.ts`). Saída: `{"id": n, "ok": true, "value": …}`
//! (o que a promessa resolve) ou `{"id": n, "ok": false, "error": "…"}` (a mensagem com que ela rejeita). Fim da
//! entrada: fecha o banco e sai.

use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use grao_data::clock::FixedClock;
use grao_data::invest::rates::store_payload;
use grao_data::ipc::envelope::{plain_error, GENERIC};
use grao_data::ipc::guards::title_bar_state;
use grao_data::ipc::{has_envelope, Api, BackupUi, SaveKind};
use serde_json::{json, Value};

/// O começo do nome da pasta descartável que `capturar.mjs` cria (`mkdtemp`).
const ROOT_PREFIX: &str = "grao-capturas-";
/// O canal que no app é da casca, não do `Api` (a cor da barra nativa): aqui só a guarda.
const TITLE_BAR: &str = "grao:window.titleBar";
/// Só daqui: as taxas do CDI inventadas pela semente, no formato do Banco Central (no app, quem busca é a casca).
const CDI: &str = "capturas:cdi";

/// Sem diálogos nem janela: salvar e abrir respondem "cancelou"; abrir pasta e recarregar não fazem nada.
struct NoUi;

impl BackupUi for NoUi {
    fn choose_save_path(&self, _kind: SaveKind, _suggested_name: &str) -> Option<PathBuf> {
        None
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        None
    }
    fn open_folder(&self, _path: &Path) {}
    fn reload(&self) {}
}

/// A pasta é descartável: caminho absoluto, nome `grao-capturas-*`, dentro da pasta temporária do sistema (sem ser
/// ela), existe e está vazia.
fn throwaway(dir: &Path, temp: &Path) -> Result<(), String> {
    if !dir.is_absolute() {
        return Err(format!("{} não é um caminho absoluto", dir.display()));
    }
    let named = dir
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with(ROOT_PREFIX));
    if !named {
        return Err(format!("{} não é uma pasta {ROOT_PREFIX}*", dir.display()));
    }
    let canonical =
        |p: &Path| fs::canonicalize(p).map_err(|e| format!("{} não se resolve: {e}", p.display()));
    let (dir_c, temp_c) = (canonical(dir)?, canonical(temp)?);
    if dir_c == temp_c || !dir_c.starts_with(&temp_c) {
        return Err(format!(
            "{} não fica dentro da pasta temporária {}",
            dir.display(),
            temp.display()
        ));
    }
    let mut entries = fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if entries.next().is_some() {
        return Err(format!("{} não está vazia", dir.display()));
    }
    Ok(())
}

/// Uma chamada, como o `serve` da casca depois de conferir a origem: lê os argumentos e despacha.
fn serve(api: &Api, channel: &str, args_json: &str) -> Result<Value, String> {
    let Ok(args) = serde_json::from_str::<Vec<Value>>(args_json) else {
        return if has_envelope(channel) {
            Ok(json!({ "ok": false, "error": GENERIC }))
        } else {
            Err(GENERIC.to_string())
        };
    };
    if channel == TITLE_BAR {
        title_bar_state(args.first()).map_err(|e| plain_error(&e))?;
        return Ok(Value::Null);
    }
    if channel == CDI {
        let text = |i: usize| args.get(i).and_then(Value::as_str).unwrap_or_default();
        let stored = api
            .with_host(|host| {
                host.db()
                    .map(|db| store_payload(db, text(0), text(1), text(2)))
            })
            .and_then(Result::ok)
            .and_then(Result::ok);
        return stored
            .map(|s| json!(s.added))
            .ok_or_else(|| "taxas recusadas".to_string());
    }
    api.call(channel, &args)
}

fn answer(line: &str, api: &Api) -> Value {
    let request: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return json!({ "id": null, "ok": false, "error": format!("linha ilegível: {e}") })
        }
    };
    let id = request["id"].clone();
    let (Some(channel), Some(args)) = (request["channel"].as_str(), request["args"].as_str())
    else {
        return json!({ "id": id, "ok": false, "error": "faltam channel e args" });
    };
    match serve(api, channel, args) {
        Ok(value) => json!({ "id": id, "ok": true, "value": value }),
        Err(error) => json!({ "id": id, "ok": false, "error": error }),
    }
}

fn main() {
    if !cfg!(debug_assertions) {
        eprintln!("capturas: só em build de depuração");
        std::process::exit(3);
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [dir, now] = args.as_slice() else {
        eprintln!("uso: capturas <pasta grao-capturas-* vazia> <AAAA-MM-DDTHH:MM:SS>");
        std::process::exit(3);
    };
    let dir = PathBuf::from(dir);
    if let Err(why) = throwaway(&dir, &std::env::temp_dir()) {
        eprintln!("capturas: pasta recusada: {why}");
        std::process::exit(3);
    }
    let Some(clock) = FixedClock::at(now) else {
        eprintln!("capturas: hora inválida: {now}");
        std::process::exit(3);
    };

    let api = Api::new(dir.join("dados"), Arc::new(clock), Arc::new(NoUi));
    api.start();

    let stdout = io::stdout();
    let mut out = stdout.lock();
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = answer(&line, &api);
        if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
            break;
        }
    }
    api.close();
}
