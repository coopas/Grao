use super::*;

#[test]
fn a_lista_do_app_e_valida_e_schema_version_e_a_maior() {
    assert_eq!(assert_migration_list(migrations()), Ok(()));
    assert_eq!(
        migrations().iter().map(|m| m.version).max(),
        Some(SCHEMA_VERSION)
    );
}

#[test]
fn frases_dos_erros_iguais_as_do_ts() {
    assert_eq!(
        MigrateError::Newer(3).to_string(),
        "Banco na versão 3, mais nova que a deste app"
    );
    assert_eq!(
        MigrateError::Foreign.to_string(),
        "O arquivo não é um banco do Grão"
    );
    let failed = MigrateError::Failed {
        version: 2,
        message: "quebrou".into(),
    };
    assert_eq!(failed.to_string(), "Falha na migração 2: quebrou");
    let none = |_: &Db| Ok(());
    let m = |version| Migration { version, up: none };
    assert_eq!(
        assert_migration_list(&[m(0)]),
        Err("Lista de migrações inválida: versão 0 não é um inteiro a partir de 1".into())
    );
}

/// A migração 3 só acrescenta tabelas, e apagar o que elas apontam não deixa linha solta nem chave quebrada.
#[test]
fn migracao_3_apaga_os_vinculos_em_cascata() {
    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    db.exec(
        "INSERT INTO accounts (id, name, type) VALUES (1, 'Conta', 'corrente');
         INSERT INTO people (id, name) VALUES (1, 'Ana'), (2, 'Bia');
         INSERT INTO transactions (id, kind, status, date, amount_cents, account_id, category_id)
           VALUES (1, 'despesa', 'pago', '2026-12-01', 100, 1, 1), (2, 'receita', 'pago', '2026-12-02', 50, 1, 27);
         INSERT INTO transaction_people VALUES (1, 1), (2, 2);
         INSERT INTO recurrences (id, kind, account_id, category_id, description, unit, every, start_date)
           VALUES (1, 'despesa', 1, 1, 'Luz', 'mes', 1, '2026-12-01');
         INSERT INTO recurrence_people VALUES (1, 1);
         INSERT INTO recurrence_rules VALUES (1, -1);
         INSERT INTO category_budgets VALUES (1, 1000);
         INSERT INTO account_plans (account_id, goal_cents) VALUES (1, 5000);
         INSERT INTO account_yields VALUES (1, '2026-12', 2);",
    )
    .unwrap();
    let n = |sql: &str| -> i64 { db.conn().query_row(sql, [], |r| r.get(0)).unwrap() };
    // A pessoa sai: os lançamentos e a conta fixa ficam, sem ela.
    db.exec("DELETE FROM people WHERE id = 1").unwrap();
    assert_eq!(n("SELECT COUNT(*) FROM transaction_people"), 1);
    assert_eq!(n("SELECT COUNT(*) FROM recurrence_people"), 0);
    assert_eq!(n("SELECT COUNT(*) FROM transactions"), 2);
    // O lançamento sai: o vínculo com a pessoa e o rendimento lançado também.
    db.exec("DELETE FROM transactions WHERE id = 2").unwrap();
    assert_eq!(n("SELECT COUNT(*) FROM transaction_people"), 0);
    assert_eq!(n("SELECT COUNT(*) FROM account_yields"), 0);
    // A conta fixa e a categoria saem: a regra do dia útil e o orçamento também.
    db.exec("DELETE FROM recurrences WHERE id = 1").unwrap();
    assert_eq!(n("SELECT COUNT(*) FROM recurrence_rules"), 0);
    db.exec("DELETE FROM transactions; DELETE FROM categories WHERE id = 1")
        .unwrap();
    assert_eq!(n("SELECT COUNT(*) FROM category_budgets"), 0);
    db.exec("DELETE FROM accounts").unwrap();
    assert_eq!(n("SELECT COUNT(*) FROM account_plans"), 0);
    let broken: Vec<String> = db
        .conn()
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert!(broken.is_empty(), "{broken:?}");
}

#[test]
fn as_regras_das_tabelas_novas_recusam_valor_fora_do_tipo() {
    let db = Db::open_memory().unwrap();
    migrate(&db, migrations()).unwrap();
    db.exec(
        "INSERT INTO accounts (id, name, type) VALUES (1, 'Conta', 'corrente');
         INSERT INTO recurrences (id, kind, account_id, category_id, description, unit, every, start_date)
           VALUES (1, 'despesa', 1, 1, 'Luz', 'mes', 1, '2026-12-01');",
    )
    .unwrap();
    for good in [
        "INSERT INTO recurrence_rules VALUES (1, -1)",
        "INSERT INTO category_budgets VALUES (1, 100)",
        "INSERT INTO account_plans (account_id, yield_bp, reserve) VALUES (1, 85, 0)",
    ] {
        db.exec(good).unwrap();
    }
    db.exec(
        "DELETE FROM recurrence_rules; DELETE FROM category_budgets; DELETE FROM account_plans",
    )
    .unwrap();
    for bad in [
        "INSERT INTO people (name) VALUES ('')",
        "INSERT INTO people (name) VALUES (X'00')",
        "INSERT INTO category_budgets VALUES (1, 0)",
        "INSERT INTO category_budgets VALUES (1, 'cem')",
        "INSERT INTO account_plans (account_id, yield_bp) VALUES (1, 1001)",
        "INSERT INTO account_plans (account_id, goal_date) VALUES (1, '2026-02-30')",
        "INSERT INTO account_plans (account_id, reserve) VALUES (1, 2)",
        "INSERT INTO recurrence_rules VALUES (1, 0)",
        "INSERT INTO recurrence_rules VALUES (1, 21)",
    ] {
        assert!(db.exec(bad).is_err(), "{bad}");
    }
}
