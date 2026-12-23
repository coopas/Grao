//! Porta de `src/main/repo/transactions.ts`: a lista com filtros e páginas, o calendário, criar/editar/excluir,
//! compras no cartão com parcelas, "esta e as próximas", mover entre faturas, pagar fatura e o "Desfazer".
//!
//! Cada comando SQL é o do TS, como está, na mesma ordem e com as mesmas fronteiras de transação. Os números
//! que o `node:sqlite` passaria como REAL vão como `i64` (mesmo valor nas colunas INTEGER); o que o TS passa como
//! texto vai como texto. As linhas são lidas como o JS as veria ([`cell`]): texto que não é UTF-8 vira U+FFFD e
//! um REAL inteiro numa coluna INTEGER é número; o que o tipo [`Transaction`] não representa (linha gravada fora
//! das CHECKs) vira [`AppError::Internal`], nunca pânico.
//!
//! `paymentInvoiceFor` (`transactions.ts:469-477`) não é usado por nenhum canal e não foi portado.

use super::accounts::accounts_for_validation;
use super::cards::{card_for_rules, cards_for_validation, ensure_invoice, list_invoices};
use super::categories::categories_for_validation;
use super::errors::{AppError, Res};
use super::is_one;
use super::sequence::{keep_sequence_above, next_in_sequence};
use crate::core::cycle::{add_months_to_key, invoice_choices, invoice_month_for, StoredCycle};
use crate::core::installments::plan_installments;
use crate::db::connection::Db;
use crate::invest::store::assert_free;
use crate::shared::api::DaySum;
use crate::shared::dates::{add_months, is_iso_date, is_tx_date, TX_DATE_MAX};
use crate::shared::limits::INSTALLMENTS_MAX;
use crate::shared::text::{js_trim, lower};
use crate::shared::types::{
    Card, Installment, Invoice, PaymentInput, RecurrenceLink, Transaction, TransactionInput,
    TxFilter, TxKind, TxStatus,
};
use crate::shared::validate::{is_month_key, validate_payment, validate_transaction, TxCtx};
use rusqlite::types::{Value, ValueRef};
use rusqlite::{params, params_from_iter, OptionalExtension, Params, Row};
use serde::Serialize;
use std::collections::HashMap;

/// Uma página da lista e o total que o filtro casa (`{ rows, total }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TxPage {
    pub rows: Vec<Transaction>,
    pub total: i64,
}

/// A última coluna é a pessoa (migração 3), lida na mesma consulta: nenhum comando a mais por leitura.
const COLUMNS: &str = "id, kind, status, date, amount_cents, account_id, card_id, dest_account_id, dest_card_id, invoice_id,
  invoice_moved, installment_group, installment_number, installment_count, recurrence_id, recurrence_date,
  category_id, description, notes,
  (SELECT tp.person_id FROM transaction_people tp WHERE tp.transaction_id = transactions.id) AS person_id";
/// Quantas colunas [`COLUMNS`] lê.
const COLUMN_COUNT: usize = 20;
const DEFAULT_LIMIT: i64 = 100;
const MAX_LIMIT: i64 = 500;

const COLUMN_LIST: &str = "kind, status, date, amount_cents, account_id, card_id, dest_account_id, dest_card_id, invoice_id, invoice_moved,
  installment_group, installment_number, installment_count, recurrence_id, recurrence_date, category_id, description, notes";

/// `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Próximo número de grupo de parcelas, guardado em `settings` (ver `groupFloor` no TS).
const GROUP_COUNTER_KEY: &str = "interno.proximoGrupoParcelas";

// ---- Ler como o JS ----

/// Um valor lido pelo `node:sqlite`: texto que não é UTF-8 vira U+FFFD (o decodificador do V8).
fn cell(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Integer(i),
        ValueRef::Real(f) => Value::Real(f),
        ValueRef::Text(t) => Value::Text(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Value::Blob(b.to_vec()),
    }
}

/// As colunas da linha, na ordem do SELECT.
fn cells(r: &Row, n: usize) -> rusqlite::Result<Vec<Value>> {
    (0..n).map(|i| Ok(cell(r.get_ref(i)?))).collect()
}

fn odd(what: &str, v: &Value) -> AppError {
    AppError::Internal(format!("{what} fora das regras ({})", kind_of(v)))
}

/// O tipo guardado, sem o valor (a mensagem vai para o log, que nunca leva o conteúdo de uma linha).
fn kind_of(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Integer(_) => "inteiro",
        Value::Real(_) => "real",
        Value::Text(_) => "texto",
        Value::Blob(_) => "blob",
    }
}

/// Número inteiro como o JS o veria (INTEGER, ou REAL inteiro dentro dos inteiros seguros).
fn int(v: &Value, what: &str) -> Res<i64> {
    match v {
        Value::Integer(i) => Ok(*i),
        Value::Real(f) if f.trunc() == *f && f.abs() <= MAX_SAFE_INTEGER => Ok(*f as i64),
        other => Err(odd(what, other)),
    }
}

fn opt_int(v: &Value, what: &str) -> Res<Option<i64>> {
    match v {
        Value::Null => Ok(None),
        v => int(v, what).map(Some),
    }
}

fn text(v: &Value, what: &str) -> Res<String> {
    match v {
        Value::Text(s) => Ok(s.clone()),
        other => Err(odd(what, other)),
    }
}

fn kind_text(k: TxKind) -> &'static str {
    match k {
        TxKind::Despesa => "despesa",
        TxKind::Receita => "receita",
        TxKind::Transferencia => "transferencia",
    }
}

fn status_text(s: TxStatus) -> &'static str {
    match s {
        TxStatus::Pago => "pago",
        TxStatus::Pendente => "pendente",
    }
}

fn parse_kind(v: &Value) -> Res<TxKind> {
    match v {
        Value::Text(s) if s == "despesa" => Ok(TxKind::Despesa),
        Value::Text(s) if s == "receita" => Ok(TxKind::Receita),
        Value::Text(s) if s == "transferencia" => Ok(TxKind::Transferencia),
        other => Err(odd("tipo", other)),
    }
}

fn parse_status(v: &Value) -> Res<TxStatus> {
    match v {
        Value::Text(s) if s == "pago" => Ok(TxStatus::Pago),
        Value::Text(s) if s == "pendente" => Ok(TxStatus::Pendente),
        other => Err(odd("situação", other)),
    }
}

/// `toTransaction`: as colunas de [`COLUMNS`], em ordem.
fn to_transaction(r: &[Value], tags: Vec<String>) -> Res<Transaction> {
    // O banco garante as três colunas da parcela juntas e a data junto com a recorrência; conferido aqui também.
    let installment = if r[11] != Value::Null && r[12] != Value::Null && r[13] != Value::Null {
        Some(Installment {
            group: int(&r[11], "grupo")?,
            number: int(&r[12], "parcela")?,
            count: int(&r[13], "parcelas")?,
        })
    } else {
        None
    };
    let recurrence = if r[14] != Value::Null && r[15] != Value::Null {
        Some(RecurrenceLink {
            id: int(&r[14], "recorrência")?,
            date: text(&r[15], "data da recorrência")?,
        })
    } else {
        None
    };
    Ok(Transaction {
        id: int(&r[0], "id")?,
        kind: parse_kind(&r[1])?,
        status: parse_status(&r[2])?,
        date: text(&r[3], "data")?,
        amount_cents: int(&r[4], "valor")?,
        account_id: opt_int(&r[5], "conta")?,
        card_id: opt_int(&r[6], "cartão")?,
        dest_account_id: opt_int(&r[7], "conta de destino")?,
        dest_card_id: opt_int(&r[8], "cartão de destino")?,
        invoice_id: opt_int(&r[9], "fatura")?,
        invoice_moved: is_one(&r[10]),
        installment,
        recurrence,
        category_id: opt_int(&r[16], "categoria")?,
        description: text(&r[17], "descrição")?,
        notes: text(&r[18], "observações")?,
        tags,
        person_id: opt_int(&r[19], "pessoa")?,
    })
}

/// `db.all` de linhas de lançamento ([`COLUMNS`]).
fn tx_rows<P: Params>(db: &Db, sql: &str, p: P) -> Res<Vec<Vec<Value>>> {
    let mut st = db.conn().prepare(sql)?;
    let rows = st.query_map(p, |r| cells(r, COLUMN_COUNT))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Etiquetas de cada lançamento (ordenadas por nome), em uma consulta só. `None` = de todos.
fn tags_by_transaction(db: &Db, ids: Option<&[i64]>) -> Res<HashMap<i64, Vec<String>>> {
    // Só para consulta por id (o `Map` do TS também só é lido com `get`): a ordem das etiquetas de cada
    // lançamento é a do `ORDER BY g.name` do SQL, e a das linhas é a de quem chama.
    let mut map: HashMap<i64, Vec<String>> = HashMap::new();
    if ids.is_some_and(|i| i.is_empty()) {
        return Ok(map);
    }
    let clause = match ids {
        Some(ids) => format!(
            "WHERE tt.transaction_id IN ({})",
            vec!["?"; ids.len()].join(",")
        ),
        None => String::new(),
    };
    let mut st = db.conn().prepare(&format!(
        "SELECT tt.transaction_id, g.name FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id {clause} ORDER BY g.name"
    ))?;
    let rows = st.query_map(params_from_iter(ids.unwrap_or(&[])), |r| cells(r, 2))?;
    for r in rows {
        let r = r?;
        let id = int(&r[0], "lançamento da etiqueta")?;
        map.entry(id).or_default().push(text(&r[1], "etiqueta")?);
    }
    Ok(map)
}

fn hydrate(db: &Db, rows: &[Vec<Value>]) -> Res<Vec<Transaction>> {
    let ids = rows
        .iter()
        .map(|r| int(&r[0], "id"))
        .collect::<Res<Vec<i64>>>()?;
    let tags = tags_by_transaction(db, Some(&ids))?;
    rows.iter()
        .zip(&ids)
        .map(|(r, id)| to_transaction(r, tags.get(id).cloned().unwrap_or_default()))
        .collect()
}

// ---- Leitura ----

pub fn list_transactions(db: &Db, f: &TxFilter) -> Res<TxPage> {
    let mut clauses: Vec<&str> = Vec::new();
    let mut params: Vec<Value> = Vec::new();
    if let Some(from) = f.from.as_deref().filter(|s| !s.is_empty()) {
        clauses.push("date >= ?");
        params.push(Value::Text(from.to_string()));
    }
    if let Some(to) = f.to.as_deref().filter(|s| !s.is_empty()) {
        clauses.push("date <= ?");
        params.push(Value::Text(to.to_string()));
    }
    if let Some(id) = f.account_id {
        clauses.push("(account_id = ? OR dest_account_id = ?)");
        params.extend([Value::Integer(id), Value::Integer(id)]);
    }
    if let Some(id) = f.category_id {
        clauses.push(
            "(category_id = ? OR category_id IN (SELECT id FROM categories WHERE parent_id = ?))",
        );
        params.extend([Value::Integer(id), Value::Integer(id)]);
    }
    if let Some(id) = f.card_id {
        clauses.push("(card_id = ? OR dest_card_id = ?)");
        params.extend([Value::Integer(id), Value::Integer(id)]);
    }
    if let Some(id) = f.invoice_id {
        clauses.push("invoice_id = ?");
        params.push(Value::Integer(id));
    }
    if let Some(k) = f.kind {
        clauses.push("kind = ?");
        params.push(Value::Text(kind_text(k).into()));
    }
    if let Some(s) = f.status {
        clauses.push("status = ?");
        params.push(Value::Text(status_text(s).into()));
    }
    if let Some(id) = f.person_id {
        clauses.push("id IN (SELECT transaction_id FROM transaction_people WHERE person_id = ?)");
        params.push(Value::Integer(id));
    }
    if let Some(tag) = &f.tag {
        // O primeiro que casa, na ordem do SELECT (`.find`).
        let wanted = lower(js_trim(tag));
        let mut found = None;
        let mut st = db.conn().prepare("SELECT id, name FROM tags")?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let (id, name) = (cell(r.get_ref(0)?), cell(r.get_ref(1)?));
            if lower(&text(&name, "etiqueta")?) == wanted {
                found = Some(int(&id, "etiqueta")?);
                break;
            }
        }
        clauses.push("id IN (SELECT transaction_id FROM transaction_tags WHERE tag_id = ?)");
        params.push(Value::Integer(found.unwrap_or(-1)));
    }
    let clause = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let order = "ORDER BY date DESC, id DESC";

    let requested = f.limit.unwrap_or(DEFAULT_LIMIT);
    let limit = requested.clamp(1, MAX_LIMIT);
    let offset = f.offset.map_or(0, |o| o.max(0));

    let term = f.search.as_deref().map(js_trim).unwrap_or("");
    if !term.is_empty() {
        // LIKE do SQLite só ignora maiúsculas em ASCII ("Água" x "água" falharia) e trataria % e _ como
        // curingas; por isso a busca textual é feita aqui, comparando literalmente.
        let needle = lower(term);
        let all = tx_rows(
            db,
            &format!("SELECT {COLUMNS} FROM transactions {clause} {order}"),
            params_from_iter(&params),
        )?;
        let mut matched = Vec::new();
        for r in all {
            if lower(&text(&r[17], "descrição")?).contains(&needle)
                || lower(&text(&r[18], "observações")?).contains(&needle)
            {
                matched.push(r);
            }
        }
        let total = matched.len() as i64;
        let start = usize::try_from(offset)
            .unwrap_or(usize::MAX)
            .min(matched.len());
        let end = start
            .saturating_add(usize::try_from(limit).unwrap_or(0))
            .min(matched.len());
        return Ok(TxPage {
            rows: hydrate(db, &matched[start..end])?,
            total,
        });
    }

    let total = db.conn().query_row(
        &format!("SELECT COUNT(*) AS n FROM transactions {clause}"),
        params_from_iter(&params),
        |r| Ok(cell(r.get_ref(0)?)),
    )?;
    let mut page = params.clone();
    page.extend([Value::Integer(limit), Value::Integer(offset)]);
    let rows = tx_rows(
        db,
        &format!("SELECT {COLUMNS} FROM transactions {clause} {order} LIMIT ? OFFSET ?"),
        params_from_iter(&page),
    )?;
    Ok(TxPage {
        rows: hydrate(db, &rows)?,
        total: int(&total, "total")?,
    })
}

/// Lançamentos do calendário em [from, to]: os pendentes e os ligados a uma recorrência (pagos ou não), em
/// ordem de data; e as cobranças de recorrência pagas antes do dia cuja ocorrência cai na faixa.
pub fn calendar_rows(db: &Db, from: &str, to: &str) -> Res<Vec<Transaction>> {
    let rows = tx_rows(
        db,
        &format!(
            "SELECT {COLUMNS} FROM transactions
     WHERE (date BETWEEN ? AND ? AND (status = 'pendente' OR recurrence_id IS NOT NULL))
        OR (recurrence_id IS NOT NULL AND status = 'pago' AND recurrence_date BETWEEN ? AND ? AND date NOT BETWEEN ? AND ?)
     ORDER BY date, id"
        ),
        params![from, to, from, to, from, to],
    )?;
    hydrate(db, &rows)
}

/// Por dia em [from, to], os lançamentos pagos que não são transferência: gasto, recebido e quantos são.
pub fn day_sums(db: &Db, from: &str, to: &str) -> Res<Vec<DaySum>> {
    let mut st = db.conn().prepare(
        "SELECT date,
       SUM(CASE WHEN kind = 'despesa' THEN amount_cents WHEN card_id IS NOT NULL THEN -amount_cents ELSE 0 END) AS spentCents,
       SUM(CASE WHEN kind = 'receita' AND card_id IS NULL THEN amount_cents ELSE 0 END) AS receivedCents,
       COUNT(*) AS count
     FROM transactions
     WHERE date BETWEEN ? AND ? AND status = 'pago' AND kind <> 'transferencia'
     GROUP BY date ORDER BY date",
    )?;
    let rows = st.query_map(params![from, to], |r| cells(r, 4))?;
    let mut out = Vec::new();
    for r in rows {
        let r = r?;
        out.push(DaySum {
            date: text(&r[0], "data")?,
            spent_cents: int(&r[1], "gasto")?,
            received_cents: int(&r[2], "recebido")?,
            count: int(&r[3], "quantos")?,
        });
    }
    Ok(out)
}

pub fn all_transactions(db: &Db) -> Res<Vec<Transaction>> {
    let tags = tags_by_transaction(db, None)?;
    let rows = tx_rows(
        db,
        &format!("SELECT {COLUMNS} FROM transactions ORDER BY date DESC, id DESC"),
        [],
    )?;
    rows.iter()
        .map(|r| {
            let id = int(&r[0], "id")?;
            to_transaction(r, tags.get(&id).cloned().unwrap_or_default())
        })
        .collect()
}

/// O lançamento `id`, ou `None` (o `getTransaction` do TS). As recorrências o usam onde o TS procura uma linha em
/// `allTransactions` (ação rara): ler só a linha pedida, para uma linha fora do tipo noutro lançamento não
/// derrubar a ação.
pub(crate) fn get_transaction(db: &Db, id: i64) -> Res<Option<Transaction>> {
    let r = db
        .conn()
        .query_row(
            &format!("SELECT {COLUMNS} FROM transactions WHERE id = ?"),
            [id],
            |r| cells(r, COLUMN_COUNT),
        )
        .optional()?;
    match r {
        None => Ok(None),
        Some(r) => Ok(hydrate(db, &[r])?.pop()),
    }
}

/// As linhas ligadas à recorrência `id` (`allTransactions(db).filter((t) => t.recurrence?.id === id)`), na ordem
/// de `allTransactions`. Lê só elas: uma linha fora do tipo de outra recorrência não derruba a exclusão.
pub(crate) fn linked_to_recurrence(db: &Db, id: i64) -> Res<Vec<Transaction>> {
    let rows = tx_rows(
        db,
        &format!(
            "SELECT {COLUMNS} FROM transactions WHERE recurrence_id = ? AND recurrence_date IS NOT NULL ORDER BY date DESC, id DESC"
        ),
        [id],
    )?;
    hydrate(db, &rows)
}
/// `getTransaction(db, id)!`: a linha que acabou de ser gravada.
fn written(db: &Db, id: i64) -> Res<Transaction> {
    get_transaction(db, id)?
        .ok_or_else(|| AppError::Internal(format!("lançamento {id} não gravado")))
}

// ---- Etiquetas ----

/// Tira vazias e repetidas (sem diferenciar maiúsculas), mantendo a primeira grafia.
fn clean_tags(tags: &[String]) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for t in tags {
        let name = js_trim(t);
        if !name.is_empty() && !seen.contains(&lower(name)) {
            seen.push(lower(name));
            out.push(name.to_string());
        }
    }
    out
}

/// Reaproveita a etiqueta existente (sem diferenciar maiúsculas, inclusive acentuadas) ou cria.
fn replace_tags(db: &Db, tx_id: i64, tags: &[String]) -> Res<()> {
    db.run(
        "DELETE FROM transaction_tags WHERE transaction_id = ?",
        [tx_id],
    )?;
    if tags.is_empty() {
        return Ok(());
    }
    // `new Map(...)`: com dois nomes iguais em minúsculas, vale o último da consulta.
    let existing: Vec<(String, Value)> = {
        let mut st = db.conn().prepare("SELECT id, name FROM tags")?;
        let rows = st.query_map([], |r| cells(r, 2))?;
        let mut out = Vec::new();
        for r in rows {
            let r = r?;
            out.push((lower(&text(&r[1], "etiqueta")?), r[0].clone()));
        }
        out
    };
    for name in tags {
        let key = lower(name);
        let id = match existing.iter().rev().find(|(k, _)| *k == key) {
            Some((_, id)) => int(id, "etiqueta")?,
            None => {
                db.run("INSERT INTO tags (name) VALUES (?)", [name])?
                    .last_insert_rowid
            }
        };
        db.run(
            "INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)",
            [tx_id, id],
        )?;
    }
    Ok(())
}

// ---- Pessoas ----

/// A pessoa de um lançamento gravado: `person` (já conferida) ou ninguém.
pub(crate) fn set_person(db: &Db, tx_id: i64, person: Option<i64>) -> Res<()> {
    db.run(
        "DELETE FROM transaction_people WHERE transaction_id = ?",
        [tx_id],
    )?;
    if let Some(p) = person {
        db.run(
            "INSERT INTO transaction_people (transaction_id, person_id) VALUES (?, ?)",
            [tx_id, p],
        )?;
    }
    Ok(())
}

fn person_exists(db: &Db, id: i64) -> Res<bool> {
    Ok(db
        .conn()
        .query_row("SELECT 1 FROM people WHERE id = ?", [id], |_| Ok(()))
        .optional()?
        .is_some())
}

/// A pessoa que o lançamento fica tendo: a pedida (ausente = a que já tinha, ou ninguém num novo). Pessoa que não
/// existe, ou pessoa numa transferência → 'pessoa'. Uma transferência sem pessoa pedida fica sem a que tinha.
fn person_for(
    db: &Db,
    kind: TxKind,
    asked: Option<Option<i64>>,
    stored: Option<i64>,
) -> Res<Option<i64>> {
    let chosen = match asked {
        Some(p) => p,
        None if kind == TxKind::Transferencia => None,
        None => stored,
    };
    if let Some(p) = chosen {
        if kind == TxKind::Transferencia || !person_exists(db, p)? {
            return Err(AppError::validation(&["pessoa"]));
        }
    }
    Ok(chosen)
}

// ---- Escrita ----

fn assert_valid(db: &Db, i: &TransactionInput, stored: Option<&Transaction>) -> Res<()> {
    let (accounts, categories, cards) = (
        accounts_for_validation(db)?,
        categories_for_validation(db)?,
        cards_for_validation(db)?,
    );
    let ctx = TxCtx {
        accounts: &accounts,
        categories: &categories,
        cards: &cards,
        stored,
    };
    let errors = validate_transaction(i, &ctx);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(AppError::validation(&errors))
    }
}

/// Tudo o que vai numa linha de `transactions`, menos o id e as etiquetas.
struct Columns {
    kind: TxKind,
    status: TxStatus,
    date: String,
    amount_cents: i64,
    account_id: Option<i64>,
    card_id: Option<i64>,
    dest_account_id: Option<i64>,
    dest_card_id: Option<i64>,
    invoice_id: Option<i64>,
    invoice_moved: bool,
    installment: Option<Installment>,
    recurrence: Option<RecurrenceLink>,
    category_id: Option<i64>,
    description: String,
    notes: String,
}

/// Onde uma linha de cartão fica: fatura, "movida" e parcela.
struct Placement {
    invoice_id: i64,
    moved: bool,
    installment: Option<Installment>,
}

fn opt(v: Option<i64>) -> Value {
    v.map_or(Value::Null, Value::Integer)
}

fn column_values(c: &Columns) -> Vec<Value> {
    vec![
        Value::Text(kind_text(c.kind).into()),
        Value::Text(status_text(c.status).into()),
        Value::Text(c.date.clone()),
        Value::Integer(c.amount_cents),
        opt(c.account_id),
        opt(c.card_id),
        opt(c.dest_account_id),
        opt(c.dest_card_id),
        opt(c.invoice_id),
        Value::Integer(i64::from(c.invoice_moved)),
        opt(c.installment.as_ref().map(|i| i.group)),
        opt(c.installment.as_ref().map(|i| i.number)),
        opt(c.installment.as_ref().map(|i| i.count)),
        opt(c.recurrence.as_ref().map(|r| r.id)),
        c.recurrence
            .as_ref()
            .map_or(Value::Null, |r| Value::Text(r.date.clone())),
        opt(c.category_id),
        Value::Text(c.description.clone()),
        Value::Text(c.notes.clone()),
    ]
}

/// Colunas de um lançamento de conta (sem `place`) ou de uma compra/estorno no cartão.
fn columns_of(
    i: &TransactionInput,
    place: Option<Placement>,
    recurrence: Option<RecurrenceLink>,
) -> Columns {
    let (invoice_id, invoice_moved, installment) = match place {
        Some(p) => (Some(p.invoice_id), p.moved, p.installment),
        None => (None, false, None),
    };
    Columns {
        kind: i.kind,
        status: i.status,
        date: i.date.clone(),
        amount_cents: i.amount_cents,
        account_id: i.account_id,
        card_id: i.card_id,
        dest_account_id: i.dest_account_id,
        dest_card_id: None,
        invoice_id,
        invoice_moved,
        installment,
        recurrence,
        category_id: i.category_id,
        description: js_trim(&i.description).to_string(),
        notes: i.notes.clone(),
    }
}

/// Grava uma linha nova (com o id pedido, se vier) e as etiquetas; devolve o id.
fn insert_row(db: &Db, c: &Columns, tags: &[String], id: Option<i64>) -> Res<i64> {
    let sql = format!(
        "INSERT INTO transactions ({}{COLUMN_LIST})
     VALUES ({}{})",
        if id.is_some() { "id, " } else { "" },
        if id.is_some() { "?, " } else { "" },
        vec!["?"; 18].join(", ")
    );
    let values: Vec<Value> = id
        .map(Value::Integer)
        .into_iter()
        .chain(column_values(c))
        .collect();
    let r = db.run(&sql, params_from_iter(values))?;
    replace_tags(db, r.last_insert_rowid, tags)?;
    Ok(r.last_insert_rowid)
}

fn update_row(db: &Db, id: i64, c: &Columns, tags: &[String]) -> Res<()> {
    let sets = COLUMN_LIST
        .split(',')
        .map(|col| format!("{} = ?", js_trim(col)))
        .collect::<Vec<_>>()
        .join(", ");
    let mut values = column_values(c);
    values.push(Value::Integer(id));
    db.run(
        &format!("UPDATE transactions SET {sets}, updated_at = CURRENT_TIMESTAMP WHERE id = ?"),
        params_from_iter(values),
    )?;
    replace_tags(db, id, tags)
}

fn by_ids(db: &Db, ids: &[i64]) -> Res<Vec<Transaction>> {
    ids.iter().map(|id| written(db, *id)).collect()
}

/// Parcelas do grupo a partir do número `from`, em ordem.
fn group_rows(db: &Db, group: i64, from: i64) -> Res<Vec<Transaction>> {
    let rows = tx_rows(
        db,
        &format!(
            "SELECT {COLUMNS} FROM transactions WHERE installment_group = ? AND installment_number >= ? ORDER BY installment_number"
        ),
        [group, from],
    )?;
    hydrate(db, &rows)
}

fn invoice_of(db: &Db, card_id: i64, invoice_id: Option<i64>) -> Res<Option<Invoice>> {
    Ok(list_invoices(db, card_id)?
        .into_iter()
        .find(|x| Some(x.id) == invoice_id))
}

fn cycles(invoices: &[Invoice]) -> Vec<StoredCycle> {
    invoices.iter().map(StoredCycle::from).collect()
}

/// Piso do contador de grupos: com a chave guardada, o maior grupo + 1; sem ela (ou com um valor que não
/// serve), depois de todo grupo e de todo id (grupos antigos tinham o id da parcela 1).
fn group_floor(db: &Db) -> Res<i64> {
    // O `Number(getSetting(...))` do TS, também com um blob guardado (`Number(Uint8Array)`), como o contador de
    // sequência lê: um valor que não serve usa os ids, nunca falha.
    let with_ids = crate::repo::sequence::stored(db, GROUP_COUNTER_KEY)?.is_none();
    let n = db.conn().query_row(
        &format!(
            "SELECT MAX(COALESCE(MAX(installment_group), 0), {}) + 1 AS n FROM transactions",
            if with_ids {
                "COALESCE(MAX(id), 0)"
            } else {
                "0"
            }
        ),
        [],
        |r| Ok(cell(r.get_ref(0)?)),
    )?;
    int(&n, "piso do grupo")
}

/// Entrega um número de grupo e avança o contador; dentro da transação que cria as parcelas (desfaz junto).
fn next_group(db: &Db) -> Res<i64> {
    next_in_sequence(db, GROUP_COUNTER_KEY, || group_floor(db))
}

/// Fatura do mês, recusando com 'data' um mês fora da faixa de datas (compra no fim de dezembro de 2999).
fn invoice_for_month(db: &Db, card_id: i64, m: &str) -> Res<Invoice> {
    if !is_month_key(m) {
        return Err(AppError::validation(&["data"]));
    }
    ensure_invoice(db, card_id, m)
}

/// Onde a linha já está, no mesmo cartão; `keep` = mesma data.
struct Current {
    invoice: Invoice,
    moved: bool,
    keep: bool,
}

/// Fatura de uma compra/estorno à vista ou da primeira parcela (`placeOnCard`). Com `keep`, `chosen` ausente ou
/// igual à atual → fica como está. `chosen` ausente → a da regra. Senão só a anterior, a da regra ou a seguinte
/// da data; fora da regra marca "movida".
fn place_on_card(
    db: &Db,
    card: &Card,
    date: &str,
    chosen: Option<&str>,
    current: Option<Current>,
) -> Res<(Invoice, bool)> {
    if let Some(c) = current {
        if c.keep && chosen.is_none_or(|m| m == c.invoice.close_month) {
            return Ok((c.invoice, c.moved));
        }
    }
    let choices = invoice_choices(
        date,
        card.closing_day,
        &cycles(&list_invoices(db, card.id)?),
    );
    let Some(chosen) = chosen else {
        return Ok((invoice_for_month(db, card.id, &choices.rule)?, false));
    };
    if chosen != choices.previous && chosen != choices.rule && chosen != choices.next {
        return Err(AppError::validation(&["fatura"]));
    }
    Ok((
        invoice_for_month(db, card.id, chosen)?,
        chosen != choices.rule,
    ))
}

/// `i.invoiceMonth` como o TS o lê (`== null` = sem escolha).
fn chosen_month(i: &TransactionInput) -> Option<&str> {
    i.invoice_month.as_ref().and_then(|m| m.as_deref())
}

/// Em cartão: define a fatura (regra, ou `invoice_month` se for a anterior/seguinte, que marca movida); com
/// `installments` > 1 cria o grupo (N linhas em faturas consecutivas, centavos que sobram na primeira, número de
/// grupo do contador) e devolve a parcela 1. Tudo numa transação.
pub fn create_transaction(db: &Db, i: &TransactionInput) -> Res<Transaction> {
    db.transaction(|| {
        assert_valid(db, i, None)?;
        let person = person_for(db, i.kind, i.person_id, None)?;
        let tags = clean_tags(&i.tags);
        let Some(card_id) = i.card_id else {
            let id = insert_row(db, &columns_of(i, None, None), &tags, None)?;
            set_person(db, id, person)?;
            return written(db, id);
        };

        let card = card_for_rules(db, card_id)?;
        let (invoice, moved) = place_on_card(db, &card, &i.date, chosen_month(i), None)?;
        let count = i.installments.unwrap_or(1);
        if count == 1 {
            let place = Placement {
                invoice_id: invoice.id,
                moved,
                installment: None,
            };
            let id = insert_row(db, &columns_of(i, Some(place), None), &tags, None)?;
            set_person(db, id, person)?;
            return written(db, id);
        }

        // Contagem e valor mínimo já conferidos (2..INSTALLMENTS_MAX, total ≥ count). A última parcela (data e
        // fatura) também tem de cair na faixa de datas dos lançamentos.
        if !is_tx_date(&add_months(&i.date, count - 1))
            || !is_month_key(&add_months_to_key(&invoice.close_month, count - 1))
        {
            return Err(AppError::validation(&["data"]));
        }
        let plan = plan_installments(&i.date, i.amount_cents, count, &invoice.close_month)
            .ok_or_else(|| AppError::Internal("Valor menor que o número de parcelas".into()))?;
        let group = next_group(db)?;
        let mut first = 0;
        for p in plan {
            let inv = if p.number == 1 {
                invoice.clone()
            } else {
                ensure_invoice(db, card.id, &p.close_month)?
            };
            let part = TransactionInput {
                date: p.date.clone(),
                amount_cents: p.amount_cents,
                ..i.clone()
            };
            let place = Placement {
                invoice_id: inv.id,
                moved,
                installment: Some(Installment {
                    group,
                    number: p.number,
                    count,
                }),
            };
            let id = insert_row(db, &columns_of(&part, Some(place), None), &tags, None)?;
            set_person(db, id, person)?;
            if p.number == 1 {
                first = id;
            }
        }
        written(db, first)
    })
}

/// "Só esta". Compra à vista no cartão: data ou cartão novos realocam pela regra e limpam a marca de movida (a não
/// ser que venha `invoice_month`). Parcela: continua despesa do mesmo cartão e a fatura não muda → senão
/// 'parcelas'. Pagamento de fatura não é editado aqui → 'fatura'.
pub fn update_transaction(db: &Db, id: i64, i: &TransactionInput) -> Res<Transaction> {
    db.transaction(|| {
        let stored = get_transaction(db, id)?.ok_or(AppError::NotFound("Lançamento"))?;
        if stored.dest_card_id.is_some() {
            return Err(AppError::validation(&["fatura"]));
        }
        assert_free(db, id)?;
        assert_valid(db, i, Some(&stored))?;
        let person = person_for(db, i.kind, i.person_id, stored.person_id)?;
        let mut place = None;
        let current = match stored.card_id {
            Some(card) => invoice_of(db, card, stored.invoice_id)?,
            None => None,
        };
        if let Some(inst) = &stored.installment {
            let chosen = chosen_month(i);
            if i.kind != TxKind::Despesa
                || i.card_id != stored.card_id
                || chosen
                    .is_some_and(|m| Some(m) != current.as_ref().map(|c| c.close_month.as_str()))
            {
                return Err(AppError::validation(&["parcelas"]));
            }
            let invoice_id = stored
                .invoice_id
                .ok_or_else(|| AppError::Internal(format!("parcela {id} sem fatura")))?;
            place = Some(Placement {
                invoice_id,
                moved: stored.invoice_moved,
                installment: Some(inst.clone()),
            });
        } else if let Some(card_id) = i.card_id {
            let here = match current {
                Some(invoice) if stored.card_id == i.card_id => Some(Current {
                    invoice,
                    moved: stored.invoice_moved,
                    keep: stored.date == i.date,
                }),
                _ => None,
            };
            let card = card_for_rules(db, card_id)?;
            let (invoice, moved) = place_on_card(db, &card, &i.date, chosen_month(i), here)?;
            place = Some(Placement {
                invoice_id: invoice.id,
                moved,
                installment: None,
            });
        }
        // Linha desligada de uma recorrência excluída: guarda a data da ocorrência (sem o id), para que desfazer
        // a exclusão da recorrência ainda consiga religá-la depois desta edição.
        let unlinked_date = if stored.recurrence.is_none() {
            db.conn()
                .query_row(
                    "SELECT recurrence_date AS d FROM transactions WHERE id = ?",
                    [id],
                    |r| Ok(cell(r.get_ref(0)?)),
                )
                .optional()?
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        update_row(
            db,
            id,
            &columns_of(i, place, stored.recurrence.clone()),
            &clean_tags(&i.tags),
        )?;
        set_person(db, id, person)?;
        if unlinked_date != Value::Null {
            // Sem `updated_at`, como no TS (a linha já foi marcada no UPDATE acima).
            db.run(
                "UPDATE transactions SET recurrence_date = ? WHERE id = ?",
                params![unlinked_date, id],
            )?;
        }
        written(db, id)
    })
}

/// "Esta e as próximas": valor, descrição, categoria, observação e etiquetas da parcela `id` em diante; cada uma
/// mantém data e fatura. Devolve as parcelas alteradas, em ordem.
pub fn update_group(db: &Db, id: i64, i: &TransactionInput) -> Res<Vec<Transaction>> {
    db.transaction(|| {
        let stored = get_transaction(db, id)?.ok_or(AppError::NotFound("Lançamento"))?;
        assert_valid(db, i, Some(&stored))?;
        let month = match stored.card_id {
            Some(card) => invoice_of(db, card, stored.invoice_id)?.map(|x| x.close_month),
            None => None,
        };
        let chosen = chosen_month(i);
        let inst = match &stored.installment {
            Some(inst)
                if i.kind == TxKind::Despesa
                    && i.card_id == stored.card_id
                    && i.date == stored.date
                    && chosen.is_none_or(|m| Some(m) == month.as_deref()) =>
            {
                inst
            }
            _ => return Err(AppError::validation(&["parcelas"])),
        };
        let rows = group_rows(db, inst.group, inst.number)?;
        let tags = clean_tags(&i.tags);
        let person = person_for(db, i.kind, i.person_id, stored.person_id)?;
        for r in &rows {
            db.run(
                "UPDATE transactions SET amount_cents = ?, category_id = ?, description = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?",
                params![
                    i.amount_cents,
                    i.category_id,
                    js_trim(&i.description),
                    i.notes,
                    r.id
                ],
            )?;
            replace_tags(db, r.id, &tags)?;
            if i.person_id.is_some() {
                set_person(db, r.id, person)?;
            }
        }
        by_ids(db, &rows.iter().map(|r| r.id).collect::<Vec<_>>())
    })
}

/// Remove a parcela `id` e as seguintes do grupo; devolve o que apagou, em ordem (para desfazer).
pub fn remove_group(db: &Db, id: i64) -> Res<Vec<Transaction>> {
    db.transaction(|| {
        let stored = get_transaction(db, id)?.ok_or(AppError::NotFound("Lançamento"))?;
        let Some(inst) = &stored.installment else {
            return Err(AppError::validation(&["parcelas"]));
        };
        let rows = group_rows(db, inst.group, inst.number)?;
        for r in &rows {
            // Etiquetas em cascata.
            db.run("DELETE FROM transactions WHERE id = ?", [r.id])?;
        }
        Ok(rows)
    })
}

/// A parcela da linha (o `r.installment!` do TS).
fn number_of(r: &Transaction) -> Res<i64> {
    r.installment
        .as_ref()
        .map(|i| i.number)
        .ok_or_else(|| AppError::Internal(format!("lançamento {} sem parcela", r.id)))
}

/// Fatura da regra da primeira linha de um grupo, tirada das faturas guardadas do grupo (`groupRule`). Não
/// movido → a fatura em que está. Movido → a vizinha (anterior ou seguinte) que a maioria das parcelas aponta
/// pela própria data, descontado o número; empate → a da regra pela data da menor parcela presente.
fn group_rule(
    rows: &[Transaction],
    months: &[String],
    closing_day: i64,
    invoices: &[Invoice],
) -> Res<String> {
    let current = &months[0];
    if !rows[0].invoice_moved {
        return Ok(current.clone());
    }
    let lead = number_of(&rows[0])?;
    let stored = cycles(invoices);
    let rule_of = |r: &Transaction| -> Res<String> {
        Ok(add_months_to_key(
            &invoice_month_for(&r.date, closing_day, &stored),
            lead - number_of(r)?,
        ))
    };
    let sides = [
        add_months_to_key(current, -1),
        add_months_to_key(current, 1),
    ];
    let mut votes = [0usize; 2];
    for (k, side) in sides.iter().enumerate() {
        for r in rows {
            if rule_of(r)? == *side {
                votes[k] += 1;
            }
        }
    }
    if votes[0] == votes[1] {
        rule_of(&rows[0])
    } else {
        Ok(sides[if votes[0] > votes[1] { 0 } else { 1 }].clone())
    }
}

/// Uma fatura para trás (−1) ou para a frente (1); parcela move o grupo inteiro. A primeira linha só vai para a
/// anterior, a da regra ou a seguinte; voltar para a da regra limpa a marca de movida. Lançamento de conta,
/// pagamento ou direção inválida → 'fatura'. Devolve as linhas movidas.
pub fn move_to_invoice(db: &Db, id: i64, direction: i64) -> Res<Vec<Transaction>> {
    db.transaction(|| {
        let stored = get_transaction(db, id)?.ok_or(AppError::NotFound("Lançamento"))?;
        let card_id = match stored.card_id {
            Some(c) if direction == -1 || direction == 1 => c,
            _ => return Err(AppError::validation(&["fatura"])),
        };
        let card = card_for_rules(db, card_id)?;
        let invoices = list_invoices(db, card.id)?;
        let rows = match &stored.installment {
            Some(inst) => group_rows(db, inst.group, 1)?,
            None => vec![stored.clone()],
        };
        let months = rows
            .iter()
            .map(|r| {
                invoices
                    .iter()
                    .find(|x| Some(x.id) == r.invoice_id)
                    .map(|x| x.close_month.clone())
                    .ok_or_else(|| AppError::Internal(format!("lançamento {} sem fatura", r.id)))
            })
            .collect::<Res<Vec<String>>>()?;
        let targets: Vec<String> = months
            .iter()
            .map(|m| add_months_to_key(m, direction))
            .collect();
        let rule = if stored.installment.is_some() {
            group_rule(&rows, &months, card.closing_day, &invoices)?
        } else {
            invoice_month_for(&stored.date, card.closing_day, &cycles(&invoices))
        };
        let window = [add_months_to_key(&rule, -1), rule.clone(), add_months_to_key(&rule, 1)];
        if !window.contains(&targets[0]) {
            return Err(AppError::validation(&["fatura"]));
        }
        let moved = i64::from(targets[0] != rule);
        for (r, target) in rows.iter().zip(&targets) {
            let inv = ensure_invoice(db, card.id, target)?;
            db.run(
                "UPDATE transactions SET invoice_id = ?, invoice_moved = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                [inv.id, moved, r.id],
            )?;
        }
        by_ids(db, &rows.iter().map(|r| r.id).collect::<Vec<_>>())
    })
}

/// Transferência paga da conta para o cartão, na fatura dada. Data depois de `today` → 'data'. Pagar a mais (ou
/// uma fatura já quitada) é aceito.
pub fn pay_invoice(db: &Db, p: &PaymentInput, today: &str) -> Res<Transaction> {
    db.transaction(|| {
        let cards = cards_for_validation(db)?;
        let card = cards.iter().find(|c| c.id == p.card_id);
        let invoices = match card {
            Some(c) => list_invoices(db, c.id)?,
            None => Vec::new(),
        };
        let errors = validate_payment(p, &accounts_for_validation(db)?, &cards, &invoices, today);
        let card = match card {
            Some(c) if errors.is_empty() => c,
            _ => return Err(AppError::validation(&errors)),
        };
        let columns = Columns {
            kind: TxKind::Transferencia,
            status: TxStatus::Pago,
            date: p.date.clone(),
            amount_cents: p.amount_cents,
            account_id: Some(p.account_id),
            card_id: None,
            dest_account_id: None,
            dest_card_id: Some(card.id),
            invoice_id: Some(p.invoice_id),
            invoice_moved: false,
            installment: None,
            recurrence: None,
            category_id: None,
            description: format!("Pagamento da fatura · {}", card.name),
            notes: String::new(),
        };
        let id = insert_row(db, &columns, &[], None)?;
        written(db, id)
    })
}

fn input_of(t: &Transaction) -> TransactionInput {
    TransactionInput {
        kind: t.kind,
        status: t.status,
        date: t.date.clone(),
        amount_cents: t.amount_cents,
        account_id: t.account_id,
        card_id: t.card_id,
        dest_account_id: t.dest_account_id,
        category_id: t.category_id,
        description: t.description.clone(),
        notes: t.notes.clone(),
        tags: t.tags.clone(),
        invoice_month: None,
        installments: None,
        person_id: None,
    }
}

/// O `Set` de códigos do TS: na ordem da primeira vez, sem repetir.
fn add_code(errors: &mut Vec<String>, code: &str) {
    if !errors.iter().any(|e| e == code) {
        errors.push(code.to_string());
    }
}

/// Confere se a linha pode voltar como estava. Conta, cartão e categoria arquivados depois valem se forem os
/// mesmos que ela tinha; o que não existe mais (conta, cartão, fatura) ou não combina é recusado com código.
fn restore_errors(db: &Db, t: &Transaction) -> Res<Vec<String>> {
    let mut errors = Vec::new();
    if let Some(dest_card) = t.dest_card_id {
        // Pagamento: a conta pode estar arquivada (era a dele) e a data pode ser qualquer uma válida.
        let mut accounts = accounts_for_validation(db)?;
        for a in &mut accounts {
            if Some(a.id) == t.account_id {
                a.archived = false;
            }
        }
        let payment = PaymentInput {
            card_id: dest_card,
            invoice_id: t.invoice_id.unwrap_or(0),
            account_id: t.account_id.unwrap_or(0),
            amount_cents: t.amount_cents,
            date: t.date.clone(),
        };
        let found = validate_payment(
            &payment,
            &accounts,
            &cards_for_validation(db)?,
            &list_invoices(db, dest_card)?,
            TX_DATE_MAX,
        );
        for e in found {
            add_code(&mut errors, e);
        }
        if t.kind != TxKind::Transferencia || t.status != TxStatus::Pago || t.invoice_moved {
            add_code(&mut errors, "fatura");
        }
        if t.card_id.is_some() || t.dest_account_id.is_some() {
            add_code(&mut errors, "destino");
        }
        if t.category_id.is_some() {
            add_code(&mut errors, "categoria");
        }
        if t.installment.is_some() {
            add_code(&mut errors, "parcelas");
        }
        return Ok(errors);
    }
    let (accounts, categories, cards) = (
        accounts_for_validation(db)?,
        categories_for_validation(db)?,
        cards_for_validation(db)?,
    );
    let ctx = TxCtx {
        accounts: &accounts,
        categories: &categories,
        cards: &cards,
        stored: Some(t),
    };
    for e in validate_transaction(&input_of(t), &ctx) {
        add_code(&mut errors, e);
    }
    match t.card_id {
        Some(card) => {
            if invoice_of(db, card, t.invoice_id)?.is_none() {
                add_code(&mut errors, "fatura");
            }
        }
        None => {
            if t.invoice_id.is_some() || t.invoice_moved {
                add_code(&mut errors, "fatura");
            }
        }
    }
    if let Some(n) = &t.installment {
        // `Number.isInteger` dos três: o tipo já garante.
        let ok = t.kind == TxKind::Despesa
            && t.card_id.is_some()
            && n.count >= 2
            && n.count <= INSTALLMENTS_MAX
            && n.number >= 1
            && n.number <= n.count;
        if !ok {
            add_code(&mut errors, "parcelas");
        }
    }
    Ok(errors)
}

/// Ocorrência de recorrência que ainda pode voltar: a recorrência existe e a data não foi ocupada por outra linha.
fn usable_recurrence(db: &Db, r: Option<&RecurrenceLink>) -> Res<Option<RecurrenceLink>> {
    let Some(r) = r.filter(|r| is_iso_date(&r.date)) else {
        return Ok(None);
    };
    let exists = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> Res<bool> {
        Ok(db
            .conn()
            .query_row(sql, p, |_| Ok(()))
            .optional()?
            .is_some())
    };
    if !exists("SELECT 1 AS x FROM recurrences WHERE id = ?", &[&r.id])? {
        return Ok(None);
    }
    if exists(
        "SELECT 1 AS x FROM transactions WHERE recurrence_id = ? AND recurrence_date = ?",
        &[&r.id, &r.date],
    )? {
        return Ok(None);
    }
    Ok(Some(r.clone()))
}

/// A mesma linha já está lá com o mesmo id (dinheiro, data, conta/cartão, fatura, parcela, categoria e textos
/// iguais): um segundo "Desfazer" do mesmo pacote. Grupo, recorrência, etiquetas e "movida" não entram.
fn already_back(live: &Transaction, t: &Transaction) -> bool {
    let number = |x: &Transaction| x.installment.as_ref().map(|i| i.number);
    let count = |x: &Transaction| x.installment.as_ref().map(|i| i.count);
    live.kind == t.kind
        && live.status == t.status
        && live.date == t.date
        && live.amount_cents == t.amount_cents
        && live.category_id == t.category_id
        && live.description == js_trim(&t.description)
        && live.notes == t.notes
        && live.account_id == t.account_id
        && live.card_id == t.card_id
        && live.dest_account_id == t.dest_account_id
        && live.dest_card_id == t.dest_card_id
        && live.invoice_id == t.invoice_id
        && number(live) == number(t)
        && count(live) == count(t)
}

fn row_exists(db: &Db, id: i64) -> Res<bool> {
    Ok(db
        .conn()
        .query_row("SELECT 1 AS x FROM transactions WHERE id = ?", [id], |_| {
            Ok(())
        })
        .optional()?
        .is_some())
}

/// Põe de volta linhas removidas ("Desfazer"), numa transação, devolvendo-as na ordem dada: a mesma fatura,
/// "movida", parcela, etiquetas e referências arquivadas que tinham. Recorrência que não existe mais volta como
/// `None`. Linha que já voltou (mesmo id e mesmo conteúdo) não é gravada de novo.
///
/// Ids: quais estão livres é decidido antes de gravar qualquer linha, e as de id livre entram primeiro (o SQLite
/// dá às outras `max(id)+1`, que roubaria um id livre de quem vem depois); as de id ocupado ganham id novo. Toda
/// parcela volta com o número de grupo que tinha, e o contador vai para depois dele.
pub fn restore_many(db: &Db, rows: &[Transaction]) -> Res<Vec<Transaction>> {
    db.transaction(|| {
        for t in rows {
            let errors = restore_errors(db, t)?;
            if !errors.is_empty() {
                return Err(AppError::validation(&errors));
            }
        }
        // Parcelas do mesmo grupo no pacote: mesmo cartão, mesma contagem, números diferentes.
        let mut by_group: Vec<(i64, Vec<&Transaction>)> = Vec::new();
        for t in rows {
            if let Some(inst) = &t.installment {
                match by_group.iter_mut().find(|(g, _)| *g == inst.group) {
                    Some((_, members)) => members.push(t),
                    None => by_group.push((inst.group, vec![t])),
                }
            }
        }
        for (_, members) in &by_group {
            let card_id = members[0].card_id;
            let count = members[0].installment.as_ref().map(|i| i.count);
            let mut numbers: Vec<Option<i64>> = Vec::new();
            for m in members {
                let n = m.installment.as_ref().map(|i| i.number);
                if !numbers.contains(&n) {
                    numbers.push(n);
                }
            }
            if numbers.len() != members.len()
                || members.iter().any(|m| {
                    m.card_id != card_id || m.installment.as_ref().map(|i| i.count) != count
                })
            {
                return Err(AppError::validation(&["parcelas"]));
            }
        }
        let mut ids = Vec::with_capacity(rows.len());
        for t in rows {
            ids.push(match get_transaction(db, t.id)? {
                Some(live) if already_back(&live, t) => live.id,
                _ => 0,
            });
        }
        let pending: Vec<usize> = (0..rows.len()).filter(|k| ids[*k] == 0).collect();

        let mut taken: Vec<i64> = Vec::new();
        let mut free: Vec<usize> = Vec::new();
        for &k in &pending {
            let id = rows[k].id;
            if !taken.contains(&id) && !row_exists(db, id)? {
                free.push(k);
            }
            taken.push(id);
        }
        let order = pending
            .iter()
            .filter(|k| free.contains(k))
            .chain(pending.iter().filter(|k| !free.contains(k)));
        for &k in order {
            let t = &rows[k];
            let columns = Columns {
                kind: t.kind,
                status: t.status,
                date: t.date.clone(),
                amount_cents: t.amount_cents,
                account_id: t.account_id,
                card_id: t.card_id,
                dest_account_id: t.dest_account_id,
                dest_card_id: t.dest_card_id,
                invoice_id: t.invoice_id,
                invoice_moved: t.invoice_moved,
                installment: t.installment.clone(),
                recurrence: usable_recurrence(db, t.recurrence.as_ref())?,
                category_id: t.category_id,
                description: js_trim(&t.description).to_string(),
                notes: t.notes.clone(),
            };
            let id = free.contains(&k).then_some(t.id);
            ids[k] = insert_row(db, &columns, &clean_tags(&t.tags), id)?;
            // A pessoa volta se ainda existir (apagada depois: o lançamento volta como meu).
            let person = match t.person_id {
                Some(p) if t.kind != TxKind::Transferencia && person_exists(db, p)? => Some(p),
                _ => None,
            };
            set_person(db, ids[k], person)?;
        }
        if let Some(max) = by_group.iter().map(|(g, _)| *g).max() {
            keep_sequence_above(db, GROUP_COUNTER_KEY, max)?;
        }
        by_ids(db, &ids)
    })
}

/// Põe de volta um lançamento excluído ("Desfazer"); ver [`restore_many`].
pub fn restore_transaction(db: &Db, t: &Transaction) -> Res<Transaction> {
    restore_many(db, std::slice::from_ref(t))?
        .pop()
        .ok_or_else(|| AppError::Internal("nada restaurado".into()))
}

pub fn remove_transaction(db: &Db, id: i64) -> Res<Transaction> {
    db.transaction(|| {
        let t = get_transaction(db, id)?.ok_or(AppError::NotFound("Lançamento"))?;
        assert_free(db, id)?;
        // `transaction_tags` some em cascata.
        db.run("DELETE FROM transactions WHERE id = ?", [id])?;
        Ok(t)
    })
}

/// Etiquetas em uso, em ordem alfabética.
/// O que ficou de contas fixas excluídas: linhas sem recorrência que guardam a data de uma ocorrência (a exclusão
/// solta a ligação e mantém a data, ver `remove_recurrence`). Até a 0.7.0, excluir uma conta fixa sempre deixava as
/// pagas; o "Corrigir saldo" das configurações as mostra para quem quiser apagá-las. Mais recentes primeiro.
pub fn leftovers(db: &Db) -> Res<Vec<Transaction>> {
    let rows = tx_rows(
        db,
        &format!(
            "SELECT {COLUMNS} FROM transactions WHERE recurrence_id IS NULL AND recurrence_date IS NOT NULL ORDER BY date DESC, id DESC"
        ),
        [],
    )?;
    hydrate(db, &rows)
}

/// Apaga, numa transação, as linhas `ids` que ainda são sobra de conta fixa excluída (ver [`leftovers`]); as que
/// não são mais (ou sumiram) ficam como estão. Devolve o que apagou, para o "Desfazer" ([`restore_leftovers`]).
pub fn remove_leftovers(db: &Db, ids: &[i64]) -> Res<Vec<Transaction>> {
    db.transaction(|| {
        let mut removed = Vec::new();
        for &id in ids {
            let rows = tx_rows(
                db,
                &format!(
                    "SELECT {COLUMNS} FROM transactions WHERE id = ? AND recurrence_id IS NULL AND recurrence_date IS NOT NULL"
                ),
                [id],
            )?;
            if let Some(t) = hydrate(db, &rows)?.pop() {
                assert_free(db, id)?;
                db.run("DELETE FROM transactions WHERE id = ?", [id])?;
                removed.push(t);
            }
        }
        Ok(removed)
    })
}

/// Desfaz [`remove_leftovers`]: as linhas voltam (ver [`restore_many`]) e continuam marcadas como sobra, com a
/// própria data no lugar da data da ocorrência (só a marca importa: a conta fixa não existe mais).
pub fn restore_leftovers(db: &Db, rows: &[Transaction]) -> Res<Vec<Transaction>> {
    db.transaction(|| {
        let back = restore_many(db, rows)?;
        for t in &back {
            db.run(
                "UPDATE transactions SET recurrence_date = date WHERE id = ? AND recurrence_id IS NULL",
                [t.id],
            )?;
        }
        Ok(back)
    })
}

pub fn list_tags(db: &Db) -> Res<Vec<String>> {
    let mut st = db.conn().prepare(
        "SELECT name FROM tags WHERE id IN (SELECT tag_id FROM transaction_tags) ORDER BY name COLLATE NOCASE",
    )?;
    let rows = st.query_map([], |r| Ok(cell(r.get_ref(0)?)))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(text(&r?, "etiqueta")?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests;
