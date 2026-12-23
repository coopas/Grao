//! A fronteira entre a tela e os dados (`src/main/ipc*.ts`): as guardas dos argumentos ([`guards`]), a tradução
//! de erro em resposta ([`envelope`]), os canais de dados ([`handlers`]) e os de backup e recuperação
//! ([`backup_handlers`]), todos atrás de uma entrada só, [`Api`], que a casca chama.

pub mod backup_handlers;
pub mod envelope;
pub mod guards;
pub mod handlers;
mod invest;

pub use backup_handlers::{BACKUP_CHANNELS, BACKUP_ENVELOPE_CHANNELS};

use crate::clock::Clock;
use crate::data_host::DataHost;
use crate::day_watch::DayWatch;
use envelope::GENERIC;
use handlers::{call_data, DATA_CHANNELS, PLAIN_CHANNELS};
use serde_json::Value;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

/// Se o canal responde com envelope (`{ ok, … }`) em vez de rejeitar: os de backup de
/// [`BACKUP_ENVELOPE_CHANNELS`] e os de dados que não estão em [`PLAIN_CHANNELS`]. A casca usa isto para responder
/// no formato certo o que não chegou a rodar (argumentos ilegíveis, um pânico fora do `Api`).
pub fn has_envelope(channel: &str) -> bool {
    BACKUP_ENVELOPE_CHANNELS.contains(&channel)
        || (DATA_CHANNELS.contains(&channel) && !PLAIN_CHANNELS.contains(&channel))
}

/// Qual diálogo de salvar (o filtro de extensão é da casca).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SaveKind {
    Backup,
    Csv,
}

/// Diálogos e ações de janela de que o backup precisa (`BackupUi` do TS); nos testes, falsos. Os diálogos são
/// chamados sem o `DataHost` travado.
pub trait BackupUi: Send + Sync {
    /// Diálogo de salvar; `None` se a pessoa cancelar.
    fn choose_save_path(&self, kind: SaveKind, suggested_name: &str) -> Option<PathBuf>;
    /// Diálogo de abrir um backup; `None` se a pessoa cancelar.
    fn choose_backup_file(&self) -> Option<PathBuf>;
    /// Mostra a pasta no gerenciador de arquivos.
    fn open_folder(&self, path: &Path);
    /// Recarrega o renderizador (depois de trocar o banco).
    fn reload(&self);
}

/// A entrada única da casca: o dono da conexão atrás de um `Mutex` (uma troca do arquivo é uma operação só; uma
/// chamada que chega no meio espera e vê o estado novo), o relógio, os diálogos, o arquivo escolhido no último
/// diálogo de abrir (só ele é aceito por `backup.import`/`recovery.import`) e a data corrente da virada do dia.
pub struct Api {
    data_dir: PathBuf,
    host: Mutex<DataHost>,
    clock: Arc<dyn Clock>,
    ui: Arc<dyn BackupUi>,
    picked: Mutex<Option<String>>,
    day: Mutex<DayWatch>,
}

/// Trava um `Mutex`, mesmo envenenado por um pânico de outra chamada. O estado dentro continua coerente: cada passo
/// destrutivo deixa o estado antigo ou o novo, e um pânico no meio de uma troca reabre o banco antes de soltar a
/// trava ([`DataHost::swap`] reabre ao cair, como o `finally` do TS). Recusar para sempre depois de um pânico (o
/// padrão do `Mutex`) deixaria o app sem dados até reiniciar.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Api {
    /// Os canais sobre a pasta de dados `data_dir` (`<pasta>/grao.db`, `<pasta>/backups`). Não abre nada: a casca
    /// chama [`Api::start`].
    pub fn new(data_dir: PathBuf, clock: Arc<dyn Clock>, ui: Arc<dyn BackupUi>) -> Api {
        let today = clock.today();
        Api {
            host: Mutex::new(DataHost::new(data_dir.clone())),
            data_dir,
            clock,
            ui,
            picked: Mutex::new(None),
            day: Mutex::new(DayWatch::new(today)),
        }
    }

    /// Abre o banco (a partida do app): pasta, temporários, cópia de antes de migrar, migração, conferências, cópia
    /// automática do dia e cobranças. Se não abrir, os canais de recuperação contam o motivo.
    pub fn start(&self) {
        let now = self.clock.now();
        *lock(&self.day) = DayWatch::new(now.date.clone());
        lock(&self.host).start(&now);
    }

    /// Fecha a conexão (a saída do app; antes, a casca chama [`Api::auto_backup`]).
    pub fn close(&self) {
        lock(&self.host).close();
    }

    /// Qualquer canal menos `grao:window.titleBar` (que é da casca). `Ok`: o que a promessa resolve (o envelope,
    /// nos canais com envelope); `Err`: a mensagem com que ela rejeita. Nunca entra em pânico para fora: um pânico
    /// interno vira a frase genérica.
    pub fn call(&self, channel: &str, args: &[Value]) -> Result<Value, String> {
        match catch_unwind(AssertUnwindSafe(|| self.dispatch(channel, args))) {
            Ok(r) => r,
            Err(_) => {
                crate::report!("ipc: falha inesperada (pânico) em {channel}");
                Err(GENERIC.to_string())
            }
        }
    }

    fn dispatch(&self, channel: &str, args: &[Value]) -> Result<Value, String> {
        if DATA_CHANNELS.contains(&channel) {
            let host = lock(&self.host);
            return call_data(host.db(), self.clock.as_ref(), channel, args);
        }
        if BACKUP_CHANNELS.contains(&channel) {
            return backup_handlers::call(self, channel, args);
        }
        if crate::banks::BANK_CHANNELS.contains(&channel) {
            return crate::banks::call(&self.data_dir, channel, args);
        }
        Err(format!("Canal desconhecido: {channel}"))
    }

    /// Confere a data; se virou (para a frente ou para trás), gera as cobranças do dia novo (só com o banco aberto:
    /// nunca no meio de uma troca nem na recuperação) e devolve o dia novo, para a casca avisar a janela.
    pub fn on_day_tick(&self) -> Option<String> {
        let today = self.clock.today();
        let changed = lock(&self.day).check(&today)?;
        lock(&self.host).generate(&changed);
        Some(changed)
    }

    /// A cópia automática do dia, se ainda faltar e o banco tiver dados (o relógio de hora em hora e a saída do
    /// app). Falhas vão para o log. Devolve o caminho criado.
    pub fn auto_backup(&self) -> Option<PathBuf> {
        let now = self.clock.now();
        lock(&self.host).auto_backup(&now)
    }

    /// O relógio (as ferramentas da IA usam o mesmo dos canais).
    pub fn clock(&self) -> &dyn Clock {
        self.clock.as_ref()
    }

    /// O dono da conexão, travado durante `f` (para a casca e os testes lerem o estado).
    pub fn with_host<R>(&self, f: impl FnOnce(&DataHost) -> R) -> R {
        f(&lock(&self.host))
    }
}
