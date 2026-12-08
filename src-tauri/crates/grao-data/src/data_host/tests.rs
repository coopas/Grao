//! O dono da conexão (`tests/main/day-watch.test.ts` "DataHost.generate" e o contrato de `swap`).

use super::*;
use crate::backup::export::export_backup;
use crate::repo::AppError;
use crate::startup::tests::{at, names, seed, Scratch};
use std::fs;

const NOW: &str = "2026-12-07T09:00:00";

fn count(db: &Db) -> i64 {
    db.conn()
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn troca_fecha_antes_do_trabalho_e_reabre_no_arquivo_novo() {
    let s = Scratch::new("host-troca");
    let live = s.join("grao.db");
    seed(&live);
    // Outro banco (vazio de lançamentos) para entrar no lugar.
    let other = s.join("outro.db");
    let db = Db::open(&live).unwrap();
    export_backup(&db, &other, &at(NOW)).unwrap();
    db.close().unwrap();
    let db = Db::open(&other).unwrap();
    db.exec("DELETE FROM transactions").unwrap();
    db.close().unwrap();

    let mut host = DataHost::new(s.path().to_path_buf());
    host.start(&at(NOW));
    assert_eq!(count(host.db().unwrap()), 3);
    let (l, o) = (live.clone(), other.clone());
    host.swap(&at(NOW), false, move || {
        // Só dá para tirar o banco do lugar com a conexão fechada (no Windows, o SQLite não deixa apagar o arquivo
        // aberto).
        fs::rename(&l, s_join(&l, "velho.db"))?;
        fs::rename(&o, &l)?;
        Ok(())
    })
    .unwrap();
    // A conexão é a do arquivo novo, não a velha.
    assert_eq!(count(host.db().unwrap()), 0);
    assert!(host.status(&at(NOW)).is_none());
    host.close();
    assert!(host.db().is_none());
}

fn s_join(p: &Path, name: &str) -> PathBuf {
    p.parent().unwrap().join(name)
}

#[test]
fn troca_que_falha_reabre_e_devolve_o_erro() {
    let s = Scratch::new("host-falha");
    seed(&s.join("grao.db"));
    let mut host = DataHost::new(s.path().to_path_buf());
    host.start(&at(NOW));
    let mut ran = false;
    let r = host.swap(&at(NOW), false, || {
        ran = true;
        Err(AppError::Internal("falhou".into()))
    });
    assert!(ran);
    assert!(matches!(r, Err(AppError::Internal(ref m)) if m == "falhou"));
    assert_eq!(count(host.db().unwrap()), 3);
}

#[test]
fn gera_as_cobrancas_so_com_o_banco_aberto() {
    let s = Scratch::new("host-gera");
    let live = s.join("grao.db");
    seed(&live);
    let db = Db::open(&live).unwrap();
    db.exec(
        "INSERT INTO recurrences (kind, account_id, category_id, description, unit, every, start_date, auto, generated_through)
         VALUES ('despesa', 1, 1, 'Internet', 'dia', 1, '2026-12-07', 1, '2026-12-07');
         INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (1, '2026-12-07', 100);",
    )
    .unwrap();
    db.close().unwrap();
    let mut host = DataHost::new(s.path().to_path_buf());
    // Sem abrir: nada.
    assert_eq!(host.generate("2026-12-09"), 0);
    host.start(&at(NOW));
    let before = count(host.db().unwrap());
    assert_eq!(host.generate("2026-12-09"), 2);
    assert_eq!(count(host.db().unwrap()), before + 2);
    // Fechado (no meio de uma troca ou na recuperação): nada.
    host.close();
    assert_eq!(host.generate("2026-12-10"), 0);
    assert_eq!(host.auto_backup(&at("2026-12-10T09:00:00")), None);
}

#[test]
fn aviso_de_risco_so_na_recuperacao_e_some_quando_abre() {
    let s = Scratch::new("host-risco");
    let live = s.join("grao.db");
    seed(&live);
    let mut host = DataHost::new(s.path().to_path_buf());
    host.start(&at(NOW));
    // Aberto: o aviso não pega.
    host.mark_at_risk("frase".into(), "cópia".into());
    assert!(host.status(&at(NOW)).is_none());
    host.close();
    fs::write(&live, "estragado").unwrap();
    host.start(&at(NOW));
    let st = host.status(&at(NOW)).unwrap();
    assert_eq!(st.reason, RecoveryReason::Corrompido);
    assert_eq!(st.at_risk_copy, None);
    host.mark_at_risk("frase".into(), "cópia".into());
    let st = host.status(&at(NOW)).unwrap();
    assert_eq!(
        (st.detail.as_str(), st.at_risk_copy.as_deref()),
        ("frase", Some("cópia"))
    );
    // Tentar de novo e falhar de novo: o aviso fica.
    host.start(&at(NOW));
    assert_eq!(
        host.status(&at(NOW)).unwrap().at_risk_copy.as_deref(),
        Some("cópia")
    );
    // Abriu: o aviso some.
    fs::remove_file(&live).unwrap();
    seed(&live);
    host.start(&at(NOW));
    assert!(host.status(&at(NOW)).is_none());
    host.close();
    fs::write(&live, "estragado").unwrap();
    host.start(&at(NOW));
    assert_eq!(host.status(&at(NOW)).unwrap().at_risk_copy, None);
    assert_eq!(
        host.status(&at(NOW)).unwrap().data_dir,
        s.path().to_string_lossy()
    );
    assert!(names(s.path()).contains(&"grao.db".to_string()));
}

#[test]
fn panico_no_meio_da_troca_reabre_como_o_finally_do_ts() {
    use std::panic::{catch_unwind, AssertUnwindSafe};
    let s = Scratch::new("host-panico");
    let live = s.join("grao.db");
    seed(&live);
    let mut host = DataHost::new(s.path().to_path_buf());
    host.start(&at(NOW));
    let r = catch_unwind(AssertUnwindSafe(|| {
        host.swap(&at(NOW), false, || panic!("pânico no trabalho"))
    }));
    assert!(r.is_err());
    // Reabriu nos dados de antes: conexão viva e a recuperação diz a verdade (nada a recuperar).
    assert_eq!(count(host.db().unwrap()), 3);
    assert!(host.status(&at(NOW)).is_none());
    // Pânico depois de estragar o arquivo: a reabertura falha e o motivo fica guardado.
    let l = live.clone();
    let r = catch_unwind(AssertUnwindSafe(|| {
        host.swap(&at(NOW), false, move || {
            fs::write(&l, "estragado").unwrap();
            panic!("pânico depois de estragar")
        })
    }));
    assert!(r.is_err());
    assert!(host.db().is_none());
    assert_eq!(
        host.status(&at(NOW)).map(|s| s.reason),
        Some(RecoveryReason::Corrompido)
    );
}
