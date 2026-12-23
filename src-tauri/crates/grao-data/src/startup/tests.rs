//! Testes da abertura (`tests/main/startup.test.ts` e os casos nomeados da importação).

use super::*;
use crate::backup::files::failpoint;
use crate::db::migrate::{migrations, SCHEMA_VERSION};
use crate::shared::backup::RecoveryReason as R;
use std::sync::atomic::{AtomicU64, Ordering};

/// Pasta nova no temporário do sistema, apagada ao cair (e os pontos de falha do fio limpos).
pub(crate) struct Scratch(PathBuf);

impl Scratch {
    pub(crate) fn new(tag: &str) -> Scratch {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-unit12-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        failpoint::clear();
        Scratch(dir)
    }
    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
    pub(crate) fn join(&self, p: &str) -> PathBuf {
        self.0.join(p)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        failpoint::clear();
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Os nomes de uma pasta, em ordem; pasta que não existe: nenhum.
pub(crate) fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .map(|r| {
            r.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

pub(crate) fn at(s: &str) -> LocalNow {
    LocalNow::parse(s).unwrap()
}

/// `conformance/files/<rel>`.
pub(crate) fn fixture(rel: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../conformance/files")
        .join(rel)
}

/// Banco do Grão em arquivo, migrado, com uma conta e três lançamentos; volta fechado (`seedGraoFile`).
pub(crate) fn seed(live: &Path) {
    let db = Db::open(live).unwrap();
    migrate(&db, migrations()).unwrap();
    db.exec(
        "INSERT INTO accounts (name, type, initial_balance_cents) VALUES ('Conta Corrente', 'corrente', 100000);
         INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description)
           VALUES ('despesa', 'pago', '2026-12-03', 8640, 1, 1, 'Mercado'),
                  ('receita', 'pago', '2026-12-05', 500000, 1, 31, 'Salário'),
                  ('despesa', 'pendente', '2026-11-28', 123456, 1, 1, 'Feira');",
    )
    .unwrap();
    db.close().unwrap();
}

const NOW: &str = "2026-12-07T08:15:00";

/// `startup` com as migrações dadas; a conexão aberta é fechada na hora (devolve só o desfecho).
fn run_with(
    dir: &Path,
    list: &[Migration],
    now: &str,
) -> Result<(), (R, &'static str, bool, Option<AccessProblem>)> {
    match startup(dir, &at(now), false, list) {
        Startup::Ok(db) => {
            db.close().unwrap();
            Ok(())
        }
        Startup::Failed {
            reason,
            detail,
            newer_version,
            access,
        } => Err((
            reason,
            // As frases fixas voltam como estão; a da conferência de tipos (feita na hora) é conferida à parte.
            match detail {
                Cow::Borrowed(s) => s,
                Cow::Owned(s) => Box::leak(s.into_boxed_str()),
            },
            newer_version,
            access,
        )),
    }
}

fn run(dir: &Path) -> Result<(), (R, &'static str, bool, Option<AccessProblem>)> {
    run_with(dir, migrations(), NOW)
}

fn reason(r: Result<(), (R, &'static str, bool, Option<AccessProblem>)>) -> Option<R> {
    r.err().map(|e| e.0)
}

/// Uma migração a mais (a próxima versão) que falha, depois das do app.
fn failing_next() -> Vec<Migration> {
    let mut m = migrations().to_vec();
    m.push(Migration {
        version: SCHEMA_VERSION + 1,
        up: |_| Err("quebrou".to_string()),
    });
    m
}

/// Uma migração a mais (a próxima versão) que dá certo.
fn good_next() -> Vec<Migration> {
    let mut m = migrations().to_vec();
    m.push(Migration {
        version: SCHEMA_VERSION + 1,
        up: |db| db.exec("CREATE TABLE extra (a)").map_err(|e| e.to_string()),
    });
    m
}

fn sqlite_err(code: i32) -> AppError {
    AppError::Sqlite(rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(code),
        None,
    ))
}

#[test]
fn falha_de_acesso_tem_motivo_certo() {
    let ro = (DETAIL.read_only, Some(RecoveryAccess::SomenteLeitura));
    let full = (DETAIL.disk_full, Some(RecoveryAccess::DiscoCheio));
    let busy = (DETAIL.inaccessible, None);
    let io_kind = |k: io::ErrorKind| AppError::Io(io::Error::from(k));
    let io_raw = |c: i32| AppError::Io(io::Error::from_raw_os_error(c));
    for e in [
        io_kind(io::ErrorKind::PermissionDenied),
        io_kind(io::ErrorKind::ReadOnlyFilesystem),
        sqlite_err(8),
        sqlite_err(8 | (1 << 8)),
    ] {
        assert_eq!(access_failure(&e), ro, "{e:?}");
    }
    for e in [io_kind(io::ErrorKind::StorageFull), sqlite_err(13)] {
        assert_eq!(access_failure(&e), full, "{e:?}");
    }
    for e in [
        sqlite_err(5),
        sqlite_err(6),
        sqlite_err(14),
        AppError::Internal("x".into()),
        io_kind(io::ErrorKind::NotFound),
    ] {
        assert_eq!(access_failure(&e), busy, "{e:?}");
    }
    // Os códigos do sistema, pela tabela do libuv.
    if cfg!(windows) {
        for c in [5, 1314, 998, 10013, 740, 1920, 19] {
            assert_eq!(access_failure(&io_raw(c)), ro, "{c}");
        }
        for c in [39, 112] {
            assert_eq!(access_failure(&io_raw(c)), full, "{c}");
        }
        for c in [2, 3, 32, 33, 267] {
            assert_eq!(access_failure(&io_raw(c)), busy, "{c}");
        }
    } else {
        for c in [1, 13, 30] {
            assert_eq!(access_failure(&io_raw(c)), ro, "{c}");
        }
        assert_eq!(access_failure(&io_raw(28)), full);
    }
    // Dano: CORRUPT e NOTADB pelo código primário (o estendido também), nada mais.
    let damage = |c: i32| {
        let AppError::Sqlite(e) = sqlite_err(c) else {
            unreachable!()
        };
        is_damage(&e)
    };
    assert!(damage(11) && damage(26) && damage(11 | (1 << 8)));
    assert!(!damage(5) && !damage(14) && !damage(10) && !damage(8));
    assert!(DETAIL
        .read_only
        .starts_with("A pasta de dados não aceita gravação"));
    assert!(DETAIL.disk_full.starts_with("O disco está cheio"));
}

#[test]
fn pasta_que_nao_da_para_criar_vai_para_a_recuperacao() {
    let s = Scratch::new("bloqueada");
    let blocked = s.join("arquivo-no-caminho");
    fs::write(&blocked, "x").unwrap();
    let r = run(&blocked.join("dados"));
    assert_eq!(reason(r), Some(R::Inacessivel));
    // E um arquivo no lugar da própria pasta.
    assert_eq!(reason(run(&blocked)), Some(R::Inacessivel));
    assert_eq!(fs::read_to_string(&blocked).unwrap(), "x");
}

#[test]
fn banco_novo_cria_e_migra_sem_copia_e_a_pasta_e_criada() {
    let s = Scratch::new("novo");
    let dir = s.join("nova/pasta");
    assert_eq!(run(&dir), Ok(()));
    assert!(names(&dir).contains(&"grao.db".to_string()));
    assert_eq!(names(&dir.join("backups")), Vec::<String>::new());
    // Com dados: a cópia automática do dia.
    let s = Scratch::new("com-dados");
    seed(&s.join("grao.db"));
    assert_eq!(run(s.path()), Ok(()));
    assert_eq!(names(&s.join("backups")), ["auto-2026-12-07.db"]);
}

#[test]
fn falha_na_copia_automatica_nao_impede_a_abertura() {
    let s = Scratch::new("auto-falha");
    seed(&s.join("grao.db"));
    fs::write(s.join("backups"), "não sou uma pasta").unwrap();
    assert_eq!(run(s.path()), Ok(()));
}

#[test]
fn banco_sumido_com_copias_guardadas_e_ausente_e_nada_e_criado() {
    let s = Scratch::new("sumido");
    let live = s.join("grao.db");
    seed(&live);
    assert_eq!(
        run_with(s.path(), migrations(), "2026-12-06T09:00:00"),
        Ok(())
    );
    fs::remove_file(&live).unwrap();
    let r = run(s.path());
    assert_eq!(r, Err((R::Ausente, DETAIL.missing, false, None)));
    assert!(!live.exists());
    assert_eq!(names(&s.join("backups")), ["auto-2026-12-06.db"]);
    assert_eq!(names(s.path()), ["backups"]);
    // Zero bytes: ausente, e o arquivo fica como está.
    fs::write(&live, "").unwrap();
    assert_eq!(reason(run(s.path())), Some(R::Ausente));
    assert_eq!(fs::metadata(&live).unwrap().len(), 0);
    // "Começar do zero" cria mesmo havendo cópias.
    fs::remove_file(&live).unwrap();
    match startup(s.path(), &at(NOW), true, migrations()) {
        Startup::Ok(db) => db.close().unwrap(),
        other => panic!("{other:?}"),
    }
    // Só um arquivo guardado de lado também conta como dado guardado.
    let s = Scratch::new("so-guardado");
    fs::write(s.join("corrompido-20261206-101010.db"), "x").unwrap();
    assert_eq!(reason(run(s.path())), Some(R::Ausente));
    assert!(!s.join("grao.db").exists());
    // Sem nada guardado, um arquivo vazio vira banco novo.
    let s = Scratch::new("vazio");
    fs::write(s.join("grao.db"), "").unwrap();
    assert_eq!(run(s.path()), Ok(()));
}

/// Copia um arquivo nomeado para `<s>/grao.db` e devolve os bytes.
fn named_as_live(s: &Scratch, name: &str) -> Vec<u8> {
    fs::copy(fixture(&format!("named/{name}")), s.join("grao.db")).unwrap();
    fs::read(s.join("grao.db")).unwrap()
}

#[test]
fn banco_de_versao_mais_nova_nao_muda_um_byte() {
    let s = Scratch::new("futuro");
    let before = named_as_live(&s, "v3-do-futuro.grao");
    // O arquivo foi gravado quando o app estava na v2: carimbado como a versão depois da de hoje.
    {
        let c = rusqlite::Connection::open(s.join("grao.db")).unwrap();
        c.execute_batch(&format!(
            "PRAGMA user_version = {}",
            crate::db::migrate::SCHEMA_VERSION + 1
        ))
        .unwrap();
    }
    let before = {
        let _ = before;
        fs::read(s.join("grao.db")).unwrap()
    };
    assert_eq!(run(s.path()), Err((R::Migracao, DETAIL.newer, true, None)));
    assert_eq!(fs::read(s.join("grao.db")).unwrap(), before);
    // Nada ao lado (nem -wal nem -shm) e nenhuma pasta criada.
    assert_eq!(names(s.path()), ["grao.db"]);
}

#[test]
fn sqlite_de_outro_programa_nao_e_carimbado() {
    let s = Scratch::new("alheio");
    let before = named_as_live(&s, "outro-sqlite.grao");
    assert_eq!(
        run(s.path()),
        Err((R::Corrompido, DETAIL.not_grao, false, None))
    );
    assert_eq!(fs::read(s.join("grao.db")).unwrap(), before);
    let c = rusqlite::Connection::open(s.join("grao.db")).unwrap();
    assert_eq!(
        c.query_row("PRAGMA application_id", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn banco_com_o_carimbo_e_outra_forma_vai_para_a_recuperacao() {
    let s = Scratch::new("forma");
    let before = named_as_live(&s, "forma-errada.grao");
    assert_eq!(
        run(s.path()),
        Err((R::Corrompido, DETAIL.wrong_shape, false, None))
    );
    assert_eq!(fs::read(s.join("grao.db")).unwrap(), before);
}

#[test]
fn banco_do_cf61eab_abre_normalmente() {
    let s = Scratch::new("cf61eab");
    named_as_live(&s, "v2-dev-cf61eab.grao");
    assert_eq!(run(s.path()), Ok(()));
}

#[test]
fn banco_estragado_ou_com_linha_fora_da_regra_e_corrompido_e_fica_intacto() {
    let s = Scratch::new("estragado");
    fs::write(s.join("grao.db"), "isto não é um banco").unwrap();
    assert_eq!(
        run(s.path()),
        Err((R::Corrompido, DETAIL.damaged, false, None))
    );
    assert_eq!(
        fs::read_to_string(s.join("grao.db")).unwrap(),
        "isto não é um banco"
    );
    // Uma linha que quebra um CHECK: o `integrity_check` da abertura recusa (outras tarefas contam com isso).
    let s = Scratch::new("check");
    let live = s.join("grao.db");
    seed(&live);
    let db = Db::open(&live).unwrap();
    db.exec(
        "PRAGMA ignore_check_constraints = ON; UPDATE accounts SET type = 'cofre'; PRAGMA ignore_check_constraints = OFF;",
    )
    .unwrap();
    db.close().unwrap();
    let before = fs::read(&live).unwrap();
    assert_eq!(
        run(s.path()),
        Err((R::Corrompido, DETAIL.damaged, false, None))
    );
    assert_eq!(fs::read(&live).unwrap(), before);
}

#[test]
fn banco_travado_por_outro_programa_e_inacessivel_e_abre_depois() {
    let s = Scratch::new("travado");
    let live = s.join("grao.db");
    seed(&live);
    let other = rusqlite::Connection::open(&live).unwrap();
    other
        .execute_batch(
            "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO accounts (name, type) VALUES ('x', 'corrente');",
        )
        .unwrap();
    assert_eq!(
        run(s.path()),
        Err((R::Inacessivel, DETAIL.inaccessible, false, None))
    );
    other.execute_batch("ROLLBACK").unwrap();
    drop(other);
    assert!(!names(s.path()).iter().any(|n| n.starts_with("corrompido-")));
    assert_eq!(run(s.path()), Ok(()));
    // Uma pasta no lugar do arquivo.
    let s = Scratch::new("pasta-no-lugar");
    fs::create_dir(s.join("grao.db")).unwrap();
    assert_eq!(
        run(s.path()),
        Err((R::Inacessivel, DETAIL.inaccessible, false, None))
    );
}

/// As cópias `backups/pre-migracao-*`, em ordem de nome.
fn pre_copies(s: &Scratch) -> Vec<String> {
    names(&s.join("backups"))
        .into_iter()
        .filter(|n| n.starts_with("pre-migracao"))
        .collect()
}

#[test]
fn banco_antigo_e_copiado_antes_de_migrar_com_a_versao_de_antes_no_nome() {
    let s = Scratch::new("pre-migracao");
    seed(&s.join("grao.db"));
    assert_eq!(run_with(s.path(), &good_next(), NOW), Ok(()));
    assert_eq!(pre_copies(&s), ["pre-migracao-v6-20261207-081500.db"]);
    let c =
        rusqlite::Connection::open(s.join("backups/pre-migracao-v6-20261207-081500.db")).unwrap();
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        i64::from(SCHEMA_VERSION)
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM transactions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        3
    );
}

#[test]
fn copia_pre_migracao_igual_a_uma_que_ja_existe_nao_se_repete() {
    let s = Scratch::new("cinco");
    let live = s.join("grao.db");
    seed(&live);
    for i in 0..5 {
        let r = run_with(
            s.path(),
            &failing_next(),
            &format!("2026-12-07T08:{:02}:00", 15 + i),
        );
        assert_eq!(r, Err((R::Migracao, DETAIL.migration, false, None)));
    }
    assert_eq!(pre_copies(&s), ["pre-migracao-v6-20261207-081500.db"]);
    // O banco ficou na versão 2.
    let c = rusqlite::Connection::open(&live).unwrap();
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        i64::from(SCHEMA_VERSION)
    );
    drop(c);
    // Dados mudam entre duas aberturas que falham: duas cópias.
    let db = Db::open(&live).unwrap();
    db.exec("INSERT INTO accounts (name, type) VALUES ('Nova', 'corrente')")
        .unwrap();
    db.close().unwrap();
    let _ = run_with(s.path(), &failing_next(), "2026-12-07T09:15:00");
    assert_eq!(
        pre_copies(&s),
        [
            "pre-migracao-v6-20261207-081500.db",
            "pre-migracao-v6-20261207-091500.db"
        ]
    );
    // Cópia com o nome antigo e o mesmo conteúdo: a nova sai.
    let s = Scratch::new("nome-antigo");
    seed(&s.join("grao.db"));
    let _ = run_with(s.path(), &failing_next(), NOW);
    fs::rename(
        s.join("backups/pre-migracao-v6-20261207-081500.db"),
        s.join("backups/pre-migracao-v6.db"),
    )
    .unwrap();
    let _ = run_with(s.path(), &failing_next(), "2026-12-07T08:16:00");
    assert_eq!(pre_copies(&s), ["pre-migracao-v6.db"]);
    // Cópia de outra versão nunca serve de garantia; uma pasta com o nome também não.
    let s = Scratch::new("outra-versao");
    seed(&s.join("grao.db"));
    let _ = run_with(s.path(), &failing_next(), NOW);
    fs::rename(
        s.join("backups/pre-migracao-v6-20261207-081500.db"),
        s.join("backups/pre-migracao-v9.db"),
    )
    .unwrap();
    fs::create_dir(s.join("backups/pre-migracao-v6-20261201-000000.db")).unwrap();
    let _ = run_with(s.path(), &failing_next(), "2026-12-07T08:16:00");
    assert_eq!(
        pre_copies(&s),
        [
            "pre-migracao-v6-20261201-000000.db",
            "pre-migracao-v6-20261207-081600.db",
            "pre-migracao-v9.db"
        ]
    );
}

#[test]
fn copia_pre_migracao_leva_o_from_cru_no_nome() {
    // O `from` do `migrate` pode ser 0 ou negativo (o TS põe o número como está no nome).
    let s = Scratch::new("from-cru");
    let live = s.join("grao.db");
    seed(&live);
    let backups = s.join("backups");
    for v in [0, -1] {
        let first = take_pre_migration_copy(&backups, &live, v, &at(NOW)).unwrap();
        let again =
            take_pre_migration_copy(&backups, &live, v, &at("2026-12-07T08:16:00")).unwrap();
        assert_eq!(first, again, "a mesma cópia serve de garantia");
        assert_eq!(
            first.file_name().unwrap().to_string_lossy(),
            format!("pre-migracao-v{v}-20261207-081500.db")
        );
    }
    assert_eq!(
        names(&backups),
        [
            "pre-migracao-v-1-20261207-081500.db",
            "pre-migracao-v0-20261207-081500.db"
        ]
    );
    // `v-1` não confunde com `v-12` nem `v1`.
    assert!(is_pre_migration_of("pre-migracao-v-1.db", -1));
    assert!(is_pre_migration_of("pre-migracao-v-1-2.db", -1));
    assert!(!is_pre_migration_of("pre-migracao-v-12.db", -1));
    assert!(!is_pre_migration_of("pre-migracao-v1.db", -1));
    assert!(is_pre_migration_of(
        "pre-migracao-v2-20261207-081500-3.db",
        2
    ));
    assert!(is_pre_migration_of("pre-migracao-v2-12345678.db", 2));
    assert!(!is_pre_migration_of(
        "pre-migracao-v2-20261207-0815001.db",
        2
    ));
    assert!(!is_pre_migration_of("pre-migracao-v2-.db", 2));
}

#[test]
fn sem_copia_de_seguranca_nao_migra() {
    let s = Scratch::new("sem-copia");
    let live = s.join("grao.db");
    seed(&live);
    let before = fs::read(&live).unwrap();
    fs::write(s.join("backups"), "não sou uma pasta").unwrap();
    assert_eq!(
        run_with(s.path(), &good_next(), NOW),
        Err((R::Migracao, DETAIL.no_safety_copy, false, None))
    );
    assert_eq!(fs::read(&live).unwrap(), before);
    // Lista de migrações inválida: nada é escrito.
    let s = Scratch::new("lista");
    let live = s.join("grao.db");
    seed(&live);
    let before = fs::read(&live).unwrap();
    let m = |version| Migration {
        version,
        up: |_| Ok(()),
    };
    assert_eq!(
        run_with(s.path(), &[m(1), m(1), m(3)], NOW),
        Err((R::Migracao, DETAIL.migration, false, None))
    );
    assert_eq!(fs::read(&live).unwrap(), before);
    assert!(!s.join("backups").exists());
}

#[test]
fn temporarios_de_uma_tentativa_interrompida_sao_limpos() {
    let s = Scratch::new("temporarios");
    seed(&s.join("grao.db"));
    fs::create_dir(s.join("backups")).unwrap();
    for f in [
        ".grao-temp-20261206-101010-ab12.db",
        ".grao-temp-20261206-101010-ab12.db-wal",
    ] {
        fs::write(s.join(f), "resto").unwrap();
    }
    fs::write(
        s.join("backups/.grao-temp-20261206-101010-cd34.db"),
        "resto",
    )
    .unwrap();
    assert_eq!(run(s.path()), Ok(()));
    assert!(!names(s.path()).iter().any(|n| n.starts_with(".grao-temp")));
    assert!(!names(&s.join("backups"))
        .iter()
        .any(|n| n.starts_with(".grao-temp")));
}

#[test]
fn a_abertura_gera_as_cobrancas_devidas() {
    let s = Scratch::new("cobrancas");
    let live = s.join("grao.db");
    seed(&live);
    let db = Db::open(&live).unwrap();
    db.exec(
        "INSERT INTO recurrences (kind, account_id, category_id, description, unit, every, start_date, auto, generated_through)
         VALUES ('despesa', 1, 1, 'Internet', 'mes', 1, '2026-11-01', 1, '2026-11-01');
         INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (1, '2026-11-01', 9990);",
    )
    .unwrap();
    db.close().unwrap();
    let Startup::Ok(db) = startup(s.path(), &at(NOW), false, migrations()) else {
        panic!("não abriu");
    };
    let dates: Vec<String> = db
        .conn()
        .prepare("SELECT date FROM transactions WHERE recurrence_id IS NOT NULL ORDER BY date")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    db.close().unwrap();
    assert_eq!(dates, ["2026-12-01"]);
    // A cópia do dia foi feita antes da geração: ela não tem a cobrança de dezembro.
    let c = rusqlite::Connection::open(s.join("backups/auto-2026-12-07.db")).unwrap();
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM transactions WHERE recurrence_id IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

/// O arquivo de diagnóstico da casca (`grao.log` e `grao.log.1`, na pasta dos dados) não é dado guardado, não é
/// temporário e não é cópia: a abertura de uma pasta só com ele cria o banco novo, a limpeza o deixa, e as listas de
/// cópias não o mostram.
#[test]
fn arquivo_de_diagnostico_nao_conta_como_dado_nem_como_copia() {
    use crate::backup::files::clean_temp;
    use crate::backup::kept::{count_kept_copies, list_kept_copies};
    let s = Scratch::new("log");
    let backups = s.join("backups");
    fs::create_dir_all(&backups).unwrap();
    for name in ["grao.log", "grao.log.1"] {
        fs::write(s.join(name), "2026-12-08 12:00:00 abertura: x\n").unwrap();
        fs::write(backups.join(name), "x").unwrap();
    }
    assert!(!has_kept_data(s.path(), &backups));
    clean_temp(s.path()).unwrap();
    clean_temp(&backups).unwrap();
    assert!(s.join("grao.log").exists() && s.join("grao.log.1").exists());
    assert_eq!(count_kept_copies(s.path(), &backups), 0);
    assert!(list_kept_copies(s.path(), &backups, "2026-12-08")
        .unwrap()
        .is_empty());
    // A primeira abertura cria o banco (não vai para a recuperação por "arquivo sumido com cópias guardadas").
    assert!(run(s.path()).is_ok());
    assert!(names(s.path()).contains(&"grao.log".to_string()));
}

/// Um arquivo carimbado como da v2 mas com outra forma não ganha cópia nem tabela nova: a recuperação diz que não
/// é a forma do Grão e o arquivo fica como estava (antes da migração 3 a conferência era só na versão do app).
#[test]
fn banco_da_v2_de_outra_forma_nao_e_migrado_nem_copiado() {
    let s = Scratch::new("v2-forma-errada");
    let live = s.join("grao.db");
    {
        let db = Db::open(&live).unwrap();
        migrate(&db, &migrations()[..2]).unwrap();
        db.exec("CREATE TABLE intrusa (a)").unwrap();
        db.close().unwrap();
    }
    let before = fs::read(&live).unwrap();
    assert_eq!(
        run(s.path()),
        Err((R::Corrompido, DETAIL.wrong_shape, false, None))
    );
    assert_eq!(fs::read(&live).unwrap(), before);
    assert!(pre_copies(&s).is_empty());
}

/// Uma pasta da v2 abre na v3: cópia `pre-migracao-v2-…` e as tabelas novas, vazias.
#[test]
fn banco_da_v2_migra_para_a_3_com_copia() {
    let s = Scratch::new("v2-para-v3");
    let live = s.join("grao.db");
    {
        let db = Db::open(&live).unwrap();
        migrate(&db, &migrations()[..2]).unwrap();
        db.exec("INSERT INTO accounts (name, type) VALUES ('Conta', 'corrente')")
            .unwrap();
        db.close().unwrap();
    }
    assert_eq!(run(s.path()), Ok(()));
    assert_eq!(pre_copies(&s), ["pre-migracao-v2-20261207-081500.db"]);
    let c = rusqlite::Connection::open(&live).unwrap();
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        i64::from(SCHEMA_VERSION)
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM people", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}
