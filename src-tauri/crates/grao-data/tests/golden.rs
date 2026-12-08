//! Vetores dourados gravados do TypeScript (`conformance/golden/`): texto, datas, validação e regras de backup.

mod common;

use common::*;
use grao_data::shared::backup::{
    best_copy, copies_to_prune, copy_kind_text, has_data, refusal_text, AutoBackup, CopyKind,
    PruneCandidate, RefusalReason,
};
use grao_data::shared::dates::{
    add_days, add_months, is_iso_date, is_tx_date, month_key, period_range, PeriodKind,
};
use grao_data::shared::limits::GENERIC_ERROR;
use grao_data::shared::text::{js_len, js_trim, lower};
use grao_data::shared::types::{
    Account, Card, CardInput, Category, Invoice, PaymentInput, Recurrence, RecurrenceInput,
    Transaction, TransactionInput,
};
use grao_data::shared::validate::{
    is_month_key, validate_account, validate_card, validate_category_name, validate_payment,
    validate_recurrence, validate_transaction, RecCtx, TxCtx,
};
use serde_json::{json, Value};

/// dates.json só tem as funções sobre texto: `todayLocal`, `yesterdayLocal` e `localDate` (que recebem ou
/// devolvem `Date`) não têm vetor, e todo argumento das outras cabe na assinatura Rust.
const DATES_SKIPS: usize = 0;

/// Vetores de validate.json cujos argumentos o tipo Rust não representa (a guarda da ponte recusa antes; a
/// lista sai com `GRAO_GOLDEN_SKIPS=1`):
/// - 12 com número quebrado ou NaN onde o Rust tem inteiro: `amountCents` 1,5 (recorrência, lançamento,
///   pagamento) e NaN (lançamento), `every` 2,5, `limitCents` 1,5 (duas vezes) e NaN, `closingDay` 10,5,
///   `dueDay` 1,5 e 2,5, `installments` 1,5;
/// - 4 com texto fora do enum: `unit` 'mês', `kind` 'x', `type` 'cofre' e 'x' (o código 'tipo' é da guarda);
/// - 4 com um não texto onde o Rust tem texto: `validateCategoryName(5)`, `validateCategoryName(null)`,
///   `isMonthKey(202612)`, `isMonthKey(null)`.
const VALIDATE_SKIPS: usize = 20;

#[test]
fn golden_text() {
    assert_eq!(run_golden("text.json", text_fn), 0);
}

#[test]
fn golden_dates() {
    assert_eq!(run_golden("dates.json", dates_fn), DATES_SKIPS);
}

#[test]
fn golden_validate() {
    assert_eq!(run_golden("validate.json", validate_fn), VALIDATE_SKIPS);
}

#[test]
fn golden_backup_rules() {
    assert_eq!(run_golden("backup.json", backup_fn), 0);
}

#[test]
fn mensagens_fixas_iguais() {
    let m = conformance_json("golden/messages.json");
    let refusal = m["REFUSAL_TEXT"].as_object().expect("REFUSAL_TEXT");
    assert_eq!(refusal.len(), RefusalReason::ALL.len());
    for reason in RefusalReason::ALL {
        let key = serde_json::to_value(reason).expect("motivo");
        let key = key.as_str().expect("motivo é texto");
        assert_eq!(
            refusal[key].as_str(),
            Some(refusal_text(reason)),
            "REFUSAL_TEXT[{key}]"
        );
    }
    let kinds = m["COPY_KIND_TEXT"].as_object().expect("COPY_KIND_TEXT");
    assert_eq!(kinds.len(), CopyKind::ALL.len());
    for kind in CopyKind::ALL {
        let key = serde_json::to_value(kind).expect("tipo");
        let key = key.as_str().expect("tipo é texto");
        assert_eq!(
            kinds[key].as_str(),
            Some(copy_kind_text(kind)),
            "COPY_KIND_TEXT[{key}]"
        );
    }
    assert_eq!(m["GENERIC_ERROR"].as_str(), Some(GENERIC_ERROR));
}

fn text_fn(f: &str, a: &[Value]) -> Outcome {
    match f {
        "text.lower" => ok(lower(&arg::<String>(a, 0)?)),
        "text.trim" => ok(js_trim(&arg::<String>(a, 0)?)),
        "text.length" => ok(js_len(&arg::<String>(a, 0)?)),
        _ => unknown(f),
    }
}

fn dates_fn(f: &str, a: &[Value]) -> Outcome {
    match f {
        "dates.isISODate" => ok(is_iso_date(&arg::<String>(a, 0)?)),
        "dates.isTxDate" => ok(is_tx_date(&arg::<String>(a, 0)?)),
        "dates.monthKey" => ok(month_key(&arg::<String>(a, 0)?)),
        "dates.addMonths" => ok(add_months(&arg::<String>(a, 0)?, arg(a, 1)?)),
        "dates.addDays" => ok(add_days(&arg::<String>(a, 0)?, arg(a, 1)?)),
        "dates.periodRange" => {
            let kind: PeriodKind = arg(a, 0)?;
            let (from, to) = period_range(kind, &arg::<String>(a, 1)?);
            ok(json!({ "from": from, "to": to }))
        }
        _ => unknown(f),
    }
}

fn validate_fn(f: &str, a: &[Value]) -> Outcome {
    match f {
        "validate.isMonthKey" => ok(is_month_key(&arg::<String>(a, 0)?)),
        "validate.validateCategoryName" => ok(validate_category_name(&arg::<String>(a, 0)?)),
        "validate.validateAccount" => {
            let i = a.first()?;
            // O tipo da conta é um enum em Rust: fora dele, o vetor não cabe (o código 'tipo' é da guarda).
            field::<grao_data::shared::types::AccountType>(i, "type")?;
            ok(validate_account(
                &field::<String>(i, "name")?,
                num(i.get("initialBalanceCents")?)?,
            ))
        }
        "validate.validateCard" => {
            let input: CardInput = arg(a, 0)?;
            let ctx = a.get(1)?;
            let accounts: Vec<Account> = field(ctx, "accounts")?;
            let stored: Option<Card> = opt_field(ctx, "stored")?;
            ok(validate_card(&input, &accounts, stored.as_ref()))
        }
        "validate.validatePayment" => {
            let p: PaymentInput = arg(a, 0)?;
            let ctx = a.get(1)?;
            let accounts: Vec<Account> = field(ctx, "accounts")?;
            let cards: Vec<Card> = field(ctx, "cards")?;
            let invoices: Vec<Invoice> = field(ctx, "invoices")?;
            let today: String = field(ctx, "today")?;
            ok(validate_payment(&p, &accounts, &cards, &invoices, &today))
        }
        "validate.validateTransaction" => {
            let input: TransactionInput = arg(a, 0)?;
            let ctx = a.get(1)?;
            let accounts: Vec<Account> = field(ctx, "accounts")?;
            let categories: Vec<Category> = field(ctx, "categories")?;
            let cards: Vec<Card> = field(ctx, "cards")?;
            let stored: Option<Transaction> = opt_field(ctx, "stored")?;
            let ctx = TxCtx {
                accounts: &accounts,
                categories: &categories,
                cards: &cards,
                stored: stored.as_ref(),
            };
            ok(validate_transaction(&input, &ctx))
        }
        "validate.validateRecurrence" => {
            let input: RecurrenceInput = arg(a, 0)?;
            let ctx = a.get(1)?;
            let accounts: Vec<Account> = field(ctx, "accounts")?;
            let categories: Vec<Category> = field(ctx, "categories")?;
            let cards: Vec<Card> = field(ctx, "cards")?;
            let today: String = field(ctx, "today")?;
            let stored: Option<Recurrence> = opt_field(ctx, "stored")?;
            let ctx = RecCtx {
                accounts: &accounts,
                categories: &categories,
                cards: &cards,
                today: &today,
                stored: stored.as_ref(),
            };
            ok(validate_recurrence(&input, &ctx))
        }
        _ => unknown(f),
    }
}

fn backup_fn(f: &str, a: &[Value]) -> Outcome {
    match f {
        "backup.hasData" => ok(has_data(&arg::<AutoBackup>(a, 0)?)),
        "backup.bestCopy" => ok(best_copy(&arg::<Vec<AutoBackup>>(a, 0)?)),
        "backup.copiesToPrune" => {
            let list: Vec<PruneCandidate> = arg(a, 0)?;
            ok(copies_to_prune(&list, arg(a, 1)?))
        }
        _ => unknown(f),
    }
}
