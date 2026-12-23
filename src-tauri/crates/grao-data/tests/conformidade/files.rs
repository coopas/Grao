//! Os arquivos de backup: a conferência de cada arquivo do manifesto, a exportação do `.grao`, as
//! cópias automáticas, a lista das cópias guardadas e os caminhos (URI e comparação) como o Node os vê.
//!
//! Os testes com ponto de falha (renomear, `fsync`, destino que aparece no meio) ficam em
//! `src/backup/files/tests.rs`: os pontos de falha só existem no teste da própria biblioteca.

use crate::comum;

use chrono::TimeZone;
use comum::json_eq;
use comum::replay::{steps, transcript, SqlClock, TempDir};
use grao_data::backup::auto::{list_auto_backups, prune_auto_backups, run_auto_backup, AUTO_KEEP};
use grao_data::backup::export::export_backup;
use grao_data::backup::files::{free_path, open_read_only, read_only_uri, TEMP_PREFIX};
#[cfg(windows)]
use grao_data::backup::files::{is_inside, same_path, touches_live};
use grao_data::backup::inspect::inspect_backup;
use grao_data::backup::kept::{count_kept_copies, list_kept_copies};
use grao_data::clock::{FixedClock, LocalNow};
use grao_data::db::connection::{error_message, Db};
use grao_data::db::dump::{dump, load};
use grao_data::db::migrate::{migrate, migrations};
use grao_data::ipc::handlers::call_data;
use grao_data::shared::backup::{best_copy, CopyKind, InspectReason, InspectResult};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

fn files_dir() -> PathBuf {
    comum::conformance_dir().join("files")
}

fn now(s: &str) -> LocalNow {
    LocalNow::parse(s).expect("hora local")
}

/// Os nomes de uma pasta, em ordem.
fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .map(|r| {
            r.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

/// Cada arquivo da pasta com os bytes.
fn snapshot(dir: &Path) -> Vec<(String, Vec<u8>)> {
    names(dir)
        .into_iter()
        .map(|n| {
            let bytes = fs::read(dir.join(&n)).unwrap_or_default();
            (n, bytes)
        })
        .collect()
}

/// O retrato final de um roteiro (o último `dump`).
fn final_dump(name: &str) -> Value {
    steps(&transcript(name))
        .iter()
        .rev()
        .find(|s| s["op"] == "dump")
        .expect("roteiro sem dump")["tables"]
        .clone()
}

/// Banco em arquivo (WAL, como o do app), migrado, com o relógio do SQLite dos testes.
fn file_db(path: &Path) -> (Db, SqlClock) {
    let db = Db::open(path).expect("abrir");
    let clock = SqlClock::new();
    clock.install(db.conn()).expect("current_timestamp");
    migrate(&db, migrations()).expect("migrar");
    (db, clock)
}

/// Banco em arquivo com o estado final de `rico-v2` (3 contas, 35 lançamentos).
fn rich_db(path: &Path) -> Db {
    let (db, _) = file_db(path);
    load(&db, &final_dump("rico-v2")).expect("load");
    db
}

/// Banco do Grão vazio (migrado), fechado.
fn empty_grao_file(path: &Path) {
    let (db, _) = file_db(path);
    db.close().unwrap();
}

/// Refaz um roteiro de dados pelos canais de verdade num banco em arquivo (o replay de `transcripts.rs`,
/// sem as comparações: elas são daquele teste).
fn replay_into(db: &Db, sql_clock: &SqlClock, name: &str) {
    let clock = FixedClock::at("2026-12-08T12:00:00").unwrap();
    for s in steps(&transcript(name)) {
        match s["op"].as_str().unwrap() {
            "load" => load(db, &s["tables"]).unwrap(),
            "sql" => sql_clock
                .during(s["now"].as_str().unwrap(), || {
                    db.exec(s["sql"].as_str().unwrap())
                })
                .unwrap(),
            "call" => {
                let at = s["now"].as_str().unwrap();
                clock.set(at).unwrap();
                let none = Vec::new();
                let args = s["args"].as_array().unwrap_or(&none);
                let _ = sql_clock.during(at, || {
                    call_data(Some(db), &clock, s["channel"].as_str().unwrap(), args)
                });
            }
            _ => {}
        }
    }
}

// --- Conferência (inspect) ----------------------------------------------------------------------------------

fn manifest() -> Vec<Value> {
    comum::conformance_json("files/manifest.json")
        .as_array()
        .expect("manifesto")
        .clone()
}

/// Copia a entrada (o arquivo e os anexos, com os mesmos nomes) para uma pasta nova e devolve o caminho do arquivo.
fn copy_entry(dir: &TempDir, e: &Value) -> PathBuf {
    let file = e["file"].as_str().unwrap();
    let mut all = vec![file.to_string()];
    all.extend(
        e["sidecars"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap().to_string()),
    );
    for f in &all {
        let name = Path::new(f).file_name().unwrap();
        fs::copy(files_dir().join(f), dir.path().join(name)).unwrap();
    }
    let main = dir.path().join(Path::new(file).file_name().unwrap());
    comum::replay::restamp_future(&main);
    main
}

#[test]
fn inspecionar_cada_arquivo_da_o_mesmo_resultado_do_ts() {
    let entries = manifest();
    let mut divergences = Vec::new();
    for e in &entries {
        let dir = TempDir::new("t11-inspect");
        let path = copy_entry(&dir, e);
        let got = serde_json::to_value(inspect_backup(&path)).unwrap();
        if !json_eq(&got, &e["inspect"]) {
            divergences.push(format!(
                "{}: esperado {} obtido {got}",
                e["file"], e["inspect"]
            ));
        }
    }
    eprintln!(
        "manifesto: {} arquivos conferidos, {} divergências",
        entries.len(),
        divergences.len()
    );
    assert!(divergences.is_empty(), "{}", divergences.join("\n"));
    assert_eq!(entries.len(), 149);
}

#[test]
fn inspecionar_nao_cria_wal_nem_muda_os_bytes() {
    let mut with_wal = 0;
    for e in &manifest() {
        let dir = TempDir::new("t11-bytes");
        let path = copy_entry(&dir, e);
        with_wal += usize::from(!e["sidecars"].as_array().unwrap().is_empty());
        let before = snapshot(dir.path());
        inspect_backup(&path);
        assert_eq!(snapshot(dir.path()), before, "{}", e["file"]);
    }
    assert!(with_wal >= 2, "{with_wal}");
    // Um arquivo em modo WAL (como o banco vivo) não ganha arquivos ao lado; o `.grao` exportado também não.
    let dir = TempDir::new("t11-bytes-wal");
    let live = dir.path().join("vivo").join("grao.db");
    fs::create_dir_all(live.parent().unwrap()).unwrap();
    let db = rich_db(&live);
    let out = dir.path().join("fora");
    fs::create_dir_all(&out).unwrap();
    export_backup(&db, &out.join("a.grao"), &now("2026-12-08T10:00:00")).unwrap();
    db.close().unwrap();
    let wal = out.join("wal.grao");
    empty_grao_file(&wal);
    assert_eq!(
        fs::read(&wal).unwrap()[18..20],
        [2, 2],
        "o arquivo está em modo WAL"
    );
    let before = snapshot(&out);
    for f in ["a.grao", "wal.grao"] {
        assert!(
            matches!(inspect_backup(&out.join(f)), InspectResult::Ok(_)),
            "{f}"
        );
    }
    assert_eq!(snapshot(&out), before);
}

#[test]
fn inspecionar_recusa_como_no_ts() {
    let dir = TempDir::new("t11-recusa");
    let p = dir.path();
    fs::write(
        p.join("texto.grao"),
        "isto é só um texto qualquer, não um banco de dados ".repeat(20),
    )
    .unwrap();
    assert_eq!(
        inspect_backup(&p.join("texto.grao")),
        InspectResult::Refused(InspectReason::Ilegivel)
    );
    assert_eq!(
        inspect_backup(&p.join("nada.grao")),
        InspectResult::Refused(InspectReason::Ilegivel)
    );
    assert_eq!(
        inspect_backup(p),
        InspectResult::Refused(InspectReason::Ilegivel),
        "pasta"
    );
    // Cabeçalho do SQLite com menos de 100 bytes.
    fs::write(p.join("curto.grao"), b"SQLite format 3\0abc").unwrap();
    assert_eq!(
        inspect_backup(&p.join("curto.grao")),
        InspectResult::Refused(InspectReason::Ilegivel)
    );
    // Cópia crua de um banco aberto: -wal com bytes ao lado; vazio, nada pendente.
    let db = rich_db(&p.join("grao.db"));
    export_backup(&db, &p.join("copiado.db"), &now("2026-12-08T10:00:00")).unwrap();
    fs::write(p.join("copiado.db-wal"), vec![1u8; 4096]).unwrap();
    assert_eq!(
        inspect_backup(&p.join("copiado.db")),
        InspectResult::Refused(InspectReason::Incompleto)
    );
    fs::write(p.join("copiado.db-wal"), b"").unwrap();
    assert!(matches!(
        inspect_backup(&p.join("copiado.db")),
        InspectResult::Ok(_)
    ));
    // Linha que só quebra uma CHECK: o arquivo está inteiro (a importação é que recusa, dizendo a tabela). Numa
    // conexão só de leitura o `integrity_check` nem confere as CHECKs (no Node também: dá "ok").
    let rule = p.join("regra.grao");
    export_backup(&db, &rule, &now("2026-12-08T10:00:00")).unwrap();
    {
        let c = rusqlite::Connection::open(&rule).unwrap();
        c.execute_batch(
            "PRAGMA ignore_check_constraints = ON; UPDATE accounts SET type = 'cofre' WHERE id = 1; PRAGMA ignore_check_constraints = OFF;",
        )
        .unwrap();
        let first: String = c
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(first, "CHECK constraint failed in accounts");
    }
    assert!(matches!(inspect_backup(&rule), InspectResult::Ok(_)));
    // Páginas estragadas no meio, cabeçalho intacto.
    for i in 0..300 {
        db.run(
            "INSERT INTO accounts (name, type) VALUES (?, ?)",
            [format!("conta {i} ").repeat(30), "corrente".to_string()],
        )
        .unwrap();
    }
    let bad = p.join("estragado.grao");
    export_backup(&db, &bad, &now("2026-12-08T10:00:00")).unwrap();
    let mut bytes = fs::read(&bad).unwrap();
    for b in &mut bytes[4096 * 3..4096 * 6] {
        *b = 0x41;
    }
    fs::write(&bad, bytes).unwrap();
    assert_eq!(
        inspect_backup(&bad),
        InspectResult::Refused(InspectReason::Corrompido)
    );
}

// --- Exportação ---------------------------------------------------------------------------------------------

#[test]
fn exportar_gera_um_arquivo_so_fora_do_wal_e_falha_se_o_destino_existe() {
    let dir = TempDir::new("t11-export");
    let db = rich_db(&dir.path().join("grao.db"));
    let out = dir.path().join("saida");
    fs::create_dir(&out).unwrap();
    let file = out.join("grao-backup-2026-12-07.grao");
    export_backup(&db, &file, &now("2026-12-07T14:30:05")).unwrap();
    assert_eq!(names(&out), ["grao-backup-2026-12-07.grao"]);
    let header = fs::read(&file).unwrap();
    assert_eq!(header[18..20], [1, 1], "fora do modo WAL");
    let info = match inspect_backup(&file) {
        InspectResult::Ok(i) => i,
        r => panic!("{r:?}"),
    };
    assert_eq!(
        (info.schema_version, info.transactions, info.accounts),
        (i64::from(grao_data::db::migrate::SCHEMA_VERSION), 35, 3)
    );

    // O destino já existe: não mexe nele e não deixa temporário.
    fs::write(out.join("ocupado.grao"), "ocupado").unwrap();
    let e = export_backup(&db, &out.join("ocupado.grao"), &now("2026-12-07T14:30:05")).unwrap_err();
    assert_eq!(e.to_string(), "O destino já existe: ocupado.grao");
    assert_eq!(
        fs::read_to_string(out.join("ocupado.grao")).unwrap(),
        "ocupado"
    );
    let e = export_backup(&db, &file, &now("2026-12-07T14:30:05")).unwrap_err();
    assert_eq!(
        e.to_string(),
        "O destino já existe: grao-backup-2026-12-07.grao"
    );
    assert_eq!(names(&out), ["grao-backup-2026-12-07.grao", "ocupado.grao"]);
    assert!(names(dir.path())
        .iter()
        .all(|n| !n.starts_with(TEMP_PREFIX)));

    // A pasta do destino que não existe: falha sem deixar nada.
    let e = export_backup(
        &db,
        &dir.path().join("nao").join("x.grao"),
        &now("2026-12-07T14:30:05"),
    );
    assert!(e.is_err());
    assert!(!dir.path().join("nao").exists());
}

#[test]
fn exportado_pelo_rust_tem_o_mesmo_retrato_do_roteiro() {
    let dir = TempDir::new("t11-retrato");
    let (db, sql_clock) = file_db(&dir.path().join("grao.db"));
    replay_into(&db, &sql_clock, "rico-v2");
    let expected = final_dump("rico-v2");
    assert!(
        json_eq(
            &comum::replay::as_v2(&dump(db.conn(), false).unwrap(), &expected),
            &expected
        ),
        "o replay chegou ao retrato final"
    );
    let file = dir.path().join("rico.grao");
    export_backup(&db, &file, &now("2026-12-08T12:00:00")).unwrap();
    db.close().unwrap();
    let c = open_read_only(&file).unwrap();
    comum::replay::assert_dump_eq(&dump(&c, false).unwrap(), &expected, "exportado");
    let integrity: String = c
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(integrity, "ok");
}

/// O backup que o Rust exporta continua igual ao congelado em `conformance/files/rust/rust-export-v2.grao` (o
/// `rico-v2` exportado pelo Rust em 2026-12-08, que o TypeScript importou com as mesmas linhas no commit
/// `8475eb0`, veja `conformance/README.md`): o mesmo retrato canônico e a mesma conferência (`inspect`). Se o que
/// o Rust exporta mudar, este teste falha: o arquivo congelado não é regravado por nenhum teste.
#[test]
fn exportado_pelo_rust_e_igual_ao_congelado() {
    let dir = TempDir::new("t11-congelado");
    // O congelado é lido de uma cópia: abrir o original poderia deixar arquivos ao lado dele.
    let frozen = dir.path().join("congelado.grao");
    fs::copy(
        files_dir().join("rust").join("rust-export-v2.grao"),
        &frozen,
    )
    .unwrap();
    let (db, sql_clock) = file_db(&dir.path().join("grao.db"));
    replay_into(&db, &sql_clock, "rico-v2");
    let mine = dir.path().join("exportado.grao");
    export_backup(&db, &mine, &now("2026-12-08T12:00:00")).unwrap();
    db.close().unwrap();
    let read = |file: &Path| {
        let c = open_read_only(file).unwrap();
        let d = dump(&c, false).unwrap();
        drop(c);
        (d, serde_json::to_value(inspect_backup(file)).unwrap())
    };
    let (frozen_dump, frozen_inspect) = read(&frozen);
    let (mine_dump, mut mine_inspect) = read(&mine);
    // O exportado agora sai na versão do esquema de hoje (3, com as tabelas novas vazias); o congelado é da v2. O
    // resto da conferência (lançamentos, contas, datas) tem de ser o mesmo.
    assert_eq!(
        mine_inspect["info"]["schemaVersion"],
        serde_json::json!(grao_data::db::migrate::SCHEMA_VERSION)
    );
    mine_inspect["info"]["schemaVersion"] = frozen_inspect["info"]["schemaVersion"].clone();
    comum::replay::assert_dump_eq(&frozen_dump, &final_dump("rico-v2"), "congelado");
    comum::replay::assert_dump_eq(&mine_dump, &frozen_dump, "exportado agora");
    assert!(
        matches!(inspect_backup(&frozen), InspectResult::Ok(_)),
        "{frozen_inspect}"
    );
    assert!(
        json_eq(&mine_inspect, &frozen_inspect),
        "{mine_inspect}
{frozen_inspect}"
    );
}

// --- Cópias automáticas -------------------------------------------------------------------------------------

fn day(d: u32, h: u32) -> LocalNow {
    now(&format!("2026-12-{d:02}T{h:02}:00:00"))
}

fn auto_name(d: u32) -> String {
    format!("auto-2026-12-{d:02}.db")
}

fn dates(list: &[grao_data::shared::backup::AutoBackup]) -> Vec<&str> {
    list.iter().map(|b| b.date.as_str()).collect()
}

#[test]
fn automatica_uma_por_dia_mantem_sete() {
    let dir = TempDir::new("t11-auto");
    let backups = dir.path().join("backups");
    fs::create_dir(&backups).unwrap();
    let db = rich_db(&dir.path().join("grao.db"));
    fs::write(backups.join("pre-importacao-20261201-100000.db"), "x").unwrap();
    fs::write(backups.join("pre-migracao-v1.db"), "x").unwrap();
    for d in 1..=9 {
        let made = run_auto_backup(&db, &backups, &day(d, 10)).unwrap();
        assert_eq!(made, Some(backups.join(auto_name(d))));
        // Nunca mais que AUTO_KEEP depois de cada cópia.
        assert_eq!(
            list_auto_backups(&backups, &day(d, 10).date).unwrap().len(),
            (d as usize).min(AUTO_KEEP)
        );
    }
    assert_eq!(
        run_auto_backup(&db, &backups, &day(9, 18)).unwrap(),
        None,
        "a de hoje já existe"
    );
    let list = list_auto_backups(&backups, "2026-12-09").unwrap();
    assert_eq!(
        dates(&list),
        [
            "2026-12-09",
            "2026-12-08",
            "2026-12-07",
            "2026-12-06",
            "2026-12-05",
            "2026-12-04",
            "2026-12-03"
        ]
    );
    // As de antes de importar e de migrar não entram na conta nem saem.
    let left = names(&backups);
    assert!(left.contains(&"pre-importacao-20261201-100000.db".to_string()));
    assert!(left.contains(&"pre-migracao-v1.db".to_string()));
    assert_eq!(left.len(), 9);
    // A cópia tem os dados e vem com o resumo.
    let info = match &list[0].check {
        InspectResult::Ok(i) => i.clone(),
        r => panic!("{r:?}"),
    };
    assert_eq!((info.transactions, info.accounts), (35, 3));
    assert_eq!(list[0].path, backups.join(auto_name(9)).to_string_lossy());
    assert_eq!(list[0].future, None);
    let c = open_read_only(&backups.join(auto_name(9))).unwrap();
    comum::replay::assert_dump_eq(
        &dump(&c, false).unwrap(),
        &dump(db.conn(), false).unwrap(),
        "cópia",
    );
}

#[test]
fn pasta_de_copias_que_falta_ou_que_e_arquivo() {
    let dir = TempDir::new("t11-pasta");
    let db = rich_db(&dir.path().join("grao.db"));
    let missing = dir.path().join("sem").join("pasta");
    assert!(list_auto_backups(&missing, "2026-12-07")
        .unwrap()
        .is_empty());
    assert_eq!(
        run_auto_backup(&db, &missing, &now("2026-12-07T14:30:05")).unwrap(),
        Some(missing.join("auto-2026-12-07.db"))
    );
    // Um arquivo no lugar da pasta: a lista e a cópia falham, como no TS (o `readdirSync`/`mkdirSync` lança).
    let file = dir.path().join("arquivo");
    fs::write(&file, "x").unwrap();
    assert!(list_auto_backups(&file, "2026-12-07").is_err());
    assert!(run_auto_backup(&db, &file, &now("2026-12-07T14:30:05")).is_err());
    assert!(list_kept_copies(dir.path(), &file, "2026-12-07").is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), "x");
}

#[test]
fn banco_sem_contas_nem_lancamentos_nao_gera_copia() {
    let dir = TempDir::new("t11-vazio");
    let backups = dir.path().join("backups");
    fs::create_dir(&backups).unwrap();
    let (db, _) = file_db(&dir.path().join("vazio.db"));
    assert_eq!(
        run_auto_backup(&db, &backups, &now("2026-12-07T14:30:05")).unwrap(),
        None
    );
    assert!(names(&backups).is_empty());
    // Só uma conta já basta.
    db.exec("INSERT INTO accounts (name, type) VALUES ('Conta', 'corrente')")
        .unwrap();
    assert!(run_auto_backup(&db, &backups, &now("2026-12-07T14:30:05"))
        .unwrap()
        .is_some());
}

#[test]
fn uma_semana_de_copias_vazias_nao_tira_a_ultima_boa() {
    let dir = TempDir::new("t11-semana");
    let backups = dir.path().join("backups");
    fs::create_dir(&backups).unwrap();
    let db = rich_db(&dir.path().join("grao.db"));
    run_auto_backup(&db, &backups, &day(1, 10)).unwrap();
    for d in 2..=9 {
        empty_grao_file(&backups.join(auto_name(d)));
    }
    prune_auto_backups(&backups, "2026-12-09").unwrap();
    let list = list_auto_backups(&backups, "2026-12-09").unwrap();
    assert!(dates(&list).contains(&"2026-12-01"));
    assert_eq!(list.len(), 8, "as 7 mais novas e a boa");
    assert!(
        !dates(&list).contains(&"2026-12-02"),
        "a vazia mais antiga sai"
    );

    // Cópias que não abrem aparecem como inutilizáveis e também não protegem a boa.
    let dir = TempDir::new("t11-estragadas");
    let backups = dir.path().join("backups");
    fs::create_dir(&backups).unwrap();
    run_auto_backup(&db, &backups, &day(1, 10)).unwrap();
    for d in 2..=9 {
        fs::write(backups.join(auto_name(d)), "estragada").unwrap();
    }
    prune_auto_backups(&backups, "2026-12-09").unwrap();
    let list = list_auto_backups(&backups, "2026-12-09").unwrap();
    assert_eq!(
        list[0].check,
        InspectResult::Refused(InspectReason::Ilegivel)
    );
    assert!(dates(&list).contains(&"2026-12-01"));
    assert_eq!(list.len(), 8);
}

#[test]
fn copia_com_data_no_futuro_vai_para_o_fim_e_nunca_sai() {
    let dir = TempDir::new("t11-futuro");
    let backups = dir.path().join("backups");
    fs::create_dir(&backups).unwrap();
    let db = rich_db(&dir.path().join("grao.db"));
    run_auto_backup(&db, &backups, &day(1, 10)).unwrap();
    fs::copy(
        backups.join(auto_name(1)),
        backups.join("auto-2030-01-01.db"),
    )
    .unwrap();
    for d in 2..=9 {
        run_auto_backup(&db, &backups, &day(d, 10)).unwrap();
    }
    let list = list_auto_backups(&backups, "2026-12-09").unwrap();
    assert_eq!(list[0].date, "2026-12-09");
    assert_eq!(
        best_copy(&list).map(|b| b.date.as_str()),
        Some("2026-12-09")
    );
    let last = list.last().unwrap();
    assert_eq!(
        (last.date.as_str(), last.future),
        ("2030-01-01", Some(true))
    );
    assert_eq!(list.iter().filter(|b| b.future.is_none()).count(), 7);
    assert_eq!(
        serde_json::to_value(last).unwrap()["future"],
        json!(true),
        "no JSON da ponte, `future: true`"
    );
    assert!(serde_json::to_value(&list[0])
        .unwrap()
        .get("future")
        .is_none());
}

// --- Cópias guardadas ---------------------------------------------------------------------------------------

/// Põe a hora de modificação do arquivo na hora local dada (o `utimesSync` do TS).
fn touch(path: &Path, y: i32, mo: u32, d: u32, h: u32, mi: u32) {
    let t = chrono::Local
        .with_ymd_and_hms(y, mo, d, h, mi, 0)
        .single()
        .unwrap();
    let f = fs::OpenOptions::new().write(true).open(path).unwrap();
    f.set_modified(t.into()).unwrap();
}

fn kinds_at(list: &[grao_data::shared::backup::KeptCopy]) -> Vec<(CopyKind, &str)> {
    list.iter().map(|c| (c.kind, c.at.as_str())).collect()
}

#[test]
fn lista_todas_as_copias_da_mais_nova_para_a_mais_antiga() {
    let dir = TempDir::new("t11-kept");
    let data = dir.path();
    let backups = data.join("backups");
    fs::create_dir(&backups).unwrap();
    let db = rich_db(&data.join("grao.db"));
    let at = now("2026-12-07T14:30:05");
    run_auto_backup(&db, &backups, &now("2026-12-06T08:00:00")).unwrap();
    touch(&backups.join("auto-2026-12-06.db"), 2026, 12, 6, 8, 5);
    export_backup(&db, &backups.join("pre-importacao-20261207-093000.db"), &at).unwrap();
    export_backup(&db, &data.join("anterior-20261207-101500.db"), &at).unwrap();
    export_backup(&db, &data.join("corrompido-20261205-120000.db"), &at).unwrap(); // guardado de lado, mas abre
    fs::write(
        data.join("corrompido-20261207-110000.db"),
        "isto não é um banco",
    )
    .unwrap(); // não abre: fica de fora
    export_backup(&db, &backups.join("pre-migracao-v1.db"), &at).unwrap();
    touch(&backups.join("pre-migracao-v1.db"), 2026, 12, 4, 7, 0);
    let list = list_kept_copies(data, &backups, "2026-12-07").unwrap();
    assert_eq!(
        kinds_at(&list),
        [
            (CopyKind::Anterior, "2026-12-07T10:15:00"),
            (CopyKind::PreImportacao, "2026-12-07T09:30:00"),
            (CopyKind::Auto, "2026-12-06T08:05:00"),
            (CopyKind::Anterior, "2026-12-05T12:00:00"),
            (CopyKind::PreMigracao, "2026-12-04T07:00:00"),
        ]
    );
    assert!(list
        .iter()
        .all(|c| matches!(c.backup.check, InspectResult::Ok(_))));
    assert_eq!(list[0].backup.date, "2026-12-07");
    assert_eq!(
        list[0].backup.path,
        data.join("anterior-20261207-101500.db").to_string_lossy()
    );

    // A hora da automática só vem do arquivo quando a data dele bate com a do nome.
    touch(&backups.join("auto-2026-12-06.db"), 2026, 12, 7, 9, 0);
    let list = list_kept_copies(data, &backups, "2026-12-07").unwrap();
    assert!(kinds_at(&list).contains(&(CopyKind::Auto, "2026-12-06T00:00:00")));

    // pre-migracao com o nome novo.
    let dir = TempDir::new("t11-kept-novo");
    let backups = dir.path().join("backups");
    fs::create_dir(&backups).unwrap();
    export_backup(
        &db,
        &backups.join("pre-migracao-v1-20261208-101010.db"),
        &at,
    )
    .unwrap();
    touch(
        &backups.join("pre-migracao-v1-20261208-101010.db"),
        2026,
        12,
        6,
        7,
        0,
    );
    let list = list_kept_copies(dir.path(), &backups, "2026-12-07").unwrap();
    assert_eq!(
        kinds_at(&list),
        [(CopyKind::PreMigracao, "2026-12-06T07:00:00")]
    );
    assert_eq!(count_kept_copies(dir.path(), &backups), 1);
}

#[test]
fn copias_de_qualquer_tipo_com_data_no_futuro_vao_para_o_fim() {
    let dir = TempDir::new("t11-kept-futuro");
    let data = dir.path();
    let backups = data.join("backups");
    fs::create_dir(&backups).unwrap();
    let db = rich_db(&data.join("grao.db"));
    let at = now("2026-12-07T14:30:05");
    run_auto_backup(&db, &backups, &now("2026-12-06T08:00:00")).unwrap();
    export_backup(&db, &backups.join("pre-importacao-20300101-120000.db"), &at).unwrap();
    export_backup(&db, &data.join("anterior-20291231-235959.db"), &at).unwrap();
    export_backup(&db, &backups.join("pre-migracao-v1.db"), &at).unwrap();
    touch(&backups.join("pre-migracao-v1.db"), 2031, 1, 1, 0, 0);
    let list = list_kept_copies(data, &backups, "2026-12-07").unwrap();
    assert_eq!(
        (
            list[0].kind,
            list[0].backup.date.as_str(),
            list[0].backup.future
        ),
        (CopyKind::Auto, "2026-12-06", None)
    );
    let rest: Vec<(CopyKind, Option<bool>)> = list[1..]
        .iter()
        .map(|c| (c.kind, c.backup.future))
        .collect();
    assert_eq!(
        rest,
        [
            (CopyKind::PreMigracao, Some(true)),
            (CopyKind::PreImportacao, Some(true)),
            (CopyKind::Anterior, Some(true)),
        ]
    );
    assert_eq!(best_copy(&list).map(|c| c.kind), Some(CopyKind::Auto));

    // A "mais recente" sugerida é a mais nova com dados: uma automática vazia fica na lista, mas não é sugerida.
    empty_grao_file(&backups.join("auto-2026-12-07.db"));
    export_backup(&db, &backups.join("pre-importacao-20261206-120000.db"), &at).unwrap();
    let list = list_kept_copies(data, &backups, "2026-12-07").unwrap();
    assert_eq!(list[0].backup.date, "2026-12-07");
    assert_eq!(
        best_copy(&list).map(|c| (c.kind, c.at.as_str())),
        Some((CopyKind::PreImportacao, "2026-12-06T12:00:00"))
    );
}

#[test]
fn contar_as_outras_copias_so_olha_os_nomes() {
    let dir = TempDir::new("t11-contar");
    let data = dir.path();
    let backups = data.join("backups");
    fs::create_dir(&backups).unwrap();
    let db = rich_db(&data.join("grao.db"));
    let at = now("2026-12-07T14:30:05");
    run_auto_backup(&db, &backups, &now("2026-12-06T08:00:00")).unwrap();
    export_backup(&db, &backups.join("pre-importacao-20261207-093000.db"), &at).unwrap();
    export_backup(&db, &backups.join("pre-migracao-v1.db"), &at).unwrap();
    export_backup(&db, &data.join("anterior-20261207-101500.db"), &at).unwrap();
    fs::write(
        data.join("corrompido-20261207-110000.db"),
        "isto não é um banco",
    )
    .unwrap();
    fs::write(
        data.join("anterior-20261207-101500.db-wal"),
        "anexo não conta",
    )
    .unwrap();
    // pre-migracao só conta na pasta de cópias.
    fs::write(data.join("pre-migracao-v2.db"), "fora da pasta de cópias").unwrap();
    assert_eq!(count_kept_copies(data, &backups), 4);
    assert_eq!(
        count_kept_copies(&data.join("nao-existe"), &data.join("nem-esta")),
        0
    );
}

#[test]
fn nome_livre_considera_os_anexos() {
    let dir = TempDir::new("t11-livre");
    let d = dir.path();
    let base = "anterior-20261207-143005";
    assert_eq!(free_path(d, base), d.join(format!("{base}.db")));
    fs::write(d.join(format!("{base}.db-wal")), "guardado").unwrap();
    assert_eq!(free_path(d, base), d.join(format!("{base}-2.db")));
    fs::write(d.join(format!("{base}-2.db-journal")), "outro").unwrap();
    assert_eq!(free_path(d, base), d.join(format!("{base}-3.db")));
    fs::write(d.join(format!("{base}-3.db-shm")), "outro").unwrap();
    fs::write(d.join(format!("{base}-4.db")), "outro").unwrap();
    assert_eq!(free_path(d, base), d.join(format!("{base}-5.db")));
}

// --- Caminhos ------------------------------------------------------------------------------------------------

#[test]
fn caminho_com_acentos_espacos_e_emoji_abre_so_para_leitura() {
    let dir = TempDir::new("t11-acentos");
    let db = rich_db(&dir.path().join("grao.db"));
    let odd = dir.path().join("Meus backups ç ã 😀 #1 %20 [x] ~");
    fs::create_dir(&odd).unwrap();
    let file = odd.join("grão é 😀 #1 100%.grao");
    export_backup(&db, &file, &now("2026-12-08T10:00:00")).unwrap();
    let uri = read_only_uri(&file).unwrap();
    assert!(
        uri.ends_with("/gr%C3%A3o%20%C3%A9%20%F0%9F%98%80%20%231%20100%25.grao?immutable=1"),
        "{uri}"
    );
    assert!(
        uri.contains(
            "/Meus%20backups%20%C3%A7%20%C3%A3%20%F0%9F%98%80%20%231%20%2520%20%5Bx%5D%20%7E/"
        ),
        "{uri}"
    );
    assert!(matches!(inspect_backup(&file), InspectResult::Ok(_)));
    let before = snapshot(&odd);
    let c = open_read_only(&file).unwrap();
    let n: i64 = c
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 35);
    // Só leitura de verdade: nenhuma escrita passa, e nada aparece ao lado.
    let e = c.execute("CREATE TABLE x (a)", []).unwrap_err();
    assert_eq!(error_message(&e), "attempt to write a readonly database");
    assert!(c.is_readonly(rusqlite::MAIN_DB).unwrap());
    drop(c);
    assert_eq!(snapshot(&odd), before);
}

#[test]
fn conexao_de_leitura_tem_as_opcoes_do_node() {
    let dir = TempDir::new("t11-opcoes");
    let db = rich_db(&dir.path().join("grao.db"));
    let file = dir.path().join("a.grao");
    export_backup(&db, &file, &now("2026-12-08T10:00:00")).unwrap();
    let c = open_read_only(&file).unwrap();
    let pragma = |p: &str| -> i64 {
        c.query_row(&format!("PRAGMA {p}"), [], |r| r.get(0))
            .unwrap()
    };
    // Como `new DatabaseSync(url, { readOnly: true })` no Node 24: chaves estrangeiras ligadas, espera zero e o
    // `trusted_schema` ligado (o padrão do SQLite, que o Node não muda).
    assert_eq!(pragma("foreign_keys"), 1);
    assert_eq!(pragma("busy_timeout"), 0);
    assert_eq!(pragma("trusted_schema"), 1);
    // Aspas duplas são só nomes (o "DQS" desligado), como no Node.
    let e = c.prepare("SELECT \"nao_existe\"").unwrap_err();
    assert_eq!(
        error_message(&e),
        "no such column: \"nao_existe\" - should this be a string literal in single-quotes?"
    );
}

#[test]
fn caminho_de_rede_vira_uri_com_quatro_barras() {
    assert_eq!(
        read_only_uri(Path::new(r"\\servidor\pasta\a b.grao")).as_deref(),
        Some("file:////servidor/pasta/a%20b.grao?immutable=1")
    );
    assert_eq!(
        read_only_uri(Path::new(r"\\servidor\pasta\Meus backups\grao #1.grao")).as_deref(),
        Some("file:////servidor/pasta/Meus%20backups/grao%20%231.grao?immutable=1")
    );
    assert_eq!(
        read_only_uri(Path::new("//servidor/pasta/b.grao")).as_deref(),
        Some("file:////servidor/pasta/b.grao?immutable=1")
    );
}

/// `readOnlyUrl(path).href` do Node 24 (gravado de `files.ts` num rascunho fora do repositório) para caminhos que
/// não dependem do diretório atual, e os que dependem com o diretório atual do teste.
#[cfg(windows)]
#[test]
fn uri_igual_a_do_node() {
    let cases: &[(&str, Option<&str>)] = &[
        (
            r"C:\Users\Ana Maria\Backups\grão #1 100%.grao",
            Some("file:///C:/Users/Ana%20Maria/Backups/gr%C3%A3o%20%231%20100%25.grao"),
        ),
        (r"C:\a\b?c.grao", Some("file:///C:/a/b%3Fc.grao")),
        ("C:/a//b/./c/../d.grao", Some("file:///C:/a/b/d.grao")),
        (r"c:\x\y.grao", Some("file:///c:/x/y.grao")),
        (
            r"C:\x\emoji 😀 ç.grao",
            Some("file:///C:/x/emoji%20%F0%9F%98%80%20%C3%A7.grao"),
        ),
        (
            r#"C:\x\q"<>^|{}`'!();,=&$~@[].grao"#,
            Some("file:///C:/x/q%22%3C%3E%5E%7C%7B%7D%60'!();,=&$%7E@%5B%5D.grao"),
        ),
        (
            "C:\\x\\tab\there.grao",
            Some("file:///C:/x/tab%09here.grao"),
        ),
        (r"C:\x\dir\ ", Some("file:///C:/x/dir/%20")),
        (r"C:\x\dir\.", Some("file:///C:/x/dir")),
        (r"C:\x\name. ", Some("file:///C:/x/name.%20")),
        (r"C:\x\dir\\", Some("file:///C:/x/dir")),
        (
            r"\\servidor\pasta\Meus backups\grao #1.grao",
            Some("file:////servidor/pasta/Meus%20backups/grao%20%231.grao"),
        ),
        (
            "//servidor/pasta/b.grao",
            Some("file:////servidor/pasta/b.grao"),
        ),
        (
            r"\\servidor\\pasta\\a b%.grao",
            Some("file:////servidor/pasta/a%20b%25.grao"),
        ),
        (
            r"\\servidor\pasta\..\x.grao",
            Some("file:////servidor/x.grao"),
        ),
        (
            r"\\servidor\pasta\.\x.grao",
            Some("file:////servidor/pasta/x.grao"),
        ),
        (r"\\servidor\pasta\x\..", Some("file:////servidor/pasta/")),
        (r"\\servidor\pasta\x\.", Some("file:////servidor/pasta/x/")),
        (r"\\servidor\..\..\x", Some("file:///x")),
        (
            r"\\servidor\pasta\ç ✓.grao",
            Some("file:////servidor/pasta/%C3%A7%20%E2%9C%93.grao"),
        ),
        (
            r"\\servidor\C:\x.grao",
            Some("file:////servidor/C%3A/x.grao"),
        ),
        (r"\\servidor", Some("file:////servidor")),
        (r"\\servidor\", Some("file:////servidor")),
        (r"\\?\C:\x\y.grao", Some("file:///C:/x/y.grao")),
        (r"\\?\c:\x\..\y.grao", Some("file:///c:/y.grao")),
        (r"\\?\C:\x\y.grao\", Some("file:///C:/x/y.grao")),
        (r"\\?\C:\a b\#.grao", Some("file:///C:/a%20b/%23.grao")),
        (
            r"\\?\Volume{abc}\x.grao",
            Some("file:///Volume%7Babc%7D/x.grao"),
        ),
        (r"\\?\x", Some("file:///x")),
        (r"\\?\UNC", Some("file:///UNC")),
        (
            r"\\?\UNC\servidor\pasta\y.grao",
            Some("file://servidor/pasta/y.grao"),
        ),
        (
            r"\\?\UNC\SERVIDOR\p\y.grao",
            Some("file://servidor/p/y.grao"),
        ),
        (r"\\?\UNC\localhost\p\y.grao", Some("file:///p/y.grao")),
        (
            r"\\?\UNC\127.0.0.1\p\y.grao",
            Some("file://127.0.0.1/p/y.grao"),
        ),
        (r"\\?\UNC\[::1]\p\y.grao", Some("file://[::1]/p/y.grao")),
        (r"\\?\UNC\s#v\p\y.grao", Some("file://s/p/y.grao")),
        (r"\\?\UNC\servidor", None),
        (r"\\?\UNC\servidor\", None),
        (r"\\?\UNC\ser ver\p\y.grao", None),
        (r"\\?\UNC\s%rv\p\y.grao", None),
        (r"\\.\C:\x\y.grao", Some("file://./C:/x/y.grao")),
        (r"\\.\pipe\x", Some("file://./pipe/x")),
        (
            "C:\\x\\a\u{7f}b\u{1}.grao",
            Some("file:///C:/x/a%7Fb%01.grao"),
        ),
        (r"C:\x\%41%2e.grao", Some("file:///C:/x/%2541%252e.grao")),
    ];
    let mut wrong = Vec::new();
    for (input, href) in cases {
        let want = href.map(|h| format!("{h}?immutable=1"));
        let got = read_only_uri(Path::new(input));
        if got != want {
            wrong.push(format!("{input:?}: esperado {want:?} obtido {got:?}"));
        }
    }
    // Os que dependem do diretório atual (e da unidade dele).
    let cwd = std::env::current_dir()
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    assert!(
        cwd.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b":/-_.".contains(&c)),
        "{cwd}"
    );
    let drive = &cwd[..2];
    // Só a letra da unidade: a do diretório atual vira o diretório atual; outra unidade (sem um diretório guardado
    // para ela em `=X:`), a raiz dela. Gravado como `D:` → `file:///D:/` numa máquina com o diretório atual em C:;
    // nos executores Windows do GitHub o repositório fica em D:.
    let other = if drive.eq_ignore_ascii_case("D:") {
        "E:"
    } else {
        "D:"
    };
    assert!(std::env::var_os(format!("={other}")).is_none());
    for (input, href) in [
        (drive.to_string(), format!("file:///{cwd}")),
        (other.to_string(), format!("file:///{other}/")),
        (
            r"relativo\a.grao".to_string(),
            format!("file:///{cwd}/relativo/a.grao"),
        ),
        (
            r"\sem-drive\a.grao".to_string(),
            format!("file:///{drive}/sem-drive/a.grao"),
        ),
        (
            r"\\\servidor\pasta\y.grao".to_string(),
            format!("file:///{drive}/servidor/pasta/y.grao"),
        ),
        (r"\\?".to_string(), format!("file:///{drive}/%3F")),
        (r"\\.".to_string(), format!("file:///{drive}/")),
    ] {
        let want = Some(format!("{href}?immutable=1"));
        let got = read_only_uri(Path::new(&input));
        if got != want {
            wrong.push(format!("{input:?}: esperado {want:?} obtido {got:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// `samePath`, `touchesLive` e `isInside` do TS em arquivos de verdade (gravado de `files.ts` num rascunho fora do
/// repositório, com a mesma montagem de pasta).
#[cfg(windows)]
#[test]
fn caminhos_comparados_como_no_node() {
    let dir = TempDir::new("t11-same");
    let t = dir.path().to_string_lossy().into_owned();
    fs::create_dir(dir.path().join("backups")).unwrap();
    fs::create_dir(dir.path().join("..y")).unwrap();
    fs::write(dir.path().join("grao.db"), "x").unwrap();
    fs::write(dir.path().join("Ação 😀.db"), "x").unwrap();
    let p = |s: &str| PathBuf::from(format!("{t}\\{s}"));
    let raw = |s: String| PathBuf::from(s);
    let same: Vec<(PathBuf, PathBuf, bool)> = vec![
        (p("grao.db"), p("GRAO.DB"), true),
        (p(".\\grao.db"), p("grao.db"), true),
        (p("backups\\..\\grao.db"), p("grao.db"), true),
        (
            raw(format!("{t}\\grao.db").replace('\\', "/")),
            p("grao.db"),
            true,
        ),
        (raw(format!("\\\\?\\{t}\\grao.db")), p("grao.db"), true),
        (p("nao-existe.db"), p("NAO-EXISTE.DB"), true),
        (p("sem\\pasta\\x.db"), p("SEM\\pasta\\x.db"), true),
        (p("grao.db\\"), p("grao.db"), true),
        (p("Ação 😀.db"), p("AÇÃO 😀.DB"), true),
        (p("grao.db"), p("grao.db2"), false),
        (raw(t.clone()), raw(format!("{t}\\")), true),
    ];
    for (a, b, want) in &same {
        assert_eq!(same_path(a, b), *want, "same_path({a:?}, {b:?})");
    }
    let live = p("grao.db");
    for (a, want) in [
        (p("GRAO.DB-WAL"), true),
        (p("grao.db-shm"), true),
        (p("grao.db-journal"), true),
        (p("grao.db.bak"), false),
        (p("backups\\..\\Grao.db"), true),
    ] {
        assert_eq!(touches_live(&a, &live), want, "touches_live({a:?})");
    }
    for (a, b, want) in [
        (p("backups\\x.grao"), raw(t.clone()), true),
        (raw(t.clone()), raw(t.clone()), true),
        (p("..\\outro.grao"), raw(t.clone()), false),
        (raw(format!("{t}-irmao\\x.grao")), raw(t.clone()), false),
        (p("..y\\x.grao"), raw(t.clone()), false),
        (raw("D:\\x.grao".into()), raw(t.clone()), false),
        (p("BACKUPS\\x.grao"), p("backups"), true),
        (p("backups"), p("backups\\x"), false),
        (
            raw(format!("\\\\?\\{t}\\backups\\x.grao")),
            raw(t.clone()),
            true,
        ),
        (
            raw(format!("{}\\x.grao", t.to_uppercase())),
            raw(t.clone()),
            true,
        ),
    ] {
        assert_eq!(is_inside(&a, &b), want, "is_inside({a:?}, {b:?})");
    }
    // Nome curto 8.3: o caminho real é o longo (o `realpathSync.native` do TS também resolve).
    if Path::new(r"C:\PROGRA~1").exists() {
        assert!(same_path(
            Path::new(r"C:\PROGRA~1"),
            Path::new(r"C:\Program Files")
        ));
        assert!(same_path(
            Path::new(r"C:\PROGRA~1\nao-existe.grao"),
            Path::new(r"C:\Program Files\NAO-EXISTE.grao")
        ));
    }
}

// --- Importação ---------------------------------------------------------------------------------

/// A hora da importação do manifesto (README, "Replay do manifesto").
const IMPORT_NOW: &str = "2031-07-19T21:43:17";

/// O desfecho de uma importação como o `failure()` de `ipc.ts` montaria (o manifesto grava assim).
fn import_outcome(r: &Result<PathBuf, grao_data::repo::AppError>, dump_rel: &Value) -> Value {
    match r {
        Ok(_) => json!({ "ok": true, "dump": dump_rel.clone() }),
        Err(e) => {
            grao_data::ipc::envelope::failure(e, grao_data::ipc::backup_handlers::REPLACE_UNKNOWN)
        }
    }
}

/// Uma pasta de dados nova, com `grao.db` vazio e migrado (os dados atuais) e sem `backups`.
fn fresh_box(tag: &str) -> (TempDir, PathBuf) {
    let dir = TempDir::new(tag);
    let live = dir.path().join("grao.db");
    let db = Db::open(&live).unwrap();
    migrate(&db, migrations()).unwrap();
    db.close().unwrap();
    (dir, live)
}

/// O retrato do banco num arquivo (fechado depois).
fn dump_file(path: &Path) -> Value {
    let db = Db::open(path).unwrap();
    let d = dump(db.conn(), false).unwrap();
    db.close().unwrap();
    d
}

/// Importa uma entrada do manifesto numa pasta nova e devolve as divergências (vazia: igual ao TS).
fn replay_import(e: &Value) -> Vec<String> {
    use grao_data::backup::import::import_backup;
    let file = e["file"].as_str().unwrap();
    let mut problems = Vec::new();
    let src = TempDir::new("t12-origem");
    let target = copy_entry(&src, e);
    let (dir, live) = fresh_box("t12-manifesto");
    let backups = dir.path().join("backups");
    let before = fs::read(&live).unwrap();
    let r = comum::replay::thread_clock_during(IMPORT_NOW, || {
        import_backup(&live, &target, &backups, &now(IMPORT_NOW))
    });
    let got = import_outcome(&r, &e["import"]["dump"]);
    if !json_eq(&got, &e["import"]) {
        problems.push(format!("{file}: esperado {} obtido {got}", e["import"]));
        return problems;
    }
    let copies: Vec<String> = names(&backups)
        .into_iter()
        .filter(|n| n.starts_with("pre-importacao-"))
        .collect();
    match &r {
        Ok(safety) => {
            let expected = comum::conformance_json(&format!(
                "files/{}",
                e["import"]["dump"].as_str().unwrap()
            ));
            if let Some(d) = comum::replay::dump_difference(&dump_file(&live), &expected) {
                problems.push(format!("{file}: retrato: {d}"));
            }
            let db = Db::open(&live).unwrap();
            let shape = grao_data::db::schema::schema_problem(db.conn()).unwrap();
            db.close().unwrap();
            if shape.is_some() {
                problems.push(format!("{file}: o esquema não é o do app: {shape:?}"));
            }
            if copies != [safety.file_name().unwrap().to_string_lossy()] {
                problems.push(format!("{file}: cópias {copies:?}"));
            }
        }
        Err(_) => {
            // Recusado: o banco vivo com os mesmos bytes; sem cópia nova quando a conferência já recusa.
            if fs::read(&live).unwrap() != before {
                problems.push(format!("{file}: o banco vivo mudou"));
            }
            let refused_at_check = e["inspect"]["ok"] == false;
            let want = usize::from(!refused_at_check);
            if copies.len() != want {
                problems.push(format!(
                    "{file}: {} cópias de antes de importar",
                    copies.len()
                ));
            }
            if names(dir.path()).iter().any(|n| n.starts_with(TEMP_PREFIX)) {
                problems.push(format!("{file}: sobrou temporário"));
            }
        }
    }
    problems
}

/// A entrada do manifesto de um arquivo nomeado.
fn entry(file: &str) -> Value {
    manifest()
        .into_iter()
        .find(|e| e["file"] == file)
        .unwrap_or_else(|| panic!("{file} não está no manifesto"))
}

#[test]
fn arquivos_importam_ou_recusam_como_no_ts() {
    let entries = manifest();
    let mut divergences = Vec::new();
    let (mut ok, mut refused) = (0, 0);
    for e in &entries {
        divergences.extend(replay_import(e));
        if e["import"]["ok"] == true {
            ok += 1;
        } else {
            refused += 1;
        }
    }
    eprintln!(
        "arquivos: {} do manifesto ({ok} importam, {refused} recusados), {} divergências",
        entries.len(),
        divergences.len()
    );
    assert!(divergences.is_empty(), "{}", divergences.join("\n"));
    assert_eq!(entries.len(), 149);
}

#[test]
fn v1_e_v2_nomeados_importam() {
    for file in ["named/v1-com-etiquetas.grao", "named/v2-rico.grao"] {
        let e = entry(file);
        assert_eq!(e["import"]["ok"], true, "{file}");
        assert_eq!(replay_import(&e), Vec::<String>::new(), "{file}");
    }
}

#[test]
fn real_inteiro_passa_e_inteiro_gigante_recusa_como_no_ts() {
    let real = entry("named/real-inteiro.grao");
    assert_eq!(real["import"]["ok"], true);
    assert_eq!(replay_import(&real), Vec::<String>::new());
    let giant = entry("named/inteiro-gigante.grao");
    assert_eq!(giant["import"]["codes"], json!(["dados-ilegiveis"]));
    assert_eq!(replay_import(&giant), Vec::<String>::new());
    for file in [
        "named/inteiro-2a53.grao",
        "named/id-2a53.grao",
        "named/rowid-settings-2a53.grao",
        "named/rowid-transaction-tags-2a53.grao",
        "named/rowid-recurrence-amounts-2a53.grao",
        "named/limites-aceitos.grao",
        "named/inteiro-2a53-menos-1.grao",
    ] {
        assert_eq!(replay_import(&entry(file)), Vec::<String>::new(), "{file}");
    }
}

#[test]
fn texto_com_bytes_invalidos_entra_com_o_caractere_de_substituicao() {
    use grao_data::backup::import::import_backup;
    use rusqlite::types::ValueRef;
    let e = entry("named/texto-nao-utf8.grao");
    assert_eq!(replay_import(&e), Vec::<String>::new());
    // E no banco que entrou, todo texto é UTF-8 válido, com pelo menos um U+FFFD.
    let src = TempDir::new("t12-utf8");
    let target = copy_entry(&src, &e);
    let (dir, live) = fresh_box("t12-utf8-box");
    comum::replay::thread_clock_during(IMPORT_NOW, || {
        import_backup(
            &live,
            &target,
            &dir.path().join("backups"),
            &now(IMPORT_NOW),
        )
    })
    .unwrap();
    let db = Db::open(&live).unwrap();
    let mut replaced = 0;
    for table in [
        "accounts",
        "categories",
        "tags",
        "transactions",
        "recurrences",
        "cards",
        "settings",
    ] {
        let mut stmt = db
            .conn()
            .prepare(&format!("SELECT * FROM {table}"))
            .unwrap();
        let n = stmt.column_count();
        let mut rows = stmt.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            for i in 0..n {
                if let ValueRef::Text(t) = row.get_ref(i).unwrap() {
                    let s =
                        std::str::from_utf8(t).expect("texto que não é UTF-8 no banco importado");
                    replaced += s.matches('\u{FFFD}').count();
                }
            }
        }
    }
    drop(db);
    assert!(replaced > 0, "nenhum U+FFFD no banco importado");
}

#[test]
fn toda_coluna_de_toda_tabela_tem_tipo_declarado_e_nada_sobra() {
    use grao_data::backup::columns::COLUMN_SPEC;
    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    let mut tables: Vec<String> = db
        .conn()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    let mut declared: Vec<String> = COLUMN_SPEC.iter().map(|(t, _)| t.to_string()).collect();
    tables.sort();
    declared.sort();
    assert_eq!(tables, declared);
    for (table, spec) in COLUMN_SPEC {
        let mut cols: Vec<String> = db
            .conn()
            .prepare(&format!("PRAGMA table_xinfo({table})"))
            .unwrap()
            .query_map([], |r| {
                Ok((r.get::<_, String>("name")?, r.get::<_, i64>("hidden")?))
            })
            .unwrap()
            .map(|r| r.unwrap())
            .filter(|(_, hidden)| *hidden == 0)
            .map(|(n, _)| n)
            .collect();
        let mut names: Vec<String> = spec.iter().map(|(c, _)| c.to_string()).collect();
        cols.sort();
        names.sort();
        assert_eq!(cols, names, "{table}");
    }
}

#[test]
fn pasta_de_dados_do_0_2_abre_igual() {
    use grao_data::startup::{startup, Startup};
    let dir = TempDir::new("t12-datadir");
    let data = dir.path().join("grao");
    fs::create_dir_all(data.join("backups")).unwrap();
    for f in [
        "grao.db",
        "grao.db-wal",
        "grao.db-shm",
        "backups/auto-2026-12-07.db",
    ] {
        fs::copy(files_dir().join("datadir-0.2").join(f), data.join(f)).unwrap();
    }
    assert!(
        fs::metadata(data.join("grao.db-wal")).unwrap().len() > 0,
        "o -wal pendente faz parte do caso"
    );
    let s = comum::replay::thread_clock_during("2026-12-08T12:00:00", || {
        startup(&data, &now("2026-12-08T12:00:00"), false, migrations())
    });
    let Startup::Ok(db) = s else {
        panic!("não abriu: {s:?}");
    };
    let expected = comum::conformance_json("files/datadir-0.2.dump.json");
    comum::replay::assert_dump_eq(&dump(db.conn(), false).unwrap(), &expected, "datadir-0.2");
    db.close().unwrap();
    // A pasta do 0.2 está na v2: a passagem para a v3 guarda antes a cópia `pre-migracao-v2-…` (o 0.2 e o 0.3
    // não migravam nada aqui).
    let kept = names(&data.join("backups"));
    assert_eq!(
        kept.iter()
            .filter(|n| !n.starts_with("pre-migracao-v2-"))
            .collect::<Vec<_>>(),
        ["auto-2026-12-07.db", "auto-2026-12-08.db"]
    );
    assert_eq!(
        kept.iter()
            .filter(|n| n.starts_with("pre-migracao-v2-"))
            .count(),
        1
    );
    assert!(matches!(
        inspect_backup(&data.join("backups/auto-2026-12-08.db")),
        InspectResult::Ok(ref i) if i.transactions > 0
    ));
}

// --- Cada coluna fora do tipo, sem CHECK no arquivo ----------------------------------------

/// O texto de um `CREATE TABLE` sem as cláusulas `CHECK(...)` (de coluna e de tabela, com a vírgula de antes), sem
/// tocar em texto entre aspas nem em comentários `-- …`.
fn without_checks(sql: &str) -> String {
    let b: Vec<char> = sql.chars().collect();
    let mut out = String::new();
    // A última vírgula fora de texto e de comentário, e se depois dela só vieram espaços e comentários.
    let mut comma: Option<usize> = None;
    let mut clean = false;
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c == '\'' || c == '"' {
            clean = false;
            out.push(c);
            i += 1;
            while i < b.len() {
                out.push(b[i]);
                i += 1;
                if b[i - 1] == c {
                    break;
                }
            }
            continue;
        }
        if c == '-' && b.get(i + 1) == Some(&'-') {
            while i < b.len() && b[i] != '\n' {
                out.push(b[i]);
                i += 1;
            }
            continue;
        }
        let word: String = b[i..].iter().take(5).collect();
        let boundary = i == 0 || !(b[i - 1].is_alphanumeric() || b[i - 1] == '_');
        if boundary && word.eq_ignore_ascii_case("CHECK") {
            let mut j = i + 5;
            while j < b.len() && b[j].is_whitespace() {
                j += 1;
            }
            if b.get(j) == Some(&'(') {
                let mut depth = 0;
                while j < b.len() {
                    match b[j] {
                        '(' => depth += 1,
                        ')' => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        '\'' => {
                            j += 1;
                            while j < b.len() && b[j] != '\'' {
                                j += 1;
                            }
                        }
                        _ => {}
                    }
                    j += 1;
                }
                // Restrição de tabela: sai também a vírgula de antes.
                if let (true, Some(k)) = (clean, comma) {
                    out.remove(k);
                    comma = None;
                    clean = false;
                }
                i = j + 1;
                continue;
            }
        }
        if c == ',' {
            comma = Some(out.len());
            clean = true;
        } else if !c.is_whitespace() {
            clean = false;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// Um valor de sonda, escrito à mão (nunca derivado do `COLUMN_SPEC` que se está testando: afrouxar uma entrada do
/// spec não pode mudar a sonda).
#[derive(Clone, Copy, Debug)]
enum Probe {
    Text(&'static str),
    Int(i64),
    Real(f64),
    Blob,
    Null,
}

const MAX: i64 = 99_999_999_999;

/// As sondas das colunas que vieram depois da v2 em tabelas da v2 (os arquivos-base das sondas por arquivo são da
/// v2 e não têm a coluna): conferidas direto no tipo declarado, em `cada_sonda_e_recusada_pelo_tipo_declarado`.
const LATER_PROBES: &[(&str, &str, &[Probe])] = {
    use Probe::*;
    &[("accounts", "bank", &[Blob, Int(1), Real(1.5)])]
};

/// As sondas de cada coluna (menos as chaves `INTEGER PRIMARY KEY`, que não guardam outro tipo; ids além de 2^53 são
/// `named/id-2a53`). Onde o tipo tem faixa ou lista: uma de classe errada e uma logo fora da faixa ou da lista.
/// Todas recusam no TS (`importBackup` nos mesmos arquivos) com
/// `dados-ilegiveis` e a tabela da coluna.
const PROBES: &[(&str, &str, &[Probe])] = {
    use Probe::*;
    &[
        ("accounts", "name", &[Blob]),
        (
            "accounts",
            "type",
            &[Text("cofre"), Text("Corrente"), Int(1)],
        ),
        (
            "accounts",
            "initial_balance_cents",
            &[Int(MAX + 1), Int(-MAX - 1), Text("x"), Real(1.5)],
        ),
        ("accounts", "archived", &[Int(2), Int(-1), Text("x")]),
        ("categories", "name", &[Blob]),
        ("categories", "kind", &[Text("ganho"), Text("Despesa")]),
        ("categories", "parent_id", &[Text("x"), Real(1.5)]),
        ("categories", "art_key", &[Blob]),
        ("categories", "archived", &[Int(2), Text("x")]),
        ("tags", "name", &[Blob]),
        (
            "transaction_tags",
            "transaction_id",
            &[Text("x"), Real(1.5)],
        ),
        ("transaction_tags", "tag_id", &[Text("x"), Real(1.5)]),
        ("settings", "key", &[Blob, Null]),
        ("settings", "value", &[Blob]),
        ("cards", "name", &[Blob]),
        ("cards", "limit_cents", &[Int(-1), Int(MAX + 1), Text("x")]),
        ("cards", "closing_day", &[Int(0), Int(32), Text("x")]),
        ("cards", "due_day", &[Int(0), Int(32), Real(10.5)]),
        ("cards", "pay_account_id", &[Text("x"), Real(1.5)]),
        ("cards", "art_key", &[Blob]),
        ("cards", "archived", &[Int(2), Text("x")]),
        ("invoices", "card_id", &[Text("x"), Real(1.5)]),
        (
            "invoices",
            "close_month",
            &[Text("2026-13"), Text("2026-1"), Blob],
        ),
        ("invoices", "closing_date", &[Text("2026-02-30"), Blob]),
        ("invoices", "due_date", &[Text("2026-02-30"), Int(20270101)]),
        ("recurrences", "kind", &[Text("Despesa"), Text("x")]),
        ("recurrences", "account_id", &[Text("x"), Real(1.5)]),
        ("recurrences", "card_id", &[Text("x"), Real(1.5)]),
        ("recurrences", "dest_account_id", &[Text("x"), Real(1.5)]),
        ("recurrences", "category_id", &[Text("x"), Real(1.5)]),
        ("recurrences", "description", &[Blob]),
        ("recurrences", "notes", &[Blob]),
        ("recurrences", "unit", &[Text("Mes"), Text("mês")]),
        ("recurrences", "every", &[Text("x"), Real(1.5)]),
        ("recurrences", "start_date", &[Text("2026-02-30"), Blob]),
        ("recurrences", "end_date", &[Text("2026-02-30"), Blob]),
        ("recurrences", "auto", &[Int(2), Text("x")]),
        ("recurrences", "paused", &[Int(2), Int(-1)]),
        (
            "recurrences",
            "generated_through",
            &[Text("2026-02-30"), Blob],
        ),
        ("recurrences", "created_at", &[Blob]),
        (
            "recurrence_amounts",
            "recurrence_id",
            &[Text("x"), Real(1.5)],
        ),
        (
            "recurrence_amounts",
            "from_date",
            &[Text("2026-02-30"), Blob],
        ),
        (
            "recurrence_amounts",
            "amount_cents",
            &[Int(0), Int(MAX + 1), Text("x")],
        ),
        ("transactions", "kind", &[Text("Despesa"), Text("x")]),
        ("transactions", "status", &[Text("Pago"), Text("x")]),
        ("transactions", "date", &[Text("2026-02-30"), Blob]),
        (
            "transactions",
            "amount_cents",
            &[Int(0), Int(-1), Int(MAX + 1), Text("x")],
        ),
        ("transactions", "account_id", &[Text("x"), Real(1.5)]),
        ("transactions", "dest_account_id", &[Text("x"), Real(1.5)]),
        ("transactions", "category_id", &[Text("x"), Real(1.5)]),
        ("transactions", "description", &[Blob]),
        ("transactions", "notes", &[Blob]),
        ("transactions", "created_at", &[Blob]),
        ("transactions", "updated_at", &[Blob]),
        ("transactions", "card_id", &[Text("x"), Real(1.5)]),
        ("transactions", "dest_card_id", &[Text("x"), Real(1.5)]),
        ("transactions", "invoice_id", &[Text("x"), Real(1.5)]),
        ("transactions", "invoice_moved", &[Int(2), Text("x")]),
        ("transactions", "installment_group", &[Text("x"), Real(1.5)]),
        (
            "transactions",
            "installment_number",
            &[Text("x"), Real(1.5)],
        ),
        ("transactions", "installment_count", &[Text("x"), Real(1.5)]),
        ("transactions", "recurrence_id", &[Text("x"), Real(1.5)]),
        (
            "transactions",
            "recurrence_date",
            &[Text("2026-02-30"), Blob],
        ),
    ]
};

impl Probe {
    fn value(self) -> rusqlite::types::Value {
        use rusqlite::types::Value as V;
        match self {
            Probe::Text(s) => V::Text(s.to_string()),
            Probe::Int(i) => V::Integer(i),
            Probe::Real(f) => V::Real(f),
            Probe::Blob => V::Blob(vec![0xff, 0x00]),
            Probe::Null => V::Null,
        }
    }
}

/// `v2-rico` sem nenhum CHECK no esquema e com a sonda na primeira linha de `table.column`. A conferência da
/// estrutura compara nomes, tipos e NOT NULL, não o texto: o arquivo passa por ela e o valor chega a `bad_column`.
fn column_case(dir: &Path, table: &str, column: &str, i: usize, probe: Probe) -> PathBuf {
    let path = dir.join(format!("{table}.{column}.{i}.grao"));
    fs::copy(files_dir().join("named/v2-rico.grao"), &path).unwrap();
    {
        let c = rusqlite::Connection::open(&path).unwrap();
        let tables: Vec<(String, String)> = c
            .prepare(
                "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%CHECK%'",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        let v: i64 = c
            .query_row("PRAGMA schema_version", [], |r| r.get(0))
            .unwrap();
        c.execute_batch("PRAGMA writable_schema = ON").unwrap();
        for (name, sql) in &tables {
            c.execute(
                "UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = ?",
                [without_checks(sql), name.clone()],
            )
            .unwrap();
        }
        c.execute_batch(&format!(
            "PRAGMA schema_version = {}; PRAGMA writable_schema = OFF",
            v + 1
        ))
        .unwrap();
    }
    let c = rusqlite::Connection::open(&path).unwrap();
    let left: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE sql LIKE '%CHECK%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(left, 0, "sobrou CHECK");
    c.execute_batch("PRAGMA foreign_keys = OFF").unwrap();
    c.execute(
        &format!(
            "UPDATE {table} SET \"{column}\" = ? WHERE rowid = (SELECT MIN(rowid) FROM {table})"
        ),
        [probe.value()],
    )
    .unwrap_or_else(|e| panic!("{table}.{column} {probe:?}: {e}"));
    path
}

#[test]
fn as_sondas_cobrem_toda_coluna_menos_as_chaves_inteiras() {
    // Só os nomes (não os tipos) vêm do spec aqui.
    let mut want: Vec<(String, String)> = Vec::new();
    for (table, cols) in grao_data::backup::columns::COLUMN_SPEC {
        // As tabelas das migrações 3 e 6 não têm sondas por arquivo (os arquivos-base são da v2).
        if comum::replay::V3_TABLES.contains(table) || comum::replay::V6_TABLES.contains(table) {
            continue;
        }
        for (column, _) in *cols {
            let later = LATER_PROBES
                .iter()
                .any(|(t, c, _)| t == table && c == column);
            if !(*column == "id" && *table != "transaction_tags") && !later {
                want.push((table.to_string(), column.to_string()));
            }
        }
    }
    let mut got: Vec<(String, String)> = PROBES
        .iter()
        .map(|(t, c, _)| (t.to_string(), c.to_string()))
        .collect();
    want.sort();
    got.sort();
    assert_eq!(got, want);
    // E cada coluna de `LATER_PROBES` existe no spec.
    for (table, column, _) in LATER_PROBES {
        let spec = grao_data::backup::columns::COLUMN_SPEC
            .iter()
            .find(|(t, _)| t == table)
            .unwrap();
        assert!(spec.1.iter().any(|(c, _)| c == column), "{table}.{column}");
    }
}

/// Cada sonda, direto no tipo declarado: `bad_column` recusa (o `badColumn` do TS recusou as mesmas 123, com os
/// mesmos valores, conferido à parte). Isto prende cada entrada do `COLUMN_SPEC`: de ponta a ponta, onde o esquema
/// do app tem um CHECK, o INSERT no banco novo recusaria com a mesma frase mesmo com a entrada afrouxada.
#[test]
fn cada_sonda_e_recusada_pelo_tipo_declarado() {
    use grao_data::backup::columns::bad_column;
    use rusqlite::types::ValueRef;
    let mut accepted = Vec::new();
    for (table, column, probes) in PROBES.iter().chain(LATER_PROBES) {
        for p in *probes {
            let blob = [0xffu8, 0x00];
            let v = match p {
                Probe::Text(s) => ValueRef::Text(s.as_bytes()),
                Probe::Int(n) => ValueRef::Integer(*n),
                Probe::Real(f) => ValueRef::Real(*f),
                Probe::Blob => ValueRef::Blob(&blob),
                Probe::Null => ValueRef::Null,
            };
            if !bad_column(table, column, v).unwrap() {
                accepted.push(format!("{table}.{column} {p:?}"));
            }
        }
    }
    assert!(accepted.is_empty(), "aceitas: {accepted:?}");
}

#[test]
fn cada_coluna_fora_do_tipo_recusa_nomeando_a_tabela() {
    use grao_data::backup::import::import_backup;
    let words = [
        ("accounts", "contas"),
        ("categories", "categorias"),
        ("tags", "etiquetas"),
        ("transaction_tags", "etiquetas dos lançamentos"),
        ("settings", "preferências"),
        ("cards", "cartões"),
        ("invoices", "faturas"),
        ("recurrences", "contas fixas"),
        ("recurrence_amounts", "valores das contas fixas"),
        ("transactions", "lançamentos"),
    ];
    let src = TempDir::new("t12-colunas");
    let mut problems = Vec::new();
    let mut cases = 0;
    for (table, column, probes) in PROBES {
        for (i, p) in probes.iter().enumerate() {
            let file = column_case(src.path(), table, column, i, *p);
            cases += 1;
            let (dir, live) = fresh_box("t12-coluna");
            let before = fs::read(&live).unwrap();
            let r = import_backup(&live, &file, &dir.path().join("backups"), &now(IMPORT_NOW));
            let word = words.iter().find(|(t, _)| t == table).unwrap().1;
            let want = json!({"ok": false, "error": format!("Este backup tem dados que o Grão não consegue ler ({word}). Os seus dados atuais não foram alterados."), "codes": ["dados-ilegiveis"]});
            let got = import_outcome(&r, &Value::Null);
            if got != want {
                problems.push(format!("{table}.{column} {p:?}: {got}"));
            }
            if fs::read(&live).unwrap() != before {
                problems.push(format!("{table}.{column} {p:?}: o banco vivo mudou"));
            }
        }
    }
    eprintln!("colunas: {cases} sondas, {} divergências", problems.len());
    assert!(problems.is_empty(), "{}", problems.join("\n"));
    assert_eq!(cases, PROBES.iter().map(|(_, _, p)| p.len()).sum::<usize>());
}
