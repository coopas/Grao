//! A base do banco (Tarefa 5): conexão, migrações, forma do esquema e retrato canônico, provados contra as
//! fixtures gravadas do TypeScript (`conformance/schema.snapshot.txt`, `conformance/files/named/*` e os
//! retratos dos roteiros).

mod common;

use common::replay::{assert_dump_eq, fresh_db, steps, transcript, TempDir, IDLE_TIMESTAMP};
use common::{conformance_dir, conformance_json};
use grao_data::db::connection::{error_message, sqlite_codes, Db};
use grao_data::db::dump::{dump, load};
use grao_data::db::migrate::{
    assert_migration_list, migrate, migrations, MigrateError, Migration, APP_ID, SCHEMA_VERSION,
};
use grao_data::db::migrations::{m001_init, m002_cartoes};
use grao_data::db::schema::{
    reference_schema, reference_structure, schema_problem, structure_of, structure_problem,
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::path::Path;

fn int(db: &Db, sql: &str) -> i64 {
    db.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

fn texts(db: &Db, sql: &str) -> Vec<String> {
    let mut stmt = db.conn().prepare(sql).unwrap();
    let rows = stmt.query_map([], |r| r.get(0)).unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

/// Um arquivo das fixtures aberto só para leitura, sem mexer em nenhum byte.
fn read_only(path: &Path) -> Connection {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap()
}

fn named_dump(name: &str) -> Value {
    conformance_json(&format!("files/named/{name}"))
}

/// Copia um arquivo nomeado e o deixa em WAL, como fica depois que o app o abre uma vez (o `openDb` grava o
/// modo no cabeçalho). Assim os bytes conferidos depois são só os que o `migrate` poderia mudar.
fn wal_copy(dir: &TempDir, name: &str) -> std::path::PathBuf {
    let path = dir.copy_fixture(&format!("named/{name}"), "grao.db");
    Db::open(&path).unwrap().close().unwrap();
    path
}

fn no_sidecars(path: &Path) {
    for ext in ["-wal", "-shm"] {
        let side = format!("{}{ext}", path.display());
        assert!(!Path::new(&side).exists(), "sobrou {side}");
    }
}

// ---------------------------------------------------------------------------------------------------------
// Migrações e esquema

#[test]
fn o_esquema_das_migracoes_bate_com_o_retrato_versionado() {
    let snap = std::fs::read_to_string(conformance_dir().join("schema.snapshot.txt"))
        .unwrap()
        .replace("\r\n", "\n");
    assert_eq!(reference_schema().join("\n"), snap.trim_end());
    assert!(!reference_structure().is_empty());
}

#[test]
fn banco_novo_tem_carimbo_versao_e_32_categorias() {
    let db = Db::open_memory().unwrap();
    assert_eq!(migrate(&db, migrations()).unwrap(), (0, 2));
    assert_eq!(SCHEMA_VERSION, 2);
    assert_eq!(int(&db, "PRAGMA application_id"), APP_ID);
    assert_eq!(int(&db, "PRAGMA user_version"), 2);
    assert_eq!(int(&db, "SELECT COUNT(*) FROM categories"), 32);
    assert_eq!(
        int(&db, "SELECT COUNT(*) FROM categories WHERE kind='despesa'"),
        24
    );
    assert_eq!(
        int(&db, "SELECT COUNT(*) FROM categories WHERE kind='receita'"),
        8
    );
    assert_eq!(int(&db, "PRAGMA foreign_keys"), 1);
    // Migrar de novo não faz nada (e não abre transação: nada é escrito).
    assert_eq!(migrate(&db, migrations()).unwrap(), (2, 2));
    assert_eq!(int(&db, "SELECT COUNT(*) FROM categories"), 32);
    assert!(db.conn().is_autocommit());
}

#[test]
fn a_migracao_1_cria_exatamente_as_32_categorias_da_v1() {
    let db = Db::open_memory().unwrap();
    migrate(&db, &migrations()[..1]).unwrap();
    assert_eq!(int(&db, "PRAGMA user_version"), 1);
    let got = texts(
        &db,
        "SELECT name || '|' || kind || '|' || art_key FROM categories ORDER BY id",
    );
    let d = |n: &str, a: &str| format!("{n}|despesa|categorias/{a}");
    let r = |n: &str, a: &str| format!("{n}|receita|categorias/{a}");
    let expected = vec![
        d("Mercado", "mercado"),
        d("Restaurante", "restaurante"),
        d("Delivery", "delivery"),
        d("Transporte", "transporte"),
        d("Combustível", "combustivel"),
        d("Carro", "carro"),
        d("Moradia", "moradia"),
        d("Aluguel", "aluguel"),
        d("Contas de casa", "contas-de-casa"),
        d("Internet e telefone", "internet-telefone"),
        d("Saúde", "saude"),
        d("Farmácia", "farmacia"),
        d("Educação", "educacao"),
        d("Lazer", "lazer"),
        d("Viagem", "viagem"),
        d("Assinaturas", "assinaturas"),
        d("Compras", "compras"),
        d("Roupas", "roupas"),
        d("Pets", "pets"),
        d("Presentes", "presentes"),
        d("Cuidados pessoais", "cuidados-pessoais"),
        d("Academia", "academia"),
        d("Impostos e taxas", "impostos-taxas"),
        d("Outros", "outros-despesa"),
        r("Salário", "salario"),
        r("Freelance", "freelance"),
        r("Rendimentos", "rendimentos"),
        r("Presente recebido", "presente-recebido"),
        r("Reembolso", "reembolso"),
        r("Venda", "venda"),
        r("Aluguel recebido", "aluguel-recebido"),
        r("Outros", "outros-receita"),
    ];
    assert_eq!(got, expected);
}

#[test]
fn banco_novo_tem_o_mesmo_retrato_do_ts() {
    // `backup-comecar-do-zero`: o primeiro retrato é o do banco que o TS cria numa pasta vazia (openDb + migrate).
    let t = transcript("backup-comecar-do-zero");
    let step = steps(&t).iter().find(|s| s["op"] == "dump").unwrap();
    assert!(steps(&t)
        .iter()
        .take_while(|s| s["op"] != "dump")
        .all(|s| s["op"] != "call"));
    let (db, _clock) = fresh_db();
    assert_dump_eq(
        &dump(db.conn(), false).unwrap(),
        &step["tables"],
        "banco novo",
    );
}

#[test]
fn o_texto_guardado_no_sqlite_master_e_o_mesmo_do_banco_feito_pelo_ts() {
    // Sem normalizar: o `sql` de cada objeto, byte a byte, contra um v2 criado pelas migrações TS.
    let sql = "SELECT type || ' ' || name || ' ' || tbl_name || ': ' || ifnull(sql, '<null>') FROM sqlite_master ORDER BY type, name";
    let ts = read_only(&conformance_dir().join("files/named/v2-rico.grao"));
    let mut stmt = ts.prepare(sql).unwrap();
    let from_ts: Vec<String> = stmt
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let (db, _clock) = fresh_db();
    assert_eq!(texts(&db, sql), from_ts);
    // E o banco que sai do Rust passa nas duas conferências.
    assert_eq!(schema_problem(db.conn()).unwrap(), None);
    assert_eq!(structure_problem(db.conn(), migrations()).unwrap(), None);
}

/// Os textos das migrações TS, tirados das fontes enquanto elas existem (`src/main` sai na Tarefa 15): o SQL
/// do `db.exec` da 001 e cada item de `STEPS` da 002, com `int()`, `date()` e `month()` expandidos.
#[test]
fn texto_das_migracoes_igual_ao_das_fontes_ts() {
    let root = conformance_dir().join("../src/main/db/migrations");
    let (Ok(m001), Ok(m002)) = (
        std::fs::read_to_string(root.join("001-init.ts")),
        std::fs::read_to_string(root.join("002-cartoes.ts")),
    ) else {
        eprintln!("fontes TS das migrações ausentes: conferência pulada");
        return;
    };
    let m001 = m001.replace("\r\n", "\n");
    let m002 = m002.replace("\r\n", "\n");
    let start = m001.find("db.exec(`").unwrap() + "db.exec(`".len();
    let end = start + m001[start..].find('`').unwrap();
    assert_eq!(m001_init::SCHEMA, &m001[start..end]);

    let start = m002.find("const STEPS: readonly string[] = [").unwrap();
    let ts_steps = ts_string_list(&m002[start..]);
    assert_eq!(ts_steps.len(), m002_cartoes::STEPS.len());
    for (i, (ts, rs)) in ts_steps.iter().zip(m002_cartoes::STEPS).enumerate() {
        assert_eq!(rs, ts, "passo {i} da migração 2");
    }
}

/// Lê a lista `[ 'a', `b ${int('x')}`, // comentário ... ]` do TS, expandindo as interpolações.
fn ts_string_list(src: &str) -> Vec<String> {
    let body = &src[src.find("= [").unwrap() + 3..];
    let chars: Vec<char> = body.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        match chars[i] {
            ']' => return out,
            '/' if chars[i + 1] == '/' => {
                while chars[i] != '\n' {
                    i += 1;
                }
            }
            '\'' => {
                let end = i + 1 + chars[i + 1..].iter().position(|&c| c == '\'').unwrap();
                out.push(chars[i + 1..end].iter().collect());
                i = end + 1;
            }
            '`' => {
                let mut s = String::new();
                i += 1;
                while chars[i] != '`' {
                    if chars[i] == '$' && chars[i + 1] == '{' {
                        let end = i + chars[i..].iter().position(|&c| c == '}').unwrap();
                        let expr: String = chars[i + 2..end].iter().collect();
                        s.push_str(&expand(&expr));
                        i = end + 1;
                    } else {
                        s.push(chars[i]);
                        i += 1;
                    }
                }
                out.push(s);
                i += 1;
            }
            c if c.is_whitespace() || c == ',' => i += 1,
            c => panic!("caractere inesperado na lista STEPS: {c:?}"),
        }
    }
}

/// `int('c')`, `date('c')` e `month('c')` de `002-cartoes.ts:15-20`.
fn expand(expr: &str) -> String {
    let (f, rest) = expr.split_once("('").unwrap();
    let col = rest.strip_suffix("')").unwrap();
    match f {
        "int" => format!("typeof({col}) = 'integer'"),
        "date" => format!("date({col}) IS {col}"),
        "month" => format!("length({col}) = 7 AND date({col} || '-01') IS {col} || '-01'"),
        other => panic!("interpolação desconhecida: {other}"),
    }
}

#[test]
fn v2_do_ts_abre_no_rust_com_a_mesma_forma_e_o_mesmo_retrato() {
    for name in ["v2-rico", "real-inteiro", "texto-nao-utf8"] {
        let c = read_only(&conformance_dir().join(format!("files/named/{name}.grao")));
        assert_eq!(structure_problem(&c, migrations()).unwrap(), None, "{name}");
        // `real-inteiro` foi refeito com outra CHECK em `cards` (para aceitar real): só o texto difere.
        assert_eq!(
            schema_problem(&c).unwrap().is_none(),
            name != "real-inteiro",
            "{name}"
        );
        assert_dump_eq(
            &dump(&c, false).unwrap(),
            &named_dump(&format!("{name}.dump.json")),
            name,
        );
    }
    // E aberto pelo app (WAL), o `migrate` não tem nada a fazer.
    let dir = TempDir::new("v2");
    let path = dir.copy_fixture("named/v2-rico.grao", "grao.db");
    let db = Db::open(&path).unwrap();
    assert_eq!(migrate(&db, migrations()).unwrap(), (2, 2));
    assert_eq!(
        db.conn()
            .query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "wal"
    );
    db.close().unwrap();
    no_sidecars(&path);
}

#[test]
fn v1_do_ts_migra_para_o_mesmo_retrato() {
    let dir = TempDir::new("v1");
    let path = dir.copy_fixture("named/v1-com-etiquetas.grao", "grao.db");
    let db = Db::open(&path).unwrap();
    assert_eq!(int(&db, "PRAGMA user_version"), 1);
    assert_eq!(migrate(&db, migrations()).unwrap(), (1, 2));
    assert_dump_eq(
        &dump(db.conn(), false).unwrap(),
        &named_dump("v1-com-etiquetas.migrated.dump.json"),
        "v1 migrado",
    );
    assert_eq!(schema_problem(db.conn()).unwrap(), None);
    assert_eq!(structure_problem(db.conn(), migrations()).unwrap(), None);
    // Sem tabela temporária e com a cascata das etiquetas para a tabela nova.
    assert_eq!(
        int(
            &db,
            "SELECT COUNT(*) FROM sqlite_master WHERE name = 'transaction_tags_v1'"
        ),
        0
    );
    let tagged = int(&db, "SELECT transaction_id FROM transaction_tags LIMIT 1");
    let before = int(&db, "SELECT COUNT(*) FROM transaction_tags");
    db.run("DELETE FROM transactions WHERE id = ?", [tagged])
        .unwrap();
    assert!(int(&db, "SELECT COUNT(*) FROM transaction_tags") < before);
    db.close().unwrap();
}

#[test]
fn migracao_que_falha_nao_deixa_nada() {
    let dir = TempDir::new("fk");
    let path = wal_copy(&dir, "v1-fk-quebrada.grao");
    let bytes = std::fs::read(&path).unwrap();
    let db = Db::open(&path).unwrap();
    match migrate(&db, migrations()) {
        // Com `foreign_keys` ligado (como o app abre), quem recusa é o INSERT da tabela nova: a mesma frase
        // que o TS dá a este arquivo ("Falha na migração 2: FOREIGN KEY constraint failed").
        Err(e @ MigrateError::Failed { version: 2, .. }) => assert_eq!(
            e.to_string(),
            "Falha na migração 2: FOREIGN KEY constraint failed"
        ),
        other => panic!("esperava Failed na 2, veio {other:?}"),
    }
    assert_eq!(int(&db, "PRAGMA user_version"), 1);
    assert_eq!(int(&db, "PRAGMA application_id"), APP_ID);
    assert!(db.conn().is_autocommit());
    db.close().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes, "o arquivo mudou");
    no_sidecars(&path);

    // Com `foreign_keys` desligado, o INSERT passa e a conferência do fim da migração 2 pega o órfão. Frase
    // tirada do TS com o mesmo arquivo e o mesmo PRAGMA.
    // (O TS deu "… (1): transactions 13 → categories" para este arquivo; o id vem do próprio arquivo.)
    let db = Db::open(&path).unwrap();
    let orphan = int(
        &db,
        "SELECT id FROM transactions WHERE category_id NOT IN (SELECT id FROM categories)",
    );
    db.exec("PRAGMA foreign_keys = OFF").unwrap();
    let err = migrate(&db, migrations()).unwrap_err();
    assert_eq!(
        err.to_string(),
        format!("Falha na migração 2: chave estrangeira quebrada (1): transactions {orphan} → categories")
    );
    assert_eq!(int(&db, "PRAGMA user_version"), 1);
    db.close().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes, "o arquivo mudou");
}

#[test]
fn migracao_que_falha_em_memoria_desfaz_a_tabela_e_o_carimbo() {
    let bad = |db: &Db| -> Result<(), String> {
        db.exec("CREATE TABLE x (a)")
            .map_err(|e| error_message(&e))?;
        Err("quebrou".to_string())
    };
    // Depois da última: a versão fica, a tabela some.
    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    let list = [
        migrations()[0],
        migrations()[1],
        Migration {
            version: 3,
            up: bad,
        },
    ];
    let err = migrate(&db, &list).unwrap_err();
    assert_eq!(err.to_string(), "Falha na migração 3: quebrou");
    assert_eq!(int(&db, "PRAGMA user_version"), 2);
    assert_eq!(
        int(&db, "SELECT COUNT(*) FROM sqlite_master WHERE name = 'x'"),
        0
    );
    // A primeira: nada fica carimbado.
    let db = Db::open_memory().unwrap();
    let err = migrate(
        &db,
        &[Migration {
            version: 1,
            up: bad,
        }],
    )
    .unwrap_err();
    assert!(matches!(err, MigrateError::Failed { version: 1, .. }));
    assert_eq!(int(&db, "PRAGMA application_id"), 0);
    assert_eq!(int(&db, "PRAGMA user_version"), 0);
}

#[test]
fn banco_do_cf61eab_tem_a_estrutura_mas_nao_o_texto() {
    let c = read_only(&conformance_dir().join("files/named/v2-dev-cf61eab.grao"));
    assert_eq!(structure_problem(&c, migrations()).unwrap(), None);
    let problem = schema_problem(&c).unwrap().expect("o texto difere");
    assert!(problem.starts_with("faltando ou diferente: "), "{problem}");
    assert!(problem.contains("; a mais ou diferente: "), "{problem}");
    assert_dump_eq(
        &dump(&c, false).unwrap(),
        &named_dump("v2-dev-cf61eab.dump.json"),
        "cf61eab",
    );
}

#[test]
fn forma_errada_e_objeto_sqlite_a_mais_sao_problema_de_estrutura() {
    let c = read_only(&conformance_dir().join("files/named/forma-errada.grao"));
    assert!(structure_problem(&c, migrations()).unwrap().is_some());

    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    // `sqlite_stat1` (de um ANALYZE) é interno; um índice a mais não é.
    db.exec("ANALYZE").unwrap();
    assert_eq!(structure_problem(db.conn(), migrations()).unwrap(), None);
    db.exec("CREATE INDEX extra ON tags(name)").unwrap();
    let problem = structure_problem(db.conn(), migrations()).unwrap().unwrap();
    assert_eq!(problem, "a mais ou diferente: index extra on tags(name)");
    assert!(structure_of(db.conn())
        .unwrap()
        .contains(&"index idx_transactions_occurrence on transactions(recurrence_id, recurrence_date) unique where  recurrence_id IS NOT NULL".to_string()));
}

#[test]
fn lista_de_migracoes_invalida() {
    let none = |_: &Db| Ok(());
    let m = |version| Migration { version, up: none };
    let db = Db::open_memory().unwrap();
    let cases: [(&[Migration], &str); 4] = [
        (&[m(1), m(1)], "versão 1 repetida"),
        (&[m(1), m(3)], "falta a versão 2"),
        (&[m(2)], "falta a versão 1"),
        (&[], "vazia"),
    ];
    for (list, why) in cases {
        let expected = format!("Lista de migrações inválida: {why}");
        assert_eq!(assert_migration_list(list), Err(expected.clone()));
        match migrate(&db, list) {
            Err(MigrateError::InvalidList(msg)) => assert_eq!(msg, expected),
            other => panic!("esperava InvalidList, veio {other:?}"),
        }
    }
    assert_eq!(int(&db, "PRAGMA user_version"), 0);
    assert_eq!(int(&db, "SELECT COUNT(*) FROM sqlite_master"), 0);
}

#[test]
fn banco_mais_novo_e_banco_alheio_sao_recusados_sem_escrever() {
    let dir = TempDir::new("recusa");
    let path = wal_copy(&dir, "v3-do-futuro.grao");
    let bytes = std::fs::read(&path).unwrap();
    let db = Db::open(&path).unwrap();
    let err = migrate(&db, migrations()).unwrap_err();
    assert!(matches!(err, MigrateError::Newer(3)), "{err:?}");
    assert_eq!(
        err.to_string(),
        "Banco na versão 3, mais nova que a deste app"
    );
    db.close().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes);

    let dir = TempDir::new("alheio");
    let path = wal_copy(&dir, "outro-sqlite.grao");
    let bytes = std::fs::read(&path).unwrap();
    let db = Db::open(&path).unwrap();
    let err = migrate(&db, migrations()).unwrap_err();
    assert!(matches!(err, MigrateError::Foreign), "{err:?}");
    assert_eq!(err.to_string(), "O arquivo não é um banco do Grão");
    db.close().unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    no_sidecars(&path);

    // Os casos do teste TS, em memória: tabela de outro programa; carimbo de outro programa.
    let db = Db::open_memory().unwrap();
    db.exec("CREATE TABLE notas (a)").unwrap();
    assert!(matches!(
        migrate(&db, migrations()),
        Err(MigrateError::Foreign)
    ));
    assert_eq!(int(&db, "PRAGMA application_id"), 0);
    let db = Db::open_memory().unwrap();
    db.exec("PRAGMA application_id = 1234").unwrap();
    assert!(matches!(
        migrate(&db, migrations()),
        Err(MigrateError::Foreign)
    ));
    assert_eq!(int(&db, "PRAGMA application_id"), 1234);
}

#[test]
fn arquivo_que_nao_e_banco_falha_na_abertura_e_fica_livre() {
    let dir = TempDir::new("texto");
    let path = dir.copy_fixture("named/texto.grao", "grao.db");
    let err = Db::open(&path).err().expect("não é banco");
    assert_eq!(error_message(&err), "file is not a database");
    assert_eq!(sqlite_codes(&err), Some((26, 26)));
    // Fechado na falha: o Windows deixa apagar.
    std::fs::remove_file(&path).unwrap();
}

// ---------------------------------------------------------------------------------------------------------
// Conexão

fn table_t() -> Db {
    let db = Db::open_memory().unwrap();
    db.exec("CREATE TABLE t (n TEXT)").unwrap();
    db
}

fn names(db: &Db) -> Vec<String> {
    texts(db, "SELECT n FROM t ORDER BY rowid")
}

/// Erro próprio do chamador: a transação só exige `From<rusqlite::Error>`.
#[derive(Debug, PartialEq)]
struct Own(String);

impl From<rusqlite::Error> for Own {
    fn from(e: rusqlite::Error) -> Self {
        Own(e.to_string())
    }
}

fn insert(db: &Db, n: &str) -> rusqlite::Result<()> {
    db.run("INSERT INTO t VALUES (?)", [n]).map(|_| ())
}

#[test]
fn run_devolve_mudancas_e_ultimo_id_e_exec_roda_varios_comandos() {
    let db = Db::open_memory().unwrap();
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT); INSERT INTO t (n) VALUES ('x')")
        .unwrap();
    let r = db.run("INSERT INTO t (n) VALUES (?)", ["a"]).unwrap();
    assert_eq!(r.last_insert_rowid, 2);
    assert_eq!(r.changes, 1);
    assert_eq!(db.run("UPDATE t SET n = n || ?", ["!"]).unwrap().changes, 2);
    assert_eq!(int(&db, "PRAGMA foreign_keys"), 1);
}

#[test]
fn transacao_confirma_tudo() {
    let db = table_t();
    db.transaction(|| -> rusqlite::Result<()> {
        insert(&db, "a")?;
        db.transaction(|| insert(&db, "b"))
    })
    .unwrap();
    assert_eq!(names(&db), ["a", "b"]);
    assert!(db.conn().is_autocommit());
}

#[test]
fn transacao_aninhada_desfaz_so_o_nivel_de_dentro() {
    let db = table_t();
    db.transaction(|| -> rusqlite::Result<()> {
        insert(&db, "fora")?;
        let inner: Result<(), rusqlite::Error> = db.transaction(|| {
            insert(&db, "dentro")?;
            Err(rusqlite::Error::InvalidQuery)
        });
        assert!(inner.is_err());
        // O nível de fora continua usável, inclusive para outro nível de dentro.
        db.transaction(|| insert(&db, "depois"))?;
        Ok(())
    })
    .unwrap();
    assert_eq!(names(&db), ["fora", "depois"]);
    assert!(db.conn().is_autocommit());
}

#[test]
fn falha_de_dentro_propagada_desfaz_tudo() {
    let db = table_t();
    let r: rusqlite::Result<()> = db.transaction(|| {
        insert(&db, "fora")?;
        db.transaction(|| {
            insert(&db, "dentro")?;
            Err(rusqlite::Error::InvalidQuery)
        })
    });
    assert!(matches!(r, Err(rusqlite::Error::InvalidQuery)));
    assert!(names(&db).is_empty());
}

#[test]
fn falha_de_fora_depois_de_dentro_confirmado_desfaz_tudo() {
    let db = table_t();
    let r: Result<(), Own> = db.transaction(|| {
        insert(&db, "fora")?;
        db.transaction(|| insert(&db, "dentro"))?;
        Err(Own("depois".into()))
    });
    assert_eq!(r, Err(Own("depois".into())));
    assert!(names(&db).is_empty());
    // A conexão volta ao nível zero: a próxima transação é um BEGIN de novo.
    db.transaction(|| insert(&db, "nova")).unwrap();
    assert_eq!(names(&db), ["nova"]);
}

#[test]
fn panico_dentro_da_transacao_desfaz_o_nivel() {
    let db = table_t();
    db.transaction(|| -> rusqlite::Result<()> {
        insert(&db, "fora")?;
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _: rusqlite::Result<()> = db.transaction(|| {
                insert(&db, "dentro")?;
                panic!("boom");
            });
        }));
        assert!(caught.is_err());
        Ok(())
    })
    .unwrap();
    assert_eq!(names(&db), ["fora"]);

    let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _: rusqlite::Result<()> = db.transaction(|| {
            insert(&db, "x")?;
            panic!("boom");
        });
    }));
    assert!(caught.is_err());
    assert!(db.conn().is_autocommit());
    assert_eq!(names(&db), ["fora"]);
    db.transaction(|| insert(&db, "y")).unwrap();
    assert_eq!(names(&db), ["fora", "y"]);
}

#[test]
fn falha_no_rollback_nao_mascara_o_erro_original() {
    let db = table_t();
    let r: Result<(), Own> = db.transaction(|| {
        db.exec("ROLLBACK")?;
        Err(Own("original".into()))
    });
    assert_eq!(r, Err(Own("original".into())));
    assert!(db.conn().is_autocommit());
}

#[test]
fn erros_do_sqlite_trazem_codigo_e_frase_como_o_node() {
    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    let err = db
        .run(
            "INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id) VALUES ('despesa','pago','2026-12-07',100,77,1)",
            [],
        )
        .unwrap_err();
    assert_eq!(error_message(&err), "FOREIGN KEY constraint failed");
    assert_eq!(sqlite_codes(&err), Some((19, 787)));
    db.run(
        "INSERT INTO accounts (name, type) VALUES ('A', 'corrente')",
        [],
    )
    .unwrap();
    let err = db
        .run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,dest_account_id) VALUES ('transferencia','pago','2026-12-07',100,1,1)", [])
        .unwrap_err();
    assert_eq!(sqlite_codes(&err), Some((19, 275)));
    assert!(error_message(&err).starts_with("CHECK constraint failed"));
}

#[test]
fn conexao_como_a_do_node_sem_aspas_duplas_para_texto_e_defensiva() {
    let db = Db::open_memory().unwrap();
    let err = db.exec("SELECT \"abc\"").unwrap_err();
    assert_eq!(
        error_message(&err),
        "no such column: \"abc\" - should this be a string literal in single-quotes?"
    );
    db.exec("CREATE TABLE t (a); PRAGMA writable_schema = ON")
        .unwrap();
    let err = db.exec("UPDATE sqlite_master SET sql = sql").unwrap_err();
    assert_eq!(
        error_message(&err),
        "table sqlite_master may not be modified"
    );
    assert_eq!(int(&db, "PRAGMA busy_timeout"), 0);
}

// ---------------------------------------------------------------------------------------------------------
// Retrato e load

#[test]
fn load_e_dump_fecham_o_ciclo() {
    // Retratos de riqueza diferente: o final de `rico-v2`, o `load` de cada roteiro de planilha (os nomes têm o
    // hash do conteúdo: achados pela pasta, não escritos aqui) e um arquivo com real inteiro.
    let rico = transcript("rico-v2");
    let last = steps(&rico)
        .iter()
        .rev()
        .find(|s| s["op"] == "dump")
        .unwrap()["tables"]
        .clone();
    let mut csv_names: Vec<String> = std::fs::read_dir(conformance_dir().join("transcripts"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("csv-") && n.ends_with(".json"))
        .map(|n| n.trim_end_matches(".json").to_string())
        .collect();
    csv_names.sort();
    assert!(!csv_names.is_empty(), "nenhum roteiro csv-*");
    let mut dumps: Vec<(String, Value)> = vec![("rico-v2".into(), last)];
    for name in csv_names {
        let t = transcript(&name);
        let load_step = steps(&t).iter().find(|s| s["op"] == "load").unwrap()["tables"].clone();
        dumps.push((name, load_step));
    }
    dumps.push(("real-inteiro".into(), named_dump("real-inteiro.dump.json")));
    for (name, d) in &dumps {
        let (db, _clock) = fresh_db();
        load(&db, d).unwrap();
        assert_dump_eq(&dump(db.conn(), false).unwrap(), d, name);
        assert_eq!(int(&db, "PRAGMA foreign_keys"), 1);
        assert!(db.conn().is_autocommit());
    }
}

#[test]
fn retrato_de_blob_real_e_rowid() {
    let (db, _clock) = fresh_db();
    db.exec("INSERT INTO settings (key, value) VALUES ('b', x'00ff10'), ('r', 1.5), ('i', 7)")
        .unwrap();
    db.exec("INSERT INTO accounts (name, type, initial_balance_cents) VALUES ('A', 'corrente', 2.5e300)")
        .unwrap();
    let d = dump(db.conn(), false).unwrap();
    // `value TEXT`: o real e o inteiro viram texto pela afinidade; o blob fica blob.
    assert_eq!(
        d["tables"]["settings"],
        json!({"columns": ["rowid", "key", "value"], "rows": [[1, "b", {"blob": "00ff10"}], [2, "r", "1.5"], [3, "i", "7"]]})
    );
    assert_eq!(d["tables"]["accounts"]["rows"][0][3], json!(2.5e300));
    let (other, _clock) = fresh_db();
    load(&other, &d).unwrap();
    assert_eq!(
        other
            .conn()
            .query_row(
                "SELECT typeof(value) FROM settings WHERE key = 'b'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
        "blob"
    );
    assert_dump_eq(&dump(other.conn(), false).unwrap(), &d, "blob");
    let masked = dump(db.conn(), true).unwrap();
    assert_eq!(
        masked["tables"]["transactions"]["columns"][10],
        "created_at"
    );
}

#[test]
fn current_timestamp_do_replay_vale_no_default_e_no_update() {
    let (db, clock) = fresh_db();
    db.run(
        "INSERT INTO accounts (name, type) VALUES ('A', 'corrente')",
        [],
    )
    .unwrap();
    let insert = "INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id) VALUES ('despesa','pago','2026-12-07',100,1,1)";
    db.run(insert, []).unwrap();
    clock.during("2027-01-02T03:04:05", || {
        db.run(insert, []).unwrap();
        db.exec("UPDATE transactions SET updated_at = CURRENT_TIMESTAMP WHERE id = 1")
            .unwrap();
    });
    assert_eq!(clock.now(), IDLE_TIMESTAMP);
    let rows = texts(
        &db,
        "SELECT created_at || ' / ' || updated_at FROM transactions ORDER BY id",
    );
    assert_eq!(
        rows,
        [
            format!("{IDLE_TIMESTAMP} / 2027-01-02 03:04:05"),
            "2027-01-02 03:04:05 / 2027-01-02 03:04:05".to_string()
        ]
    );
    // Sem o relógio, vale o do SQLite (UTC de verdade): só a forma.
    let plain = Db::open_memory().unwrap();
    let now: String = plain
        .conn()
        .query_row("SELECT CURRENT_TIMESTAMP", [], |r| r.get(0))
        .unwrap();
    assert_eq!(now.len(), 19);
}
