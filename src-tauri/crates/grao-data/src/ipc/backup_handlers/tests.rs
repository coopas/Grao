//! Os canais de backup e de recuperação com falhas injetadas (`tests/main/backup/import-failure.test.ts`, os dois
//! últimos, e `tests/main/ipc-backup.test.ts`): o que chega à pessoa, a recarga da janela, o estado em que o dono da
//! conexão fica e os arquivos no disco. Os fluxos sem falha são o replay de `tests/conformidade/backup_flow.rs`.

use super::*;
use crate::backup::files::failpoint;
use crate::clock::{Clock, FixedClock};
use crate::ipc::BackupUi;
#[cfg(windows)]
use crate::shared::backup::refusal_text;
use crate::shared::backup::{best_copy, CopyKind};
use crate::startup::tests::{at, names, seed, Scratch};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

const NOW: &str = "2026-12-07T09:00:00";
const SAFETY: &str = "pre-importacao-20261207-090000.db";

#[derive(Default)]
struct FakeUi {
    save: Mutex<Option<PathBuf>>,
    open: Mutex<Option<PathBuf>>,
    reloads: Mutex<usize>,
    /// Com o diálogo aberto, outra chamada (num fio à parte) tem de conseguir o `DataHost`.
    api: Mutex<Option<Weak<Api>>>,
    blocked: Mutex<Vec<&'static str>>,
}

impl FakeUi {
    fn reloads(&self) -> usize {
        *self.reloads.lock().unwrap()
    }
    /// Uma chamada de dados num fio à parte enquanto o diálogo está aberto: tem de responder logo.
    fn probe_lock(&self, dialog: &'static str) {
        let Some(api) = self.api.lock().unwrap().clone().and_then(|w| w.upgrade()) else {
            return;
        };
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(api.call("grao:settings.get", &[json!("ultimaConta")]));
        });
        if rx.recv_timeout(Duration::from_secs(3)).is_err() {
            self.blocked.lock().unwrap().push(dialog);
        }
    }
}

impl BackupUi for FakeUi {
    fn choose_save_path(&self, _: SaveKind, _: &str) -> Option<PathBuf> {
        self.probe_lock("salvar");
        self.save.lock().unwrap().clone()
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        self.probe_lock("abrir");
        self.open.lock().unwrap().clone()
    }
    fn open_folder(&self, _: &Path) {}
    fn reload(&self) {
        *self.reloads.lock().unwrap() += 1;
    }
}

/// A pasta de `import-failure.test.ts` (o banco com 2 lançamentos, o backup com 3) e o app aberto nela.
struct App {
    s: Scratch,
    ui: Arc<FakeUi>,
    api: Arc<Api>,
    file: PathBuf,
}

fn app(tag: &str) -> App {
    let s = Scratch::new(tag);
    let live = s.join("grao.db");
    seed(&live);
    let file = s.join("backup.grao");
    let db = Db::open(&live).unwrap();
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.exec("DELETE FROM transactions WHERE id = 1").unwrap();
    db.close().unwrap();
    let ui = Arc::new(FakeUi::default());
    let clock: Arc<dyn Clock> = Arc::new(FixedClock::at(NOW).unwrap());
    let api = Arc::new(Api::new(s.path().to_path_buf(), clock, ui.clone()));
    *ui.api.lock().unwrap() = Some(Arc::downgrade(&api));
    api.start();
    App { s, ui, api, file }
}

/// O `Api` fecha antes de a pasta ser apagada (com o banco aberto, o Windows não deixa apagar a pasta).
impl Drop for App {
    fn drop(&mut self) {
        self.api.close();
    }
}

impl App {
    fn call(&self, channel: &str, args: &[Value]) -> Value {
        self.api.call(channel, args).unwrap()
    }
    fn count(&self) -> i64 {
        self.api.with_host(|h| {
            h.db()
                .unwrap()
                .conn()
                .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
                .unwrap()
        })
    }
    fn safety(&self) -> PathBuf {
        self.s.join("backups").join(SAFETY)
    }
    fn pick(&self, path: &Path) {
        *self.ui.open.lock().unwrap() = Some(path.to_path_buf());
        self.call("grao:backup.pick", &[]);
    }
    fn status(&self) -> Option<RecoveryStatus> {
        self.api.with_host(|h| h.status(&at(NOW)))
    }
}

fn arg(p: &Path) -> Value {
    json!(p.to_string_lossy())
}

#[test]
fn canal_de_importacao_dados_em_risco_chegam_a_pessoa() {
    let a = app("canal-risco");
    a.pick(&a.file);
    failpoint::fail("swap", 0); // a troca e a volta
    let r = a.call("grao:backup.import", &[arg(&a.file)]);
    assert_eq!(r["ok"], false);
    assert_eq!(r["codes"], json!(["dados-em-risco"]));
    let error = r["error"].as_str().unwrap();
    assert!(error.contains(SAFETY), "{error}");
    assert!(!error.contains("Nada foi alterado"));
    // O banco vivo não chegou a mudar (a troca falhou antes de renomear): ele reabre, sem recarga.
    assert!(a.status().is_none());
    assert_eq!(a.count(), 2);
    assert_eq!(a.ui.reloads(), 0);
}

#[test]
fn troca_feita_que_nao_abre_e_volta_que_falha_a_recuperacao_aponta_a_copia() {
    let a = app("canal-corrompe");
    // A cópia automática da abertura (com os 2 lançamentos) é das 8h; a importação é às 9h.
    let auto = a.s.join("backups/auto-2026-12-07.db");
    let eight = std::time::SystemTime::from(
        chrono::TimeZone::with_ymd_and_hms(&chrono::Local, 2026, 12, 7, 8, 0, 0)
            .single()
            .unwrap(),
    );
    fs::File::options()
        .write(true)
        .open(&auto)
        .unwrap()
        .set_modified(eight)
        .unwrap();
    a.pick(&a.file);
    failpoint::fail_times("swap-corrupt", 0, 1); // a troca dá certo mas o arquivo não abre
    failpoint::fail_times("swap", 1, 1); // a volta da cópia falha
    let r = a.call("grao:backup.import", &[arg(&a.file)]);
    assert_eq!(r["codes"], json!(["dados-em-risco"]));
    assert_eq!(
        fs::read_to_string(a.s.join("grao.db")).unwrap(),
        "estragado depois de trocar"
    );
    // A janela vai para a recuperação, e a recuperação carrega o aviso, que sobrevive à recarga.
    assert_eq!(a.ui.reloads(), 1);
    let status = a.status().unwrap();
    assert_eq!(status.reason, RecoveryReason::Corrompido);
    let safety = a.safety().to_string_lossy().into_owned();
    assert_eq!(
        status.detail,
        at_risk_detail(RiskStage::Importacao, &safety)
    );
    assert!(
        status.detail.contains("não terminou") && status.detail.contains("de logo antes da falha")
    );
    assert_eq!(status.at_risk_copy.as_deref(), Some(safety.as_str()));
    assert_eq!(status.copies[0].backup.path, safety);
    assert_eq!(status.copies[0].kind, CopyKind::PreImportacao);
    assert!(matches!(&status.copies[0].backup.check, InspectResult::Ok(i) if i.transactions == 2));
    assert_eq!(
        best_copy(&status.copies).map(|c| c.backup.path.as_str()),
        Some(safety.as_str())
    );
    let kinds: Vec<CopyKind> = status.copies.iter().map(|c| c.kind).collect();
    assert_eq!(kinds, [CopyKind::PreImportacao, CopyKind::Auto]);
    // Os canais de dados respondem "manutenção"; a geração do dia não roda.
    assert_eq!(
        a.call(
            "grao:accounts.create",
            &[json!({"name": "X", "type": "corrente", "initialBalanceCents": 0})]
        )["codes"],
        json!(["manutencao"])
    );
    // Restaurar a cópia de logo antes traz o estado de antes da importação.
    failpoint::clear();
    assert_eq!(
        a.call("grao:recovery.restore", &[json!(safety)]),
        json!({"ok": true})
    );
    assert!(a.status().is_none());
    assert_eq!(a.count(), 2);
    assert_eq!(a.ui.reloads(), 2);
    assert!(names(a.s.path()).contains(&"corrompido-20261207-090000.db".to_string()));
}

#[test]
fn copia_no_lugar_que_nao_abre_ainda_falha() {
    let a = app("ainda-falha");
    a.api.close();
    fs::write(a.s.join("grao.db"), "isto não é um banco").unwrap();
    a.api.start();
    let st = a.status().unwrap();
    assert_eq!(st.reason, RecoveryReason::Corrompido);
    let auto = st.copies[0].backup.path.clone();
    failpoint::fail_times("swap-corrupt", 0, 1);
    let r = a.call("grao:recovery.restore", &[json!(auto)]);
    assert_eq!(r, json!({"ok": false, "error": STILL_FAILING}));
    // Continua na recuperação: sem recarga (nada mudou para a janela), o arquivo estragado guardado de lado.
    assert_eq!(a.ui.reloads(), 0);
    assert!(a.status().is_some());
    assert_eq!(
        fs::read_to_string(a.s.join("corrompido-20261207-090000.db")).unwrap(),
        "isto não é um banco"
    );
}

#[test]
fn caminho_so_o_devolvido_pelo_dialogo_e_uma_vez() {
    let a = app("escolhido");
    let other = a.s.join("outro.grao");
    fs::copy(&a.file, &other).unwrap();
    let refused = json!({"ok": false, "error": "Dados inválidos: arquivo escolhido."});
    // Nada escolhido ainda.
    assert_eq!(a.call("grao:backup.import", &[arg(&a.file)]), refused);
    a.pick(&a.file);
    // Outro caminho, mesmo de um arquivo bom; um texto parecido; nada: recusados, e a escolha continua valendo.
    assert_eq!(a.call("grao:backup.import", &[arg(&other)]), refused);
    assert_eq!(
        a.call(
            "grao:backup.import",
            &[json!(format!("{}/", a.file.display()))]
        ),
        refused
    );
    assert_eq!(a.call("grao:backup.import", &[]), refused);
    assert_eq!(
        a.call("grao:backup.import", &[arg(&a.file)]),
        json!({"ok": true})
    );
    assert_eq!(a.count(), 3);
    // Usada uma vez: esquecida.
    assert_eq!(a.call("grao:backup.import", &[arg(&a.file)]), refused);
    // Cancelar o diálogo esquece a escolha anterior.
    a.pick(&a.file);
    *a.ui.open.lock().unwrap() = None;
    assert_eq!(a.call("grao:backup.pick", &[]), Value::Null);
    assert_eq!(a.call("grao:backup.import", &[arg(&a.file)]), refused);
    // Restaurar só aceita uma cópia da lista.
    assert_eq!(
        a.call("grao:backup.restoreAuto", &[arg(&a.file)]),
        json!({"ok": false, "error": "Dados inválidos: cópia automática."})
    );
    assert!(a.ui.blocked.lock().unwrap().is_empty());
}

#[test]
fn o_dono_da_conexao_nao_fica_travado_com_um_dialogo_aberto() {
    let a = app("dialogo");
    let fora = Scratch::new("fora"); // fora da pasta dos dados
    let out = fora.path().to_path_buf();
    *a.ui.save.lock().unwrap() = Some(out.join("b.grao"));
    assert_eq!(a.call("grao:backup.export", &[])["ok"], true);
    *a.ui.save.lock().unwrap() = Some(out.join("b.csv"));
    assert_eq!(a.call("grao:backup.exportCsv", &[])["ok"], true);
    a.pick(&a.file);
    assert!(
        a.ui.blocked.lock().unwrap().is_empty(),
        "{:?}",
        a.ui.blocked.lock().unwrap()
    );
    // `recovery.pick` com o banco aberto rejeita antes de abrir o diálogo.
    assert_eq!(
        a.api.call("grao:recovery.pick", &[]),
        Err(ALREADY_OPEN.to_string())
    );
}

#[test]
fn salvar_que_falha_nao_deixa_temporario_e_nao_promete_nada_sobre_os_dados() {
    let a = app("salvar-falha");
    let fora = Scratch::new("fora"); // fora da pasta dos dados
    let out = fora.path().to_path_buf();
    *a.ui.save.lock().unwrap() = Some(out.join("b.grao"));
    // Renomeações: 0 o temporário interno da exportação, 1 o temporário ao lado do destino → destino.
    failpoint::fail_times("rename", 1, crate::backup::files::RENAME_ATTEMPTS);
    assert_eq!(
        a.call("grao:backup.export", &[]),
        json!({"ok": false, "error": SAVE_UNKNOWN})
    );
    assert_eq!(names(&out), Vec::<String>::new());
    // Por cima de um arquivo que já existe (o diálogo já perguntou): substitui.
    failpoint::clear();
    fs::write(out.join("b.grao"), "antigo").unwrap();
    assert_eq!(a.call("grao:backup.export", &[])["ok"], true);
    assert!(matches!(
        inspect_backup(&out.join("b.grao")),
        InspectResult::Ok(_)
    ));
}

#[test]
fn virada_do_dia_gera_so_com_o_banco_aberto() {
    let s = Scratch::new("virada");
    let live = s.join("grao.db");
    seed(&live);
    let db = Db::open(&live).unwrap();
    db.exec(
        "INSERT INTO recurrences (kind, account_id, category_id, description, unit, every, start_date, auto, generated_through)
         VALUES ('despesa', 1, 1, 'Diária', 'dia', 1, '2026-12-07', 1, '2026-12-07');
         INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (1, '2026-12-07', 100);",
    )
    .unwrap();
    db.close().unwrap();
    let count = || {
        let c = rusqlite::Connection::open(&live).unwrap();
        c.query_row("SELECT COUNT(*) FROM transactions", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let base = count();
    let clock = Arc::new(FixedClock::at(NOW).unwrap());
    let api = Api::new(
        s.path().to_path_buf(),
        clock.clone(),
        Arc::new(FakeUi::default()),
    );
    // Banco fechado (antes de abrir, numa troca ou na recuperação): a data anda e é avisada, nada é gerado.
    clock.set("2026-12-08T00:00:01").unwrap();
    assert_eq!(api.on_day_tick().as_deref(), Some("2026-12-08"));
    assert!(api.with_host(|h| h.db().is_none()));
    assert_eq!(count(), base);
    // A abertura gera o dia 8 (e a data corrente passa a ser a dela).
    api.start();
    assert_eq!(count(), base + 1);
    assert_eq!(api.on_day_tick(), None);
    // Aberto: a virada gera.
    clock.set("2026-12-09T00:00:01").unwrap();
    assert_eq!(api.on_day_tick().as_deref(), Some("2026-12-09"));
    assert_eq!(count(), base + 2);
    assert_eq!(api.on_day_tick(), None);
    api.close();
}

#[test]
fn panico_no_meio_da_importacao_nao_deixa_o_app_sem_dados() {
    let a = app("panico");
    // Pânico na troca, antes e depois da renomeação: o mesmo caminho de uma exceção no `try` de `replaceWith` do TS
    // (a cópia de segurança volta e a frase diz isso), sem recarga (a janela continua aberta nos mesmos dados).
    for fp in ["swap-panic", "swap-panic-after"] {
        a.pick(&a.file);
        failpoint::fail_times(fp, 0, 1);
        let r = a.call("grao:backup.import", &[arg(&a.file)]);
        assert_eq!(r["codes"], json!(["desfeito"]), "{fp}: {r}");
        assert_eq!(a.count(), 2, "{fp}");
        assert_eq!(a.ui.reloads(), 0, "{fp}");
        failpoint::clear();
    }
    // Pânico fora dos passos guardados (logo depois da cópia de segurança): a frase da troca sem diagnóstico, nunca
    // "Nada foi alterado", e o banco reabre.
    a.pick(&a.file);
    failpoint::fail_times("safety-panic", 0, 1);
    assert_eq!(
        a.call("grao:backup.import", &[arg(&a.file)]),
        json!({"ok": false, "error": REPLACE_UNKNOWN})
    );
    assert_eq!(a.ui.reloads(), 0);
    failpoint::clear();
    // A troca reabriu nos dados de antes: a recuperação diz que está aberto e os canais de dados respondem.
    assert_eq!(a.call("grao:recovery.status", &[]), Value::Null);
    assert_eq!(a.count(), 2);
    assert!(a.call("grao:accounts.list", &[]).is_array());
    assert_eq!(
        a.api.call("grao:recovery.retry", &[]),
        Err(ALREADY_OPEN.to_string())
    );
    // Um pânico com o `DataHost` travado envenena o `Mutex`; as chamadas seguintes continuam.
    let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        a.api.with_host(|_| panic!("pânico com a trava"))
    }));
    assert!(poisoned.is_err());
    assert!(a.call("grao:accounts.list", &[]).is_array());
    // A importação de novo, sem a falha, dá certo.
    a.pick(&a.file);
    assert_eq!(
        a.call("grao:backup.import", &[arg(&a.file)]),
        json!({"ok": true})
    );
    assert_eq!(a.count(), 3);
}

#[test]
fn salvar_em_pasta_funda_e_nome_com_ponto_como_o_node() {
    let a = app("funda");
    let fora = Scratch::new("funda-fora");
    let mut deep = fora.path().to_path_buf();
    while deep.as_os_str().len() < 300 {
        let n = deep.as_os_str().len();
        deep = deep.join(format!("pasta-bem-comprida-{n}"));
    }
    fs::create_dir_all(&deep).unwrap();
    // Planilha numa pasta com caminho de 300+ unidades: grava (o Node também).
    *a.ui.save.lock().unwrap() = Some(deep.join("l.csv"));
    assert_eq!(a.call("grao:backup.exportCsv", &[])["ok"], true);
    assert!(deep.join("l.csv").exists());
    // Backup na mesma pasta: no Windows o SQLite não abre caminho tão longo (260), no Node e aqui: a frase de salvar
    // sem promessa. No Linux e no macOS o limite do SQLite é maior (512 e 1024) e o backup grava.
    *a.ui.save.lock().unwrap() = Some(deep.join("b.grao"));
    if cfg!(windows) {
        assert_eq!(
            a.call("grao:backup.export", &[]),
            json!({"ok": false, "error": SAVE_UNKNOWN})
        );
        assert_eq!(names(&deep), ["l.csv"]);
    } else {
        assert_eq!(a.call("grao:backup.export", &[])["ok"], true);
        assert_eq!(names(&deep), ["b.grao", "l.csv"]);
    }
    // Nome terminado em ponto: fica com o ponto, como no `renameSync` do Node.
    *a.ui.save.lock().unwrap() = Some(fora.path().join("p.csv."));
    assert_eq!(a.call("grao:backup.exportCsv", &[])["ok"], true);
    assert!(names(fora.path()).contains(&"p.csv.".to_string()));
}

#[test]
fn panico_na_recuperacao_recarrega_quando_o_estado_muda() {
    // Depois de guardar o banco estragado de lado, um pânico em "Começar do zero": a troca reabre (criando o banco
    // vazio), o estado mudou de recuperação para aberto e a janela recarrega, com a frase da troca sem diagnóstico.
    let a = app("panico-recupera");
    a.api.close();
    fs::write(a.s.join("grao.db"), "isto não é um banco").unwrap();
    fs::remove_dir_all(a.s.join("backups")).unwrap();
    a.api.start();
    assert_eq!(a.status().unwrap().reason, RecoveryReason::Corrompido);
    failpoint::fail_times("fresh-panic", 0, 1);
    assert_eq!(
        a.call("grao:recovery.startFresh", &[]),
        json!({"ok": false, "error": REPLACE_UNKNOWN})
    );
    assert_eq!(a.ui.reloads(), 1);
    assert!(a.status().is_none());
    assert!(names(a.s.path()).contains(&"corrompido-20261207-090000.db".to_string()));
    // Pânico depois da renomeação numa restauração: o arquivo novo já está no lugar (o TS diz "dados em risco",
    // apontando o arquivo guardado de lado); o banco abre e a janela recarrega.
    a.api.close();
    fs::write(a.s.join("grao.db"), "estragado de novo").unwrap();
    a.api.start();
    failpoint::fail_times("swap-panic-after", 0, 1);
    *a.ui.open.lock().unwrap() = Some(a.file.clone());
    assert_eq!(a.call("grao:recovery.pick", &[])["path"], arg(&a.file));
    let r = a.call("grao:recovery.import", &[arg(&a.file)]);
    assert_eq!(r["codes"], json!(["dados-em-risco"]), "{r}");
    assert_eq!(a.ui.reloads(), 2);
    assert!(a.status().is_none());
    assert_eq!(a.count(), 3);
}

/// Um caminho com `\\?\` (o Windows não tira o ponto nem o espaço do fim do nome), para montar os casos.
#[cfg(windows)]
fn verbatim(p: &Path) -> PathBuf {
    PathBuf::from(format!(r"\\?\{}", p.display()))
}

/// Nome escolhido com ponto ou espaço no fim, nos quatro arranjos medidos no TS (`inspectBackup`, `importBackup` e
/// os canais, Node 24.22.1): só o nome com ponto, só o sem ponto, os dois com o de ponto estragado, os dois válidos.
/// O TS diz `ilegivel` nos três primeiros e, no quarto, lê o arquivo SEM ponto (outro arquivo): aqui sempre
/// `ilegivel` (desvio declarado: nunca se abre um arquivo diferente do escolhido).
/// Um arranjo: o nome da pasta e os arquivos (nome, fixture copiada ou `None` para lixo).
#[cfg(windows)]
type Layout<'a> = (&'static str, Vec<(String, Option<&'a PathBuf>)>);

#[cfg(windows)]
#[test]
fn arquivo_escolhido_com_ponto_no_fim_e_ilegivel() {
    let a = app("ponto-fonte");
    let fora = Scratch::new("ponto-fonte-fora");
    let rico = crate::startup::tests::fixture("named/v2-rico.grao");
    let v1 = crate::startup::tests::fixture("named/v1-com-etiquetas.grao");
    let refused = json!({"ok": false, "reason": "ilegivel"});
    for end in [".", " "] {
        let layouts: [Layout; 4] = [
            ("so-com-ponto", vec![(format!("x.grao{end}"), Some(&rico))]),
            ("so-sem-ponto", vec![("x.grao".to_string(), Some(&rico))]),
            (
                "lixo-com-ponto",
                vec![
                    (format!("x.grao{end}"), None),
                    ("x.grao".to_string(), Some(&rico)),
                ],
            ),
            (
                "ambos-validos",
                vec![
                    (format!("x.grao{end}"), Some(&v1)),
                    ("x.grao".to_string(), Some(&rico)),
                ],
            ),
        ];
        for (name, files) in layouts {
            let dir = fora
                .path()
                .join(format!("{name}{}", if end == "." { "" } else { "-espaco" }));
            fs::create_dir(&dir).unwrap();
            for (f, src) in &files {
                let target = verbatim(&dir.join(f));
                match src {
                    Some(src) => {
                        fs::copy(src, &target).unwrap();
                    }
                    None => fs::write(&target, "lixo").unwrap(),
                }
            }
            let chosen = dir.join(format!("x.grao{end}"));
            a.pick(&chosen);
            *a.ui.open.lock().unwrap() = Some(chosen.clone());
            let picked = a.call("grao:backup.pick", &[]);
            assert_eq!(picked["result"], refused, "{name} {end:?}");
            assert_eq!(
                a.call("grao:backup.import", &[arg(&chosen)]),
                json!({"ok": false, "error": refusal_text(RefusalReason::Ilegivel), "codes": ["ilegivel"]}),
                "{name} {end:?}"
            );
        }
    }
    assert_eq!(a.count(), 2);
}

/// Destino de salvar com ponto no fim do nome: grava `b.ext.` como o Node (a renomeação com `\\?\`), sem tocar em
/// `b.ext`, nos quatro arranjos medidos no TS. Pasta com ponto no fim: recusa antes de gravar (o TS grava a planilha
/// dentro de `p.` e falha no backup, deixando um temporário em `p`; desvio declarado: aqui as duas recusam).
#[cfg(windows)]
#[test]
fn destino_com_ponto_no_fim_grava_o_nome_dado() {
    let a = app("ponto-destino");
    let fora = Scratch::new("ponto-destino-fora");
    let read = |p: &Path| -> String {
        String::from_utf8_lossy(&fs::read(verbatim(p)).unwrap())
            .chars()
            .take(15)
            .collect::<String>()
            .replace('\u{feff}', "")
    };
    for (ch, head) in [
        ("exportCsv", "data;tipo;sit"),
        ("export", "SQLite format 3"),
    ] {
        let layouts: [(&str, &[(&str, &str)]); 4] = [
            ("nenhum", &[]),
            ("so-sem-ponto", &[("b.ext", "velho")]),
            ("so-com-ponto", &[("b.ext.", "velho-ponto")]),
            ("ambos", &[("b.ext", "velho"), ("b.ext.", "velho-ponto")]),
        ];
        for (name, files) in layouts {
            let dir = fora.path().join(format!("{ch}-{name}"));
            fs::create_dir(&dir).unwrap();
            for (f, t) in files {
                fs::write(verbatim(&dir.join(f)), t).unwrap();
            }
            let dest = dir.join("b.ext.");
            *a.ui.save.lock().unwrap() = Some(dest.clone());
            assert_eq!(
                a.call(&format!("grao:backup.{ch}"), &[]),
                json!({"ok": true, "value": {"path": dest.to_string_lossy()}}),
                "{ch} {name}"
            );
            assert!(
                read(&dest).starts_with(&head[..head.len().min(13)]),
                "{ch} {name}: {}",
                read(&dest)
            );
            let had_plain = files.iter().any(|(f, _)| *f == "b.ext");
            assert_eq!(
                names(&dir).contains(&"b.ext".to_string()),
                had_plain,
                "{ch} {name}"
            );
            if had_plain {
                assert_eq!(fs::read_to_string(dir.join("b.ext")).unwrap(), "velho");
            }
            assert_eq!(
                names(&dir).len(),
                1 + usize::from(had_plain),
                "{ch} {name}: {:?}",
                names(&dir)
            );
        }
        let dir = fora.path().join(format!("{ch}-pasta"));
        fs::create_dir_all(verbatim(&dir.join("p."))).unwrap();
        fs::create_dir_all(dir.join("p")).unwrap();
        *a.ui.save.lock().unwrap() = Some(dir.join("p.").join("b.ext"));
        assert_eq!(
            a.call(&format!("grao:backup.{ch}"), &[]),
            json!({"ok": false, "error": SAVE_UNKNOWN}),
            "{ch} pasta"
        );
        assert_eq!(names(&dir.join("p")), Vec::<String>::new());
        assert_eq!(fs::read_dir(verbatim(&dir.join("p."))).unwrap().count(), 0);
    }
}

#[test]
fn caminhos_que_o_windows_mudaria() {
    let p = |s: &str| win32_strips_name(Path::new(s), true);
    let dirs = |s: &str| win32_strips_name(Path::new(s), false);
    if cfg!(windows) {
        assert!(
            p(r"C:\x\a.grao.") && p(r"C:\x\a.grao ") && p(r"C:\x.\a.grao") && p(r"C:\x \a.grao")
        );
        assert!(
            !p(r"C:\x\a.grao")
                && !p(r"C:\x\..\a.grao")
                && !p(r".\a.grao")
                && !p(r"\\?\C:\x\a.grao.")
        );
        assert!(!dirs(r"C:\x\a.grao.") && dirs(r"C:\x.\a.grao") && !dirs(r"\\?\C:\x.\a"));
        assert!(p(r"\\servidor\pasta\sub.\a.grao"));
    } else {
        assert!(!p("/x/a.grao.") && !dirs("/x./a"));
    }
}

/// Destinos com ponto no fim dentro da pasta dos dados: a comparação de caminhos tira o ponto (como o Windows) e
/// recusa. O TS também recusa (por estar dentro da pasta dos dados; aqui, por ser o banco vivo: outra frase de
/// recusa, mesmo desfecho). E o arquivo escolhido `grao.db.`: ilegível, como no TS.
#[cfg(windows)]
#[test]
fn ponto_no_fim_perto_do_banco_vivo_e_recusado() {
    let a = app("ponto-vivo");
    for dest in [
        a.s.join("grao.db."),
        a.s.join("grao.db-wal "),
        a.s.join("backups.").join("x.csv"),
    ] {
        *a.ui.save.lock().unwrap() = Some(dest.clone());
        let r = a.call("grao:backup.exportCsv", &[]);
        assert_eq!(r["ok"], false, "{}: {r}", dest.display());
    }
    assert_eq!(
        fs::read_dir(verbatim(a.s.path()))
            .unwrap()
            .filter(|e| {
                let n = e
                    .as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .into_owned();
                n.ends_with('.') || n.ends_with(' ')
            })
            .count(),
        0
    );
    a.pick(&a.s.join("grao.db."));
    *a.ui.open.lock().unwrap() = Some(a.s.join("grao.db."));
    assert_eq!(
        a.call("grao:backup.pick", &[])["result"],
        json!({"ok": false, "reason": "ilegivel"})
    );
    assert_eq!(a.count(), 2);
}

/// O que cada canal faz numa chamada que dá errado de propósito (banco fechado, argumento inválido, caminho de salvar
/// dentro da pasta de dados): os com envelope resolvem `{ ok: false }`, os outros não. Confere
/// [`crate::ipc::has_envelope`] (e [`BACKUP_ENVELOPE_CHANNELS`]) contra o comportamento de cada canal de verdade.
#[test]
fn quem_tem_envelope_e_o_que_os_canais_fazem() {
    use crate::ipc::handlers::DATA_CHANNELS;
    use crate::ipc::has_envelope;
    let s = Scratch::new("envelope");
    let ui = Arc::new(FakeUi::default());
    *ui.save.lock().unwrap() = Some(s.join("dentro-da-pasta-de-dados.grao"));
    let clock: Arc<dyn Clock> = Arc::new(FixedClock::at(NOW).unwrap());
    // Sem `start`: o banco fica fechado (manutenção) e os canais de dados recusam.
    let api = Api::new(s.path().to_path_buf(), clock, ui);
    for channel in DATA_CHANNELS.iter().chain(BACKUP_CHANNELS.iter()) {
        let answer = api.call(channel, &[json!("lixo")]);
        let enveloped =
            matches!(&answer, Ok(Value::Object(o)) if o.get("ok") == Some(&json!(false)));
        assert_eq!(has_envelope(channel), enveloped, "{channel}: {answer:?}");
    }
    for channel in BACKUP_ENVELOPE_CHANNELS {
        assert!(BACKUP_CHANNELS.contains(&channel), "{channel}");
    }
    assert!(!has_envelope("grao:window.titleBar"));
    api.close();
}

/// Conferência de tipos da abertura (`db::audit`): um valor gravado por fora que os leitores recusam leva à
/// recuperação com a tabela e as linhas no texto; a cópia automática da abertura anterior volta os dados; um banco
/// limpo abre.
#[test]
fn valor_que_os_leitores_recusam_vai_para_a_recuperacao_e_a_copia_volta() {
    for (sql, word, row) in [
        (
            "UPDATE transactions SET amount_cents = 10.5 WHERE id = 2",
            "lançamentos",
            2,
        ),
        (
            "UPDATE transactions SET description = X'00' WHERE id = 2",
            "lançamentos",
            2,
        ),
        (
            "UPDATE accounts SET initial_balance_cents = 'abc' WHERE id = 1",
            "contas",
            1,
        ),
    ] {
        let a = app("tipos");
        // A abertura limpa abriu e fez a cópia do dia (com os 2 lançamentos).
        assert!(a.status().is_none());
        assert_eq!(a.count(), 2);
        a.api.close();
        {
            let db = Db::open(&a.s.join("grao.db")).unwrap();
            db.exec(sql).unwrap();
            db.close().unwrap();
        }
        a.api.start();
        let st = a.status().expect("não abre: vai para a recuperação");
        assert_eq!(st.reason, RecoveryReason::DadosIlegiveis);
        assert!(
            st.detail
                .contains(&format!("não consegue ler em {word} (linha {row})")),
            "{sql}: {}",
            st.detail
        );
        assert!(st
            .detail
            .contains("restaure uma cópia mais antiga, importe um backup ou comece do zero"));
        // As ações da recuperação valem como estão: a cópia automática do dia volta os dados.
        let auto = st
            .copies
            .iter()
            .find(|c| c.kind == CopyKind::Auto)
            .unwrap()
            .backup
            .path
            .clone();
        assert_eq!(
            a.call("grao:recovery.restore", &[json!(auto)]),
            json!({"ok": true}),
            "{sql}"
        );
        assert!(a.status().is_none());
        assert_eq!(a.count(), 2);
        assert!(a
            .call("grao:transactions.list", &[json!({})])
            .get("rows")
            .is_some());
    }
}

/// Endurecimento do fechamento: com outro programa lendo o banco, o fechamento do app não leva o WAL para o
/// arquivo; a importação recusa antes de mexer em qualquer coisa (nem a cópia de segurança é feita). Solto o
/// outro programa, a mesma importação passa.
#[test]
fn wal_com_conteudo_preso_por_outro_programa_recusa_a_troca_sem_mexer_em_nada() {
    let a = app("wal-preso");
    let live = a.s.join("grao.db");
    let other = rusqlite::Connection::open(&live).unwrap();
    other
        .execute_batch("BEGIN; SELECT COUNT(*) FROM transactions;")
        .unwrap();
    // Uma gravação do app depois que o outro começou a ler: fica no WAL, que o outro segura.
    a.call(
        "grao:accounts.create",
        &[json!({"name": "Nova", "type": "corrente", "initialBalanceCents": 0})],
    );
    a.pick(&a.file);
    let before = names(&a.s.join("backups"));
    let r = a.call("grao:backup.import", &[arg(&a.file)]);
    assert_eq!(r["ok"], json!(false), "{r}");
    assert_eq!(r["error"], json!(WAL_HELD), "{r}");
    assert_eq!(names(&a.s.join("backups")), before, "nenhuma cópia nova");
    assert!(
        a.status().is_none(),
        "o banco reabriu (aberto nos dados antigos, não na recuperação)"
    );
    // Restaurar uma cópia automática com o banco aberto segue o mesmo caminho.
    let auto = a.call("grao:backup.listAuto", &[])[0]["path"].clone();
    let r = a.call("grao:backup.restoreAuto", &[auto]);
    assert_eq!(r["error"], json!(WAL_HELD), "{r}");
    assert_eq!(names(&a.s.join("backups")), before);
    assert!(a.status().is_none());
    assert_eq!(a.count(), 2);
    assert_eq!(a.ui.reloads(), 0);
    // Solto: a importação passa (o arquivo escolhido é pedido de novo).
    other.execute_batch("COMMIT;").unwrap();
    drop(other);
    a.pick(&a.file);
    assert_eq!(
        a.call("grao:backup.import", &[arg(&a.file)]),
        json!({"ok": true})
    );
    assert_eq!(a.count(), 3);
}

/// Sem WAL pendente, ou com um banco que nem abre (estragado), a conferência não segura a troca.
#[test]
fn wal_assentado_ou_banco_estragado_seguem() {
    use crate::backup::import::wal_settled;
    let s = Scratch::new("wal-livre");
    let live = s.join("grao.db");
    assert!(wal_settled(&live), "sem banco e sem WAL");
    fs::write(&live, "isto não é um banco").unwrap();
    fs::write(s.join("grao.db-wal"), vec![1u8; 4096]).unwrap();
    assert!(wal_settled(&live), "não abre: o WAL vai de lado como antes");
}

/// Todas as cópias feitas depois do valor ilegível trazem o mesmo valor: cada uma é recusada ao restaurar, com a frase
/// que manda tentar outra, sem mexer em nada; "Começar do zero" vale mesmo com cópias, e o arquivo antigo fica na
/// pasta como `anterior-…`.
#[test]
fn com_todas_as_copias_ilegiveis_comecar_do_zero_guarda_o_arquivo() {
    let a = app("tipos-todas");
    a.api.close();
    let live = a.s.join("grao.db");
    {
        let db = Db::open(&live).unwrap();
        db.exec("UPDATE transactions SET amount_cents = 10.5 WHERE id = 2")
            .unwrap();
        db.close().unwrap();
    }
    // A cópia automática do dia foi feita depois da mudança (de hora em hora, ou ao sair).
    fs::copy(&live, a.s.join("backups/auto-2026-12-07.db")).unwrap();
    a.api.start();
    let st = a.status().unwrap();
    assert_eq!(st.reason, RecoveryReason::DadosIlegiveis);
    assert!(!st.copies.is_empty());
    let before = names(a.s.path());
    for copy in &st.copies {
        let r = a.call("grao:recovery.restore", &[json!(copy.backup.path)]);
        assert_eq!(r["ok"], json!(false), "{r}");
        assert_eq!(r["codes"], json!(["dados-ilegiveis"]), "{r}");
        assert!(
            r["error"].as_str().unwrap().starts_with(
                "Esta cópia também tem valores que o Grão não consegue ler (lançamentos)"
            ),
            "{r}"
        );
        assert_eq!(names(a.s.path()), before, "nada foi mexido");
        assert!(a.status().is_some());
    }
    // Começar do zero vale com cópias na lista.
    assert_eq!(a.call("grao:recovery.startFresh", &[]), json!({"ok": true}));
    assert!(a.status().is_none(), "abre vazio");
    assert_eq!(a.count(), 0);
    let kept = a.s.join("anterior-20261207-090000.db");
    assert!(kept.exists(), "{:?}", names(a.s.path()));
    let c = crate::backup::files::open_read_only(&kept).unwrap();
    let n: i64 = c
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 2, "o arquivo antigo, guardado inteiro");
}

/// Importar um backup com valores que os leitores recusam também é recusado (antes de trocar).
#[test]
fn backup_com_valor_ilegivel_e_recusado_na_importacao() {
    let a = app("tipos-backup");
    let bad = a.s.join("ruim.grao");
    fs::copy(&a.file, &bad).unwrap();
    {
        let c = rusqlite::Connection::open(&bad).unwrap();
        c.execute_batch("UPDATE accounts SET name = X'00' WHERE id = 1")
            .unwrap();
    }
    a.pick(&bad);
    let r = a.call("grao:backup.import", &[arg(&bad)]);
    assert_eq!(r["codes"], json!(["dados-ilegiveis"]), "{r}");
    assert!(a.status().is_none());
    assert_eq!(a.count(), 2);
}
