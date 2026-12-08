//! Porta do resto de `src/main/backup/import.ts` (a conferência, `inspectBackup`, está em [`super::inspect`]):
//! preparar o arquivo que entra, trocar o banco vivo com uma cópia de segurança conferida antes, voltar essa cópia
//! se algo falhar depois de começar a troca, e a rotação das cópias de antes de importar.
//!
//! A ordem de `importBackup` é a do TS, passo a passo (ver o relatório da Tarefa 12): confere → cópia de segurança
//! conferida → prepara → troca → confere o vivo; uma falha depois da troca volta a cópia de segurança **sem
//! reconstruir**; a rotação roda no fim, dê certo ou não, menos quando os dados ficaram em risco.

use super::export::vacuum_into;
use super::files::{
    failpoint, free_path, open_read_only, remove_file_force, remove_with_side_files,
    rename_retrying, same_path, side_files, sync_dir, sync_file, temp_beside, touches_live,
    write_via,
};
use super::inspect::{has_pending_wal, inspect_backup, integrity_of, looks_like_sqlite, Integrity};
use super::rebuild::{from_migrate, rebuild_from_rows, unreadable_data};
use crate::clock::LocalNow;
use crate::db::connection::Db;
use crate::db::migrate::{migrate, migrations, APP_ID, SCHEMA_VERSION};
use crate::db::read::js_string;
use crate::db::schema::structure_problem;
use crate::repo::errors::RiskStage;
use crate::repo::{AppError, Res};
use crate::shared::backup::{
    copies_to_prune, refusal_text, InspectResult, PruneCandidate, RefusalReason,
};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Recusa de um arquivo com o carimbo e a versão do Grão, mas outra forma.
pub const NOT_GRAO_SHAPE: &str = "Este arquivo não é um backup válido do Grão: ele tem o carimbo do Grão, mas não a forma dos dados que o Grão grava. Os seus dados atuais não foram alterados.";

/// Quantas cópias de antes de importar ficam guardadas (o mesmo número das automáticas, `AUTO_KEEP`).
pub const PRE_IMPORT_KEEP: usize = 7;

/// Falha antes da troca: o banco vivo não foi tocado, e a mensagem diz isso.
const UNTOUCHED: &str = "Os seus dados atuais não foram alterados.";

/// `new BackupRefusedError(reason)`, com a frase de `REFUSAL_TEXT`.
pub fn refused(reason: RefusalReason) -> AppError {
    AppError::BackupRefused {
        reason,
        message: refusal_text(reason).to_string(),
    }
}

/// `new DataAtRiskError(keptAt, cause, stage)`: a troca falhou no meio e nem a volta automática deu certo.
pub fn data_at_risk(kept_at: &Path, stage: RiskStage) -> AppError {
    let kept_at = kept_at.to_string_lossy().into_owned();
    AppError::DataAtRisk {
        message: format!(
            "A troca dos dados não terminou e o Grão não conseguiu voltar sozinho ao estado anterior. Os seus dados de antes estão guardados em {kept_at}. Não apague esse arquivo; feche o Grão e abra de novo."
        ),
        kept_at,
        stage,
    }
}

/// O backup não migra para esta versão (importar ou recuperar): nada foi trocado.
pub fn migration_refused() -> AppError {
    AppError::Expected {
        message: format!(
            "Não foi possível atualizar este backup para esta versão do Grão. {UNTOUCHED}"
        ),
        codes: vec!["migracao".to_string()],
    }
}

/// O Windows tira o ponto e o espaço do fim de cada nome de um caminho comum (sem `\\?\`): `x.grao.` abriria
/// `x.grao`. O `fs` do Node não tira (ele passa tudo com `\\?\`), mas o SQLite tira, e a mistura dos dois lê um
/// arquivo e abre outro. Um caminho que vem de fora (o arquivo escolhido, o destino de salvar) com um nome assim
/// é recusado antes de qualquer leitura ou escrita: nunca se lê nem se grava um arquivo diferente do nomeado.
/// `last`: confere também o último nome (o arquivo); sem ele, só as pastas. Fora do Windows, nunca.
pub fn win32_strips_name(path: &Path, last: bool) -> bool {
    if !cfg!(windows) {
        return false;
    }
    use std::path::{Component, Prefix};
    let mut names: Vec<&std::ffi::OsStr> = Vec::new();
    for c in path.components() {
        match c {
            // Com `\\?\` o Windows não mexe no nome.
            Component::Prefix(p)
                if matches!(
                    p.kind(),
                    Prefix::Verbatim(_) | Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(..)
                ) =>
            {
                return false
            }
            Component::Normal(n) => names.push(n),
            _ => {}
        }
    }
    if !last {
        names.pop();
    }
    names.iter().any(|n| {
        let s = n.to_string_lossy();
        s.ends_with('.') || s.ends_with(' ')
    })
}

/// Recusa (com erro) o que não pode ser importado sobre `live`: o próprio banco vivo ou um anexo dele
/// (`banco-atual`), ou um arquivo que a conferência recusa (com o motivo dela).
pub fn assert_importable(backup: &Path, live: &Path) -> Res<()> {
    // O TS recusa como ilegível o nome com ponto ou espaço no fim (lê um arquivo que o SQLite não abre), menos quando
    // existe o mesmo nome sem o ponto, que ele importaria no lugar do escolhido: aqui sempre ilegível.
    if win32_strips_name(backup, true) {
        return Err(refused(RefusalReason::Ilegivel));
    }
    if touches_live(backup, live) {
        return Err(refused(RefusalReason::BancoAtual));
    }
    match inspect_backup(backup) {
        InspectResult::Ok(_) => Ok(()),
        InspectResult::Refused(reason) => Err(refused(reason.into())),
    }
}

fn pragma_int(db: &Db, name: &str) -> Res<i64> {
    // PRAGMA de número: sempre inteiro.
    Ok(db
        .conn()
        .query_row(&format!("PRAGMA {name}"), [], |r| r.get::<_, i64>(0))?)
}

fn integrity_rows(db: &Db, sql: &str) -> Res<Vec<String>> {
    let mut stmt = db.conn().prepare(sql)?;
    let rows = stmt.query_map([], |r| Ok(js_string(r.get_ref(0)?).unwrap_or_default()))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// As conferências do temporário (já aberto do jeito normal) antes de migrar, a migração e a estrutura.
fn check_and_migrate(db: &Db) -> Res<()> {
    let app_id = pragma_int(db, "application_id")?;
    let version = pragma_int(db, "user_version")?;
    if app_id != APP_ID {
        return Err(refused(RefusalReason::NaoEGrao));
    }
    if version > i64::from(SCHEMA_VERSION) {
        return Err(refused(RefusalReason::VersaoMaisNova));
    }
    match integrity_of(&integrity_rows(db, "PRAGMA integrity_check(100)")?) {
        Integrity::Damaged => return Err(refused(RefusalReason::Corrompido)),
        Integrity::Rule(table) => return Err(unreadable_data(&table, None)),
        Integrity::Ok => {}
    }
    // Nada do esquema do arquivo roda: gatilho ou visão (com qualquer nome) recusa antes de migrar.
    db.exec("PRAGMA trusted_schema = OFF")?;
    let has_code = db
        .conn()
        .prepare("SELECT 1 AS x FROM sqlite_master WHERE type IN ('trigger', 'view')")?
        .exists([])?;
    if has_code {
        return Err(AppError::BackupRefused {
            reason: RefusalReason::NaoEGrao,
            message: NOT_GRAO_SHAPE.to_string(),
        });
    }
    migrate(db, migrations()).map_err(from_migrate)?;
    // Carimbo e versão do Grão não bastam: tabelas e colunas têm de ser as do app (nada a menos, nada a mais).
    match structure_problem(db.conn(), migrations()) {
        Ok(None) => Ok(()),
        Ok(Some(problem)) => {
            crate::report!("backup com a forma errada: {problem}");
            Err(AppError::BackupRefused {
                reason: RefusalReason::NaoEGrao,
                message: NOT_GRAO_SHAPE.to_string(),
            })
        }
        Err(e) => Err(from_migrate(e)),
    }
}

/// Fecha uma conexão; uma recusa do SQLite só vai para o log (o `close()` do `node:sqlite` não falha).
fn close_quietly(db: Db, what: &str) {
    if let Err(e) = db.close() {
        crate::report!("{what}: a conexão não fechou: {e}");
    }
}

/// Prepara o arquivo que vai entrar no lugar do banco: copia `source` (aberto só para leitura) para um temporário
/// na pasta do banco, confere carimbo, versão, integridade e que não há gatilho nem visão, migra o temporário e
/// confere a estrutura. Com `rebuild`, o arquivo que volta é um banco NOVO, criado pelas migrações do app, com as
/// linhas do backup copiadas para ele ([`rebuild_from_rows`]): o esquema do arquivo nunca entra. Sem `rebuild` (só
/// para pôr de volta a cópia de segurança que o próprio app acabou de fazer do banco vivo), volta o temporário
/// migrado. Em qualquer falha apaga os temporários e devolve o erro. O banco vivo não é tocado.
///
/// Desvio declarado: a falha de uma migração (`MigrationError` no TS) já volta como a recusa `migracao`
/// ([`migration_refused`]), que é o que os dois que chamam (`replaceWith` e `recoverFromBackup`) fariam com ela.
pub fn stage_replacement(
    source: &Path,
    live: &Path,
    now: &LocalNow,
    rebuild: bool,
) -> Res<PathBuf> {
    let temp = temp_beside(live, now);
    let mut fresh: Option<PathBuf> = None;
    let done = caught(|| -> Res<PathBuf> {
        {
            let src = open_read_only(source)?;
            src.execute("VACUUM INTO ?", [temp.to_string_lossy().as_ref()])?;
        }
        let db = Db::open(&temp)?;
        let checked = check_and_migrate(&db);
        close_quietly(db, "importação");
        checked?;
        if !rebuild {
            sync_file(&temp)?;
            return Ok(temp.clone());
        }
        let f = temp_beside(live, now);
        fresh = Some(f.clone());
        rebuild_from_rows(&temp, &f)?;
        // A mesma conferência de tipos da abertura (`db::audit`): um backup ou uma cópia com valores que os leitores
        // recusam não entra (senão a abertura seguinte iria direto para a recuperação). As regras de coluna da
        // reconstrução já recusam esses valores; esta é a garantia de que as duas regras não se afastam.
        {
            let c = open_read_only(&f)?;
            let found = crate::db::audit::type_audit(&c)?;
            drop(c);
            if let Some(u) = found.first() {
                return Err(unreadable_data(
                    u.table,
                    Some("valores que os leitores recusam"),
                ));
            }
        }
        sync_file(&f)?;
        remove_with_side_files(&temp)?;
        Ok(f)
    });
    match done {
        Ok(p) => Ok(p),
        Err(e) => {
            // Como no TS: se apagar o temporário falhar, é esse o erro que sobe.
            remove_with_side_files(&temp)?;
            if let Some(f) = &fresh {
                remove_with_side_files(f)?;
            }
            Err(e)
        }
    }
}

/// Tira do caminho os anexos do banco antigo (aplicados ao arquivo novo, o estragariam). Nada com conteúdo é
/// apagado: um `-wal` ou `-journal` com dados é guardado de lado com o nome `<prefixo>-AAAAMMDD-HHMMSS.db-wal`; o
/// `-shm` (só um índice, refeito pelo SQLite) e anexos vazios saem.
pub fn clear_side_files(live: &Path, now: &LocalNow, prefix: &str) -> io::Result<()> {
    let dir = live.parent().unwrap_or(Path::new(""));
    let mut base: Option<PathBuf> = None;
    for (i, side) in side_files(live).iter().enumerate() {
        let Ok(meta) = fs::metadata(side) else {
            continue; // não existe
        };
        if meta.len() == 0 || side.to_string_lossy().ends_with("-shm") {
            remove_file_force(side)?;
            continue;
        }
        let b = base.get_or_insert_with(|| free_path(dir, &format!("{prefix}-{}", now.stamp())));
        rename_retrying(side, &side_files(b)[i])?;
    }
    Ok(())
}

/// Antes de trocar o banco (fechado pelo app): um `-wal` com conteúdo ao lado dele quer dizer que o último fechamento
/// não levou os dados do WAL para o arquivo (outro programa com o banco aberto, ou uma falha no fechamento). Tenta
/// levar agora (`wal_checkpoint(TRUNCATE)` numa conexão curta); `false` se o WAL continua com conteúdo, e então quem
/// chama recusa a troca antes de mexer em qualquer coisa (sem isso, a troca guardaria o WAL de lado e os últimos
/// dados gravados não entrariam em nenhum arquivo aberto depois). Um banco que nem abre (estragado, não é banco) não
/// tem como ser levado: segue como antes (o WAL é guardado de lado com o arquivo), `true`. É um endurecimento a mais
/// que o 0.2 (que trocava mesmo assim); no caminho normal (fechamento limpo) o WAL já não existe e nada muda.
pub fn wal_settled(live: &Path) -> bool {
    let wal = &side_files(live)[0];
    let pending = |p: &Path| fs::metadata(p).is_ok_and(|m| m.len() > 0);
    if !pending(wal) {
        return true;
    }
    let checked = (|| -> rusqlite::Result<i64> {
        let c = Db::open_plain(live)?;
        let busy: i64 = c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))?;
        c.close().map_err(|(_, e)| e)?;
        Ok(busy)
    })();
    match checked {
        Ok(_) => !pending(wal),
        Err(e) if crate::startup::is_damage(&e) => true,
        Err(e) => {
            crate::report!("troca: o WAL do banco não pôde ser levado ao arquivo: {e}");
            false
        }
    }
}

/// Um pânico dentro de um passo que o TS guarda num `try`/`catch` vira erro ali mesmo, para seguir o mesmo caminho
/// de uma exceção do TS (apagar os temporários, voltar a cópia de segurança ou devolver o arquivo guardado de lado)
/// em vez de pular essa volta e subir até o `Api::call`.
pub(crate) fn caught<T>(f: impl FnOnce() -> Res<T>) -> Res<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or_else(|_| {
        Err(AppError::Internal(
            "falha inesperada (pânico) durante a troca".to_string(),
        ))
    })
}

/// Põe o temporário preparado no lugar do banco vivo (que precisa estar fechado).
pub fn swap_in(temp: &Path, live: &Path, now: &LocalNow) -> Res<()> {
    clear_side_files(live, now, "anterior")?;
    if failpoint::hit("swap") {
        return Err(io::Error::other("falha simulada: troca").into());
    }
    if failpoint::hit("swap-panic") {
        panic!("pânico simulado na troca");
    }
    rename_retrying(temp, live)?;
    if failpoint::hit("swap-panic-after") {
        panic!("pânico simulado depois da troca");
    }
    if failpoint::hit("swap-corrupt") {
        // A troca deu certo, mas o arquivo que ficou no lugar não abre (o `corrupt` dos testes do TS).
        fs::write(live, "estragado depois de trocar")?;
    }
    sync_dir(live.parent().unwrap_or(Path::new("")));
    Ok(())
}

/// Abre o banco recém-trocado e confere que está inteiro.
fn check_live(live: &Path) -> Res<()> {
    let db = Db::open(live)?;
    let checked = (|| -> Res<()> {
        migrate(&db, migrations()).map_err(|e| AppError::Internal(e.to_string()))?;
        let check = integrity_rows(&db, "PRAGMA integrity_check(1)")?;
        if check.len() != 1 || check[0] != "ok" {
            return Err(AppError::Internal(
                "O banco trocado não passou na verificação".to_string(),
            ));
        }
        match structure_problem(db.conn(), migrations()) {
            Ok(None) => Ok(()),
            Ok(Some(p)) => Err(AppError::Internal(format!(
                "O banco trocado não tem a forma do Grão: {p}"
            ))),
            Err(e) => Err(AppError::Internal(e.to_string())),
        }
    })();
    close_quietly(db, "importação");
    checked
}

/// Cópia de segurança do banco vivo (fechado pelo app) com `VACUUM INTO`. Abre com a conexão do app (o banco vivo
/// já está em WAL e o WAL pendente entra na cópia).
pub fn copy_live(live: &Path, dest: &Path, now: &LocalNow) -> Res<()> {
    write_via(dest, now, |temp| {
        let db = Db::open(live)?;
        let r = vacuum_into(&db, temp);
        close_quietly(db, "cópia");
        r
    })
}

/// `^pre-importacao-(\d{8})-(\d{6})(?:-(\d+))?\.db$` → (chave de ordem, dia).
fn pre_import_key(name: &str) -> Option<(String, String)> {
    let rest = name.strip_prefix("pre-importacao-")?.strip_suffix(".db")?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
    let (day, rest) = (rest.get(..8)?, rest.get(8..)?);
    let rest = rest.strip_prefix('-')?;
    let (time, rest) = (rest.get(..6)?, rest.get(6..)?);
    if !digits(day) || !digits(time) {
        return None;
    }
    let n = if rest.is_empty() {
        "1"
    } else {
        let n = rest.strip_prefix('-')?;
        if !digits(n) {
            return None;
        }
        n
    };
    Some((format!("{day}{time}{n:0>6}"), day.to_string()))
}

/// Tem contas ou lançamentos? Conferência barata para a rotação (cabeçalho, carimbo e uma linha de cada tabela,
/// sem `integrity_check`). Nunca falha.
fn quick_has_data(path: &Path) -> bool {
    if !looks_like_sqlite(path) || has_pending_wal(path) {
        return false;
    }
    let Ok(c) = open_read_only(path) else {
        return false;
    };
    let app_id = c.query_row("PRAGMA application_id", [], |r| r.get::<_, i64>(0));
    if app_id.ok() != Some(APP_ID) {
        return false;
    }
    c.query_row(
        "SELECT EXISTS (SELECT 1 FROM accounts) OR EXISTS (SELECT 1 FROM transactions) AS x",
        [],
        |r| r.get::<_, i64>(0),
    )
    .is_ok_and(|x| x == 1)
}

/// Rotação das cópias `pre-importacao-*` pela regra das automáticas (`copies_to_prune`): ficam as
/// [`PRE_IMPORT_KEEP`] mais novas (pelo nome; no mesmo segundo, a de sufixo maior é a mais nova), a última com
/// dados nunca sai, e as com data no futuro (depois de `today`, `AAAA-MM-DD`) não contam nem saem. `keep`: arquivos
/// que nunca saem (a cópia que esta importação acabou de fazer e o arquivo de onde ela veio); contam entre as
/// mantidas pelo lugar delas. Erro (o TS lança) se a pasta não se lê ou se uma cópia não sai.
pub fn prune_pre_import_copies(
    backups_dir: &Path,
    today: &str,
    keep: &[PathBuf],
) -> io::Result<()> {
    let today = today.replace('-', "");
    let mut found: Vec<(PathBuf, String, String)> = Vec::new();
    for entry in fs::read_dir(backups_dir)? {
        let name = entry?.file_name();
        if let Some((key, day)) = pre_import_key(&name.to_string_lossy()) {
            found.push((backups_dir.join(&name), key, day));
        }
    }
    let kept = |p: &Path| keep.iter().any(|k| same_path(k, p));
    // As que nunca saem vão para a frente: ocupam um dos lugares das mantidas, e a mais velha das outras sai.
    found.sort_by(|a, b| kept(&b.0).cmp(&kept(&a.0)).then_with(|| b.1.cmp(&a.1)));
    let list: Vec<PruneCandidate> = found
        .iter()
        .map(|(path, _, day)| PruneCandidate {
            path: path.to_string_lossy().into_owned(),
            has_data: quick_has_data(path),
            future: (day.as_str() > today.as_str() && !kept(path)).then_some(true),
        })
        .collect();
    for gone in copies_to_prune(&list, PRE_IMPORT_KEEP) {
        let Some((path, _, _)) = found.iter().find(|(p, _, _)| p.to_string_lossy() == gone) else {
            continue;
        };
        if !kept(path) {
            remove_with_side_files(path)?;
        }
    }
    Ok(())
}

/// Faz e confere a cópia de segurança do banco vivo; qualquer falha vira erro esperado (nada foi trocado).
fn take_safety_copy(live: &Path, backups_dir: &Path, now: &LocalNow) -> Res<PathBuf> {
    let failed = |cause: String| {
        crate::report!("importação: a cópia de segurança falhou: {cause}");
        AppError::Expected {
            message: format!(
                "Não foi possível guardar uma cópia de segurança dos dados atuais antes de importar (falta espaço no disco?), então nada foi trocado. {UNTOUCHED}"
            ),
            codes: vec!["copia-de-seguranca".to_string()],
        }
    };
    let made = (|| -> Res<PathBuf> {
        fs::create_dir_all(backups_dir)?;
        let safety = free_path(backups_dir, &format!("pre-importacao-{}", now.stamp()));
        copy_live(live, &safety, now)?;
        Ok(safety)
    })();
    let safety = made.map_err(|e| failed(e.to_string()))?;
    if failpoint::hit("safety-panic") {
        panic!("pânico simulado depois da cópia de segurança");
    }
    if failpoint::hit("safety-corrupt") {
        // A cópia ficou no disco mas não abre (o `corrupt` do TS na renomeação dela).
        fs::write(&safety, "estragado depois de trocar").map_err(|e| failed(e.to_string()))?;
    }
    // A cópia fica onde está se não passar (nada é apagado na dúvida); a rotação nunca roda sem uma cópia nova boa.
    if let InspectResult::Refused(reason) = inspect_backup(&safety) {
        return Err(failed(format!("cópia {}: {reason:?}", safety.display())));
    }
    Ok(safety)
}

/// Volta a cópia de segurança para o lugar do banco. Se nem isso der, `DataAtRisk` dizendo onde ela está.
fn restore_safety_copy(safety: &Path, live: &Path, now: &LocalNow, cause: &AppError) -> Res<()> {
    // A cópia que o próprio app fez do banco vivo há instantes volta como era (sem refazer o banco).
    let back = caught(|| -> Res<()> {
        let staged = stage_replacement(safety, live, now, false)?;
        swap_in(&staged, live, now)?;
        check_live(live)
    });
    back.map_err(|e| {
        crate::report!(
            "importação: não foi possível voltar a cópia de segurança: {e}; causa: {cause}"
        );
        data_at_risk(safety, RiskStage::Importacao)
    })
}

/// Prepara o backup e troca; antes da troca, as falhas viram erro esperado; depois, volta a cópia de segurança.
fn replace_with(backup: &Path, live: &Path, safety: &Path, now: &LocalNow) -> Res<()> {
    let temp = match stage_replacement(backup, live, now, true) {
        Ok(t) => t,
        Err(e @ (AppError::BackupRefused { .. } | AppError::Expected { .. })) => return Err(e),
        Err(e) => {
            crate::report!("importação: o backup não pôde ser preparado: {e}");
            return Err(AppError::Expected {
                message: format!(
                    "Não foi possível preparar este backup para entrar no lugar dos dados (falta espaço no disco, ou o arquivo não pôde ser lido até o fim). {UNTOUCHED}"
                ),
                codes: vec!["preparo".to_string()],
            });
        }
    };
    let swapped = caught(|| swap_in(&temp, live, now).and_then(|()| check_live(live)));
    if let Err(e) = swapped {
        crate::report!("importação: a troca falhou, voltando a cópia de segurança: {e}");
        remove_with_side_files(&temp)?;
        restore_safety_copy(safety, live, now, &e)?;
        return Err(AppError::ReplaceUndone(format!(
            "A troca dos dados não terminou e o Grão voltou os seus dados ao estado anterior. A cópia de segurança fica em {}.",
            safety.to_string_lossy()
        )));
    }
    Ok(())
}

/// Troca o banco vivo (`live`, já fechado pelo app) pelo conteúdo do backup. Recusa sem tocar em nada se o arquivo
/// não servir. Guarda antes `pre-importacao-AAAAMMDD-HHMMSS.db` em `backups_dir` e confere que ela abre (sem isso,
/// nada é trocado); se algo falhar depois de começar a troca, volta essa cópia. Qualquer falha antes da troca chega
/// como erro esperado que diz que os dados atuais não mudaram. Com a cópia nova conferida, a rotação das cópias de
/// antes de importar roda no fim, tenha a importação dado certo ou não (menos quando os dados ficaram em risco); ela
/// nunca apaga a cópia nova nem o arquivo importado. Devolve a cópia de segurança.
pub fn import_backup(
    live: &Path,
    backup: &Path,
    backups_dir: &Path,
    now: &LocalNow,
) -> Res<PathBuf> {
    assert_importable(backup, live)?;
    let safety = take_safety_copy(live, backups_dir, now)?;
    let prune = || {
        let keep = [safety.clone(), backup.to_path_buf()];
        if let Err(e) = prune_pre_import_copies(backups_dir, &now.date, &keep) {
            crate::report!(
                "importação: não deu para apagar as cópias de antes de importar mais antigas: {e}"
            );
        }
    };
    match replace_with(backup, live, &safety, now) {
        Ok(()) => {
            prune();
            Ok(safety)
        }
        Err(e) => {
            // Dados em risco: nenhuma cópia sai até a pessoa resolver.
            if !matches!(e, AppError::DataAtRisk { .. }) {
                prune();
            }
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests;
