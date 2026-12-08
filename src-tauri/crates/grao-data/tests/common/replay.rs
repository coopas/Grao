//! Apoio do replay das fixtures de banco (`conformance/README.md`, "Relógio do SQLite" e "Replay conforme"):
//! o `current_timestamp` controlado, o banco de partida, a leitura dos roteiros, a comparação de retratos e
//! pastas temporárias. Só compila nos testes: o SQL de produção continua com o `CURRENT_TIMESTAMP` do SQLite.
//!
//! Uso típico (Tarefas 6 a 12):
//!
//! ```ignore
//! let (db, clock) = replay::fresh_db();               // :memory: + migrate + current_timestamp
//! for step in replay::steps(&replay::transcript("rico-v2")) {
//!     match step["op"].as_str() {
//!         Some("load") => grao_data::db::dump::load(&db, &step["tables"]).unwrap(),
//!         Some("sql") => clock.during(step["now"].as_str().unwrap(), || db.exec(step["sql"].as_str().unwrap())).unwrap(),
//!         Some("call") => { /* clock.set_step(now); chamar o canal; clock.idle() */ }
//!         Some("dump") => replay::assert_dump_eq(&grao_data::db::dump::dump(db.conn(), false).unwrap(), &step["tables"], "passo"),
//!         _ => {}
//!     }
//! }
//! ```

use grao_data::db::connection::Db;
use grao_data::db::migrate::{migrate, migrations};
use rusqlite::functions::FunctionFlags;
use rusqlite::Connection;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use super::{conformance_dir, conformance_json, json_eq};

/// O `current_timestamp` do replay fora de passo. Nenhuma comparação depende dele: os valores gravados fora de
/// passo só chegam ao replay pelos retratos `load` e pelos bytes dos arquivos (README, "Relógio do SQLite").
/// Num passo vale sempre o `now` dele ([`SqlClock::set_step`]).
pub const IDLE_TIMESTAMP: &str = "2001-02-03 04:05:06";

/// O relógio do SQLite do replay: o texto que `current_timestamp()` devolve. Clonar dá o mesmo relógio.
#[derive(Clone, Default)]
pub struct SqlClock(Arc<Mutex<Option<String>>>);

impl SqlClock {
    pub fn new() -> SqlClock {
        SqlClock::default()
    }

    /// O texto que `current_timestamp()` devolve agora.
    pub fn now(&self) -> String {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .unwrap_or_else(|| IDLE_TIMESTAMP.to_string())
    }

    /// Relógio do passo: o `now` (`AAAA-MM-DDTHH:MM:SS`) com espaço no lugar do `T`.
    pub fn set_step(&self, now: &str) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(now.replacen('T', " ", 1));
    }

    /// De volta ao relógio de fora de passo ([`IDLE_TIMESTAMP`]).
    pub fn idle(&self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Roda `f` com o relógio no `now` do passo e volta ao de fora de passo, mesmo se `f` falhar.
    pub fn during<T>(&self, now: &str, f: impl FnOnce() -> T) -> T {
        struct Back<'a>(&'a SqlClock);
        impl Drop for Back<'_> {
            fn drop(&mut self) {
                self.0.idle();
            }
        }
        self.set_step(now);
        let _back = Back(self);
        f()
    }

    /// Registra `current_timestamp()` (sem argumentos, não determinística, como a do gravador TS) na conexão.
    /// Vale para `DEFAULT CURRENT_TIMESTAMP` e para `updated_at = CURRENT_TIMESTAMP`. Não é registrada como
    /// `DIRECTONLY` (o `DEFAULT` é expressão do esquema e a recusaria) e não cobre `datetime('now')`, que o SQL
    /// de produção não usa.
    pub fn install(&self, conn: &Connection) -> rusqlite::Result<()> {
        let clock = self.clone();
        conn.create_scalar_function(
            "current_timestamp",
            0,
            FunctionFlags::SQLITE_UTF8,
            move |_| Ok(clock.now()),
        )
    }
}

thread_local! {
    /// O relógio do SQLite do fio (ver [`install_thread_clock`]): o texto do passo, ou `None` fora de passo.
    static THREAD_CLOCK: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

fn thread_now() -> String {
    THREAD_CLOCK
        .with(|c| c.borrow().clone())
        .unwrap_or_else(|| IDLE_TIMESTAMP.to_string())
}

fn register_thread_clock(c: Connection) -> rusqlite::Result<()> {
    c.create_scalar_function("current_timestamp", 0, FunctionFlags::SQLITE_UTF8, |_| {
        Ok(thread_now())
    })
}

/// O `current_timestamp` do replay em TODA conexão que o processo abrir daqui em diante, inclusive as que a
/// biblioteca abre sozinha (a abertura, o temporário da importação, o banco novo da reconstrução): o equivalente
/// do `vi.mock` do `DatabaseSync` do gravador. Registrado uma vez por processo (`sqlite3_auto_extension`), com só
/// `SQLITE_UTF8` (nem inócua nem só direta, como a do gravador: com `trusted_schema = OFF` as duas recusam o
/// `DEFAULT CURRENT_TIMESTAMP`). O valor vem do fio que roda o SQL ([`thread_clock_during`]); os testes rodam em
/// fios separados.
pub fn install_thread_clock() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        unsafe extern "C" fn init(
            db: *mut rusqlite::ffi::sqlite3,
            err: *mut *mut std::ffi::c_char,
            _api: *const rusqlite::ffi::sqlite3_api_routines,
        ) -> std::ffi::c_int {
            // SAFETY: chamado pelo SQLite com a conexão que acabou de abrir; a função só registra uma função nela.
            unsafe { rusqlite::auto_extension::init_auto_extension(db, err, register_thread_clock) }
        }
        // SAFETY: `init` não abre conexão nem mexe na lista de extensões.
        unsafe { rusqlite::auto_extension::register_auto_extension(init) }
            .expect("registrar o relógio do SQLite do fio");
    });
}

/// Roda `f` com o relógio do SQLite do fio no `now` do passo (`AAAA-MM-DDTHH:MM:SS` ou já com espaço) e volta ao
/// de fora de passo, mesmo se `f` falhar.
pub fn thread_clock_during<T>(now: &str, f: impl FnOnce() -> T) -> T {
    struct Back;
    impl Drop for Back {
        fn drop(&mut self) {
            THREAD_CLOCK.with(|c| *c.borrow_mut() = None);
        }
    }
    install_thread_clock();
    THREAD_CLOCK.with(|c| *c.borrow_mut() = Some(now.replacen('T', " ", 1)));
    let _back = Back;
    f()
}

/// O banco de partida do replay: `:memory:` migrado (32 categorias, `user_version` 2, carimbo do Grão) com o
/// `current_timestamp` do relógio devolvido.
pub fn fresh_db() -> (Db, SqlClock) {
    let db = Db::open_memory().expect("abrir :memory:");
    let clock = SqlClock::new();
    clock
        .install(db.conn())
        .expect("registrar current_timestamp");
    migrate(&db, migrations()).expect("migrar :memory:");
    (db, clock)
}

/// `conformance/transcripts/<name>.json`.
pub fn transcript(name: &str) -> Value {
    conformance_json(&format!("transcripts/{name}.json"))
}

/// Os passos de um roteiro.
pub fn steps(t: &Value) -> &Vec<Value> {
    t["steps"].as_array().expect("roteiro sem steps")
}

/// Compara dois retratos pela regra do README (igualdade de JSON, `1 == 1.0`). Na falha, mostra a primeira
/// tabela e a primeira linha que diferem, não o retrato inteiro.
pub fn assert_dump_eq(got: &Value, expected: &Value, context: &str) {
    if json_eq(got, expected) {
        return;
    }
    for key in ["userVersion", "applicationId"] {
        assert!(
            json_eq(&got[key], &expected[key]),
            "{context}: {key} {} != {}",
            got[key],
            expected[key]
        );
    }
    let empty = serde_json::Map::new();
    let got_t = got["tables"].as_object().unwrap_or(&empty);
    let exp_t = expected["tables"].as_object().unwrap_or(&empty);
    let got_names: Vec<&String> = got_t.keys().collect();
    let exp_names: Vec<&String> = exp_t.keys().collect();
    assert_eq!(got_names, exp_names, "{context}: tabelas diferentes");
    for (name, exp) in exp_t {
        let g = &got_t[name];
        assert!(
            json_eq(&g["columns"], &exp["columns"]),
            "{context}: colunas de {name}: {} != {}",
            g["columns"],
            exp["columns"]
        );
        let (gr, er) = (
            g["rows"].as_array().cloned().unwrap_or_default(),
            exp["rows"].as_array().cloned().unwrap_or_default(),
        );
        for (i, (a, b)) in gr.iter().zip(&er).enumerate() {
            assert!(
                json_eq(a, b),
                "{context}: {name} linha {i}:\n  obtido   {a}\n  esperado {b}"
            );
        }
        assert_eq!(gr.len(), er.len(), "{context}: {name}: número de linhas");
    }
    panic!("{context}: retratos diferentes");
}

/// A primeira diferença entre dois retratos (pela regra do README), em uma linha; `None` se são iguais. Para quem
/// junta divergências em vez de parar na primeira (o executor dos roteiros).
pub fn dump_difference(got: &Value, expected: &Value) -> Option<String> {
    if json_eq(got, expected) {
        return None;
    }
    for key in ["userVersion", "applicationId"] {
        if !json_eq(&got[key], &expected[key]) {
            return Some(format!(
                "{key}: obtido {} esperado {}",
                got[key], expected[key]
            ));
        }
    }
    let empty = serde_json::Map::new();
    let got_t = got["tables"].as_object().unwrap_or(&empty);
    let exp_t = expected["tables"].as_object().unwrap_or(&empty);
    let got_names: Vec<&String> = got_t.keys().collect();
    let exp_names: Vec<&String> = exp_t.keys().collect();
    if got_names != exp_names {
        return Some(format!(
            "tabelas: obtido {got_names:?} esperado {exp_names:?}"
        ));
    }
    for (name, exp) in exp_t {
        let g = &got_t[name];
        if !json_eq(&g["columns"], &exp["columns"]) {
            return Some(format!(
                "colunas de {name}: obtido {} esperado {}",
                g["columns"], exp["columns"]
            ));
        }
        let none = Vec::new();
        let gr = g["rows"].as_array().unwrap_or(&none);
        let er = exp["rows"].as_array().unwrap_or(&none);
        for (i, (a, b)) in gr.iter().zip(er).enumerate() {
            if !json_eq(a, b) {
                return Some(format!("{name} linha {i}: obtido {a} esperado {b}"));
            }
        }
        if gr.len() != er.len() {
            return Some(format!(
                "{name}: {} linhas, esperado {}",
                gr.len(),
                er.len()
            ));
        }
    }
    Some("retratos diferentes".to_string())
}

/// Uma pasta nova no temporário do sistema, apagada (com o que tiver dentro) ao cair.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> TempDir {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!(
            "grao-test-{tag}-{}-{nanos}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).expect("criar pasta temporária");
        TempDir(long_path(dir))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    /// Copia `conformance/files/<rel>` para dentro da pasta, com o nome dado.
    pub fn copy_fixture(&self, rel: &str, name: &str) -> PathBuf {
        let to = self.0.join(name);
        std::fs::copy(conformance_dir().join("files").join(rel), &to)
            .unwrap_or_else(|e| panic!("copiar {rel}: {e}"));
        to
    }
}

/// O caminho com os nomes longos. O TEMP do Windows pode vir com nomes curtos 8.3 (nos executores do GitHub, a
/// pasta do perfil aparece como `RUNNER~1`), e o app compara a pasta dos dados (resolvida, com os nomes longos) com um destino
/// cuja pasta ainda não existe (que fica como veio): com o `{{DATA}}` em nomes curtos o roteiro diverge. A pasta
/// dos dados de verdade vem do sistema já com os nomes longos, como nos roteiros gravados.
fn long_path(dir: PathBuf) -> PathBuf {
    let Ok(real) = std::fs::canonicalize(&dir) else {
        return dir;
    };
    // No Windows o `canonicalize` devolve `\\?\C:\...`; fica o caminho comum quando há letra de unidade.
    match real.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        Some(_) => dir,
        None => real,
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
