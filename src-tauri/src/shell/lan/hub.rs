//! O estado compartilhado do servidor local: os digests e o registro de mudanças, os celulares conectados, as
//! tentativas de token erradas e o canal de avisos para todos os celulares.

use std::collections::{BTreeMap, HashMap};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use grao_data::ipc::Api;
use serde_json::{json, Value};
use tokio::sync::broadcast;

use super::digest::{changed_tables, overall, table_digests};
use super::journal::{Catchup, Journal};

/// Erros de token seguidos que um endereço pode ter antes de esperar [`BLOCK_FOR`].
pub const MAX_FAILURES: u32 = 5;
pub const BLOCK_FOR: Duration = Duration::from_secs(60);

/// O relógio unix em segundos (trocado nos testes).
pub type UnixClock = Arc<dyn Fn() -> u64 + Send + Sync>;

pub fn system_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Uma mudança vista pelo servidor: quando, em quais tabelas, e o digest geral depois dela.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Changed {
    pub ts: u64,
    pub tables: Vec<String>,
    pub digest: String,
}

impl Changed {
    pub fn message(&self) -> String {
        json!({ "type": "changed", "ts": self.ts, "tables": self.tables, "digest": self.digest })
            .to_string()
    }
}

/// Um celular conectado (para a lista em Configurações).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Client {
    pub ip: IpAddr,
    pub since: u64,
}

struct SyncState {
    journal: Journal,
    /// O digest geral de agora (`None` até a primeira conferência).
    digest: Option<String>,
}

pub struct Hub {
    dir: PathBuf,
    clock: UnixClock,
    sync: Mutex<SyncState>,
    clients: Mutex<BTreeMap<u64, Client>>,
    next_client: AtomicU64,
    failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    out: broadcast::Sender<String>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Hub {
    pub fn new(dir: PathBuf, clock: UnixClock) -> Hub {
        let now = clock();
        let journal = Journal::load(&dir, now);
        let (out, _) = broadcast::channel(256);
        Hub {
            dir,
            clock,
            sync: Mutex::new(SyncState {
                journal,
                digest: None,
            }),
            clients: Mutex::new(BTreeMap::new()),
            next_client: AtomicU64::new(1),
            failures: Mutex::new(HashMap::new()),
            out,
        }
    }

    pub fn now(&self) -> u64 {
        (self.clock)()
    }

    /// Recebe os avisos para os celulares (um por conexão).
    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.out.subscribe()
    }

    /// Manda um aviso a todos os celulares conectados.
    pub fn broadcast(&self, message: String) {
        let _ = self.out.send(message);
    }

    /// Começa a acompanhar (o servidor acabou de ligar). Quando o servidor estava desligado, ninguém conferia: o
    /// registro passa a cobrir só a partir de agora, e as tabelas diferentes da última conferência entram como
    /// mudadas.
    pub fn resume(&self, api: &Api) {
        let now = self.now();
        let mut sync = lock(&self.sync);
        sync.journal.since = now;
        sync.journal.entries.clear();
        drop(sync);
        self.check(api);
    }

    /// Confere os digests depois de algo que pode ter gravado. Se alguma tabela mudou, anota no registro, grava o
    /// arquivo, avisa todos os celulares e devolve a mudança.
    pub fn check(&self, api: &Api) -> Option<Changed> {
        let digests = api.with_host(|host| host.db().map(table_digests))?;
        let digests = match digests {
            Ok(digests) => digests,
            Err(error) => {
                grao_data::report!("lan: não deu para calcular o digest: {error}");
                return None;
            }
        };
        let now = self.now();
        let mut sync = lock(&self.sync);
        let digest = overall(&digests);
        sync.digest = Some(digest.clone());
        if sync.journal.digests.is_empty() {
            // Nunca conferido: só guarda a referência (não há "antes" para comparar).
            sync.journal.digests = digests;
            sync.journal.prune(now);
            self.save(&sync.journal);
            return None;
        }
        let tables = changed_tables(&sync.journal.digests, &digests);
        if tables.is_empty() {
            return None;
        }
        sync.journal.digests = digests;
        sync.journal.record(now, &tables);
        self.save(&sync.journal);
        drop(sync);
        let changed = Changed {
            ts: now,
            tables,
            digest,
        };
        self.broadcast(changed.message());
        Some(changed)
    }

    fn save(&self, journal: &Journal) {
        if let Err(error) = journal.save(&self.dir) {
            grao_data::report!("lan: não deu para gravar o registro: {error}");
        }
    }

    /// O digest geral de agora (calcula se ainda não há).
    pub fn digest(&self, api: &Api) -> Option<String> {
        if let Some(digest) = lock(&self.sync).digest.clone() {
            return Some(digest);
        }
        self.check(api);
        lock(&self.sync).digest.clone()
    }

    /// A resposta ao `hello` de um celular: o digest de agora e o que ele precisa reler.
    pub fn welcome(&self, api: &Api, last: Option<u64>, his: Option<&str>) -> Value {
        let digest = self.digest(api);
        let now = self.now();
        let catchup = if digest.is_some() && digest.as_deref() == his {
            Catchup::Nothing
        } else {
            match lock(&self.sync).journal.changed_since(last, now) {
                // O digest é outro, mas o registro não viu mudança: não dá para confiar, relê tudo.
                Catchup::Nothing => Catchup::Everything,
                other => other,
            }
        };
        let tables = match catchup {
            Catchup::Nothing => json!([]),
            Catchup::Tables(tables) => json!(tables),
            Catchup::Everything => Value::Null,
        };
        json!({ "type": "welcome", "ts": now, "digest": digest, "tables": tables })
    }

    /// Um endereço está bloqueado por erros de token seguidos.
    pub fn blocked(&self, ip: IpAddr) -> bool {
        let mut failures = lock(&self.failures);
        match failures.get(&ip) {
            Some((count, at)) if *count >= MAX_FAILURES => {
                if at.elapsed() < BLOCK_FOR {
                    true
                } else {
                    failures.remove(&ip);
                    false
                }
            }
            _ => false,
        }
    }

    pub fn failed(&self, ip: IpAddr) {
        let mut failures = lock(&self.failures);
        let entry = failures.entry(ip).or_insert((0, Instant::now()));
        entry.0 += 1;
        entry.1 = Instant::now();
    }

    pub fn succeeded(&self, ip: IpAddr) {
        lock(&self.failures).remove(&ip);
    }

    pub fn join(&self, ip: IpAddr) -> u64 {
        let id = self.next_client.fetch_add(1, Ordering::Relaxed);
        lock(&self.clients).insert(
            id,
            Client {
                ip,
                since: self.now(),
            },
        );
        id
    }

    pub fn leave(&self, id: u64) {
        lock(&self.clients).remove(&id);
    }

    pub fn clients(&self) -> Vec<Client> {
        lock(&self.clients).values().cloned().collect()
    }
}
