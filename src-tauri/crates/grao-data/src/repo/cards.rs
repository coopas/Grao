//! Porta de `src/main/repo/cards.ts`.

use super::accounts::accounts_for_validation;
use super::errors::{AppError, Res};
use super::JsValue;
use crate::core::cycle::{closing_date, due_date, invoice_month_for, CardDays, StoredCycle};
use crate::db::connection::Db;
use crate::shared::text::{js_number, js_slice, js_trim};
use crate::shared::types::{
    Card, CardFlow, CardInput, CardPatch, CreditKind, Invoice, InvoiceCredit, InvoiceSums,
};
use crate::shared::validate::{is_month_key, validate_card};
use rusqlite::{params, params_from_iter, OptionalExtension, Row};

const CARD_COLUMNS: &str =
    "id, name, limit_cents, closing_day, due_day, pay_account_id, art_key, archived";
const INVOICE_COLUMNS: &str = "id, card_id, close_month, closing_date, due_date";

/// A linha como o `node:sqlite` a devolve (o `CardRow` do TS). Limite, dias e `archived` têm CHECK que prende o
/// tipo (inteiro; `archived` 0 ou 1); nome, conta que paga e arte não têm, e são lidos como o JS os vê
/// ([`JsValue`]): a conta que paga só tem a chave estrangeira.
struct CardRow {
    id: i64,
    name: JsValue,
    limit_cents: i64,
    closing_day: i64,
    due_day: i64,
    pay_account_id: JsValue,
    art_key: JsValue,
    archived: JsValue,
}

fn read_card(r: &Row) -> rusqlite::Result<CardRow> {
    Ok(CardRow {
        id: r.get(0)?,
        name: JsValue::at(r, 1)?,
        limit_cents: r.get(2)?,
        closing_day: r.get(3)?,
        due_day: r.get(4)?,
        pay_account_id: JsValue::at(r, 5)?,
        art_key: JsValue::at(r, 6)?,
        archived: JsValue::at(r, 7)?,
    })
}

/// `toCard`. O que o tipo `Card` não guarda (conta que paga quebrada, em texto ou em blob; nome ou arte em blob)
/// vira `Internal`; o TS devolveria o valor cru.
fn to_card(r: CardRow) -> Res<Card> {
    let what = format!("cartão {}", r.id);
    Ok(Card {
        id: r.id,
        limit_cents: r.limit_cents,
        closing_day: r.closing_day,
        due_day: r.due_day,
        pay_account_id: r
            .pay_account_id
            .to_opt_int(&format!("{what}: conta que paga"))?,
        archived: r.archived.is_one(),
        name: r.name.into_text(&format!("{what}: nome"))?,
        art_key: r.art_key.into_opt_text(&format!("{what}: arte"))?,
    })
}

fn read_invoice(r: &Row) -> rusqlite::Result<Invoice> {
    Ok(Invoice {
        id: r.get(0)?,
        card_id: r.get(1)?,
        close_month: r.get(2)?,
        closing_date: r.get(3)?,
        due_date: r.get(4)?,
    })
}

pub fn list_cards(db: &Db) -> Res<Vec<Card>> {
    let mut st = db
        .conn()
        .prepare(&format!("SELECT {CARD_COLUMNS} FROM cards ORDER BY id"))?;
    let rows = st.query_map([], read_card)?;
    rows.map(|r| to_card(r?)).collect()
}

/// `${v}` do JS: o texto como está; número, blob (`Uint8Array`: os bytes separados por vírgula) e `null` como o
/// template literal os escreve.
pub(crate) fn js_text(v: &JsValue) -> String {
    use crate::shared::text::js_number_text;
    match v {
        JsValue::Null => "null".into(),
        JsValue::Int(i) => i.to_string(),
        JsValue::Real(f) => js_number_text(*f),
        JsValue::Text(s) => s.clone(),
        JsValue::Blob(b) => b
            .iter()
            .map(|x| x.to_string())
            .collect::<Vec<_>>()
            .join(","),
    }
}

/// O cartão como as regras o usam (validação, fatura da regra, descrição do pagamento): id, dias, `archived` e
/// o nome como `${card.name}` o escreve. Nunca falha por causa de uma coluna sem CHECK (nome, conta que paga,
/// arte), como o `listCards`/`getCard` do TS, que devolve o valor cru; o que o tipo não guarda vem zerado (conta
/// que paga e arte `None`), e nenhuma regra que usa esta leitura olha esses dois campos.
fn card_for_rules_of(r: CardRow) -> Card {
    Card {
        id: r.id,
        name: js_text(&r.name),
        limit_cents: r.limit_cents,
        closing_day: r.closing_day,
        due_day: r.due_day,
        pay_account_id: r.pay_account_id.to_opt_int("").unwrap_or(None),
        art_key: r.art_key.into_opt_text("").unwrap_or(None),
        archived: r.archived.is_one(),
    }
}

/// `listCards(db)` para as regras de lançamentos e recorrências (ver [`card_for_rules_of`]).
pub(crate) fn cards_for_validation(db: &Db) -> Res<Vec<Card>> {
    let mut st = db
        .conn()
        .prepare(&format!("SELECT {CARD_COLUMNS} FROM cards ORDER BY id"))?;
    let rows = st.query_map([], read_card)?;
    rows.map(|r| Ok(card_for_rules_of(r?))).collect()
}

/// `getCard(db, id)` para as regras (ver [`card_for_rules_of`]); cartão que não existe → `NotFound("Cartão")`.
pub(crate) fn card_for_rules(db: &Db, id: i64) -> Res<Card> {
    Ok(card_for_rules_of(get_row(db, id)?))
}

/// O `getCard` do TS antes do `toCard`.
fn get_row(db: &Db, id: i64) -> Res<CardRow> {
    db.conn()
        .query_row(
            &format!("SELECT {CARD_COLUMNS} FROM cards WHERE id = ?"),
            [id],
            read_card,
        )
        .optional()?
        .ok_or(AppError::NotFound("Cartão"))
}

pub fn get_card(db: &Db, id: i64) -> Res<Card> {
    to_card(get_row(db, id)?)
}

pub fn create_card(db: &Db, i: &CardInput) -> Res<Card> {
    let errors = validate_card(i, &accounts_for_validation(db)?, None);
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    let r = db.run(
        "INSERT INTO cards (name, limit_cents, closing_day, due_day, pay_account_id, art_key) VALUES (?, ?, ?, ?, ?, ?)",
        params![
            js_trim(&i.name),
            i.limit_cents,
            i.closing_day,
            i.due_day,
            i.pay_account_id,
            i.art_key
        ],
    )?;
    get_card(db, r.last_insert_rowid)
}

/// Mudança de fechamento/vencimento refaz as datas das faturas com fechamento depois de `today`; a aberta só se
/// o novo fechamento ainda for depois de `today`. Mudando o fechamento, realoca as compras à vista não movidas
/// dessas faturas. Tudo numa transação. (O `arquivado` do TS para `archived` que não é booleano não existe aqui:
/// o tipo já é `bool`, e a guarda da ponte recusa antes.)
pub fn update_card(db: &Db, id: i64, p: &CardPatch, today: &str) -> Res<Card> {
    db.transaction(|| {
        // A linha crua, como no TS: uma conta que paga ou uma arte gravada fora do tipo entra na validação.
        let current = get_row(db, id)?;
        let name = match &p.name {
            Some(n) => n.clone(),
            // Um nome que não é texto (blob) não passa no `isName` do TS: vale como vazio, e dá `nome`.
            None => current.name.text().unwrap_or("").to_string(),
        };
        let pay = match p.pay_account_id {
            Some(Some(x)) => JsValue::Int(x),
            Some(None) => JsValue::Null,
            None => current.pay_account_id.clone(),
        };
        let art = match &p.art_key {
            Some(Some(a)) => JsValue::Text(a.clone()),
            Some(None) => JsValue::Null,
            None => current.art_key.clone(),
        };
        let next = CardInput {
            name,
            limit_cents: p.limit_cents.unwrap_or(current.limit_cents),
            closing_day: p.closing_day.unwrap_or(current.closing_day),
            due_day: p.due_day.unwrap_or(current.due_day),
            // Um id que não é inteiro (quebrado, texto, blob) não acha conta nenhuma: o TS dá `conta` (abaixo).
            pay_account_id: pay.to_opt_int("").ok().flatten(),
            // Arte que não é texto não está na lista: o TS dá `arte` (o vazio aqui também não está).
            art_key: match &art {
                JsValue::Null => None,
                a => Some(a.text().unwrap_or("").to_string()),
            },
        };
        let archived = p.archived.unwrap_or_else(|| current.archived.is_one());
        // Do `stored` o `validateCard` só usa a conta que paga.
        let stored = Card {
            id: current.id,
            name: String::new(),
            limit_cents: current.limit_cents,
            closing_day: current.closing_day,
            due_day: current.due_day,
            pay_account_id: current.pay_account_id.to_opt_int("").ok().flatten(),
            art_key: None,
            archived: false,
        };
        let mut errors = validate_card(&next, &accounts_for_validation(db)?, Some(&stored));
        if pay != JsValue::Null && next.pay_account_id.is_none() {
            let at = errors.iter().position(|c| *c == "arte").unwrap_or(errors.len());
            errors.insert(at, "conta");
        }
        if !errors.is_empty() {
            return Err(AppError::validation(&errors));
        }
        db.run(
            "UPDATE cards SET name = ?, limit_cents = ?, closing_day = ?, due_day = ?, pay_account_id = ?, art_key = ?, archived = ?
       WHERE id = ?",
            params![
                js_trim(&next.name),
                next.limit_cents,
                next.closing_day,
                next.due_day,
                pay,
                art,
                i64::from(archived),
                id
            ],
        )?;
        if next.closing_day != current.closing_day || next.due_day != current.due_day {
            let days = CardDays {
                closing_day: next.closing_day,
                due_day: next.due_day,
            };
            redo_cycles(db, id, &days, today, next.closing_day != current.closing_day)?;
        }
        get_card(db, id)
    })
}

/// Faturas ainda não fechadas (fechamento depois de `today`) ganham as datas dos dias novos. Se o novo fechamento
/// de uma delas já não for depois de `today` (só pode ser a aberta), ela mantém o fechamento e só o vencimento é
/// refeito, sempre depois do fechamento que ficou. Fechamento e vencimento mudam no mesmo UPDATE. Fatura fechada
/// nunca muda.
fn redo_cycles(
    db: &Db,
    card_id: i64,
    days: &CardDays,
    today: &str,
    closing_changed: bool,
) -> Res<()> {
    let pending: Vec<Invoice> = {
        let mut st = db.conn().prepare(&format!(
            "SELECT {INVOICE_COLUMNS} FROM invoices WHERE card_id = ? AND closing_date > ? ORDER BY close_month"
        ))?;
        let rows = st.query_map(params![card_id, today], read_invoice)?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for inv in &pending {
        let m = &inv.close_month;
        let mut closing = closing_date(m, days.closing_day);
        let due = if closing.as_str() > today {
            due_date(m, days)
        } else {
            closing = inv.closing_date.clone();
            // `Number(closing.slice(8, 10))`: o dia do fechamento que ficou (uma data válida, pela CHECK).
            let kept = CardDays {
                closing_day: js_number(&js_slice(&closing, 8, 10)) as i64,
                due_day: days.due_day,
            };
            due_date(m, &kept)
        };
        if closing == inv.closing_date && due == inv.due_date {
            continue;
        }
        db.run(
            "UPDATE invoices SET closing_date = ?, due_date = ? WHERE id = ?",
            params![closing, due, inv.id],
        )?;
    }
    // Todas as faturas não fechadas, não só as que mudaram de fechamento: a fatura de uma linha depende também do
    // fechamento da anterior (30 → 31 muda jan, mas fev continua 28/02 e perde a compra de 30/01).
    if closing_changed && !pending.is_empty() {
        let ids: Vec<i64> = pending.iter().map(|p| p.id).collect();
        reallocate(db, card_id, days, &ids, today)?;
    }
    Ok(())
}

/// Compras e estornos à vista que a pessoa não moveu, nas faturas ainda não fechadas, vão para a fatura da regra
/// (com os fechamentos guardados). Parcelas e pagamentos ficam. A linha nunca vai para uma fatura já fechada.
fn reallocate(db: &Db, card_id: i64, days: &CardDays, invoice_ids: &[i64], today: &str) -> Res<()> {
    let marks = vec!["?"; invoice_ids.len()].join(",");
    let rows: Vec<(i64, JsValue, i64)> = {
        let mut st = db.conn().prepare(&format!(
            "SELECT id, date, invoice_id FROM transactions
     WHERE card_id = ? AND invoice_id IN ({marks})
       AND invoice_moved = 0 AND installment_group IS NULL"
        ))?;
        let params = std::iter::once(card_id).chain(invoice_ids.iter().copied());
        let rows = st.query_map(params_from_iter(params), |r| {
            Ok((r.get(0)?, JsValue::at(r, 1)?, r.get(2)?))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut stored = list_invoices(db, card_id)?;
    for (id, date, invoice_id) in rows {
        // `date` não tem CHECK: texto que não é UTF-8 segue com U+FFFD, como no TS.
        let date = date.into_text(&format!("lançamento {id}: data"))?;
        let cycles: Vec<StoredCycle> = stored.iter().map(StoredCycle::from).collect();
        let m = invoice_month_for(&date, days.closing_day, &cycles);
        let found = stored.iter().find(|s| s.close_month == m).cloned();
        let target_closing = match &found {
            Some(t) => t.closing_date.clone(),
            None => closing_date(&m, days.closing_day),
        };
        if target_closing.as_str() <= today {
            continue;
        }
        let target = match found {
            Some(t) => t,
            None => {
                let t = ensure_invoice(db, card_id, &m)?;
                stored.push(t.clone());
                t
            }
        };
        if target.id != invoice_id {
            db.run(
                "UPDATE transactions SET invoice_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                [target.id, id],
            )?;
        }
    }
    Ok(())
}

/// Faturas guardadas do cartão, em ordem de fechamento.
pub fn list_invoices(db: &Db, card_id: i64) -> Res<Vec<Invoice>> {
    let mut st = db.conn().prepare(&format!(
        "SELECT {INVOICE_COLUMNS} FROM invoices WHERE card_id = ? ORDER BY close_month"
    ))?;
    let rows = st.query_map([card_id], read_invoice)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// A fatura do mês `close_month`; criada uma vez, com as datas do cartão naquele momento (nunca refeitas aqui).
pub fn ensure_invoice(db: &Db, card_id: i64, close_month: &str) -> Res<Invoice> {
    if !is_month_key(close_month) {
        return Err(AppError::validation(&["fatura"]));
    }
    // Só os dias importam: a linha crua basta (o TS também não converte nada que possa falhar).
    let card = get_row(db, card_id)?;
    let find = || {
        db.conn()
            .query_row(
                &format!(
                    "SELECT {INVOICE_COLUMNS} FROM invoices WHERE card_id = ? AND close_month = ?"
                ),
                params![card_id, close_month],
                read_invoice,
            )
            .optional()
    };
    if let Some(found) = find()? {
        return Ok(found);
    }
    let days = CardDays {
        closing_day: card.closing_day,
        due_day: card.due_day,
    };
    db.run(
        "INSERT INTO invoices (card_id, close_month, closing_date, due_date) VALUES (?, ?, ?, ?)
     ON CONFLICT (card_id, close_month) DO NOTHING",
        params![
            card_id,
            close_month,
            closing_date(close_month, card.closing_day),
            due_date(close_month, &days)
        ],
    )?;
    find()?.ok_or_else(|| AppError::Internal(format!("fatura {close_month} não gravada")))
}

/// Compras, estornos e pagamentos de cada fatura com movimento, em ordem de fechamento. Estorno ou pagamento com
/// data depois de `as_of` ainda não abate; compras e abatimentos depois de `as_of` vêm à parte. Parcela a partir
/// da 2ª nunca vem à parte: o banco a lança quando a fatura dela abre, não na data da compra + N meses. O TS tem `asOf`
/// opcional (`'9999-12-31'`): aqui quem chama passa.
pub fn invoice_sums(db: &Db, card_id: i64, as_of: &str) -> Res<Vec<InvoiceSums>> {
    let mut st = db.conn().prepare(
        "SELECT t.invoice_id AS invoiceId,
       SUM(CASE WHEN t.kind = 'despesa' THEN t.amount_cents ELSE 0 END) AS purchasesCents,
       SUM(CASE WHEN t.kind = 'despesa' AND t.date > ? AND COALESCE(t.installment_number, 1) <= 1 THEN t.amount_cents ELSE 0 END) AS laterPurchasesCents,
       SUM(CASE WHEN t.kind = 'receita' AND t.date <= ? THEN t.amount_cents ELSE 0 END) AS creditsCents,
       SUM(CASE WHEN t.kind = 'transferencia' AND t.date <= ? THEN t.amount_cents ELSE 0 END) AS paymentsCents,
       SUM(CASE WHEN t.kind IN ('receita', 'transferencia') AND t.date > ? THEN t.amount_cents ELSE 0 END) AS laterCreditsCents
     FROM transactions t JOIN invoices i ON i.id = t.invoice_id
     WHERE i.card_id = ?
     GROUP BY t.invoice_id
     ORDER BY i.close_month",
    )?;
    // `amount_cents` só tem `CHECK(amount_cents > 0)`, que não prende o tipo: um valor quebrado faz a soma sair
    // quebrada (o TS a devolve), e os centavos `i64` não a guardam (`Internal`).
    let mut rows = st.query(params![as_of, as_of, as_of, as_of, card_id])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let invoice_id: i64 = r.get(0)?;
        let cents =
            |i: usize| JsValue::at(r, i).map(|v| v.to_int(&format!("fatura {invoice_id}: soma")));
        out.push(InvoiceSums {
            invoice_id,
            purchases_cents: cents(1)??,
            later_purchases_cents: Some(cents(2)??),
            credits_cents: cents(3)??,
            payments_cents: cents(4)??,
            later_credits_cents: Some(cents(5)??),
        });
    }
    Ok(out)
}

/// De cada fatura do cartão, a parte das compras que é de outras pessoas (compras marcadas com alguém menos os
/// estornos marcados), por fatura. Uma consulta.
pub fn invoice_people_sums(db: &Db, card_id: i64) -> Res<Vec<(i64, i64)>> {
    let mut st = db.conn().prepare(
        "SELECT t.invoice_id,
       SUM(CASE WHEN t.kind = 'despesa' THEN t.amount_cents WHEN t.kind = 'receita' THEN -t.amount_cents ELSE 0 END)
     FROM transactions t JOIN transaction_people tp ON tp.transaction_id = t.id
     WHERE t.card_id = ? AND t.invoice_id IS NOT NULL
     GROUP BY t.invoice_id",
    )?;
    let rows = st.query_map([card_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Estornos e pagamentos do cartão com data até `as_of`, um por linha, com a fatura em que foram lançados.
pub fn invoice_credits(db: &Db, card_id: i64, as_of: &str) -> Res<Vec<InvoiceCredit>> {
    let mut st = db.conn().prepare(
        "SELECT t.id AS id, t.invoice_id AS invoiceId, CASE WHEN t.kind = 'receita' THEN 'estorno' ELSE 'pagamento' END AS kind,
       t.date AS date, t.amount_cents AS cents
     FROM transactions t JOIN invoices i ON i.id = t.invoice_id
     WHERE i.card_id = ? AND t.kind IN ('receita', 'transferencia') AND t.date <= ?
     ORDER BY i.close_month, t.date, t.id",
    )?;
    // `date` (sem CHECK) é lido como o JS o vê; `amount_cents` fora de inteiro o tipo não guarda (`Internal`).
    let mut rows = st.query(params![card_id, as_of])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let id: i64 = r.get(0)?;
        let kind: String = r.get(2)?;
        out.push(InvoiceCredit {
            id: Some(id),
            invoice_id: r.get(1)?,
            kind: if kind == "estorno" {
                CreditKind::Estorno
            } else {
                CreditKind::Pagamento
            },
            date: JsValue::at(r, 3)?.into_text(&format!("lançamento {id}: data"))?,
            cents: JsValue::at(r, 4)?.to_int(&format!("lançamento {id}: valor"))?,
        });
    }
    Ok(out)
}

/// Por cartão não arquivado e fatura: compras (+) numa linha, estornos e pagamentos (−) em outra, cada uma separada
/// pela data (até `as_of` ou depois).
pub fn card_flows(db: &Db, as_of: &str) -> Res<Vec<CardFlow>> {
    let mut st = db.conn().prepare(
        "SELECT i.card_id AS cardId, i.close_month AS closeMonth,
       (t.date <= ? OR (t.kind = 'despesa' AND COALESCE(t.installment_number, 1) > 1)) AS upToAsOf,
       SUM(CASE WHEN t.kind = 'despesa' THEN t.amount_cents ELSE -t.amount_cents END) AS cents
     FROM transactions t
       JOIN invoices i ON i.id = t.invoice_id
       JOIN cards c ON c.id = i.card_id
     WHERE c.archived = 0
     GROUP BY i.card_id, i.close_month, upToAsOf, t.kind = 'despesa'
     ORDER BY i.card_id, i.close_month, upToAsOf DESC, t.kind = 'despesa' DESC",
    )?;
    let mut rows = st.query([as_of])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let card_id: i64 = r.get(0)?;
        out.push(CardFlow {
            card_id,
            close_month: r.get(1)?,
            up_to_as_of: JsValue::at(r, 2)?.is_one(),
            // Soma quebrada (valor gravado quebrado): o tipo não guarda.
            cents: JsValue::at(r, 3)?.to_int(&format!("cartão {card_id}: fluxo"))?,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests;
