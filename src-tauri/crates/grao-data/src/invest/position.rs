//! Quanto vale cada caixinha numa data. Pelo CDI: a soma dos lotes, cada um com o seu fator (a fração em aberto desde
//! a origem). No manual: o último saldo conferido mais o que entrou e saiu depois dele, ou o livro, sem conferência.
//!
//! Nada aqui é gravado. Sem custo ou data de aplicação o líquido é `None` com o motivo: desconhecido não é zero.

use super::rates::{annual_from, first_needed, last_before};
use super::store::{
    Basis, Book, Event, EventKind, EventState, Liquidity, Lot, Mode, Open, Profile, ProfileState,
    Snapshot,
};
use crate::core::balances::{account_balance, effect_on};
use crate::core::di::{accrue, daily_e8, di_day_before, grow, Accrual, Series};
use crate::core::tax::taxes;
use crate::db::connection::Db;
use crate::repo::accounts::list_accounts;
use crate::repo::goals::{in_reserve, list_plans, AccountPlan};
use crate::repo::transactions::all_transactions;
use crate::repo::{AppError, Res};
use crate::shared::dates::{add_days, day_number};
use crate::shared::types::{Account, Transaction, TxStatus};
use serde::Serialize;

/// O que as contas precisam, lido uma vez.
pub struct World {
    pub book: Book,
    pub accounts: Vec<Account>,
    pub plans: Vec<AccountPlan>,
    pub txs: Vec<Transaction>,
    pub market: Market,
    pub today: String,
}

/// As taxas guardadas, dia a dia, do primeiro dia preciso até ontem.
pub struct Market {
    pub series: Series,
    pub last_rate_date: Option<String>,
    /// A diária (8 casas) dessa última taxa, mesmo que seja de antes do primeiro lote: a hipótese das simulações.
    pub last_daily: Option<i64>,
}

impl World {
    pub fn load(db: &Db, today: &str) -> Res<World> {
        let book = Book::load(db)?;
        let from = first_needed(&book).unwrap_or_else(|| today.to_string());
        let annual = annual_from(db, &from)?;
        let last = last_before(db, today)?;
        let market = Market {
            series: Series::new(&annual, &from, today),
            last_daily: last.as_ref().map(|(_, v)| daily_e8(*v)),
            last_rate_date: last.map(|(d, _)| d),
        };
        Ok(World {
            book,
            accounts: list_accounts(db)?,
            plans: list_plans(db)?,
            txs: all_transactions(db)?,
            market,
            today: today.to_string(),
        })
    }

    pub fn account(&self, id: i64) -> Res<&Account> {
        self.accounts
            .iter()
            .find(|a| a.id == id)
            .ok_or(AppError::NotFound("Conta"))
    }

    pub fn plan(&self, id: i64) -> Option<&AccountPlan> {
        self.plans.iter().find(|p| p.account_id == id)
    }

    pub fn is_saved(&self, id: i64) -> bool {
        self.plan(id).is_some_and(|p| p.saved)
    }

    /// O saldo da conta no livro.
    pub fn ledger(&self, id: i64, at: &str) -> i64 {
        self.accounts
            .iter()
            .find(|a| a.id == id)
            .map_or(0, |a| account_balance(a, &self.txs, at))
    }
}

/// O fator de um lote até `at` (para no vencimento).
pub fn lot_accrual(series: &Series, lot: &Lot, at: &str) -> Accrual {
    let end = match &lot.maturity {
        Some(m) if m.as_str() < at => m.as_str(),
        _ => at,
    };
    accrue(series, &lot.terms, &lot.yield_start, end)
}

pub fn age(lot: &Lot, at: &str) -> Option<i64> {
    lot.acquired_on
        .as_deref()
        .map(|d| day_number(at) - day_number(d))
}

pub fn matured(lot: &Lot, at: &str) -> bool {
    lot.maturity.as_deref().is_some_and(|m| m <= at)
}

/// O lote pode ser resgatado em `at`.
pub fn redeemable(profile: &Profile, lot: &Lot, at: &str) -> bool {
    if matured(lot, at) {
        return true;
    }
    profile.liquidity != Liquidity::Vencimento && lot.grace_until.as_deref().is_none_or(|g| g <= at)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LotView {
    pub id: i64,
    pub event_id: i64,
    /// A data fiscal (a idade do imposto conta dela).
    pub acquired_on: Option<String>,
    pub yield_start: String,
    pub age_days: Option<i64>,
    pub cost_cents: Option<i64>,
    pub book_cents: i64,
    pub gross_cents: i64,
    pub iof_cents: Option<i64>,
    pub ir_cents: Option<i64>,
    pub net_cents: Option<i64>,
    pub cdi_bp: i64,
    pub maturity: Option<String>,
    pub grace_until: Option<String>,
    pub matured: bool,
    /// Dá para resgatar hoje.
    pub available: bool,
    /// O fator até a data da posição, em 8 casas ("1.00136955").
    pub factor: String,
    pub through: String,
}

/// Uma caixinha hoje.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    #[serde(flatten)]
    pub profile: Profile,
    pub name: String,
    pub bank: Option<String>,
    pub archived: bool,
    pub saved: bool,
    pub reserve: bool,
    /// O custo do que está aplicado; `None` sem histórico de custo.
    pub principal_cents: Option<i64>,
    /// O saldo da conta no livro.
    pub book_cents: i64,
    pub gross_cents: i64,
    pub net_cents: Option<i64>,
    /// Por que não há líquido: `falta-data`, `falta-custo`, `mesmo-dia`, `saldo-bruto`.
    pub net_reason: Option<&'static str>,
    pub iof_cents: Option<i64>,
    pub ir_cents: Option<i64>,
    /// O que dá para resgatar agora: líquido, ou `None` se não dá para estimar.
    pub available_cents: Option<i64>,
    /// O bruto que ainda não pode ser resgatado (carência ou vencimento).
    pub blocked_cents: i64,
    /// Resgates pedidos que ainda não caíram na conta.
    pub in_transit_cents: i64,
    pub in_transit_on: Option<String>,
    /// Há um resgate "A conciliar": o patrimônio desta caixinha está incompleto.
    pub to_reconcile: bool,
    /// `livro`, `conferido` ou `estimado`.
    pub value_kind: &'static str,
    /// Até que dia (exclusive, no CDI) o valor vale; no conferido, a data do extrato.
    pub position_date: String,
    pub last_rate_date: Option<String>,
    pub missing_dates: Vec<String>,
    /// `manual`, `vazia`, `em-dia`, `aguardando` (só falta a taxa do último dia útil), `atrasada`, `lacuna`, `sem-taxa`.
    pub status: &'static str,
    /// Rendimento bruto deste mês (não conta aporte nem resgate).
    pub month_yield_cents: i64,
    /// Quanto rendeu a mais (ou a menos) do que 100% do CDI, no que ainda está aplicado, antes do imposto.
    pub versus_cdi_cents: Option<i64>,
    pub goal_cents: Option<i64>,
    pub goal_date: Option<String>,
    pub goal_art: Option<String>,
    /// % da meta, para baixo; `None` sem meta.
    pub goal_percent: Option<i64>,
    /// Sobre o que o % foi feito: `liquido` ou `principal`.
    pub goal_basis: Option<&'static str>,
    /// Movimentos na conta que nenhum aporte ou resgate explica (o livro menos o contábil dos lotes).
    pub unlinked_cents: i64,
    pub last_check: Option<Snapshot>,
    pub lots: Vec<LotView>,
}

/// O valor de uma conta manual em `at`.
pub fn manual_value(w: &World, account_id: i64, at: &str) -> i64 {
    match w.account(account_id) {
        Ok(a) => manual_value_over(&w.book, a, &w.txs, at),
        Err(_) => 0,
    }
}

/// [`manual_value`] sobre os lançamentos dados (os da conta bastam).
pub fn manual_value_over(book: &Book, account: &Account, txs: &[Transaction], at: &str) -> i64 {
    let id = account.id;
    let Some(snap) = book.last_snapshot(id, at) else {
        return account_balance(account, txs, at);
    };
    let after = |d: &str| d > snap.date.as_str() && d <= at;
    let mut value = snap.value_cents;
    for t in txs {
        if t.status != TxStatus::Pago || !after(&t.date) {
            continue;
        }
        // O resgate sai pelo que caiu na conta (abaixo), não pelas linhas dele no livro.
        let redeemed = book
            .postings
            .get(&t.id)
            .and_then(|p| book.events.get(&p.event_id))
            .is_some_and(|e| e.kind == EventKind::Resgate && e.account_id == id);
        if !redeemed {
            value += effect_on(id, t);
        }
    }
    for e in book.events_of(id) {
        if e.kind == EventKind::Resgate
            && e.state == EventState::Confirmado
            && e.settled_on.as_deref().is_some_and(after)
        {
            value -= e.amount_cents;
        }
    }
    value.max(0)
}

/// O bruto dos lotes em `at`, só com o que já tinha acontecido até lá.
pub fn cdi_gross_at(w: &World, account_id: i64, at: &str) -> i64 {
    w.book
        .lots_of(account_id)
        .filter(|l| born(&w.book, l) <= at)
        .map(|l| {
            let open = w.book.open(l, Some(at)).base_cents;
            grow(open, lot_accrual(&w.market.series, l, at).factor_e8())
        })
        .sum()
}

/// O dia em que o lote entrou na caixinha.
pub fn born<'a>(book: &'a Book, lot: &Lot) -> &'a str {
    book.events
        .get(&lot.event_id)
        .map_or("", |e| e.requested_on.as_str())
}

pub fn value_at(w: &World, p: &Profile, at: &str) -> i64 {
    match p.mode {
        Mode::Manual => manual_value(w, p.account_id, at),
        Mode::Cdi => cdi_gross_at(w, p.account_id, at),
    }
}

/// Rendimento bruto de `[from, to]`: final − inicial − o que entrou + o que saiu. A posição de abertura entra como
/// dinheiro que já existia (nunca é rendimento).
pub fn period_yield(w: &World, p: &Profile, from: &str, to: &str) -> i64 {
    let before = add_days(from, -1);
    let inside = |d: &str| d >= from && d <= to;
    match p.mode {
        Mode::Cdi => {
            // O valor de abertura do período: o de `from`, só com o que já existia na véspera.
            let mut initial = 0;
            let mut entered = 0;
            let mut left = 0;
            for l in w.book.lots_of(p.account_id) {
                let day = born(&w.book, l);
                if day < from {
                    let open = w.book.open(l, Some(&before)).base_cents;
                    initial += grow(open, lot_accrual(&w.market.series, l, from).factor_e8());
                } else if inside(day) {
                    entered += grow(
                        l.base_cents,
                        lot_accrual(&w.market.series, l, day).factor_e8(),
                    );
                }
                left += w
                    .book
                    .taken(l.id, Some(to))
                    .filter(|(e, _)| inside(&e.requested_on))
                    .map(|(_, a)| a.gross_cents)
                    .sum::<i64>();
            }
            cdi_gross_at(w, p.account_id, to) - initial - entered + left
        }
        Mode::Manual => {
            let mut flow = 0;
            for t in &w.txs {
                if t.status == TxStatus::Pago
                    && inside(&t.date)
                    && t.kind == crate::shared::types::TxKind::Transferencia
                {
                    let redeemed = w
                        .book
                        .postings
                        .get(&t.id)
                        .and_then(|x| w.book.events.get(&x.event_id))
                        .is_some_and(|e| {
                            e.kind == EventKind::Resgate && e.account_id == p.account_id
                        });
                    if !redeemed {
                        flow += effect_on(p.account_id, t);
                    }
                }
            }
            for e in w.book.events_of(p.account_id) {
                if e.kind == EventKind::Resgate
                    && e.state == EventState::Confirmado
                    && e.settled_on.as_deref().is_some_and(inside)
                {
                    flow -= e.amount_cents;
                }
            }
            manual_value(w, p.account_id, to) - manual_value(w, p.account_id, &before) - flow
        }
    }
}

fn factor_text(e8: i128) -> String {
    format!("{}.{:08}", e8 / 100_000_000, e8 % 100_000_000)
}

/// Um lote em `at`, com a parte em aberto `open`.
fn lot_view(series: &Series, profile: &Profile, lot: &Lot, open: Open, at: &str) -> LotView {
    let accrual = lot_accrual(series, lot, at);
    let gross = grow(open.base_cents, accrual.factor_e8());
    let days = age(lot, at);
    let tax = match (open.cost_cents, days) {
        (Some(cost), Some(days)) => taxes(gross, cost, days),
        _ => None,
    };
    LotView {
        id: lot.id,
        event_id: lot.event_id,
        acquired_on: lot.acquired_on.clone(),
        yield_start: lot.yield_start.clone(),
        age_days: days,
        cost_cents: open.cost_cents,
        book_cents: open.book_cents,
        gross_cents: gross,
        iof_cents: tax.map(|t| t.iof_cents),
        ir_cents: tax.map(|t| t.ir_cents),
        net_cents: tax.map(|t| t.net_cents),
        cdi_bp: lot
            .terms
            .iter()
            .rev()
            .find(|(d, _)| d.as_str() <= at)
            .or(lot.terms.first())
            .map_or(0, |t| t.1),
        maturity: lot.maturity.clone(),
        grace_until: lot.grace_until.clone(),
        matured: matured(lot, at),
        available: redeemable(profile, lot, at),
        factor: factor_text(accrual.factor_e8()),
        through: accrual.through,
    }
}

/// Os lotes com dinheiro em `at` (para a posição e para as simulações, que passam outras taxas e outra data).
pub fn open_lots(w: &World, series: &Series, profile: &Profile, at: &str) -> Vec<LotView> {
    w.book
        .lots_of(profile.account_id)
        .filter(|l| born(&w.book, l) <= at)
        .filter_map(|l| {
            let open = w.book.open(l, None);
            (open.base_cents > 0).then(|| lot_view(series, profile, l, open, at))
        })
        .collect()
}

/// Soma que só existe se todas as partes existem.
fn all<'a>(lots: &'a [LotView], f: impl Fn(&'a LotView) -> Option<i64>) -> Option<i64> {
    lots.iter().map(f).sum()
}

fn cdi_status(lots: &[LotView], missing: &[String], w: &World) -> &'static str {
    let Some(first) = missing.first() else {
        return if lots.is_empty() { "vazia" } else { "em-dia" };
    };
    match &w.market.last_rate_date {
        None => "sem-taxa",
        Some(last) if last > first => "lacuna",
        Some(_) if missing.len() == 1 && *first == di_day_before(&w.today) => "aguardando",
        Some(_) => "atrasada",
    }
}

/// A situação da caixinha hoje.
pub fn position(w: &World, profile: &Profile) -> Res<Position> {
    let id = profile.account_id;
    let today = w.today.as_str();
    let account = w.account(id)?;
    let plan = w.plan(id);
    let book_cents = w.ledger(id, today);
    let transit: Vec<&Event> = w
        .book
        .events_of(id)
        .filter(|e| e.state == EventState::Transito)
        .collect();
    let month_start = format!("{}-01", &today[..7]);
    let last_check = w.book.last_snapshot(id, today).cloned();
    let mut out = Position {
        name: account.name.clone(),
        bank: account.bank.clone(),
        archived: account.archived,
        saved: w.is_saved(id),
        reserve: in_reserve(account.kind, plan.and_then(|p| p.reserve)),
        principal_cents: Some(book_cents),
        book_cents,
        gross_cents: 0,
        net_cents: None,
        net_reason: None,
        iof_cents: None,
        ir_cents: None,
        available_cents: None,
        blocked_cents: 0,
        in_transit_cents: transit.iter().map(|e| e.amount_cents).sum(),
        in_transit_on: transit.iter().filter_map(|e| e.settled_on.clone()).min(),
        to_reconcile: w.book.to_reconcile(id).is_some(),
        value_kind: "livro",
        position_date: today.to_string(),
        last_rate_date: None,
        missing_dates: Vec::new(),
        status: "manual",
        month_yield_cents: period_yield(w, profile, &month_start, today),
        versus_cdi_cents: None,
        goal_cents: plan.and_then(|p| p.goal_cents),
        goal_date: plan.and_then(|p| p.goal_date.clone()),
        goal_art: plan.and_then(|p| p.goal_art.clone()),
        goal_percent: None,
        goal_basis: None,
        unlinked_cents: 0,
        last_check: last_check.clone(),
        lots: Vec::new(),
        profile: profile.clone(),
    };
    match profile.mode {
        Mode::Manual => {
            out.gross_cents = manual_value(w, id, today);
            if let Some(s) = &last_check {
                out.value_kind = "conferido";
                out.position_date = s.date.clone();
            }
            if last_check.as_ref().is_some_and(|s| s.basis == Basis::Bruto) {
                out.net_reason = Some("saldo-bruto");
            } else {
                out.net_cents = Some(out.gross_cents);
            }
            let free = match profile.liquidity {
                Liquidity::Diaria => true,
                _ => {
                    let grace = profile
                        .grace_days
                        .filter(|_| profile.liquidity == Liquidity::Carencia)
                        .map(|d| add_days(&profile.cut_date, d));
                    [grace, profile.maturity.clone()]
                        .into_iter()
                        .flatten()
                        .any(|d| d.as_str() <= today)
                }
            };
            if free {
                out.available_cents = out.net_cents;
            } else {
                out.available_cents = Some(0);
                out.blocked_cents = out.gross_cents;
            }
        }
        Mode::Cdi => {
            let lots = open_lots(w, &w.market.series, profile, today);
            let provisional: i64 = w
                .book
                .events_of(id)
                .filter(|e| e.state == EventState::Conciliar)
                .map(|e| e.amount_cents)
                .sum();
            out.value_kind = "estimado";
            out.principal_cents = all(&lots, |l| l.cost_cents);
            out.gross_cents =
                (lots.iter().map(|l| l.gross_cents).sum::<i64>() - provisional).max(0);
            out.iof_cents = all(&lots, |l| l.iof_cents);
            out.ir_cents = all(&lots, |l| l.ir_cents);
            if out.to_reconcile {
                out.net_reason = Some("a-conciliar");
                out.available_cents = Some(0);
            } else {
                out.net_cents = all(&lots, |l| l.net_cents);
                out.available_cents = lots
                    .iter()
                    .filter(|l| l.available)
                    .map(|l| l.net_cents)
                    .sum();
                out.net_reason = lots.iter().find(|l| l.net_cents.is_none()).map(|v| {
                    if v.acquired_on.is_none() {
                        "falta-data"
                    } else if v.cost_cents.is_none() {
                        "falta-custo"
                    } else {
                        "mesmo-dia"
                    }
                });
            }
            out.blocked_cents = lots
                .iter()
                .filter(|l| !l.available)
                .map(|l| l.gross_cents)
                .sum();
            let from = w
                .book
                .lots_of(id)
                .filter(|l| lots.iter().any(|v| v.id == l.id) && !matured(l, today))
                .map(|l| l.yield_start.clone())
                .min();
            out.missing_dates = from
                .filter(|f| f.as_str() < today)
                .map_or_else(Vec::new, |f| w.market.series.missing(&f, today));
            // Os vencidos pararam de render: a data deles não atrasa a da posição.
            out.position_date = lots
                .iter()
                .filter(|l| !l.matured && l.yield_start.as_str() < today)
                .map(|l| l.through.clone())
                .min()
                .unwrap_or_else(|| today.to_string());
            out.last_rate_date = w.market.last_rate_date.clone();
            out.status = cdi_status(&lots, &out.missing_dates, w);
            let at_100: i64 = w
                .book
                .lots_of(id)
                .map(|l| {
                    let full = Lot {
                        terms: vec![(l.yield_start.clone(), 10_000)],
                        ..l.clone()
                    };
                    let open = w.book.open(l, None).base_cents;
                    grow(
                        open,
                        lot_accrual(&w.market.series, &full, today).factor_e8(),
                    )
                })
                .sum();
            out.versus_cdi_cents = Some(lots.iter().map(|l| l.gross_cents).sum::<i64>() - at_100);
            let explained: i64 = lots.iter().map(|l| l.book_cents).sum::<i64>()
                + transit
                    .iter()
                    .flat_map(|e| {
                        w.book
                            .allocations
                            .values()
                            .flatten()
                            .filter(move |(x, _)| *x == e.id)
                    })
                    .map(|(_, a)| a.book_cents)
                    .sum::<i64>()
                - provisional;
            out.unlinked_cents = book_cents - explained;
            out.lots = lots;
        }
    }
    if let Some(goal) = out.goal_cents.filter(|g| *g > 0) {
        let (base, basis) = match (out.net_cents, out.principal_cents) {
            (Some(n), _) => (n, "liquido"),
            (None, Some(p)) => (p, "principal"),
            (None, None) => (out.book_cents, "principal"),
        };
        out.goal_percent = Some(base.max(0).saturating_mul(100) / goal);
        out.goal_basis = Some(basis);
    }
    Ok(out)
}

/// Todas as caixinhas não encerradas, na ordem das contas.
pub fn positions(w: &World) -> Res<Vec<Position>> {
    w.book
        .profiles
        .iter()
        .filter(|p| p.state == ProfileState::Ativa)
        .map(|p| position(w, p))
        .collect()
}

/// Bruto ou líquido em `at`, para conferir com o extrato: `(valor, data da última taxa usada, incompleto)`.
pub fn expected_at(
    w: &World,
    p: &Profile,
    basis: Basis,
    at: &str,
) -> (Option<i64>, Option<String>, bool) {
    if p.mode == Mode::Manual {
        return (Some(manual_value(w, p.account_id, at)), None, false);
    }
    let mut total = Some(0i64);
    let mut last: Option<String> = None;
    let mut partial = false;
    for l in w
        .book
        .lots_of(p.account_id)
        .filter(|l| born(&w.book, l) <= at)
    {
        let open = w.book.open(l, Some(at));
        if open.base_cents == 0 {
            continue;
        }
        let v = lot_view(&w.market.series, p, l, open, at);
        let accrual = lot_accrual(&w.market.series, l, at);
        partial |= accrual.partial;
        last = last.max(accrual.last_rate);
        let part = match basis {
            Basis::Bruto => Some(v.gross_cents),
            Basis::Liquido => v.net_cents,
        };
        total = total.zip(part).map(|(a, b)| a + b);
    }
    (total, last, partial)
}
