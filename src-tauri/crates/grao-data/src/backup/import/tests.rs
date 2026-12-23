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
use crate::shared::backup::InspectResult;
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

// ---- As tabelas da migração 3 ----------------------------------------------------------------------------------

/// Uma linha em cada tabela da migração 3 (pessoa, de quem é um lançamento e uma conta fixa, dia útil, orçamento,
/// meta e rendimento lançado), sobre o banco de [`seed`].
const V3_ROWS: &str = "
  INSERT INTO people (id, name) VALUES (7, 'Ana');
  INSERT INTO transaction_people (transaction_id, person_id) VALUES (1, 7);
  INSERT INTO recurrences (id, kind, account_id, category_id, description, unit, every, start_date)
    VALUES (4, 'despesa', 1, 1, 'Aluguel', 'mes', 1, '2026-12-07');
  INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (4, '2026-12-07', 150000);
  INSERT INTO recurrence_people (recurrence_id, person_id) VALUES (4, 7);
  INSERT INTO recurrence_rules (recurrence_id, business_day) VALUES (4, 5);
  INSERT INTO category_budgets (category_id, limit_cents) VALUES (1, 80000);
  INSERT INTO account_plans (account_id, goal_cents, goal_date, goal_art, yield_bp, reserve, saved)
    VALUES (1, 1000000, '2027-12-31', 'metas/viagem', 85, 1, 1);
  INSERT INTO account_yields (account_id, month, transaction_id) VALUES (1, '2026-12', 2);
";

/// As tabelas da migração 3, como o retrato as mostra.
fn v3_tables(path: &Path) -> serde_json::Value {
    let db = Db::open(path).unwrap();
    let d = crate::db::dump::dump(db.conn(), false).unwrap();
    db.close().unwrap();
    let names = [
        "account_plans",
        "account_yields",
        "category_budgets",
        "people",
        "recurrence_people",
        "recurrence_rules",
        "transaction_people",
    ];
    json!(names.map(|n| d["tables"][n].clone()))
}

#[test]
fn backup_da_v3_leva_as_tabelas_novas_e_volta_igual() {
    let s = Scratch::new("v3-ida-e-volta");
    let source = s.join("origem.db");
    seed(&source);
    let db = Db::open(&source).unwrap();
    db.exec(V3_ROWS).unwrap();
    let file = s.join("v3.grao");
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.close().unwrap();
    match crate::backup::inspect::inspect_backup(&file) {
        InspectResult::Ok(info) => assert_eq!(
            info.schema_version,
            i64::from(crate::db::migrate::SCHEMA_VERSION)
        ),
        other => panic!("{other:?}"),
    }
    let live = s.join("grao.db");
    seed(&live);
    import_backup(&live, &file, &s.join("backups"), &at(NOW)).unwrap();
    assert_eq!(v3_tables(&live), v3_tables(&source));
    assert_eq!(
        v3_tables(&live)[3]["rows"],
        json!([[7, "Ana"]]),
        "a pessoa veio com o mesmo id"
    );
}

/// Uma linha em cada tabela da migração 6, sobre o banco de [`seed`].
const V6_ROWS: &str = "
  INSERT INTO accounts (id, name, type, initial_balance_cents) VALUES (90, 'Reserva', 'investimento', 0);
  INSERT INTO transactions (id, kind, status, date, amount_cents, account_id, dest_account_id, description)
    VALUES (900, 'transferencia', 'pago', '2026-12-01', 50000, 1, 90, 'Aporte');
  INSERT INTO investment_profiles (account_id, mode, product, institution, objective, liquidity, settle_days, partial, cdi_bp, cut_date, cut_tx_id, state, tax_rule, version)
    VALUES (90, 'cdi', 'cdb', 'Banco', 'Reserva', 'diaria', 0, 1, 10000, '2026-12-01', 0, 'ativa', 'pf-renda-fixa-2026', 3);
  INSERT INTO investment_events (id, account_id, kind, state, requested_on, settled_on, amount_cents, counter_account_id, request_id, request_data, note, reason)
    VALUES (1, 90, 'aporte', 'confirmado', '2026-12-01', '2026-12-01', 50000, 1, 'a', '{}', '', ''),
           (2, 90, 'resgate', 'transito', '2026-12-02', '2026-12-03', 9000, 1, NULL, NULL, '', '');
  INSERT INTO investment_lots (id, account_id, event_id, acquired_on, yield_start, cost_cents, base_cents, book_cents)
    VALUES (5, 90, 1, '2026-12-01', '2026-12-01', 50000, 50000, 50000);
  INSERT INTO investment_terms (lot_id, from_date, cdi_bp) VALUES (5, '2026-12-01', 10000);
  INSERT INTO investment_postings (transaction_id, event_id, role, linked) VALUES (900, 1, 'aporte', 0);
  INSERT INTO redemption_allocations (event_id, lot_id, cost_cents, base_cents, book_cents, gross_cents, iof_cents, ir_cents, source)
    VALUES (2, 5, 9000, 9000, 9000, 9000, 0, 0, 'estimado');
  INSERT INTO market_rates (series, date, value, unit, source, fetched_at, revision)
    VALUES (4389, '2026-12-01', '13.65', 'PCT_AA_252', 'BCB/SGS', '2026-12-02T10:00:00Z', 2);
  INSERT INTO market_rate_history (series, date, revision, value, fetched_at, replaced_at)
    VALUES (4389, '2026-12-01', 1, '13.60', '2026-12-01T10:00:00Z', '2026-12-02T10:00:00Z');
  INSERT INTO investment_snapshots (account_id, date, basis, value_cents, expected_cents, last_rate_date, reason)
    VALUES (90, '2026-12-02', 'bruto', 50030, 50025, '2026-12-01', 'extrato');
  INSERT INTO contribution_plans (account_id, source_account_id, day, policy) VALUES (90, 1, 5, 'antes');
  INSERT INTO contribution_amounts (account_id, month, once, amount_cents) VALUES (90, '2026-12', 0, 80000), (90, '2027-01', 1, 0);
  INSERT INTO investment_alerts (key) VALUES ('saldo:2026-12');
  INSERT INTO market_checks (series, checked_at) VALUES (4389, '2026-12-02T10:00:00Z');
";

#[test]
fn backup_da_v6_leva_as_caixinhas_e_volta_igual() {
    let tables = |path: &Path| {
        let db = Db::open(path).unwrap();
        let d = crate::db::dump::dump(db.conn(), false).unwrap();
        db.close().unwrap();
        let names = [
            "contribution_amounts",
            "contribution_plans",
            "investment_alerts",
            "investment_events",
            "investment_lots",
            "investment_postings",
            "investment_profiles",
            "investment_snapshots",
            "investment_terms",
            "market_checks",
            "market_rate_history",
            "market_rates",
            "redemption_allocations",
        ];
        names.map(|n| {
            let rows = d["tables"][n]["rows"].clone();
            assert!(rows.as_array().is_some_and(|r| !r.is_empty()), "{n} vazia");
            rows
        })
    };
    let s = Scratch::new("v6-ida-e-volta");
    let source = s.join("origem.db");
    seed(&source);
    let db = Db::open(&source).unwrap();
    db.exec(V6_ROWS).unwrap();
    let file = s.join("v6.grao");
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.close().unwrap();
    let live = s.join("grao.db");
    seed(&live);
    import_backup(&live, &file, &s.join("backups"), &at(NOW)).unwrap();
    assert_eq!(tables(&live), tables(&source));
}

#[test]
fn backup_da_v2_importa_com_as_tabelas_novas_vazias() {
    let s = Scratch::new("v2-sem-tabelas-novas");
    let old = s.join("v2.db");
    {
        let db = Db::open(&old).unwrap();
        crate::db::migrate::migrate(&db, &crate::db::migrate::migrations()[..2]).unwrap();
        db.exec("INSERT INTO accounts (name, type, initial_balance_cents) VALUES ('Conta', 'corrente', 100)")
            .unwrap();
        db.close().unwrap();
    }
    let file = s.join("v2.grao");
    let db = Db::open(&old).unwrap();
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.close().unwrap();
    let live = s.join("grao.db");
    seed(&live);
    import_backup(&live, &file, &s.join("backups"), &at(NOW)).unwrap();
    let db = Db::open(&live).unwrap();
    let version: i64 = db
        .conn()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    let accounts: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))
        .unwrap();
    db.close().unwrap();
    assert_eq!(
        (version, accounts),
        (i64::from(crate::db::migrate::SCHEMA_VERSION), 1)
    );
    for t in v3_tables(&live).as_array().unwrap() {
        assert_eq!(t["rows"], json!([]));
    }
}

/// Um backup da v4 (sem `accounts.bank`) importa na v5: as contas voltam sem banco, e a coluna nova grava depois.
#[test]
fn backup_da_v4_importa_com_as_contas_sem_banco() {
    let s = Scratch::new("v4-sem-banco");
    let old = s.join("v4.db");
    {
        let db = Db::open(&old).unwrap();
        crate::db::migrate::migrate(&db, &crate::db::migrate::migrations()[..4]).unwrap();
        db.exec("INSERT INTO accounts (name, type, initial_balance_cents) VALUES ('Conta', 'corrente', 100)")
            .unwrap();
        db.close().unwrap();
    }
    let file = s.join("v4.grao");
    let db = Db::open(&old).unwrap();
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.close().unwrap();
    let live = s.join("grao.db");
    seed(&live);
    import_backup(&live, &file, &s.join("backups"), &at(NOW)).unwrap();
    let db = Db::open(&live).unwrap();
    let accounts = crate::repo::accounts::list_accounts(&db).unwrap();
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0].bank, None);
    let p = crate::repo::accounts::AccountPatch {
        bank: Some(Some("nubank".into())),
        ..Default::default()
    };
    let a = crate::repo::accounts::update_account(&db, accounts[0].id, &p).unwrap();
    assert_eq!(a.bank.as_deref(), Some("nubank"));
    db.close().unwrap();
}

#[test]
fn backup_de_uma_versao_depois_da_3_e_recusado_sem_mudar_nada() {
    let s = Scratch::new("v4");
    let source = s.join("origem.db");
    seed(&source);
    let file = s.join("v4.grao");
    let db = Db::open(&source).unwrap();
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.close().unwrap();
    {
        let c = rusqlite::Connection::open(&file).unwrap();
        c.execute_batch(&format!(
            "PRAGMA user_version = {}",
            crate::db::migrate::SCHEMA_VERSION + 1
        ))
        .unwrap();
    }
    assert_eq!(
        crate::backup::inspect::inspect_backup(&file),
        InspectResult::Refused(crate::shared::backup::InspectReason::VersaoMaisNova)
    );
    let live = s.join("grao.db");
    seed(&live);
    let before = fs::read(&live).unwrap();
    let e = import_backup(&live, &file, &s.join("backups"), &at(NOW)).unwrap_err();
    assert_eq!(
        envelope(&e)["codes"],
        json!(["versao-mais-nova"]),
        "{}",
        envelope(&e)
    );
    assert_eq!(fs::read(&live).unwrap(), before);
}

#[test]
fn valor_fora_do_tipo_nas_tabelas_novas_e_recusado_nomeando_a_tabela() {
    // (tabela, coluna, valor SQL, palavra da frase). O valor entra por cima das CHECKs (arquivo mexido de fora): o
    // `integrity_check` só aponta regra, a conferência deixa passar e a cópia das linhas recusa pelo tipo.
    let cases = [
        ("people", "name", "X'00'", "pessoas"),
        (
            "transaction_people",
            "person_id",
            "'x'",
            "pessoas dos lançamentos",
        ),
        (
            "recurrence_people",
            "person_id",
            "1.5",
            "pessoas das contas fixas",
        ),
        (
            "recurrence_rules",
            "business_day",
            "'cinco'",
            "dias úteis das contas fixas",
        ),
        ("category_budgets", "limit_cents", "0", "orçamentos"),
        (
            "category_budgets",
            "limit_cents",
            "100000000000",
            "orçamentos",
        ),
        ("account_plans", "goal_cents", "'x'", "metas das contas"),
        (
            "account_plans",
            "goal_date",
            "'2026-02-30'",
            "metas das contas",
        ),
        ("account_plans", "goal_art", "X'00'", "metas das contas"),
        ("account_plans", "yield_bp", "1.5", "metas das contas"),
        ("account_plans", "reserve", "'sim'", "metas das contas"),
        (
            "account_yields",
            "month",
            "'2026-13'",
            "rendimentos lançados",
        ),
        (
            "account_yields",
            "transaction_id",
            "'x'",
            "rendimentos lançados",
        ),
    ];
    for (i, (table, column, value, word)) in cases.iter().enumerate() {
        let s = Scratch::new(&format!("v3-sonda-{i}"));
        let source = s.join("origem.db");
        seed(&source);
        let file = s.join("sonda.grao");
        let db = Db::open(&source).unwrap();
        db.exec(V3_ROWS).unwrap();
        export_backup(&db, &file, &at(NOW)).unwrap();
        db.close().unwrap();
        {
            let c = rusqlite::Connection::open(&file).unwrap();
            c.execute_batch(&format!(
                "PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;
                 UPDATE {table} SET {column} = {value};
                 PRAGMA ignore_check_constraints = OFF;"
            ))
            .unwrap();
        }
        let live = s.join("grao.db");
        seed(&live);
        let before = fs::read(&live).unwrap();
        let e = import_backup(&live, &file, &s.join("backups"), &at(NOW)).unwrap_err();
        assert_eq!(
            envelope(&e),
            json!({"ok": false, "error": format!("Este backup tem dados que o Grão não consegue ler ({word}). Os seus dados atuais não foram alterados."), "codes": ["dados-ilegiveis"]}),
            "{table}.{column} = {value}"
        );
        assert_eq!(fs::read(&live).unwrap(), before, "{table}.{column}");
    }
}

#[test]
fn vinculo_quebrado_nas_tabelas_novas_e_recusado() {
    // Uma pessoa de lançamento que não existe: a conferência das chaves estrangeiras recusa.
    let s = Scratch::new("v3-fk");
    let source = s.join("origem.db");
    seed(&source);
    let file = s.join("fk.grao");
    let db = Db::open(&source).unwrap();
    db.exec(V3_ROWS).unwrap();
    export_backup(&db, &file, &at(NOW)).unwrap();
    db.close().unwrap();
    {
        let c = rusqlite::Connection::open(&file).unwrap();
        c.execute_batch("PRAGMA foreign_keys = OFF; UPDATE transaction_people SET person_id = 99;")
            .unwrap();
    }
    let live = s.join("grao.db");
    seed(&live);
    let e = import_backup(&live, &file, &s.join("backups"), &at(NOW)).unwrap_err();
    assert_eq!(envelope(&e)["codes"], json!(["dados-ilegiveis"]));
}
