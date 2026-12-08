//! Porta de `src/main/repo/accounts.ts`.

use super::errors::{AppError, Res};
use super::is_one;
use crate::db::connection::Db;
use crate::shared::text::js_trim;
use crate::shared::types::{Account, AccountType};
use crate::shared::validate::validate_account;
use rusqlite::types::Value;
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

/// A linha como o SQLite a devolve (o `AccountRow` do TS): o tipo e o saldo gravados ainda sem conferir, para a
/// edição os validar como o TS faz.
struct AccountRow {
    id: i64,
    name: String,
    type_: String,
    initial_balance_cents: Value,
    archived: Value,
}

const COLUMNS: &str = "id, name, type, initial_balance_cents, archived";

fn read_row(r: &Row) -> rusqlite::Result<AccountRow> {
    Ok(AccountRow {
        id: r.get(0)?,
        name: r.get(1)?,
        type_: r.get(2)?,
        initial_balance_cents: r.get(3)?,
        archived: r.get(4)?,
    })
}

/// `toAccount`. Uma linha que o TS devolveria mas o tipo `Account` não representa (tipo fora da lista, saldo
/// que não é inteiro: só gravada com as CHECKs desligadas) vira erro.
fn to_account(r: AccountRow) -> Res<Account> {
    let kind = parse_type(&r.type_).ok_or_else(|| {
        AppError::Internal(format!("conta {}: tipo desconhecido “{}”", r.id, r.type_))
    })?;
    let Value::Integer(initial_balance_cents) = r.initial_balance_cents else {
        return Err(AppError::Internal(format!(
            "conta {}: saldo inicial não é inteiro",
            r.id
        )));
    };
    Ok(Account {
        id: r.id,
        name: r.name,
        kind,
        initial_balance_cents,
        archived: is_one(&r.archived),
    })
}

/// O saldo gravado como o JS o veria na validação (`Number.isInteger` recusa texto e `null`: aqui NaN).
fn balance_number(v: &Value) -> f64 {
    match v {
        Value::Integer(i) => *i as f64,
        Value::Real(r) => *r,
        _ => f64::NAN,
    }
}

pub fn list_accounts(db: &Db) -> Res<Vec<Account>> {
    let mut st = db
        .conn()
        .prepare(&format!("SELECT {COLUMNS} FROM accounts ORDER BY id"))?;
    let rows = st.query_map([], read_row)?;
    rows.map(|r| to_account(r?)).collect()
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
    let name = p.name.clone().unwrap_or(current.name);
    let type_ = match p.type_ {
        Some(t) => type_text(t).to_string(),
        None => current.type_,
    };
    let balance = p
        .initial_balance_cents
        .unwrap_or_else(|| balance_number(&current.initial_balance_cents));
    let archived = p.archived.unwrap_or_else(|| is_one(&current.archived));
    // `validateAccount`: nome, tipo, saldo (o `validate_account` do Rust não tem o tipo: o enum já barra).
    let mut errors = validate_account(&name, balance);
    if parse_type(&type_).is_none() {
        let at = usize::from(errors.first() == Some(&"nome"));
        errors.insert(at, "tipo");
    }
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    db.run(
        "UPDATE accounts SET name = ?, type = ?, initial_balance_cents = ?, archived = ? WHERE id = ?",
        params![
            js_trim(&name),
            type_,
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
}
