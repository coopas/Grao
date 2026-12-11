//! Vetores dourados gravados do TypeScript (`conformance/golden/`): texto, datas, validação e regras de backup.

use crate::comum;

use comum::*;
use grao_data::core::balances::{account_balance, total_balance};
use grao_data::core::cards::{
    card_position, cards_owed, invoice_state, invoice_views, is_due, preview_payment, PaymentProbe,
};
use grao_data::core::cycle::{
    add_months_to_key, closing_date, cycle_range, day_in_month, due_date, invoice_choices,
    invoice_month_by_rule, invoice_month_for, CardDays, StoredCycle,
};
use grao_data::core::installments::{plan_installments, split_installments};
use grao_data::core::recurrence::{
    amount_on, due_for_generation, monthly_total, next_occurrence, occurrences, MonthlyItem,
    Schedule,
};
use grao_data::core::summary::{
    agenda, agenda_cmp, calendar_month_totals, forecast, is_refund, month_figures,
    net_worth_series, pending_shown, period_summary, spending_by_category, taken_occurrences,
    AgendaInput, Range, Taken,
};
use grao_data::shared::api::CalendarEntry;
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
    Account, AmountStep, Card, CardFlow, CardInput, Category, Invoice, InvoiceCredit, InvoiceSums,
    InvoiceView, PaymentInput, Recurrence, RecurrenceInput, RecurrenceView, Transaction,
    TransactionInput,
};
use grao_data::shared::validate::{
    is_month_key, validate_account, validate_card, validate_category_name, validate_payment,
    validate_recurrence, validate_transaction, RecCtx, TxCtx,
};
use serde_json::{json, Value};

/// dates.json só tem as funções sobre texto: `todayLocal`, `yesterdayLocal` e `localDate` (que recebem ou
/// devolvem `Date`) não têm vetor, e todo argumento das outras cabe na assinatura Rust.
const DATES_SKIPS: usize = 0;

/// Vetores de validate.json cujos argumentos o tipo Rust não representa (a guarda da ponte recusa antes), pela
/// chave estável ([`vector_key`]); `GRAO_GOLDEN_SKIPS=1 ... -- --nocapture` lista os pulados com a chave.
const VALIDATE_SKIPPED: [&str; 20] = [
    // Número quebrado ou NaN onde o Rust tem inteiro.
    "validate.validateRecurrence#f0dcb60b30b3297d", // amountCents 1.5
    "validate.validateRecurrence#265248f4155fb540", // every 2.5
    "validate.validateCard#003455c3c61ab646",       // limitCents 1.5
    "validate.validateCard#314b6fd3dcc85280",       // dueDay 1.5
    "validate.validateTransaction#4dc0e76130110985", // amountCents 1.5
    "validate.validateTransaction#f52538a2016b68bc", // amountCents NaN
    "validate.validateTransaction#54958b64c7b9515b", // installments 1.5
    "validate.validateCard#21dfead1d51ca8b8",       // limitCents 1.5
    "validate.validateCard#1487c605b863fb65",       // limitCents NaN
    "validate.validateCard#69336621c4097f1e",       // closingDay 10.5
    "validate.validateCard#c12c248630704a6a",       // dueDay 2.5
    "validate.validatePayment#dfed54c06bb83afc",    // amountCents 1.5
    // Texto fora do enum (o código 'tipo' da conta é da guarda).
    "validate.validateRecurrence#7067ebc2b93babc6", // unit 'mês'
    "validate.validateRecurrence#56d832355bc8105d", // kind 'x'
    "validate.validateAccount#f0e78a56d2d7a06f",    // type 'cofre'
    "validate.validateAccount#4052d82226d7303c",    // type 'x'
    // Um não texto onde o Rust tem texto.
    "validate.validateCategoryName#dc7fd61a20f2bd80", // 5
    "validate.validateCategoryName#b8a2851ef31701e2", // null
    "validate.isMonthKey#69dc3daa1926b4b2",           // 202612
    "validate.isMonthKey#b8a2851ef31701e2",           // null
];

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
    run_golden_skipping("validate.json", &VALIDATE_SKIPPED, validate_fn);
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

// --- core ---------------------------------------------------------------------------------

/// Todo vetor de balances.json cabe na assinatura Rust.
const BALANCES_SKIPS: usize = 0;
/// Todo vetor de cycle.json cabe (inclusive `cycleRange`, que só os testes usam no TS, portado para não pular).
const CYCLE_SKIPS: usize = 0;
/// installments.json (pulado pela chave estável, [`vector_key`]): 1 vetor com o número de parcelas quebrado, `splitInstallments(100, 1.5)` → `null`; o
/// Rust recebe `count: i64` (a guarda da ponte e `validateTransaction` recusam antes: `installments` inteiro).
const INSTALLMENTS_SKIPPED: [&str; 1] = ["installments.splitInstallments#a11ebba870ee2922"];
/// recurrence.json (pulados pela chave estável): 25 vetores de agenda que o tipo Rust não representa, todos com o resultado de "agenda
/// inválida" (`[]`, `null`, `{create: [], through: today}` ou total 0). Cinco agendas, cada uma em 2
/// `nextOccurrence`, 2 `dueForGeneration` e 1 `monthlyTotal`:
/// - `every` NaN, 1,5 e Infinity (o Rust tem `every: i64`);
/// - `unit` 'quinzena' (o Rust tem o enum `RecurrenceUnit`);
/// - `startDate` ausente (o Rust tem `start_date: String`).
///
/// Nenhum desses valores chega a uma linha gravada: `recurrences` tem `CHECK(unit IN(...))`,
/// `CHECK(typeof(every) = 'integer' AND every BETWEEN 1 AND 99)` e `start_date TEXT NOT NULL CHECK(date(start_date)
/// IS start_date)` (conformance/schema.snapshot.txt).
const RECURRENCE_SKIPPED: [&str; 25] = [
    // every NaN
    "recurrence.nextOccurrence#68a003fe8e9a05a7",
    "recurrence.nextOccurrence#8a11ef0f0cad914f",
    "recurrence.dueForGeneration#4ad9d9932aa20134",
    "recurrence.dueForGeneration#86d43436b560da4a",
    "recurrence.monthlyTotal#13c55f07728a2478",
    // every 1.5
    "recurrence.nextOccurrence#41bb1596df798ac8",
    "recurrence.nextOccurrence#25ff7ec0d1d561c4",
    "recurrence.dueForGeneration#305460edb5f36dcb",
    "recurrence.dueForGeneration#5f6a86449264ecad",
    "recurrence.monthlyTotal#d2fbf32430b099d1",
    // every Infinity
    "recurrence.nextOccurrence#fa678097fd482b0a",
    "recurrence.nextOccurrence#224532dd8e0de022",
    "recurrence.dueForGeneration#19a8967de5ceb5dd",
    "recurrence.dueForGeneration#61b5b2f0eeae1d0b",
    "recurrence.monthlyTotal#dfc9acfaf285d46b",
    // unit 'quinzena'
    "recurrence.nextOccurrence#bf38deb6578d623c",
    "recurrence.nextOccurrence#b770b556dd3910e0",
    "recurrence.dueForGeneration#8fed08f926cef4a9",
    "recurrence.dueForGeneration#8df15761afe47c97",
    "recurrence.monthlyTotal#7bfa1ea3b25bac85",
    // startDate ausente
    "recurrence.nextOccurrence#adf36afddd89e31f",
    "recurrence.nextOccurrence#672ac78085f1c2a7",
    "recurrence.dueForGeneration#72e3095332dd9bfc",
    "recurrence.dueForGeneration#c69170f8d94db65a",
    "recurrence.monthlyTotal#fd98fc0e73ab6528",
];
/// Todo vetor de cards.json cabe.
const CARDS_SKIPS: usize = 0;
/// Todo vetor de summary.json cabe (inclusive `monthToPay`, pelo `month_figures`, e `calendarMonthTotals`).
const SUMMARY_SKIPS: usize = 0;

fn report(file: &str, skipped: usize) -> usize {
    let n = golden_vectors(file).len();
    eprintln!("{file}: {n} vetores, {skipped} pulados");
    skipped
}

#[test]
fn golden_balances() {
    let file = "balances.json";
    assert_eq!(report(file, run_golden(file, balances_fn)), BALANCES_SKIPS);
}

#[test]
fn golden_cycle() {
    let file = "cycle.json";
    assert_eq!(report(file, run_golden(file, cycle_fn)), CYCLE_SKIPS);
}

#[test]
fn golden_installments() {
    let file = "installments.json";
    run_golden_skipping(file, &INSTALLMENTS_SKIPPED, installments_fn);
    report(file, INSTALLMENTS_SKIPPED.len());
}

#[test]
fn golden_recurrence() {
    let file = "recurrence.json";
    run_golden_skipping(file, &RECURRENCE_SKIPPED, recurrence_fn);
    report(file, RECURRENCE_SKIPPED.len());
}

#[test]
fn golden_cards() {
    let file = "cards.json";
    assert_eq!(report(file, run_golden(file, cards_fn)), CARDS_SKIPS);
}

#[test]
fn golden_summary() {
    let file = "summary.json";
    assert_eq!(report(file, run_golden(file, summary_fn)), SUMMARY_SKIPS);
}

fn balances_fn(f: &str, a: &[Value]) -> Outcome {
    match f {
        "balances.accountBalance" => {
            let acc: Account = arg(a, 0)?;
            let txs: Vec<Transaction> = arg(a, 1)?;
            ok(account_balance(&acc, &txs, &arg::<String>(a, 2)?))
        }
        "balances.totalBalance" => {
            let accs: Vec<Account> = arg(a, 0)?;
            let txs: Vec<Transaction> = arg(a, 1)?;
            ok(total_balance(&accs, &txs, &arg::<String>(a, 2)?))
        }
        _ => unknown(f),
    }
}

fn cycle_fn(f: &str, a: &[Value]) -> Outcome {
    let s = |i| arg::<String>(a, i);
    match f {
        "cycle.addMonthsToKey" => ok(add_months_to_key(&s(0)?, arg(a, 1)?)),
        "cycle.dayInMonth" => ok(day_in_month(&s(0)?, arg(a, 1)?)),
        "cycle.closingDate" => ok(closing_date(&s(0)?, arg(a, 1)?)),
        "cycle.dueDate" => ok(due_date(&s(0)?, &arg::<CardDays>(a, 1)?)),
        "cycle.invoiceMonthByRule" => ok(invoice_month_by_rule(&s(0)?, arg(a, 1)?)),
        "cycle.invoiceMonthFor" => {
            let stored: Vec<StoredCycle> = arg(a, 2)?;
            ok(invoice_month_for(&s(0)?, arg(a, 1)?, &stored))
        }
        "cycle.invoiceChoices" => {
            let stored: Vec<StoredCycle> = arg(a, 2)?;
            ok(invoice_choices(&s(0)?, arg(a, 1)?, &stored))
        }
        "cycle.cycleRange" => {
            let stored: Vec<StoredCycle> = arg(a, 2)?;
            let (from, to) = cycle_range(&s(0)?, arg(a, 1)?, &stored);
            ok(json!({ "from": from, "to": to }))
        }
        _ => unknown(f),
    }
}

fn installments_fn(f: &str, a: &[Value]) -> Outcome {
    match f {
        "installments.splitInstallments" => ok(split_installments(arg(a, 0)?, arg(a, 1)?)),
        "installments.planInstallments" => {
            let p = a.first()?;
            let plan = plan_installments(
                &field::<String>(p, "date")?,
                field(p, "totalCents")?,
                field(p, "count")?,
                &field::<String>(p, "firstMonth")?,
            );
            // O TS lança quando o valor não dá para dividir; o Rust devolve `None` (quem chama já validou).
            match plan {
                Some(list) => ok(list),
                None => Some(Err(
                    "RangeError: Valor menor que o número de parcelas".to_string()
                )),
            }
        }
        _ => unknown(f),
    }
}

/// A agenda de um vetor: o objeto `Schedule` (ou a `RecurrenceView`, que o TS passa como agenda).
fn schedule(v: &Value) -> Option<Schedule> {
    Some(Schedule {
        business_day: None,
        unit: field(v, "unit")?,
        every: field(v, "every")?,
        start_date: field(v, "startDate")?,
        end_date: opt_field(v, "endDate")?,
    })
}

fn recurrence_fn(f: &str, a: &[Value]) -> Outcome {
    let s = |i| arg::<String>(a, i);
    match f {
        "recurrence.occurrences" => ok(occurrences(&schedule(a.first()?)?, &s(1)?, &s(2)?)),
        "recurrence.nextOccurrence" => ok(next_occurrence(&schedule(a.first()?)?, &s(1)?)),
        "recurrence.amountOn" => {
            let steps: Vec<AmountStep> = arg(a, 0)?;
            ok(amount_on(&steps, &s(1)?))
        }
        "recurrence.dueForGeneration" => {
            let r = a.first()?;
            let sched = schedule(r.get("schedule")?)?;
            let through: Option<String> = opt_field(r, "generatedThrough")?;
            let plan = due_for_generation(
                &sched,
                through.as_deref(),
                field(r, "paused")?,
                field(r, "blocked")?,
                &s(1)?,
            );
            ok(json!({ "create": plan.create, "through": plan.through }))
        }
        "recurrence.monthlyTotal" => {
            let mut items = Vec::new();
            for it in arg::<Vec<Value>>(a, 0)? {
                items.push(MonthlyItem {
                    schedule: schedule(it.get("schedule")?)?,
                    amounts: field(&it, "amounts")?,
                    active: field(&it, "active")?,
                });
            }
            ok(monthly_total(&items, &s(1)?))
        }
        _ => unknown(f),
    }
}

fn cards_fn(f: &str, a: &[Value]) -> Outcome {
    match f {
        "cards.isDue" => ok(is_due(&arg::<InvoiceView>(a, 0)?)),
        "cards.invoiceState" => {
            let inv: Invoice = arg(a, 0)?;
            ok(invoice_state(&inv, arg(a, 1)?, &arg::<String>(a, 2)?))
        }
        "cards.invoiceViews" => {
            let invoices: Vec<Invoice> = arg(a, 0)?;
            let sums: Vec<InvoiceSums> = arg(a, 1)?;
            let today: String = arg(a, 2)?;
            let credits: Option<Vec<InvoiceCredit>> = match a.get(3) {
                None => None,
                Some(_) => Some(arg(a, 3)?),
            };
            ok(invoice_views(&invoices, &sums, &today, credits.as_deref()))
        }
        "cards.previewPayment" => {
            let invoices: Vec<Invoice> = arg(a, 0)?;
            let sums: Vec<InvoiceSums> = arg(a, 1)?;
            let today: String = arg(a, 2)?;
            let credits: Vec<InvoiceCredit> = arg(a, 3)?;
            let p = a.get(4)?;
            let date: String = field(p, "date")?;
            let probe = PaymentProbe {
                invoice_id: field(p, "invoiceId")?,
                date: &date,
                cents: field(p, "cents")?,
            };
            ok(preview_payment(&invoices, &sums, &today, &credits, &probe))
        }
        "cards.cardPosition" => {
            let card: Card = arg(a, 0)?;
            let invoices: Vec<Invoice> = arg(a, 1)?;
            let flows: Vec<CardFlow> = arg(a, 2)?;
            ok(card_position(
                &card,
                &invoices,
                &flows,
                &arg::<String>(a, 3)?,
            ))
        }
        "cards.cardsOwed" => {
            let cards: Vec<Card> = arg(a, 0)?;
            let invoices: Vec<Invoice> = arg(a, 1)?;
            let flows: Vec<CardFlow> = arg(a, 2)?;
            let (owed, committed) = cards_owed(&cards, &invoices, &flows, &arg::<String>(a, 3)?);
            ok(json!({ "owedCents": owed, "committedCents": committed }))
        }
        _ => unknown(f),
    }
}

/// `{"$set": [ids]}` ou ausente (`hiddenAccounts?`).
fn hidden(v: Option<&Value>) -> Option<Vec<i64>> {
    match v {
        None => Some(Vec::new()),
        Some(v) => set_items(v)?.iter().map(Value::as_i64).collect(),
    }
}

/// Chave `id|data` do TS → `(id, data)`.
fn taken_key(s: &str) -> Option<(i64, String)> {
    let (id, date) = s.split_once('|')?;
    Some((id.parse().ok()?, date.to_string()))
}

fn summary_fn(f: &str, a: &[Value]) -> Outcome {
    let s = |i| arg::<String>(a, i);
    match f {
        "summary.isRefund" => {
            let t = a.first()?;
            ok(is_refund(field(t, "kind")?, opt_field(t, "cardId")?))
        }
        "summary.pendingShown" => {
            let t: Transaction = arg(a, 0)?;
            ok(pending_shown(&t, &hidden(a.get(1))?))
        }
        "summary.periodSummary" => {
            let txs: Vec<Transaction> = arg(a, 0)?;
            let r = a.get(1)?;
            let (from, to): (String, String) = (field(r, "from")?, field(r, "to")?);
            let (income, expense) = period_summary(
                &txs,
                &Range {
                    from: &from,
                    to: &to,
                },
            );
            ok(json!({ "incomeCents": income, "expenseCents": expense }))
        }
        "summary.spendingByCategory" => {
            let txs: Vec<Transaction> = arg(a, 0)?;
            let cats: Vec<Category> = arg(a, 1)?;
            let r = a.get(2)?;
            let (from, to): (String, String) = (field(r, "from")?, field(r, "to")?);
            ok(spending_by_category(
                &txs,
                &cats,
                &Range {
                    from: &from,
                    to: &to,
                },
            ))
        }
        "summary.netWorthSeries" => {
            let accounts: Vec<Account> = arg(a, 0)?;
            let txs: Vec<Transaction> = arg(a, 1)?;
            let months: i64 = arg(a, 2)?;
            let as_of = s(3)?;
            let table = match a.get(4) {
                None => None,
                Some(v) => Some(fn_table(v)?.clone()),
            };
            // A tabela gravada das respostas de `owedAt`; uma data fora dela não foi perguntada pelo TS: o
            // valor absurdo faz o vetor divergir.
            let owed_at = |d: &str| match &table {
                None => 0,
                Some(t) => t.get(d).and_then(Value::as_i64).unwrap_or(i64::MIN / 2),
            };
            ok(net_worth_series(&accounts, &txs, months, &as_of, &owed_at))
        }
        "summary.takenOccurrences" => {
            let txs: Vec<Transaction> = arg(a, 0)?;
            let taken = taken_occurrences(&txs);
            // `Taken` só é consultado (a ordem não importa); para comparar com o `Set` gravado, as chaves saem
            // na ordem de primeira aparição em `txs`, e só as que o `Taken` do Rust tem. As que ele tiver a
            // mais vão no fim (e o vetor diverge).
            let mut keys: Vec<(i64, String)> = Vec::new();
            for t in &txs {
                if let Some(r) = &t.recurrence {
                    let k = (r.id, r.date.clone());
                    if taken.contains(&k) && !keys.contains(&k) {
                        keys.push(k);
                    }
                }
            }
            for k in &taken {
                if !keys.contains(k) {
                    keys.push(k.clone());
                }
            }
            ok(encode_set(
                keys.into_iter()
                    .map(|(id, d)| Value::from(format!("{id}|{d}")))
                    .collect(),
            ))
        }
        "summary.forecast" => {
            let recs: Vec<RecurrenceView> = arg(a, 0)?;
            let mut taken = Taken::new();
            for k in set_items(a.get(1)?)? {
                taken.insert(taken_key(k.as_str()?)?);
            }
            ok(forecast(&recs, &taken, &s(2)?, &s(3)?))
        }
        "summary.agenda" => {
            let i = a.first()?;
            let txs: Vec<Transaction> = field(i, "txs")?;
            let recurrences: Vec<RecurrenceView> = field(i, "recurrences")?;
            let mut invoices = Vec::new();
            for v in field::<Vec<Value>>(i, "invoices")? {
                let card_name: String = field(&v, "cardName")?;
                invoices.push((serde_json::from_value::<InvoiceView>(v).ok()?, card_name));
            }
            let today: String = field(i, "today")?;
            let hidden_accounts = hidden(i.get("hiddenAccounts"))?;
            ok(agenda(&AgendaInput {
                txs: &txs,
                recurrences: &recurrences,
                invoices: &invoices,
                today: &today,
                days: field(i, "days")?,
                limit: field(i, "limit")?,
                hidden_accounts: &hidden_accounts,
            }))
        }
        "summary.monthFigures" | "summary.monthToPay" => {
            let i = a.first()?;
            let txs: Vec<Transaction> = field(i, "txs")?;
            let recurrences: Vec<RecurrenceView> = field(i, "recurrences")?;
            let invoices: Vec<InvoiceView> = field(i, "invoices")?;
            let today: String = field(i, "today")?;
            let hidden_accounts = hidden(i.get("hiddenAccounts"))?;
            let m = month_figures(&txs, &recurrences, &invoices, &today, &hidden_accounts);
            if f == "summary.monthToPay" {
                // `monthToPay` é `monthFigures(...).toPayCents` (o Rust não tem a função à parte).
                return ok(m.to_pay_cents);
            }
            ok(m)
        }
        "summary.calendarMonthTotals" => {
            let items: Vec<CalendarEntry> = arg(a, 0)?;
            let (to_pay, to_receive) = calendar_month_totals(&items, &s(1)?);
            ok(json!({ "toPayCents": to_pay, "toReceiveCents": to_receive }))
        }
        "summary.byAgendaOrder" => {
            let today = s(0)?;
            let mut list: Vec<(String, i64, i64)> = arg(a, 1)?;
            list.sort_by(|x, y| agenda_cmp(&today, (&x.0, x.1, x.2), (&y.0, y.1, y.2)));
            ok(list)
        }
        _ => unknown(f),
    }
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
