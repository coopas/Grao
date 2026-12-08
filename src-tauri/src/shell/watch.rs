//! O vigia (porta de `watchDay`/`startDayWatch` e `startAutoBackupTimer` de `src/main`): um fio que confere a data
//! local um segundo depois da meia-noite e, no máximo, a cada 60 s (`grao_data::day_watch::next_wait_ms`; o Tauri não
//! tem o `powerMonitor` do Electron e o tique curto cobre o computador que acordou), e também na hora quando a janela
//! ganha foco. Se o dia virou, gera as cobranças (`Api::on_day_tick`) e avisa a janela com `grao:day-changed`. De
//! hora em hora, a cópia automática do dia, se faltar.
//!
//! O fio principal (laço de eventos) nunca toca o `Api` por aqui: o foco só acorda o fio do vigia.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use grao_data::clock::{Clock, LocalNow};
use grao_data::day_watch::next_wait_ms;
use grao_data::ipc::Api;
use tauri::{AppHandle, Emitter};

use super::window::MAIN;

/// Aviso de virada do dia para o renderizador (mesmo nome do Electron e da ponte).
pub const DAY_CHANGED: &str = "grao:day-changed";
/// `AUTO_CHECK_MS` de `src/main/backup/auto.ts`.
pub const AUTO_EVERY: Duration = Duration::from_secs(60 * 60);

/// Milissegundos até a meia-noite local seguinte (a regra de `schedule()` do TS, sem o segundo a mais, que
/// `next_wait_ms` põe).
pub fn ms_to_midnight(now: &LocalNow) -> u64 {
    let elapsed = u64::from(now.hour) * 3600 + u64::from(now.minute) * 60 + u64::from(now.second);
    (24 * 3600 - elapsed.min(24 * 3600)) * 1000
}

/// A cópia automática de hora em hora (`startAutoBackupTimer`): na hora quando já passou [`AUTO_EVERY`] desde a
/// última conferência. Um `now` antes de `last` (não acontece com `Instant`) não conta como hora passada.
pub fn auto_backup_due(last: Instant, now: Instant) -> bool {
    now.saturating_duration_since(last) >= AUTO_EVERY
}

#[derive(Default)]
struct Flags {
    stopped: bool,
    check_now: bool,
}

/// O controle do fio: parar (a saída do app) e conferir já (o foco da janela).
#[derive(Default)]
pub struct Watch {
    flags: Mutex<Flags>,
    wake: Condvar,
}

impl Watch {
    fn flags(&self) -> MutexGuard<'_, Flags> {
        self.flags.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Confere a data na hora (o fio acorda; quem chama não espera nada).
    pub fn check_now(&self) {
        self.flags().check_now = true;
        self.wake.notify_all();
    }

    /// Para o fio (não espera ele terminar: uma conferência em curso termina sozinha).
    pub fn stop(&self) {
        self.flags().stopped = true;
        self.wake.notify_all();
    }

    /// Dorme até `timeout`, um `check_now` ou um `stop`. `false` = parado.
    fn sleep(&self, timeout: Duration) -> bool {
        let flags = self.flags();
        let (mut flags, _) = self
            .wake
            .wait_timeout_while(flags, timeout, |f| !f.stopped && !f.check_now)
            .unwrap_or_else(|e| e.into_inner());
        flags.check_now = false;
        !flags.stopped
    }

    fn stopped(&self) -> bool {
        self.flags().stopped
    }

    /// O laço do fio. `notify` recebe o dia novo; `now_clock` dá a hora para calcular a espera.
    pub fn run(&self, api: &Api, clock: &dyn Clock, notify: &dyn Fn(String)) {
        let mut last_auto = Instant::now();
        loop {
            let wait = Duration::from_millis(next_wait_ms(ms_to_midnight(&clock.now())));
            if !self.sleep(wait) {
                return;
            }
            // Uma volta inteira protegida: um pânico na cópia, na geração ou no aviso vai para o log e o laço segue
            // (o vigia nunca para por uma falha de uma volta).
            let round = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if auto_backup_due(last_auto, Instant::now()) {
                    last_auto = Instant::now();
                    api.auto_backup();
                }
                if self.stopped() {
                    return false;
                }
                if let Some(today) = api.on_day_tick() {
                    notify(today);
                }
                true
            }));
            match round {
                Ok(true) => {}
                Ok(false) => return,
                Err(_) => {
                    grao_data::report!("virada do dia: uma volta do vigia falhou; o vigia continua")
                }
            }
        }
    }
}

/// Liga o fio do vigia. Devolve o controle (para o foco e a saída). O fio não segura o processo vivo (o
/// `unref` do `day-watch.ts`): um fio do `std` não impede o processo de sair, e a saída do app chama
/// [`Watch::stop`], que acorda o fio no meio da espera e o encerra.
pub fn spawn(app: AppHandle, api: Arc<Api>, clock: Arc<dyn Clock>) -> Arc<Watch> {
    let watch = Arc::new(Watch::default());
    let control = watch.clone();
    let spawned = std::thread::Builder::new()
        .name("grao-vigia".into())
        .spawn(move || {
            let notify = |today: String| {
                if let Err(error) = app.emit_to(MAIN, DAY_CHANGED, today) {
                    grao_data::report!("virada do dia: {error}");
                }
            };
            // Um pânico aqui (nunca esperado: o `Api` já pega os dele) não derruba o app calado: vai para o log.
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                control.run(&api, clock.as_ref(), &notify)
            }))
            .is_err()
            {
                grao_data::report!("virada do dia: o vigia parou por uma falha inesperada");
            }
        });
    if let Err(error) = spawned {
        grao_data::report!("virada do dia: não deu para ligar o vigia: {error}");
    }
    watch
}

#[cfg(test)]
mod tests {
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
}
