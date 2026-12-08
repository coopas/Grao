//! Os canais de backup e de recuperação com falhas injetadas (`tests/main/backup/import-failure.test.ts`, os dois
//! últimos, e `tests/main/ipc-backup.test.ts`): o que chega à pessoa, a recarga da janela, o estado em que o dono da
//! conexão fica e os arquivos no disco. Os fluxos sem falha são o replay de `tests/backup_flow.rs`.

use super::*;
use crate::backup::files::failpoint;
use crate::clock::{Clock, FixedClock};
use crate::ipc::BackupUi;
use crate::shared::backup::CopyKind;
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
    a.pick(&a.file);
    failpoint::fail_times("swap-panic", 0, 1);
    assert_eq!(
        a.api.call("grao:backup.import", &[arg(&a.file)]),
        Err(crate::ipc::envelope::GENERIC.to_string())
    );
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
    // Backup na mesma pasta: o SQLite não abre caminho tão longo, no Node e aqui: a frase de salvar sem promessa.
    *a.ui.save.lock().unwrap() = Some(deep.join("b.grao"));
    assert_eq!(
        a.call("grao:backup.export", &[]),
        json!({"ok": false, "error": SAVE_UNKNOWN})
    );
    assert_eq!(names(&deep), ["l.csv"]);
    // Nome terminado em ponto: fica com o ponto, como no `renameSync` do Node.
    *a.ui.save.lock().unwrap() = Some(fora.path().join("p.csv."));
    assert_eq!(a.call("grao:backup.exportCsv", &[])["ok"], true);
    assert!(names(fora.path()).contains(&"p.csv.".to_string()));
}
