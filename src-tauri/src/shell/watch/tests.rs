use super::*;
use grao_data::clock::FixedClock;
use std::path::PathBuf;
use std::sync::mpsc::channel;

struct NoUi;
impl grao_data::ipc::BackupUi for NoUi {
    fn choose_save_path(&self, _: grao_data::ipc::SaveKind, _: &str) -> Option<PathBuf> {
        None
    }
    fn choose_backup_file(&self) -> Option<PathBuf> {
        None
    }
    fn open_folder(&self, _: &std::path::Path) {}
    fn reload(&self) {}
}

#[test]
fn espera_ate_a_meia_noite() {
    let at = |s: &str| LocalNow::parse(s).unwrap();
    assert_eq!(ms_to_midnight(&at("2026-12-08T00:00:00")), 86_400_000);
    assert_eq!(ms_to_midnight(&at("2026-12-08T23:59:59")), 1_000);
    assert_eq!(ms_to_midnight(&at("2026-12-08T23:59:00")), 60_000);
    assert_eq!(
        next_wait_ms(ms_to_midnight(&at("2026-12-08T23:59:59"))),
        2_000
    );
    assert_eq!(
        next_wait_ms(ms_to_midnight(&at("2026-12-08T12:00:00"))),
        60_000
    );
}

#[test]
fn foco_confere_o_dia_na_hora_e_parar_encerra_o_fio() {
    let dir = std::env::temp_dir().join(format!(
        "grao-vigia-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let clock = Arc::new(FixedClock::at("2026-12-08T12:00:00").unwrap());
    let api = Arc::new(Api::new(dir.clone(), clock.clone(), Arc::new(NoUi)));
    api.start();
    let watch = Arc::new(Watch::default());
    let (tx, rx) = channel();
    let thread = {
        let (watch, api, clock) = (watch.clone(), api.clone(), clock.clone());
        std::thread::spawn(move || {
            let notify = move |day: String| tx.send(day).unwrap();
            watch.run(&api, clock.as_ref(), &notify);
        })
    };
    // Sem virada: o foco confere e não avisa.
    watch.check_now();
    assert!(rx.recv_timeout(Duration::from_millis(300)).is_err());
    // Virou: o foco avisa na hora (a espera normal seria de 60 s), uma vez só.
    clock.set("2026-12-09T00:00:05").unwrap();
    watch.check_now();
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        "2026-12-09"
    );
    watch.check_now();
    assert!(rx.recv_timeout(Duration::from_millis(300)).is_err());
    watch.stop();
    thread.join().unwrap();
    api.close();
    let _ = std::fs::remove_dir_all(&dir);
}

/// Uma pasta de dados descartável e o `Api` aberto nela, com o relógio parado em `now`.
fn api_at(name: &str, now: &str) -> (PathBuf, Arc<FixedClock>, Arc<Api>) {
    let dir = std::env::temp_dir().join(format!(
        "grao-vigia-{name}-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let clock = Arc::new(FixedClock::at(now).unwrap());
    let api = Arc::new(Api::new(dir.clone(), clock.clone(), Arc::new(NoUi)));
    api.start();
    (dir, clock, api)
}

#[test]
fn copia_automatica_de_hora_em_hora() {
    let base = Instant::now();
    let after = |d: Duration| base + d;
    assert!(!auto_backup_due(base, base));
    assert!(!auto_backup_due(
        base,
        after(AUTO_EVERY - Duration::from_millis(1))
    ));
    assert!(auto_backup_due(base, after(AUTO_EVERY)));
    assert!(auto_backup_due(base, after(AUTO_EVERY * 3)));
    // "Agora" antes da última: não é hora.
    assert!(!auto_backup_due(after(AUTO_EVERY), base));
}

#[test]
fn uma_falha_de_quem_e_avisado_nao_para_o_relogio() {
    let (dir, clock, api) = api_at("falha", "2026-12-08T12:00:00");
    let watch = Arc::new(Watch::default());
    let (tx, rx) = channel();
    let thread = {
        let (watch, api, clock) = (watch.clone(), api.clone(), clock.clone());
        std::thread::spawn(move || {
            let notify = move |day: String| {
                tx.send(day).unwrap();
                panic!("quem é avisado falhou");
            };
            watch.run(&api, clock.as_ref(), &notify);
        })
    };
    clock.set("2026-12-09T07:00:00").unwrap();
    watch.check_now();
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        "2026-12-09"
    );
    // O vigia seguiu: a virada seguinte também é avisada.
    clock.set("2026-12-10T07:00:00").unwrap();
    watch.check_now();
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        "2026-12-10"
    );
    watch.stop();
    assert!(thread.join().is_ok(), "o fio terminou sem pânico");
    api.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn parar_no_meio_da_espera_encerra_o_fio_na_hora() {
    // Meio-dia: a espera é a máxima (60 s).
    let (dir, clock, api) = api_at("parar", "2026-12-08T12:00:00");
    let watch = Arc::new(Watch::default());
    let thread = {
        let (watch, api, clock) = (watch.clone(), api.clone(), clock.clone());
        std::thread::spawn(move || watch.run(&api, clock.as_ref(), &|_| {}))
    };
    std::thread::sleep(Duration::from_millis(50));
    let t0 = Instant::now();
    watch.stop();
    thread.join().unwrap();
    assert!(
        t0.elapsed() < Duration::from_secs(5),
        "o fio esperou {:?}",
        t0.elapsed()
    );
    api.close();
    let _ = std::fs::remove_dir_all(&dir);
}
