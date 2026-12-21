use super::*;
use crate::repo::test_db::{mem, one};

fn input(name: &str, type_: AccountType, cents: f64) -> AccountInput {
    AccountInput {
        name: name.into(),
        type_,
        initial_balance_cents: cents,
        bank: None,
    }
}

fn codes(r: Res<Account>) -> Vec<String> {
    match r {
        Err(AppError::Validation(c)) => c,
        other => panic!("esperava Validation, veio {other:?}"),
    }
}

#[test]
fn conta_com_nome_vazio_recusa_com_nome() {
    let db = mem();
    for name in ["", "   ", "\u{FEFF}\u{00A0}"] {
        assert_eq!(
            codes(create_account(
                &db,
                &input(name, AccountType::Corrente, 0.0)
            )),
            ["nome"]
        );
    }
    // 61 unidades UTF-16 (um emoji vale 2).
    let long = "😀".repeat(30) + "x";
    assert_eq!(
        codes(create_account(
            &db,
            &input(&long, AccountType::Corrente, 0.0)
        )),
        ["nome"]
    );
    assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM accounts"), 0);
}

#[test]
fn saldo_inicial_quebrado_recusa_com_saldo() {
    let db = mem();
    assert_eq!(
        codes(create_account(
            &db,
            &input("Quebrada", AccountType::Dinheiro, 10.5)
        )),
        ["saldo"]
    );
    assert_eq!(
        codes(create_account(
            &db,
            &input("Grande", AccountType::Dinheiro, 1e11)
        )),
        ["saldo"]
    );
    assert_eq!(
        codes(create_account(&db, &input("", AccountType::Dinheiro, 0.5))),
        ["nome", "saldo"]
    );
    let limite = create_account(
        &db,
        &input("Limite", AccountType::Dinheiro, -99_999_999_999.0),
    )
    .unwrap();
    assert_eq!(limite.initial_balance_cents, -99_999_999_999);
    assert_eq!(
        one::<String>(&db, "SELECT typeof(initial_balance_cents) FROM accounts"),
        "integer"
    );
}

#[test]
fn nome_e_gravado_sem_espacos_nas_pontas() {
    let db = mem();
    let a = create_account(
        &db,
        &input("  Conta\u{00A0}", AccountType::Corrente, 150_000.0),
    )
    .unwrap();
    assert_eq!(
        a,
        Account {
            id: 1,
            name: "Conta".into(),
            kind: AccountType::Corrente,
            initial_balance_cents: 150_000,
            archived: false,
            bank: None,
        }
    );
    assert_eq!(one::<String>(&db, "SELECT name FROM accounts"), "Conta");
    // O `trim` do JS não tira U+0085.
    let b = create_account(&db, &input("\u{0085}Nova ", AccountType::Carteira, 0.0)).unwrap();
    assert_eq!(b.name, "\u{0085}Nova");
    assert_eq!(list_accounts(&db).unwrap(), [a, b]);
}

#[test]
fn editar_so_muda_o_que_veio_e_recusa_o_invalido() {
    let db = mem();
    let a = create_account(&db, &input("Conta", AccountType::Corrente, 0.0)).unwrap();
    let p = AccountPatch {
        name: Some(" Nova ".into()),
        ..Default::default()
    };
    assert_eq!(
        update_account(&db, a.id, &p).unwrap(),
        Account {
            name: "Nova".into(),
            ..a.clone()
        }
    );
    let p = AccountPatch {
        type_: Some(AccountType::Poupanca),
        archived: Some(true),
        ..Default::default()
    };
    let b = update_account(&db, a.id, &p).unwrap();
    assert_eq!(
        (b.kind, b.archived, b.name.as_str()),
        (AccountType::Poupanca, true, "Nova")
    );
    let bad = AccountPatch {
        name: Some(" ".into()),
        initial_balance_cents: Some(1.5),
        ..Default::default()
    };
    assert_eq!(codes(update_account(&db, a.id, &bad)), ["nome", "saldo"]);
    assert_eq!(list_accounts(&db).unwrap(), [b]);
    assert!(matches!(
        update_account(&db, 9999, &AccountPatch::default()),
        Err(AppError::NotFound("Conta"))
    ));
}

#[test]
fn linha_gravada_fora_das_regras_vira_erro_e_nao_panico() {
    let db = mem();
    db.exec(
        "PRAGMA ignore_check_constraints = ON;
             INSERT INTO accounts (name, type, initial_balance_cents, archived) VALUES ('Cofre', 'cofre', 10.5, 'x');
             PRAGMA ignore_check_constraints = OFF;",
    )
    .unwrap();
    // O TS lista a linha como está; aqui o tipo não cabe no enum: erro, não pânico.
    assert!(matches!(list_accounts(&db), Err(AppError::Internal(_))));
    // A edição valida a linha como o TS (o tipo e o saldo gravados entram na validação).
    assert_eq!(
        codes(update_account(&db, 1, &AccountPatch::default())),
        ["tipo", "saldo"]
    );
    let p = AccountPatch {
        type_: Some(AccountType::Dinheiro),
        initial_balance_cents: Some(10.0),
        ..Default::default()
    };
    let a = update_account(&db, 1, &p).unwrap();
    // `archived === 1` do TS: 'x' é falso.
    assert_eq!(
        (a.kind, a.initial_balance_cents, a.archived),
        (AccountType::Dinheiro, 10, false)
    );
}
/// Uma linha gravada como num arquivo mexido à mão (sem chaves estrangeiras nem CHECKs).
fn raw(db: &Db, sql: &str) {
    db.exec(&format!(
        "PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON; {sql}; PRAGMA ignore_check_constraints = OFF; PRAGMA foreign_keys = ON"
    ))
    .unwrap();
}

// Os esperados destes testes saíram do TS (`src/main/repo/accounts.ts` rodado sobre as mesmas linhas).

#[test]
fn saldo_que_nao_e_inteiro_le_como_no_ts() {
    for value in ["10.5", "'abc'", "X'35'"] {
        let db = mem();
        raw(&db, &format!("INSERT INTO accounts (id, name, type, initial_balance_cents) VALUES (1, 'A', 'corrente', {value})"));
        // TS: a lista devolve 10.5 / "abc" / Uint8Array; o `Account` (centavos i64) não guarda.
        assert!(
            matches!(list_accounts(&db), Err(AppError::Internal(_))),
            "{value}"
        );
        // Para validar um cartão, a conta continua valendo (só `id` e `archived` importam).
        let v = accounts_for_validation(&db).unwrap();
        assert_eq!((v[0].id, v[0].archived), (1, false));
        // TS: `updateAccount(1, {})` → ValidationError(['saldo']); com saldo novo, grava.
        assert_eq!(
            codes(update_account(&db, 1, &AccountPatch::default())),
            ["saldo"],
            "{value}"
        );
        let p = AccountPatch {
            initial_balance_cents: Some(10.0),
            ..Default::default()
        };
        assert_eq!(
            update_account(&db, 1, &p).unwrap().initial_balance_cents,
            10
        );
    }
}

#[test]
fn arquivada_e_so_o_numero_1_como_no_ts() {
    for (value, archived) in [
        ("0.5", false),
        ("'x'", false),
        ("X'01'", false),
        ("2", false),
        ("'1'", true),
    ] {
        let db = mem();
        raw(&db, &format!("INSERT INTO accounts (id, name, type, archived) VALUES (1, 'A', 'corrente', {value})"));
        assert_eq!(list_accounts(&db).unwrap()[0].archived, archived, "{value}");
        // TS: `updateAccount(1, {})` regrava `archived` como 0 ou 1 (inteiro).
        assert_eq!(
            update_account(&db, 1, &AccountPatch::default())
                .unwrap()
                .archived,
            archived
        );
        assert_eq!(
            one::<String>(&db, "SELECT typeof(archived) || archived FROM accounts"),
            format!("integer{}", i64::from(archived))
        );
    }
}

#[test]
fn nome_que_nao_e_utf8_ou_e_blob_le_como_no_ts() {
    let db = mem();
    raw(
        &db,
        "INSERT INTO accounts (id, name, type) VALUES (1, CAST(X'2041FF42' AS TEXT), 'corrente')",
    );
    // TS: " A\u{FFFD}B" na lista; a edição sem mudanças grava o texto decodificado e aparado.
    assert_eq!(list_accounts(&db).unwrap()[0].name, " A\u{FFFD}B");
    assert_eq!(
        update_account(&db, 1, &AccountPatch::default())
            .unwrap()
            .name,
        "A\u{FFFD}B"
    );
    assert_eq!(
        one::<String>(&db, "SELECT hex(name) FROM accounts"),
        "41EFBFBD42"
    );
    // Nome em blob: o TS lista um Uint8Array (o tipo não guarda) e a edição recusa com `nome`.
    raw(
        &db,
        "INSERT INTO accounts (id, name, type) VALUES (2, X'41', 'corrente')",
    );
    assert!(matches!(list_accounts(&db), Err(AppError::Internal(_))));
    assert_eq!(
        codes(update_account(&db, 2, &AccountPatch::default())),
        ["nome"]
    );
}

#[test]
fn conta_com_banco_grava_e_devolve_o_banco() {
    let db = mem();
    let mut i = input("Nu", AccountType::Corrente, 0.0);
    i.bank = Some("nubank".into());
    let a = create_account(&db, &i).unwrap();
    assert_eq!(a.bank.as_deref(), Some("nubank"));
    assert_eq!(serde_json::to_value(&a).unwrap()["bank"], "nubank");
    assert_eq!(one::<String>(&db, "SELECT bank FROM accounts"), "nubank");
    assert_eq!(list_accounts(&db).unwrap(), [a]);
}

#[test]
fn conta_sem_banco_nao_tem_a_chave_bank() {
    let db = mem();
    let a = create_account(&db, &input("Carteira", AccountType::Dinheiro, 0.0)).unwrap();
    assert_eq!(a.bank, None);
    let v = serde_json::to_value(&a).unwrap();
    assert!(v.get("bank").is_none(), "{v}");
}

#[test]
fn banco_fora_da_lista_recusa_com_banco() {
    let db = mem();
    let mut i = input("X", AccountType::Corrente, 0.0);
    i.bank = Some("nao-existe".into());
    assert_eq!(codes(create_account(&db, &i)), ["banco"]);
    let a = create_account(&db, &input("X", AccountType::Corrente, 0.0)).unwrap();
    let p = AccountPatch {
        bank: Some(Some("nao-existe".into())),
        ..Default::default()
    };
    assert_eq!(codes(update_account(&db, a.id, &p)), ["banco"]);
    // Junto com os outros códigos, no fim.
    let mut i = input("", AccountType::Corrente, 0.5);
    i.bank = Some("??".into());
    assert_eq!(codes(create_account(&db, &i)), ["nome", "saldo", "banco"]);
}

#[test]
fn editar_troca_limpa_ou_mantem_o_banco() {
    let db = mem();
    let a = create_account(&db, &input("Conta", AccountType::Corrente, 0.0)).unwrap();
    let set = AccountPatch {
        bank: Some(Some("inter".into())),
        ..Default::default()
    };
    assert_eq!(
        update_account(&db, a.id, &set).unwrap().bank.as_deref(),
        Some("inter")
    );
    let rename = AccountPatch {
        name: Some("Outra".into()),
        ..Default::default()
    };
    assert_eq!(
        update_account(&db, a.id, &rename).unwrap().bank.as_deref(),
        Some("inter")
    );
    let clear = AccountPatch {
        bank: Some(None),
        ..Default::default()
    };
    assert_eq!(update_account(&db, a.id, &clear).unwrap().bank, None);
}

#[test]
fn banco_gravado_que_saiu_da_lista_ainda_lista_e_nao_trava_a_edicao() {
    let db = mem();
    let a = create_account(&db, &input("Conta", AccountType::Corrente, 0.0)).unwrap();
    db.run("UPDATE accounts SET bank = 'sumiu' WHERE id = ?", [a.id])
        .unwrap();
    assert_eq!(
        list_accounts(&db).unwrap()[0].bank.as_deref(),
        Some("sumiu")
    );
    // Editar outra coisa não exige trocar o banco gravado.
    let p = AccountPatch {
        name: Some("Nova".into()),
        ..Default::default()
    };
    assert_eq!(
        update_account(&db, a.id, &p).unwrap().bank.as_deref(),
        Some("sumiu")
    );
}
