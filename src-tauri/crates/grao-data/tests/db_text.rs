//! A base do banco, parte 2 (correções da revisão da Tarefa 5): texto que não é UTF-8 lido como o
//! `node:sqlite` lê, o texto guardado da migração 1, a lista de chaves quebradas cortada em cinco, o `BEGIN`
//! adiado e o carimbo de versão dentro da transação da migração.
//!
//! Sem `mod common`: os arquivos de teste são montados aqui mesmo, numa pasta temporária, a partir das fixtures.
//! As frases esperadas foram tiradas do TypeScript rodando sobre arquivos montados do mesmo jeito.

use grao_data::db::connection::{error_message, node_defaults, Db};
use grao_data::db::dump::dump;
use grao_data::db::migrate::{migrate, migrations, MigrateError, Migration};
use grao_data::db::migrations::{m001_init, m002_cartoes};
use grao_data::db::schema::{schema_problem, structure_problem};
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

fn conformance_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../conformance")
}

/// Pasta temporária própria, apagada ao cair.
struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Scratch {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grao-db-text-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn copy(&self, named: &str) -> PathBuf {
        let to = self.0.join("grao.db");
        std::fs::copy(conformance_dir().join("files/named").join(named), &to).unwrap();
        to
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn int(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

/// Como o `new DatabaseSync(path, { readOnly: true })` do TS: só leitura, com o que o node:sqlite liga sozinho
/// (sem isso, um nome entre aspas duplas que não existe viraria texto e o dump não falharia como no TS).
fn read_only(path: &Path) -> Connection {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    node_defaults(&c).unwrap();
    c
}

/// Troca por 0xFF o byte `at` de cada ocorrência de `marker` no arquivo (o tamanho não muda). Devolve quantas.
fn patch(path: &Path, marker: &[u8], at: usize) -> usize {
    let mut bytes = std::fs::read(path).unwrap();
    let mut n = 0;
    let mut i = 0;
    while i + marker.len() <= bytes.len() {
        if &bytes[i..i + marker.len()] == marker {
            bytes[i + at] = 0xFF;
            n += 1;
            i += marker.len();
        } else {
            i += 1;
        }
    }
    std::fs::write(path, bytes).unwrap();
    n
}

/// `v2-rico` com um comando a mais (se houver) e depois o byte trocado; confere que o arquivo continua íntegro.
fn build(dir: &Scratch, ddl: Option<&str>, marker: &str, at: usize) -> PathBuf {
    let path = dir.copy("v2-rico.grao");
    if let Some(ddl) = ddl {
        let db = Db::open(&path).unwrap();
        db.exec(ddl).unwrap();
        db.close().unwrap();
    }
    assert!(
        patch(&path, marker.as_bytes(), at) >= 1,
        "marcador {marker} não achado"
    );
    assert_eq!(
        read_only(&path)
            .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    path
}

// ---------------------------------------------------------------------------------------------------------
// Texto que não é UTF-8

#[test]
fn byte_invalido_no_texto_do_esquema_abre_como_no_ts() {
    // O byte depois de "cart" é o 0xC3 de "cartão", no comentário da CHECK de `invoices`.
    let dir = Scratch::new("check");
    let marker = "chaves (fatura, cart";
    let path = build(&dir, None, marker, marker.len());
    let db = Db::open(&path).unwrap();
    // TS: `structureProblem` → null (o arquivo abre); `schemaProblem` → a diferença de texto; `migrate` → 2 a 2.
    assert_eq!(structure_problem(db.conn(), migrations()).unwrap(), None);
    let invoices = "table invoices on invoices: CREATE TABLE invoices(id INTEGER PRIMARY KEY,card_id INTEGER NOT NULL REFERENCES cards(id),close_month TEXT NOT NULL CHECK(length(cl";
    assert_eq!(
        schema_problem(db.conn()).unwrap().as_deref(),
        Some(
            format!("faltando ou diferente: {invoices}; a mais ou diferente: {invoices}").as_str()
        )
    );
    assert_eq!(migrate(&db, migrations()).unwrap(), (2, 2));
    // O texto lido tem o U+FFFD no lugar do byte.
    let sql: String = db
        .conn()
        .query_row(
            "SELECT CAST(sql AS BLOB) FROM sqlite_master WHERE name = 'invoices'",
            [],
            |r| {
                r.get_ref(0)
                    .map(|v| String::from_utf8_lossy(v.as_bytes().unwrap()).into_owned())
            },
        )
        .unwrap();
    assert!(sql.contains("(fatura, cart\u{FFFD}"));
    assert!(dump(db.conn(), false).is_ok());
    db.close().unwrap();
}

#[test]
fn nome_de_tabela_que_nao_e_utf8_falha_no_dump_como_no_ts() {
    let dir = Scratch::new("tabela");
    let path = build(
        &dir,
        Some("CREATE TABLE zz_nome_Q (a INTEGER); INSERT INTO zz_nome_Q VALUES (1)"),
        "zz_nome_Q",
        8,
    );
    let err = dump(&read_only(&path), false).unwrap_err();
    assert_eq!(error_message(&err), "no such table: zz_nome_\u{FFFD}");
}

#[test]
fn nome_de_coluna_que_nao_e_utf8_falha_no_dump_como_no_ts() {
    let dir = Scratch::new("coluna");
    let path = build(
        &dir,
        Some("CREATE TABLE zz_col (c_Q_col INTEGER); INSERT INTO zz_col VALUES (7)"),
        "c_Q_col",
        2,
    );
    let err = dump(&read_only(&path), false).unwrap_err();
    assert_eq!(
        error_message(&err),
        "no such column: \"c_\u{FFFD}_col\" - should this be a string literal in single-quotes?"
    );
}

// ---------------------------------------------------------------------------------------------------------
// Texto das migrações

fn master_sql(c: &Connection) -> Vec<String> {
    let mut stmt = c
        .prepare("SELECT type || ' ' || name || ' ' || tbl_name || ': ' || ifnull(sql, '<null>') FROM sqlite_master ORDER BY type, name")
        .unwrap();
    let rows = stmt.query_map([], |r| r.get(0)).unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

#[test]
fn o_texto_guardado_pela_migracao_1_e_o_do_v1_feito_pelo_ts() {
    let db = Db::open_memory().unwrap();
    migrate(&db, &migrations()[..1]).unwrap();
    let ts = read_only(&conformance_dir().join("files/named/v1-com-etiquetas.grao"));
    assert_eq!(int(&ts, "PRAGMA user_version"), 1);
    assert_eq!(master_sql(db.conn()), master_sql(&ts));
}

/// Pula só se `src/main` não existe mais (Tarefa 15). Com a pasta presente, um arquivo ilegível é falha.
/// Substitui `texto_das_migracoes_igual_ao_das_fontes_ts` de `tests/db.rs`, que pula com qualquer falha de
/// leitura.
#[test]
fn texto_das_migracoes_igual_ao_das_fontes_ts_estrito() {
    let main = conformance_dir().join("../src/main");
    if !main.exists() {
        eprintln!("src/main ausente: conferência com as fontes TS pulada");
        return;
    }
    let read = |f: &str| {
        std::fs::read_to_string(main.join("db/migrations").join(f))
            .unwrap_or_else(|e| panic!("src/main existe, mas {f} não deu para ler: {e}"))
            .replace("\r\n", "\n")
    };
    let m001 = read("001-init.ts");
    let m002 = read("002-cartoes.ts");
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

// ---------------------------------------------------------------------------------------------------------
// Migração 2: no máximo cinco chaves quebradas na frase

#[test]
fn chaves_quebradas_a_frase_lista_so_cinco() {
    let db = Db::open_memory().unwrap();
    migrate(&db, &migrations()[..1]).unwrap();
    db.exec("PRAGMA foreign_keys = OFF").unwrap();
    db.exec("INSERT INTO accounts (name, type) VALUES ('A', 'corrente')")
        .unwrap();
    for i in 0..7 {
        db.exec(&format!("INSERT INTO transactions (kind,status,date,amount_cents,account_id,category_id) VALUES ('despesa','pago','2026-12-07',100,1,{})", 900 + i)).unwrap();
    }
    db.exec("INSERT INTO tags (name) VALUES ('x'); INSERT INTO transaction_tags VALUES (1, 55)")
        .unwrap();
    let err = migrate(&db, migrations()).unwrap_err();
    // A frase do TS para o mesmo banco.
    assert_eq!(
        err.to_string(),
        "Falha na migração 2: chave estrangeira quebrada (8): transaction_tags 1 → tags, transactions 1 → categories, transactions 2 → categories, transactions 3 → categories, transactions 4 → categories"
    );
    assert_eq!(int(db.conn(), "PRAGMA user_version"), 1);
}

// ---------------------------------------------------------------------------------------------------------
// Transação: BEGIN adiado, como o TS

#[test]
fn begin_e_adiado_outra_conexao_ainda_escreve_antes_da_primeira_escrita() {
    let dir = Scratch::new("begin");
    let path = dir.0.join("grao.db");
    let db = Db::open(&path).unwrap();
    db.exec("CREATE TABLE t (n TEXT)").unwrap();
    let other = Connection::open(&path).unwrap();
    other.busy_timeout(std::time::Duration::ZERO).unwrap();
    db.transaction(|| -> rusqlite::Result<()> {
        // Com BEGIN IMMEDIATE, a outra conexão daria SQLITE_BUSY aqui.
        other.execute("INSERT INTO t VALUES ('outra')", [])?;
        db.run("INSERT INTO t VALUES ('esta')", [])?;
        Ok(())
    })
    .unwrap();
    // E dentro de um nível aberto que já escreveu, a outra conexão fica de fora.
    db.transaction(|| -> rusqlite::Result<()> {
        db.run("INSERT INTO t VALUES ('mais')", [])?;
        assert!(other.execute("INSERT INTO t VALUES ('x')", []).is_err());
        Ok(())
    })
    .unwrap();
    assert_eq!(int(db.conn(), "SELECT COUNT(*) FROM t"), 3);
    drop(other);
    db.close().unwrap();
}

// ---------------------------------------------------------------------------------------------------------
// Carimbo de versão dentro da transação da migração

/// Uma migração 3 que escreve, liga as chaves adiadas e deixa um órfão: o `up` passa, o carimbo é gravado e o
/// COMMIT falha (a última coisa da migração).
fn falha_no_commit(db: &Db) -> Result<(), String> {
    db.exec("PRAGMA defer_foreign_keys = ON; CREATE TABLE x (a); INSERT INTO categories (name, kind, parent_id) VALUES ('órfã', 'despesa', 999)")
        .map_err(|e| error_message(&e))
}

#[test]
fn migracao_que_falha_no_ultimo_passo_nao_deixa_o_carimbo() {
    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    let list = [
        migrations()[0],
        migrations()[1],
        Migration {
            version: 3,
            up: falha_no_commit,
        },
    ];
    let err = migrate(&db, &list).unwrap_err();
    assert!(
        matches!(err, MigrateError::Failed { version: 3, .. }),
        "{err:?}"
    );
    assert_eq!(
        err.to_string(),
        "Falha na migração 3: FOREIGN KEY constraint failed"
    );
    assert_eq!(int(db.conn(), "PRAGMA user_version"), 2);
    assert_eq!(
        int(
            db.conn(),
            "SELECT COUNT(*) FROM sqlite_master WHERE name = 'x'"
        ),
        0
    );
    assert!(db.conn().is_autocommit());
}

/// Quadros de COMMIT de um `-wal` (os que têm o tamanho do banco depois do commit, diferente de zero).
fn wal_commits(wal: &[u8]) -> usize {
    let page = u32::from_be_bytes(wal[8..12].try_into().unwrap()) as usize;
    let salt = &wal[16..24];
    let mut commits = 0;
    let mut off = 32;
    while off + 24 + page <= wal.len() && &wal[off + 8..off + 16] == salt {
        if wal[off + 4..off + 8] != [0, 0, 0, 0] {
            commits += 1;
        }
        off += 24 + page;
    }
    commits
}

#[test]
fn v1_para_v2_e_um_commit_so_com_dados_e_carimbo() {
    let dir = Scratch::new("commit");
    let path = dir.copy("v1-com-etiquetas.grao");
    Db::open(&path).unwrap().close().unwrap(); // passa a WAL, como o app deixa
    let db = Db::open(&path).unwrap();
    assert_eq!(migrate(&db, migrations()).unwrap(), (1, 2));
    let wal = std::fs::read(format!("{}-wal", path.display())).unwrap();
    assert_eq!(
        wal_commits(&wal),
        1,
        "a migração e o carimbo têm de ser um commit só"
    );
    db.close().unwrap();
    assert_eq!(int(&read_only(&path), "PRAGMA user_version"), 2);
}
