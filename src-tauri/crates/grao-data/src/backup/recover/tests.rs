//! A recuperação com falhas injetadas (`tests/main/backup/import-failure.test.ts` e `backup.test.ts`, "anexos do
//! SQLite"). Renomeações, em ordem: guardar o banco de lado (o banco, depois cada anexo presente), a troca, e, na
//! volta, devolver cada arquivo guardado. `swap` faz a troca falhar antes de renomear.

use super::*;
use crate::backup::export::export_backup;
use crate::backup::files::failpoint;
use crate::db::connection::Db;
use crate::ipc::envelope::failure;
use crate::startup::tests::{at, names, seed, Scratch};
use serde_json::json;
use std::fs;

const NOW: &str = "2026-12-07T09:00:00";
const GARBAGE: &str = "isto não é um banco";

/// Pasta com o banco estragado e uma cópia automática boa (3 lançamentos).
fn setup(tag: &str) -> (Scratch, PathBuf, PathBuf) {
    let s = Scratch::new(tag);
    let source = s.join("origem.db");
    seed(&source);
    fs::create_dir(s.join("backups")).unwrap();
    let auto = s.join("backups/auto-2026-12-06.db");
    let db = Db::open(&source).unwrap();
    export_backup(&db, &auto, &at(NOW)).unwrap();
    db.close().unwrap();
    fs::remove_file(&source).unwrap();
    let live = s.join("grao.db");
    fs::write(&live, GARBAGE).unwrap();
    (s, live, auto)
}

fn count(path: &Path) -> i64 {
    let db = Db::open(path).unwrap();
    let n = db
        .conn()
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap();
    db.close().unwrap();
    n
}

#[test]
fn recuperacao_que_da_certo_guarda_o_banco_de_lado() {
    let (s, live, auto) = setup("recupera");
    let aside = recover_from_backup(&live, &auto, &at(NOW), "corrompido").unwrap();
    assert_eq!(aside, Some(s.join("corrompido-20261207-090000.db")));
    assert_eq!(
        fs::read_to_string(s.join("corrompido-20261207-090000.db")).unwrap(),
        GARBAGE
    );
    assert_eq!(count(&live), 3);
    assert_eq!(
        names(s.path()),
        ["backups", "corrompido-20261207-090000.db", "grao.db"]
    );
}

#[test]
fn recuperacao_que_nao_entra_devolve_o_arquivo_para_o_lugar() {
    let (s, live, auto) = setup("devolve");
    failpoint::fail_times("swap", 0, 1);
    let e = recover_from_backup(&live, &auto, &at(NOW), "corrompido").unwrap_err();
    assert_eq!(
        failure(&e, crate::ipc::backup_handlers::REPLACE_UNKNOWN),
        json!({"ok": false, "error": "A cópia não pôde ser colocada no lugar. O arquivo de dados ficou como estava.", "codes": ["desfeito"]})
    );
    assert_eq!(fs::read_to_string(&live).unwrap(), GARBAGE);
    // Nada guardado de lado sobrou, nem o temporário.
    assert_eq!(names(s.path()), ["backups", "grao.db"]);
}

#[test]
fn recuperacao_que_nao_entra_e_nao_devolve_diz_onde_o_arquivo_esta() {
    // No meio da troca: o banco foi guardado de lado e a cópia não entrou; a volta (a segunda renomeação) falha.
    let (s, live, auto) = setup("nao-devolve");
    failpoint::fail("swap", 0);
    failpoint::fail("rename", 1);
    let e = recover_from_backup(&live, &auto, &at(NOW), "corrompido").unwrap_err();
    let aside = s.join("corrompido-20261207-090000.db");
    match &e {
        AppError::DataAtRisk {
            kept_at,
            stage,
            message,
        } => {
            assert_eq!(kept_at, &aside.to_string_lossy());
            assert_eq!(*stage, RiskStage::Recuperacao);
            assert!(message.contains(&*aside.to_string_lossy()), "{message}");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(fs::read_to_string(&aside).unwrap(), GARBAGE);
    assert!(!live.exists());
    assert_eq!(
        names(s.path()),
        ["backups", "corrompido-20261207-090000.db"]
    );
}

#[test]
fn guardar_de_lado_que_falha_no_meio_sobe_o_erro_sem_desfazer() {
    // Como no TS: o banco já foi guardado de lado quando o `-wal` não sai; `aside` não chegou a ser devolvido, então
    // o erro sobe cru (a tela mostra a frase de troca sem diagnóstico, que manda conferir a pasta) e nada é apagado.
    let (s, live, auto) = setup("meio");
    fs::write(s.join("grao.db-wal"), "quadros").unwrap();
    failpoint::fail_times("rename", 1, crate::backup::files::RENAME_ATTEMPTS);
    let e = recover_from_backup(&live, &auto, &at(NOW), "corrompido").unwrap_err();
    assert!(matches!(e, AppError::Io(_)), "{e:?}");
    assert_eq!(
        failure(&e, crate::ipc::backup_handlers::REPLACE_UNKNOWN),
        json!({"ok": false, "error": crate::ipc::backup_handlers::REPLACE_UNKNOWN})
    );
    assert_eq!(
        names(s.path()),
        ["backups", "corrompido-20261207-090000.db", "grao.db-wal"]
    );
    assert_eq!(
        fs::read_to_string(s.join("corrompido-20261207-090000.db")).unwrap(),
        GARBAGE
    );
}

#[test]
fn copia_que_nao_migra_recusa_com_a_frase_da_migracao() {
    let s = Scratch::new("nao-migra");
    let live = s.join("grao.db");
    fs::write(&live, GARBAGE).unwrap();
    let bad = s.join("v1.grao");
    fs::copy(
        crate::startup::tests::fixture("named/v1-fk-quebrada.grao"),
        &bad,
    )
    .unwrap();
    let e = recover_from_backup(&live, &bad, &at(NOW), "corrompido").unwrap_err();
    assert_eq!(
        failure(&e, crate::ipc::backup_handlers::REPLACE_UNKNOWN),
        json!({"ok": false, "error": "Não foi possível atualizar este backup para esta versão do Grão. Os seus dados atuais não foram alterados.", "codes": ["migracao"]})
    );
    assert_eq!(fs::read_to_string(&live).unwrap(), GARBAGE);
    assert_eq!(names(s.path()), ["grao.db", "v1.grao"]);
}

#[test]
fn guardar_de_lado_sem_o_banco_leva_os_anexos_orfaos_sem_apagar_nada() {
    let s = Scratch::new("orfaos");
    let live = s.join("grao.db");
    fs::write(s.join("grao.db-wal"), "quadros").unwrap();
    fs::write(s.join("grao.db-shm"), "índice").unwrap();
    // Um -wal guardado antes com o mesmo carimbo: o nome seguinte.
    fs::write(s.join("corrompido-20261207-090000.db-wal"), "antes").unwrap();
    let aside = start_fresh(&live, &at(NOW), "corrompido").unwrap();
    assert_eq!(aside, Some(s.join("corrompido-20261207-090000-2.db")));
    assert_eq!(
        names(s.path()),
        [
            "corrompido-20261207-090000-2.db-shm",
            "corrompido-20261207-090000-2.db-wal",
            "corrompido-20261207-090000.db-wal"
        ]
    );
    // Nada para guardar: `None`.
    assert_eq!(start_fresh(&live, &at(NOW), "corrompido").unwrap(), None);
}
