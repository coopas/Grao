use super::*;
use crate::clock::FixedClock;
use crate::db::connection::Db;
use crate::ipc::handlers::call_data;
use crate::repo::accounts::list_accounts;
use crate::repo::cards::list_cards;
use crate::repo::categories::list_categories;
use crate::repo::errors::AppError;
use crate::repo::recurrences::list_recurrences;
use crate::repo::settings::get_setting;
use crate::repo::tags::list_tags_with_usage;
use crate::repo::test_db::mem;
use crate::repo::transactions::{all_transactions, list_tags, list_transactions};
use crate::shared::types::TxFilter;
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
    c(
        "grao:cards.create",
        json!([{ "name": "Nubank", "limitCents": 1000, "closingDay": 10, "dueDay": 20,
                 "payAccountId": conta, "artKey": null }]),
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
        "INSERT INTO settings (key, value) VALUES ('ultimaConta', '1'), ('interno.outra', '7'), ('interno.proximoGrupoParcelas', '3')",
    )
    .unwrap();
    db
}

/// Algum leitor recusa (`Internal`) com o banco como está.
fn a_reader_refuses(db: &Db) -> bool {
    let internal = |r: Result<(), AppError>| matches!(r, Err(AppError::Internal(_)));
    [
        internal(list_accounts(db).map(drop)),
        internal(list_categories(db).map(drop)),
        internal(list_cards(db).map(drop)),
        internal(list_tags(db).map(drop)),
        internal(list_tags_with_usage(db).map(drop)),
        internal(all_transactions(db).map(drop)),
        internal(list_transactions(db, &TxFilter::default()).map(drop)),
        internal(list_recurrences(db, TODAY).map(drop)),
    ]
    .into_iter()
    .chain(
        READ_SETTINGS
            .iter()
            .map(|k| internal(get_setting(db, k).map(drop))),
    )
    .any(|x| x)
}

/// Os valores de sonda, como texto SQL (a afinidade da coluna se aplica, como numa gravação de verdade).
const PROBES: [&str; 12] = [
    "5",
    "7.0",
    "10.5",
    "-0.5",
    "1e300",
    "9007199254740993.0",
    "'abc'",
    "'5'",
    "CAST(X'41FF' AS TEXT)",
    "X'01'",
    "X'35'",
    "NULL",
];

#[test]
fn cada_sonda_reprova_no_leitor_e_na_conferencia_igual() {
    let db = rich();
    assert!(
        type_audit(db.conn()).unwrap().is_empty(),
        "o banco limpo passa"
    );
    assert!(!a_reader_refuses(&db), "e todo leitor lê");
    let mut probes = 0;
    let mut flagged = 0;
    let mut cases: Vec<(&str, &str, Option<&str>)> = Vec::new();
    for (table, _, filter, cols) in TABLES {
        for (col, _) in cols {
            if filter.is_some() {
                // `settings`: uma chave que os leitores leem e uma que não (o contador de sequência aceita tudo).
                cases.push((table, col, Some("ultimaConta")));
                cases.push((table, col, Some("interno.outra")));
            } else {
                cases.push((table, col, None));
            }
        }
    }
    db.exec("PRAGMA foreign_keys = OFF").unwrap();
    for (table, col, key) in cases {
        let target = match key {
            Some(k) => format!("key = '{k}'"),
            None => format!("rowid = (SELECT MIN(rowid) FROM {table})"),
        };
        for v in PROBES {
            db.exec("SAVEPOINT sonda").unwrap();
            let wrote = db.exec(&format!("UPDATE {table} SET {col} = {v} WHERE {target}"));
            if wrote.is_ok() {
                probes += 1;
                let audit = type_audit(db.conn()).unwrap();
                let reader = a_reader_refuses(&db);
                assert_eq!(
                    !audit.is_empty(),
                    reader,
                    "{table}.{col} = {v} ({key:?}): conferência {audit:?}, leitor recusa = {reader}"
                );
                if reader {
                    flagged += 1;
                    assert_eq!(audit.len(), 1);
                    assert_eq!(audit[0].table, table);
                }
            }
            db.exec("ROLLBACK TO sonda; RELEASE sonda").unwrap();
        }
    }
    db.exec("PRAGMA foreign_keys = ON").unwrap();
    eprintln!(
        "tipos: {probes} sondas gravadas, {flagged} recusadas pelos leitores e pela conferência"
    );
    // Sanidade: muitas sondas gravaram e uma boa parte foi recusada (e a outra parte, aceita).
    assert!(probes > 200, "{probes}");
    assert!(flagged > 50 && flagged < probes, "{flagged} de {probes}");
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
        "O arquivo de dados tem valores que o Grão não consegue ler em lançamentos (linha 12). Ele não foi apagado nem mudado: restaure uma cópia ou importe um backup."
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
    assert!(
        unreadable_detail(&two).contains("em contas (linhas 3, 4) e lançamentos (linhas 12, 57).")
    );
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
