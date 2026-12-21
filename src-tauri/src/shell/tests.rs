use super::*;
use grao_data::clock::FixedClock;
use grao_data::ipc::handlers::DATA_CHANNELS;
use grao_data::ipc::{SaveKind, BACKUP_CHANNELS};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

/// "Diálogos" de teste: salvar responde um caminho dentro da pasta de dados (que o backup recusa com uma guarda),
/// abrir cancela. Nunca abre nada.
struct TestUi {
    save_to: PathBuf,
}

impl BackupUi for TestUi {
    fn choose_save_path(&self, _: SaveKind, name: &str) -> Option<PathBuf> {
        Some(self.save_to.join(name))
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        None
    }
    fn open_folder(&self, _: &Path) {}
    fn reload(&self) {}
}

/// Uma pasta de dados descartável (nunca a de verdade).
struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-casca-{name}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn api(dir: &Temp, started: bool) -> Api {
    let clock = Arc::new(FixedClock::at("2026-12-08T12:00:00").unwrap());
    let api = Api::new(
        dir.0.clone(),
        clock,
        Arc::new(TestUi {
            save_to: dir.0.clone(),
        }),
    );
    if started {
        api.start();
    }
    api
}

fn app_url() -> Url {
    // A origem que o Tauri usa neste sistema.
    let page = if cfg!(windows) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    };
    Url::parse(page).unwrap()
}

/// O comando chamado pela janela do app, sem barra de título.
fn call(api: &Api, channel: &str, args_json: &str) -> Result<Value, String> {
    let url = app_url();
    let caller = Caller {
        label: MAIN,
        url: Some(&url),
    };
    serve(&caller, None, channel, args_json, api, |_, _| {
        panic!("barra de título fora de hora")
    })
}

#[test]
fn origem_nao_autorizada_e_recusada_antes_de_tudo() {
    let dir = Temp::new("origem");
    let api = api(&dir, true);
    let app = app_url();
    let evil = Url::parse("https://exemplo.com/").unwrap();
    let dev = Url::parse("http://localhost:5173/").unwrap();
    for (label, url, dev_url) in [
        ("outra", Some(&app), None),
        (MAIN, Some(&evil), None),
        (MAIN, None, None),
        (MAIN, Some(&dev), None),
        ("outra", Some(&dev), Some("http://localhost:5173")),
    ] {
        let caller = Caller { label, url };
        let answer = serve(
            &caller,
            dev_url,
            "grao:window.titleBar",
            "[\"scrim\"]",
            &api,
            |_, _| panic!("a barra não muda para quem não é o app"),
        );
        assert_eq!(answer, Err(NOT_TRUSTED.to_string()), "{label} {url:?}");
        // Nem argumento ilegível passa da conferência de origem.
        assert_eq!(
            serve(
                &caller,
                dev_url,
                "grao:accounts.create",
                "lixo",
                &api,
                |_, _| {}
            ),
            Err(NOT_TRUSTED.to_string())
        );
    }
    // Com o devUrl (depuração), a página do servidor do Vite é o app.
    let caller = Caller {
        label: MAIN,
        url: Some(&dev),
    };
    assert_eq!(
        serve(
            &caller,
            Some("http://localhost:5173"),
            "grao:accounts.list",
            "[]",
            &api,
            |_, _| {}
        ),
        Ok(json!([]))
    );
    api.close();
}

#[test]
fn canal_de_dados_responde_do_banco_de_verdade() {
    let dir = Temp::new("dados");
    let api = api(&dir, true);
    assert_eq!(call(&api, "grao:recovery.status", "[]"), Ok(Value::Null));
    assert_eq!(call(&api, "grao:accounts.list", "[]"), Ok(json!([])));
    // `settings.set` resolve `null` (o renderizador não lê o valor).
    assert_eq!(
        call(&api, "grao:settings.set", r#"["reduzirMovimento","true"]"#),
        Ok(Value::Null)
    );
    assert_eq!(
        call(&api, "grao:settings.get", r#"["reduzirMovimento"]"#),
        Ok(json!("true"))
    );
    // `undefined` no meio chega como `null` (a guarda decide, como faria com o `undefined`).
    let created = call(
        &api,
        "grao:accounts.create",
        r#"[{"name":"Conta","type":"corrente","initialBalanceCents":0}]"#,
    )
    .unwrap();
    assert_eq!(created["ok"], json!(true), "{created}");
    assert_eq!(
        call(&api, "grao:categories.remove", "[9999,null]").map(|v| v["ok"].clone()),
        call(&api, "grao:categories.remove", "[9999]").map(|v| v["ok"].clone())
    );
    // Canal que não existe: a frase do Api.
    assert_eq!(
        call(&api, "grao:nada", "[]"),
        Err("Canal desconhecido: grao:nada".to_string())
    );
    api.close();
}

#[test]
fn argumentos_ilegiveis_viram_a_resposta_generica_do_canal() {
    let dir = Temp::new("ilegivel");
    let api = api(&dir, true);
    let deep = format!("[{}0{}]", "[".repeat(200), "]".repeat(200));
    let unreadable = [
        r#"["\ud800"]"#.to_string(),
        r#"["a\udc00b"]"#.to_string(),
        "[1e400]".to_string(),
        "[-1e400]".to_string(),
        deep,
        "{}".to_string(),
        "\"x\"".to_string(),
        "lixo".to_string(),
        String::new(),
        "[1,]".to_string(),
    ];
    for args in &unreadable {
        // Canal simples: rejeita com a frase genérica.
        for channel in [
            "grao:accounts.list",
            "grao:settings.set",
            "grao:window.titleBar",
            "grao:backup.pick",
            "grao:recovery.status",
        ] {
            assert_eq!(
                call(&api, channel, args),
                Err(GENERIC.to_string()),
                "{channel} {args:.40}"
            );
        }
        // Canal com envelope: resolve `{ ok: false }` com a frase genérica (o mesmo que o `callApi` da tela faria
        // com uma rejeição).
        for channel in [
            "grao:accounts.create",
            "grao:transactions.update",
            "grao:backup.import",
            "grao:recovery.restore",
        ] {
            assert_eq!(
                call(&api, channel, args),
                Ok(json!({ "ok": false, "error": GENERIC })),
                "{channel} {args:.40}"
            );
        }
    }
    // Nada mudou no banco.
    assert_eq!(call(&api, "grao:accounts.list", "[]"), Ok(json!([])));
    api.close();
}

#[test]
fn barra_de_titulo_e_da_casca() {
    let dir = Temp::new("barra");
    let api = api(&dir, true);
    let url = app_url();
    let caller = Caller {
        label: MAIN,
        url: Some(&url),
    };
    let mut seen = None;
    assert_eq!(
        serve(
            &caller,
            None,
            "grao:window.titleBar",
            r#"["scrim-reduced"]"#,
            &api,
            |s, _| seen = Some(s)
        ),
        Ok(Value::Null)
    );
    assert_eq!(seen, Some(TitleBarState::ScrimReduced));
    for bad in [r#"["roxo"]"#, "[]", "[null]", "[1]"] {
        let answer = serve(&caller, None, "grao:window.titleBar", bad, &api, |_, _| {
            panic!("estado inválido não muda a barra")
        });
        assert_eq!(
            answer,
            Err("Dados inválidos: faixa da janela.".to_string()),
            "{bad}"
        );
    }
    api.close();
}

/// A barra de título é da casca e rejeita (sem envelope); a lista dos outros vem do `grao-data`
/// (`ipc::has_envelope`, conferida lá contra o que cada canal responde).
#[test]
fn barra_de_titulo_nao_tem_envelope() {
    assert!(!has_envelope(TITLE_BAR));
}

/// `src/bridge/channels.json` (o mapa método → canal da ponte, conferido também no Vitest) tem exatamente os canais
/// que o backend atende: os de dados, os de backup e recuperação, e os da casca.
#[test]
fn canais_da_ponte_sao_os_do_backend() {
    let text = include_str!("../../../src/bridge/channels.json");
    let map: serde_json::Map<String, Value> = serde_json::from_str(text).unwrap();
    let mut bridge: Vec<&str> = map.values().map(|v| v.as_str().unwrap()).collect();
    let mut backend: Vec<&str> = DATA_CHANNELS
        .iter()
        .chain(BACKUP_CHANNELS.iter())
        .chain(grao_data::banks::BANK_CHANNELS.iter())
        .copied()
        .chain(SHELL_CHANNELS)
        .collect();
    bridge.sort_unstable();
    backend.sort_unstable();
    assert_eq!(
        bridge.len(),
        DATA_CHANNELS.len()
            + BACKUP_CHANNELS.len()
            + grao_data::banks::BANK_CHANNELS.len()
            + SHELL_CHANNELS.len()
    );
    assert_eq!(bridge, backend);
}

/// `backup.listAuto` com a pasta de cópias ilegível (um arquivo no lugar dela): o TS rejeitava com o texto do Node
/// (`ENOTDIR: … scandir '…'`); aqui a rejeição é a frase genérica (`plain_error` do `Api` registra o erro do sistema
/// e devolve `GENERIC`), e a casca não deixa passar outra coisa. Diferença declarada.
#[test]
fn copias_ilegiveis_rejeitam_com_a_frase_generica() {
    let dir = Temp::new("copias");
    let api = api(&dir, true);
    let backups = dir.0.join("backups");
    let _ = std::fs::remove_dir_all(&backups);
    std::fs::write(&backups, b"no lugar da pasta").unwrap();
    assert_eq!(
        call(&api, "grao:backup.listAuto", "[]"),
        Err(GENERIC.to_string())
    );
    api.close();
}

/// A instância única nunca na fumaça nem com uma pasta de dados de teste (traria para a frente a janela do app que o
/// dono está usando); sempre no app de verdade; a fumaça sem pasta de teste é recusada.
#[test]
fn instancia_unica_so_no_app_de_verdade_e_fumaca_so_com_pasta_de_teste() {
    assert_eq!(wants_single_instance(None, false), Ok(true));
    assert_eq!(wants_single_instance(Some("/tmp/t"), false), Ok(false));
    assert_eq!(wants_single_instance(Some("/tmp/t"), true), Ok(false));
    assert_eq!(wants_single_instance(None, true), Err("sem GRAO_USER_DATA"));
}

/// A saída (`will-quit`): a cópia automática do dia, se faltar, e o banco fechado.
#[test]
fn saida_faz_a_copia_do_dia_e_fecha_o_banco() {
    let dir = Temp::new("saida");
    let api = api(&dir, true);
    let created = call(
        &api,
        "grao:accounts.create",
        r#"[{"name":"Conta","type":"corrente","initialBalanceCents":100}]"#,
    )
    .unwrap();
    assert_eq!(created["ok"], json!(true), "{created}");
    let copy = dir.0.join("backups").join("auto-2026-12-08.db");
    assert!(!copy.exists(), "a abertura (banco vazio) não copia");
    let watch = watch::Watch::default();
    on_exit(&watch, &api);
    assert!(copy.exists(), "a saída faz a cópia do dia");
    // Fechado: os canais de dados respondem manutenção.
    assert!(call(&api, "grao:accounts.list", "[]")
        .unwrap_err()
        .contains("manutenção"));
}

/// A instalação de uma atualização: quando o instalador começa, a cópia do dia já está feita e o banco fechado (no
/// Windows o atualizador encerra o processo sem passar pelo `RunEvent::Exit`).
#[test]
fn instalar_so_depois_da_copia_do_dia_e_do_banco_fechado() {
    let dir = Temp::new("instalar");
    let api = api(&dir, true);
    let created = call(
        &api,
        "grao:accounts.create",
        r#"[{"name":"Conta","type":"corrente","initialBalanceCents":100}]"#,
    )
    .unwrap();
    assert_eq!(created["ok"], json!(true), "{created}");
    let copy = dir.0.join("backups").join("auto-2026-12-08.db");
    let watch = watch::Watch::default();
    let closed = ExitOnce::default();
    let mut installed = false;
    let result = update::install_after_closing(
        || {
            closed.run(|| on_exit(&watch, &api));
        },
        || {
            assert!(copy.exists(), "a cópia do dia antes de instalar");
            assert!(
                api.with_host(|h| h.db().is_none()),
                "o banco fechado antes de instalar"
            );
            installed = true;
            Ok(())
        },
    );
    assert_eq!(result, Ok(()));
    assert!(installed);
    // O `Exit` que vem depois (no Linux, o reinício) não refaz a saída.
    assert!(!closed.run(|| panic!("a saída rodou duas vezes")));
}

/// A saída roda uma vez só, venha de onde vier.
#[test]
fn a_saida_roda_uma_vez_so() {
    let once = ExitOnce::default();
    let mut n = 0;
    assert!(once.run(|| n += 1));
    assert!(!once.run(|| n += 1));
    assert_eq!(n, 1);
}

/// O relato da página vira uma linha só, sem controle, cortada; o que não é texto vira `?`.
#[test]
fn relato_da_pagina_vira_uma_linha_curta() {
    assert_eq!(
        log_line(Some(&json!("Erro: x\r\n  em y"))),
        "Erro: x |   em y"
    );
    assert_eq!(log_line(Some(&json!("a\u{1b}[31mb"))), "a[31mb");
    assert_eq!(log_line(Some(&json!(42))), "?");
    assert_eq!(log_line(None), "?");
    let long = "x".repeat(LOG_REPORT_MAX + 10);
    let line = log_line(Some(&json!(long)));
    assert_eq!(line.chars().count(), LOG_REPORT_MAX + 1);
    assert!(line.ends_with('…'));
}

/// O relato é atendido pela casca e resolve `null`.
#[test]
fn relato_da_pagina_resolve_null() {
    let dir = Temp::new("relato");
    let api = api(&dir, true);
    assert_eq!(call(&api, LOG_REPORT, "[\"falhou\"]"), Ok(Value::Null));
}
