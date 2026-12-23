//! Porta de `src/main/repo/accounts.ts`.

use super::errors::{AppError, Res};
use super::JsValue;
use crate::banks::is_bank_id;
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
    /// O banco (`bank-list.json`); `None` = sem banco.
    pub bank: Option<String>,
}

/// `Partial<Omit<Account, 'id'>>`: `None` = não mexer.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AccountPatch {
    pub name: Option<String>,
    pub type_: Option<AccountType>,
    pub initial_balance_cents: Option<f64>,
    pub archived: Option<bool>,
    /// `Some(None)` limpa o banco; `None` não mexe.
    pub bank: Option<Option<String>>,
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
    bank: Option<String>,
}

const COLUMNS: &str = "id, name, type, initial_balance_cents, archived, bank";

fn read_row(r: &Row) -> rusqlite::Result<AccountRow> {
    Ok(AccountRow {
        id: r.get(0)?,
        name: JsValue::at(r, 1)?,
        type_: JsValue::at(r, 2)?,
        initial_balance_cents: JsValue::at(r, 3)?,
        archived: JsValue::at(r, 4)?,
        // Texto ou nulo (a coluna é TEXT sem CHECK): outro tipo vale como sem banco.
        bank: JsValue::at(r, 5)?.text().map(str::to_string),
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
        bank: r.bank,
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
            bank: r.bank,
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
    let mut errors = validate_account(&i.name, i.initial_balance_cents);
    if i.bank.as_deref().is_some_and(|b| !is_bank_id(b)) {
        errors.push("banco");
    }
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    // O saldo já é inteiro (validado): o REAL que o `node:sqlite` passaria vira o mesmo INTEGER na coluna.
    let r = db.run(
        "INSERT INTO accounts (name, type, initial_balance_cents, bank) VALUES (?, ?, ?, ?)",
        params![
            js_trim(&i.name),
            type_text(i.type_),
            i.initial_balance_cents as i64,
            i.bank
        ],
    )?;
    get_account(db, r.last_insert_rowid)
}

/// Só `name`, `type`, `initialBalanceCents`, `archived` e `bank`. Valida a conta inteira como fica (inclusive o tipo e o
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
    // Só o banco que veio no pedido é conferido: um gravado que saiu da lista não trava a edição do resto.
    let bank = match &p.bank {
        Some(b) => b.clone(),
        None => current.bank.clone(),
    };
    let bad_bank = matches!(&p.bank, Some(Some(b)) if !is_bank_id(b));
    // `validateAccount`: nome, tipo, saldo (o `validate_account` do Rust não tem o tipo: o enum já barra).
    let mut errors = validate_account(&name, balance);
    let Some(type_) = type_ else {
        let at = usize::from(errors.first() == Some(&"nome"));
        errors.insert(at, "tipo");
        if bad_bank {
            errors.push("banco");
        }
        return Err(AppError::validation(&errors));
    };
    if bad_bank {
        errors.push("banco");
    }
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    if archived && !current.archived.is_one() {
        crate::invest::moves::assert_archivable(db, id)?;
    }
    db.run(
        "UPDATE accounts SET name = ?, type = ?, initial_balance_cents = ?, archived = ?, bank = ? WHERE id = ?",
        params![
            js_trim(&name),
            type_text(type_),
            balance as i64,
            i64::from(archived),
            bank,
            id
        ],
    )?;
    get_account(db, id)
}

#[cfg(test)]
mod tests;
