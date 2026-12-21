//! Porta de `src/shared/validate.ts`. Cada função devolve os códigos na ordem dos `push` do TS, sem repetir.
//! O que o TS confere com `Number.isInteger`, `typeof` ou contra uma lista fechada (tipo, unidade) o tipo Rust
//! já garante: a guarda da ponte recusa antes (ver `src/main/ipc-guards.ts`).

use super::dates::{add_days, is_tx_date};
use super::limits::{
    DESCRIPTION_MAX, INSTALLMENTS_MAX, NAME_MAX, RECURRENCE_BACKFILL_DAYS, RECURRENCE_EVERY_MAX,
};
use super::money::MAX_CENTS;
use super::text::{js_len, js_trim};
use super::types::{
    Account, Card, CardInput, Category, CategoryKind, Invoice, PaymentInput, Recurrence,
    RecurrenceInput, Transaction, TransactionInput, TxKind, TxStatus,
};

/// Artes que um cartão pode usar: as dos tipos de conta (as chaves `contas/*` de `art-manifest.ts`).
pub const CARD_ART_KEYS: [&str; 5] = [
    "contas/corrente",
    "contas/poupanca",
    "contas/dinheiro",
    "contas/carteira",
    "contas/investimento",
];

/// A arte de um cartão: uma de [`CARD_ART_KEYS`] ou o logo de um banco da lista (`bancos/<id>`).
pub fn is_card_art(art: &str) -> bool {
    CARD_ART_KEYS.contains(&art)
        || art
            .strip_prefix("bancos/")
            .is_some_and(crate::banks::is_bank_id)
}

/// Lista de códigos que não repete (o `push` com `includes` do TS).
struct Codes(Vec<&'static str>);

impl Codes {
    fn push(&mut self, code: &'static str) {
        if !self.0.contains(&code) {
            self.0.push(code);
        }
    }
}

/// Nome de 1 a `NAME_MAX` unidades UTF-16 depois de aparado.
fn is_name(v: &str) -> bool {
    let n = js_len(js_trim(v));
    (1..=NAME_MAX).contains(&n)
}

fn is_day(v: i64) -> bool {
    (1..=31).contains(&v)
}

fn is_amount(cents: i64) -> bool {
    (1..=MAX_CENTS).contains(&cents)
}

/// A categoria é do tipo do lançamento (`cat.kind === kind`; transferência não tem categoria).
fn kind_is(cat: CategoryKind, kind: TxKind) -> bool {
    matches!(
        (cat, kind),
        (CategoryKind::Despesa, TxKind::Despesa) | (CategoryKind::Receita, TxKind::Receita)
    )
}

/// `'AAAA-MM'` de um mês real, na faixa de datas dos lançamentos.
pub fn is_month_key(s: &str) -> bool {
    let b = s.as_bytes();
    let shape = b.len() == 7
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        });
    shape && is_tx_date(&format!("{s}-01"))
}

/// O que `validate_transaction` consulta. `stored`: o lançamento gravado, na edição.
pub struct TxCtx<'a> {
    pub accounts: &'a [Account],
    pub categories: &'a [Category],
    pub cards: &'a [Card],
    pub stored: Option<&'a Transaction>,
}

pub fn validate_transaction(i: &TransactionInput, ctx: &TxCtx) -> Vec<&'static str> {
    let mut errors = Codes(Vec::new());
    if !is_amount(i.amount_cents) {
        errors.push("valor");
    }
    if !is_tx_date(&i.date) {
        errors.push("data");
    }
    if js_len(js_trim(&i.description)) > DESCRIPTION_MAX {
        errors.push("descricao");
    }

    // Na edição, uma referência arquivada é aceita se for a mesma que já está gravada no lançamento.
    let stored = ctx.stored;
    let usable = |id: i64, kept: Option<i64>| {
        ctx.accounts
            .iter()
            .any(|a| a.id == id && (!a.archived || (stored.is_some() && Some(id) == kept)))
    };
    let usable_card = |id: i64| {
        ctx.cards
            .iter()
            .any(|c| c.id == id && (!c.archived || stored.is_some_and(|s| Some(id) == s.card_id)))
    };
    let on_card = i.kind != TxKind::Transferencia && i.card_id.is_some();

    if i.kind == TxKind::Transferencia {
        // Transferência sai sempre de uma conta (o pagamento de fatura tem caminho próprio).
        let account_ok =
            matches!(i.account_id, Some(id) if usable(id, stored.and_then(|s| s.account_id)));
        if i.card_id.is_some() || !account_ok {
            errors.push("conta");
        }
        let dest_ok = matches!(i.dest_account_id, Some(id) if usable(id, stored.and_then(|s| s.dest_account_id)));
        if !dest_ok || i.dest_account_id == i.account_id {
            errors.push("destino");
        }
        if i.category_id.is_some() {
            errors.push("categoria");
        }
    } else {
        // Exatamente um: conta OU cartão.
        if i.account_id.is_none() == i.card_id.is_none() {
            errors.push("conta");
        } else if let Some(id) = i.account_id {
            if !usable(id, stored.and_then(|s| s.account_id)) {
                errors.push("conta");
            }
        } else if let Some(card) = i.card_id.filter(|_| on_card) {
            if !usable_card(card) {
                errors.push("cartao");
            }
            // No cartão o lançamento mexe na fatura, nunca fica pendente.
            if i.status != TxStatus::Pago {
                errors.push("cartao");
            }
        }
        if i.dest_account_id.is_some() {
            errors.push("destino");
        }
        let cat = i
            .category_id
            .and_then(|id| ctx.categories.iter().find(|c| c.id == id));
        let kept = matches!((stored, cat), (Some(s), Some(c)) if Some(c.id) == s.category_id);
        // Estorno no cartão abate o gasto: leva uma categoria de despesa (um gravado com a de receita continua valendo).
        let refund = on_card && i.kind == TxKind::Receita;
        let wanted = if refund { TxKind::Despesa } else { i.kind };
        let bad = match cat {
            None => true,
            Some(c) => (c.archived && !kept) || (!kind_is(c.kind, wanted) && !(refund && kept)),
        };
        if bad {
            errors.push("categoria");
        }
    }

    if let Some(n) = i.installments {
        // Fora de 1 a 24; ou mais de uma parcela fora de compra nova no cartão com ao menos 1 centavo cada.
        let out_of_range = !(1..=INSTALLMENTS_MAX).contains(&n);
        let misplaced = n > 1
            && (i.kind != TxKind::Despesa
                || !on_card
                || i.account_id.is_some()
                || stored.is_some()
                || i.amount_cents < n);
        if out_of_range || misplaced {
            errors.push("parcelas");
        }
    }
    // A fatura escolhida tem de ser vizinha da regra: isso o repositório confere, porque conhece as faturas.
    if let Some(Some(month)) = &i.invoice_month {
        if !on_card || !is_month_key(month) {
            errors.push("fatura");
        }
    }
    errors.0
}

/// Cartão existente (arquivado aceito: ainda se paga o que ficou), fatura desse cartão, conta ativa, valor e
/// data até hoje.
pub fn validate_payment(
    p: &PaymentInput,
    accounts: &[Account],
    cards: &[Card],
    invoices: &[Invoice],
    today: &str,
) -> Vec<&'static str> {
    let mut errors = Vec::new();
    if !is_amount(p.amount_cents) {
        errors.push("valor");
    }
    if !is_tx_date(&p.date) || p.date.as_str() > today {
        errors.push("data");
    }
    if !accounts.iter().any(|a| a.id == p.account_id && !a.archived) {
        errors.push("conta");
    }
    if !cards.iter().any(|c| c.id == p.card_id) {
        errors.push("cartao");
    }
    if !invoices
        .iter()
        .any(|i| i.id == p.invoice_id && i.card_id == p.card_id)
    {
        errors.push("fatura");
    }
    errors
}

/// O que `validate_recurrence` consulta. `stored`: a recorrência gravada, na edição (e ao desfazer).
pub struct RecCtx<'a> {
    pub accounts: &'a [Account],
    pub categories: &'a [Category],
    pub cards: &'a [Card],
    pub today: &'a str,
    pub stored: Option<&'a Recurrence>,
}

/// Recorrência com a mesma forma do CHECK da tabela: transferência de uma conta para outra; despesa em conta ou
/// em cartão; receita em conta. Na edição, referência arquivada vale se for a mesma gravada em `stored`, e o
/// limite do passado só vale para um início diferente do gravado.
pub fn validate_recurrence(i: &RecurrenceInput, ctx: &RecCtx) -> Vec<&'static str> {
    let mut errors = Codes(Vec::new());
    let stored = ctx.stored;
    if !is_name(&i.description) {
        errors.push("nome");
    }
    if !is_amount(i.amount_cents) {
        errors.push("valor");
    }
    if !(1..=RECURRENCE_EVERY_MAX).contains(&i.every) {
        errors.push("frequencia");
    }

    let account = |id: Option<i64>, kept: Option<i64>| {
        id.is_some_and(|id| {
            ctx.accounts
                .iter()
                .any(|a| a.id == id && (!a.archived || (stored.is_some() && Some(id) == kept)))
        })
    };
    let card = |id: Option<i64>| {
        id.is_some_and(|id| {
            ctx.cards.iter().any(|c| {
                c.id == id && (!c.archived || stored.is_some_and(|s| Some(id) == s.card_id))
            })
        })
    };
    let category = |kind: CategoryKind| {
        let c = i
            .category_id
            .and_then(|id| ctx.categories.iter().find(|x| x.id == id));
        c.is_some_and(|c| {
            c.kind == kind && (!c.archived || stored.is_some_and(|s| Some(c.id) == s.category_id))
        })
    };
    let kept_account = stored.and_then(|s| s.account_id);
    let kept_dest = stored.and_then(|s| s.dest_account_id);

    match i.kind {
        TxKind::Transferencia => {
            if !account(i.account_id, kept_account) {
                errors.push("conta");
            }
            if i.card_id.is_some() {
                errors.push("cartao");
            }
            if !account(i.dest_account_id, kept_dest) || i.dest_account_id == i.account_id {
                errors.push("destino");
            }
            if i.category_id.is_some() {
                errors.push("categoria");
            }
        }
        TxKind::Despesa => {
            // Exatamente um (conta OU cartão), e a conta utilizável; só então o cartão é conferido.
            if i.account_id.is_none() == i.card_id.is_none()
                || (i.account_id.is_some() && !account(i.account_id, kept_account))
            {
                errors.push("conta");
            } else if i.card_id.is_some() && !card(i.card_id) {
                errors.push("cartao");
            }
            if i.dest_account_id.is_some() {
                errors.push("destino");
            }
            if !category(CategoryKind::Despesa) {
                errors.push("categoria");
            }
        }
        TxKind::Receita => {
            if i.card_id.is_some() {
                errors.push("cartao");
            }
            if !account(i.account_id, kept_account) {
                errors.push("conta");
            }
            if i.dest_account_id.is_some() {
                errors.push("destino");
            }
            if !category(CategoryKind::Receita) {
                errors.push("categoria");
            }
        }
    }

    let start_ok = is_tx_date(&i.start_date);
    let kept_start = stored.is_some_and(|s| i.start_date == s.start_date);
    if !start_ok || (!kept_start && i.start_date < add_days(ctx.today, -RECURRENCE_BACKFILL_DAYS)) {
        errors.push("inicio");
    }
    if let Some(end) = &i.end_date {
        if !is_tx_date(end) || (start_ok && *end < i.start_date) {
            errors.push("fim");
        }
    }
    errors.0
}

pub fn validate_card(
    i: &CardInput,
    accounts: &[Account],
    stored: Option<&Card>,
) -> Vec<&'static str> {
    let mut errors = Vec::new();
    if !is_name(&i.name) {
        errors.push("nome");
    }
    if !(0..=MAX_CENTS).contains(&i.limit_cents) {
        errors.push("limite");
    }
    if !is_day(i.closing_day) {
        errors.push("fechamento");
    }
    if !is_day(i.due_day) {
        errors.push("vencimento");
    }
    if let Some(pay) = i.pay_account_id {
        let kept = stored.and_then(|s| s.pay_account_id) == Some(pay);
        match accounts.iter().find(|a| a.id == pay) {
            Some(a) if !a.archived || kept => {}
            _ => errors.push("conta"),
        }
    }
    if let Some(art) = &i.art_key {
        if !is_card_art(art) {
            errors.push("arte");
        }
    }
    errors
}

/// `validateAccount` sem o código `tipo` (o enum [`AccountType`](super::types::AccountType) já barrou). O
/// saldo chega como número qualquer (a guarda `num` aceita quebrado): inteiro e até `MAX_CENTS` em módulo.
pub fn validate_account(name: &str, initial_balance_cents: f64) -> Vec<&'static str> {
    let mut errors = Vec::new();
    if !is_name(name) {
        errors.push("nome");
    }
    let integer =
        initial_balance_cents.is_finite() && initial_balance_cents.trunc() == initial_balance_cents;
    if !integer || initial_balance_cents.abs() > MAX_CENTS as f64 {
        errors.push("saldo");
    }
    errors
}

pub fn validate_category_name(name: &str) -> Vec<&'static str> {
    if is_name(name) {
        Vec::new()
    } else {
        vec!["nome"]
    }
}
