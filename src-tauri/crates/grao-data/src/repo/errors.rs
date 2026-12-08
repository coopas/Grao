//! O único tipo de erro da biblioteca. Junta as classes de erro do TS (`src/main/repo/errors.ts`,
//! `ValidationError`/`AmountDateError` de `src/shared/validate.ts`, `CategoryInUseError`, `TagExistsError`,
//! `GuardError`, `MaintenanceError` e os erros de backup de `src/main/backup/import.ts`) e o que vem de baixo
//! (SQLite, disco). `Display` é o `message` do erro TS correspondente; a tradução para o envelope da ponte
//! (frase da tela e códigos) fica num lugar só, `ipc::envelope` (Tarefa 10).

use crate::db::connection::error_message;
use crate::shared::backup::RefusalReason;
use std::fmt;

use super::categories::CategoryUsage;

/// Onde estão os dados de antes quando a troca falhou e não voltou (`DataAtRiskError.stage`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RiskStage {
    /// A cópia de segurança feita logo antes da importação.
    Importacao,
    /// O arquivo guardado de lado na recuperação.
    Recuperacao,
}

#[derive(Debug)]
pub enum AppError {
    /// `GuardError`: argumento da ponte recusado. A mensagem já vem pronta (`Dados inválidos: <o quê>.`).
    Guard(String),
    /// `MaintenanceError`: o banco está sendo trocado ou recuperado.
    Maintenance,
    /// `ValidationError`: os códigos na ordem dos `push`, sem repetir.
    Validation(Vec<String>),
    /// `AmountDateError`: `codes` é a lista inteira do erro TS (`'valor-data'` primeiro, depois os outros).
    AmountDate {
        first_allowed: String,
        codes: Vec<String>,
    },
    /// `NotFoundError(what)`: "Conta", "Categoria", "Etiqueta", "Cartão"...
    NotFound(&'static str),
    /// `InvalidDestinationError`.
    InvalidDestination,
    /// `CategoryInUseError`.
    CategoryInUse(CategoryUsage),
    /// `TagExistsError`: o nome da etiqueta que já existe, como está gravado.
    TagExists(String),
    /// `ExpectedError`: mensagem própria para a tela e os códigos.
    Expected {
        message: String,
        codes: Vec<String>,
    },
    /// `BackupRefusedError`.
    BackupRefused {
        reason: RefusalReason,
        message: String,
    },
    /// `DataAtRiskError`: `message` é a frase inteira, que diz onde estão os dados.
    DataAtRisk {
        kept_at: String,
        stage: RiskStage,
        message: String,
    },
    /// `ReplaceUndoneError`.
    ReplaceUndone(String),
    /// Erro do SQLite (ou do `rusqlite`). A mensagem é a crua do SQLite ([`error_message`]).
    Sqlite(rusqlite::Error),
    Io(std::io::Error),
    /// O que o TS não teria como representar (uma linha gravada fora das regras, por exemplo).
    Internal(String),
}

pub type Res<T> = Result<T, AppError>;

impl AppError {
    /// `new ValidationError(codes)`.
    pub fn validation<S: AsRef<str>>(codes: &[S]) -> AppError {
        AppError::Validation(codes.iter().map(|c| c.as_ref().to_string()).collect())
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        AppError::Sqlite(e)
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Io(e)
    }
}

/// O `message` do erro TS.
impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AppError::Guard(m)
            | AppError::ReplaceUndone(m)
            | AppError::Internal(m)
            | AppError::Expected { message: m, .. }
            | AppError::BackupRefused { message: m, .. }
            | AppError::DataAtRisk { message: m, .. } => f.write_str(m),
            AppError::Maintenance => f.write_str(
                "O Grão está trocando ou recuperando os dados agora (manutenção). Tente de novo em instantes.",
            ),
            AppError::Validation(codes) | AppError::AmountDate { codes, .. } => {
                write!(f, "Dados inválidos: {}", codes.join(", "))
            }
            AppError::NotFound(what) => write!(f, "{what} não encontrado(a)"),
            AppError::InvalidDestination => f.write_str("Categoria de destino inválida"),
            AppError::CategoryInUse(u) => write!(
                f,
                "Categoria em uso por {} item(ns)",
                u.transactions + u.children + u.recurrences
            ),
            AppError::TagExists(name) => write!(f, "Já existe a etiqueta “{name}”"),
            AppError::Sqlite(e) => f.write_str(&error_message(e)),
            AppError::Io(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for AppError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mensagens_iguais_as_do_ts() {
        assert_eq!(
            AppError::validation(&["nome", "saldo"]).to_string(),
            "Dados inválidos: nome, saldo"
        );
        assert_eq!(
            AppError::NotFound("Conta").to_string(),
            "Conta não encontrado(a)"
        );
        assert_eq!(
            AppError::InvalidDestination.to_string(),
            "Categoria de destino inválida"
        );
        let usage = CategoryUsage {
            transactions: 1,
            children: 2,
            recurrences: 1,
        };
        assert_eq!(
            AppError::CategoryInUse(usage).to_string(),
            "Categoria em uso por 4 item(ns)"
        );
        assert_eq!(
            AppError::TagExists("Ímã".into()).to_string(),
            "Já existe a etiqueta “Ímã”"
        );
        assert_eq!(
            AppError::AmountDate {
                first_allowed: "2026-12-09".into(),
                codes: vec!["valor-data".into(), "valor".into()]
            }
            .to_string(),
            "Dados inválidos: valor-data, valor"
        );
    }

    #[test]
    fn erro_do_sqlite_sem_o_trecho_do_sql() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        let e: AppError = c.execute("SELECT * FROM nada", []).unwrap_err().into();
        assert_eq!(e.to_string(), "no such table: nada");
    }
}
