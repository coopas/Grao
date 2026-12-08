//! Porta de `src/main/repo/accounts.ts`.

use super::errors::{AppError, Res};
use super::JsValue;
use crate::db::connection::Db;
use crate::shared::text::js_trim;
use crate::shared::types::{Account, AccountType};
use crate::shared::validate::validate_account;
use rusqlite::{params, OptionalExtension, Row};

/// `Omit<Account, 'id' | 'archived'>`. O saldo chega como número qualquer (a guarda aceita quebrado; a
/// validação recusa).
#[derive(Debug, Clone, PartialEq)]
pub struct AccountInput {
    pub name: String,
    pub type_: AccountType,
    pub initial_balance_cents: f64,
}

/// `Partial<Omit<Account, 'id'>>`: `None` = não mexer.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AccountPatch {
    pub name: Option<String>,
    pub type_: Option<AccountType>,
    pub initial_balance_cents: Option<f64>,
    pub archived: Option<bool>,
}

/// `ACCOUNT_TYPES` de `src/shared/validate.ts`, com o texto gravado de cada um.
const ACCOUNT_TYPES: [(AccountType, &str); 5] = [
    (AccountType::Corrente, "corrente"),
    (AccountType::Poupanca, "poupanca"),
    (AccountType::Dinheiro, "dinheiro"),
    (AccountType::Carteira, "carteira"),
    (AccountType::Investimento, "investimento"),
];

fn type_text(t: AccountType) -> &'static str {
    ACCOUNT_TYPES
        .iter()
        .find(|(k, _)| *k == t)
        .map_or("", |(_, s)| s)
}

fn parse_type(s: &str) -> Option<AccountType> {
    ACCOUNT_TYPES.iter().find(|(_, t)| *t == s).map(|(k, _)| *k)
}

/// A linha como o `node:sqlite` a devolve (o `AccountRow` do TS). `type` tem CHECK (só os cinco textos); nome,
/// saldo e `archived` não têm CHECK de tipo e são lidos como o JS os vê ([`JsValue`]).
struct AccountRow {
    id: i64,
    name: JsValue,
    type_: JsValue,
    initial_balance_cents: JsValue,
    archived: JsValue,
}

const COLUMNS: &str = "id, name, type, initial_balance_cents, archived";

fn read_row(r: &Row) -> rusqlite::Result<AccountRow> {
    Ok(AccountRow {
        id: r.get(0)?,
        name: JsValue::at(r, 1)?,
        type_: JsValue::at(r, 2)?,
        initial_balance_cents: JsValue::at(r, 3)?,
        archived: JsValue::at(r, 4)?,
    })
}

fn row_type(r: &AccountRow) -> Option<AccountType> {
    r.type_.text().and_then(parse_type)
}

/// `toAccount`. O que o TS devolveria mas o tipo `Account` não guarda (saldo quebrado, em texto ou em blob; nome
/// em blob; tipo fora da lista, que só entra com as CHECKs desligadas) vira `Internal`.
fn to_account(r: AccountRow) -> Res<Account> {
    let what = format!("conta {}", r.id);
    let kind =
        row_type(&r).ok_or_else(|| AppError::Internal(format!("{what}: tipo fora da lista")))?;
    Ok(Account {
        id: r.id,
        kind,
        initial_balance_cents: r
            .initial_balance_cents
            .to_int(&format!("{what}: saldo inicial"))?,
        archived: r.archived.is_one(),
        name: r.name.into_text(&format!("{what}: nome"))?,
    })
}

pub fn list_accounts(db: &Db) -> Res<Vec<Account>> {
    let mut st = db
        .conn()
        .prepare(&format!("SELECT {COLUMNS} FROM accounts ORDER BY id"))?;
    let rows = st.query_map([], read_row)?;
    rows.map(|r| to_account(r?)).collect()
}

/// As contas como `validateCard`/`validateTransaction` as consultam: só `id` e `archived` importam ali, e o TS
/// as lê mesmo com um saldo ou um nome que o tipo `Account` não guarda (o `listAccounts` do TS não falha). Esses
/// campos vêm zerados aqui; o resto é o de [`list_accounts`].
pub(crate) fn accounts_for_validation(db: &Db) -> Res<Vec<Account>> {
    let mut st = db
        .conn()
        .prepare(&format!("SELECT {COLUMNS} FROM accounts ORDER BY id"))?;
    let rows = st.query_map([], read_row)?;
    rows.map(|r| {
        let r = r?;
        Ok(Account {
            id: r.id,
            name: r.name.text().unwrap_or("").to_string(),
            kind: row_type(&r).unwrap_or(AccountType::Corrente),
            initial_balance_cents: r.initial_balance_cents.to_int("").unwrap_or(0),
            archived: r.archived.is_one(),
        })
    })
    .collect()
}

fn get_row(db: &Db, id: i64) -> Res<AccountRow> {
    db.conn()
        .query_row(
            &format!("SELECT {COLUMNS} FROM accounts WHERE id = ?"),
            [id],
            read_row,
        )
        .optional()?
        .ok_or(AppError::NotFound("Conta"))
}

fn get_account(db: &Db, id: i64) -> Res<Account> {
    to_account(get_row(db, id)?)
}

pub fn create_account(db: &Db, i: &AccountInput) -> Res<Account> {
    let errors = validate_account(&i.name, i.initial_balance_cents);
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    // O saldo já é inteiro (validado): o REAL que o `node:sqlite` passaria vira o mesmo INTEGER na coluna.
    let r = db.run(
        "INSERT INTO accounts (name, type, initial_balance_cents) VALUES (?, ?, ?)",
        params![
            js_trim(&i.name),
            type_text(i.type_),
            i.initial_balance_cents as i64
        ],
    )?;
    get_account(db, r.last_insert_rowid)
}

/// Só `name`, `type`, `initialBalanceCents` e `archived`. Valida a conta inteira como fica (inclusive o tipo e o
/// saldo gravados: uma linha fora das regras é recusada com `tipo`/`saldo`, como no TS).
pub fn update_account(db: &Db, id: i64, p: &AccountPatch) -> Res<Account> {
    let current = get_row(db, id)?;
    // Um nome gravado que não é texto (blob) não passa no `isName` do TS: aqui vale como vazio, e dá `nome`.
    let name = match &p.name {
        Some(n) => n.clone(),
        None => current.name.text().unwrap_or("").to_string(),
    };
    let type_ = match p.type_ {
        Some(t) => Some(t),
        None => row_type(&current),
    };
    let balance = p
        .initial_balance_cents
        .unwrap_or_else(|| current.initial_balance_cents.number());
    let archived = p.archived.unwrap_or_else(|| current.archived.is_one());
    // `validateAccount`: nome, tipo, saldo (o `validate_account` do Rust não tem o tipo: o enum já barra).
    let mut errors = validate_account(&name, balance);
    let Some(type_) = type_ else {
        let at = usize::from(errors.first() == Some(&"nome"));
        errors.insert(at, "tipo");
        return Err(AppError::validation(&errors));
    };
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    db.run(
        "UPDATE accounts SET name = ?, type = ?, initial_balance_cents = ?, archived = ? WHERE id = ?",
        params![
            js_trim(&name),
            type_text(type_),
            balance as i64,
            i64::from(archived),
            id
        ],
    )?;
    get_account(db, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::test_db::{mem, one};

    fn input(name: &str, type_: AccountType, cents: f64) -> AccountInput {
        AccountInput {
            name: name.into(),
            type_,
            initial_balance_cents: cents,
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
                archived: false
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
        raw(&db, "INSERT INTO accounts (id, name, type) VALUES (1, CAST(X'2041FF42' AS TEXT), 'corrente')");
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
}
