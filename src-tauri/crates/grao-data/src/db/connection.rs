//! Porta de `src/main/db/connection.ts`: a conexão do app, com os mesmos PRAGMAs e as transações aninhadas.
//!
//! Além dos PRAGMAs que o `openDb` escreve (`journal_mode = WAL` fora de `:memory:`, depois
//! `foreign_keys = ON`), a conexão repete o que o `DatabaseSync` do `node:sqlite` liga sozinho e que muda o
//! comportamento do SQL ([`node_defaults`]): aspas duplas só para nomes (DQS desligado), modo defensivo,
//! chaves estrangeiras ligadas e espera zero com o banco travado (o `rusqlite` esperaria 5 s).

use rusqlite::config::DbConfig;
use rusqlite::fallible_iterator::FallibleIterator;
use rusqlite::{Batch, Connection, OpenFlags, Params};
use std::cell::Cell;
use std::path::Path;
use std::time::Duration;

/// A conexão do app. `transaction` recebe `&self` para os repositórios aninharem como no TS.
pub struct Db {
    conn: Connection,
    depth: Cell<u32>,
}

/// O que o `run` do TS devolve.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunInfo {
    pub changes: usize,
    pub last_insert_rowid: i64,
}

/// O que o `node:sqlite` faz em toda conexão nova sem que o TS peça (opções padrão do `DatabaseSync`):
/// `enableForeignKeyConstraints: true`, `enableDoubleQuotedStringLiterals: false`, `defensive: true` e
/// `timeout: 0`. Vale também para as conexões cruas (abertura e importação) das próximas tarefas.
pub fn node_defaults(c: &Connection) -> rusqlite::Result<()> {
    c.busy_timeout(Duration::ZERO)?;
    c.set_db_config(DbConfig::SQLITE_DBCONFIG_DQS_DML, false)?;
    c.set_db_config(DbConfig::SQLITE_DBCONFIG_DQS_DDL, false)?;
    c.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    c.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, true)?;
    Ok(())
}

/// Abre como o `new DatabaseSync(path)`: leitura e escrita, cria se faltar, sem URI.
fn open_raw(path: &Path) -> rusqlite::Result<Connection> {
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    node_defaults(&c)?;
    Ok(c)
}

/// O `exec` do `node:sqlite` (`sqlite3_exec`): cada comando do texto, em ordem, até o fim das linhas.
fn exec_on(c: &Connection, sql: &str) -> rusqlite::Result<()> {
    let mut batch = Batch::new(c, sql);
    while let Some(mut stmt) = batch.next()? {
        let mut rows = stmt.raw_query();
        while rows.next()?.is_some() {}
    }
    Ok(())
}

impl Db {
    /// `openDb(path)`: WAL, depois `foreign_keys = ON`. Se um PRAGMA falha (arquivo que não é banco), a conexão
    /// é fechada antes de devolver o erro (sem isso o Windows não deixa mover nem apagar o arquivo).
    pub fn open(path: &Path) -> rusqlite::Result<Db> {
        let conn = open_raw(path)?;
        // `conn` cai (e fecha) no `?` se um PRAGMA falhar.
        exec_on(&conn, "PRAGMA journal_mode = WAL")?;
        exec_on(&conn, "PRAGMA foreign_keys = ON")?;
        Ok(Db {
            conn,
            depth: Cell::new(0),
        })
    }

    /// `openDb(':memory:')`: só `foreign_keys = ON`.
    pub fn open_memory() -> rusqlite::Result<Db> {
        let conn = open_raw(Path::new(":memory:"))?;
        exec_on(&conn, "PRAGMA foreign_keys = ON")?;
        Ok(Db {
            conn,
            depth: Cell::new(0),
        })
    }

    /// Uma conexão crua, aberta e configurada por quem chama (as da importação: sem WAL, com `trusted_schema`
    /// desligado), com o `transaction` e o `exec` daqui: o `asDb` de `src/main/backup/rebuild.ts`.
    pub fn from_connection(conn: Connection) -> Db {
        Db {
            conn,
            depth: Cell::new(0),
        }
    }

    /// Abre como o `new DatabaseSync(path)` do `node:sqlite`, sem nenhum PRAGMA do app (nem WAL nem
    /// `foreign_keys`): leitura e escrita, cria se faltar, com as opções padrão dele ([`node_defaults`]).
    pub fn open_plain(path: &Path) -> rusqlite::Result<Connection> {
        open_raw(path)
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Um ou mais comandos, sem parâmetros (o `db.exec` do TS).
    pub fn exec(&self, sql: &str) -> rusqlite::Result<()> {
        exec_on(&self.conn, sql)
    }

    /// Um comando com parâmetros, executado até o fim (o `db.prepare(sql).run(...)` do TS).
    pub fn run<P: Params>(&self, sql: &str, params: P) -> rusqlite::Result<RunInfo> {
        let mut stmt = self.conn.prepare(sql)?;
        let mut rows = stmt.query(params)?;
        while rows.next()?.is_some() {}
        drop(rows);
        Ok(RunInfo {
            changes: usize::try_from(self.conn.changes()).unwrap_or(usize::MAX),
            last_insert_rowid: self.conn.last_insert_rowid(),
        })
    }

    /// `BEGIN` na primeira, `SAVEPOINT sp_<n>` nas de dentro. `Err` de `f` (ou pânico) desfaz só o próprio
    /// nível: `ROLLBACK`, ou `ROLLBACK TO sp_<n>; RELEASE sp_<n>`, e o erro original volta (uma falha ao desfazer
    /// não o mascara). `COMMIT`/`RELEASE` que falha também desfaz o nível.
    pub fn transaction<T, E: From<rusqlite::Error>>(
        &self,
        f: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        let depth = self.depth.get();
        let nested = depth > 0;
        if nested {
            self.exec(&format!("SAVEPOINT sp_{depth}"))?;
        } else {
            self.exec("BEGIN")?;
        }
        self.depth.set(depth + 1);
        let level = Level {
            db: self,
            depth,
            open: true,
        };
        let value = f()?; // `level` cai aqui e desfaz
        let end = if nested {
            format!("RELEASE sp_{depth}")
        } else {
            "COMMIT".to_string()
        };
        self.exec(&end)?; // idem
        level.finish();
        Ok(value)
    }

    /// Fecha a conexão. Se o SQLite recusar (comando ainda aberto), ela é fechada mesmo assim ao cair, e o
    /// erro volta para quem quiser registrá-lo.
    pub fn close(self) -> rusqlite::Result<()> {
        self.conn.close().map_err(|(_, e)| e)
    }
}

/// Um nível de transação aberto: se cair sem `finish` (erro, retorno antecipado ou pânico), desfaz o nível.
struct Level<'a> {
    db: &'a Db,
    depth: u32,
    open: bool,
}

impl Level<'_> {
    fn finish(mut self) {
        self.open = false;
        self.db.depth.set(self.depth);
    }
}

impl Drop for Level<'_> {
    fn drop(&mut self) {
        if !self.open {
            return;
        }
        self.db.depth.set(self.depth);
        let undo = if self.depth > 0 {
            format!("ROLLBACK TO sp_{0}; RELEASE sp_{0}", self.depth)
        } else {
            "ROLLBACK".to_string()
        };
        // O erro original é o que importa.
        let _ = self.db.exec(&undo);
    }
}

/// A mensagem que o `node:sqlite` poria em `e.message`: o texto do SQLite (`sqlite3_errmsg`) quando o erro veio
/// dele, sem acréscimo. Atenção: o `Display` do `rusqlite` acrescenta " in <sql> at offset <n>" aos erros de
/// preparo (`SqlInputError`); aqui ele não entra. Para os outros erros do `rusqlite` (tipo de coluna,
/// parâmetro), o texto dele.
pub fn error_message(e: &rusqlite::Error) -> String {
    match e {
        rusqlite::Error::SqliteFailure(_, Some(msg)) => msg.clone(),
        rusqlite::Error::SqlInputError { msg, .. } => msg.clone(),
        other => other.to_string(),
    }
}

/// Código e código estendido do SQLite (por exemplo 19 e 787 para "FOREIGN KEY constraint failed"), se o erro
/// veio dele. O estendido é o `errcode` do erro do `node:sqlite`.
pub fn sqlite_codes(e: &rusqlite::Error) -> Option<(i32, i32)> {
    match e {
        rusqlite::Error::SqliteFailure(err, _)
        | rusqlite::Error::SqlInputError { error: err, .. } => {
            Some((err.extended_code & 0xff, err.extended_code))
        }
        _ => None,
    }
}
