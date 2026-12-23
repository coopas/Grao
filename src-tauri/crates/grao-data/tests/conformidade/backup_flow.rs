//! Os fluxos de backup e de recuperação (`conformance/transcripts/backup-*.json`, `"source": "fluxo de backup"`)
//! refeitos pela entrada única da casca ([`Api`]), com uma `BackupUi` falsa e pastas descartáveis no lugar de
//! `{{DATA}}` e `{{OUT}}` (README das fixtures, "Replay conforme"). E a cobertura: todo canal de
//! `src/bridge/tauri.ts` (a forma de `window.grao` de `src/shared/api.ts`), menos os da casca, é refeito em Rust.

use crate::comum;

use chrono::TimeZone;
use comum::json_eq;
use comum::replay::{dump_difference, steps, thread_clock_during, TempDir};
use grao_data::clock::{Clock, FixedClock};
use grao_data::data_host::UNEXPECTED_DETAIL;
use grao_data::db::dump::dump;
use grao_data::ipc::handlers::DATA_CHANNELS;
use grao_data::ipc::{Api, BackupUi, SaveKind, BACKUP_CHANNELS};
use grao_data::startup::DETAIL;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// A `BackupUi` falsa: o que os diálogos devolvem e o que ela viu durante a chamada.
#[derive(Default)]
struct FakeUi {
    next_save: Mutex<Option<PathBuf>>,
    next_open: Mutex<Option<PathBuf>>,
    events: Mutex<Map<String, Value>>,
}

impl FakeUi {
    fn event(&self, key: &str, v: Value) {
        self.events.lock().unwrap().insert(key.to_string(), v);
    }
}

impl BackupUi for FakeUi {
    fn choose_save_path(&self, kind: SaveKind, suggested_name: &str) -> Option<PathBuf> {
        let kind = match kind {
            SaveKind::Backup => "backup",
            SaveKind::Csv => "csv",
        };
        self.event("saveAsked", json!({ "kind": kind, "name": suggested_name }));
        self.next_save.lock().unwrap().clone()
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        self.event("openAsked", json!(true));
        self.next_open.lock().unwrap().clone()
    }
    fn open_folder(&self, path: &Path) {
        self.event("opened", json!(path.to_string_lossy()));
    }
    fn reload(&self) {
        self.event("reloaded", json!(true));
    }
}

/// Os marcadores e as pastas de verdade.
struct Places {
    data: PathBuf,
    out: PathBuf,
    files: PathBuf,
}

impl Places {
    /// `{{DATA}}/x/y` → caminho de verdade, com o separador do sistema.
    fn path(&self, p: &str) -> PathBuf {
        let s = p
            .replacen("{{DATA}}", &self.data.to_string_lossy(), 1)
            .replacen("{{OUT}}", &self.out.to_string_lossy(), 1)
            .replacen("{{FILES}}", &self.files.to_string_lossy(), 1);
        PathBuf::from(
            s.split('/')
                .collect::<Vec<_>>()
                .join(std::path::MAIN_SEPARATOR_STR),
        )
    }

    /// `untok` do replay TS: textos com marcador viram caminhos; listas, item a item; objetos ficam.
    fn untok(&self, v: &Value) -> Value {
        match v {
            Value::String(s) if s.contains("{{") => json!(self.path(s).to_string_lossy()),
            Value::Array(a) => Value::Array(a.iter().map(|x| self.untok(x)).collect()),
            other => other.clone(),
        }
    }

    /// `tok` do replay TS: caminhos de verdade (com `\` ou `/`) viram marcadores, e então `\` vira `/`.
    fn tok(&self, v: &Value) -> Value {
        match v {
            Value::String(s) => {
                let mut s = s.clone();
                for (real, mark) in [
                    (&self.data, "{{DATA}}"),
                    (&self.out, "{{OUT}}"),
                    (&self.files, "{{FILES}}"),
                ] {
                    let r = real.to_string_lossy();
                    s = s
                        .replace(r.as_ref(), mark)
                        .replace(&r.replace('\\', "/"), mark);
                }
                if s.contains("{{") {
                    s = s.replace('\\', "/");
                }
                Value::String(s)
            }
            Value::Array(a) => Value::Array(a.iter().map(|x| self.tok(x)).collect()),
            Value::Object(o) => {
                Value::Object(o.iter().map(|(k, x)| (k.clone(), self.tok(x))).collect())
            }
            other => other.clone(),
        }
    }
}

/// Hora local `AAAA-MM-DDTHH:MM:SS` → instante (o `parseLocal` do TS).
fn local_time(at: &str) -> std::time::SystemTime {
    let n = grao_data::clock::LocalNow::parse(at).unwrap();
    let (y, m, d) = (&n.date[..4], &n.date[5..7], &n.date[8..]);
    let t = chrono::Local
        .with_ymd_and_hms(
            y.parse().unwrap(),
            m.parse().unwrap(),
            d.parse().unwrap(),
            n.hour.into(),
            n.minute.into(),
            n.second.into(),
        )
        .single()
        .unwrap();
    std::time::SystemTime::from(t)
}

/// Os nomes da pasta na ordem do `sort()` do JavaScript (unidades UTF-16); pasta que não existe: nenhum.
fn list(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .map(|r| {
            r.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    v.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    v
}

/// O que o replay de um fluxo achou.
#[derive(Default)]
struct Report {
    steps: usize,
    calls: usize,
    dumps: usize,
    fs: usize,
    skipped: usize,
    channels: Vec<String>,
    problems: Vec<String>,
}

fn replay_flow(name: &str, report: &mut Report) {
    let t = comum::replay::transcript(name);
    assert_eq!(t["source"], "fluxo de backup", "{name}");
    let root = TempDir::new("t12-fluxo");
    let places = Places {
        data: root.path().join("dados"),
        out: root.path().join("fora"),
        files: comum::conformance_dir().join("files"),
    };
    fs::create_dir_all(&places.data).unwrap();
    fs::create_dir_all(&places.out).unwrap();
    let clock = Arc::new(FixedClock::at("2026-12-08T12:00:00").unwrap());
    let ui = Arc::new(FakeUi::default());
    let mut api: Option<Api> = None;
    for (i, s) in steps(&t).iter().enumerate() {
        report.steps += 1;
        let at = format!("{name} passo {i}");
        let op = s["op"].as_str().unwrap();
        match op {
            "start" | "restart" => {
                let now = s["now"].as_str().unwrap();
                clock.set(now).unwrap();
                if let Some(old) = api.take() {
                    old.close();
                }
                let fresh = Api::new(places.data.clone(), clock.clone(), ui.clone());
                thread_clock_during(now, || fresh.start());
                api = Some(fresh);
            }
            "stop" => {
                if let Some(old) = api.take() {
                    old.close();
                }
            }
            "ui" => {
                let pick = |k: &str| s[k].as_str().map(|p| places.path(p));
                *ui.next_save.lock().unwrap() = pick("nextSave");
                *ui.next_open.lock().unwrap() = pick("nextOpen");
            }
            "fs" => {
                report.fs += 1;
                if let Some(c) = s.get("copy") {
                    let to = places.path(c["to"].as_str().unwrap());
                    fs::create_dir_all(to.parent().unwrap()).unwrap();
                    fs::copy(places.path(c["from"].as_str().unwrap()), &to).unwrap();
                    comum::replay::restamp_future(&to);
                } else if let Some(paths) = s.get("touch") {
                    let when = local_time(s["at"].as_str().unwrap());
                    for p in paths.as_array().unwrap() {
                        let touched = fs::OpenOptions::new()
                            .write(true)
                            .open(places.path(p.as_str().unwrap()))
                            .and_then(|f| {
                                f.set_times(
                                    fs::FileTimes::new().set_accessed(when).set_modified(when),
                                )
                            });
                        if let Err(e) = touched {
                            report.problems.push(format!("{at}: touch {p}: {e}"));
                        }
                    }
                } else if let Some(p) = s.get("write") {
                    fs::write(
                        places.path(p.as_str().unwrap()),
                        s["text"].as_str().unwrap(),
                    )
                    .unwrap();
                } else if let Some(p) = s.get("remove") {
                    let p = places.path(p.as_str().unwrap());
                    if p.exists() {
                        fs::remove_file(p).unwrap();
                    }
                } else if let Some(p) = s.get("exists") {
                    let got = places.path(p.as_str().unwrap()).exists();
                    if json!(got) != s["result"] {
                        report.problems.push(format!("{at}: exists {p}: {got}"));
                    }
                } else if let Some(p) = s.get("list") {
                    let got =
                        comum::replay::as_recorded(&json!(list(&places.path(p.as_str().unwrap()))));
                    if !json_eq(&got, &s["result"]) {
                        report.problems.push(format!(
                            "{at}: list {p}: esperado {} obtido {got}",
                            s["result"]
                        ));
                    }
                } else {
                    report
                        .problems
                        .push(format!("{at}: passo fs desconhecido {s}"));
                }
            }
            "call" => {
                report.calls += 1;
                let channel = s["channel"].as_str().unwrap();
                if !report.channels.iter().any(|c| c == channel) {
                    report.channels.push(channel.to_string());
                }
                let Some(a) = &api else {
                    report
                        .problems
                        .push(format!("{at}: chamada sem o app aberto"));
                    continue;
                };
                let now = s["now"].as_str().unwrap();
                clock.set(now).unwrap();
                ui.events.lock().unwrap().clear();
                let args: Vec<Value> = s["args"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| places.untok(x))
                    .collect();
                let got = thread_clock_during(now, || a.call(channel, &args));
                let mut mine = match got {
                    Ok(v) => json!({ "result": comum::replay::as_recorded(&places.tok(&v)) }),
                    Err(m) => json!({ "threw": places.tok(&json!(m)) }),
                };
                for (k, v) in ui.events.lock().unwrap().iter() {
                    mine[k] = places.tok(v);
                }
                let theirs: Map<String, Value> = s
                    .as_object()
                    .unwrap()
                    .iter()
                    .filter(|(k, _)| !["op", "channel", "args", "now"].contains(&k.as_str()))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                let theirs = Value::Object(theirs);
                if !json_eq(&mine, &theirs) {
                    let cut = |v: &Value| v.to_string().chars().take(600).collect::<String>();
                    report.problems.push(format!(
                        "{at} {channel}: esperado {} obtido {}",
                        cut(&theirs),
                        cut(&mine)
                    ));
                }
            }
            "dump" => {
                report.dumps += 1;
                let got = api.as_ref().and_then(|a| {
                    a.with_host(|h| {
                        if h.failure_reason().is_some() {
                            return None;
                        }
                        h.db().map(|db| dump(db.conn(), false).unwrap())
                    })
                });
                match got {
                    None => report
                        .problems
                        .push(format!("{at}: retrato sem o banco aberto")),
                    Some(d) => {
                        if let Some(diff) = dump_difference(&d, &s["tables"]) {
                            report.problems.push(format!("{at}: retrato: {diff}"));
                        }
                    }
                }
            }
            other => {
                report.skipped += 1;
                report
                    .problems
                    .push(format!("{at}: passo desconhecido {other}"));
            }
        }
    }
    if let Some(a) = api.take() {
        a.close();
    }
}

/// Os `backup-*.json`.
fn flows() -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(comum::conformance_dir().join("transcripts"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("backup-") && n.ends_with(".json"))
        .map(|n| n.trim_end_matches(".json").to_string())
        .collect();
    v.sort();
    v
}

fn replay_all() -> Report {
    let mut report = Report::default();
    for name in flows() {
        replay_flow(&name, &mut report);
    }
    report
}

#[test]
fn fluxos_de_backup_e_recuperacao_iguais_aos_do_ts() {
    let names = flows();
    assert!(names.len() >= 5, "{names:?}");
    let r = replay_all();
    eprintln!(
        "fluxos: {} roteiros, {} passos, {} chamadas, {} retratos, {} passos de arquivo, {} pulados, {} divergências",
        names.len(),
        r.steps,
        r.calls,
        r.dumps,
        r.fs,
        r.skipped,
        r.problems.len()
    );
    assert!(r.problems.is_empty(), "{}", r.problems.join("\n"));
    assert_eq!(r.skipped, 0);
}

#[test]
fn todo_canal_de_backup_foi_exercitado() {
    let r = replay_all();
    let mut seen: Vec<&str> = BACKUP_CHANNELS
        .iter()
        .copied()
        .filter(|c| r.channels.iter().any(|s| s == c))
        .collect();
    seen.sort();
    let mut all = BACKUP_CHANNELS.to_vec();
    all.sort();
    assert_eq!(seen, all);
}

/// Os canais que a ponte (`src/bridge/build.ts`, a forma de `window.grao` de `src/shared/api.ts`, usada pela ponte do
/// Tauri e pela do celular) chama: `call('<grupo>.<método>'`.
fn bridge_channels() -> Vec<String> {
    let bridge =
        fs::read_to_string(comum::conformance_dir().join("../src/bridge/build.ts")).unwrap();
    let mut out: Vec<String> = Vec::new();
    for piece in bridge.split("call('").skip(1) {
        if let Some(end) = piece.find('\'') {
            let c = format!("grao:{}", &piece[..end]);
            if !out.contains(&c) {
                out.push(c);
            }
        }
    }
    out.sort();
    out
}

#[test]
fn todo_canal_da_api_menos_os_da_casca_e_refeito_em_rust() {
    // Os de dados são refeitos em `transcripts.rs` (que confere que todos os 46 foram); os de backup aqui.
    let mut rust: Vec<String> = DATA_CHANNELS
        .iter()
        .chain(BACKUP_CHANNELS.iter())
        .chain(grao_data::banks::BANK_CHANNELS.iter())
        .map(|c| c.to_string())
        .collect();
    // Da casca: a barra de título, o relato de erros, o servidor local e baixar/apagar os logos dos bancos e buscar o CDI.
    for shell in [
        "grao:window.titleBar",
        "grao:log.report",
        "grao:lan.status",
        "grao:lan.setEnabled",
        "grao:lan.rotateToken",
        "grao:banks.download",
        "grao:banks.remove",
        "grao:rates.refresh",
    ] {
        rust.push(shell.to_string());
    }
    rust.sort();
    assert_eq!(bridge_channels(), rust);
    // A entrada única atende todos menos o da casca.
    let ui = Arc::new(FakeUi::default());
    let clock: Arc<dyn Clock> = Arc::new(FixedClock::at("2026-12-08T12:00:00").unwrap());
    let dir = TempDir::new("t12-canais");
    let api = Api::new(dir.path().join("dados"), clock, ui);
    assert_eq!(
        api.call("grao:window.titleBar", &[json!("normal")]),
        Err("Canal desconhecido: grao:window.titleBar".to_string())
    );
    // A leitura dos logos é do núcleo (sem logos baixados: nenhum); baixar é da casca.
    assert_eq!(api.call("grao:banks.available", &[]), Ok(json!([])));
    assert_eq!(
        api.call("grao:banks.logo", &[json!("nubank")]),
        Ok(Value::Null)
    );
    assert_eq!(
        api.call("grao:banks.download", &[]),
        Err("Canal desconhecido: grao:banks.download".to_string())
    );
}

#[test]
fn detalhes_da_recuperacao_iguais_aos_do_ts() {
    let m = comum::conformance_json("golden/messages.json");
    let d = &m["DETAIL"];
    let pairs = [
        ("damaged", DETAIL.damaged),
        ("notGrao", DETAIL.not_grao),
        ("wrongShape", DETAIL.wrong_shape),
        ("missing", DETAIL.missing),
        ("inaccessible", DETAIL.inaccessible),
        ("readOnly", DETAIL.read_only),
        ("diskFull", DETAIL.disk_full),
        ("newer", DETAIL.newer),
        ("migration", DETAIL.migration),
        ("noSafetyCopy", DETAIL.no_safety_copy),
    ];
    for (k, v) in pairs {
        assert_eq!(d[k], json!(v), "DETAIL.{k}");
    }
    assert_eq!(d.as_object().unwrap().len(), pairs.len());
    assert_eq!(m["UNEXPECTED_DETAIL"], json!(UNEXPECTED_DETAIL));
    assert_eq!(
        m["NOT_GRAO_SHAPE"],
        json!(grao_data::backup::import::NOT_GRAO_SHAPE)
    );
}
