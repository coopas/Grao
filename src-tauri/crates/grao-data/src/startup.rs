//! Porta de `src/main/startup.ts`: abrir `<pasta>/grao.db`, migrando se preciso (com a cópia de antes de migrar),
//! e fazer a cópia automática do dia e a geração das cobranças. Nunca apaga nem sobrescreve o banco: se ele não
//! abrir, devolve o motivo (a tela de recuperação lista as cópias pelo [`crate::data_host::DataHost`]).

use crate::backup::auto::run_auto_backup;
use crate::backup::files::{clean_temp, free_path};
use crate::backup::import::copy_live;
use crate::clock::LocalNow;
use crate::data_host::UNEXPECTED_DETAIL;
use crate::db::audit::{type_audit, unreadable_detail};
use crate::db::connection::{sqlite_codes, Db};
use crate::db::migrate::{assert_migration_list, migrate, MigrateError, Migration, APP_ID};
use crate::db::read::js_string;
use crate::db::schema::structure_problem;
use crate::repo::recurrences::generate_due;
use crate::repo::{AppError, Res};
use crate::shared::backup::{RecoveryAccess, RecoveryReason};
use std::borrow::Cow;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const DB_FILE: &str = "grao.db";
pub const BACKUPS_DIR: &str = "backups";

/// Por que o arquivo não abriu, quando não é "ocupado": a pasta não aceita gravação, ou o disco está cheio.
pub type AccessProblem = RecoveryAccess;

/// As frases da tela de recuperação (`DETAIL`).
pub struct Detail {
    pub damaged: &'static str,
    pub not_grao: &'static str,
    pub wrong_shape: &'static str,
    pub missing: &'static str,
    pub inaccessible: &'static str,
    pub read_only: &'static str,
    pub disk_full: &'static str,
    pub newer: &'static str,
    pub migration: &'static str,
    pub no_safety_copy: &'static str,
}

pub const DETAIL: Detail = Detail {
    damaged: "O arquivo de dados está danificado e não pôde ser aberto.",
    not_grao: "O arquivo de dados não é um banco do Grão.",
    wrong_shape: "O arquivo de dados tem o carimbo do Grão, mas não a forma dos dados que o Grão grava (tabelas faltando ou a mais). Ele não foi apagado nem mudado.",
    missing: "O arquivo de dados não foi encontrado na pasta dos dados, ou está vazio.",
    inaccessible: "O arquivo de dados não pôde ser aberto agora; talvez outro programa esteja usando o arquivo. Até onde o Grão consegue ver, não há nada de errado com os dados.",
    read_only: "A pasta de dados não aceita gravação (sem permissão, ou num disco só de leitura). O Grão precisa gravar nela para abrir os dados; nada foi mudado.",
    disk_full: "O disco está cheio: o Grão não consegue gravar na pasta de dados. Nada foi mudado.",
    newer: "O arquivo de dados foi feito por uma versão mais nova do Grão.",
    migration: "Não foi possível atualizar os dados para esta versão do Grão. Eles continuam como estavam.",
    no_safety_copy: "Não foi possível guardar uma cópia dos dados antes de atualizá-los, então nada foi mudado.",
};

/// O desfecho da abertura. `reason: Erro` (com [`UNEXPECTED_DETAIL`]) é onde o `startup` do TS lança em vez de
/// devolver (um erro cru do SQLite ao migrar ou ao conferir a estrutura): o `DataHost` do TS faz o mesmo.
pub enum Startup {
    Ok(Db),
    Failed {
        reason: RecoveryReason,
        /// O texto da tela de recuperação: uma das frases fixas, ou a da conferência de tipos (que nomeia a tabela
        /// e as linhas).
        detail: Cow<'static, str>,
        newer_version: bool,
        access: Option<AccessProblem>,
    },
}

impl std::fmt::Debug for Startup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Startup::Ok(_) => f.write_str("Ok(Db)"),
            Startup::Failed {
                reason,
                detail,
                newer_version,
                access,
            } => f
                .debug_struct("Failed")
                .field("reason", reason)
                .field("detail", detail)
                .field("newer_version", newer_version)
                .field("access", access)
                .finish(),
        }
    }
}

fn fail(reason: RecoveryReason, detail: &'static str) -> Startup {
    Startup::Failed {
        reason,
        detail: Cow::Borrowed(detail),
        newer_version: false,
        access: None,
    }
}

// Códigos primários do SQLite que querem dizer "o conteúdo está estragado". Qualquer outra falha ao abrir ou ler
// (BUSY, LOCKED, CANTOPEN, IOERR, PERM...) pode ser passageira: arquivo em uso, antivírus.
const SQLITE_CORRUPT: i32 = 11;
const SQLITE_NOTADB: i32 = 26;
const SQLITE_READONLY: i32 = 8;
const SQLITE_FULL: i32 = 13;

/// A falha diz que o conteúdo do arquivo está estragado (e não só que não deu para abrir agora): o código primário
/// (`errcode & 0xff`) é `CORRUPT` ou `NOTADB`.
pub fn is_damage(e: &rusqlite::Error) -> bool {
    sqlite_codes(e).is_some_and(|(_, ext)| {
        let p = ext & 0xff;
        p == SQLITE_CORRUPT || p == SQLITE_NOTADB
    })
}

/// O `code` que o Node põe num erro de arquivo (o do libuv), para os que mudam a frase.
fn node_code(e: &io::Error) -> Option<&'static str> {
    if let Some(code) = e.raw_os_error() {
        return if cfg!(windows) {
            // `uv_translate_sys_error` do libuv.
            match code {
                5 | 1314 => Some("EPERM"),
                998 | 10013 | 740 | 1920 => Some("EACCES"),
                19 => Some("EROFS"),
                39 | 112 => Some("ENOSPC"),
                _ => None,
            }
        } else {
            match code {
                1 => Some("EPERM"),
                13 => Some("EACCES"),
                30 => Some("EROFS"),
                28 => Some("ENOSPC"),
                _ => None,
            }
        };
    }
    // Erro sem código do sistema (feito à mão): pelo tipo.
    match e.kind() {
        io::ErrorKind::PermissionDenied => Some("EACCES"),
        io::ErrorKind::ReadOnlyFilesystem => Some("EROFS"),
        io::ErrorKind::StorageFull => Some("ENOSPC"),
        _ => None,
    }
}

/// Falha de acesso em palavras (`accessFailure`): a pasta que não aceita gravação (EACCES, EPERM, EROFS;
/// SQLITE_READONLY) e o disco cheio (ENOSPC; SQLITE_FULL) têm frase própria; o resto (BUSY, LOCKED, CANTOPEN…) é
/// "talvez outro programa".
pub fn access_failure(e: &AppError) -> (&'static str, Option<AccessProblem>) {
    let (code, primary) = match e {
        AppError::Io(e) => (node_code(e), None),
        AppError::Sqlite(e) => (None, sqlite_codes(e).map(|(_, ext)| ext & 0xff)),
        _ => (None, None),
    };
    if code == Some("ENOSPC") || primary == Some(SQLITE_FULL) {
        return (DETAIL.disk_full, Some(RecoveryAccess::DiscoCheio));
    }
    if matches!(code, Some("EACCES" | "EPERM" | "EROFS")) || primary == Some(SQLITE_READONLY) {
        return (DETAIL.read_only, Some(RecoveryAccess::SomenteLeitura));
    }
    (DETAIL.inaccessible, None)
}

fn inaccessible(e: &AppError) -> Startup {
    let (detail, access) = access_failure(e);
    Startup::Failed {
        reason: RecoveryReason::Inacessivel,
        detail: Cow::Borrowed(detail),
        newer_version: false,
        access,
    }
}

/// O que `probe` achou.
enum Probe {
    New,
    Grao(i64),
    Failed(Startup),
}

/// `unreadable(e)`: estragado, ou não deu para ler agora (com o motivo de acesso).
fn unreadable(e: &AppError) -> Probe {
    match e {
        AppError::Sqlite(s) if is_damage(s) => {
            Probe::Failed(fail(RecoveryReason::Corrompido, DETAIL.damaged))
        }
        _ => Probe::Failed(inaccessible(e)),
    }
}

/// O erro de `migrate`/`structure_problem` como o TS o vê: o SQLite cru, ou outra coisa.
fn from_migrate(e: MigrateError) -> AppError {
    match e {
        MigrateError::Sqlite(e) => AppError::Sqlite(e),
        other => AppError::Internal(other.to_string()),
    }
}

/// Há cópias ou arquivos guardados de lado: um banco que some não é uma primeira abertura.
fn has_kept_data(data_dir: &Path, backups_dir: &Path) -> bool {
    let any = |dir: &Path, prefixes: &[&str]| -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false; // pasta que não existe (ou não é pasta)
        };
        entries.filter_map(Result::ok).any(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            // `^(a|b)-.*\.db$` (o `.` do JS não casa quebra de linha).
            prefixes.iter().any(|p| {
                name.strip_prefix(p)
                    .and_then(|r| r.strip_prefix('-'))
                    .and_then(|r| r.strip_suffix(".db"))
                    .is_some_and(|mid| !mid.contains(['\n', '\r', '\u{2028}', '\u{2029}']))
            })
        })
    };
    any(backups_dir, &["auto", "pre-importacao", "pre-migracao"])
        || any(data_dir, &["corrompido", "anterior"])
}

fn read_number(c: &rusqlite::Connection, sql: &str) -> Res<i64> {
    // `Number(Object.values(row)[0] ?? 0)` de um PRAGMA: sempre inteiro.
    let mut stmt = c.prepare(sql)?;
    let mut rows = stmt.query([])?;
    Ok(match rows.next()? {
        Some(r) => r.get::<_, i64>(0)?,
        None => 0,
    })
}

fn probe_open(live: &Path, list: &[Migration], missing_ok: bool, latest: i64) -> Res<Probe> {
    let raw = Db::open_plain(live)?;
    let app_id = read_number(&raw, "PRAGMA application_id")?;
    let version = read_number(&raw, "PRAGMA user_version")?;
    let empty = !raw
        .prepare("SELECT 1 FROM sqlite_master LIMIT 1")?
        .exists([])?;
    if app_id == 0 && empty {
        return Ok(if missing_ok {
            Probe::New
        } else {
            Probe::Failed(fail(RecoveryReason::Ausente, DETAIL.missing))
        });
    }
    if app_id != APP_ID {
        return Ok(Probe::Failed(fail(
            RecoveryReason::Corrompido,
            DETAIL.not_grao,
        )));
    }
    if version > latest {
        return Ok(Probe::Failed(Startup::Failed {
            reason: RecoveryReason::Migracao,
            detail: Cow::Borrowed(DETAIL.newer),
            newer_version: true,
            access: None,
        }));
    }
    let check: Vec<String> = {
        let mut stmt = raw.prepare("PRAGMA integrity_check(1)")?;
        let rows = stmt.query_map([], |r| Ok(js_string(r.get_ref(0)?).unwrap_or_default()))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    if check.len() != 1 || check[0] != "ok" {
        return Ok(Probe::Failed(fail(
            RecoveryReason::Corrompido,
            DETAIL.damaged,
        )));
    }
    // Já na versão do app: a estrutura (não o texto, que nunca deixa a pessoa de fora) é conferida aqui, antes de
    // abrir do jeito normal (que liga o WAL). Numa versão anterior a partir da 2 (a que o 0.2 e o 0.3 conferiam), a
    // estrutura é a dessa versão, conferida também antes da cópia e da migração: um arquivo de outra forma não
    // ganha cópia nem tabela nova e sai como entrou. A v1 segue sem essa conferência (o 0.2 migrava e conferia
    // depois; as versões de desenvolvimento da v1 tinham outras formas).
    if version == latest {
        if let Some(problem) = structure_problem(&raw, list).map_err(from_migrate)? {
            crate::report!("abertura: o banco não tem a forma do Grão: {problem}");
            return Ok(Probe::Failed(fail(
                RecoveryReason::Corrompido,
                DETAIL.wrong_shape,
            )));
        }
    } else if version >= 2 {
        let earlier: Vec<Migration> = list
            .iter()
            .filter(|m| i64::from(m.version) <= version)
            .copied()
            .collect();
        if let Some(problem) = structure_problem(&raw, &earlier).map_err(from_migrate)? {
            crate::report!("abertura: o banco não tem a forma do Grão: {problem}");
            return Ok(Probe::Failed(fail(
                RecoveryReason::Corrompido,
                DETAIL.wrong_shape,
            )));
        }
    }
    Ok(Probe::Grao(version))
}

/// Olha o banco antes de abrir do jeito normal (que liga o WAL e migra): uma conexão comum, só com leituras, não
/// muda nenhum byte de um arquivo que não seja do Grão ou seja de versão mais nova.
fn probe(live: &Path, list: &[Migration], missing_ok: bool) -> Probe {
    let latest = list.iter().map(|m| i64::from(m.version)).max().unwrap_or(0);
    // `existsSync` engole qualquer erro (sem permissão também é "não existe").
    let size: i64 = match fs::metadata(live) {
        Err(_) => -1,
        Ok(m) if !m.is_file() => {
            return Probe::Failed(fail(RecoveryReason::Inacessivel, DETAIL.inaccessible))
        }
        Ok(m) => i64::try_from(m.len()).unwrap_or(i64::MAX),
    };
    if size <= 0 {
        return if missing_ok {
            Probe::New
        } else {
            Probe::Failed(fail(RecoveryReason::Ausente, DETAIL.missing))
        };
    }
    match probe_open(live, list, missing_ok, latest) {
        Ok(p) => p,
        Err(e) => {
            crate::report!("abertura: o banco não pôde ser lido: {e}");
            unreadable(&e)
        }
    }
}

/// `^pre-migracao-v<version>(-\d{8}-\d{6})?(-\d+)?\.db$`.
fn is_pre_migration_of(name: &str, version: i64) -> bool {
    let Some(rest) = name.strip_prefix(&format!("pre-migracao-v{version}")) else {
        return false;
    };
    let digits = |s: &str, n: Option<usize>| {
        !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()) && n.is_none_or(|n| s.len() == n)
    };
    // `(-\d+)?\.db$`
    let tail = |t: &str| {
        t == ".db"
            || t.strip_prefix('-')
                .and_then(|t| t.strip_suffix(".db"))
                .is_some_and(|d| digits(d, None))
    };
    // Com o grupo do carimbo `-\d{8}-\d{6}`, ou sem ele.
    let stamped = rest
        .strip_prefix('-')
        .and_then(|r| Some((r.get(..8)?, r.get(8..)?)))
        .and_then(|(day, r)| {
            let r = r.strip_prefix('-')?;
            Some((day, r.get(..6)?, r.get(6..)?))
        })
        .is_some_and(|(day, time, r)| digits(day, Some(8)) && digits(time, Some(6)) && tail(r));
    stamped || tail(rest)
}

/// Os bytes de dois arquivos são iguais. (O TS compara o sha256 dos dois; bytes iguais ⇔ mesmo resumo.)
fn same_bytes(a: &[u8], other: &Path) -> io::Result<bool> {
    Ok(fs::read(other)? == a)
}

/// Guarda a cópia de antes de migrar da `version` (o `from` cru do `migrate`, que pode ser 0 ou negativo) e devolve
/// o caminho da cópia que fica. Sempre faz uma cópia nova (`VACUUM INTO`, nome datado só como rótulo); se outra
/// cópia pré-migração dessa versão (nome novo ou antigo `pre-migracao-v<N>.db`) tem exatamente os mesmos bytes, a
/// nova é apagada. Uma migração que falha a cada abertura fica então com uma cópia só, e qualquer mudança nos dados
/// gera outra. Se a comparação não der para fazer, as duas ficam. Falha se a cópia nova falhar.
pub fn take_pre_migration_copy(
    backups_dir: &Path,
    live: &Path,
    version: i64,
    now: &LocalNow,
) -> Res<PathBuf> {
    fs::create_dir_all(backups_dir)?;
    let fresh = free_path(
        backups_dir,
        &format!("pre-migracao-v{version}-{}", now.stamp()),
    );
    copy_live(live, &fresh, now)?;

    let compared = (|| -> io::Result<Option<PathBuf>> {
        let fresh_bytes = fs::read(&fresh)?;
        for entry in fs::read_dir(backups_dir)? {
            let name = entry?.file_name();
            let other = backups_dir.join(&name);
            if other == fresh || !is_pre_migration_of(&name.to_string_lossy(), version) {
                continue;
            }
            // Conferido aqui mesmo, logo antes de apagar: a nova só sai se existe outra idêntica.
            match same_bytes(&fresh_bytes, &other) {
                Ok(true) => {}
                _ => continue, // diferente, ou não deu para ler: não serve de garantia
            }
            fs::remove_file(&fresh)?;
            return Ok(Some(other));
        }
        Ok(None)
    })();
    match compared {
        Ok(Some(other)) => Ok(other),
        Ok(None) => Ok(fresh),
        Err(e) => {
            crate::report!(
                "abertura: não deu para comparar a cópia antes da migração; as duas ficam: {e}"
            );
            Ok(fresh)
        }
    }
}

/// Abre `<data_dir>/grao.db`, migrando se preciso, e faz a cópia automática do dia e a geração das cobranças.
/// `allow_fresh`: cria um banco vazio mesmo se o arquivo sumiu e há cópias guardadas ("Começar do zero"); sem isso,
/// um banco ausente só é criado na primeira abertura (sem nada guardado na pasta). `list`: as migrações
/// ([`crate::db::migrate::migrations`] no app; outras nos testes).
pub fn startup(data_dir: &Path, now: &LocalNow, allow_fresh: bool, list: &[Migration]) -> Startup {
    // Lista de migrações inválida: recusada antes de escrever qualquer arquivo (nem a cópia de segurança).
    if let Err(e) = assert_migration_list(list) {
        crate::report!("abertura: {e}");
        return fail(RecoveryReason::Migracao, DETAIL.migration);
    }
    if let Err(e) = fs::create_dir_all(data_dir) {
        crate::report!("abertura: a pasta dos dados não pôde ser criada: {e}");
        return inaccessible(&AppError::Io(e));
    }
    let live = data_dir.join(DB_FILE);
    let backups_dir = data_dir.join(BACKUPS_DIR);

    // Restos de uma importação ou cópia interrompida no meio.
    for dir in [data_dir, backups_dir.as_path()] {
        if let Err(e) = clean_temp(dir) {
            crate::report!("abertura: não foi possível limpar temporários: {e}");
        }
    }

    let latest = list.iter().map(|m| i64::from(m.version)).max().unwrap_or(0);
    let missing_ok = allow_fresh || !has_kept_data(data_dir, &backups_dir);
    let found = match probe(&live, list, missing_ok) {
        Probe::Failed(s) => return s,
        p => p,
    };

    if let Probe::Grao(version) = found {
        if version >= 1 && version < latest {
            if let Err(e) = take_pre_migration_copy(&backups_dir, &live, version, now) {
                crate::report!("abertura: cópia antes da migração falhou: {e}");
                return fail(RecoveryReason::Migracao, DETAIL.no_safety_copy);
            }
        }
    }

    let db = match Db::open(&live) {
        Ok(db) => db,
        Err(e) => {
            crate::report!("abertura: o banco não abriu: {e}");
            return if is_damage(&e) {
                fail(RecoveryReason::Corrompido, DETAIL.damaged)
            } else {
                inaccessible(&AppError::Sqlite(e))
            };
        }
    };
    let close = |db: Db| {
        if let Err(e) = db.close() {
            crate::report!("abertura: a conexão não fechou: {e}");
        }
    };
    if let Err(e) = migrate(&db, list) {
        close(db);
        return match e {
            MigrateError::Newer(_) => Startup::Failed {
                reason: RecoveryReason::Migracao,
                detail: Cow::Borrowed(DETAIL.newer),
                newer_version: true,
                access: None,
            },
            MigrateError::Foreign => fail(RecoveryReason::Corrompido, DETAIL.not_grao),
            MigrateError::Failed { .. } => {
                crate::report!("abertura: {e}");
                fail(RecoveryReason::Migracao, DETAIL.migration)
            }
            // O TS lança (`throw e`) e o DataHost mostra a recuperação com o motivo `erro`.
            other => {
                crate::report!("abertura: falha inesperada: {other}");
                fail(RecoveryReason::Erro, UNEXPECTED_DETAIL)
            }
        };
    }
    // Carimbo e versão certos não bastam: com outra forma, toda tela falharia; vai para a recuperação. (Um banco já
    // na versão do app foi conferido em `probe`; aqui, o que acabou de ser migrado.)
    match structure_problem(db.conn(), list) {
        Ok(None) => {}
        Ok(Some(problem)) => {
            crate::report!("abertura: o banco não tem a forma do Grão: {problem}");
            close(db);
            return fail(RecoveryReason::Corrompido, DETAIL.wrong_shape);
        }
        Err(e) => {
            crate::report!("abertura: falha inesperada: {e}");
            close(db);
            return fail(RecoveryReason::Erro, UNEXPECTED_DETAIL);
        }
    }
    // A forma certa ainda não basta: um valor gravado por fora que os leitores recusam (um valor quebrado em
    // centavos, um blob numa descrição) deixaria toda tela com "Algo deu errado". Vai para a recuperação, com a
    // tabela e as linhas no texto (diferença declarada do 0.2, que abria). Ver `db::audit`.
    match type_audit(db.conn()) {
        Ok(found) if found.is_empty() => {}
        Ok(found) => {
            for u in &found {
                crate::report!(
                    "abertura: valores que os leitores recusam em {} (linhas {:?})",
                    u.table,
                    u.rows
                );
            }
            close(db);
            return Startup::Failed {
                reason: RecoveryReason::DadosIlegiveis,
                detail: Cow::Owned(unreadable_detail(&found)),
                newer_version: false,
                access: None,
            };
        }
        Err(e) => {
            crate::report!("abertura: falha inesperada: {e}");
            close(db);
            return fail(RecoveryReason::Erro, UNEXPECTED_DETAIL);
        }
    }

    // A cópia do dia nunca impede a abertura.
    if let Err(e) = run_auto_backup(&db, &backups_dir, now) {
        crate::report!("abertura: cópia automática falhou: {e}");
    }
    // As cobranças das recorrências que venceram com o app fechado (depois da cópia do dia, que guarda os dados de
    // antes). Nunca impede a abertura: a falha vai para o log e a próxima geração tenta de novo.
    generate_due(&db, &now.date);
    Startup::Ok(db)
}

#[cfg(test)]
pub(crate) mod tests;
