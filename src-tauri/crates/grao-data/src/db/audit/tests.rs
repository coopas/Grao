use super::*;
use crate::clock::FixedClock;
use crate::db::connection::Db;
use crate::ipc::envelope::GENERIC;
use crate::ipc::handlers::call_data;
use crate::repo::test_db::mem;
use serde_json::{json, Value};

const TODAY: &str = "2026-12-15";

fn call(db: &Db, clock: &FixedClock, channel: &str, args: Value) -> Value {
    let args = args.as_array().cloned().unwrap_or_default();
    let v = call_data(Some(db), clock, channel, &args).unwrap();
    match v.get("ok") {
        Some(Value::Bool(true)) => v.get("value").cloned().unwrap_or(Value::Null),
        Some(Value::Bool(false)) => panic!("{channel}: {v}"),
        _ => v,
    }
}

/// Um banco com uma linha (pelo menos) em cada tabela conferida, tudo legível.
fn rich() -> Db {
    let db = mem();
    let clock = FixedClock::at("2026-12-15T12:00:00").unwrap();
    let c = |ch: &str, a: Value| call(&db, &clock, ch, a);
    let conta = c(
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
    )["id"]
        .as_i64()
        .unwrap();
    let mercado: i64 = db
        .conn()
        .query_row(
            "SELECT id FROM categories WHERE name = 'Mercado' AND kind = 'despesa'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    // Uma subcategoria e uma categoria com arte: `parent_id` e `art_key` com valor.
    db.exec(&format!(
        "UPDATE categories SET parent_id = {mercado}, art_key = 'x' WHERE id = (SELECT MIN(id) FROM categories WHERE id <> {mercado} AND kind = 'despesa')"
    ))
    .unwrap();
    let card = c(
        "grao:cards.create",
        json!([{ "name": "Nubank", "limitCents": 100000, "closingDay": 10, "dueDay": 20,
                 "payAccountId": conta, "artKey": null }]),
    )["id"]
        .as_i64()
        .unwrap();
    // No cartão: uma compra em 3 parcelas e um pagamento de fatura.
    c(
        "grao:transactions.create",
        json!([{ "kind": "despesa", "status": "pago", "date": "2026-12-03", "amountCents": 3000,
                 "accountId": null, "cardId": card, "destAccountId": null, "categoryId": mercado,
                 "description": "Fone", "notes": "nota", "tags": [], "installments": 3 }]),
    );
    let invoice: i64 = db
        .conn()
        .query_row(
            "SELECT invoice_id FROM transactions WHERE card_id = ? ORDER BY date LIMIT 1",
            [card],
            |r| r.get(0),
        )
        .unwrap();
    c(
        "grao:cards.pay",
        json!([{ "cardId": card, "invoiceId": invoice, "accountId": conta, "amountCents": 500,
                 "date": "2026-12-14" }]),
    );
    c(
        "grao:transactions.create",
        json!([{ "kind": "despesa", "status": "pago", "date": "2026-12-01", "amountCents": 1500,
                 "accountId": conta, "cardId": null, "destAccountId": null, "categoryId": mercado,
                 "description": "Padaria", "notes": "", "tags": ["casa"] }]),
    );
    c(
        "grao:recurrences.create",
        json!([{ "kind": "despesa", "accountId": conta, "cardId": null, "destAccountId": null,
                 "categoryId": mercado, "description": "Aluguel", "notes": "", "unit": "mes", "every": 1,
                 "startDate": "2026-12-20", "endDate": null, "auto": false, "amountCents": 100 }]),
    );
    db.exec(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('ultimaConta', '1'), ('interno.outra', '7'), ('interno.proximoGrupoParcelas', '3')",
    )
    .unwrap();
    db
}

/// A frase genérica, como um canal a entrega: envelope `{ ok: false, error: GENERIC }` ou rejeição com ela.
fn generic(r: &Result<Value, String>) -> bool {
    match r {
        Ok(v) => v.get("ok") == Some(&json!(false)) && v.get("error") == Some(&json!(GENERIC)),
        Err(e) => e == GENERIC,
    }
}

/// Os canais de leitura (e a planilha e a geração) que respondem a frase genérica com o banco como está.
fn generic_channels(db: &Db) -> Vec<String> {
    let clock = FixedClock::at("2026-12-15T12:00:00").unwrap();
    let card: Option<i64> = db
        .conn()
        .query_row("SELECT MIN(id) FROM cards", [], |r| r.get(0))
        .ok()
        .flatten();
    let mut calls: Vec<(&str, Value)> = vec![
        ("grao:accounts.list", json!([])),
        ("grao:categories.list", json!([])),
        ("grao:tags.list", json!([])),
        ("grao:tags.listWithUsage", json!([])),
        ("grao:transactions.list", json!([])),
        ("grao:transactions.list", json!([{ "limit": 500 }])),
        (
            "grao:transactions.daySums",
            json!(["2026-11-20", "2026-12-31"]),
        ),
        ("grao:dashboard.get", json!(["mes", TODAY])),
        ("grao:dashboard.get", json!(["semana", TODAY])),
        ("grao:calendar.get", json!(["2026-11-25", "2027-01-05"])),
        (
            "grao:calendar.get",
            json!(["2026-11-25", "2027-01-05", { "days": true }]),
        ),
        ("grao:cards.list", json!([])),
        ("grao:recurrences.list", json!([])),
    ];
    if let Some(card) = card {
        calls.push(("grao:cards.invoices", json!([card])));
        calls.push(("grao:cards.choices", json!([card, TODAY])));
        calls.push(("grao:cards.previewPayment", json!([card, 100, TODAY])));
    }
    for key in crate::shared::api::SETTING_KEYS {
        calls.push(("grao:settings.get", json!([key])));
    }
    let mut out: Vec<String> = calls
        .into_iter()
        .filter(|(ch, args)| {
            let args = args.as_array().cloned().unwrap_or_default();
            // Um pânico (uma conta que estoura, em depuração) vira a frase genérica no `Api::call`.
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                generic(&call_data(Some(db), &clock, ch, &args))
            }))
            .unwrap_or(true)
        })
        .map(|(ch, args)| format!("{ch} {args}"))
        .collect();
    // `backup.exportCsv` grava a planilha de `transactions_csv`; o canal só acrescenta o diálogo e o arquivo.
    if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        crate::backup::csv::transactions_csv(db).is_err()
    }))
    .unwrap_or(true)
    {
        out.push("planilha".to_string());
    }
    // A geração nunca responde erro (registra e segue); uma recorrência que ela não consegue gerar conta aqui.
    let mut failed = Vec::new();
    let _ = db.transaction(|| -> rusqlite::Result<()> {
        failed = crate::repo::recurrences::run_generation(db, "2027-03-15").failed;
        Err(rusqlite::Error::InvalidQuery) // desfaz
    });
    // Uma falha de restrição do SQLite (um valor de chave que deixa a recorrência sem os seus valores, por exemplo) é
    // dado incoerente entre tabelas, não tipo: o TS falha igual, e a conferência de tipos não é para isso.
    failed.retain(|(_, m)| !m.contains("constraint failed"));
    if !failed.is_empty() {
        out.push(format!("geração {failed:?}"));
    }
    out
}

/// Os valores de sonda, como texto SQL (a afinidade da coluna se aplica, como numa gravação de verdade): NULL,
/// INTEGER, REAL inteiro, REAL quebrado, inteiros além de 2^53, TEXT numérico e não numérico, TEXT que não é UTF-8,
/// BLOB.
const PROBES: [&str; 22] = [
    "NULL",
    "9223372036854775807",
    "-9223372036854775808",
    "9007199254740992",
    "-9007199254740992",
    "9007199254740991",
    "-9007199254740991",
    "99999999999",
    "100000000000",
    "-100000000000",
    "5",
    "7.0",
    "10.5",
    "-0.5",
    "1e300",
    "9007199254740993",
    "9007199254740993.0",
    "'abc'",
    "'5'",
    "CAST(X'41FF' AS TEXT)",
    "X'01'",
    "X'35'",
];

/// O valor gravado está fora dos limites que a conferência impõe de propósito, mesmo sem canal que falhe na hora:
/// inteiros além de ±(2^53−1) (a tela receberia o número arredondado; a importação recusa) e centavos além de
/// `MAX_CENTS` nas colunas somadas (perto de 2^53 a soma fica errada na tela e, com linhas bastantes, passa do
/// `i64`).
fn beyond_bounds(db: &Db, table: &str, col: &str, row: i64) -> bool {
    let Some(rule) = TABLES
        .iter()
        .find(|(t, _, _)| *t == table)
        .and_then(|(_, _, cols)| cols.iter().find(|(c, _)| *c == col))
        .map(|(_, r)| *r)
    else {
        return false;
    };
    let (min, max) = match rule {
        Rule::Int | Rule::OptInt => (-MAX_SAFE, MAX_SAFE),
        Rule::Cents(min) => (min, crate::shared::money::MAX_CENTS),
        Rule::Text | Rule::OptText => return false,
    };
    db.conn()
        .query_row(
            &format!("SELECT {col} FROM {table} WHERE rowid = {row}"),
            [],
            |r| {
                Ok(match r.get_ref(0)? {
                    rusqlite::types::ValueRef::Integer(i) => i < min || i > max,
                    rusqlite::types::ValueRef::Real(f) if f == f.trunc() => {
                        f < min as f64 || f > max as f64
                    }
                    _ => false,
                })
            },
        )
        .unwrap()
}

/// Toda coluna de toda tabela (menos as presas: a gravação fora delas é recusada pelo CHECK, e a sonda é pulada),
/// em toda linha do banco semeado, com cada valor de sonda: a conferência marca o valor EXATAMENTE quando algum
/// canal de leitura responde a frase genérica.
#[test]
fn a_conferencia_marca_exatamente_o_que_algum_canal_recusa() {
    let db = rich();
    assert!(
        type_audit(db.conn()).unwrap().is_empty(),
        "o banco limpo passa"
    );
    assert_eq!(
        generic_channels(&db),
        Vec::<String>::new(),
        "e todo canal lê"
    );
    let tables: Vec<String> = db
        .conn()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let (mut probes, mut flagged) = (0, 0);
    let mut wrong = Vec::new();
    db.exec("PRAGMA foreign_keys = OFF").unwrap();
    for table in &tables {
        let cols: Vec<String> = db
            .conn()
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let rows: Vec<i64> = db
            .conn()
            .prepare(&format!("SELECT rowid FROM {table} ORDER BY rowid"))
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        for col in &cols {
            for row in &rows {
                for v in PROBES {
                    // Numa transação do próprio `Db` (as transações de dentro, como a de cada recorrência da geração,
                    // viram SAVEPOINT), sempre desfeita no fim.
                    let _ = db.transaction(|| -> rusqlite::Result<()> {
                        let wrote = db.exec(&format!(
                            "UPDATE {table} SET {col} = {v} WHERE rowid = {row}"
                        ));
                        if wrote.is_ok() {
                            probes += 1;
                            let audit = type_audit(db.conn()).unwrap();
                            let channels = generic_channels(&db);
                            let bounds = beyond_bounds(&db, table, col, *row);
                            if !channels.is_empty() {
                                flagged += 1;
                            }
                            if audit.is_empty() != (channels.is_empty() && !bounds) {
                                wrong.push(format!(
                                    "{table}.{col} (linha {row}) = {v}: conferência {:?}, canais {channels:?}, limites {bounds}",
                                    audit.iter().map(|u| u.table).collect::<Vec<_>>()
                                ));
                            }
                        }
                        Err(rusqlite::Error::InvalidQuery) // desfaz
                    });
                }
            }
        }
    }
    db.exec("PRAGMA foreign_keys = ON").unwrap();
    eprintln!(
        "tipos: {probes} sondas gravadas, {flagged} recusadas pelos canais; {} diferenças",
        wrong.len()
    );
    assert!(
        wrong.is_empty(),
        "{}",
        wrong.join(
            "
"
        )
    );
    assert!(
        probes > 300 && flagged > 50 && flagged < probes,
        "{flagged} de {probes}"
    );
}

#[test]
fn texto_nomeia_a_tabela_e_as_linhas() {
    let one = [Unreadable {
        table: "transactions",
        word: "lançamentos",
        rows: vec![12],
    }];
    assert_eq!(
        unreadable_detail(&one),
        "O arquivo de dados tem valores que o Grão não consegue ler em lançamentos (linha 12), gravados fora do app. Ele não foi apagado nem mudado. As cópias feitas depois que esses valores entraram têm os mesmos valores: restaure uma cópia mais antiga, importe um backup ou comece do zero."
    );
    let two = [
        Unreadable {
            table: "accounts",
            word: "contas",
            rows: vec![3, 4],
        },
        Unreadable {
            table: "transactions",
            word: "lançamentos",
            rows: vec![12, 57],
        },
    ];
    assert!(unreadable_detail(&two)
        .contains("em contas (linhas 3, 4) e lançamentos (linhas 12, 57), gravados"));
}

#[test]
fn no_maximo_cinco_linhas_por_tabela() {
    let db = rich();
    let conta: i64 = db
        .conn()
        .query_row("SELECT MIN(id) FROM accounts", [], |r| r.get(0))
        .unwrap();
    for i in 0..8 {
        db.exec(&format!(
            "INSERT INTO accounts (name, type, initial_balance_cents) VALUES ('C{i}', 'corrente', 10.5)"
        ))
        .unwrap();
    }
    let found = type_audit(db.conn()).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].word, "contas");
    assert_eq!(found[0].rows, (conta + 1..conta + 6).collect::<Vec<i64>>());
}

/// Linhas que só estouram somadas. 3 lançamentos de 4×10^18 numa conta (cada um já passa de 2^53): marcados, e os
/// canais estouram. 2 000 lançamentos de 2^53−1 (cerca de 1 024 já estouram o `i64` somados): marcados pelo teto
/// dos centavos, e os canais também falham: recusa coerente. 2 000 lançamentos de `MAX_CENTS` (somam 2×10^14,
/// longe de 2^53): nada marcado e todo canal lê.
#[test]
fn linhas_que_estouram_somadas_sao_recusadas_e_as_que_cabem_leem() {
    let insert = |db: &Db, n: usize, cents: &str| {
        db.transaction(|| -> rusqlite::Result<()> {
            for _ in 0..n {
                db.exec(&format!(
                    "INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
                     SELECT 'receita', 'pago', '2026-12-01', {cents}, 1, id, 'x', '' FROM categories WHERE kind = 'receita' LIMIT 1"
                ))?;
            }
            Ok(())
        })
        .unwrap();
    };
    let db = rich();
    insert(&db, 3, "4000000000000000000");
    assert!(!type_audit(db.conn()).unwrap().is_empty());
    assert!(!generic_channels(&db).is_empty(), "somadas, estouram");

    let db = rich();
    insert(&db, 2_000, "9007199254740991");
    let found = type_audit(db.conn()).unwrap();
    assert_eq!(found[0].table, "transactions");
    assert!(
        !generic_channels(&db).is_empty(),
        "2 000 × (2^53 − 1) passam do i64 somados"
    );

    let db = rich();
    insert(&db, 2_000, &crate::shared::money::MAX_CENTS.to_string());
    assert!(type_audit(db.conn()).unwrap().is_empty());
    assert_eq!(generic_channels(&db), Vec::<String>::new());
}

/// Uma preferência da tela gravada por fora como blob vale "não gravada" (`null`): a tela usa o padrão dela. Os
/// contadores `interno.*` seguem com a leitura deles.
#[test]
fn preferencia_da_tela_que_nao_e_texto_vale_nao_gravada() {
    let db = rich();
    let clock = FixedClock::at("2026-12-15T12:00:00").unwrap();
    db.exec("UPDATE settings SET value = X'35' WHERE key = 'ultimaConta'")
        .unwrap();
    assert_eq!(
        call(&db, &clock, "grao:settings.get", json!(["ultimaConta"])),
        Value::Null
    );
    assert!(type_audit(db.conn()).unwrap().is_empty());
    db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('ultimoOnde', 'conta:1')")
        .unwrap();
    assert_eq!(
        call(&db, &clock, "grao:settings.get", json!(["ultimoOnde"])),
        json!("conta:1")
    );
}
