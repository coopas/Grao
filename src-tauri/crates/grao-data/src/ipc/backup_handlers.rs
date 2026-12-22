//! Porta de `buildBackupHandlers` (`src/main/ipc.ts`): os canais de backup e de recuperação. Caminhos de arquivo
//! nunca vêm do renderizador como texto livre: importar só aceita o arquivo escolhido no diálogo (guardado no
//! [`Api`]), restaurar só uma cópia da lista. Os diálogos são abertos antes de travar o `DataHost`.

use super::envelope::{failure, ok, plain_error};
use super::guards::{chosen_path, listed_path};
use super::{lock, Api, SaveKind};
use crate::backup::auto::list_auto_backups;
use crate::backup::before_ai;
use crate::backup::csv::transactions_csv;
use crate::backup::export::export_backup;
use crate::backup::files::{
    is_inside, remove_with_side_files, rename_retrying, temp_beside, touches_live,
};
use crate::backup::import::{assert_importable, import_backup, wal_settled, win32_strips_name};
use crate::backup::inspect::inspect_backup;
use crate::backup::kept::count_kept_copies;
use crate::backup::recover::{recover_from_backup, start_fresh};
use crate::clock::LocalNow;
use crate::data_host::DataHost;
use crate::db::connection::Db;
use crate::repo::errors::RiskStage;
use crate::repo::{AppError, Res};
use crate::shared::backup::{
    fresh_start_allowed, AutoBackup, InspectResult, PickResult, RecoveryReason, RecoveryStatus,
    RefusalReason,
};
use crate::startup::DB_FILE;
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

/// Os canais de backup e de recuperação, na ordem de `buildBackupHandlers`.
/// Os canais de backup e recuperação que respondem com envelope (os `safe` do TS: `Promise<Result<…>>` em
/// `src/shared/api.ts`); os outros resolvem um valor ou rejeitam. Cada braço de [`call`] usa `safe` exatamente
/// nestes: o teste `quem_tem_envelope_e_o_que_os_canais_fazem` confere a lista contra o que os canais respondem.
pub const BACKUP_ENVELOPE_CHANNELS: [&str; 7] = [
    "grao:backup.export",
    "grao:backup.exportCsv",
    "grao:backup.import",
    "grao:backup.restoreAuto",
    "grao:recovery.restore",
    "grao:recovery.import",
    "grao:recovery.startFresh",
];

pub const BACKUP_CHANNELS: [&str; 16] = [
    "grao:backup.export",
    "grao:backup.exportCsv",
    "grao:backup.pick",
    "grao:backup.import",
    "grao:backup.listAuto",
    "grao:backup.restoreAuto",
    "grao:backup.otherCopies",
    "grao:backup.folder",
    "grao:backup.openFolder",
    "grao:recovery.status",
    "grao:recovery.retry",
    "grao:recovery.restore",
    "grao:recovery.pick",
    "grao:recovery.import",
    "grao:recovery.startFresh",
    "grao:recovery.openFolder",
];

const NOT_OVER_LIVE: &str =
    "Escolha outro nome ou lugar: esse é o arquivo de dados que o Grão está usando.";
const NOT_IN_DATA_DIR: &str = "Escolha outra pasta: a pasta dos dados do Grão (com as cópias) é cuidada pelo próprio app. Salve, por exemplo, em Documentos ou num pendrive.";
/// Falha sem diagnóstico ao trocar o banco: não dá para prometer que nada mudou.
pub const REPLACE_UNKNOWN: &str = "Algo deu errado durante a troca dos dados. Antes de trocar, o Grão guarda uma cópia na pasta backups; abra a pasta dos dados para conferir antes de continuar.";
const SAVE_UNKNOWN: &str = "Não foi possível salvar o arquivo. Os seus dados não foram alterados.";
const STILL_FAILING: &str =
    "A cópia foi colocada no lugar, mas o Grão ainda não conseguiu abrir os dados. Tente outra cópia.";
const ALREADY_OPEN: &str =
    "Os dados já estão abertos. Para voltar uma cópia, use Configurações › Backup.";
const NO_FRESH_START: &str = "Começar do zero só vale quando o arquivo de dados está danificado ou sumiu e não há cópia que dê para usar.";

/// O que a tela de recuperação diz depois de uma troca que deixou o arquivo estragado (`atRiskDetail`).
pub fn at_risk_detail(stage: RiskStage, kept_at: &str) -> String {
    match stage {
        RiskStage::Importacao => "A troca dos dados não terminou e o arquivo de dados ficou estragado. Logo antes, o Grão guardou uma cópia com os seus dados até aquele momento: é a cópia marcada \"de logo antes da falha\" na lista abaixo. Restaure essa cópia para voltar ao ponto em que você estava.".to_string(),
        RiskStage::Recuperacao => {
            // `basename` do Node: o último trecho depois de `/` ou `\`.
            let name = kept_at.rsplit(['/', '\\']).next().unwrap_or(kept_at);
            format!("A troca não terminou e o arquivo de dados não voltou para o lugar. Ele está guardado na pasta dos dados como {name}; não apague esse arquivo.")
        }
    }
}

fn to_json<T: Serialize>(v: T) -> Res<Value> {
    serde_json::to_value(v).map_err(|e| AppError::Internal(e.to_string()))
}

fn text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// `safe`: o envelope.
fn safe(r: Res<Value>, fallback: &str) -> Result<Value, String> {
    Ok(match r {
        Ok(v) => ok(v),
        Err(e) => failure(&e, fallback),
    })
}

/// `plain`: o valor, ou a rejeição.
fn plain(r: Res<Value>) -> Result<Value, String> {
    r.map_err(|e| plain_error(&e))
}

/// As cópias da aba Backup: a automática de cada dia e a de antes da IA, da mais recente para a mais antiga (no mesmo
/// dia, a automática primeiro; as com data no futuro no fim).
fn day_copies(backups_dir: &Path, today: &str) -> std::io::Result<Vec<AutoBackup>> {
    let mut copies = list_auto_backups(backups_dir, today)?;
    copies.extend(before_ai::list(backups_dir, today)?);
    copies.sort_by(|a, b| {
        a.future
            .is_some()
            .cmp(&b.future.is_some())
            .then_with(|| b.date.cmp(&a.date))
    });
    Ok(copies)
}

fn guard(message: &str) -> AppError {
    AppError::Guard(message.to_string())
}

/// Grava no caminho escolhido no diálogo de salvar (que já perguntou se pode substituir), por um temporário ao lado.
fn save_to(
    host: &DataHost,
    dest: &Path,
    now: &LocalNow,
    write: impl FnOnce(&Path) -> Res<()>,
) -> Res<()> {
    if touches_live(dest, &host.live_path()) {
        return Err(guard(NOT_OVER_LIVE));
    }
    if is_inside(dest, host.data_dir()) {
        return Err(guard(NOT_IN_DATA_DIR));
    }
    // Pasta com ponto ou espaço no fim: o temporário iria para outra pasta (a sem o ponto). Recusa antes de gravar,
    // com a frase de salvar que falhou. (O nome final com ponto grava como no Node: a renomeação usa `\\?\`.)
    if win32_strips_name(dest, false) {
        return Err(AppError::Internal(format!(
            "destino numa pasta com ponto ou espaço no fim do nome: {}",
            dest.display()
        )));
    }
    let temp = temp_beside(dest, now);
    let written = write(&temp).and_then(|()| Ok(rename_retrying(&temp, dest)?));
    if let Err(e) = written {
        remove_with_side_files(&temp)?;
        return Err(e);
    }
    Ok(())
}

/// O diálogo de salvar (sem travar) e a gravação (com o `DataHost` travado).
fn save(
    api: &Api,
    kind: SaveKind,
    name: &str,
    write: impl FnOnce(&Db, &Path, &LocalNow) -> Res<()>,
) -> Result<Value, String> {
    let Some(dest) = api.ui.choose_save_path(kind, name) else {
        return Ok(Value::Null);
    };
    let now = api.clock.now();
    let host = lock(&api.host);
    let r = save_to(&host, &dest, &now, |temp| {
        let db = host.db().ok_or(AppError::Maintenance)?;
        write(db, temp, &now)
    })
    .map(|()| json!({ "path": text(&dest) }));
    safe(r, SAVE_UNKNOWN)
}

/// Troca o banco com a conexão fechada. Recarrega a janela quando ela precisa mostrar outra coisa: os dados novos
/// (sucesso) ou a tela de recuperação (o banco não reabriu). Numa falha que não muda nada, não recarrega, para a
/// mensagem de erro continuar à vista.
fn replace_data(
    api: &Api,
    host: &mut DataHost,
    now: &LocalNow,
    allow_fresh: bool,
    work: impl FnOnce() -> Res<()>,
) -> Res<()> {
    let was_open = host.failure_reason().is_none();
    // Um pânico no trabalho (a troca já reabriu o banco ao cair) segue como o `catch` do TS: recarrega se o estado
    // mudou e responde a frase da troca sem diagnóstico, nunca "nada foi alterado".
    let error = crate::backup::import::caught(|| host.swap(now, allow_fresh, work)).err();
    let is_open = host.failure_reason().is_none();
    // O arquivo ficou estragado: a tela de recuperação que vem depois da recarga precisa contar o que houve e
    // apontar a cópia de logo antes, senão a mensagem some com a recarga.
    if let Some(AppError::DataAtRisk { kept_at, stage, .. }) = &error {
        if !is_open {
            host.mark_at_risk(at_risk_detail(*stage, kept_at), kept_at.clone());
        }
    }
    if is_open != was_open || (is_open && error.is_none()) {
        api.ui.reload();
    }
    if let Some(e) = error {
        return Err(e);
    }
    if !is_open {
        return Err(guard(STILL_FAILING));
    }
    Ok(())
}

/// Troca pelos dados de um backup com o banco aberto (Configurações › Backup). Uma recusa por dados ilegíveis
/// acontece antes da troca: o banco em uso continua abrindo, e a mensagem diz isso.
fn import_open(api: &Api, host: &mut DataHost, now: &LocalNow, path: &Path) -> Res<()> {
    let (live, backups) = (host.live_path(), host.backups_dir());
    let r = replace_data(api, host, now, false, || {
        // Com a conexão do app já fechada (dentro do `swap`) e antes de qualquer arquivo mudar: um banco que estava
        // aberto e sadio tem de ter o WAL levado ao arquivo, senão a troca deixaria os últimos dados só no WAL
        // guardado de lado. Na recuperação (banco que não abre) isso não vale: o WAL é do arquivo estragado e vai
        // de lado com ele, como sempre.
        if !wal_settled(&live) {
            return Err(guard(WAL_HELD));
        }
        import_backup(&live, path, &backups, now).map(|_| ())
    });
    match r {
        Err(AppError::Expected { message, codes })
            if codes.iter().any(|c| c == "dados-ilegiveis") && host.failure_reason().is_none() =>
        {
            Err(AppError::Expected {
                message: format!("{message} Os dados que estão em uso continuam abrindo."),
                codes,
            })
        }
        other => other,
    }
}

/// Diálogo de abrir (sem travar); o caminho fica guardado e só ele é aceito depois.
fn pick(api: &Api) -> Result<Value, String> {
    *lock(&api.picked) = None;
    let Some(path) = api.ui.choose_backup_file() else {
        return Ok(Value::Null);
    };
    let shown = text(&path);
    *lock(&api.picked) = Some(shown.clone());
    let result = if win32_strips_name(&path, true) {
        PickResult::Refused(RefusalReason::Ilegivel)
    } else if touches_live(&path, &api.data_dir.join(DB_FILE)) {
        PickResult::Refused(RefusalReason::BancoAtual)
    } else {
        match inspect_backup(&path) {
            InspectResult::Ok(info) => PickResult::Ok(info),
            InspectResult::Refused(r) => PickResult::Refused(r.into()),
        }
    };
    Ok(json!({ "path": shown, "result": result }))
}

/// O caminho escolhido no último diálogo de abrir, esquecido depois de aceito.
fn take_chosen(api: &Api, arg: Option<&Value>) -> Res<PathBuf> {
    let mut picked = lock(&api.picked);
    let path = chosen_path(arg, picked.as_deref())?;
    *picked = None;
    Ok(PathBuf::from(path))
}

/// A recusa da troca com o banco aberto quando outro programa segura o WAL ([`wal_settled`]). Frase nova (o 0.2 trocava
/// mesmo assim, então não há frase do TS para isto): diz que nada mudou e o que fazer, sem o "Tentar de novo" da
/// recuperação, que esta tela não tem.
const WAL_HELD: &str = "Outro programa está com o arquivo de dados aberto, e o Grão não conseguiu gravar nele tudo o que estava pendente. A troca não foi feita e os seus dados continuam como estavam. Feche o outro programa e tente de novo.";

/// Na recuperação por `dados-ilegiveis`, uma cópia recusada por `dados-ilegiveis` tem os mesmos valores do arquivo
/// atual (foi feita depois que eles entraram): a frase diz isso, para a pessoa tentar uma cópia mais antiga. Nada foi
/// mexido (a recusa vem da preparação, antes de o arquivo ser guardado de lado).
fn same_unreadable_copy(e: AppError, unreadable: bool) -> AppError {
    match e {
        AppError::Expected { message, codes }
            if unreadable && codes.iter().any(|c| c == "dados-ilegiveis") =>
        {
            let word = message
                .split_once('(')
                .and_then(|(_, rest)| rest.split_once(')'))
                .map_or("", |(w, _)| w);
            AppError::Expected {
                message: format!(
                    "Esta cópia também tem valores que o Grão não consegue ler ({word}): foi feita depois que eles entraram no arquivo. Nada foi mudado. Tente uma cópia mais antiga, importe um backup ou comece do zero."
                ),
                codes,
            }
        }
        other => other,
    }
}

fn in_use(action: &str) -> AppError {
    AppError::Guard(format!(
        "O arquivo de dados está em uso agora; {action} poderia estragá-lo. Use \"Tentar de novo\" depois de fechar o outro programa."
    ))
}

/// Com o arquivo em uso por outro programa, nenhuma troca: ela poderia estragá-lo.
fn not_while_locked(host: &DataHost, action: &str) -> Res<()> {
    if host.failure_reason() == Some(RecoveryReason::Inacessivel) {
        return Err(in_use(action));
    }
    Ok(())
}

/// O banco está fora do ar (recuperação); só aí valem os canais `recovery.*` que mexem em algo.
fn in_recovery(host: &DataHost, now: &LocalNow) -> Res<RecoveryStatus> {
    host.status(now).ok_or_else(|| guard(ALREADY_OPEN))
}

/// Estado da recuperação, exigido pelos canais que trocam o arquivo, e o prefixo do nome do arquivo guardado.
fn recovering(
    host: &DataHost,
    now: &LocalNow,
    action: &str,
) -> Res<(RecoveryStatus, &'static str)> {
    let status = in_recovery(host, now)?;
    if status.reason == RecoveryReason::Inacessivel {
        return Err(in_use(action));
    }
    let prefix = if status.reason == RecoveryReason::Corrompido {
        "corrompido"
    } else {
        "anterior"
    };
    Ok((status, prefix))
}

/// Um canal de backup ou de recuperação (`channel` está em [`BACKUP_CHANNELS`]).
pub(super) fn call(api: &Api, channel: &str, args: &[Value]) -> Result<Value, String> {
    let arg = args.first();
    let today = api.clock.today();
    match channel {
        "grao:backup.export" => save(
            api,
            SaveKind::Backup,
            &format!("grao-backup-{today}.grao"),
            export_backup,
        ),
        "grao:backup.exportCsv" => save(
            api,
            SaveKind::Csv,
            &format!("grao-lancamentos-{today}.csv"),
            |db, temp, _| Ok(fs::write(temp, transactions_csv(db)?)?),
        ),
        "grao:backup.pick" => pick(api),
        "grao:backup.import" => {
            let now = api.clock.now();
            let mut host = lock(&api.host);
            let r = (|| -> Res<Value> {
                not_while_locked(&host, "importar")?;
                let path = take_chosen(api, arg)?;
                assert_importable(&path, &host.live_path())?; // recusa sem fechar o banco
                import_open(api, &mut host, &now, &path)?;
                Ok(Value::Null)
            })();
            safe(r, REPLACE_UNKNOWN)
        }
        "grao:backup.listAuto" => {
            let host = lock(&api.host);
            plain(
                day_copies(&host.backups_dir(), &today)
                    .map_err(AppError::from)
                    .and_then(to_json),
            )
        }
        "grao:backup.restoreAuto" => {
            let now = api.clock.now();
            let mut host = lock(&api.host);
            let r = (|| -> Res<Value> {
                not_while_locked(&host, "restaurar")?;
                let listed: Vec<String> = day_copies(&host.backups_dir(), &now.date)?
                    .into_iter()
                    .map(|b| b.path)
                    .collect();
                let path = PathBuf::from(listed_path(arg, &listed)?);
                assert_importable(&path, &host.live_path())?;
                import_open(api, &mut host, &now, &path)?;
                Ok(Value::Null)
            })();
            safe(r, REPLACE_UNKNOWN)
        }
        "grao:backup.otherCopies" => {
            let host = lock(&api.host);
            plain(Ok(json!(count_kept_copies(
                host.data_dir(),
                &host.backups_dir()
            ))))
        }
        "grao:backup.folder" => Ok(json!(text(&api.data_dir))),
        "grao:backup.openFolder" | "grao:recovery.openFolder" => {
            api.ui.open_folder(&api.data_dir);
            Ok(Value::Null)
        }
        "grao:recovery.status" => {
            let now = api.clock.now();
            let host = lock(&api.host);
            plain(to_json(host.status(&now)))
        }
        "grao:recovery.retry" => {
            let now = api.clock.now();
            let mut host = lock(&api.host);
            plain((|| -> Res<Value> {
                // Com o banco aberto, "tentar de novo" fecharia e reabriria à toa.
                in_recovery(&host, &now)?;
                host.start(&now);
                let status = host.status(&now);
                if status.is_none() {
                    api.ui.reload();
                }
                to_json(status)
            })())
        }
        "grao:recovery.restore" => {
            let now = api.clock.now();
            let mut host = lock(&api.host);
            let r = (|| -> Res<Value> {
                let (status, prefix) = recovering(&host, &now, "trocar o arquivo")?;
                let unreadable = status.reason == RecoveryReason::DadosIlegiveis;
                let listed: Vec<String> =
                    status.copies.into_iter().map(|c| c.backup.path).collect();
                let path = PathBuf::from(listed_path(arg, &listed)?);
                let live = host.live_path();
                replace_data(api, &mut host, &now, false, || {
                    recover_from_backup(&live, &path, &now, prefix).map(|_| ())
                })
                .map_err(|e| same_unreadable_copy(e, unreadable))?;
                Ok(Value::Null)
            })();
            safe(r, REPLACE_UNKNOWN)
        }
        "grao:recovery.pick" => {
            {
                let now = api.clock.now();
                let host = lock(&api.host);
                recovering(&host, &now, "importar").map_err(|e| plain_error(&e))?;
            }
            pick(api)
        }
        "grao:recovery.import" => {
            let now = api.clock.now();
            let mut host = lock(&api.host);
            let r = (|| -> Res<Value> {
                let (_, prefix) = recovering(&host, &now, "importar")?;
                let path = take_chosen(api, arg)?;
                let live = host.live_path();
                assert_importable(&path, &live)?;
                replace_data(api, &mut host, &now, false, || {
                    recover_from_backup(&live, &path, &now, prefix).map(|_| ())
                })?;
                Ok(Value::Null)
            })();
            safe(r, REPLACE_UNKNOWN)
        }
        "grao:recovery.startFresh" => {
            let now = api.clock.now();
            let mut host = lock(&api.host);
            let r = (|| -> Res<Value> {
                let reason = host
                    .status(&now)
                    .filter(|s| fresh_start_allowed(s.reason, &s.copies))
                    .map(|s| s.reason);
                let Some(reason) = reason else {
                    return Err(guard(NO_FRESH_START));
                };
                // O arquivo que abre mas tem valores ilegíveis não está estragado: fica como `anterior-…`.
                let prefix = if reason == RecoveryReason::DadosIlegiveis {
                    "anterior"
                } else {
                    "corrompido"
                };
                let live = host.live_path();
                replace_data(api, &mut host, &now, true, || {
                    start_fresh(&live, &now, prefix).map(|_| ())
                })?;
                Ok(Value::Null)
            })();
            safe(r, REPLACE_UNKNOWN)
        }
        other => Err(format!("Canal desconhecido: {other}")),
    }
}

#[cfg(test)]
mod tests;
