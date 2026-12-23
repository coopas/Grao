//! A busca do CDI contra um servidor de mentira em 127.0.0.1 (nunca a rede de verdade) e uma pasta descartável.

use super::*;
use grao_data::clock::FixedClock;
use grao_data::ipc::{BackupUi, SaveKind};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize};

struct NoUi;
impl BackupUi for NoUi {
    fn choose_save_path(&self, _: SaveKind, _: &str) -> Option<PathBuf> {
        None
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        None
    }
    fn open_folder(&self, _: &Path) {}
    fn reload(&self) {}
}

/// Responde cada pedido com o próximo item (o último se repete) e guarda as linhas de pedido.
fn server(answers: Vec<(u16, &'static str, String)>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    std::thread::spawn(move || {
        for (n, stream) in listener.incoming().enumerate() {
            let Ok(mut stream) = stream else { return };
            let mut request = Vec::new();
            let mut part = [0u8; 1024];
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                match stream.read(&mut part) {
                    Ok(k) if k > 0 => request.extend_from_slice(&part[..k]),
                    _ => break,
                }
            }
            log.lock()
                .unwrap()
                .push(String::from_utf8_lossy(&request).into_owned());
            let (status, headers, body) = &answers[n.min(answers.len() - 1)];
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (base, seen)
}

struct App {
    api: Arc<Api>,
    dir: PathBuf,
    notices: Arc<AtomicUsize>,
    account: Value,
}

impl App {
    /// Um CDB com um aporte em 04/12/2026 (sexta); hoje é 09/12.
    fn new() -> App {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-shell-cdi-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let clock = Arc::new(FixedClock::at("2026-12-09T09:00:00").unwrap());
        let api = Arc::new(Api::new(dir.clone(), clock, Arc::new(NoUi)));
        api.start();
        let mut app = App {
            api,
            dir,
            notices: Arc::default(),
            account: Value::Null,
        };
        app.account = app.call(
            "grao:investments.link",
            json!([{ "name": "CDB", "profile": { "product": "cdb", "liquidity": "diaria", "cdiBp": 10000 },
                "lots": [{ "acquiredOn": "2026-12-04", "costCents": 100_000 }] }]),
        )["accountId"]
            .clone();
        app
    }
    fn call(&self, channel: &str, args: Value) -> Value {
        let v = self.api.call(channel, args.as_array().unwrap()).unwrap();
        assert_ne!(v["ok"], false, "{v}");
        v.get("value").cloned().unwrap_or(v)
    }
    fn rates(&self, base: &str) -> Arc<Rates> {
        let n = self.notices.clone();
        let notify = Arc::new(move || {
            n.fetch_add(1, Ordering::SeqCst);
        });
        Rates::with(
            self.api.clone(),
            true,
            notify,
            base.into(),
            Duration::from_millis(1),
        )
    }
    fn status(&self) -> Value {
        self.call("grao:rates.status", json!([]))
    }
}

impl Drop for App {
    fn drop(&mut self) {
        self.api.close();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn day(list: &[(&str, &str)]) -> String {
    let items: Vec<Value> = list
        .iter()
        .map(|(d, v)| json!({ "data": d, "valor": v }))
        .collect();
    json!(items).to_string()
}

const JSON: &str = "Content-Type: application/json\r\n";

#[test]
fn busca_grava_avisa_e_so_manda_serie_e_datas() {
    let app = App::new();
    let body = day(&[
        ("04/12/2026", "13.65"),
        ("07/12/2026", "13.65"),
        ("08/12/2026", "13.65"),
    ]);
    let (base, seen) = server(vec![(200, JSON, body)]);
    let rates = app.rates(&base);
    assert_eq!(
        rates.refresh(false),
        json!({ "state": "ok", "added": 3, "revised": 0 })
    );
    assert_eq!(app.notices.load(Ordering::SeqCst), 1);
    let s = app.status();
    assert_eq!(
        (&s["lastRateDate"], &s["missingDates"]),
        (&json!("2026-12-08"), &json!([]))
    );
    assert!(s["fetchedAt"].is_string());
    let request = seen.lock().unwrap()[0].clone();
    assert!(request.starts_with(
        "GET /dados/serie/bcdata.sgs.4389/dados?formato=json&dataInicial=04/12/2026&dataFinal=09/12/2026 HTTP/1.1"
    ), "{request}");
    assert!(request.to_lowercase().contains("user-agent: grao/"));
    assert!(!request.contains("CDB") && !request.contains("100"));
    // De novo, igual: nada muda e ninguém é avisado.
    assert_eq!(rates.refresh(false)["added"], 0);
    assert_eq!(app.notices.load(Ordering::SeqCst), 1);
}

/// T06: 429 respeita a espera, 5xx tenta de novo, no máximo três vezes; 400 não insiste; HTML e vazio não apagam.
#[test]
fn falhas_tentam_no_maximo_tres_vezes_e_nao_apagam() {
    let app = App::new();
    let good = day(&[("04/12/2026", "13.65")]);
    let (base, seen) = server(vec![
        (429, "Retry-After: 0\r\n", String::new()),
        (503, "", String::new()),
        (200, JSON, good),
    ]);
    assert_eq!(app.rates(&base).refresh(false)["state"], "ok");
    assert_eq!(seen.lock().unwrap().len(), 3);
    let kept = app.status();
    for (answer, state, tries) in [
        ((500, "", String::new()), "sem-rede", 3),
        ((429, "Retry-After: 3600\r\n", String::new()), "sem-rede", 1),
        ((400, JSON, "{}".to_string()), "recusado", 1),
        ((404, "", "<html>".to_string()), "recusado", 1),
        (
            (200, "", "<html>manutenção</html>".to_string()),
            "recusado",
            1,
        ),
        (
            (302, "Location: http://127.0.0.1:1/\r\n", String::new()),
            "recusado",
            1,
        ),
    ] {
        let (base, seen) = server(vec![answer]);
        assert_eq!(
            app.rates(&base).refresh(false),
            json!({ "state": state, "added": 0, "revised": 0 })
        );
        assert_eq!(seen.lock().unwrap().len(), tries, "{state}");
        assert_eq!(app.status(), kept);
    }
    // Sem servidor nenhum.
    assert_eq!(
        app.rates("http://127.0.0.1:1").refresh(false)["state"],
        "sem-rede"
    );
    assert_eq!(app.status(), kept);
}

#[test]
fn intervalo_sem_taxa_nao_e_erro() {
    let app = App::new();
    let (base, _) = server(vec![(
        404,
        JSON,
        r#"{"error":"Value(s) not found"}"#.into(),
    )]);
    assert_eq!(
        app.rates(&base).refresh(false),
        json!({ "state": "ok", "added": 0, "revised": 0 })
    );
    assert_eq!(app.status()["missingDates"].as_array().unwrap().len(), 3);
}

#[test]
fn sem_cdi_desligado_ou_na_fumaca_nada_vai_a_rede() {
    let app = App::new();
    let (base, seen) = server(vec![(200, JSON, "[]".into())]);
    app.call("grao:settings.set", json!(["atualizarCdi", "nao"]));
    assert_eq!(app.rates(&base).refresh(false)["state"], "desligado");
    let offline = Rates::with(
        app.api.clone(),
        false,
        Arc::new(|| {}),
        base.clone(),
        Duration::ZERO,
    );
    assert_eq!(offline.refresh(true)["state"], "desligado");
    app.call("grao:investments.toManual", json!([app.account]));
    assert_eq!(app.rates(&base).refresh(true)["state"], "nada");
    assert!(seen.lock().unwrap().is_empty());
}
