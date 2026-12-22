//! O segundo plano, no Windows: fechar a janela deixa o Grão rodando no ícone perto do relógio, e ele pode abrir com o
//! computador, só no ícone. Nos outros sistemas nada disso existe: fechar encerra o app.
//!
//! - As escolhas ficam em `<dados>/segundo-plano.json`, fora da tabela `settings` (como `lan.json`): são deste
//!   computador, não viajam num backup nem podem ser mudadas pelo celular.
//! - "Abrir com o Windows" não fica no arquivo: o estado é o do próprio Windows (`startup`).
//! - Sem o ícone (não deu para criar), fechar encerra: o app nunca fica rodando sem um jeito de voltar a ele.
//! - Na primeira vez que a pessoa fecha a janela, a página explica onde o Grão ficou ([`NOTICE`]).

// As decisões compilam (e são testadas) em todo sistema, mas só o Windows usa todas.
#![cfg_attr(not(windows), allow(dead_code))]

pub mod startup;
#[cfg(windows)]
pub mod tray;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

use serde_json::{json, Value};

use startup::Startup;

/// Os canais da casca (só a janela do PC chama).
pub const STATUS: &str = "grao:background.status";
pub const SET_KEEP: &str = "grao:background.setKeep";
pub const SET_AUTOSTART: &str = "grao:background.setAutostart";
pub const HIDE: &str = "grao:background.hide";
pub const QUIT: &str = "grao:background.quit";
pub const CHANNELS: [&str; 5] = [STATUS, SET_KEEP, SET_AUTOSTART, HIDE, QUIT];
/// O aviso para a janela: a pessoa fechou pela primeira vez, explique o ícone.
pub const NOTICE: &str = "grao:background-notice";
/// O argumento de quem abre só no ícone (a entrada de "Abrir com o Windows").
pub const FLAG: &str = "--segundo-plano";
pub const FILE: &str = "segundo-plano.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Prefs {
    /// "Continuar em segundo plano ao fechar".
    pub keep: bool,
    /// A pessoa já viu o aviso da primeira vez.
    pub noticed: bool,
    /// A próxima abertura mostra a janela, mesmo com [`FLAG`] (o app reiniciou para se atualizar, a pedido).
    pub show_next: bool,
}

impl Default for Prefs {
    fn default() -> Prefs {
        Prefs {
            keep: true,
            noticed: false,
            show_next: false,
        }
    }
}

impl Prefs {
    /// Arquivo ausente ou ilegível: o padrão.
    pub fn load(dir: &Path) -> Prefs {
        let value = std::fs::read_to_string(dir.join(FILE))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .unwrap_or(Value::Null);
        let default = Prefs::default();
        Prefs {
            keep: value["continuar"].as_bool().unwrap_or(default.keep),
            noticed: value["avisado"].as_bool().unwrap_or(default.noticed),
            show_next: value["mostrar"].as_bool().unwrap_or(default.show_next),
        }
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        let text = json!({
            "continuar": self.keep,
            "avisado": self.noticed,
            "mostrar": self.show_next,
        })
        .to_string();
        super::lan::write_atomic(&dir.join(FILE), text.as_bytes())
    }
}

/// O que se sabe na hora em que a pessoa fecha a janela.
#[derive(Clone, Copy, Debug)]
pub struct Close {
    pub keep: bool,
    /// O ícone existe.
    pub tray: bool,
    pub noticed: bool,
    /// A página sabe mostrar o aviso (a tela de recuperação e uma página que falhou, não).
    pub ready: bool,
    /// O aviso já foi pedido nesta abertura (fechou de novo sem responder).
    pub asked: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseAction {
    /// Encerra, como sempre foi.
    Exit,
    /// Fica aberta e explica.
    Notice,
    /// Some, e o app continua no ícone.
    Hide,
}

/// A regra de fechar. Sem ter como explicar (e nunca explicado), encerra: ninguém fica com o app aberto sem saber.
pub fn close_action(c: Close) -> CloseAction {
    if !c.keep || !c.tray {
        CloseAction::Exit
    } else if c.noticed || c.asked {
        CloseAction::Hide
    } else if c.ready {
        CloseAction::Notice
    } else {
        CloseAction::Exit
    }
}

/// Os argumentos pedem para abrir só no ícone.
pub fn has_flag<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter().any(|a| a.as_ref() == FLAG)
}

/// O que um canal pede à casca, depois de atendido aqui.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    None,
    Hide,
    Quit,
}

pub struct Background {
    dir: PathBuf,
    prefs: Mutex<Prefs>,
    /// `None`: este executável não mexe na inicialização (depuração, fumaça, outros sistemas).
    startup: Option<Box<dyn Startup>>,
    exe: PathBuf,
    tray: AtomicBool,
    ready: AtomicBool,
    asked: AtomicBool,
    /// Esta abertura mostra a janela mesmo com [`FLAG`].
    show_now: bool,
}

impl Background {
    pub fn new(dir: PathBuf, exe: PathBuf, startup: Option<Box<dyn Startup>>) -> Background {
        let mut prefs = Prefs::load(&dir);
        let show_now = std::mem::take(&mut prefs.show_next);
        let background = Background {
            dir,
            prefs: Mutex::new(prefs),
            startup,
            exe,
            tray: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            asked: AtomicBool::new(false),
            show_now,
        };
        if show_now {
            background.save(prefs);
        }
        background.repair();
        background
    }

    fn prefs(&self) -> MutexGuard<'_, Prefs> {
        self.prefs.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, prefs: Prefs) -> bool {
        match prefs.save(&self.dir) {
            Ok(()) => true,
            Err(error) => {
                grao_data::report!("segundo plano: não deu para gravar a preferência: {error}");
                false
            }
        }
    }

    fn change(&self, f: impl FnOnce(&mut Prefs)) -> bool {
        let mut prefs = self.prefs();
        f(&mut prefs);
        self.save(*prefs)
    }

    /// O executável mudou de lugar (o portátil): a entrada que aponta para um arquivo que não existe mais passa a
    /// apontar para este. Uma entrada que ainda vale (o instalado, com o portátil aberto agora) não é tocada.
    fn repair(&self) {
        let Some(startup) = &self.startup else { return };
        let Some(command) = startup.command() else {
            return;
        };
        if startup::exe_of(&command).is_some_and(|exe| exe.is_file()) {
            return;
        }
        if let Err(error) = startup.write(&startup::command_for(&self.exe)) {
            grao_data::report!("segundo plano: não deu para corrigir a inicialização: {error}");
        }
    }

    /// O ícone foi criado.
    pub fn tray_ready(&self) {
        self.tray.store(true, Ordering::Relaxed);
    }

    /// Esta abertura fica só no ícone. `db_open`: com o banco fechado a janela aparece, com a recuperação.
    pub fn start_hidden<S: AsRef<str>>(&self, args: &[S], db_open: bool) -> bool {
        has_flag(args) && !self.show_now && db_open && self.tray.load(Ordering::Relaxed)
    }

    /// A página recarregou: só volta a saber do aviso quando perguntar o estado de novo.
    pub fn page_loading(&self) {
        self.ready.store(false, Ordering::Relaxed);
    }

    /// A pessoa fechou a janela.
    pub fn close_requested(&self) -> CloseAction {
        let prefs = *self.prefs();
        let action = close_action(Close {
            keep: prefs.keep,
            tray: self.tray.load(Ordering::Relaxed),
            noticed: prefs.noticed,
            ready: self.ready.load(Ordering::Relaxed),
            asked: self.asked.load(Ordering::Relaxed),
        });
        if action == CloseAction::Notice {
            self.asked.store(true, Ordering::Relaxed);
        }
        action
    }

    /// O app vai reiniciar com a janela à vista (a atualização, a pedido, ou o WebView2 que caiu): ela volta à vista (o instalador repassa os argumentos
    /// desta abertura, que podem ter [`FLAG`]).
    pub fn show_next_open(&self) {
        self.change(|p| p.show_next = true);
    }

    fn status(&self) -> Value {
        let autostart = match &self.startup {
            Some(s) if s.command().is_none() => "off",
            Some(s) if s.blocked() => "blocked",
            Some(_) => "on",
            None => "unavailable",
        };
        json!({
            "supported": self.tray.load(Ordering::Relaxed),
            "keep": self.prefs().keep,
            "autostart": autostart,
        })
    }

    /// Os canais da tela. `None`: o canal não é deste módulo.
    pub fn serve(&self, channel: &str, args: &[Value]) -> Option<(Result<Value, String>, Effect)> {
        let flag = || match args.first() {
            Some(Value::Bool(on)) => Ok(*on),
            _ => Err("Dados inválidos: ligado.".to_string()),
        };
        let generic = || grao_data::ipc::envelope::GENERIC.to_string();
        Some(match channel {
            STATUS => {
                self.ready.store(true, Ordering::Relaxed);
                (Ok(self.status()), Effect::None)
            }
            SET_KEEP => {
                let result = flag().and_then(|on| {
                    let before = self.prefs().keep;
                    if self.change(|p| p.keep = on) {
                        return Ok(self.status());
                    }
                    self.prefs().keep = before;
                    Err(generic())
                });
                (result, Effect::None)
            }
            SET_AUTOSTART => {
                let result = flag().and_then(|on| {
                    let startup = self.startup.as_ref().ok_or_else(generic)?;
                    let done = if on {
                        startup.write(&startup::command_for(&self.exe))
                    } else {
                        startup.remove()
                    };
                    done.map_err(|error| {
                        grao_data::report!("segundo plano: inicialização: {error}");
                        generic()
                    })?;
                    Ok(self.status())
                });
                (result, Effect::None)
            }
            HIDE => {
                self.change(|p| p.noticed = true);
                // Desligado no meio do caminho, ou sem ícone: esconder deixaria o app sem volta.
                let effect = if self.tray.load(Ordering::Relaxed) {
                    Effect::Hide
                } else {
                    Effect::None
                };
                (Ok(Value::Null), effect)
            }
            QUIT => (Ok(Value::Null), Effect::Quit),
            _ => return None,
        })
    }
}

/// O Windows está desligando ou encerrando a sessão.
pub fn system_shutting_down() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN};
        // SAFETY: leitura de um número do sistema, sem ponteiros.
        unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) != 0 }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(test)]
mod tests;
