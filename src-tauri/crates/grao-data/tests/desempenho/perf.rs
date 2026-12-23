//! Guardas de volume: o número de comandos SQL de cada leitura, da geração das recorrências, da planilha e do
//! backup não cresce com o número de linhas (nem de recorrências). É o porte da intenção dos testes de volume do
//! TypeScript do 0.2 (em Electron), que saíram em `8475eb0`: `tests/main/perf-cards.test.ts`,
//! `tests/main/repo/cards.test.ts` ("uma consulta só, com 40 ou com 4.000 linhas"),
//! `tests/main/repo/recurrences.test.ts` ("poucas consultas para 3 ou 300 recorrências", "cursor quebrado … sem
//! custo a mais"), `tests/main/repo/transactions.test.ts` ("paginação: 1.200"), `tests/main/backup/csv.test.ts`
//! ("10.000 lançamentos … dentro do limite") e `tests/main/backup/backup-v1.test.ts` ("50.000 lançamentos …
//! linha por linha").
//!
//! Como conta: a conexão de teste tem o `trace_v2` do SQLite (`SQLITE_TRACE_STMT`), que avisa cada comando que
//! começa a rodar; os avisos de gatilho (texto `-- …`) não entram. O TS contava as chamadas a `get`/`all`/`run`
//! (e `exec`, em dois testes) do `Db`, sem o `BEGIN`/`SAVEPOINT`/`COMMIT`/`RELEASE` do `transaction`: aqui
//! [`Stmts::data`] tira esses comandos de controle e é o número comparável ao do TS; [`Stmts::all`] é o total.
//! Nada disso está no código de produção: o contador só existe nesta conexão de teste.
//!
//! O tempo: cada teste de volume tem UM limite de relógio folgado (dezenas de vezes o medido), que não falha numa
//! máquina carregada; o que guarda o desenho é a contagem.

use grao_data::backup::csv::transactions_csv;
use grao_data::backup::export::export_backup;
use grao_data::clock::{FixedClock, LocalNow};
use grao_data::core::cycle::invoice_month_for;
use grao_data::db::connection::{node_defaults, Db};
use grao_data::db::migrate::{migrate, migrations};
use grao_data::ipc::handlers::call_data;
use grao_data::repo::cards::ensure_invoice;
use grao_data::repo::recurrences::generate_due;
use grao_data::shared::dates::add_days;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Os comandos que rodaram numa medida, na ordem.
#[derive(Debug, Default, Clone)]
struct Stmts(Vec<String>);

impl Stmts {
    /// Todos, inclusive o controle de transação.
    fn all(&self) -> usize {
        self.0.len()
    }

    /// Sem `BEGIN`/`COMMIT`/`ROLLBACK`/`SAVEPOINT`/`RELEASE`: o que o TS contava.
    fn data(&self) -> usize {
        self.0.iter().filter(|s| !is_control(s)).count()
    }
}

fn is_control(sql: &str) -> bool {
    let head = sql.trim_start().to_ascii_uppercase();
    ["BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE"]
        .iter()
        .any(|k| head.starts_with(k))
}

/// O registro do `trace_v2` da conexão de teste.
#[derive(Clone, Default)]
struct Counter(Arc<Mutex<Vec<String>>>);

impl Counter {
    /// Roda `f` e devolve o resultado e os comandos que ele rodou.
    fn measure<T>(&self, f: impl FnOnce() -> T) -> (T, Stmts) {
        self.0.lock().unwrap().clear();
        let out = f();
        let got = std::mem::take(&mut *self.0.lock().unwrap());
        (out, Stmts(got))
    }
}

/// `:memory:` com as opções do app (`openDb(':memory:')`: as do `node:sqlite` e `foreign_keys = ON`), migrado, e
/// com o contador ligado.
fn counted_db() -> (Db, Counter) {
    let mut conn = Connection::open_in_memory().unwrap();
    let counter = Counter::default();
    let log = counter.0.clone();
    conn.trace_v2(
        TraceEventCodes::SQLITE_TRACE_STMT,
        Some(move |e: TraceEvent<'_>| {
            if let TraceEvent::Stmt(_, sql) = e {
                // Subprograma de gatilho: o mesmo comando, não um novo.
                if !sql.starts_with("--") {
                    log.lock().unwrap().push(sql.to_string());
                }
            }
        }),
    )
    .unwrap();
    node_defaults(&conn).unwrap();
    let db = Db::from_connection(conn);
    db.exec("PRAGMA foreign_keys = ON").unwrap();
    migrate(&db, migrations()).unwrap();
    (db, counter)
}

const TODAY: &str = "2026-12-15";

/// O valor de um canal: o `value` do envelope nos canais seguros, o próprio valor nos simples.
fn call(db: &Db, clock: &FixedClock, channel: &str, args: Value) -> Value {
    let args = args.as_array().cloned().unwrap_or_default();
    let v = call_data(Some(db), clock, channel, &args)
        .unwrap_or_else(|e| panic!("{channel} rejeitou: {e}"));
    match v.get("ok") {
        Some(Value::Bool(true)) => v.get("value").cloned().unwrap_or(Value::Null),
        Some(Value::Bool(false)) => panic!("{channel} recusou: {v}"),
        _ => v,
    }
}

fn id_of(v: &Value) -> i64 {
    v["id"].as_i64().unwrap()
}

fn category(db: &Db, name: &str, kind: &str) -> i64 {
    db.conn()
        .query_row(
            "SELECT id FROM categories WHERE name = ? AND kind = ?",
            [name, kind],
            |r| r.get(0),
        )
        .unwrap()
}

/// O cenário de `perf-cards.test.ts`, com `scale` = 1 para 6.000 lançamentos de conta e 4.000 de cartão (24 meses
/// até 15/12/2026, dois cartões) e um mês de novembro com 10.000 pagos; `scale` = 100 dá 60 + 40 + 100. Nos dois
/// tamanhos: as mesmas contas, cartões, faturas (24 meses × 2) e recorrências, 25 compras em 12 parcelas e um
/// pagamento de fatura (de `csv.test.ts`). Só o número de linhas muda (531 ou 20.331).
struct Env {
    db: Db,
    counter: Counter,
    clock: FixedClock,
    card: i64,
    rows: i64,
}

fn perf_env(scale: i64) -> Env {
    let (db, counter) = counted_db();
    let clock = FixedClock::at("2026-12-15T12:00:00").unwrap();
    let c = |ch: &str, args: Value| call(&db, &clock, ch, args);
    let conta = id_of(&c(
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
    ));
    let mercado = category(&db, "Mercado", "despesa");
    let salario = category(&db, "Salário", "receita");
    let card_input = |name: &str, closing: i64, due: i64| {
        json!([{ "name": name, "limitCents": 800_000, "closingDay": closing, "dueDay": due,
                 "payAccountId": conta, "artKey": null }])
    };
    let nubank = id_of(&c("grao:cards.create", card_input("Nubank", 10, 20)));
    let inter = id_of(&c("grao:cards.create", card_input("Inter", 28, 5)));
    let cards = [(nubank, 10), (inter, 28)];
    let start = "2024-12-16";
    db.transaction(|| -> rusqlite::Result<()> {
        // As faturas dos 24 meses existem nos dois tamanhos.
        for (id, closing) in cards {
            for d in 0..730 {
                let month = invoice_month_for(&add_days(start, d), closing, &[]);
                ensure_invoice(&db, id, &month).unwrap();
            }
        }
        for i in 0..6_000 / scale {
            let status = if i % 50 == 0 { "pendente" } else { "pago" };
            db.run(
                "INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
                 VALUES ('despesa', ?, ?, ?, ?, ?, 'Compra', '')",
                rusqlite::params![status, add_days(start, i % 730), 1_000 + (i % 97), conta, mercado],
            )?;
        }
        for i in 0..4_000 / scale {
            let (card, closing) = cards[(i % 2) as usize];
            let date = add_days(start, (i * 7) % 730);
            let inv = ensure_invoice(&db, card, &invoice_month_for(&date, closing, &[])).unwrap();
            db.run(
                "INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, category_id, description, notes)
                 VALUES ('despesa', 'pago', ?, ?, ?, ?, ?, 'Cartão', '')",
                rusqlite::params![date, 500 + (i % 53), card, inv.id, mercado],
            )?;
        }
        // O mês cheio do terceiro teste de `perf-cards`: 10.000 pagos em novembro.
        for i in 0..10_000 / scale {
            let receita = i % 10 == 0;
            db.run(
                "INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
                 VALUES (?, 'pago', ?, ?, ?, ?, 'Mês cheio', '')",
                rusqlite::params![
                    if receita { "receita" } else { "despesa" },
                    add_days("2026-11-01", i % 30),
                    100 + (i % 7),
                    conta,
                    if receita { salario } else { mercado }
                ],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let recurrence = |account: i64, description: &str, unit: &str, start: &str, auto: bool| {
        json!([{ "kind": "despesa", "accountId": account, "cardId": null, "destAccountId": null,
                 "categoryId": mercado, "description": description, "notes": "", "unit": unit, "every": 1,
                 "startDate": start, "endDate": null, "auto": auto, "amountCents": 150_000 }])
    };
    c(
        "grao:recurrences.create",
        recurrence(conta, "Aluguel", "mes", "2026-01-05", false),
    );
    // Uma bloqueada (conta arquivada) e uma quebrada (cursor estragado): a leitura continua barata com elas.
    let velha = id_of(&c(
        "grao:accounts.create",
        json!([{ "name": "Velha", "type": "corrente", "initialBalanceCents": 0 }]),
    ));
    c(
        "grao:recurrences.create",
        recurrence(velha, "Bloqueada", "dia", "2026-12-01", true),
    );
    c("grao:accounts.update", json!([velha, { "archived": true }]));
    let quebrada = id_of(&c(
        "grao:recurrences.create",
        recurrence(conta, "Quebrada", "semana", "2026-12-01", true),
    ));
    db.exec(&format!(
        "PRAGMA ignore_check_constraints = ON; UPDATE recurrences SET generated_through = 'zzz' WHERE id = {quebrada}; PRAGMA ignore_check_constraints = OFF"
    ))
    .unwrap();
    // As 25 compras parceladas em 12 e um pagamento de fatura de `csv.test.ts`, nos dois tamanhos.
    for i in 0..25 {
        c(
            "grao:transactions.create",
            json!([{ "kind": "despesa", "status": "pago", "date": add_days("2025-01-01", i * 20),
                     "amountCents": 12_000, "accountId": null, "cardId": cards[(i % 2) as usize].0,
                     "destAccountId": null, "categoryId": mercado, "description": "Parcelada", "notes": "",
                     "tags": [], "installments": 12 }]),
        );
    }
    let novembro = ensure_invoice(&db, nubank, "2026-11").unwrap().id;
    c(
        "grao:cards.pay",
        json!([{ "cardId": nubank, "invoiceId": novembro, "accountId": conta, "amountCents": 1_000,
                 "date": "2026-11-25" }]),
    );
    let rows: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap();
    Env {
        db,
        counter,
        clock,
        card: nubank,
        rows,
    }
}

/// Uma linha da tabela de medidas: o caminho, os comandos (de dados e todos) e o tempo.
#[derive(Debug, Clone)]
struct Measure {
    path: &'static str,
    data: usize,
    all: usize,
    ms: f64,
    out: Value,
}

fn measure_paths(env: &Env) -> Vec<Measure> {
    let Env {
        db, counter, clock, ..
    } = env;
    // Aquece: a primeira leitura põe a geração em dia (a partir daí cada leitura só confere).
    call(db, clock, "grao:dashboard.get", json!(["mes", TODAY]));
    let mut out = Vec::new();
    let mut m = |path: &'static str, f: &dyn Fn() -> Value| {
        let t0 = Instant::now();
        let (v, s) = counter.measure(f);
        out.push(Measure {
            path,
            data: s.data(),
            all: s.all(),
            ms: t0.elapsed().as_secs_f64() * 1000.0,
            out: v,
        });
    };
    let total = env.rows;
    m("geração já em dia", &|| {
        json!(generate_due(db, "2026-12-15"))
    });
    m("dashboard.get mes", &|| {
        call(db, clock, "grao:dashboard.get", json!(["mes", TODAY]))
    });
    m("dashboard.get semana", &|| {
        call(db, clock, "grao:dashboard.get", json!(["semana", TODAY]))
    });
    m("cards.list", &|| {
        call(db, clock, "grao:cards.list", json!([]))
    });
    m("cards.invoices", &|| {
        call(db, clock, "grao:cards.invoices", json!([env.card]))
    });
    m("cards.previewPayment", &|| {
        call(
            db,
            clock,
            "grao:cards.previewPayment",
            json!([env.card, 10_000, TODAY]),
        )
    });
    m("calendar.get", &|| {
        call(
            db,
            clock,
            "grao:calendar.get",
            json!(["2026-11-29", "2027-01-09"]),
        )
    });
    m("calendar.get com dias", &|| {
        call(
            db,
            clock,
            "grao:calendar.get",
            json!(["2026-10-25", "2026-12-05", { "days": true }]),
        )
    });
    m("transactions.list última página", &|| {
        call(
            db,
            clock,
            "grao:transactions.list",
            json!([{ "limit": 100, "offset": total - 100 }]),
        )
    });
    m("transactions.list busca", &|| {
        call(
            db,
            clock,
            "grao:transactions.list",
            json!([{ "search": "cartão", "limit": 100 }]),
        )
    });
    m("transactions.daySums", &|| {
        call(
            db,
            clock,
            "grao:transactions.daySums",
            json!(["2026-10-25", "2026-12-05"]),
        )
    });
    m("accounts.list", &|| {
        call(db, clock, "grao:accounts.list", json!([]))
    });
    m("recurrences.list", &|| {
        call(db, clock, "grao:recurrences.list", json!([]))
    });
    m("categories.list", &|| {
        call(db, clock, "grao:categories.list", json!([]))
    });
    m("tags.listWithUsage", &|| {
        call(db, clock, "grao:tags.listWithUsage", json!([]))
    });
    m("planilha (transactionsCsv)", &|| {
        json!(transactions_csv(db).unwrap().len())
    });
    out
}

fn show(a: &[Measure], b: &[Measure], sizes: (i64, i64)) {
    eprintln!(
        "linhas: {} / {}  (comandos de dados e todos; tempo, build de teste)",
        sizes.0, sizes.1
    );
    for (x, y) in a.iter().zip(b) {
        eprintln!(
            "  {:<34} {:>4} {:>4} | {:>4} {:>4} | {:>8.1} ms {:>8.1} ms",
            x.path, x.data, x.all, y.data, y.all, x.ms, y.ms
        );
    }
}

/// `perf-cards.test.ts` inteiro: com 531 ou com 20.331 lançamentos (6.000 em conta, 4.000 em dois cartões, um
/// mês de 10.000 pagos, 25 parceladas e um pagamento), cada leitura roda os MESMOS comandos. O TS só media o
/// tempo das leituras (painel < 1,5 s, cartões e calendário < 300 ms, planilha < 1,5 s); aqui a contagem é a
/// guarda, com um limite de relógio folgado para o conjunto.
#[test]
fn leituras_fazem_os_mesmos_comandos_com_531_ou_20_331_lancamentos() {
    let small = perf_env(100);
    let big = perf_env(1);
    let a = measure_paths(&small);
    let t0 = Instant::now();
    let b = measure_paths(&big);
    let elapsed = t0.elapsed();
    show(&a, &b, (small.rows, big.rows));
    eprintln!(
        "  tempo total das leituras com {} linhas: {elapsed:?}",
        big.rows
    );
    for (x, y) in a.iter().zip(&b) {
        assert_eq!(
            (x.data, x.all),
            (y.data, y.all),
            "{}: os comandos crescem com as linhas",
            x.path
        );
    }
    let at = |ms: &[Measure], path: &str| ms.iter().find(|m| m.path == path).unwrap().clone();
    // O limite de cada caminho: o medido em 2026-12-08 (que não pode crescer sem alguém olhar).
    for (path, bound) in BOUNDS {
        let m = at(&b, path);
        assert!(
            m.all <= *bound,
            "{path}: {} comandos, o limite é {bound}",
            m.all
        );
    }
    // O que o TS conferia além do tempo.
    let dash = at(&b, "dashboard.get mes").out;
    assert!(dash["cardsOwedCents"].as_i64().unwrap() > 0);
    assert_eq!(at(&b, "cards.list").out.as_array().unwrap().len(), 2);
    assert!(!at(&b, "calendar.get").out.as_array().unwrap().is_empty());
    let days = at(&b, "calendar.get com dias").out;
    let days = days.as_array().unwrap();
    assert!(days.iter().filter(|i| i["type"] == "dia").count() <= 42);
    assert!(
        days.len() < 400,
        "um total por dia, não uma linha por lançamento"
    );
    let page = at(&b, "transactions.list última página").out;
    assert_eq!(page["total"].as_i64(), Some(big.rows));
    assert_eq!(page["rows"].as_array().unwrap().len(), 100);
    // A planilha: cabeçalho, uma linha por lançamento e o fim (`csv.test.ts`).
    let csv = transactions_csv(&big.db).unwrap();
    assert_eq!(csv.split("\r\n").count() as i64, big.rows + 2);
    let flows = grao_data::repo::cards::card_flows(&big.db, TODAY).unwrap();
    assert!(flows.len() <= 2 * 26 * 2);
    // Folgado: medido ~1,3 s no build de teste (sem otimização); o TS pedia 1,5 s só para o painel.
    assert!(
        elapsed < Duration::from_secs(60),
        "leituras com {} linhas levaram {elapsed:?}",
        big.rows
    );
}

/// Os comandos de cada caminho com o cenário de [`perf_env`], medidos em 2026-12-08 (iguais nos dois tamanhos).
/// Nenhum caminho de leitura abre transação: dados = todos.
const BOUNDS: &[(&str, usize)] = &[
    ("geração já em dia", 2),
    ("dashboard.get mes", 28), // +1 em 2026-12-11: as contas guardadas (`account_plans`); +1 em 2026-12-22: as caixinhas do CDI
    ("dashboard.get semana", 28),
    ("cards.list", 10),
    // 7 desde as pessoas (migração 3): a parte de terceiros de cada fatura, uma consulta.
    ("cards.invoices", 7),
    ("cards.previewPayment", 4),
    ("calendar.get", 19),
    ("calendar.get com dias", 20),
    ("transactions.list última página", 5),
    ("transactions.list busca", 4),
    ("transactions.daySums", 3),
    ("accounts.list", 5),
    ("recurrences.list", 10),
    ("categories.list", 1),
    ("tags.listWithUsage", 1),
    // 9 desde as pessoas (migração 3): uma consulta a mais, a dos nomes da coluna `pessoa`.
    ("planilha (transactionsCsv)", 9),
];

/// O `makeEnv` de `tests/main/repo/fixtures.ts`, só com o que as guardas usam: o banco contado, um relógio, a
/// conta e o cartão Nubank (fecha 10, vence 20).
struct Small {
    db: Db,
    counter: Counter,
    clock: FixedClock,
    conta: i64,
    cartao: i64,
    mercado: i64,
}

fn small_env() -> Small {
    let (db, counter) = counted_db();
    let clock = FixedClock::at("2026-12-01T12:00:00").unwrap();
    let conta = id_of(&call(
        &db,
        &clock,
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
    ));
    let cartao = id_of(&call(
        &db,
        &clock,
        "grao:cards.create",
        json!([{ "name": "Nubank", "limitCents": 500_000, "closingDay": 10, "dueDay": 20,
                 "payAccountId": conta, "artKey": null }]),
    ));
    let mercado = category(&db, "Mercado", "despesa");
    Small {
        db,
        counter,
        clock,
        conta,
        cartao,
        mercado,
    }
}

impl Small {
    /// Um canal com "hoje" = `today`.
    fn at(&self, today: &str, channel: &str, args: Value) -> Value {
        self.clock.set(&format!("{today}T12:00:00")).unwrap();
        call(&self.db, &self.clock, channel, args)
    }

    /// `createRecurrence(db, { ...internet, description, startDate }, today)` de `recurrences.test.ts`.
    fn internet(&self, description: &str, start: &str, today: &str) -> i64 {
        let cat = category(&self.db, "Internet e telefone", "despesa");
        id_of(&self.at(
            today,
            "grao:recurrences.create",
            json!([{ "kind": "despesa", "accountId": self.conta, "cardId": null, "destAccountId": null,
                     "categoryId": cat, "description": description, "notes": "", "unit": "mes", "every": 1,
                     "startDate": start, "endDate": null, "auto": true, "amountCents": 9_990 }]),
        ))
    }

    fn generate(&self, today: &str) -> (usize, Stmts) {
        self.counter.measure(|| generate_due(&self.db, today))
    }
}

/// `recurrences.test.ts` > "nada a fazer custa poucas consultas, as mesmas para 3 ou 300 recorrências".
/// O TS: em dia, ≤ 2 consultas e as mesmas para 3 ou 300; primeira passada de um dia novo sem cobrança, uma
/// escrita de cursor por recorrência mais 6; com 300 cobranças, mais 3 por cobrança. Aqui os mesmos números de
/// comandos de dados, e o controle de transação à parte (cada recorrência devida roda na sua transação: `BEGIN` e
/// `COMMIT`, 2 por recorrência devida).
#[test]
fn geracao_com_3_ou_300_recorrencias() {
    let env = small_env();
    for k in 0..3 {
        env.internet(&format!("R{k}"), "2026-12-05", "2027-01-10");
    }
    let (n, few) = env.generate("2027-01-10");
    assert_eq!(n, 0);
    for k in 3..300 {
        env.internet(&format!("R{k}"), "2027-01-02", "2027-01-10");
    }
    let (n, many) = env.generate("2027-01-10");
    assert_eq!(n, 0);
    eprintln!(
        "em dia: 3 → {:?}, 300 → {:?}",
        (few.data(), few.all()),
        (many.data(), many.all())
    );
    assert!(few.data() <= 2);
    assert_eq!((many.data(), many.all()), (few.data(), few.all()));
    // Primeira passada de um dia novo: uma escrita de cursor por recorrência, mais seis.
    let (n, no_charge) = env.generate("2027-01-11");
    assert_eq!(n, 0);
    eprintln!(
        "dia novo sem cobrança, 300: {:?}",
        (no_charge.data(), no_charge.all())
    );
    assert_eq!(no_charge.data(), 300 + 6);
    assert_eq!(no_charge.all(), 300 + 6 + 2 * 300);
    for k in 0..300 {
        env.internet(&format!("S{k}"), "2027-01-12", "2027-01-11");
    }
    let t0 = Instant::now();
    let (n, charging) = env.generate("2027-01-12");
    let elapsed = t0.elapsed();
    assert_eq!(n, 300);
    eprintln!(
        "300 cobranças entre 600: {:?} em {elapsed:?}",
        (charging.data(), charging.all())
    );
    assert_eq!(charging.data(), 300 + 300 * 3 + 6);
    assert_eq!(charging.all(), 300 + 300 * 3 + 6 + 2 * 600);
    // Folgado: medido em milissegundos.
    assert!(elapsed < Duration::from_secs(30), "{elapsed:?}");
}

/// `recurrences.list` (e a geração que ela faz antes), o painel e o calendário com 3 ou 300 recorrências: os
/// mesmos comandos.
#[test]
fn leituras_com_3_ou_300_recorrencias() {
    let measure = |count: usize| {
        let env = small_env();
        for k in 0..count {
            env.internet(&format!("R{k}"), "2026-12-05", "2027-01-10");
        }
        env.at("2027-01-10", "grao:recurrences.list", json!([]));
        let (list, s) = env
            .counter
            .measure(|| env.at("2027-01-10", "grao:recurrences.list", json!([])));
        assert_eq!(list.as_array().unwrap().len(), count);
        // O painel e o calendário projetam as recorrências: também não podem consultar uma a uma.
        let (_, dash) = env.counter.measure(|| {
            env.at(
                "2027-01-10",
                "grao:dashboard.get",
                json!(["mes", "2027-01-10"]),
            )
        });
        let (agenda, cal) = env.counter.measure(|| {
            env.at(
                "2027-01-10",
                "grao:calendar.get",
                json!(["2027-01-05", "2027-02-14"]),
            )
        });
        assert!(agenda.as_array().unwrap().len() >= count);
        [
            (s.data(), s.all()),
            (dash.data(), dash.all()),
            (cal.data(), cal.all()),
        ]
    };
    let (few, many) = (measure(3), measure(300));
    eprintln!("recurrences.list, dashboard.get, calendar.get: 3 → {few:?}, 300 → {many:?}");
    assert_eq!(few, many);
}

/// `recurrences.test.ts` > "cursor quebrado: avisado no log uma vez só e sem custo a mais nas leituras": duas
/// gerações em dia, com três recorrências boas e uma de cursor estragado, custam 4 consultas (2 cada).
#[test]
fn cursor_quebrado_sem_custo_a_mais() {
    let env = small_env();
    for k in 0..3 {
        env.internet(&format!("R{k}"), "2026-12-05", "2027-01-10");
    }
    let r = env.internet("Quebrada", "2026-12-05", "2027-01-10");
    env.db
        .exec(&format!(
            "PRAGMA ignore_check_constraints = ON; UPDATE recurrences SET generated_through = 'quebrado-uma-vez' WHERE id = {r}; PRAGMA ignore_check_constraints = OFF"
        ))
        .unwrap();
    let (_, s) = env.counter.measure(|| {
        generate_due(&env.db, "2027-01-10");
        generate_due(&env.db, "2027-01-10")
    });
    assert_eq!((s.data(), s.all()), (4, 4));
}

/// `cards.test.ts` > "uma consulta só, com 40 ou com 4.000 linhas": as somas das faturas e os fluxos dos cartões
/// são duas consultas (uma cada), com 40 ou com 4.000 compras.
#[test]
fn somas_dos_cartoes_uma_consulta_com_40_ou_4000_linhas() {
    use grao_data::repo::cards::{card_flows, invoice_sums};
    let env = small_env();
    let fill = |n: i64| {
        env.db
            .transaction(|| -> rusqlite::Result<()> {
                let invs: Vec<_> = (1..=12)
                    .map(|k| ensure_invoice(&env.db, env.cartao, &format!("2027-{k:02}")).unwrap())
                    .collect();
                for i in 0..n {
                    let inv = &invs[(i % 12) as usize];
                    env.db.run(
                        "INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, category_id) VALUES ('despesa', 'pago', ?, 100, ?, ?, ?)",
                        rusqlite::params![format!("{}-01", inv.close_month), env.cartao, inv.id, env.mercado],
                    )?;
                }
                Ok(())
            })
            .unwrap();
    };
    let measure = || {
        let t0 = Instant::now();
        let ((total, flows), s) = env.counter.measure(|| {
            let sums = invoice_sums(&env.db, env.cartao, "2027-06-15").unwrap();
            let flows = card_flows(&env.db, "2027-06-15").unwrap();
            (
                sums.iter().map(|x| x.purchases_cents).sum::<i64>(),
                flows.iter().map(|f| f.cents).sum::<i64>(),
            )
        });
        (s.all(), total, flows, t0.elapsed())
    };
    fill(40);
    let small = measure();
    fill(3_960);
    let big = measure();
    assert_eq!((small.0, small.1, small.2), (2, 4_000, 4_000));
    assert_eq!((big.0, big.1, big.2), (2, 400_000, 400_000));
    // O TS pedia < 500 ms.
    assert!(big.3 < Duration::from_secs(10), "{:?}", big.3);
}

/// `transactions.test.ts` > "paginação: 1.200 lançamentos, página de 100, total certo", com a contagem: a mesma
/// página custa os mesmos comandos com 120 ou com 1.200 lançamentos.
#[test]
fn paginacao_com_120_ou_1200_lancamentos() {
    let measure = |n: i64| {
        let env = small_env();
        env.db
            .transaction(|| -> rusqlite::Result<()> {
                for i in 0..n {
                    env.at(
                        "2026-12-01",
                        "grao:transactions.create",
                        json!([{ "kind": "despesa", "status": "pago", "date": "2026-12-01", "amountCents": 1500,
                                 "accountId": env.conta, "cardId": null, "destAccountId": null,
                                 "categoryId": env.mercado, "description": format!("n{i}"), "notes": "",
                                 "tags": [] }]),
                    );
                }
                Ok(())
            })
            .unwrap();
        let (page, s) = env.counter.measure(|| {
            env.at(
                "2026-12-01",
                "grao:transactions.list",
                json!([{ "limit": 100, "offset": n - 100 }]),
            )
        });
        assert_eq!(page["total"].as_i64(), Some(n));
        assert_eq!(page["rows"].as_array().unwrap().len(), 100);
        (s.data(), s.all())
    };
    let (few, many) = (measure(120), measure(1_200));
    eprintln!("página de 100: 120 → {few:?}, 1.200 → {many:?}");
    assert_eq!(few, many);
}

/// Exportar o backup lê o banco com os mesmos comandos, pequeno ou grande.
#[test]
fn exportar_com_531_ou_20_331_lancamentos() {
    let dir = std::env::temp_dir().join(format!("grao-perf-export-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let now = LocalNow::parse("2026-12-15T12:00:00").unwrap();
    let measure = |env: &Env, name: &str| {
        let dest = dir.join(name);
        let (r, s) = env.counter.measure(|| export_backup(&env.db, &dest, &now));
        r.unwrap();
        (s.data(), s.all())
    };
    let few = measure(&perf_env(100), "pequeno.grao");
    let many = measure(&perf_env(1), "grande.grao");
    let _ = std::fs::remove_dir_all(&dir);
    eprintln!("exportar: {few:?} / {many:?}");
    assert_eq!(few, many);
}

/// `backup-v1.test.ts` > "50.000 lançamentos: importa dentro do limite, lendo linha por linha". A importação abre
/// conexões próprias (o arquivo, o banco novo), que o contador desta suíte não alcança: a guarda é o resultado
/// certo e um limite de relógio folgado, e o "linha por linha" é o desenho de `backup/rebuild.rs::copy_table`
/// (um `SELECT` percorrido e um `INSERT` preparado uma vez por tabela). O tempo com 5.000 sai no log para
/// comparar (cresce com as linhas, não com o quadrado delas).
#[test]
fn importar_50_000_lancamentos_linha_por_linha() {
    use grao_data::backup::import::import_backup;
    let now = LocalNow::parse("2026-12-15T12:00:00").unwrap();
    let run = |n: i64| {
        let dir = std::env::temp_dir().join(format!("grao-perf-import-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("vivo")).unwrap();
        let file = dir.join("grande.grao");
        {
            let db = Db::open(&dir.join("grande.db")).unwrap();
            migrate(&db, migrations()).unwrap();
            db.exec("INSERT INTO accounts (name, type) VALUES ('Conta', 'corrente'); INSERT INTO tags (name) VALUES ('casa')")
                .unwrap();
            db.transaction(|| -> rusqlite::Result<()> {
                for i in 0..n {
                    db.run(
                        "INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
                         VALUES ('despesa', 'pago', ?, ?, 1, 1, 'Compra do dia com uma descrição comprida', '')",
                        rusqlite::params![format!("2026-{:02}-{:02}", (i % 12) + 1, (i % 28) + 1), 100 + (i % 997)],
                    )?;
                    if i % 5 == 0 {
                        db.run(
                            "INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, 1)",
                            [i + 1],
                        )?;
                    }
                }
                Ok(())
            })
            .unwrap();
            export_backup(&db, &file, &now).unwrap();
            db.close().unwrap();
        }
        let live = dir.join("vivo").join("grao.db");
        {
            let db = Db::open(&live).unwrap();
            migrate(&db, migrations()).unwrap();
            db.close().unwrap();
        }
        let t0 = Instant::now();
        import_backup(&live, &file, &dir.join("vivo").join("backups"), &now).unwrap();
        let elapsed = t0.elapsed();
        let db = Db::open(&live).unwrap();
        let count = |table: &str| -> i64 {
            db.conn()
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(count("transactions"), n);
        assert_eq!(count("transaction_tags"), n / 5);
        db.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        elapsed
    };
    let small = run(5_000);
    let big = run(50_000);
    eprintln!("importar: 5.000 em {small:?}, 50.000 em {big:?}");
    // O TS pedia < 10 s (com o build otimizado do node:sqlite); aqui o build de teste não é otimizado.
    assert!(big < Duration::from_secs(120), "{big:?}");
}

/// A conferência de tipos da abertura (`db::audit`): um comando por tabela conferida (8), com 531 ou com 20.331
/// lançamentos, e nada achado num banco legível.
#[test]
fn conferencia_de_tipos_da_abertura_com_531_ou_20_331_lancamentos() {
    use grao_data::db::audit::type_audit;
    let measure = |env: &Env| {
        let t0 = Instant::now();
        let (found, s) = env.counter.measure(|| type_audit(env.db.conn()).unwrap());
        assert!(found.is_empty(), "{found:?}");
        (s.all(), t0.elapsed())
    };
    let (few, t_few) = measure(&perf_env(100));
    let (many, t_many) = measure(&perf_env(1));
    eprintln!("conferência de tipos: {few} comandos em {t_few:?}; {many} comandos em {t_many:?}");
    assert_eq!((few, many), (8, 8));
    // Folgado: medido em milissegundos.
    assert!(t_many < Duration::from_secs(10), "{t_many:?}");
}

/// O tamanho do plano das caixinhas: 100 caixinhas, 2.000 aplicações e cinco anos de taxas. As telas que somam tudo
/// (a visão geral, a curva de todas, o "Meu mês" e o painel) rodam com poucos comandos, sem crescer com as
/// caixinhas nem com as aplicações.
fn invest_db(boxes: i64, lots_each: i64) -> (Db, Counter) {
    let (db, counter) = counted_db();
    db.transaction(|| -> Result<(), rusqlite::Error> {
        let c = db.conn();
        c.execute("INSERT INTO accounts (id, name, type, initial_balance_cents) VALUES (1, 'Conta', 'corrente', 0)", [])?;
        let mut day = "2021-12-22".to_string();
        while day.as_str() < "2026-12-22" {
            if grao_data::core::di::is_di_day(&day) {
                c.execute(
                    "INSERT INTO market_rates (series, date, value, unit, source, fetched_at, revision) VALUES (4389, ?, '13.65', 'PCT_AA_252', 'BCB/SGS', 'x', 1)",
                    [&day],
                )?;
            }
            day = add_days(&day, 1);
        }
        for b in 0..boxes {
            let account = 10 + b;
            c.execute("INSERT INTO accounts (id, name, type, initial_balance_cents) VALUES (?, ?, 'investimento', 0)", rusqlite::params![account, format!("Caixinha {b}")])?;
            c.execute("INSERT INTO account_plans (account_id, goal_cents, saved) VALUES (?, 1000000, 1)", [account])?;
            c.execute(
                "INSERT INTO investment_profiles (account_id, mode, product, institution, objective, liquidity, settle_days, partial, cdi_bp, cut_date, cut_tx_id, state, tax_rule, version)
           VALUES (?, 'cdi', 'cdb', '', '', 'diaria', 0, 1, 10000, '2021-12-22', 0, 'ativa', 'pf-renda-fixa-2026', 1)",
                [account],
            )?;
            for l in 0..lots_each {
                let date = add_days("2021-12-22", l * 1800 / lots_each + b % 7);
                c.execute(
                    "INSERT INTO transactions (kind, status, date, amount_cents, account_id, dest_account_id, description) VALUES ('transferencia', 'pago', ?, 10000, 1, ?, 'Aporte')",
                    rusqlite::params![date, account],
                )?;
                let tx = c.last_insert_rowid();
                c.execute(
                    "INSERT INTO investment_events (account_id, kind, state, requested_on, settled_on, amount_cents, note, reason) VALUES (?, 'aporte', 'confirmado', ?, ?, 10000, '', '')",
                    rusqlite::params![account, date, date],
                )?;
                let event = c.last_insert_rowid();
                c.execute("INSERT INTO investment_postings (transaction_id, event_id, role, linked) VALUES (?, ?, 'aporte', 0)", [tx, event])?;
                c.execute(
                    "INSERT INTO investment_lots (account_id, event_id, acquired_on, yield_start, cost_cents, base_cents, book_cents) VALUES (?, ?, ?, ?, 10000, 10000, 10000)",
                    rusqlite::params![account, event, date, date],
                )?;
                let lot = c.last_insert_rowid();
                c.execute("INSERT INTO investment_terms (lot_id, from_date, cdi_bp) VALUES (?, ?, 10000)", rusqlite::params![lot, date])?;
            }
        }
        Ok(())
    })
    .unwrap();
    (db, counter)
}

#[test]
fn caixinhas_em_volume() {
    let clock = FixedClock::at("2026-12-22T09:00:00").unwrap();
    let calls = [
        ("grao:investments.overview", json!([])),
        ("grao:investments.curve", json!([null, "tudo"])),
        ("grao:investments.detail", json!([10])),
        ("grao:month.summary", json!([])),
        ("grao:investments.alerts", json!([])),
        ("grao:dashboard.get", json!(["mes", "2026-12-22"])),
    ];
    let run = |boxes: i64, lots: i64| -> Vec<(usize, Duration)> {
        let (db, counter) = invest_db(boxes, lots);
        calls
            .iter()
            .map(|(channel, args)| {
                let start = Instant::now();
                let (got, stmts) = counter.measure(|| {
                    call_data(Some(&db), &clock, channel, args.as_array().unwrap()).unwrap()
                });
                assert_ne!(got["ok"], false, "{channel}: {got}");
                (stmts.data(), start.elapsed())
            })
            .collect()
    };
    let small = run(3, 2);
    let big = run(100, 20);
    for (((channel, _), (few, _)), (many, took)) in calls.iter().zip(&small).zip(&big) {
        println!("{channel}: {many} comandos, {took:?}");
        assert_eq!(few, many, "{channel}");
        assert!(*took < Duration::from_secs(20), "{channel}: {took:?}");
    }
}
