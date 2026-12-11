//! Porta de `src/core/cards.ts`: estado das faturas, a alocação dos abatimentos (dívida mais antiga primeiro,
//! em ordem de data), a prévia de um pagamento e a posição do cartão. Os comentários longos de `cards.ts`
//! (`invoiceViews`, `cardPosition`) valem aqui.
//!
//! Ordem como no JS:
//! - as faturas são ordenadas por `close_month` com ordenação estável (a de `Array.prototype.sort`);
//! - a fila de abatimentos é ordenada por data, estorno antes de pagamento, posição da fatura em que foi
//!   lançado, id (ausente = 0) e, por fim, a ordem de chegada — exatamente o comparador de `cards.ts:94-95`;
//! - os `Map` do TS (`byId`, `position`) guardam o ÚLTIMO valor de uma chave repetida: aqui a busca é do fim
//!   para o começo; os movimentos (`movements`) ficam num `Vec` na ordem em que nasceram.

use super::cycle::{invoice_month_for, StoredCycle};
use crate::shared::types::{
    Card, CardFlow, CardPosition, CreditAllocation, CreditKind, Invoice, InvoiceCredit,
    InvoiceState, InvoiceSums, InvoiceView,
};
use serde::{Deserialize, Serialize};

/// Ordem dos abatimentos no mesmo dia: estornos antes de pagamentos.
fn kind_order(k: CreditKind) -> i64 {
    match k {
        CreditKind::Estorno => 0,
        CreditKind::Pagamento => 1,
    }
}

/// A fatura que pede pagamento agora: a fechada mais recente do cartão, com `due_cents` > 0.
pub fn is_due(v: &InvoiceView) -> bool {
    matches!(v.state, InvoiceState::Fechada | InvoiceState::Vencida) && v.due_cents > 0
}

pub fn invoice_state(inv: &Invoice, remaining_cents: i64, today: &str) -> InvoiceState {
    if today < inv.closing_date.as_str() {
        InvoiceState::Aberta
    } else if remaining_cents <= 0 {
        InvoiceState::Paga
    } else if today <= inv.due_date.as_str() {
        InvoiceState::Fechada
    } else {
        InvoiceState::Vencida
    }
}

/// Faturas de um cartão em ordem de fechamento, com o extrato, o devido e para onde foi cada abatimento.
/// `credits`: os abatimentos com data (até hoje); sem a lista, um estorno e um pagamento somados por fatura,
/// sem data, em ordem de fatura (`settled_on` fica `None`).
pub fn invoice_views(
    invoices: &[Invoice],
    sums: &[InvoiceSums],
    today: &str,
    credits: Option<&[InvoiceCredit]>,
) -> Vec<InvoiceView> {
    allocate(invoices, sums, today, credits, None).0
}

/// Uma parte do pagamento de prova: a fatura que ela abateria e quanto.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewMovement {
    pub to_month: String,
    pub cents: i64,
}

/// Para onde iria um pagamento ainda não feito: as faturas que ele abateria (em ordem de fatura) e o crédito
/// que sobraria.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentPreview {
    pub movements: Vec<PreviewMovement>,
    pub unallocated_cents: i64,
}

/// O pagamento de prova de `preview_payment`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaymentProbe<'a> {
    pub invoice_id: i64,
    pub date: &'a str,
    pub cents: i64,
}

/// A mesma regra de `invoice_views` com um pagamento a mais, de `payment.cents` na data `payment.date`, lançado
/// na fatura `payment.invoice_id` — depois dos que já existem no mesmo dia: entra com o id
/// `Number.MAX_SAFE_INTEGER`, o maior possível. Devolve só o que ESSE pagamento abateria e o que dele ficaria
/// de crédito. Nada é gravado.
pub fn preview_payment(
    invoices: &[Invoice],
    sums: &[InvoiceSums],
    today: &str,
    credits: &[InvoiceCredit],
    payment: &PaymentProbe,
) -> PaymentPreview {
    const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
    let mut all = credits.to_vec();
    all.push(InvoiceCredit {
        invoice_id: payment.invoice_id,
        kind: CreditKind::Pagamento,
        date: payment.date.to_string(),
        cents: payment.cents,
        id: Some(MAX_SAFE_INTEGER),
    });
    let traced = allocate(invoices, sums, today, Some(&all), Some(credits.len())).1;
    traced.unwrap_or(PaymentPreview {
        movements: Vec::new(),
        unallocated_cents: payment.cents,
    })
}

/// `sumOf` do TS: as somas da fatura (as ausentes valem 0).
#[derive(Clone, Copy, Default)]
struct Sums {
    purchases: i64,
    credits: i64,
    payments: i64,
    later_purchases: i64,
    later_credits: i64,
}

/// Um abatimento na fila.
struct Queued {
    kind: CreditKind,
    from_month: String,
    date: Option<String>,
    left: i64,
    /// Só no abatimento seguido (`trace`): os pedaços que ele deu.
    takes: Option<Vec<PreviewMovement>>,
}

/// `invoiceViews` e, com `trace` (o índice de um abatimento em `credits`), o caminho dele (para
/// `preview_payment`).
fn allocate(
    invoices: &[Invoice],
    sums: &[InvoiceSums],
    today: &str,
    credits: Option<&[InvoiceCredit]>,
    trace: Option<usize>,
) -> (Vec<InvoiceView>, Option<PaymentPreview>) {
    // `new Map(sums.map(...))`: numa chave repetida vale a última.
    let sums_of = |id: i64| sums.iter().rev().find(|s| s.invoice_id == id);
    let sum_of = |inv: &Invoice| {
        sums_of(inv.id).map_or(Sums::default(), |s| Sums {
            purchases: s.purchases_cents,
            credits: s.credits_cents,
            payments: s.payments_cents,
            later_purchases: s.later_purchases_cents.unwrap_or(0),
            later_credits: s.later_credits_cents.unwrap_or(0),
        })
    };

    let mut ordered: Vec<&Invoice> = invoices.iter().collect();
    ordered.sort_by(|a, b| a.close_month.cmp(&b.close_month));
    let open_idx = ordered.iter().position(|i| today < i.closing_date.as_str());
    // Índice da fechada mais recente; `None` quando não há fechada (o `-1` do TS).
    let last_closed = open_idx.unwrap_or(ordered.len()).checked_sub(1);
    // `new Map(ordered.map((inv, k) => [inv.id, k]))`: num id repetido vale a última posição.
    let position = |id: i64| ordered.iter().rposition(|i| i.id == id);

    // Abatimentos até hoje numa fila em ordem de data; no mesmo dia, estornos antes de pagamentos, depois a
    // fatura em que foram lançados (a mais antiga primeiro), depois o id, depois a ordem de chegada.
    let mut queue: Vec<Queued> = Vec::new();
    match credits {
        Some(credits) => {
            let mut list: Vec<(usize, &InvoiceCredit, usize)> = credits
                .iter()
                .enumerate()
                .filter(|(_, c)| c.cents > 0)
                .filter_map(|(i, c)| position(c.invoice_id).map(|p| (i, c, p)))
                .collect();
            // `n` do TS é a posição depois do filtro: a mesma ordem relativa de `i`.
            list.sort_by(|(ia, a, pa), (ib, b, pb)| {
                a.date
                    .cmp(&b.date)
                    .then(kind_order(a.kind).cmp(&kind_order(b.kind)))
                    .then(pa.cmp(pb))
                    .then(a.id.unwrap_or(0).cmp(&b.id.unwrap_or(0)))
                    .then(ia.cmp(ib))
            });
            for (i, c, p) in list {
                queue.push(Queued {
                    kind: c.kind,
                    from_month: ordered[p].close_month.clone(),
                    date: Some(c.date.clone()),
                    left: c.cents,
                    takes: (trace == Some(i)).then(Vec::new),
                });
            }
        }
        None => {
            for inv in &ordered {
                let s = sum_of(inv);
                for (kind, cents) in [
                    (CreditKind::Estorno, s.credits),
                    (CreditKind::Pagamento, s.payments),
                ] {
                    if cents > 0 {
                        queue.push(Queued {
                            kind,
                            from_month: inv.close_month.clone(),
                            date: None,
                            left: cents,
                            takes: None,
                        });
                    }
                }
            }
        }
    }

    // Aplicados da fatura mais antiga para a mais nova (as fechadas e a aberta contam só as compras até hoje).
    let mut movements: Vec<CreditAllocation> = Vec::new();
    let mut settled: Vec<Option<String>> = Vec::with_capacity(ordered.len());
    let mut head = 0;
    let counted: Vec<i64> = ordered
        .iter()
        .enumerate()
        .map(|(k, inv)| {
            let s = sum_of(inv);
            if open_idx.is_none_or(|o| k <= o) {
                s.purchases - s.later_purchases
            } else {
                s.purchases
            }
        })
        .collect();
    let mut own: Vec<i64> = Vec::with_capacity(ordered.len());
    for (k, inv) in ordered.iter().enumerate() {
        let mut need = counted[k];
        let mut last: Option<String> = None;
        while need > 0 && head < queue.len() {
            let c = &mut queue[head];
            let take = need.min(c.left);
            need -= take;
            c.left -= take;
            last = c.date.clone(); // em ordem de data: o último pedaço é o que completou a cobertura
            match movements.iter_mut().find(|m| {
                m.kind == c.kind && m.from_month == c.from_month && m.to_month == inv.close_month
            }) {
                Some(same) => same.cents += take,
                None => movements.push(CreditAllocation {
                    kind: c.kind,
                    from_month: c.from_month.clone(),
                    to_month: inv.close_month.clone(),
                    cents: take,
                }),
            }
            if let Some(takes) = c.takes.as_mut() {
                if take > 0 {
                    takes.push(PreviewMovement {
                        to_month: inv.close_month.clone(),
                        cents: take,
                    });
                }
            }
            if c.left == 0 {
                head += 1;
            }
        }
        // "Paga em" só nas fechadas: a aberta (ou uma futura) coberta agora pode voltar a dever com a próxima
        // compra.
        settled.push(
            if counted[k] > 0 && need == 0 && today >= inv.closing_date.as_str() {
                last
            } else {
                None
            },
        );
        own.push(need.max(0));
    }
    // Crédito que a regra não usou, somado por fatura de origem (só consulta: a ordem não importa).
    let unallocated = |month: &str| -> i64 {
        queue
            .iter()
            .filter(|c| c.left > 0 && c.from_month == month)
            .map(|c| c.left)
            .sum()
    };
    let closed_due: i64 = last_closed.map_or(0, |l| own[..=l].iter().sum());

    let traced = queue.iter().find_map(|c| {
        c.takes.as_ref().map(|takes| PaymentPreview {
            movements: takes.clone(),
            unallocated_cents: c.left,
        })
    });

    let mut previous_cents = 0;
    let mut views = Vec::with_capacity(ordered.len());
    for (k, inv) in ordered.iter().enumerate() {
        let s = sum_of(inv);
        let total_cents = previous_cents + s.purchases - s.credits;
        let remaining_cents = total_cents - s.payments;
        let next = ordered.get(k + 1);
        let rolled_over = last_closed.is_some_and(|l| k < l)
            && remaining_cents > 0
            && next.is_some_and(|n| today >= n.closing_date.as_str());
        let due_cents = if Some(k) == last_closed {
            closed_due.max(0)
        } else if Some(k) == open_idx {
            own[k].max(0)
        } else {
            0
        };
        let mut state = invoice_state(inv, remaining_cents, today);
        if rolled_over && state == InvoiceState::Vencida {
            state = InvoiceState::Fechada;
        }
        if Some(k) == last_closed {
            state = if due_cents > 0 {
                invoice_state(inv, due_cents, today)
            } else {
                InvoiceState::Paga
            };
        }
        views.push(InvoiceView {
            invoice: (*inv).clone(),
            purchases_cents: s.purchases,
            credits_cents: s.credits,
            payments_cents: s.payments,
            previous_cents,
            total_cents,
            remaining_cents,
            own_remaining_cents: own[k],
            due_cents,
            counted_purchases_cents: counted[k],
            later_purchases_cents: s.purchases - counted[k],
            allocations: movements
                .iter()
                .filter(|m| m.from_month == inv.close_month || m.to_month == inv.close_month)
                .cloned()
                .collect(),
            settled_on: settled[k].clone(),
            unallocated_cents: unallocated(&inv.close_month),
            later_credits_cents: s.later_credits,
            rolled_over,
            rolled_to_month: match next {
                Some(n) if rolled_over => Some(n.close_month.clone()),
                _ => None,
            },
            state,
            people_cents: 0,
        });
        previous_cents = remaining_cents;
    }
    (views, traced)
}

/// Devido = faturas até a aberta atual (fluxos até `as_of`); comprometido = o resto (parcelas futuras). Um
/// abatimento (fluxo negativo) já feito reduz sempre o devido, qualquer que seja a fatura.
pub fn card_position(
    card: &Card,
    invoices: &[Invoice],
    flows: &[CardFlow],
    as_of: &str,
) -> CardPosition {
    let stored: Vec<StoredCycle> = invoices
        .iter()
        .filter(|i| i.card_id == card.id)
        .map(StoredCycle::from)
        .collect();
    let open_month = invoice_month_for(as_of, card.closing_day, &stored);
    let mut owed_cents = 0;
    let mut committed_cents = 0;
    for f in flows.iter().filter(|f| f.card_id == card.id) {
        if f.up_to_as_of && (f.cents < 0 || f.close_month <= open_month) {
            owed_cents += f.cents;
        } else {
            // Estorno com data futura cai aqui e reduz o comprometido (pode deixá-lo ≤ 0: a tela mostra zero).
            committed_cents += f.cents;
        }
    }
    CardPosition {
        owed_cents,
        committed_cents,
        available_cents: (card.limit_cents != 0)
            .then(|| card.limit_cents - owed_cents - committed_cents),
        open_month,
    }
}

/// Soma dos cartões não arquivados: `(devido, comprometido)`.
pub fn cards_owed(
    cards: &[Card],
    invoices: &[Invoice],
    flows: &[CardFlow],
    as_of: &str,
) -> (i64, i64) {
    let mut owed = 0;
    let mut committed = 0;
    for c in cards.iter().filter(|c| !c.archived) {
        let p = card_position(c, invoices, flows, as_of);
        owed += p.owed_cents;
        committed += p.committed_cents;
    }
    (owed, committed)
}
