//! Porta de `src/main/data-host.ts`: o dono da única conexão com o banco vivo. Toda troca de arquivo passa por
//! [`DataHost::swap`]: fecha a conexão, faz o trabalho e reabre; sem conexão (no meio da troca, ou se a abertura
//! falhou), [`DataHost::db`] é `None` e os canais de dados respondem "manutenção". Se a abertura falhar, guarda o
//! motivo para a tela de recuperação.
//!
//! Quem segura o `DataHost` atrás de um `Mutex` (o [`crate::ipc::Api`]) faz da troca uma operação só: uma chamada
//! que chega no meio espera a troca acabar, como as chamadas do 0.2 esperavam o processo principal (síncrono)
//! terminar a troca, e então vê o estado novo.

use crate::backup::auto::run_auto_backup;
use crate::backup::kept::list_kept_copies;
use crate::clock::LocalNow;
use crate::db::connection::Db;
use crate::db::migrate::migrations;
use crate::repo::recurrences::generate_due;
use crate::repo::Res;
use crate::shared::backup::{KeptCopy, RecoveryAccess, RecoveryReason, RecoveryStatus};
use crate::startup::{startup, Startup, BACKUPS_DIR, DB_FILE};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};

/// A frase da recuperação quando a abertura falhou por algo que ninguém previu.
pub const UNEXPECTED_DETAIL: &str = "Algo inesperado impediu o Grão de abrir os seus dados.";

/// O motivo da última abertura que falhou (o `RecoveryStatus` sem as cópias).
#[derive(Debug, Clone)]
struct Failure {
    reason: RecoveryReason,
    detail: String,
    newer_version: Option<bool>,
    access: Option<RecoveryAccess>,
}

pub struct DataHost {
    data_dir: PathBuf,
    current: Option<Db>,
    failure: Option<Failure>,
    /// Aviso de uma troca que deixou o arquivo estragado: (frase, cópia de logo antes). Vale até o banco abrir de novo.
    at_risk: Option<(String, String)>,
    /// Quantas vezes o banco abriu: muda a cada troca do arquivo.
    opened: u64,
}

impl DataHost {
    /// Um dono sem conexão; [`DataHost::start`] abre.
    pub fn new(data_dir: PathBuf) -> DataHost {
        DataHost {
            data_dir,
            current: None,
            failure: None,
            at_risk: None,
            opened: 0,
        }
    }

    /// Muda sempre que o banco é aberto de novo. Quem guarda algo sobre os dados na memória (o desfazer e as prévias
    /// da IA) confere por aqui se ainda fala do mesmo arquivo.
    pub fn opened(&self) -> u64 {
        self.opened
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn live_path(&self) -> PathBuf {
        self.data_dir.join(DB_FILE)
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.data_dir.join(BACKUPS_DIR)
    }

    /// A conexão aberta; `None` = manutenção (no meio de uma troca ou na recuperação).
    pub fn db(&self) -> Option<&Db> {
        self.current.as_ref()
    }

    /// `None` com o banco aberto; o motivo, se a abertura falhou, e todas as cópias guardadas.
    pub fn status(&self, now: &LocalNow) -> Option<RecoveryStatus> {
        let failure = self.failure.as_ref()?;
        let copies: Vec<KeptCopy> =
            list_kept_copies(&self.data_dir, &self.backups_dir(), &now.date).unwrap_or_default();
        let (detail, at_risk_copy) = match &self.at_risk {
            Some((detail, copy)) => (detail.clone(), Some(copy.clone())),
            None => (failure.detail.clone(), None),
        };
        Some(RecoveryStatus {
            reason: failure.reason,
            detail,
            newer_version: failure.newer_version,
            access: failure.access,
            copies,
            at_risk_copy,
            data_dir: self.data_dir.to_string_lossy().into_owned(),
        })
    }

    /// O motivo da abertura que falhou, sem listar as cópias: `None` exatamente quando [`DataHost::status`] é `None`.
    pub fn failure_reason(&self) -> Option<RecoveryReason> {
        self.failure.as_ref().map(|f| f.reason)
    }

    /// Uma troca deixou o arquivo estragado e o banco não reabriu: a tela de recuperação mostra `detail` no lugar do
    /// motivo e aponta `copy` (a cópia de logo antes), mesmo depois de recarregar. Só vale com a abertura falhando.
    pub fn mark_at_risk(&mut self, detail: String, copy: String) {
        if self.failure.is_some() {
            self.at_risk = Some((detail, copy));
        }
    }

    fn open(&mut self, now: &LocalNow, allow_fresh: bool) {
        // Último recurso: a tela de recuperação aparece mesmo com um erro que ninguém previu.
        let s = catch_unwind(AssertUnwindSafe(|| {
            startup(&self.data_dir, now, allow_fresh, migrations())
        }));
        match s {
            Ok(Startup::Ok(db)) => {
                self.current = Some(db);
                self.opened += 1;
                self.failure = None;
                self.at_risk = None;
            }
            Ok(Startup::Failed {
                reason,
                detail,
                newer_version,
                access,
            }) => {
                self.failure = Some(Failure {
                    reason,
                    detail: detail.into_owned(),
                    newer_version: newer_version.then_some(true),
                    access,
                });
            }
            Err(_) => {
                crate::report!("abertura: falha inesperada (pânico)");
                self.failure = Some(Failure {
                    reason: RecoveryReason::Erro,
                    detail: UNEXPECTED_DETAIL.to_string(),
                    newer_version: None,
                    access: None,
                });
            }
        }
    }

    /// Abre o banco (na partida do app, e em "Tentar de novo" na recuperação).
    pub fn start(&mut self, now: &LocalNow) {
        self.close();
        self.open(now, false);
    }

    /// Fecha a conexão, roda `work` e reabre, mesmo se `work` falhar (o erro volta depois). `allow_fresh`: reabre
    /// criando um banco vazio se o arquivo não estiver lá ("Começar do zero").
    pub fn swap(
        &mut self,
        now: &LocalNow,
        allow_fresh: bool,
        work: impl FnOnce() -> Res<()>,
    ) -> Res<()> {
        /// O `finally` do TS: reabre ao cair, também quando `work` entra em pânico (senão o dono ficaria sem conexão
        /// e sem motivo de falha: os canais de dados responderiam "manutenção" para sempre e a recuperação diria que
        /// está tudo aberto).
        struct Reopen<'a> {
            host: &'a mut DataHost,
            now: &'a LocalNow,
            allow_fresh: bool,
        }
        impl Drop for Reopen<'_> {
            fn drop(&mut self) {
                self.host.open(self.now, self.allow_fresh);
            }
        }
        self.close();
        let _reopen = Reopen {
            host: self,
            now,
            allow_fresh,
        };
        work()
    }

    /// Cópia automática do dia, se ainda faltar e o banco tiver dados (relógio de hora em hora e saída do app).
    /// Falhas são registradas e ignoradas. Devolve o caminho criado.
    pub fn auto_backup(&self, now: &LocalNow) -> Option<PathBuf> {
        let db = self.current.as_ref()?;
        match run_auto_backup(db, &self.backups_dir(), now) {
            Ok(path) => path,
            Err(e) => {
                crate::report!("cópia automática: {e}");
                None
            }
        }
    }

    /// Cobranças das recorrências até `today`, só com o banco aberto: nunca durante uma troca nem na recuperação.
    /// Devolve quantas linhas criou (a geração registra as próprias falhas).
    pub fn generate(&self, today: &str) -> usize {
        match &self.current {
            Some(db) => generate_due(db, today),
            None => 0,
        }
    }

    /// Fecha a conexão (sem conexão, nada). O `close()` do `node:sqlite` não falha (`sqlite3_close_v2`); aqui uma
    /// recusa do SQLite vai para o log, e a conexão é solta mesmo assim.
    pub fn close(&mut self) {
        if let Some(db) = self.current.take() {
            if let Err(e) = db.close() {
                crate::report!("dados: a conexão não fechou: {e}");
            }
        }
    }
}

impl Drop for DataHost {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests;
