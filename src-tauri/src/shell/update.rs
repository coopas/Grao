//! A atualização automática, pelo GitHub: o app instalado procura uma versão nova em segundo plano (alguns segundos
//! depois de abrir e a cada [`EVERY`]), baixa sozinho e avisa a janela; a pessoa reinicia na hora ou deixa para quando
//! fechar o app. O que vai à rede: só o `latest.json` da última versão publicada ([`ENDPOINT`], no
//! `tauri.conf.json`) e, havendo versão nova, o instalador dela, conferido pela assinatura (a chave pública também
//! está no `tauri.conf.json`). Nenhum dado da pessoa sai do computador.
//!
//! - **Quem se atualiza sozinho** ([`kind`]): o app do instalador do Windows (NSIS) e o AppImage do Linux. O
//!   portátil do Windows (e qualquer outro jeito de rodar) só avisa e abre a página da versão no navegador: o
//!   atualizador do Tauri só sabe trocar o que o instalador instalou.
//! - **Depuração nunca vai à rede:** em `debug_assertions` (o `npm run dev`, a fumaça, os testes) o modo é
//!   [`Kind::Off`] e nada é procurado.
//! - **Antes de instalar** o banco tem de estar gravado e fechado, com a cópia do dia feita: no Windows o `install`
//!   do atualizador encerra o processo sem passar pelo `RunEvent::Exit`. Quem instala chama a saída da casca antes
//!   ([`install_after_closing`]).
//! - **Sem internet ou com erro:** silencioso; só uma linha no `grao.log`.
//! - A preferência "Atualizar automaticamente" fica em `<dados>/atualizacao.json` (como a do servidor local, em
//!   `lan.json`): é deste computador, não dos dados. Fora da tabela `settings`, ela não viaja num backup `.grao` nem
//!   pode ser mudada pelo celular (que grava `settings`).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Notify;

use super::window::MAIN;

/// Os canais da casca da atualização (só a janela do PC chama; a ponte do celular nem tem o grupo).
pub const STATUS: &str = "grao:update.status";
pub const CHECK: &str = "grao:update.check";
pub const INSTALL: &str = "grao:update.install";
pub const SET_AUTO: &str = "grao:update.setAuto";
pub const OPEN_PAGE: &str = "grao:update.openPage";
pub const CHANNELS: [&str; 5] = [STATUS, CHECK, INSTALL, SET_AUTO, OPEN_PAGE];
/// O aviso para a janela de que o estado mudou (achou, baixou, falhou…).
pub const CHANGED: &str = "grao:update-changed";

/// De onde vem o `latest.json` (o mesmo do `tauri.conf.json`; um teste confere). O `latest/download` do GitHub só
/// aponta para uma versão quando ela é publicada: um rascunho de release não chega a ninguém.
#[cfg_attr(not(test), allow(dead_code))]
pub const ENDPOINT: &str = "https://github.com/coopas/Grao/releases/latest/download/latest.json";
/// As páginas das versões (o portátil abre a da versão nova).
pub const RELEASES: &str = "https://github.com/coopas/Grao/releases";
/// A primeira procura, depois de abrir: a janela e o banco primeiro.
pub const FIRST_CHECK: Duration = Duration::from_secs(10);
/// De quanto em quanto tempo procura de novo, com o app aberto.
pub const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// O máximo para a procura (o `latest.json`) e para baixar o instalador: uma conexão parada não segura o estado.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// O arquivo da preferência, na pasta dos dados.
pub const FILE: &str = "atualizacao.json";
/// O desinstalador que o instalador do Windows (NSIS do Tauri) deixa ao lado do executável.
pub const UNINSTALLER: &str = "uninstall.exe";

/// Como este executável se atualiza.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Build de depuração: nunca procura.
    Off,
    /// O instalador do Windows ou o AppImage: baixa, e instala ao reiniciar ou ao fechar.
    Install,
    /// O portátil (ou outro jeito de rodar): só avisa e abre a página da versão.
    Notify,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Off => "off",
            Kind::Install => "install",
            Kind::Notify => "notify",
        }
    }
}

/// A decisão, sem o sistema: `bundle` é o tipo de pacote que o empacotador do Tauri grava no executável
/// (`tauri::utils::platform::bundle_type`); `uninstaller` diz se há o [`UNINSTALLER`] ao lado do executável; `appimage`,
/// se a variável `APPIMAGE` existe (o runtime do AppImage a põe, e é por ela que o atualizador acha o arquivo a trocar).
///
/// No Windows o tipo gravado não basta: o empacotador grava "NSIS" no `target/release/grao.exe` antes de pô-lo no
/// instalador, e é esse mesmo arquivo que vira o portátil (o `scripts/dist.mjs` desfaz a marca na cópia do portátil).
/// O desinstalador ao lado é o que só a instalação tem; os dois juntos são a prova.
pub fn kind(
    debug: bool,
    os: &str,
    bundle: Option<BundleType>,
    uninstaller: bool,
    appimage: bool,
) -> Kind {
    if debug {
        return Kind::Off;
    }
    match (os, bundle) {
        ("windows", Some(BundleType::Nsis)) if uninstaller => Kind::Install,
        ("linux", Some(BundleType::AppImage)) if appimage => Kind::Install,
        _ => Kind::Notify,
    }
}

/// O modo deste processo.
pub fn detect() -> Kind {
    let uninstaller = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(UNINSTALLER).is_file()))
        .unwrap_or(false);
    kind(
        cfg!(debug_assertions),
        std::env::consts::OS,
        tauri::utils::platform::bundle_type(),
        uninstaller,
        std::env::var_os("APPIMAGE").is_some(),
    )
}

/// A página de uma versão. A versão vem do `latest.json` (que não é assinado): só passa o que uma versão semver tem.
pub fn release_page(version: Option<&str>) -> String {
    match version {
        Some(v)
            if !v.is_empty()
                && v.len() <= 64
                && v.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+')) =>
        {
            format!("{RELEASES}/tag/v{v}")
        }
        _ => format!("{RELEASES}/latest"),
    }
}

/// A preferência "Atualizar automaticamente": ligada por padrão (arquivo ausente ou ilegível também).
pub fn load_auto(dir: &Path) -> bool {
    std::fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value["auto"].as_bool())
        .unwrap_or(true)
}

/// Grava a preferência (num temporário trocado de uma vez, como o `lan.json`).
pub fn save_auto(dir: &Path, auto: bool) -> std::io::Result<()> {
    super::lan::write_atomic(
        &dir.join(FILE),
        json!({ "auto": auto }).to_string().as_bytes(),
    )
}

/// Em que pé está.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    /// Ainda não procurou nesta abertura.
    Idle,
    Checking,
    Downloading,
    /// Baixado e conferido: instala ao reiniciar ou ao fechar.
    Ready,
    /// Há versão nova, mas este executável não se atualiza (o portátil).
    Available,
    UpToDate,
    /// A última procura falhou (sem internet, o GitHub fora…).
    Failed,
}

impl Phase {
    fn name(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Checking => "checking",
            Phase::Downloading => "downloading",
            Phase::Ready => "ready",
            Phase::Available => "available",
            Phase::UpToDate => "up-to-date",
            Phase::Failed => "error",
        }
    }

    /// Procurando ou baixando: outra procura agora não começa.
    fn busy(self) -> bool {
        matches!(self, Phase::Checking | Phase::Downloading)
    }
}

/// O que fazer com o resultado de uma procura: `found` é a versão nova, se há. `ready` é a versão já baixada.
/// Devolve a fase seguinte e se é preciso baixar.
pub fn after_check(kind: Kind, found: Option<&str>, ready: Option<&str>) -> (Phase, bool) {
    match (kind, found) {
        (_, None) => (Phase::UpToDate, false),
        (Kind::Install, Some(v)) if ready == Some(v) => (Phase::Ready, false),
        (Kind::Install, Some(_)) => (Phase::Downloading, true),
        (_, Some(_)) => (Phase::Available, false),
    }
}

struct State {
    phase: Phase,
    /// A versão nova (achada, baixando, pronta ou disponível).
    version: Option<String>,
    /// Quando terminou a última procura (segundos unix).
    checked_at: Option<u64>,
    auto: bool,
}

/// A versão baixada e conferida, esperando o reiniciar ou o fechar.
pub struct Pending {
    pub update: Update,
    pub bytes: Vec<u8>,
}

/// Quem avisa a janela de que o estado mudou.
pub type Notifier = Box<dyn Fn(Value) + Send + Sync>;

pub struct Updater {
    kind: Kind,
    current: String,
    dir: PathBuf,
    state: Mutex<State>,
    pending: Mutex<Option<Pending>>,
    /// Acorda o laço de procura (o interruptor ligado de novo).
    wake: Notify,
    notify: Notifier,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Updater {
    /// `dir` é a pasta dos dados (a preferência), `current` a versão deste executável.
    pub fn new(kind: Kind, current: &str, dir: PathBuf, notify: Notifier) -> Arc<Updater> {
        let auto = load_auto(&dir);
        Arc::new(Updater {
            kind,
            current: current.to_string(),
            dir,
            state: Mutex::new(State {
                phase: Phase::Idle,
                version: None,
                checked_at: None,
                auto,
            }),
            pending: Mutex::new(None),
            wake: Notify::new(),
            notify,
        })
    }

    pub fn kind(&self) -> Kind {
        self.kind
    }

    fn auto(&self) -> bool {
        lock(&self.state).auto
    }

    /// O estado para a tela (Configurações e o aviso).
    pub fn status(&self) -> Value {
        let state = lock(&self.state);
        json!({
            "current": self.current,
            "mode": self.kind.name(),
            "auto": state.auto,
            "state": state.phase.name(),
            "version": state.version,
            "checkedAt": state.checked_at,
        })
    }

    fn changed(&self) {
        (self.notify)(self.status());
    }

    fn set(&self, phase: Phase, version: Option<String>, finished: bool) {
        {
            let mut state = lock(&self.state);
            state.phase = phase;
            state.version = version;
            if finished {
                state.checked_at = Some(unix_now());
            }
        }
        self.changed();
    }

    /// Começa uma procura: `false` se não procura neste modo ou se uma já está em curso.
    pub fn begin_check(&self) -> bool {
        if self.kind == Kind::Off {
            return false;
        }
        {
            let mut state = lock(&self.state);
            if state.phase.busy() {
                return false;
            }
            state.phase = Phase::Checking;
        }
        self.changed();
        true
    }

    /// A procura terminou; devolve se é preciso baixar `found`. Uma versão já baixada só continua valendo se o
    /// `latest.json` ainda anuncia exatamente ela: se a versão foi tirada do ar (um rascunho de volta, uma versão com
    /// defeito), ou se há outra, a baixada sai e não é instalada.
    pub fn checked(&self, found: Option<&str>) -> bool {
        let ready = {
            let mut pending = lock(&self.pending);
            let ready = pending.as_ref().map(|p| p.update.version.clone());
            if ready.is_some() && ready.as_deref() != found {
                *pending = None;
            }
            ready
        };
        let (phase, download) = after_check(self.kind, found, ready.as_deref());
        let version = match phase {
            Phase::UpToDate => None,
            _ => found.map(str::to_string),
        };
        self.set(phase, version, !download);
        download
    }

    /// Baixou e conferiu.
    pub fn downloaded(&self, pending: Pending) {
        let version = pending.update.version.clone();
        *lock(&self.pending) = Some(pending);
        grao_data::report!("atualização: a versão {version} foi baixada e conferida");
        self.set(Phase::Ready, Some(version), true);
    }

    /// A procura ou o download falhou: só o log (sem a tela insistir). Uma versão já baixada continua pronta.
    pub fn failed(&self, what: &str, error: &str) {
        grao_data::report!("atualização: não deu para {what}: {error}");
        let ready = lock(&self.pending)
            .as_ref()
            .map(|p| p.update.version.clone());
        match ready {
            Some(v) => self.set(Phase::Ready, Some(v), true),
            None => self.set(Phase::Failed, None, true),
        }
    }

    /// Liga ou desliga a procura sozinha (e guarda para a próxima abertura). Ligada de novo, procura já.
    pub fn set_auto(&self, auto: bool) {
        lock(&self.state).auto = auto;
        if let Err(error) = save_auto(&self.dir, auto) {
            grao_data::report!("atualização: não deu para gravar a preferência: {error}");
        }
        if auto {
            self.wake.notify_one();
        }
        self.changed();
    }

    /// A versão baixada, tirada daqui (quem instala fica com ela: nunca duas instalações).
    pub fn take_pending(&self) -> Option<Pending> {
        lock(&self.pending).take()
    }

    /// A página da versão achada (ou a da última, sem versão).
    pub fn page(&self) -> String {
        release_page(lock(&self.state).version.as_deref())
    }
}

/// Procura (e, no modo que instala, baixa). Silenciosa: os erros vão para o log.
pub async fn check(app: &AppHandle, up: &Updater) {
    if !up.begin_check() {
        return;
    }
    let updater = match app.updater_builder().timeout(CHECK_TIMEOUT).build() {
        Ok(updater) => updater,
        Err(error) => return up.failed("procurar", &error.to_string()),
    };
    let update = match updater.check().await {
        Ok(update) => update,
        Err(error) => return up.failed("procurar", &error.to_string()),
    };
    let found = update.as_ref().map(|u| u.version.clone());
    if let Some(version) = &found {
        grao_data::report!("atualização: há a versão {version}");
    }
    let (Some(update), true) = (update, up.checked(found.as_deref())) else {
        return;
    };
    let download = update.download(|_, _| {}, || {});
    match tokio::time::timeout(DOWNLOAD_TIMEOUT, download).await {
        Ok(Ok(bytes)) => up.downloaded(Pending { update, bytes }),
        Ok(Err(error)) => up.failed("baixar", &error.to_string()),
        Err(_) => up.failed("baixar", "passou do tempo"),
    }
}

/// O laço em segundo plano: a primeira procura [`FIRST_CHECK`] depois de abrir, e depois a cada [`EVERY`] (ou
/// quando o interruptor é ligado de novo). Com o interruptor desligado, só dorme. Não roda em [`Kind::Off`].
pub fn spawn(app: AppHandle, up: Arc<Updater>) {
    if up.kind == Kind::Off {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            if up.auto() {
                check(&app, &up).await;
            }
            let _ = tokio::time::timeout(EVERY, up.wake.notified()).await;
        }
    });
}

/// Fecha o app de verdade (`close`: a cópia do dia e o banco fechado) e só então instala. Se a instalação voltar com
/// erro, `close` já rodou: quem chama decide (reabrir o app).
pub fn install_after_closing(
    close: impl FnOnce(),
    install: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    close();
    install()
}

/// Instala a versão baixada. No Windows o atualizador abre o instalador (modo passivo, só a barra de progresso) e
/// encerra este processo; `restart` diz se o instalador abre o app de novo no fim. No Linux o AppImage é trocado no
/// lugar e o processo continua (quem chama reinicia, se quiser).
pub fn install(pending: Pending, restart: bool) -> Result<(), String> {
    let version = pending.update.version.clone();
    grao_data::report!("atualização: instalando a versão {version}");
    pending
        .update
        .restart_after_install(restart)
        .install(&pending.bytes)
        .map_err(|error| error.to_string())
}

/// Abre a página no navegador padrão, sem esperar.
pub fn open_page(url: &str) {
    let program = super::dialogs::folder_opener(std::env::consts::OS);
    match std::process::Command::new(program).arg(url).spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Err(error) => grao_data::report!("atualização: não deu para abrir a página: {error}"),
    }
}

/// Os canais da tela. `close` fecha o app de verdade antes de instalar (a saída da casca). `None`: o canal não é
/// deste módulo.
pub fn serve(
    app: &AppHandle,
    up: &Arc<Updater>,
    channel: &str,
    args: &[Value],
    close: impl FnOnce(),
) -> Option<Result<Value, String>> {
    Some(match channel {
        STATUS => Ok(up.status()),
        CHECK => {
            if up.kind != Kind::Off {
                let (app, up) = (app.clone(), up.clone());
                tauri::async_runtime::spawn(async move { check(&app, &up).await });
            }
            Ok(up.status())
        }
        SET_AUTO => match args.first() {
            Some(Value::Bool(auto)) => {
                up.set_auto(*auto);
                Ok(up.status())
            }
            _ => Err("Dados inválidos: ligado.".to_string()),
        },
        OPEN_PAGE => {
            if up.kind != Kind::Off {
                open_page(&up.page());
            }
            Ok(Value::Null)
        }
        INSTALL => {
            let Some(pending) = (up.kind == Kind::Install)
                .then(|| up.take_pending())
                .flatten()
            else {
                return Some(Err(grao_data::ipc::envelope::GENERIC.to_string()));
            };
            let result = install_after_closing(close, || install(pending, true));
            match result {
                // Linux: o AppImage novo está no lugar; abre de novo, já nele.
                Ok(()) => app.request_restart(),
                // O banco já fechou: o app não pode seguir assim. Abre de novo (na versão de agora).
                Err(error) => {
                    grao_data::report!("atualização: a instalação falhou: {error}");
                    app.request_restart();
                }
            }
            Ok(Value::Null)
        }
        _ => return None,
    })
}

/// O aviso para a janela.
pub fn window_notifier(app: &AppHandle) -> Notifier {
    let app = app.clone();
    Box::new(move |status: Value| {
        if app.get_webview_window(MAIN).is_none() {
            return;
        }
        if let Err(error) = app.emit_to(MAIN, CHANGED, status) {
            grao_data::report!("atualização: não deu para avisar a janela: {error}");
        }
    })
}

#[cfg(test)]
mod tests;
