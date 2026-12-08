//! A importação com falhas injetadas (`tests/main/backup/import-failure.test.ts`) e a rotação das cópias de antes de
//! importar (`tests/main/backup/backup.test.ts`). Cada teste confere os arquivos que ficam no disco, o erro (variante,
//! frase e códigos) e o estado dos dados.
//!
//! Renomeações de uma importação sem `-wal` pendente, em ordem: 0 a cópia de segurança (`write_via`), 1 a troca;
//! na volta da cópia, 2 a troca. Pontos de falha próprios: `swap` (a troca falha antes de renomear), `swap-corrupt`
//! (a troca dá certo mas o arquivo que fica não abre), `safety-corrupt` (a cópia de segurança sai estragada).

use super::*;
use crate::backup::export::export_backup;
use crate::ipc::envelope::failure;
use crate::startup::tests::{at, names, seed, Scratch};
use serde_json::json;

const NOW: &str = "2026-12-07T09:00:00";
const SAFETY: &str = "pre-importacao-20261207-090000.db";

/// A pasta de `import-failure.test.ts`: o banco vivo com 2 lançamentos e o backup (exportado antes de excluir um)
/// com 3, e a pasta das cópias.
struct Box {
    s: Scratch,
    live: PathBuf,
    file: PathBuf,
    backups: PathBuf,
}

fn setup(tag: &str) -> Box {
    let s = Scratch::new(tag);
    let live = s.join("grao.db");
    seed(&live);
    let file = s.join("backup.grao");
    let db = Db::open(&live).unwrap();
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.exec("DELETE FROM transactions WHERE id = 1").unwrap();
    db.close().unwrap();
    let backups = s.join("backups");
    fs::create_dir(&backups).unwrap();
    Box {
        s,
        live,
        file,
        backups,
    }
}

impl Box {
    fn run(&self) -> Res<PathBuf> {
        import_backup(&self.live, &self.file, &self.backups, &at(NOW))
    }
    fn safety(&self) -> PathBuf {
        self.backups.join(SAFETY)
    }
    fn temps(&self) -> Vec<String> {
        names(self.s.path())
            .into_iter()
            .filter(|n| n.starts_with(".grao-temp"))
            .collect()
    }
    /// Oito cópias velhas de antes de importar, com dados.
    fn old_copies(&self) -> Vec<String> {
        let db = Db::open(&self.live).unwrap();
        let old: Vec<String> = (1..=9)
            .map(|d| format!("pre-importacao-202611{d:02}-080000.db"))
            .collect();
        for n in &old {
            export_backup(&db, &self.backups.join(n), &at(NOW)).unwrap();
        }
        db.close().unwrap();
        old
    }
    fn pre_import(&self) -> Vec<String> {
        names(&self.backups)
            .into_iter()
            .filter(|n| n.starts_with("pre-importacao-"))
            .collect()
    }
}

/// Lançamentos de um arquivo, com a conexão fechada logo depois.
fn count(path: &Path) -> i64 {
    let db = Db::open(path).unwrap();
    let n = db
        .conn()
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap();
    db.close().unwrap();
    n
}

fn undone(b: &Box) -> AppError {
    AppError::ReplaceUndone(format!(
        "A troca dos dados não terminou e o Grão voltou os seus dados ao estado anterior. A cópia de segurança fica em {}.",
        b.safety().display()
    ))
}

fn envelope(e: &AppError) -> serde_json::Value {
    failure(e, crate::ipc::backup_handlers::REPLACE_UNKNOWN)
}

#[test]
fn troca_que_falha_volta_a_copia_de_seguranca() {
    let b = setup("troca-falha");
    failpoint::fail_times("swap", 0, 1);
    let e = b.run().unwrap_err();
    assert_eq!(envelope(&e), envelope(&undone(&b)));
    assert_eq!(
        envelope(&e),
        json!({"ok": false, "error": undone(&b).to_string(), "codes": ["desfeito"]})
    );
    assert_eq!(count(&b.live), 2);
    assert_eq!(b.temps(), Vec::<String>::new());
    assert_eq!(names(&b.backups), [SAFETY]);
    assert_eq!(count(&b.safety()), 2);
    // Sem a falha, a mesma importação funciona e traz o lançamento excluído de volta.
    failpoint::clear();
    b.run().unwrap();
    assert_eq!(count(&b.live), 3);
}

#[test]
fn troca_que_falha_de_verdade_ao_renomear_volta_a_copia() {
    // A renomeação da troca (a segunda) falha nas cinco tentativas, como um arquivo preso por outro programa.
    let b = setup("troca-rename");
    failpoint::fail_times("rename", 1, RENAME_TRIES);
    let e = b.run().unwrap_err();
    assert!(matches!(e, AppError::ReplaceUndone(_)), "{e:?}");
    assert_eq!(count(&b.live), 2);
    assert_eq!(b.temps(), Vec::<String>::new());
    assert_eq!(names(&b.backups), [SAFETY]);
}

const RENAME_TRIES: usize = crate::backup::files::RENAME_ATTEMPTS;

#[test]
fn arquivo_trocado_que_nao_abre_volta_a_copia_de_seguranca() {
    let b = setup("corrompe");
    failpoint::fail_times("swap-corrupt", 0, 1);
    let e = b.run().unwrap_err();
    assert_eq!(envelope(&e), envelope(&undone(&b)));
    assert_eq!(count(&b.live), 2);
    assert_eq!(b.temps(), Vec::<String>::new());
}

#[test]
fn nem_a_copia_volta_dados_em_risco_diz_onde_ela_esta() {
    let b = setup("risco");
    let old = b.old_copies();
    failpoint::fail("swap", 0); // a troca e a volta
    let e = b.run().unwrap_err();
    let safety = b.safety();
    let message = format!(
        "A troca dos dados não terminou e o Grão não conseguiu voltar sozinho ao estado anterior. Os seus dados de antes estão guardados em {}. Não apague esse arquivo; feche o Grão e abra de novo.",
        safety.display()
    );
    match &e {
        AppError::DataAtRisk {
            kept_at,
            stage,
            message: m,
        } => {
            assert_eq!(kept_at, &safety.to_string_lossy());
            assert_eq!(*stage, RiskStage::Importacao);
            assert_eq!(m, &message);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(
        envelope(&e),
        json!({"ok": false, "error": message, "codes": ["dados-em-risco"]})
    );
    // A cópia citada existe e tem o estado de antes; nenhuma cópia velha saiu (sem rotação com dados em risco).
    assert_eq!(count(&safety), 2);
    let mut all = old.clone();
    all.push(SAFETY.to_string());
    all.sort();
    assert_eq!(names(&b.backups), all);
    // O banco vivo ficou como estava (a troca falhou antes de renomear); sobra o temporário da volta, que a
    // próxima abertura limpa (como no TS).
    assert_eq!(count(&b.live), 2);
    assert_eq!(b.temps().len(), 1);
}

#[test]
fn troca_feita_que_nao_abre_e_volta_que_falha_deixam_os_dados_em_risco() {
    let b = setup("risco-corrompe");
    failpoint::fail_times("swap-corrupt", 0, 1);
    failpoint::fail_times("swap", 1, 1);
    let e = b.run().unwrap_err();
    assert!(matches!(e, AppError::DataAtRisk { .. }), "{e:?}");
    assert_eq!(
        fs::read_to_string(&b.live).unwrap(),
        "estragado depois de trocar"
    );
    assert_eq!(count(&b.safety()), 2);
}

#[test]
fn copia_de_seguranca_que_falha_nada_e_trocado_nem_apagado() {
    // Disco cheio ao guardar a cópia (o `fsync` do temporário dela).
    let b = setup("copia-falha");
    let old = b.old_copies();
    failpoint::fail_times("sync", 0, 1);
    let e = b.run().unwrap_err();
    let expected = json!({"ok": false, "error": "Não foi possível guardar uma cópia de segurança dos dados atuais antes de importar (falta espaço no disco?), então nada foi trocado. Os seus dados atuais não foram alterados.", "codes": ["copia-de-seguranca"]});
    assert_eq!(envelope(&e), expected);
    assert_eq!(count(&b.live), 2);
    assert_eq!(b.pre_import(), old);
    assert!(!names(&b.backups)
        .iter()
        .any(|n| n.starts_with(".grao-temp")));
    // A cópia sai estragada: nada é trocado, ela fica, e nenhuma velha sai.
    failpoint::clear();
    failpoint::fail_times("safety-corrupt", 0, 1);
    let e = b.run().unwrap_err();
    assert_eq!(envelope(&e), expected);
    assert_eq!(count(&b.live), 2);
    assert!(b
        .pre_import()
        .iter()
        .all(|n| old.contains(n) || n == SAFETY));
    assert_eq!(b.pre_import().len(), old.len() + 1);
    assert_eq!(b.temps(), Vec::<String>::new());
    // Com a cópia boa, a mesma importação passa e só então a rotação tira as mais antigas.
    failpoint::clear();
    b.run().unwrap();
    assert_eq!(count(&b.live), 3);
    assert_eq!(b.pre_import().len(), PRE_IMPORT_KEEP);
}

#[test]
fn falha_ao_preparar_depois_da_copia_diz_que_nada_mudou() {
    // O `fsync` do banco novo (o segundo da importação) falha: antes da troca.
    let b = setup("preparo");
    failpoint::fail_times("sync", 1, 1);
    let e = b.run().unwrap_err();
    assert_eq!(
        envelope(&e),
        json!({"ok": false, "error": "Não foi possível preparar este backup para entrar no lugar dos dados (falta espaço no disco, ou o arquivo não pôde ser lido até o fim). Os seus dados atuais não foram alterados.", "codes": ["preparo"]})
    );
    assert_eq!(count(&b.live), 2);
    assert_eq!(b.temps(), Vec::<String>::new());
    // A cópia de segurança ficou (a rotação roda e nunca a apaga).
    assert_eq!(names(&b.backups), [SAFETY]);
}

#[test]
fn rotacao_das_copias_de_antes_de_importar() {
    let b = setup("rotacao");
    let old = b.old_copies();
    let safety = b.run().unwrap();
    assert_eq!(safety, b.safety());
    // Ficam 7 contando a nova: as 6 mais novas das velhas e a nova.
    let mut want: Vec<String> = old[3..].to_vec();
    want.push(SAFETY.to_string());
    want.sort();
    assert_eq!(b.pre_import(), want);

    // No mesmo segundo: a com sufixo maior é a mais nova e fica.
    let b = setup("mesmo-segundo");
    let db = Db::open(&b.live).unwrap();
    for n in [
        "pre-importacao-20261201-080000.db",
        "pre-importacao-20261201-080000-2.db",
    ] {
        export_backup(&db, &b.backups.join(n), &at(NOW)).unwrap();
    }
    for d in 2..=6 {
        export_backup(
            &db,
            &b.backups
                .join(format!("pre-importacao-202612{d:02}-080000.db")),
            &at(NOW),
        )
        .unwrap();
    }
    db.close().unwrap();
    b.run().unwrap();
    let left = b.pre_import();
    assert_eq!(left.len(), PRE_IMPORT_KEEP);
    assert!(left.contains(&"pre-importacao-20261201-080000-2.db".to_string()));
    assert!(!left.contains(&"pre-importacao-20261201-080000.db".to_string()));

    // O arquivo importado nunca sai, mesmo sendo a cópia mais antiga de antes de importar: sai a seguinte.
    let b = setup("importado-fica");
    let old = b.old_copies();
    let imported = b.backups.join(&old[0]);
    import_backup(&b.live, &imported, &b.backups, &at(NOW)).unwrap();
    let left = b.pre_import();
    assert!(left.contains(&old[0]));
    assert!(!left.contains(&old[1]));
    assert_eq!(left.len(), PRE_IMPORT_KEEP);

    // Relógio que voltou no mesmo dia: a cópia desta importação (de nome mais antigo que todas) nunca sai e conta
    // entre as mantidas; sai a mais velha das outras.
    let b = setup("relogio-volta");
    let db = Db::open(&b.live).unwrap();
    for h in 11..=17 {
        export_backup(
            &db,
            &b.backups
                .join(format!("pre-importacao-20261207-{h}0000.db")),
            &at(NOW),
        )
        .unwrap();
    }
    db.close().unwrap();
    let safety = import_backup(&b.live, &b.file, &b.backups, &at("2026-12-07T10:00:00")).unwrap();
    assert_eq!(safety, b.backups.join("pre-importacao-20261207-100000.db"));
    let left = b.pre_import();
    assert!(left.contains(&"pre-importacao-20261207-100000.db".to_string()));
    assert!(!left.contains(&"pre-importacao-20261207-110000.db".to_string()));
    assert_eq!(left.len(), PRE_IMPORT_KEEP);
}

#[test]
fn rotacao_nao_apaga_a_ultima_com_dados_nem_as_do_futuro() {
    let s = Scratch::new("rotacao-regras");
    let live = s.join("grao.db");
    seed(&live);
    let dir = s.join("backups");
    fs::create_dir(&dir).unwrap();
    let db = Db::open(&live).unwrap();
    export_backup(
        &db,
        &dir.join("pre-importacao-20261101-080000.db"),
        &at(NOW),
    )
    .unwrap();
    export_backup(
        &db,
        &dir.join("pre-importacao-20271201-080000.db"),
        &at(NOW),
    )
    .unwrap();
    db.close().unwrap();
    for d in 2..=9 {
        fs::write(
            dir.join(format!("pre-importacao-202611{d:02}-080000.db")),
            "lixo",
        )
        .unwrap();
    }
    prune_pre_import_copies(&dir, "2026-12-07", &[]).unwrap();
    let left: Vec<String> = names(&dir);
    // A com dados (a mais velha) fica, e a do futuro também; das vazias, as 7 mais novas.
    assert!(left.contains(&"pre-importacao-20261101-080000.db".to_string()));
    assert!(left.contains(&"pre-importacao-20271201-080000.db".to_string()));
    assert_eq!(left.len(), 9);
    assert!(!left.contains(&"pre-importacao-20261102-080000.db".to_string()));
}

#[test]
fn wal_com_dados_do_banco_antigo_e_guardado_de_lado() {
    let s = Scratch::new("wal");
    let live = s.join("grao.db");
    fs::write(&live, "banco antigo").unwrap();
    fs::write(s.join("grao.db-wal"), "quadros pendentes").unwrap();
    fs::write(s.join("grao.db-shm"), "índice").unwrap();
    fs::write(s.join("grao.db-journal"), "").unwrap();
    // Um -wal guardado antes com o mesmo nome não é sobrescrito.
    fs::write(s.join("anterior-20261207-090000.db-wal"), "de antes").unwrap();
    let temp = s.join(".grao-temp-novo.db");
    fs::write(&temp, "banco novo").unwrap();
    swap_in(&temp, &live, &at(NOW)).unwrap();
    assert_eq!(fs::read_to_string(&live).unwrap(), "banco novo");
    assert_eq!(
        names(s.path()),
        [
            "anterior-20261207-090000-2.db-wal",
            "anterior-20261207-090000.db-wal",
            "grao.db"
        ]
    );
    assert_eq!(
        fs::read_to_string(s.join("anterior-20261207-090000-2.db-wal")).unwrap(),
        "quadros pendentes"
    );
    assert_eq!(
        fs::read_to_string(s.join("anterior-20261207-090000.db-wal")).unwrap(),
        "de antes"
    );
}

#[test]
fn arquivo_recusado_na_conferencia_nao_faz_nem_apaga_copia() {
    let b = setup("recusa");
    let old = b.old_copies();
    let txt = b.s.join("texto.grao");
    fs::write(&txt, "não sou backup").unwrap();
    let e = import_backup(&b.live, &txt, &b.backups, &at(NOW)).unwrap_err();
    assert_eq!(
        envelope(&e),
        json!({"ok": false, "error": refusal_text(RefusalReason::Ilegivel), "codes": ["ilegivel"]})
    );
    // Maiúsculas só valem onde o sistema de arquivos não as diferencia (Windows e macOS).
    let wal = if cfg!(any(windows, target_os = "macos")) {
        "GRAO.DB-wal"
    } else {
        "grao.db-wal"
    };
    let e = import_backup(&b.live, &b.s.join(wal), &b.backups, &at(NOW)).unwrap_err();
    assert!(matches!(
        e,
        AppError::BackupRefused {
            reason: RefusalReason::BancoAtual,
            ..
        }
    ));
    assert_eq!(b.pre_import(), old);
    assert_eq!(count(&b.live), 2);
}

/// O banco vivo segurado por outro programa (um antivírus abre com `FILE_SHARE_DELETE`; o SQLite de outro
/// programa, sem): a troca não renomeia por cima (como o `MoveFileExW` do Node), a volta também não, e os dados ficam
/// em risco com a cópia de segurança guardada. O banco vivo continua o de antes.
#[cfg(windows)]
#[test]
fn banco_vivo_segurado_por_outro_programa_nao_e_trocado() {
    use std::os::windows::fs::OpenOptionsExt;
    for share in [1 | 2 | 4, 1 | 2] {
        let b = setup("segurado");
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(share)
            .open(&b.live)
            .unwrap();
        let e = b.run().unwrap_err();
        drop(held);
        assert!(
            matches!(e, AppError::DataAtRisk { ref kept_at, .. } if kept_at == &b.safety().to_string_lossy()),
            "{share}: {e:?}"
        );
        assert_eq!(count(&b.live), 2);
        assert_eq!(count(&b.safety()), 2);
    }
}

#[test]
fn anexos_saem_do_caminho_antes_da_renomeacao() {
    // A ordem importa: com o `-wal` velho ainda ao lado do arquivo novo, uma queda logo depois da renomeação faria o
    // SQLite aplicar o `-wal` do banco antigo no novo. A renomeação da troca (a segunda; a primeira guarda o `-wal`)
    // falha: o `-wal` já está guardado de lado e o banco vivo continua o antigo.
    let s = Scratch::new("ordem");
    let live = s.join("grao.db");
    fs::write(&live, "banco antigo").unwrap();
    fs::write(s.join("grao.db-wal"), "quadros pendentes").unwrap();
    let temp = s.join(".grao-temp-novo.db");
    fs::write(&temp, "banco novo").unwrap();
    failpoint::fail_times("rename", 1, crate::backup::files::RENAME_ATTEMPTS);
    assert!(swap_in(&temp, &live, &at(NOW)).is_err());
    assert_eq!(fs::read_to_string(&live).unwrap(), "banco antigo");
    assert_eq!(
        names(s.path()),
        [
            ".grao-temp-novo.db",
            "anterior-20261207-090000.db-wal",
            "grao.db"
        ]
    );
}

/// Só no Windows: lá um arquivo aberto por outra conexão não pode ser renomeado por cima; no Linux e no macOS a
/// renomeação passa e o desfecho é outro.
#[cfg(windows)]
#[test]
fn importar_com_wal_pendente_no_banco_vivo() {
    // Outra conexão segura o banco vivo com commits só no `-wal` (sem checkpoint): a cópia de segurança leva esses
    // commits (o `VACUUM INTO` lê pelo WAL).
    let b = setup("wal-vivo");
    let other = rusqlite::Connection::open(&b.live).unwrap();
    other
        .execute_batch(
            "PRAGMA wal_autocheckpoint = 0; INSERT INTO accounts (name, type) VALUES ('Só no wal', 'corrente');",
        )
        .unwrap();
    assert!(fs::metadata(b.s.join("grao.db-wal")).unwrap().len() > 0);
    let r = b.run();
    let safety = b.safety();
    let names_in = |p: &Path| -> Vec<String> {
        let c = rusqlite::Connection::open(p).unwrap();
        let v = c
            .prepare("SELECT name FROM accounts ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        v
    };
    assert!(names_in(&safety).contains(&"Só no wal".to_string()));
    // Com a outra conexão aberta, o Windows não deixa renomear por cima do banco vivo: a troca falha, a volta também,
    // e os dados ficam em risco com a cópia que tem os commits do `-wal` (o mesmo desfecho do TS).
    assert!(matches!(r, Err(AppError::DataAtRisk { .. })), "{r:?}");
    drop(other);
    // O `-wal` aberto pela outra conexão também não sai do lugar (a renomeação dele é recusada): nada foi guardado de
    // lado e nada foi apagado; com a outra conexão fechada, o banco vivo tem os commits dela.
    let left = names(b.s.path());
    assert!(!left.iter().any(|n| n.starts_with("anterior-")), "{left:?}");
    assert!(names_in(&b.live).contains(&"Só no wal".to_string()));
}

/// O par dos dois testes acima no Linux e no macOS: lá renomear por cima de um arquivo aberto passa (quem o segura
/// fica com o arquivo antigo, já sem nome), e a importação termina. Nada se perde: a cópia de segurança tem tudo o
/// que havia antes, inclusive os commits que estavam só no `-wal`, e esse `-wal` fica guardado de lado.
#[cfg(unix)]
#[test]
fn banco_vivo_aberto_por_outro_programa_e_trocado_no_unix() {
    let b = setup("segurado-unix");
    let held = fs::File::open(&b.live).unwrap();
    b.run().unwrap();
    drop(held);
    assert_eq!(count(&b.live), 3);
    assert_eq!(count(&b.safety()), 2);
}

#[cfg(unix)]
#[test]
fn importar_com_wal_pendente_no_banco_vivo_no_unix() {
    let b = setup("wal-vivo-unix");
    let other = rusqlite::Connection::open(&b.live).unwrap();
    other
        .execute_batch(
            "PRAGMA wal_autocheckpoint = 0; INSERT INTO accounts (name, type) VALUES ('Só no wal', 'corrente');",
        )
        .unwrap();
    assert!(fs::metadata(b.s.join("grao.db-wal")).unwrap().len() > 0);
    b.run().unwrap();
    let has_it = |p: &Path| -> bool {
        let c = rusqlite::Connection::open(p).unwrap();
        c.query_row(
            "SELECT COUNT(*) FROM accounts WHERE name = 'Só no wal'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
            == 1
    };
    assert!(has_it(&b.safety()));
    assert_eq!(count(&b.live), 3);
    // A outra conexão continua no banco antigo; ao fechar, ela não mexe no banco novo.
    drop(other);
    assert_eq!(count(&b.live), 3);
    assert!(!has_it(&b.live));
    let left = names(b.s.path());
    assert!(
        left.iter()
            .any(|n| n.starts_with("anterior-") && n.ends_with(".db-wal")),
        "{left:?}"
    );
}
