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
/// data depois de `as_of` ainda não abate; compras e abatimentos depois de `as_of` vêm à parte. O TS tem `asOf`
/// opcional (`'9999-12-31'`): aqui quem chama passa.
pub fn invoice_sums(db: &Db, card_id: i64, as_of: &str) -> Res<Vec<InvoiceSums>> {
    let mut st = db.conn().prepare(
        "SELECT t.invoice_id AS invoiceId,
       SUM(CASE WHEN t.kind = 'despesa' THEN t.amount_cents ELSE 0 END) AS purchasesCents,
       SUM(CASE WHEN t.kind = 'despesa' AND t.date > ? THEN t.amount_cents ELSE 0 END) AS laterPurchasesCents,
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
        "SELECT i.card_id AS cardId, i.close_month AS closeMonth, (t.date <= ?) AS upToAsOf,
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
mod tests {
    use super::*;
    use crate::core::cycle::{invoice_month_for, StoredCycle};
    use crate::repo::accounts::{create_account, update_account, AccountInput, AccountPatch};
    use crate::repo::test_db::{mem, one, with_clock};
    use crate::shared::types::{AccountType, CreditKind};

    const CONTA: i64 = 1;
    const MERCADO: i64 = 1;

    struct Env {
        db: Db,
        nubank: Card,
        reembolso: i64,
    }

    fn setup(db: Db) -> Env {
        create_account(
            &db,
            &AccountInput {
                name: "Conta".into(),
                type_: AccountType::Corrente,
                initial_balance_cents: 0.0,
            },
        )
        .unwrap();
        let nubank = create_card(&db, &input("Nubank", 10, 20)).unwrap();
        let reembolso = one(
            &db,
            "SELECT id FROM categories WHERE name = 'Reembolso' AND kind = 'receita'",
        );
        Env {
            db,
            nubank,
            reembolso,
        }
    }

    fn env() -> Env {
        setup(mem())
    }

    fn input(name: &str, closing_day: i64, due_day: i64) -> CardInput {
        CardInput {
            name: name.into(),
            limit_cents: 100_000,
            closing_day,
            due_day,
            pay_account_id: Some(CONTA),
            art_key: None,
        }
    }

    fn patch_closing(day: i64) -> CardPatch {
        CardPatch {
            closing_day: Some(day),
            ..Default::default()
        }
    }

    #[derive(Clone, Copy, PartialEq)]
    enum Kind {
        Compra,
        Estorno,
        Pagamento,
    }

    /// Grava uma linha de cartão direto no banco (sem passar pelo fluxo de compra). Devolve o id.
    fn row(
        e: &Env,
        card: &Card,
        month: &str,
        date: &str,
        cents: i64,
        kind: Kind,
        moved: bool,
    ) -> i64 {
        let inv = ensure_invoice(&e.db, card.id, month).unwrap();
        if kind == Kind::Pagamento {
            return e
                .db
                .run(
                    "INSERT INTO transactions (kind, status, date, amount_cents, account_id, dest_card_id, invoice_id) VALUES ('transferencia', 'pago', ?, ?, ?, ?, ?)",
                    rusqlite::params![date, cents, CONTA, card.id, inv.id],
                )
                .unwrap()
                .last_insert_rowid;
        }
        let (k, cat) = if kind == Kind::Compra {
            ("despesa", MERCADO)
        } else {
            ("receita", e.reembolso)
        };
        e.db.run(
            "INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, invoice_moved, category_id) VALUES (?, 'pago', ?, ?, ?, ?, ?, ?)",
            rusqlite::params![k, date, cents, card.id, inv.id, i64::from(moved), cat],
        )
        .unwrap()
        .last_insert_rowid
    }

    fn compra(e: &Env, card: &Card, month: &str, date: &str, cents: i64) -> i64 {
        row(e, card, month, date, cents, Kind::Compra, false)
    }

    fn parcela(e: &Env, card: &Card, month: &str, date: &str, group: Option<i64>, n: i64) -> i64 {
        let id = compra(e, card, month, date, 3_000);
        e.db.run(
            "UPDATE transactions SET installment_group = ?, installment_number = ?, installment_count = 2 WHERE id = ?",
            rusqlite::params![group.unwrap_or(id), n, id],
        )
        .unwrap();
        id
    }

    fn month_of(e: &Env, id: i64) -> String {
        e.db.conn()
            .query_row(
                "SELECT i.close_month FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE t.id = ?",
                [id],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn invoice_of(e: &Env, card: &Card, m: &str) -> Option<Invoice> {
        list_invoices(&e.db, card.id)
            .unwrap()
            .into_iter()
            .find(|i| i.close_month == m)
    }

    fn dates(i: &Option<Invoice>) -> (String, String) {
        let i = i.as_ref().unwrap();
        (i.closing_date.clone(), i.due_date.clone())
    }

    fn d(a: &str, b: &str) -> (String, String) {
        (a.into(), b.into())
    }

    fn codes<T: std::fmt::Debug>(r: Res<T>) -> Vec<String> {
        match r {
            Err(AppError::Validation(c)) => c,
            other => panic!("esperava Validation, veio {other:?}"),
        }
    }

    #[test]
    fn cria_lista_e_le_com_nome_aparado_e_recusa_o_invalido() {
        let e = env();
        let c = create_card(
            &e.db,
            &CardInput {
                name: "  Inter  ".into(),
                art_key: Some("contas/corrente".into()),
                ..input("", 20, 28)
            },
        )
        .unwrap();
        assert_eq!(
            c,
            Card {
                id: 2,
                name: "Inter".into(),
                limit_cents: 100_000,
                closing_day: 20,
                due_day: 28,
                pay_account_id: Some(CONTA),
                art_key: Some("contas/corrente".into()),
                archived: false
            }
        );
        assert_eq!(get_card(&e.db, c.id).unwrap(), c);
        assert_eq!(list_cards(&e.db).unwrap(), [e.nubank.clone(), c]);
        assert!(matches!(
            get_card(&e.db, 999),
            Err(AppError::NotFound("Cartão"))
        ));
        assert!(matches!(
            update_card(&e.db, 999, &CardPatch::default(), "2026-12-07"),
            Err(AppError::NotFound("Cartão"))
        ));
        assert!(matches!(
            ensure_invoice(&e.db, 999, "2026-12"),
            Err(AppError::NotFound("Cartão"))
        ));
        let arquivada = create_account(
            &e.db,
            &AccountInput {
                name: "Antiga".into(),
                type_: AccountType::Dinheiro,
                initial_balance_cents: 0.0,
            },
        )
        .unwrap();
        let ap = AccountPatch {
            archived: Some(true),
            ..Default::default()
        };
        update_account(&e.db, arquivada.id, &ap).unwrap();
        let bad = CardInput {
            name: "".into(),
            limit_cents: -1,
            closing_day: 0,
            due_day: 32,
            pay_account_id: Some(arquivada.id),
            art_key: Some("x".into()),
        };
        assert_eq!(
            codes(create_card(&e.db, &bad)),
            [
                "nome",
                "limite",
                "fechamento",
                "vencimento",
                "conta",
                "arte"
            ]
        );
        assert_eq!(list_cards(&e.db).unwrap().len(), 2);
    }

    #[test]
    fn conta_que_paga_arquivada_vale_se_for_a_mesma() {
        let e = env();
        let ap = AccountPatch {
            archived: Some(true),
            ..Default::default()
        };
        update_account(&e.db, CONTA, &ap).unwrap();
        let p = CardPatch {
            name: Some("Roxinho".into()),
            ..Default::default()
        };
        let c = update_card(&e.db, e.nubank.id, &p, "2026-12-07").unwrap();
        assert_eq!(
            (c.name.as_str(), c.pay_account_id),
            ("Roxinho", Some(CONTA))
        );
        let outro = create_card(
            &e.db,
            &CardInput {
                pay_account_id: None,
                ..input("Inter", 20, 28)
            },
        )
        .unwrap();
        let p = CardPatch {
            pay_account_id: Some(Some(CONTA)),
            ..Default::default()
        };
        assert_eq!(
            codes(update_card(&e.db, outro.id, &p, "2026-12-07")),
            ["conta"]
        );
        // `null` apaga; inválido não muda nada.
        let p = CardPatch {
            pay_account_id: Some(None),
            archived: Some(true),
            ..Default::default()
        };
        let c = update_card(&e.db, e.nubank.id, &p, "2026-12-07").unwrap();
        assert_eq!((c.pay_account_id, c.archived), (None, true));
        let p = CardPatch {
            name: Some("Novo".into()),
            closing_day: Some(32),
            ..Default::default()
        };
        assert_eq!(
            codes(update_card(&e.db, e.nubank.id, &p, "2026-12-07")),
            ["fechamento"]
        );
        assert_eq!(get_card(&e.db, e.nubank.id).unwrap(), c);
    }

    #[test]
    fn fatura_e_criada_uma_vez_com_as_datas_do_cartao_naquele_momento() {
        let e = env();
        let a = ensure_invoice(&e.db, e.nubank.id, "2027-01").unwrap();
        assert_eq!(
            (a.closing_date.as_str(), a.due_date.as_str()),
            ("2027-01-10", "2027-01-20")
        );
        assert_eq!(ensure_invoice(&e.db, e.nubank.id, "2027-01").unwrap(), a);
        // Trocar só o nome não refaz; a fatura existente não é recriada com os dias novos.
        e.db.exec("UPDATE cards SET due_day = 25").unwrap();
        assert_eq!(ensure_invoice(&e.db, e.nubank.id, "2027-01").unwrap(), a);
        let c = create_card(&e.db, &input("Fim", 31, 7)).unwrap();
        let fev = ensure_invoice(&e.db, c.id, "2027-02").unwrap();
        assert_eq!(
            (fev.closing_date.as_str(), fev.due_date.as_str()),
            ("2027-02-28", "2027-03-07")
        );
        for m in ["2026-13", "2026-1", "26-12", "2026-12-01", "", "1899-12"] {
            assert_eq!(
                codes(ensure_invoice(&e.db, e.nubank.id, m)),
                ["fatura"],
                "{m:?}"
            );
        }
        assert_eq!(
            list_invoices(&e.db, e.nubank.id)
                .unwrap()
                .iter()
                .map(|i| i.close_month.as_str())
                .collect::<Vec<_>>(),
            ["2027-01"]
        );
    }

    #[test]
    fn trocar_o_fechamento_refaz_so_as_faturas_nao_fechadas() {
        let e = env();
        let n = e.nubank.clone(); // fechamento 10, vencimento 20
        let nov = ensure_invoice(&e.db, n.id, "2026-11").unwrap();
        let dez = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
        let c = compra(&e, &n, "2027-01", "2026-12-12", 4_000);
        ensure_invoice(&e.db, n.id, "2027-02").unwrap();
        // Só o vencimento: abertas e futuras.
        let p = CardPatch {
            due_day: Some(25),
            ..Default::default()
        };
        update_card(&e.db, n.id, &p, "2026-12-15").unwrap();
        assert_eq!(invoice_of(&e, &n, "2026-11").unwrap(), nov);
        assert_eq!(invoice_of(&e, &n, "2026-12").unwrap(), dez);
        assert_eq!(
            dates(&invoice_of(&e, &n, "2027-01")),
            d("2027-01-10", "2027-01-25")
        );
        assert_eq!(
            dates(&invoice_of(&e, &n, "2027-02")),
            d("2027-02-10", "2027-02-25")
        );
        assert_eq!(month_of(&e, c), "2027-01");
        // Nome e limite não mexem nas faturas.
        let before = list_invoices(&e.db, n.id).unwrap();
        let p = CardPatch {
            name: Some("Outro".into()),
            limit_cents: Some(1),
            ..Default::default()
        };
        update_card(&e.db, n.id, &p, "2026-12-05").unwrap();
        assert_eq!(list_invoices(&e.db, n.id).unwrap(), before);
    }

    #[test]
    fn fatura_aberta_so_muda_se_o_novo_fechamento_ainda_nao_passou() {
        for (today, closing, month) in [
            ("2026-12-09", "2026-12-10", "2027-01"),
            ("2026-12-10", "2026-12-20", "2026-12"),
            ("2026-12-11", "2026-12-20", "2026-12"),
        ] {
            let e = env();
            let c = create_card(&e.db, &input("Inter", 20, 28)).unwrap();
            let id = compra(&e, &c, "2026-12", "2026-12-10", 5_000);
            update_card(&e.db, c.id, &patch_closing(10), today).unwrap();
            assert_eq!(
                invoice_of(&e, &c, "2026-12").unwrap().closing_date,
                closing,
                "{today}"
            );
            assert_eq!(month_of(&e, id), month, "{today}");
        }
        // A aberta que manteve o fechamento antigo tem o vencimento refeito depois dele.
        let e = env();
        let c = create_card(&e.db, &input("Inter", 20, 28)).unwrap();
        ensure_invoice(&e.db, c.id, "2026-12").unwrap();
        update_card(&e.db, c.id, &patch_closing(10), "2026-12-15").unwrap();
        let p = CardPatch {
            due_day: Some(15),
            ..Default::default()
        };
        update_card(&e.db, c.id, &p, "2026-12-15").unwrap();
        assert_eq!(
            dates(&invoice_of(&e, &c, "2026-12")),
            d("2026-12-20", "2027-01-15")
        );
        let jan = ensure_invoice(&e.db, c.id, "2027-01").unwrap();
        assert_eq!(
            (jan.closing_date.as_str(), jan.due_date.as_str()),
            ("2027-01-10", "2027-01-15")
        );
        // Fechamento para mais tarde: fechamento e vencimento mudam juntos.
        let e = env();
        let n = create_card(&e.db, &input("N", 10, 20)).unwrap();
        let dez = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
        update_card(&e.db, n.id, &patch_closing(25), "2026-12-05").unwrap();
        assert_eq!(
            invoice_of(&e, &n, "2026-12").unwrap(),
            Invoice {
                closing_date: "2026-12-25".into(),
                due_date: "2027-01-20".into(),
                ..dez
            }
        );
    }

    #[test]
    fn compras_a_vista_nao_movidas_sao_realocadas_e_parcelas_ficam() {
        let (db, stamp) = with_clock();
        let e = setup(db);
        let n = create_card(&e.db, &input("N", 10, 20)).unwrap();
        ensure_invoice(&e.db, n.id, "2026-12").unwrap();
        let compra15 = compra(&e, &n, "2027-01", "2026-12-15", 4_000);
        let estorno = row(&e, &n, "2027-01", "2026-12-16", 1_000, Kind::Estorno, false);
        let movida = row(&e, &n, "2027-01", "2026-12-15", 4_000, Kind::Compra, true);
        let p1 = parcela(&e, &n, "2027-01", "2026-12-15", None, 1);
        let p2 = parcela(&e, &n, "2027-02", "2027-01-15", Some(p1), 2);
        let pagamento = row(
            &e,
            &n,
            "2027-01",
            "2026-12-04",
            2_000,
            Kind::Pagamento,
            false,
        );
        let ja_na_regra = compra(&e, &n, "2027-01", "2026-12-28", 500);
        // Compra numa fatura cuja regra nova aponta para uma fechada (nov, nunca guardada): fica.
        let fechada = compra(&e, &n, "2026-12", "2026-11-15", 700);
        stamp.set("2026-12-05 09:30:00");
        update_card(&e.db, n.id, &patch_closing(25), "2026-12-05").unwrap();
        let months: Vec<String> = [
            compra15,
            estorno,
            movida,
            p1,
            p2,
            pagamento,
            ja_na_regra,
            fechada,
        ]
        .iter()
        .map(|id| month_of(&e, *id))
        .collect();
        assert_eq!(
            months,
            [
                "2026-12", "2026-12", "2027-01", "2027-01", "2027-02", "2027-01", "2027-01",
                "2026-12"
            ]
        );
        assert!(invoice_of(&e, &n, "2026-11").is_none());
        // Só as linhas que mudaram de fatura ganham `updated_at` novo.
        let touched: Vec<i64> = {
            let mut st = e
                .db
                .conn()
                .prepare("SELECT id FROM transactions WHERE updated_at = '2026-12-05 09:30:00' ORDER BY id")
                .unwrap();
            let ids = st.query_map([], |r| r.get(0)).unwrap();
            ids.map(Result::unwrap).collect()
        };
        assert_eq!(touched, [compra15, estorno]);
    }

    #[test]
    fn fechamento_preso_ao_fim_do_mes_realoca_todas_as_nao_fechadas() {
        // 30 → 31 (hoje 15/01/2027): jan e mar mudam, fev e abr não; compras de 30/01 e 30/03 voltam.
        let e = env();
        let today = "2027-01-15";
        let c = create_card(&e.db, &input("Fim", 30, 5)).unwrap();
        for m in [
            "2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05",
        ] {
            ensure_invoice(&e.db, c.id, m).unwrap();
        }
        let specs = [
            ("2026-12", "2026-12-10"),
            ("2027-01", "2027-01-10"),
            ("2027-02", "2027-01-30"),
            ("2027-02", "2027-02-10"),
            ("2027-03", "2027-02-28"),
            ("2027-04", "2027-03-30"),
            ("2027-04", "2027-04-10"),
        ];
        let ids: Vec<i64> = specs
            .iter()
            .enumerate()
            .map(|(k, (m, date))| compra(&e, &c, m, date, 1_000 + k as i64))
            .collect();
        let movida = row(&e, &c, "2027-02", "2027-01-10", 999, Kind::Compra, true);
        let closed_before: Vec<Invoice> = list_invoices(&e.db, c.id)
            .unwrap()
            .into_iter()
            .filter(|i| i.closing_date.as_str() <= today)
            .collect();
        update_card(&e.db, c.id, &patch_closing(31), today).unwrap();
        let after = list_invoices(&e.db, c.id).unwrap();
        for inv in &closed_before {
            assert!(after.contains(inv));
        }
        let stored: Vec<StoredCycle> = after.iter().map(StoredCycle::from).collect();
        let months: Vec<String> = ids.iter().map(|id| month_of(&e, *id)).collect();
        assert_eq!(
            months,
            ["2026-12", "2027-01", "2027-01", "2027-02", "2027-03", "2027-03", "2027-04"]
        );
        for (k, (_, date)) in specs.iter().enumerate() {
            assert_eq!(months[k], invoice_month_for(date, 31, &stored), "{date}");
        }
        assert_eq!(month_of(&e, movida), "2027-02");
    }

    #[test]
    fn somas_e_fluxos_separam_o_que_tem_data_depois_de_hoje() {
        let e = env();
        let n = e.nubank.clone();
        compra(&e, &n, "2026-12", "2026-12-01", 30_000);
        let pag = row(
            &e,
            &n,
            "2026-12",
            "2026-12-12",
            10_000,
            Kind::Pagamento,
            false,
        );
        compra(&e, &n, "2027-01", "2026-12-12", 15_000);
        compra(&e, &n, "2027-01", "2026-12-18", 1_000);
        let est = row(&e, &n, "2027-01", "2026-12-20", 2_000, Kind::Estorno, false);
        let dez = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
        let jan = ensure_invoice(&e.db, n.id, "2027-01").unwrap();
        ensure_invoice(&e.db, n.id, "2027-02").unwrap(); // sem movimento: não aparece
        let sums = |inv: &Invoice, p: i64, lp: i64, c: i64, pay: i64, lc: i64| InvoiceSums {
            invoice_id: inv.id,
            purchases_cents: p,
            later_purchases_cents: Some(lp),
            credits_cents: c,
            payments_cents: pay,
            later_credits_cents: Some(lc),
        };
        assert_eq!(
            invoice_sums(&e.db, n.id, "9999-12-31").unwrap(),
            [
                sums(&dez, 30_000, 0, 0, 10_000, 0),
                sums(&jan, 16_000, 0, 2_000, 0, 0)
            ]
        );
        assert_eq!(
            invoice_sums(&e.db, n.id, "2026-12-15").unwrap(),
            [
                sums(&dez, 30_000, 0, 0, 10_000, 0),
                sums(&jan, 16_000, 1_000, 0, 0, 2_000)
            ]
        );
        let flow = |m: &str, up: bool, cents: i64| CardFlow {
            card_id: n.id,
            close_month: m.into(),
            up_to_as_of: up,
            cents,
        };
        assert_eq!(
            card_flows(&e.db, "2026-12-15").unwrap(),
            [
                flow("2026-12", true, 30_000),
                flow("2026-12", true, -10_000),
                flow("2027-01", true, 15_000),
                flow("2027-01", false, 1_000),
                flow("2027-01", false, -2_000),
            ]
        );
        let credit =
            |id: i64, inv: &Invoice, kind: CreditKind, date: &str, cents: i64| InvoiceCredit {
                invoice_id: inv.id,
                kind,
                date: date.into(),
                cents,
                id: Some(id),
            };
        assert_eq!(
            invoice_credits(&e.db, n.id, "2026-12-15").unwrap(),
            [credit(
                pag,
                &dez,
                CreditKind::Pagamento,
                "2026-12-12",
                10_000
            )]
        );
        assert_eq!(
            invoice_credits(&e.db, n.id, "2026-12-31").unwrap(),
            [
                credit(pag, &dez, CreditKind::Pagamento, "2026-12-12", 10_000),
                credit(est, &jan, CreditKind::Estorno, "2026-12-20", 2_000)
            ]
        );
        // Cartão arquivado fica fora dos fluxos, mas as somas continuam.
        let p = CardPatch {
            archived: Some(true),
            ..Default::default()
        };
        update_card(&e.db, n.id, &p, "2026-12-15").unwrap();
        assert!(card_flows(&e.db, "2026-12-15").unwrap().is_empty());
        assert_eq!(invoice_sums(&e.db, n.id, "9999-12-31").unwrap().len(), 2);
    }
    #[test]
    fn abatimentos_da_mesma_fatura_saem_por_data_e_nao_por_id() {
        let e = env();
        let n = e.nubank.clone();
        // O id mais baixo tem a data mais tarde: a ordem é `close_month, date, id`.
        let tarde = row(&e, &n, "2026-12", "2026-12-09", 1_000, Kind::Estorno, false);
        let cedo = row(
            &e,
            &n,
            "2026-12",
            "2026-12-02",
            2_000,
            Kind::Pagamento,
            false,
        );
        let ids: Vec<Option<i64>> = invoice_credits(&e.db, n.id, "2026-12-31")
            .unwrap()
            .iter()
            .map(|c| c.id)
            .collect();
        assert!(tarde < cedo);
        assert_eq!(ids, [Some(cedo), Some(tarde)]);
    }

    /// Uma linha gravada como num arquivo mexido à mão (sem chaves estrangeiras nem CHECKs).
    fn raw(db: &Db, sql: &str) {
        db.exec(&format!(
            "PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON; {sql}; PRAGMA ignore_check_constraints = OFF; PRAGMA foreign_keys = ON"
        ))
        .unwrap();
    }

    // Os esperados destes testes saíram do TS (`src/main/repo/cards.ts` rodado sobre as mesmas linhas).

    #[test]
    fn conta_que_paga_gravada_fora_do_tipo_segue_como_no_ts() {
        for value in ["1.5", "'abc'"] {
            let db = mem();
            create_account(
                &db,
                &AccountInput {
                    name: "A".into(),
                    type_: AccountType::Corrente,
                    initial_balance_cents: 0.0,
                },
            )
            .unwrap();
            raw(&db, &format!("INSERT INTO cards (id, name, closing_day, due_day, pay_account_id) VALUES (1, 'C', 10, 20, {value})"));
            // TS: a lista traz 1.5 / "abc"; `Card.pay_account_id` não guarda.
            assert!(
                matches!(list_cards(&db), Err(AppError::Internal(_))),
                "{value}"
            );
            // TS: editar sem trocar a conta → ['conta']; trocando, grava.
            let name = CardPatch {
                name: Some("D".into()),
                ..Default::default()
            };
            assert_eq!(
                codes(update_card(&db, 1, &name, "2026-12-08")),
                ["conta"],
                "{value}"
            );
            let pay = |p: Option<i64>| CardPatch {
                pay_account_id: Some(p),
                ..Default::default()
            };
            assert_eq!(
                update_card(&db, 1, &pay(Some(1)), "2026-12-08")
                    .unwrap()
                    .pay_account_id,
                Some(1)
            );
            raw(&db, &format!("UPDATE cards SET pay_account_id = {value}"));
            assert_eq!(
                update_card(&db, 1, &pay(None), "2026-12-08")
                    .unwrap()
                    .pay_account_id,
                None
            );
            raw(&db, &format!("UPDATE cards SET pay_account_id = {value}"));
            // TS: a fatura sai com os dias do cartão.
            let inv = ensure_invoice(&db, 1, "2026-12").unwrap();
            assert_eq!(
                (inv.closing_date.as_str(), inv.due_date.as_str()),
                ("2026-12-10", "2026-12-20")
            );
        }
    }

    #[test]
    fn nome_e_arte_que_nao_sao_utf8_ou_sao_blob_leem_como_no_ts() {
        let db = mem();
        raw(&db, "INSERT INTO cards (id, name, closing_day, due_day, art_key) VALUES (1, CAST(X'2043FF' AS TEXT), 10, 20, CAST(X'63FF' AS TEXT))");
        let c = get_card(&db, 1).unwrap();
        assert_eq!(
            (c.name.as_str(), c.art_key.as_deref()),
            (" C\u{FFFD}", Some("c\u{FFFD}"))
        );
        // TS: a arte decodificada não está na lista → ['arte']; sem arte, grava o nome decodificado e aparado.
        assert_eq!(
            codes(update_card(&db, 1, &CardPatch::default(), "2026-12-08")),
            ["arte"]
        );
        let no_art = CardPatch {
            art_key: Some(None),
            ..Default::default()
        };
        assert_eq!(
            update_card(&db, 1, &no_art, "2026-12-08").unwrap().name,
            "C\u{FFFD}"
        );
        assert_eq!(
            one::<String>(&db, "SELECT hex(name) FROM cards"),
            "43EFBFBD"
        );
        // Blob no nome e na arte: TS ['nome', 'arte']; trocando o nome, ['arte'].
        raw(&db, "INSERT INTO cards (id, name, closing_day, due_day, art_key) VALUES (2, X'43', 10, 20, X'63')");
        assert!(matches!(list_cards(&db), Err(AppError::Internal(_))));
        assert_eq!(
            codes(update_card(&db, 2, &CardPatch::default(), "2026-12-08")),
            ["nome", "arte"]
        );
        let name = CardPatch {
            name: Some("X".into()),
            ..Default::default()
        };
        assert_eq!(codes(update_card(&db, 2, &name, "2026-12-08")), ["arte"]);
    }

    #[test]
    fn conta_com_saldo_fora_do_tipo_ainda_paga_cartao_como_no_ts() {
        for value in ["10.5", "'abc'", "X'35'"] {
            let db = mem();
            raw(&db, &format!("INSERT INTO accounts (id, name, type, initial_balance_cents) VALUES (1, 'A', 'corrente', {value})"));
            // TS: criar e editar o cartão funcionam (o `validateCard` só olha id e arquivada).
            let c = create_card(&db, &input("C", 10, 20)).unwrap();
            let p = CardPatch {
                name: Some("D".into()),
                ..Default::default()
            };
            assert_eq!(
                update_card(&db, c.id, &p, "2026-12-08").unwrap().name,
                "D",
                "{value}"
            );
        }
    }

    #[test]
    fn lancamento_com_valor_ou_data_fora_do_tipo_nas_somas_como_no_ts() {
        let e = env();
        let n = e.nubank.clone();
        let inv = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
        raw(&e.db, &format!(
            "INSERT INTO transactions (id, kind, status, date, amount_cents, card_id, invoice_id, category_id) VALUES (20, 'receita', 'pago', CAST(X'323032362D31322D3032FF' AS TEXT), 300, {}, {}, {})",
            n.id, inv.id, e.reembolso
        ));
        // TS: a data vem decodificada ("2026-12-02�").
        let c = invoice_credits(&e.db, n.id, "9999-12-31").unwrap();
        assert_eq!(
            (c[0].date.as_str(), c[0].cents),
            ("2026-12-02\u{FFFD}", 300)
        );
        // TS: 10.5 nas somas e nos fluxos e "abc" no abatimento; os centavos i64 não guardam.
        raw(&e.db, &format!(
            "INSERT INTO transactions (id, kind, status, date, amount_cents, card_id, invoice_id, category_id) VALUES (21, 'despesa', 'pago', '2026-12-01', 10.5, {}, {}, 1)",
            n.id, inv.id
        ));
        assert!(matches!(
            invoice_sums(&e.db, n.id, "2026-12-15"),
            Err(AppError::Internal(_))
        ));
        assert!(matches!(
            card_flows(&e.db, "2026-12-15"),
            Err(AppError::Internal(_))
        ));
        raw(
            &e.db,
            "UPDATE transactions SET amount_cents = 'abc' WHERE id = 20",
        );
        assert!(matches!(
            invoice_credits(&e.db, n.id, "9999-12-31"),
            Err(AppError::Internal(_))
        ));
        // TS: trocar o fechamento realoca lendo essas linhas sem falhar.
        update_card(&e.db, n.id, &patch_closing(25), "2026-11-01").unwrap();
        assert_eq!(month_of(&e, 21), "2026-12");
    }
}
