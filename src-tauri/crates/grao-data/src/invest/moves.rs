//! Aportar, reverter, conferir com o banco, mudar o percentual e encerrar. Cada gravação é uma transação só, com a
//! chave do pedido (`requestId`), a versão da caixinha e a conferência do saldo.

use super::link::{
    insert_snapshot, no_pending, pending, valid_bp, valid_cents, valid_date, valid_later,
    valid_text, valid_verified, Verified,
};
use super::position::{expected_at, manual_value, position, Position, World};
use super::refuse;
use super::store::{
    bump, insert_event, insert_lot, insert_posting, replay, Allocation, Basis, Book, Event,
    EventKind, EventState, Mode, NewEvent, NewLot, Profile, ProfileState, Role, Snapshot,
};
use crate::core::balances::account_balance;
use crate::core::di::di_day_on_or_after;
use crate::db::connection::Db;
use crate::repo::accounts::list_accounts;
use crate::repo::goals::brl;
use crate::repo::transactions::{
    all_transactions, create_transaction, get_transaction, update_transaction,
};
use crate::repo::{AppError, Res};
use crate::shared::dates::{add_days, is_tx_date};
use crate::shared::types::{Transaction, TransactionInput, TxKind, TxStatus};
use rusqlite::params;
use serde::{Deserialize, Serialize};

/// Um movimento da caixinha, com os lançamentos e as retenções dele.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventView {
    pub id: i64,
    pub account_id: i64,
    pub kind: EventKind,
    pub state: EventState,
    pub requested_on: String,
    /// Quando o dinheiro andou; num resgate a caminho, quando deve cair.
    pub settled_on: Option<String>,
    /// O dinheiro que saiu (aporte) ou caiu na conta (resgate).
    pub amount_cents: i64,
    pub counter_account_id: Option<i64>,
    /// O líquido que o Grão previa, para comparar com o que caiu.
    pub forecast_net_cents: Option<i64>,
    pub gross_cents: Option<i64>,
    pub cost_cents: Option<i64>,
    pub iof_cents: Option<i64>,
    pub ir_cents: Option<i64>,
    pub note: String,
    pub reason: String,
    pub transaction_ids: Vec<i64>,
    pub allocations: Vec<Allocation>,
}

pub fn event_view(book: &Book, e: &Event) -> EventView {
    let allocations: Vec<Allocation> = book
        .allocations
        .values()
        .flatten()
        .filter(|(id, _)| *id == e.id)
        .map(|(_, a)| a.clone())
        .collect();
    let sum = |f: fn(&Allocation) -> Option<i64>| -> Option<i64> {
        if allocations.is_empty() {
            None
        } else {
            allocations.iter().map(f).sum()
        }
    };
    EventView {
        id: e.id,
        account_id: e.account_id,
        kind: e.kind,
        state: e.state,
        requested_on: e.requested_on.clone(),
        settled_on: e.settled_on.clone(),
        amount_cents: e.amount_cents,
        counter_account_id: e.counter_account_id,
        forecast_net_cents: e.forecast_net_cents,
        gross_cents: sum(|a| Some(a.gross_cents)),
        cost_cents: sum(|a| a.cost_cents),
        iof_cents: sum(|a| a.iof_cents),
        ir_cents: sum(|a| a.ir_cents),
        note: e.note.clone(),
        reason: e.reason.clone(),
        transaction_ids: book
            .postings
            .values()
            .filter(|p| p.event_id == e.id)
            .map(|p| p.transaction_id)
            .collect(),
        allocations,
    }
}

/// O que uma gravação devolve: o evento, os lançamentos dele e a caixinha depois.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moved {
    pub event: EventView,
    pub transactions: Vec<Transaction>,
    pub position: Position,
    /// O pedido já tinha sido gravado: nada foi gravado de novo.
    pub repeated: bool,
}

pub(crate) fn moved(db: &Db, event_id: i64, today: &str, repeated: bool) -> Res<Moved> {
    let w = World::load(db, today)?;
    let e = w
        .book
        .events
        .get(&event_id)
        .ok_or(AppError::NotFound("Movimento"))?;
    let event = event_view(&w.book, e);
    let mut transactions = Vec::new();
    for id in &event.transaction_ids {
        transactions.extend(get_transaction(db, *id)?);
    }
    Ok(Moved {
        position: position(&w, w.book.profile(e.account_id)?)?,
        event,
        transactions,
        repeated,
    })
}

/// A caixinha aceita movimentos.
pub(crate) fn active(w: &World, account_id: i64) -> Res<Profile> {
    let p = w.book.profile(account_id)?.clone();
    if p.state == ProfileState::Encerrada || w.account(account_id)?.archived {
        return Err(refuse(
            "encerrada",
            "Esta caixinha está encerrada. Reabra-a antes de registrar movimentos.",
        ));
    }
    Ok(p)
}

/// Uma linha paga no livro, sem etiquetas nem pessoa.
#[allow(clippy::too_many_arguments)] // os campos do lançamento, na ordem do formulário
pub(crate) fn ledger_row(
    kind: TxKind,
    date: &str,
    cents: i64,
    account: i64,
    dest: Option<i64>,
    category: Option<i64>,
    description: String,
    notes: &str,
) -> TransactionInput {
    TransactionInput {
        kind,
        status: TxStatus::Pago,
        date: date.to_string(),
        amount_cents: cents,
        account_id: Some(account),
        card_id: None,
        dest_account_id: dest,
        category_id: category,
        description,
        notes: notes.to_string(),
        tags: Vec::new(),
        invoice_month: None,
        installments: None,
        person_id: None,
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContributeInput {
    pub account_id: i64,
    /// De onde sai o dinheiro; dispensada com `transaction_id`.
    #[serde(default)]
    pub source_account_id: Option<i64>,
    pub amount_cents: i64,
    /// Quando o dinheiro saiu da conta (hoje ou antes).
    pub date: String,
    /// Quando começa a render; ausente: a data, ou o próximo dia útil.
    #[serde(default)]
    pub yield_start: Option<String>,
    /// A data que vale para o imposto; ausente: a do início do rendimento.
    #[serde(default)]
    pub acquired_on: Option<String>,
    #[serde(default)]
    pub cdi_bp: Option<i64>,
    #[serde(default)]
    pub maturity: Option<String>,
    #[serde(default)]
    pub grace_until: Option<String>,
    /// Uma transferência para a caixinha que já está em Lançamentos: é ligada, não duplicada.
    #[serde(default)]
    pub transaction_id: Option<i64>,
    /// Aceita deixar a conta de origem negativa.
    #[serde(default)]
    pub allow_negative: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing)]
    pub expected_version: Option<i64>,
}

/// O texto de um pedido, para saber se uma repetição é o mesmo pedido.
pub(crate) fn request_text<T: Serialize>(i: &T) -> Res<String> {
    serde_json::to_string(i).map_err(|e| AppError::Internal(e.to_string()))
}

/// Confere a chave do pedido.
pub(crate) fn valid_request(id: Option<&str>) -> Res<()> {
    if id.is_some_and(|r| r.is_empty() || r.chars().count() > 100) {
        return Err(AppError::Guard("Dados inválidos: chave do pedido.".into()));
    }
    Ok(())
}

/// A transferência que já existia e vira este aporte. Uma agendada (pendente) é confirmada com a data do aporte.
fn adopt(db: &Db, p: &Profile, i: &ContributeInput, id: i64) -> Res<Transaction> {
    super::store::assert_free(db, id)?;
    let t = get_transaction(db, id)?.ok_or(AppError::NotFound("Lançamento"))?;
    if t.kind != TxKind::Transferencia || t.dest_account_id != Some(p.account_id) {
        return Err(refuse(
            "lancamento",
            "Só uma transferência para esta caixinha pode virar um aporte dela.",
        ));
    }
    if t.amount_cents != i.amount_cents
        || i.source_account_id.is_some_and(|s| Some(s) != t.account_id)
    {
        return Err(refuse(
            "conflito",
            "O valor ou a conta de origem não batem com o lançamento escolhido.",
        ));
    }
    if t.status == TxStatus::Pendente {
        let mut input = ledger_row(
            TxKind::Transferencia,
            &i.date,
            t.amount_cents,
            t.account_id.unwrap_or(0),
            t.dest_account_id,
            None,
            t.description.clone(),
            &t.notes,
        );
        input.tags = t.tags.clone();
        return update_transaction(db, id, &input);
    }
    if p.mode == Mode::Cdi && id <= p.cut_tx_id {
        return Err(refuse("abertura", "Este lançamento é de antes do vínculo: ele já está na posição de abertura da caixinha."));
    }
    if t.date != i.date {
        return Err(refuse(
            "conflito",
            "A data não bate com a do lançamento escolhido.",
        ));
    }
    Ok(t)
}

/// Confirma um aporte: UMA transferência da origem para a caixinha e, no CDI, um lote novo.
pub fn contribute(db: &Db, i: &ContributeInput, today: &str) -> Res<Moved> {
    valid_request(i.request_id.as_deref())?;
    let data = request_text(i)?;
    db.transaction(|| {
        if let Some(event) = replay(db, i.request_id.as_deref(), &data)? {
            return moved(db, event, today, true);
        }
        let w = World::load(db, today)?;
        let p = active(&w, i.account_id)?;
        valid_cents(i.amount_cents, "do aporte")?;
        valid_date(&i.date, today, "do aporte")?;
        let note = valid_text(&i.note, 500, "Observação")?;
        if p.mode == Mode::Cdi && i.date < p.cut_date {
            return Err(refuse("data", format!("Esta caixinha é acompanhada desde {}. O que foi aplicado antes já está na posição de abertura.", br_date(&p.cut_date))));
        }
        bump(db, i.account_id, i.expected_version)?;
        let name = w.account(i.account_id)?.name.clone();
        let (tx, linked) = match i.transaction_id {
            Some(id) => (adopt(db, &p, i, id)?, true),
            None => {
                let source = i
                    .source_account_id
                    .ok_or_else(|| refuse("origem", "Escolha de qual conta sai o dinheiro."))?;
                if source == i.account_id {
                    return Err(refuse("origem", "A origem e a caixinha são a mesma conta."));
                }
                if w.book.profile(source).is_ok_and(|s| s.mode == Mode::Cdi) {
                    return Err(refuse("origem", "O dinheiro está num CDB ou RDB: registre primeiro o resgate dele, com o imposto, e depois o aporte aqui."));
                }
                let balance = w.ledger(source, &i.date).min(w.ledger(source, today));
                if balance < i.amount_cents && !i.allow_negative {
                    return Err(refuse(
                        "saldo-insuficiente",
                        format!("{} tem {} e o aporte é de {}. Confira o valor ou a conta de origem.", w.account(source)?.name, signed_brl(balance), brl(i.amount_cents)),
                    ));
                }
                let row = ledger_row(TxKind::Transferencia, &i.date, i.amount_cents, source, Some(i.account_id), None, format!("Aporte: {name}"), &note);
                (create_transaction(db, &row)?, false)
            }
        };
        let event = insert_event(
            db,
            &NewEvent {
                account_id: i.account_id,
                kind: EventKind::Aporte,
                state: EventState::Confirmado,
                requested_on: &tx.date,
                settled_on: Some(&tx.date),
                amount_cents: tx.amount_cents,
                counter_account_id: tx.account_id,
                forecast_net_cents: None,
                request: i.request_id.as_deref().map(|r| (r, data.as_str())),
                note: &note,
            },
        )?;
        insert_posting(db, tx.id, event, Role::Aporte, linked)?;
        if p.mode == Mode::Cdi {
            let start = i.yield_start.clone().unwrap_or_else(|| di_day_on_or_after(&tx.date));
            if !is_tx_date(&start) || start < tx.date || start > add_days(&tx.date, 30) {
                return Err(refuse("data", "O início do rendimento precisa ser da data do aporte até 30 dias depois."));
            }
            let acquired = i.acquired_on.clone().unwrap_or_else(|| start.clone());
            if !is_tx_date(&acquired) || acquired < tx.date || acquired > start {
                return Err(refuse("data", "A data da aplicação precisa ficar entre a do aporte e a do início do rendimento."));
            }
            let bp = i.cdi_bp.or(p.cdi_bp).unwrap_or(0);
            valid_bp(bp)?;
            let maturity = i.maturity.clone().or_else(|| p.maturity.clone());
            valid_later(maturity.as_deref(), &start, "do vencimento")?;
            valid_later(i.grace_until.as_deref(), &acquired, "da carência")?;
            let grace = i
                .grace_until
                .clone()
                .or_else(|| p.grace_days.map(|d| add_days(&acquired, d)));
            insert_lot(
                db,
                &NewLot {
                    account_id: i.account_id,
                    event_id: event,
                    acquired_on: Some(&acquired),
                    yield_start: &start,
                    cost_cents: Some(tx.amount_cents),
                    base_cents: tx.amount_cents,
                    book_cents: tx.amount_cents,
                    maturity: maturity.as_deref(),
                    grace_until: grace.as_deref(),
                    cdi_bp: bp,
                },
            )?;
        }
        moved(db, event, today, false)
    })
}

/// `2026-12-31` → `31/12/2026`.
pub(crate) fn br_date(d: &str) -> String {
    format!("{}/{}/{}", &d[8..10], &d[5..7], &d[..4])
}

pub(crate) fn signed_brl(cents: i64) -> String {
    if cents < 0 {
        format!("-{}", brl(-cents))
    } else {
        brl(cents)
    }
}

/// Apaga os lançamentos de um evento (os que já existiam antes dele só perdem a ligação).
pub(crate) fn drop_postings(db: &Db, book: &Book, event_id: i64) -> Res<()> {
    for p in book.postings.values().filter(|p| p.event_id == event_id) {
        db.run(
            "DELETE FROM investment_postings WHERE transaction_id = ?",
            [p.transaction_id],
        )?;
        if !p.linked {
            db.run("DELETE FROM transactions WHERE id = ?", [p.transaction_id])?;
        }
    }
    Ok(())
}

/// Desfaz um aporte ou um resgate: os lançamentos dele saem do livro, os lotes voltam ao que eram e o evento fica
/// guardado como `revertido`, com o motivo. Um aporte de que já se resgatou não pode ser revertido.
pub fn revert(
    db: &Db,
    event_id: i64,
    reason: &str,
    expected: Option<i64>,
    today: &str,
) -> Res<Moved> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        let e = w
            .book
            .events
            .get(&event_id)
            .ok_or(AppError::NotFound("Movimento"))?;
        if !e.live() {
            return moved(db, event_id, today, true);
        }
        let reason = valid_text(reason, 500, "Motivo")?;
        let p = w.book.profile(e.account_id)?;
        if e.kind == EventKind::Abertura {
            return Err(refuse("abertura", "A posição de abertura não se reverte. Volte ao modo manual ou desvincule a conta."));
        }
        if e.kind == EventKind::Aporte {
            let used = w
                .book
                .lots
                .iter()
                .filter(|l| l.event_id == event_id)
                .any(|l| w.book.taken(l.id, None).next().is_some());
            let short = p.mode == Mode::Manual
                && (w.ledger(e.account_id, today) < e.amount_cents
                    || manual_value(&w, e.account_id, today) < e.amount_cents)
                && w.book.events_of(e.account_id).any(|x| {
                    x.kind == EventKind::Resgate && x.live() && x.requested_on >= e.requested_on
                });
            if used || short {
                return Err(refuse("sem-cobertura", "Já houve resgate de dinheiro deste aporte. Reverta o resgate antes."));
            }
        }
        bump(db, e.account_id, expected)?;
        drop_postings(db, &w.book, event_id)?;
        db.run(
            "UPDATE investment_events SET state = 'revertido', reason = ?, reverted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?",
            params![reason, event_id],
        )?;
        moved(db, event_id, today, false)
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckInput {
    pub account_id: i64,
    pub date: String,
    pub basis: Basis,
    pub value_cents: i64,
    #[serde(default)]
    pub reason: String,
    /// Só compara, sem guardar.
    #[serde(default)]
    pub dry: bool,
}

/// O extrato contra a conta do Grão, na mesma data e na mesma base.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub snapshot: Option<Snapshot>,
    pub expected_cents: Option<i64>,
    /// Extrato menos Grão; `None` sem estimativa na mesma base.
    pub difference_cents: Option<i64>,
    /// A diferença passa de 1 centavo.
    pub review: bool,
    /// Faltava taxa para chegar até a data do extrato.
    pub partial: bool,
    pub position: Position,
}

/// Guarda o que o extrato mostra. No manual, passa a ser o valor da caixinha; no CDI, só mostra a diferença: nada é
/// lançado para zerá-la.
pub fn check(db: &Db, i: &CheckInput, today: &str) -> Res<Checked> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        let p = w.book.profile(i.account_id)?;
        let v = Verified {
            date: i.date.clone(),
            basis: i.basis,
            value_cents: i.value_cents,
        };
        valid_verified(&v, today)?;
        if p.mode == Mode::Cdi && i.date < p.cut_date {
            return Err(refuse(
                "data",
                format!(
                    "Esta caixinha é acompanhada desde {}: use um extrato dessa data em diante.",
                    br_date(&p.cut_date)
                ),
            ));
        }
        let reason = valid_text(&i.reason, 500, "Motivo")?;
        let (expected, last, partial) = expected_at(&w, p, i.basis, &i.date);
        let difference = expected.map(|e| i.value_cents - e);
        let snapshot = if i.dry {
            None
        } else {
            bump(db, i.account_id, None)?;
            insert_snapshot(db, i.account_id, &v, expected, last.as_deref(), &reason)?;
            Book::load(db)?
                .last_snapshot(i.account_id, &i.date)
                .cloned()
        };
        let w = World::load(db, today)?;
        Ok(Checked {
            snapshot,
            expected_cents: expected,
            difference_cents: difference,
            review: difference.is_some_and(|d| d.abs() > 1),
            partial,
            position: position(&w, w.book.profile(i.account_id)?)?,
        })
    })
}

/// Muda o percentual do CDI: o das aplicações novas e, com `existing`, também o das que já existem, de `from` em
/// diante. O que já foi resgatado não muda.
pub fn change_rate(
    db: &Db,
    account_id: i64,
    from: &str,
    bp: i64,
    existing: bool,
    today: &str,
) -> Res<Position> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        let p = w.book.profile(account_id)?;
        if p.mode != Mode::Cdi {
            return Err(refuse(
                "modo",
                "O percentual do CDI só vale numa caixinha de CDB ou RDB.",
            ));
        }
        valid_bp(bp)?;
        if !is_tx_date(from) {
            return Err(refuse("data", "Confira a data da mudança."));
        }
        bump(db, account_id, None)?;
        db.run(
            "UPDATE investment_profiles SET cdi_bp = ? WHERE account_id = ?",
            params![bp, account_id],
        )?;
        if existing {
            for l in w.book.lots_of(account_id) {
                let start = from.max(l.yield_start.as_str());
                db.run(
                    "DELETE FROM investment_terms WHERE lot_id = ? AND from_date >= ?",
                    params![l.id, start],
                )?;
                db.run(
                    "INSERT INTO investment_terms (lot_id, from_date, cdi_bp) VALUES (?, ?, ?)",
                    params![l.id, start, bp],
                )?;
            }
        }
        let w = World::load(db, today)?;
        position(&w, w.book.profile(account_id)?)
    })
}

/// Encerra (sem dinheiro nem resgate pendente) ou reabre. Os movimentos e os relatórios ficam.
pub fn set_closed(db: &Db, account_id: i64, closed: bool, today: &str) -> Res<Position> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        let p = w.book.profile(account_id)?;
        if closed {
            ready_to_close(&w, p)?;
        }
        bump(db, account_id, None)?;
        db.run(
            "UPDATE investment_profiles SET state = ? WHERE account_id = ?",
            params![
                if closed {
                    ProfileState::Encerrada
                } else {
                    ProfileState::Ativa
                },
                account_id
            ],
        )?;
        let w = World::load(db, today)?;
        position(&w, w.book.profile(account_id)?)
    })
}

pub(crate) fn ready_to_close(w: &World, p: &Profile) -> Res<()> {
    no_pending(w, p.account_id)?;
    let now = position(w, p)?;
    if now.gross_cents != 0 || now.book_cents != 0 {
        return Err(refuse(
            "com-saldo",
            format!(
                "Esta caixinha ainda tem {}. Registre o resgate antes de encerrar.",
                brl(now.gross_cents.max(now.book_cents))
            ),
        ));
    }
    Ok(())
}

/// A conta de uma caixinha com dinheiro ou resgate pendente não é arquivada.
pub fn assert_archivable(db: &Db, account_id: i64) -> Res<()> {
    if super::store::find_profile(db, account_id)?.is_none() {
        return Ok(());
    }
    let book = Book::load(db)?;
    let account = list_accounts(db)?
        .into_iter()
        .find(|a| a.id == account_id)
        .ok_or(AppError::NotFound("Conta"))?;
    // O livro inteiro, sem corte de data (as datas dos lançamentos vão até 2999).
    let ledger = account_balance(
        &account,
        &all_transactions(db)?,
        crate::shared::dates::TX_DATE_MAX,
    );
    pending(&book, account_id)?;
    let open: i64 = book
        .lots_of(account_id)
        .map(|l| book.open(l, None).base_cents)
        .sum();
    if open != 0 || ledger != 0 {
        return Err(refuse(
            "com-saldo",
            "Esta conta é uma caixinha com dinheiro. Registre o resgate antes de arquivar.",
        ));
    }
    Ok(())
}
