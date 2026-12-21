//! Porta de `src/main/ipc-guards.ts`: tudo o que chega da tela passa por aqui antes de tocar o banco. Cada função
//! é a do TS com o mesmo nome em snake_case, sobre o `serde_json::Value` que a ponte entrega (`None` = argumento
//! ou chave `undefined`). Devolvem tipos novos só com as chaves conhecidas (chave a mais é ignorada, menos em
//! [`calendar_options`]) e recusam com `AppError::Guard("Dados inválidos: <o quê>.")`, na mesma ordem de
//! conferência do TS (a primeira que falha decide a frase).
//!
//! Números como o JavaScript os vê: `typeof v === 'number'` é só `Value::Number` (booleano e texto não são
//! números, nada é convertido); "inteiro" é `Number.isSafeInteger`, decidido pelo valor e não pela forma em
//! que o serde guardou o número (`1.0` e `1e3` são inteiros; `1.5` e 2^53 não). Tamanhos de texto em unidades
//! UTF-16 ([`js_len`]) e `trim` do JS ([`js_trim`]).

use crate::repo::accounts::{AccountInput, AccountPatch};
use crate::repo::categories::{CategoryInput, CategoryPatch};
use crate::repo::{AppError, Res};
use crate::shared::api::SETTING_KEYS;
use crate::shared::dates::{add_days, is_iso_date, is_tx_date, PeriodKind};
use crate::shared::limits::{
    CALENDAR_SPAN_MAX, INSTALLMENTS_MAX, NOTES_MAX, RESTORE_ROWS_MAX, SEARCH_MAX, TAGS_PER_TX_MAX,
    TAG_MAX,
};
use crate::shared::text::{js_len, js_trim};
use crate::shared::types::{
    AccountType, AmountStep, CardInput, CardPatch, CategoryKind, Installment, PaymentInput,
    Recurrence, RecurrenceInput, RecurrenceLink, RecurrenceMove, RecurrenceMoveInput,
    RecurrencePatch, RecurrenceRemoval, RecurrenceUnit, Transaction, TransactionInput, TxFilter,
    TxKind, TxStatus,
};
use crate::shared::validate::is_month_key;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Um argumento da ponte: `None` = `undefined` (posicional ausente ou chave que não veio).
pub type Arg<'a> = Option<&'a Value>;
type Obj = Map<String, Value>;

/// `LIMITS` de `ipc-guards.ts` que não estão em `shared::limits`.
const SETTING_KEY_MAX: usize = 64;
const SETTING_VALUE_MAX: usize = 4000;
const TEXT_MAX: usize = 200;
const DESCRIPTION_MAX: usize = 1000;
/// O nome de uma pessoa (a CHECK de `people.name` vai até 60).
pub const PERSON_NAME_MAX: usize = 60;
/// `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE: u64 = 9_007_199_254_740_991;

/// `bad(what)`.
fn bad<T>(what: &str) -> Res<T> {
    Err(AppError::Guard(format!("Dados inválidos: {what}.")))
}

/// `typeof v === 'number'`: o valor do número (JSON não traz NaN nem infinito).
fn number(v: Arg) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64(),
        _ => None,
    }
}

/// `typeof v === 'number' && Number.isSafeInteger(v)`, pelo valor.
fn safe_integer(v: Arg) -> Option<i64> {
    let Some(Value::Number(n)) = v else {
        return None;
    };
    if let Some(i) = n.as_i64() {
        return (i.unsigned_abs() <= MAX_SAFE).then_some(i);
    }
    if n.is_u64() {
        return None; // acima de i64::MAX
    }
    let f = n.as_f64()?;
    (f.is_finite() && f.trunc() == f && f.abs() <= MAX_SAFE as f64).then_some(f as i64)
}

/// `obj(v, what)`: objeto que não é `null` nem lista.
fn obj<'a>(v: Arg<'a>, what: &str) -> Res<&'a Obj> {
    match v {
        Some(Value::Object(o)) => Ok(o),
        _ => bad(what),
    }
}

/// `id(v, what = 'identificador')`: inteiro seguro ≥ 1.
pub fn id(v: Arg, what: &str) -> Res<i64> {
    match safe_integer(v) {
        Some(i) if i >= 1 => Ok(i),
        _ => bad(what),
    }
}

/// `str(v, what, max)`.
fn str(v: Arg, what: &str, max: usize) -> Res<String> {
    match v {
        Some(Value::String(s)) if js_len(s) <= max => Ok(s.clone()),
        _ => bad(what),
    }
}

/// `num(v, what)`: número finito, inteiro ou não.
fn num(v: Arg, what: &str) -> Res<f64> {
    match number(v) {
        Some(f) if f.is_finite() => Ok(f),
        _ => bad(what),
    }
}

/// `oneOf(v, list, what)`: texto da lista; `T` é o enum com o mesmo texto no serde.
fn one_of<T: for<'de> Deserialize<'de>>(v: Arg, list: &[&str], what: &str) -> Res<T> {
    match v {
        Some(Value::String(s)) if list.contains(&s.as_str()) => {
            serde_json::from_value(Value::String(s.clone())).or_else(|_| bad(what))
        }
        _ => bad(what),
    }
}

/// `date(v, what)`: `isISODate`.
fn date(v: Arg, what: &str) -> Res<String> {
    match v {
        Some(Value::String(s)) if is_iso_date(s) => Ok(s.clone()),
        _ => bad(what),
    }
}

/// `nullableId`: `null` ou ausente → `None`.
fn nullable_id(v: Arg, what: &str) -> Res<Option<i64>> {
    match v {
        None | Some(Value::Null) => Ok(None),
        v => id(v, what).map(Some),
    }
}

/// `int(v, what)`: inteiro seguro (a faixa é do repositório).
fn int(v: Arg, what: &str) -> Res<i64> {
    safe_integer(v).map_or_else(|| bad(what), Ok)
}

/// `txDate(v, what)`: data real na faixa dos lançamentos.
fn tx_date(v: Arg, what: &str) -> Res<String> {
    match v {
        Some(Value::String(s)) if is_tx_date(s) => Ok(s.clone()),
        _ => bad(what),
    }
}

/// `list(v, what, max, min)`.
fn list<'a>(v: Arg<'a>, what: &str, max: usize, min: usize) -> Res<&'a Vec<Value>> {
    match v {
        Some(Value::Array(l)) if (min..=max).contains(&l.len()) => Ok(l),
        _ => bad(what),
    }
}

/// `present(o, key)`: `o[key] !== undefined`. Nenhuma chave conferida aqui existe em `Object.prototype`, então
/// a busca no protótipo do JS não muda nada.
fn present(o: &Obj, key: &str) -> bool {
    o.contains_key(key)
}

/// `o.key ?? ''` passado por `str`.
fn str_or_empty(v: Arg, what: &str, max: usize) -> Res<String> {
    match v {
        None | Some(Value::Null) => Ok(String::new()),
        v => str(v, what, max),
    }
}

const TX_KINDS: [&str; 3] = ["despesa", "receita", "transferencia"];
const TX_STATUS: [&str; 2] = ["pago", "pendente"];
const PERIOD_KINDS: [&str; 3] = ["dia", "semana", "mes"];
const ACCOUNT_TYPES: [&str; 5] = [
    "corrente",
    "poupanca",
    "dinheiro",
    "carteira",
    "investimento",
];
const CATEGORY_KINDS: [&str; 2] = ["despesa", "receita"];
const RECURRENCE_UNITS: [&str; 4] = ["dia", "semana", "mes", "ano"];

pub fn account_input(v: Arg) -> Res<AccountInput> {
    let o = obj(v, "argumento")?;
    Ok(AccountInput {
        name: str(o.get("name"), "nome", TEXT_MAX)?,
        type_: one_of::<AccountType>(o.get("type"), &ACCOUNT_TYPES, "tipo")?,
        initial_balance_cents: num(o.get("initialBalanceCents"), "saldo")?,
        bank: if present(o, "bank") {
            bank(o.get("bank"))?
        } else {
            None
        },
    })
}

/// `bank`: `null` ou texto de até 64 (se está na lista, quem confere é a regra da conta, com `banco`).
fn bank(v: Arg) -> Res<Option<String>> {
    match v {
        Some(Value::Null) => Ok(None),
        v => str(v, "banco", SETTING_KEY_MAX).map(Some),
    }
}

pub fn account_patch(v: Arg) -> Res<AccountPatch> {
    let o = obj(v, "argumento")?;
    let mut p = AccountPatch::default();
    if present(o, "name") {
        p.name = Some(str(o.get("name"), "nome", TEXT_MAX)?);
    }
    if present(o, "type") {
        p.type_ = Some(one_of(o.get("type"), &ACCOUNT_TYPES, "tipo")?);
    }
    if present(o, "initialBalanceCents") {
        p.initial_balance_cents = Some(num(o.get("initialBalanceCents"), "saldo")?);
    }
    if present(o, "archived") {
        p.archived = Some(bool(o.get("archived"), "arquivada")?);
    }
    if present(o, "bank") {
        p.bank = Some(bank(o.get("bank"))?);
    }
    Ok(p)
}

/// `artKey`: `null` ou texto de até 64.
fn art_key(v: Arg) -> Res<Option<String>> {
    match v {
        Some(Value::Null) => Ok(None),
        v => str(v, "arte", SETTING_KEY_MAX).map(Some),
    }
}

pub fn category_input(v: Arg) -> Res<CategoryInput> {
    let o = obj(v, "argumento")?;
    Ok(CategoryInput {
        name: str(o.get("name"), "nome", TEXT_MAX)?,
        kind: one_of::<CategoryKind>(o.get("kind"), &CATEGORY_KINDS, "tipo")?,
        parent_id: nullable_id(o.get("parentId"), "categoria mãe")?,
        art_key: if present(o, "artKey") {
            art_key(o.get("artKey"))?
        } else {
            None
        },
    })
}

pub fn category_patch(v: Arg) -> Res<CategoryPatch> {
    let o = obj(v, "argumento")?;
    let mut p = CategoryPatch::default();
    if present(o, "name") {
        p.name = Some(str(o.get("name"), "nome", TEXT_MAX)?);
    }
    if present(o, "parentId") {
        p.parent_id = Some(nullable_id(o.get("parentId"), "categoria mãe")?);
    }
    if present(o, "artKey") {
        p.art_key = Some(art_key(o.get("artKey"))?);
    }
    if present(o, "archived") {
        p.archived = Some(bool(o.get("archived"), "arquivada")?);
    }
    Ok(p)
}

/// `tags(v)`: ausente → `[]`; os textos voltam como vieram (sem aparar).
fn tags(v: Arg) -> Res<Vec<String>> {
    let Some(v) = v else {
        return Ok(Vec::new());
    };
    let l = match v {
        Value::Array(l) if l.len() <= TAGS_PER_TX_MAX => l,
        _ => return bad("etiquetas"),
    };
    l.iter()
        .map(|t| match t {
            Value::String(s) if (1..=TAG_MAX).contains(&js_len(js_trim(s))) => Ok(s.clone()),
            _ => bad("etiqueta"),
        })
        .collect()
}

/// `personId` de um lançamento ou de uma conta fixa (migração 3): ausente → `None` (como estava); `null` → meu;
/// um id → da pessoa.
fn person(o: &Obj) -> Res<Option<Option<i64>>> {
    match o.get("personId") {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        v => id(v, "pessoa").map(|i| Some(Some(i))),
    }
}

/// `businessDay` de uma conta fixa (migração 3): ausente → como estava; `null` → sem; inteiro → a regra (a faixa é do
/// repositório).
fn business_day(o: &Obj) -> Res<Option<Option<i64>>> {
    match o.get("businessDay") {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        v => int(v, "dia útil").map(|n| Some(Some(n))),
    }
}

/// `txFields(o)`: os campos comuns, na ordem do objeto literal do TS.
fn tx_fields(o: &Obj) -> Res<TransactionInput> {
    Ok(TransactionInput {
        kind: one_of(o.get("kind"), &TX_KINDS, "tipo")?,
        status: one_of(o.get("status"), &TX_STATUS, "situação")?,
        date: date(o.get("date"), "data")?,
        amount_cents: int(o.get("amountCents"), "valor")?,
        account_id: nullable_id(o.get("accountId"), "conta")?,
        card_id: nullable_id(o.get("cardId"), "cartão")?,
        dest_account_id: nullable_id(o.get("destAccountId"), "conta de destino")?,
        category_id: nullable_id(o.get("categoryId"), "categoria")?,
        description: str_or_empty(o.get("description"), "descrição", DESCRIPTION_MAX)?,
        notes: str_or_empty(o.get("notes"), "observações", NOTES_MAX)?,
        tags: tags(o.get("tags"))?,
        invoice_month: None,
        installments: None,
        person_id: person(o)?,
    })
}

/// Lançamento novo ou editado. `invoiceMonth` tem três estados (ausente, `null`, mês); `installments: null` é
/// recusado (`int(null)`), não tratado como ausente.
pub fn transaction_input(v: Arg) -> Res<TransactionInput> {
    let o = obj(v, "argumento")?;
    let mut i = tx_fields(o)?;
    match o.get("invoiceMonth") {
        None => {}
        Some(Value::Null) => i.invoice_month = Some(None),
        m => i.invoice_month = Some(Some(month_key(m, "fatura")?)),
    }
    if present(o, "installments") {
        i.installments = Some(int(o.get("installments"), "parcelas")?);
    }
    Ok(i)
}

fn installment(v: Arg) -> Res<Option<Installment>> {
    if matches!(v, None | Some(Value::Null)) {
        return Ok(None);
    }
    let o = obj(v, "parcela")?;
    let count = int(o.get("count"), "parcelas")?;
    let number = int(o.get("number"), "parcela")?;
    if !(2..=INSTALLMENTS_MAX).contains(&count) || number < 1 || number > count {
        return bad("parcela");
    }
    Ok(Some(Installment {
        group: id(o.get("group"), "grupo de parcelas")?,
        number,
        count,
    }))
}

fn recurrence_link(v: Arg) -> Res<Option<RecurrenceLink>> {
    if matches!(v, None | Some(Value::Null)) {
        return Ok(None);
    }
    let o = obj(v, "recorrência")?;
    Ok(Some(RecurrenceLink {
        id: id(o.get("id"), "recorrência")?,
        date: tx_date(o.get("date"), "data da recorrência")?,
    }))
}

/// Lançamento completo (para restaurar): o `id` é conferido antes dos campos comuns, como no TS.
pub fn transaction(v: Arg) -> Res<Transaction> {
    let o = obj(v, "argumento")?;
    let id = id(o.get("id"), "identificador")?;
    let f = tx_fields(o)?;
    Ok(Transaction {
        id,
        kind: f.kind,
        status: f.status,
        date: f.date,
        amount_cents: f.amount_cents,
        account_id: f.account_id,
        card_id: f.card_id,
        dest_account_id: f.dest_account_id,
        category_id: f.category_id,
        description: f.description,
        notes: f.notes,
        tags: f.tags,
        dest_card_id: nullable_id(o.get("destCardId"), "cartão de destino")?,
        invoice_id: nullable_id(o.get("invoiceId"), "fatura")?,
        invoice_moved: match o.get("invoiceMoved") {
            None => false,
            b => bool(b, "fatura movida")?,
        },
        installment: installment(o.get("installment"))?,
        recurrence: recurrence_link(o.get("recurrence"))?,
        person_id: nullable_id(o.get("personId"), "pessoa")?,
    })
}

/// Linhas de uma exclusão em grupo: de 1 a `INSTALLMENTS_MAX`.
pub fn transactions(v: Arg) -> Res<Vec<Transaction>> {
    list(v, "lançamentos", INSTALLMENTS_MAX as usize, 1)?
        .iter()
        .map(|t| transaction(Some(t)))
        .collect()
}

/// As correções escolhidas em "Verificar dados" (`repair.apply`): de 1 a 20 verificações conhecidas, cada uma com
/// de 1 a `RESTORE_ROWS_MAX` ids.
pub fn fixes(v: Arg) -> Res<Vec<crate::repo::maintenance::Fix>> {
    list(v, "correções", 20, 1)?
        .iter()
        .map(|f| {
            let o = obj(Some(f), "correção")?;
            let key = match o.get("key") {
                Some(Value::String(k))
                    if crate::repo::maintenance::CHECKS.contains(&k.as_str()) =>
                {
                    k.clone()
                }
                _ => return bad("correção"),
            };
            let ids = list(o.get("ids"), "itens", RESTORE_ROWS_MAX, 1)?
                .iter()
                .map(|i| id(Some(i), "identificador"))
                .collect::<Res<Vec<i64>>>()?;
            Ok(crate::repo::maintenance::Fix { key, ids })
        })
        .collect()
}

/// Os lançamentos que "Verificar dados" apagou, de volta (`repair.undo`): de 1 a `RESTORE_ROWS_MAX` lançamentos.
pub fn leftover_rows(v: Arg) -> Res<Vec<Transaction>> {
    list(v, "lançamentos", RESTORE_ROWS_MAX, 1)?
        .iter()
        .map(|t| transaction(Some(t)))
        .collect()
}

/// `-1` ou `1` (o número, em qualquer forma JSON: `1.0` também é `1` no JS).
pub fn direction(v: Arg) -> Res<i64> {
    let n = number(v);
    if n == Some(1.0) {
        Ok(1)
    } else if n == Some(-1.0) {
        Ok(-1)
    } else {
        bad("direção")
    }
}

/// `monthKey(v, what = 'mês')`: `isMonthKey` recebe qualquer coisa; só texto passa.
pub fn month_key(v: Arg, what: &str) -> Res<String> {
    match v {
        Some(Value::String(s)) if is_month_key(s) => Ok(s.clone()),
        _ => bad(what),
    }
}

pub fn card_input(v: Arg) -> Res<CardInput> {
    let o = obj(v, "argumento")?;
    Ok(CardInput {
        name: str(o.get("name"), "nome", TEXT_MAX)?,
        limit_cents: int(o.get("limitCents"), "limite")?,
        closing_day: int(o.get("closingDay"), "dia de fechamento")?,
        due_day: int(o.get("dueDay"), "dia de vencimento")?,
        pay_account_id: nullable_id(o.get("payAccountId"), "conta que paga")?,
        art_key: match o.get("artKey") {
            None => None,
            a => art_key(a)?,
        },
    })
}

pub fn card_patch(v: Arg) -> Res<CardPatch> {
    let o = obj(v, "argumento")?;
    let mut p = CardPatch::default();
    if present(o, "name") {
        p.name = Some(str(o.get("name"), "nome", TEXT_MAX)?);
    }
    if present(o, "limitCents") {
        p.limit_cents = Some(int(o.get("limitCents"), "limite")?);
    }
    if present(o, "closingDay") {
        p.closing_day = Some(int(o.get("closingDay"), "dia de fechamento")?);
    }
    if present(o, "dueDay") {
        p.due_day = Some(int(o.get("dueDay"), "dia de vencimento")?);
    }
    if present(o, "payAccountId") {
        p.pay_account_id = Some(nullable_id(o.get("payAccountId"), "conta que paga")?);
    }
    if present(o, "artKey") {
        p.art_key = Some(art_key(o.get("artKey"))?);
    }
    if present(o, "archived") {
        p.archived = Some(bool(o.get("archived"), "arquivado")?);
    }
    Ok(p)
}

/// Pagamento de fatura. Data depois de `today` → `ValidationError(['data'])` (envelope com código), não guarda.
pub fn payment_input(v: Arg, today: &str) -> Res<PaymentInput> {
    let o = obj(v, "argumento")?;
    let p = PaymentInput {
        card_id: id(o.get("cardId"), "cartão")?,
        invoice_id: id(o.get("invoiceId"), "fatura")?,
        account_id: id(o.get("accountId"), "conta")?,
        amount_cents: int(o.get("amountCents"), "valor")?,
        date: tx_date(o.get("date"), "data")?,
    };
    if p.date.as_str() > today {
        return Err(AppError::validation(&["data"]));
    }
    Ok(p)
}

/// O pagamento antecipado de uma ocorrência (`{ date, accountId }`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settlement {
    pub date: String,
    pub account_id: i64,
}

pub fn settlement(v: Arg) -> Res<Settlement> {
    let o = obj(v, "argumento")?;
    Ok(Settlement {
        date: tx_date(o.get("date"), "data")?,
        account_id: id(o.get("accountId"), "conta")?,
    })
}

/// `nullableDate`.
fn nullable_date(v: Arg, what: &str) -> Res<Option<String>> {
    match v {
        None | Some(Value::Null) => Ok(None),
        v => tx_date(v, what).map(Some),
    }
}

/// `description` aqui é obrigatória (`str(o.description, 'nome', …)`, sem `?? ''`); `notes` tem o padrão.
pub fn recurrence_patch(v: Arg) -> Res<RecurrencePatch> {
    let o = obj(v, "argumento")?;
    Ok(RecurrencePatch {
        kind: one_of(o.get("kind"), &TX_KINDS, "tipo")?,
        account_id: nullable_id(o.get("accountId"), "conta")?,
        card_id: nullable_id(o.get("cardId"), "cartão")?,
        dest_account_id: nullable_id(o.get("destAccountId"), "conta de destino")?,
        category_id: nullable_id(o.get("categoryId"), "categoria")?,
        description: str(o.get("description"), "nome", TEXT_MAX)?,
        notes: str_or_empty(o.get("notes"), "observações", NOTES_MAX)?,
        unit: one_of::<RecurrenceUnit>(o.get("unit"), &RECURRENCE_UNITS, "frequência")?,
        every: int(o.get("every"), "frequência")?,
        start_date: tx_date(o.get("startDate"), "início")?,
        end_date: nullable_date(o.get("endDate"), "fim")?,
        auto: bool(o.get("auto"), "lançar automaticamente")?,
        person_id: person(o)?,
        business_day: business_day(o)?,
    })
}

/// `{ ...recurrencePatch(v), amountCents }`: o valor é conferido depois de todos os outros campos.
pub fn recurrence_input(v: Arg) -> Res<RecurrenceInput> {
    let p = recurrence_patch(v)?;
    let amount_cents = int(obj(v, "argumento")?.get("amountCents"), "valor")?;
    Ok(RecurrenceInput {
        kind: p.kind,
        account_id: p.account_id,
        card_id: p.card_id,
        dest_account_id: p.dest_account_id,
        category_id: p.category_id,
        description: p.description,
        notes: p.notes,
        unit: p.unit,
        every: p.every,
        start_date: p.start_date,
        end_date: p.end_date,
        auto: p.auto,
        amount_cents,
        person_id: p.person_id,
        business_day: p.business_day,
    })
}

fn amount_steps(v: Arg, min: usize) -> Res<Vec<AmountStep>> {
    list(v, "valores", RESTORE_ROWS_MAX, min)?
        .iter()
        .map(|s| {
            let o = obj(Some(s), "valor")?;
            Ok(AmountStep {
                from_date: tx_date(o.get("fromDate"), "data do valor")?,
                amount_cents: int(o.get("amountCents"), "valor")?,
            })
        })
        .collect()
}

/// "Mudar o dia": a nova conferida com `endDate: null` (o `endDate` que vier em `input` é descartado), antes de
/// `lastDate` e dos valores (a ordem do TS: o argumento da chamada é avaliado antes do objeto de retorno).
pub fn recurrence_move(v: Arg) -> Res<RecurrenceMove> {
    let o = obj(v, "argumento")?;
    let mut input = obj(o.get("input"), "nova conta fixa")?.clone();
    input.insert("endDate".into(), Value::Null);
    let i = recurrence_input(Some(&Value::Object(input)))?;
    Ok(RecurrenceMove {
        last_date: tx_date(o.get("lastDate"), "última cobrança")?,
        input: RecurrenceMoveInput {
            kind: i.kind,
            account_id: i.account_id,
            card_id: i.card_id,
            dest_account_id: i.dest_account_id,
            category_id: i.category_id,
            description: i.description,
            notes: i.notes,
            unit: i.unit,
            every: i.every,
            start_date: i.start_date,
            auto: i.auto,
            amount_cents: i.amount_cents,
            person_id: i.person_id,
            business_day: i.business_day,
        },
        steps: amount_steps(o.get("steps"), 0)?,
    })
}

fn recurrence(v: Arg) -> Res<Recurrence> {
    let o = obj(v, "recorrência")?;
    let id = id(o.get("id"), "recorrência")?;
    let p = recurrence_patch(v)?;
    Ok(Recurrence {
        id,
        kind: p.kind,
        account_id: p.account_id,
        card_id: p.card_id,
        dest_account_id: p.dest_account_id,
        category_id: p.category_id,
        description: p.description,
        notes: p.notes,
        unit: p.unit,
        every: p.every,
        start_date: p.start_date,
        end_date: p.end_date,
        auto: p.auto,
        paused: bool(o.get("paused"), "pausada")?,
        generated_through: match o.get("generatedThrough") {
            None | Some(Value::Null) => None,
            g => Some(date(g, "cursor")?),
        },
        amounts: amount_steps(o.get("amounts"), 1)?,
        person_id: nullable_id(o.get("personId"), "pessoa")?,
        business_day: match o.get("businessDay") {
            None | Some(Value::Null) => None,
            v => Some(int(v, "dia útil")?),
        },
    })
}

/// A frase de um pacote de desfazer grande demais ("5.000": `toLocaleString('pt-BR')`).
pub const RESTORE_TOO_BIG: &str = "Esta exclusão mexeu em mais de 5.000 lançamentos e não dá para desfazer de uma vez. A recorrência pode ser criada de novo; os lançamentos que ficaram continuam na lista.";

/// O pacote de `recurrences.remove`, para desfazer. Lista com mais de `RESTORE_ROWS_MAX` → `ExpectedError` com
/// frase própria e `desfazer-grande`, antes de qualquer outra conferência.
pub fn recurrence_removal(v: Arg) -> Res<RecurrenceRemoval> {
    let o = obj(v, "argumento")?;
    for key in ["removed", "unlinked"] {
        if let Some(Value::Array(l)) = o.get(key) {
            if l.len() > RESTORE_ROWS_MAX {
                return Err(AppError::Expected {
                    message: RESTORE_TOO_BIG.to_string(),
                    codes: vec!["desfazer-grande".to_string()],
                });
            }
        }
    }
    Ok(RecurrenceRemoval {
        recurrence: recurrence(o.get("recurrence"))?,
        removed: list(o.get("removed"), "lançamentos", RESTORE_ROWS_MAX, 0)?
            .iter()
            .map(|t| transaction(Some(t)))
            .collect::<Res<_>>()?,
        unlinked: list(o.get("unlinked"), "lançamentos", RESTORE_ROWS_MAX, 0)?
            .iter()
            .map(|x| id(Some(x), "lançamento"))
            .collect::<Res<_>>()?,
    })
}

/// Opções do calendário: ausente → sem os dias. A única guarda que recusa chave a mais (`Object.keys`).
pub fn calendar_options(v: Arg) -> Res<bool> {
    if v.is_none() {
        return Ok(false);
    }
    let o = obj(v, "opções do calendário")?;
    if o.keys().any(|k| k != "days") {
        return bad("opções do calendário");
    }
    flag(o.get("days"), "dias")
}

/// Datas reais, em ordem, de até `CALENDAR_SPAN_MAX` dias contando as duas pontas.
pub fn calendar_range(from: Arg, to: Arg) -> Res<(String, String)> {
    let f = tx_date(from, "data inicial")?;
    let t = tx_date(to, "data final")?;
    if t < f || add_days(&f, CALENDAR_SPAN_MAX - 1) < t {
        return bad("período do calendário");
    }
    Ok((f, t))
}

/// `count(v, what, min)`.
fn count(v: Arg, what: &str, min: i64) -> Res<i64> {
    match safe_integer(v) {
        Some(n) if n >= min => Ok(n),
        _ => bad(what),
    }
}

/// Filtro da lista: ausente ou `null` → vazio. `from`/`to` com `isISODate` (não a faixa dos lançamentos).
pub fn tx_filter(v: Arg) -> Res<TxFilter> {
    if matches!(v, None | Some(Value::Null)) {
        return Ok(TxFilter::default());
    }
    let o = obj(v, "filtro")?;
    let mut f = TxFilter::default();
    if present(o, "from") {
        f.from = Some(date(o.get("from"), "data inicial")?);
    }
    if present(o, "to") {
        f.to = Some(date(o.get("to"), "data final")?);
    }
    if present(o, "accountId") {
        f.account_id = Some(id(o.get("accountId"), "conta")?);
    }
    if present(o, "categoryId") {
        f.category_id = Some(id(o.get("categoryId"), "categoria")?);
    }
    if present(o, "cardId") {
        f.card_id = Some(id(o.get("cardId"), "cartão")?);
    }
    if present(o, "invoiceId") {
        f.invoice_id = Some(id(o.get("invoiceId"), "fatura")?);
    }
    if present(o, "tag") {
        f.tag = Some(str(o.get("tag"), "etiqueta", TAG_MAX)?);
    }
    if present(o, "kind") {
        f.kind = Some(one_of::<TxKind>(o.get("kind"), &TX_KINDS, "tipo")?);
    }
    if present(o, "status") {
        f.status = Some(one_of::<TxStatus>(o.get("status"), &TX_STATUS, "situação")?);
    }
    if present(o, "search") {
        f.search = Some(str(o.get("search"), "busca", SEARCH_MAX)?);
    }
    if present(o, "limit") {
        f.limit = Some(count(o.get("limit"), "limite", 1)?);
    }
    if present(o, "offset") {
        f.offset = Some(count(o.get("offset"), "deslocamento", 0)?);
    }
    if present(o, "personId") {
        f.person_id = Some(id(o.get("personId"), "pessoa")?);
    }
    Ok(f)
}

/// Nome de pessoa: texto de 1 a 60 unidades sem os espaços das pontas; volta aparado.
pub fn person_name(v: Arg) -> Res<String> {
    match v {
        Some(Value::String(s)) if (1..=PERSON_NAME_MAX).contains(&js_len(js_trim(s))) => {
            Ok(js_trim(s).to_string())
        }
        _ => bad("nome da pessoa"),
    }
}

/// Quantos meses uma visão mensal cobre: de 1 a 24.
pub fn month_count(v: Arg) -> Res<i64> {
    match safe_integer(v) {
        Some(n) if (1..=24).contains(&n) => Ok(n),
        _ => bad("quantidade de meses"),
    }
}

/// Mês (`AAAA-MM`) de uma visão mensal (pessoas, orçamento, planejamento).
pub fn month(v: Arg) -> Res<String> {
    month_key(v, "mês")
}

/// Nome de etiqueta: texto de 1 a 40 unidades sem os espaços das pontas; volta como veio.
pub fn tag_name(v: Arg, what: &str) -> Res<String> {
    match v {
        Some(Value::String(s)) if (1..=TAG_MAX).contains(&js_len(js_trim(s))) => Ok(s.clone()),
        _ => bad(what),
    }
}

/// Sim/não opcional (ausente vale não; `null` é recusado).
pub fn flag(v: Arg, what: &str) -> Res<bool> {
    match v {
        None => Ok(false),
        v => bool(v, what),
    }
}

/// Sim/não obrigatório.
pub fn bool(v: Arg, what: &str) -> Res<bool> {
    match v {
        Some(Value::Bool(b)) => Ok(*b),
        _ => bad(what),
    }
}

pub fn period_kind(v: Arg) -> Res<PeriodKind> {
    one_of(v, &PERIOD_KINDS, "período")
}

pub fn iso_date(v: Arg) -> Res<String> {
    date(v, "data")
}

/// Data opcional (ausente ou `null` → `None`), na faixa dos lançamentos.
pub fn optional_date(v: Arg, what: &str) -> Res<Option<String>> {
    nullable_date(v, what)
}

/// Data na faixa dos lançamentos (o que mantém as comparações de texto do core em ASCII).
pub fn day(v: Arg, what: &str) -> Res<String> {
    tx_date(v, what)
}

/// O que mudar no plano de uma conta: cada chave ausente fica como está, `null` limpa.
pub fn plan_patch(v: Arg) -> Res<crate::repo::goals::PlanPatch> {
    let o = obj(v, "plano")?;
    let mut p = crate::repo::goals::PlanPatch::default();
    if present(o, "goalCents") {
        p.goal_cents = Some(nullable_cents(o.get("goalCents"), "meta")?);
    }
    if present(o, "goalDate") {
        p.goal_date = Some(nullable_date(o.get("goalDate"), "data da meta")?);
    }
    if present(o, "goalArt") {
        p.goal_art = Some(match o.get("goalArt") {
            Some(Value::Null) => None,
            a => Some(str(a, "ilustração", SETTING_KEY_MAX)?),
        });
    }
    if present(o, "yieldBp") {
        p.yield_bp = Some(nullable_cents(o.get("yieldBp"), "rendimento")?);
    }
    if present(o, "reserve") {
        p.reserve = Some(match o.get("reserve") {
            Some(Value::Null) => None,
            b => Some(bool(b, "reserva")?),
        });
    }
    if present(o, "saved") {
        // `null` desliga, como `false`.
        p.saved = Some(match o.get("saved") {
            Some(Value::Null) => false,
            b => bool(b, "dinheiro guardado")?,
        });
    }
    Ok(p)
}

/// Centavos ou `null` (tirar): inteiro seguro; a faixa é do repositório.
pub fn nullable_cents(v: Arg, what: &str) -> Res<Option<i64>> {
    match v {
        Some(Value::Null) => Ok(None),
        v => int(v, what).map(Some),
    }
}

/// Inteiro (centavos): a faixa é do repositório.
pub fn cents(v: Arg, what: &str) -> Res<i64> {
    int(v, what)
}

/// Chave de configuração: só as da lista; `interno.*` nunca passa pela ponte (o repositório não recusa).
pub fn setting_key(v: Arg) -> Res<String> {
    setting_key_in(v, &SETTING_KEYS)
}

/// [`setting_key`] sobre uma lista dada: a recusa de `interno.*` vale mesmo se uma entrar na lista por engano.
fn setting_key_in(v: Arg, keys: &[&str]) -> Res<String> {
    let k = str(v, "chave", SETTING_KEY_MAX)?;
    if k.starts_with("interno.") || !keys.contains(&k.as_str()) {
        return bad("chave de configuração");
    }
    Ok(k)
}

pub fn setting_value(v: Arg) -> Res<String> {
    str(v, "valor", SETTING_VALUE_MAX)
}

/// `TITLE_BAR_STATES` de `src/main/title-bar.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TitleBarState {
    Normal,
    Scrim,
    ScrimReduced,
}

const TITLE_BAR_STATES: [&str; 3] = ["normal", "scrim", "scrim-reduced"];

pub fn title_bar_state(v: Arg) -> Res<TitleBarState> {
    one_of(v, &TITLE_BAR_STATES, "faixa da janela")
}

/// O tema efetivo da página (Sistema já resolvido), para a barra nativa e o fundo da janela.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WindowTheme {
    Light,
    Dark,
}

const WINDOW_THEMES: [&str; 2] = ["light", "dark"];

/// O segundo argumento de `window.titleBar`. Ausente (a página de antes do tema escuro) é o claro.
pub fn window_theme(v: Arg) -> Res<WindowTheme> {
    match v {
        None => Ok(WindowTheme::Light),
        _ => one_of(v, &WINDOW_THEMES, "tema da janela"),
    }
}

/// O valor da configuração `tema` (`sistema`, `claro` ou `escuro`) como tema fixo; `None` é seguir o sistema
/// (também para um valor desconhecido ou ausente).
pub fn theme_pref(value: Option<&str>) -> Option<WindowTheme> {
    match value {
        Some("claro") => Some(WindowTheme::Light),
        Some("escuro") => Some(WindowTheme::Dark),
        _ => None,
    }
}

/// Caminho escolhido no diálogo de abrir: só o que foi guardado, exatamente.
pub fn chosen_path(v: Arg, remembered: Option<&str>) -> Res<String> {
    match (v, remembered) {
        (Some(Value::String(s)), Some(r)) if s == r => Ok(s.clone()),
        _ => bad("arquivo escolhido"),
    }
}

/// Caminho de cópia automática: só um dos da lista atual.
pub fn listed_path(v: Arg, listed: &[String]) -> Res<String> {
    match v {
        Some(Value::String(s)) if listed.contains(s) => Ok(s.clone()),
        _ => bad("cópia automática"),
    }
}

#[cfg(test)]
mod tests;
