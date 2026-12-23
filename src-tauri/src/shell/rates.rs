//! A busca das taxas do CDI no Banco Central (série 4389 do SGS). Só existe pedido se alguma caixinha rende pelo CDI, e
//! ele leva só a série e as datas: nenhum saldo, nome ou identificador sai do computador.
//!
//! O que buscar, a conferência e a gravação são de `grao_data::invest::rates`: uma resposta ruim, vazia ou incompleta
//! nunca apaga o que já está guardado, e as telas mostram sempre o que há no banco, sem esperar a rede. Roda num fio
//! próprio (alguns segundos depois de abrir e de tempos em tempos) e em "Atualizar agora".

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use grao_data::invest::rates::{mark_checked, needed_ranges, store_payload, CDI};
use grao_data::ipc::Api;
use grao_data::repo::settings::get_ui_setting;
use serde_json::{json, Value};

pub const REFRESH: &str = "grao:rates.refresh";
/// A preferência "Atualizar o CDI pela internet": ligada, a não ser que valha `nao`.
const SETTING: &str = "atualizarCdi";
const BASE: &str = "https://api.bcb.gov.br";
/// O tempo máximo de cada tentativa.
const TIMEOUT: Duration = Duration::from_secs(10);
const ATTEMPTS: u32 = 3;
/// O maior corpo aceito (dez anos de taxas não chegam a 200 KB).
const BODY_MAX: usize = 2 * 1024 * 1024;
/// O máximo que se obedece de um `Retry-After`; mais que isso, fica para a próxima busca.
const RETRY_AFTER_MAX: Duration = Duration::from_secs(30);
/// Quando buscar sozinho: depois de abrir e, daí em diante, a cada intervalo.
const FIRST: Duration = Duration::from_secs(8);
const EVERY: Duration = Duration::from_secs(4 * 60 * 60);

/// Por que uma busca não deu certo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Why {
    /// Sem conexão, prazo esgotado ou o servidor falhando: tentar mais tarde.
    Offline,
    /// O servidor recusou o pedido, ou respondeu o que não se entende.
    Refused,
}

/// O que uma tentativa disse.
enum Try {
    Done(String),
    Again(Option<Duration>),
    Stop,
}

/// `2025-01-02` → `02/01/2025`.
fn sgs(date: &str) -> String {
    format!("{}/{}/{}", &date[8..10], &date[5..7], &date[..4])
}

fn url(base: &str, from: &str, to: &str) -> String {
    format!(
        "{base}/dados/serie/bcdata.sgs.{CDI}/dados?formato=json&dataInicial={}&dataFinal={}",
        sgs(from),
        sgs(to)
    )
}

/// Um tempo a mais, sorteado, de zero a `max`.
fn jitter(max: Duration) -> Duration {
    let mut b = [0u8; 2];
    let _ = getrandom::fill(&mut b);
    max.mul_f64(f64::from(u16::from_le_bytes(b)) / f64::from(u16::MAX))
}

async fn attempt(client: &reqwest::Client, url: &str) -> Try {
    let Ok(mut response) = client.get(url).send().await else {
        return Try::Again(None);
    };
    let status = response.status().as_u16();
    let wait = response
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse().ok())
        .map(Duration::from_secs);
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(part)) if body.len() + part.len() <= BODY_MAX => body.extend_from_slice(&part),
            Ok(Some(_)) => return Try::Stop,
            Ok(None) => break,
            Err(_) => return Try::Again(None),
        }
    }
    let body = String::from_utf8(body).unwrap_or_default();
    match status {
        200 => Try::Done(body),
        // O SGS responde 404, em JSON, a um intervalo sem nenhuma taxa (um feriado prolongado, hoje cedo).
        404 if serde_json::from_str::<Value>(&body).is_ok_and(|v| v.is_object()) => {
            Try::Done("[]".into())
        }
        429 => Try::Again(wait.or(Some(Duration::ZERO))),
        500.. => Try::Again(wait),
        _ => Try::Stop,
    }
}

/// O corpo da resposta, com até [`ATTEMPTS`] tentativas e espera crescente (a partir de `pause`) nos erros
/// passageiros.
async fn fetch(client: &reqwest::Client, url: &str, pause: Duration) -> Result<String, Why> {
    for n in 0..ATTEMPTS {
        match attempt(client, url).await {
            Try::Done(body) => return Ok(body),
            Try::Stop => return Err(Why::Refused),
            Try::Again(asked) => {
                if asked.is_some_and(|a| a > RETRY_AFTER_MAX) {
                    return Err(Why::Offline);
                }
                if n + 1 < ATTEMPTS {
                    let wait = pause * 2u32.pow(n);
                    tokio::time::sleep(asked.unwrap_or_default().max(wait) + jitter(pause)).await;
                }
            }
        }
    }
    Err(Why::Offline)
}

/// Quem busca. Uma busca por vez, para todas as caixinhas.
pub struct Rates {
    api: Arc<Api>,
    base: String,
    pause: Duration,
    /// Falso na fumaça: nada vai à rede.
    online: bool,
    /// Avisa as telas de que as taxas mudaram.
    notify: Arc<dyn Fn() + Send + Sync>,
    one: Mutex<()>,
    stopped: AtomicBool,
}

impl Rates {
    pub fn new(api: Arc<Api>, online: bool, notify: Arc<dyn Fn() + Send + Sync>) -> Arc<Rates> {
        Rates::with(api, online, notify, BASE.into(), Duration::from_secs(1))
    }

    fn with(
        api: Arc<Api>,
        online: bool,
        notify: Arc<dyn Fn() + Send + Sync>,
        base: String,
        pause: Duration,
    ) -> Arc<Rates> {
        Arc::new(Rates {
            api,
            base,
            pause,
            online,
            notify,
            one: Mutex::new(()),
            stopped: AtomicBool::new(false),
        })
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
    }

    /// Busca o que falta e grava. `asked`: a pessoa pediu (vale mesmo com a preferência desligada).
    /// `{ state, added, revised }`, com `state` `ok`, `nada` (nenhuma caixinha usa o CDI), `desligado`, `sem-rede`
    /// ou `recusado`. Espera a rede: nunca no fio principal, e sem segurar o banco enquanto espera.
    pub fn refresh(&self, asked: bool) -> Value {
        let answer = |state: &str, added: usize, revised: usize| json!({ "state": state, "added": added, "revised": revised });
        if !self.online {
            return answer("desligado", 0, 0);
        }
        let _one = self.one.lock().unwrap_or_else(|e| e.into_inner());
        let today = self.api.clock().today();
        let ranges = self.api.with_host(|host| {
            let db = host.db()?;
            let off = get_ui_setting(db, SETTING).ok()?.as_deref() == Some("nao");
            Some((off, needed_ranges(db, &today).ok()?))
        });
        let ranges = match ranges {
            Some((true, _)) if !asked => return answer("desligado", 0, 0),
            Some((_, ranges)) if !ranges.is_empty() => ranges,
            _ => return answer("nada", 0, 0),
        };
        super::banks::install_crypto();
        let client = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("Grao/", env!("CARGO_PKG_VERSION")))
            .build();
        let Ok(client) = client else {
            return answer("sem-rede", 0, 0);
        };
        let (mut added, mut revised) = (0, 0);
        let mut failed = None;
        for (from, to) in &ranges {
            if self.stopped.load(Ordering::SeqCst) {
                break;
            }
            let url = url(&self.base, from, to);
            let got = tauri::async_runtime::block_on(fetch(&client, &url, self.pause));
            let stored = got.and_then(|body| {
                self.api
                    .with_host(|host| host.db().map(|db| store_payload(db, &body, from, to)))
                    .and_then(Result::ok)
                    .and_then(Result::ok)
                    .ok_or(Why::Refused)
            });
            match stored {
                Ok(s) => {
                    added += s.added;
                    revised += s.revised;
                }
                Err(why) => {
                    grao_data::report!("cdi: a busca de {from} a {to} não deu certo ({why:?})");
                    failed = Some(why);
                    // Sem rede, os outros intervalos também não viriam.
                    if why == Why::Offline {
                        break;
                    }
                }
            }
        }
        if failed.is_none() {
            self.api
                .with_host(|host| host.db().map(|db| mark_checked(db).is_ok()));
        }
        if added + revised > 0 {
            (self.notify)();
        }
        let state = match failed {
            None => "ok",
            Some(Why::Offline) => "sem-rede",
            Some(Why::Refused) => "recusado",
        };
        answer(state, added, revised)
    }
}

/// O fio que busca sozinho. Não segura o processo vivo.
pub fn spawn(rates: Arc<Rates>) {
    if !rates.online {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("grao-cdi".into())
        .spawn(move || {
            let mut wait = FIRST;
            loop {
                std::thread::sleep(wait);
                if rates.stopped.load(Ordering::SeqCst) {
                    return;
                }
                let round = std::panic::AssertUnwindSafe(|| rates.refresh(false));
                if std::panic::catch_unwind(round).is_err() {
                    grao_data::report!("cdi: uma busca falhou (pânico)");
                }
                wait = EVERY;
            }
        });
    if let Err(error) = spawned {
        grao_data::report!("cdi: não deu para ligar a busca: {error}");
    }
}

#[cfg(test)]
mod tests;
