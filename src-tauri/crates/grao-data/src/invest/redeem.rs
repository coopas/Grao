//! Resgates: simular (sem gravar), registrar, liquidar um que estava a caminho e conciliar um de que só se sabia o
//! crédito.
//!
//! No livro, um resgate é a transferência do que a conta tinha contabilizado (`book_cents`) mais uma receita do ganho
//! líquido na conta de destino; numa perda, a transferência do que caiu e a perda na própria caixinha (fora dos
//! gastos, como toda conta guardada). Linha de valor zero nunca é gravada.

use super::link::{spread, valid_cents, valid_date, valid_text};
use super::moves::{
    active, br_date, drop_postings, ledger_row, moved, request_text, valid_request, Moved,
};
use super::position::{lot_accrual, manual_value, open_lots, LotView, World};
use super::refuse;
use super::store::{
    bump, insert_event, insert_posting, replay, EventKind, EventState, Mode, NewEvent, Profile,
    Role, Source,
};
use crate::core::di::{add_di_days, grow, Series};
use crate::core::tax::{next_change, taxes};
use crate::db::connection::Db;
use crate::repo::categories::categories_for_validation;
use crate::repo::goals::{brl, yield_category};
use crate::repo::transactions::create_transaction;
use crate::repo::{AppError, Res};
use crate::shared::dates::{add_days, is_tx_date};
use crate::shared::types::{CategoryKind, TxKind};
use rusqlite::params;
use serde::{Deserialize, Serialize};

/// Até quantos dias à frente se simula.
const AHEAD_MAX: i64 = 366 * 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Want {
    /// Tudo o que pode ser resgatado.
    Total,
    /// Um valor bruto.
    Bruto,
    /// O que deve cair na conta.
    Liquido,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SimulateInput {
    pub account_id: i64,
    /// Ausente: hoje. No futuro, repete a última taxa conhecida (hipótese).
    #[serde(default)]
    pub date: Option<String>,
    pub want: Want,
    #[serde(default)]
    pub amount_cents: Option<i64>,
    /// A ordem dos lotes; ausente: os mais antigos primeiro.
    #[serde(default)]
    pub lot_order: Option<Vec<i64>>,
}

/// Quanto sai de um lote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LotOut {
    pub lot_id: i64,
    pub acquired_on: Option<String>,
    pub age_days: Option<i64>,
    pub cost_cents: Option<i64>,
    #[serde(skip)]
    pub base_cents: i64,
    pub book_cents: i64,
    pub gross_cents: i64,
    pub iof_cents: Option<i64>,
    pub ir_cents: Option<i64>,
    pub net_cents: Option<i64>,
    /// Sai o lote inteiro.
    pub whole: bool,
}

/// O mesmo resgate depois da próxima queda de imposto.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Later {
    pub date: String,
    pub net_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Simulation {
    pub account_id: i64,
    pub date: String,
    pub want: Want,
    pub lots: Vec<LotOut>,
    pub gross_cents: i64,
    pub cost_cents: Option<i64>,
    pub book_cents: i64,
    pub gain_cents: Option<i64>,
    pub iof_cents: Option<i64>,
    pub ir_cents: Option<i64>,
    pub net_cents: Option<i64>,
    /// Quando o dinheiro cai na conta.
    pub credit_on: String,
    pub remaining_gross_cents: i64,
    pub remaining_principal_cents: Option<i64>,
    /// Falta algum dado para o líquido: a simulação está incompleta, pelos motivos em `gaps`.
    pub complete: bool,
    pub gaps: Vec<&'static str>,
    /// `mais-antigos` (hipótese) ou `escolhida`.
    pub order: &'static str,
    /// Usou a última taxa conhecida para dias que ainda não têm taxa.
    pub assumed_rate: bool,
    pub last_rate_date: Option<String>,
    pub later: Option<Later>,
    pub tax_rule: String,
    pub position_version: i64,
}

/// A parte de um lote que sai por `gross` centavos. Tirar menos do que tudo sempre deixa algum resto no lote.
fn part(l: &LotView, base: i64, gross: i64, at_age: Option<i64>) -> LotOut {
    let whole = gross >= l.gross_cents;
    let share = |v: i64| -> i64 {
        if whole || l.gross_cents == 0 {
            v
        } else {
            let n = i128::from(v) * i128::from(gross);
            let d = i128::from(l.gross_cents);
            i64::try_from((n + d / 2) / d).unwrap_or(v).min(v)
        }
    };
    let base_out = if whole {
        base
    } else {
        share(base).min(base - 1).max(0)
    };
    let cost = l.cost_cents.map(share);
    let tax = match (cost, at_age) {
        (Some(c), Some(age)) => taxes(gross, c, age),
        _ => None,
    };
    LotOut {
        lot_id: l.id,
        acquired_on: l.acquired_on.clone(),
        age_days: at_age,
        cost_cents: cost,
        base_cents: base_out,
        book_cents: share(l.book_cents),
        gross_cents: gross,
        iof_cents: tax.map(|t| t.iof_cents),
        ir_cents: tax.map(|t| t.ir_cents),
        net_cents: tax.map(|t| t.net_cents),
        whole,
    }
}

/// O menor bruto do lote que dá pelo menos `net` líquidos. O líquido cresce com o bruto, a menos do arredondamento de
/// 1 centavo dos impostos: os vizinhos de baixo são conferidos.
fn smallest_gross(l: &LotView, base: i64, net: i64) -> LotOut {
    let reach = |g: i64| part(l, base, g, l.age_days).net_cents.unwrap_or(0) >= net;
    let (mut lo, mut hi) = (net.max(1), l.gross_cents);
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if reach(mid) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    for g in (hi - 5).max(1)..hi {
        if reach(g) {
            hi = g;
            break;
        }
    }
    part(l, base, hi, l.age_days)
}

fn ordered(mut lots: Vec<LotView>, order: Option<&Vec<i64>>) -> Res<Vec<LotView>> {
    if let Some(order) = order {
        let mut out = Vec::new();
        for id in order {
            let k = lots.iter().position(|l| l.id == *id).ok_or_else(|| {
                refuse(
                    "lotes",
                    "Uma das aplicações escolhidas não pode ser resgatada nesta data.",
                )
            })?;
            out.push(lots.remove(k));
        }
        return Ok(out);
    }
    Ok(lots)
}

fn too_much(max: i64, what: &str) -> AppError {
    if max <= 0 {
        return refuse(
            "indisponivel",
            "Não há nada disponível para resgate nesta data.",
        );
    }
    refuse(
        "acima",
        format!(
            "O máximo que dá para resgatar nesta data é {} ({what}).",
            brl(max)
        ),
    )
}

/// Simula sobre um mundo já lido.
pub fn simulate_in(w: &World, i: &SimulateInput) -> Res<Simulation> {
    let p = w.book.profile(i.account_id)?;
    let date = i.date.clone().unwrap_or_else(|| w.today.clone());
    if !is_tx_date(&date) || date > add_days(&w.today, AHEAD_MAX) {
        return Err(refuse(
            "data",
            "Confira a data do resgate: até cinco anos à frente.",
        ));
    }
    let amount = match i.want {
        Want::Total => 0,
        _ => {
            let a = i.amount_cents.unwrap_or(0);
            valid_cents(a, "do resgate")?;
            a
        }
    };
    if i.want != Want::Total && !p.partial {
        return Err(refuse(
            "sem-parcial",
            "Esta aplicação não aceita resgate parcial: só o total.",
        ));
    }
    if w.book.to_reconcile(i.account_id).is_some() {
        return Err(refuse("a-conciliar", "Há um resgate a conciliar nesta caixinha. Informe de onde ele saiu antes de resgatar de novo."));
    }
    let credit_on = add_di_days(&date, p.settle_days);
    if p.mode == Mode::Manual {
        return manual_simulation(w, p, i, date, amount, credit_on);
    }
    let (series, assumed) = series_until(w, &date);
    let all = open_lots(w, &series, p, &date);
    let total_gross: i64 = all.iter().map(|l| l.gross_cents).sum();
    let total_cost: Option<i64> = all.iter().map(|l| l.cost_cents).sum();
    let base_of = |id: i64| {
        w.book
            .lots
            .iter()
            .find(|l| l.id == id)
            .map_or(0, |l| w.book.open(l, None).base_cents)
    };
    let eligible = ordered(
        all.into_iter()
            .filter(|l| l.available && l.gross_cents > 0)
            .collect(),
        i.lot_order.as_ref(),
    )?;
    let max: i64 = eligible.iter().map(|l| l.gross_cents).sum();
    let mut outs: Vec<LotOut> = Vec::new();
    match i.want {
        Want::Total => {
            if eligible.is_empty() {
                return Err(too_much(0, ""));
            }
            for l in &eligible {
                outs.push(part(l, base_of(l.id), l.gross_cents, l.age_days));
            }
        }
        Want::Bruto => {
            if amount > max {
                return Err(too_much(max, "bruto"));
            }
            let mut left = amount;
            for l in &eligible {
                if left == 0 {
                    break;
                }
                let g = left.min(l.gross_cents);
                outs.push(part(l, base_of(l.id), g, l.age_days));
                left -= g;
            }
        }
        Want::Liquido => {
            let mut left = amount;
            for l in &eligible {
                if left <= 0 {
                    break;
                }
                let Some(net) = l.net_cents else {
                    return Err(refuse("liquido-indisponivel", "Falta a data ou o valor de uma aplicação para estimar o imposto. Simule pelo valor bruto e use o líquido do comprovante."));
                };
                let out = if net <= left {
                    part(l, base_of(l.id), l.gross_cents, l.age_days)
                } else {
                    smallest_gross(l, base_of(l.id), left)
                };
                left -= out.net_cents.unwrap_or(0);
                outs.push(out);
            }
            if left > 0 {
                return Err(too_much(amount - left, "líquido"));
            }
        }
    }
    let sum = |f: fn(&LotOut) -> Option<i64>| -> Option<i64> { outs.iter().map(f).sum() };
    let gross: i64 = outs.iter().map(|l| l.gross_cents).sum();
    let cost = sum(|l| l.cost_cents);
    let net = sum(|l| l.net_cents);
    let mut gaps: Vec<&'static str> = Vec::new();
    for l in &outs {
        let gap = if l.net_cents.is_some() {
            continue;
        } else if l.acquired_on.is_none() {
            "falta-data"
        } else if l.cost_cents.is_none() {
            "falta-custo"
        } else {
            "mesmo-dia"
        };
        if !gaps.contains(&gap) {
            gaps.push(gap);
        }
    }
    let used = |l: &&super::store::Lot| outs.iter().any(|o| o.lot_id == l.id);
    if w.book
        .lots_of(i.account_id)
        .filter(used)
        .any(|l| lot_accrual(&series, l, &date).partial)
    {
        gaps.push("falta-taxa");
    }
    Ok(Simulation {
        account_id: i.account_id,
        want: i.want,
        gross_cents: gross,
        cost_cents: cost,
        book_cents: outs.iter().map(|l| l.book_cents).sum(),
        gain_cents: cost.map(|c| gross - c),
        iof_cents: sum(|l| l.iof_cents),
        ir_cents: sum(|l| l.ir_cents),
        net_cents: net,
        credit_on,
        remaining_gross_cents: total_gross - gross,
        remaining_principal_cents: total_cost.zip(cost).map(|(t, c)| t - c),
        complete: gaps.is_empty(),
        gaps,
        order: if i.lot_order.is_some() {
            "escolhida"
        } else {
            "mais-antigos"
        },
        assumed_rate: assumed,
        last_rate_date: w.market.last_rate_date.clone(),
        later: later(w, &outs, &date),
        tax_rule: p.tax_rule.clone(),
        position_version: p.version,
        lots: outs,
        date,
    })
}

/// As taxas até `date`: depois da última publicada, repete-a (só numa data futura; é a hipótese da simulação).
fn series_until(w: &World, date: &str) -> (Series, bool) {
    if date <= w.today.as_str() {
        return (w.market.series.clone(), false);
    }
    match w.market.last_daily {
        Some(daily) => (w.market.series.clone().until(date).assuming(daily), true),
        None => (w.market.series.clone().until(date), false),
    }
}

/// O mesmo resgate no dia da próxima queda de imposto entre os lotes.
fn later(w: &World, outs: &[LotOut], date: &str) -> Option<Later> {
    let when = outs
        .iter()
        .filter_map(|l| {
            let day = next_change(l.age_days?)?;
            Some(add_days(l.acquired_on.as_deref()?, day))
        })
        .min()?;
    if when.as_str() <= date {
        return None;
    }
    let daily = w.market.last_daily?;
    let series = w.market.series.clone().until(&when).assuming(daily);
    let mut net = 0;
    for o in outs {
        let lot = w.book.lots.iter().find(|l| l.id == o.lot_id)?;
        let gross = grow(o.base_cents, lot_accrual(&series, lot, &when).factor_e8());
        net += taxes(gross, o.cost_cents?, super::position::age(lot, &when)?)?.net_cents;
    }
    Some(Later {
        date: when,
        net_cents: net,
    })
}

fn manual_simulation(
    w: &World,
    p: &Profile,
    i: &SimulateInput,
    date: String,
    amount: i64,
    credit_on: String,
) -> Res<Simulation> {
    let at = date.as_str().min(w.today.as_str());
    let value = manual_value(w, p.account_id, at);
    let out = if i.want == Want::Total { value } else { amount };
    if out > value || out == 0 {
        return Err(too_much(value, "o saldo da caixinha"));
    }
    let ledger = w.ledger(p.account_id, at).max(0);
    // Do que sai, a parte que já estava no livro, em proporção; o resto é rendimento ainda não lançado.
    let book = if out == value {
        ledger
    } else {
        i64::try_from(
            (i128::from(ledger) * i128::from(out) + i128::from(value) / 2) / i128::from(value),
        )
        .unwrap_or(0)
    };
    Ok(Simulation {
        account_id: p.account_id,
        date,
        want: i.want,
        lots: Vec::new(),
        gross_cents: out,
        cost_cents: None,
        book_cents: book,
        gain_cents: None,
        iof_cents: None,
        ir_cents: None,
        net_cents: Some(out),
        credit_on,
        remaining_gross_cents: value - out,
        remaining_principal_cents: Some(ledger - book),
        complete: true,
        gaps: Vec::new(),
        order: "mais-antigos",
        assumed_rate: false,
        last_rate_date: None,
        later: None,
        tax_rule: p.tax_rule.clone(),
        position_version: p.version,
    })
}

pub fn simulate(db: &Db, i: &SimulateInput, today: &str) -> Res<Simulation> {
    simulate_in(&World::load(db, today)?, i)
}

/// O que o comprovante diz. Só o líquido é obrigatório; o que faltar vem da estimativa.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Effective {
    pub net_cents: i64,
    #[serde(default)]
    pub gross_cents: Option<i64>,
    #[serde(default)]
    pub iof_cents: Option<i64>,
    #[serde(default)]
    pub ir_cents: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RedeemInput {
    pub account_id: i64,
    /// Onde o dinheiro cai.
    pub dest_account_id: i64,
    /// Quando o resgate foi pedido (hoje ou antes).
    pub date: String,
    pub want: Want,
    #[serde(default)]
    pub amount_cents: Option<i64>,
    #[serde(default)]
    pub lot_order: Option<Vec<i64>>,
    /// Quando o dinheiro caiu; ausente: ainda está a caminho.
    #[serde(default)]
    pub settled_on: Option<String>,
    #[serde(default)]
    pub effective: Option<Effective>,
    /// Só se sabe quanto caiu (`amountCents`): entra na conta agora e fica "A conciliar".
    #[serde(default)]
    pub only_credit: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing)]
    pub expected_version: Option<i64>,
}

/// Os valores finais de um resgate.
struct Final {
    lots: Vec<LotOut>,
    net: i64,
    book: i64,
    source: Source,
}

/// Junta a estimativa com o comprovante. As diferenças ficam no bruto (a taxa do banco) quando só o líquido é dado, e
/// são repartidas pelos lotes em proporção.
fn finalize(sim: &Simulation, e: Option<&Effective>) -> Res<Final> {
    let Some(e) = e else {
        let net = sim.net_cents.ok_or_else(|| {
            refuse("liquido-indisponivel", "Falta a data ou o valor de uma aplicação para estimar o imposto. Informe o líquido do comprovante.")
        })?;
        return Ok(Final {
            lots: sim.lots.clone(),
            net,
            book: sim.book_cents,
            source: Source::Estimado,
        });
    };
    let ok = |c: Option<i64>| c.is_none_or(|c| (0..=crate::shared::money::MAX_CENTS).contains(&c));
    if !ok(Some(e.net_cents)) || !ok(e.gross_cents) || !ok(e.iof_cents) || !ok(e.ir_cents) {
        return Err(refuse("valor", "Confira os valores do comprovante."));
    }
    let unmatched = || {
        refuse("comprovante", "Os valores do comprovante não fecham: o bruto menos o IOF e o IR precisa dar o líquido.")
    };
    let (gross, iof, ir) = match e.gross_cents {
        Some(gross) => {
            let kept = gross - e.net_cents;
            if kept < 0 {
                return Err(unmatched());
            }
            let (iof, ir) = match (e.iof_cents, e.ir_cents) {
                (Some(a), Some(b)) => (Some(a), Some(b)),
                (Some(a), None) => (Some(a), Some(kept - a)),
                (None, Some(b)) => (Some(kept - b), Some(b)),
                // Só se sabe o total retido: o IOF estimado e o resto de IR. Sem estimativa, a divisão fica sem dado.
                (None, None) => match sim.iof_cents {
                    Some(a) => (Some(a.min(kept)), Some(kept - a.min(kept))),
                    None => (None, None),
                },
            };
            if iof.is_some_and(|v| v < 0)
                || ir.is_some_and(|v| v < 0)
                || iof.zip(ir).is_some_and(|(a, b)| a + b != kept)
            {
                return Err(unmatched());
            }
            (gross, iof, ir)
        }
        None => {
            let iof = e.iof_cents.or(sim.iof_cents);
            let ir = e.ir_cents.or(sim.ir_cents);
            let gross = match iof.zip(ir) {
                Some((a, b)) => e.net_cents + a + b,
                None => sim.gross_cents.max(e.net_cents),
            };
            (gross, iof, ir)
        }
    };
    let mut lots = sim.lots.clone();
    let weights: Vec<i64> = lots.iter().map(|l| l.gross_cents).collect();
    let g = spread(gross, &weights);
    let a = iof.map(|t| {
        spread(
            t,
            &lots
                .iter()
                .map(|l| l.iof_cents.unwrap_or(l.gross_cents))
                .collect::<Vec<_>>(),
        )
    });
    let b = ir.map(|t| {
        spread(
            t,
            &lots
                .iter()
                .map(|l| l.ir_cents.unwrap_or(l.gross_cents))
                .collect::<Vec<_>>(),
        )
    });
    for (k, l) in lots.iter_mut().enumerate() {
        l.gross_cents = g[k];
        l.iof_cents = a.as_ref().map(|v| v[k]);
        l.ir_cents = b.as_ref().map(|v| v[k]);
    }
    Ok(Final {
        lots,
        net: e.net_cents,
        book: sim.book_cents,
        source: Source::Extrato,
    })
}

fn write_allocations(db: &Db, event: i64, f: &Final) -> Res<()> {
    db.run(
        "DELETE FROM redemption_allocations WHERE event_id = ?",
        [event],
    )?;
    for l in &f.lots {
        db.run(
            "INSERT INTO redemption_allocations (event_id, lot_id, cost_cents, base_cents, book_cents, gross_cents, iof_cents, ir_cents, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![event, l.lot_id, l.cost_cents, l.base_cents, l.book_cents, l.gross_cents, l.iof_cents, l.ir_cents, f.source],
        )?;
    }
    Ok(())
}

/// A categoria de uma perda: "Outros" de despesa, ou a primeira ativa.
fn loss_category(db: &Db) -> Res<Option<i64>> {
    let cats = categories_for_validation(db)?;
    let mut active = cats
        .iter()
        .filter(|c| c.kind == CategoryKind::Despesa && !c.archived);
    Ok(active
        .clone()
        .find(|c| c.art_key.as_deref() == Some("categorias/outros-despesa"))
        .or(active.next())
        .map(|c| c.id))
}

/// As linhas do livro de um resgate que caiu.
#[allow(clippy::too_many_arguments)]
fn post(
    db: &Db,
    w: &World,
    event: i64,
    account: i64,
    dest: i64,
    date: &str,
    book: i64,
    net: i64,
    note: &str,
) -> Res<()> {
    let name = &w.account(account)?.name;
    let no_category = || {
        refuse(
            "categoria",
            "Crie ou reative uma categoria de receita chamada Rendimentos para registrar o ganho.",
        )
    };
    let back = book.min(net);
    if back > 0 {
        let row = ledger_row(
            TxKind::Transferencia,
            date,
            back,
            account,
            Some(dest),
            None,
            format!("Resgate: {name}"),
            note,
        );
        insert_posting(
            db,
            create_transaction(db, &row)?.id,
            event,
            Role::Custo,
            false,
        )?;
    }
    if net > book {
        let category = yield_category(db)?.ok_or_else(no_category)?;
        let row = ledger_row(
            TxKind::Receita,
            date,
            net - book,
            dest,
            None,
            Some(category),
            format!("Rendimento do resgate: {name}"),
            note,
        );
        insert_posting(
            db,
            create_transaction(db, &row)?.id,
            event,
            Role::Rendimento,
            false,
        )?;
    }
    if book > net {
        let category = loss_category(db)?.ok_or_else(no_category)?;
        let row = ledger_row(
            TxKind::Despesa,
            date,
            book - net,
            account,
            None,
            Some(category),
            format!("Perda no resgate: {name}"),
            note,
        );
        insert_posting(
            db,
            create_transaction(db, &row)?.id,
            event,
            Role::Perda,
            false,
        )?;
    }
    Ok(())
}

fn check_dest(w: &World, account: i64, dest: i64) -> Res<()> {
    if dest == account || w.account(dest)?.archived {
        return Err(refuse(
            "destino",
            "Escolha uma conta ativa para receber o dinheiro.",
        ));
    }
    if w.book.profile(dest).is_ok_and(|d| d.mode == Mode::Cdi) {
        return Err(refuse("destino", "O destino é um CDB ou RDB: resgate para a conta corrente e registre a aplicação nova como um aporte."));
    }
    Ok(())
}

/// Registra um resgate: já na conta, a caminho ou só com o crédito conhecido.
pub fn redeem(db: &Db, i: &RedeemInput, today: &str) -> Res<Moved> {
    valid_request(i.request_id.as_deref())?;
    let data = request_text(i)?;
    db.transaction(|| {
        if let Some(event) = replay(db, i.request_id.as_deref(), &data)? {
            return moved(db, event, today, true);
        }
        let w = World::load(db, today)?;
        let p = active(&w, i.account_id)?;
        check_dest(&w, i.account_id, i.dest_account_id)?;
        valid_date(&i.date, today, "do resgate")?;
        if p.mode == Mode::Cdi && i.date < p.cut_date {
            return Err(refuse("data", format!("Esta caixinha é acompanhada desde {}: o resgate precisa ser dessa data em diante.", br_date(&p.cut_date))));
        }
        if let Some(s) = &i.settled_on {
            valid_date(s, today, "em que o dinheiro caiu")?;
            if *s < i.date {
                return Err(refuse("data", "O dinheiro não pode cair antes do pedido do resgate."));
            }
        }
        let note = valid_text(&i.note, 500, "Observação")?;
        bump(db, i.account_id, i.expected_version)?;
        let request = i.request_id.as_deref().map(|r| (r, data.as_str()));
        if i.only_credit {
            let cents = i.amount_cents.unwrap_or(0);
            valid_cents(cents, "que caiu na conta")?;
            let settled = i.settled_on.as_deref().ok_or_else(|| refuse("data", "Informe quando o dinheiro caiu."))?;
            if p.mode == Mode::Manual {
                return Err(refuse("modo", "No modo manual não há aplicações a conciliar: registre o resgate normalmente."));
            }
            if w.book.to_reconcile(i.account_id).is_some() {
                return Err(refuse("a-conciliar", "Já há um resgate a conciliar nesta caixinha. Resolva-o antes."));
            }
            let event = insert_event(
                db,
                &NewEvent {
                    account_id: i.account_id,
                    kind: EventKind::Resgate,
                    state: EventState::Conciliar,
                    requested_on: &i.date,
                    settled_on: Some(settled),
                    amount_cents: cents,
                    counter_account_id: Some(i.dest_account_id),
                    forecast_net_cents: None,
                    request,
                    note: &note,
                },
            )?;
            let row = ledger_row(TxKind::Transferencia, settled, cents, i.account_id, Some(i.dest_account_id), None, format!("Resgate a conciliar: {}", w.account(i.account_id)?.name), &note);
            insert_posting(db, create_transaction(db, &row)?.id, event, Role::Provisorio, false)?;
            return moved(db, event, today, false);
        }
        let sim = simulate_in(
            &w,
            &SimulateInput {
                account_id: i.account_id,
                date: Some(i.date.clone()),
                want: i.want,
                amount_cents: i.amount_cents,
                lot_order: i.lot_order.clone(),
            },
        )?;
        let f = finalize(&sim, i.effective.as_ref())?;
        let settled = i.settled_on.is_some();
        if p.mode == Mode::Manual && !settled {
            return Err(refuse("data", "No modo manual, registre o resgate quando o dinheiro cair na conta."));
        }
        let event = insert_event(
            db,
            &NewEvent {
                account_id: i.account_id,
                kind: EventKind::Resgate,
                state: if settled { EventState::Confirmado } else { EventState::Transito },
                requested_on: &i.date,
                settled_on: Some(i.settled_on.as_deref().unwrap_or(&sim.credit_on)),
                amount_cents: f.net,
                counter_account_id: Some(i.dest_account_id),
                forecast_net_cents: sim.net_cents,
                request,
                note: &note,
            },
        )?;
        write_allocations(db, event, &f)?;
        if let Some(date) = &i.settled_on {
            post(db, &w, event, i.account_id, i.dest_account_id, date, f.book, f.net, &note)?;
        }
        moved(db, event, today, false)
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettleInput {
    pub event_id: i64,
    pub settled_on: String,
    #[serde(default)]
    pub effective: Option<Effective>,
}

/// A estimativa já gravada de um resgate, no formato da simulação.
fn stored(w: &World, event: i64) -> Simulation {
    let e = &w.book.events[&event];
    let view = super::moves::event_view(&w.book, e);
    Simulation {
        account_id: e.account_id,
        date: e.requested_on.clone(),
        want: Want::Total,
        gross_cents: view.gross_cents.unwrap_or(0),
        cost_cents: view.cost_cents,
        book_cents: view.allocations.iter().map(|a| a.book_cents).sum(),
        gain_cents: None,
        iof_cents: view.iof_cents,
        ir_cents: view.ir_cents,
        net_cents: Some(e.amount_cents),
        credit_on: e.settled_on.clone().unwrap_or_default(),
        remaining_gross_cents: 0,
        remaining_principal_cents: None,
        complete: true,
        gaps: Vec::new(),
        order: "escolhida",
        assumed_rate: false,
        last_rate_date: None,
        later: None,
        tax_rule: String::new(),
        position_version: 0,
        lots: view
            .allocations
            .iter()
            .map(|a| LotOut {
                lot_id: a.lot_id,
                acquired_on: None,
                age_days: None,
                cost_cents: a.cost_cents,
                base_cents: a.base_cents,
                book_cents: a.book_cents,
                gross_cents: a.gross_cents,
                iof_cents: a.iof_cents,
                ir_cents: a.ir_cents,
                net_cents: None,
                whole: false,
            })
            .collect(),
    }
}

/// O dinheiro de um resgate a caminho caiu: só agora entra na conta (e no livre). Com o comprovante, vale ele.
pub fn settle(db: &Db, i: &SettleInput, today: &str) -> Res<Moved> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        let e = w
            .book
            .events
            .get(&i.event_id)
            .ok_or(AppError::NotFound("Movimento"))?;
        if e.state == EventState::Confirmado {
            return moved(db, e.id, today, true);
        }
        if e.state != EventState::Transito {
            return Err(refuse("estado", "Este resgate não está a caminho."));
        }
        valid_date(&i.settled_on, today, "em que o dinheiro caiu")?;
        if i.settled_on < e.requested_on {
            return Err(refuse("data", "O dinheiro não pode cair antes do pedido do resgate."));
        }
        let f = finalize(&stored(&w, e.id), i.effective.as_ref())?;
        if i.effective.is_some() {
            write_allocations(db, e.id, &f)?;
        }
        bump(db, e.account_id, None)?;
        let dest = e.counter_account_id.ok_or(AppError::NotFound("Conta"))?;
        post(db, &w, e.id, e.account_id, dest, &i.settled_on, f.book, f.net, &e.note)?;
        db.run(
            "UPDATE investment_events SET state = 'confirmado', settled_on = ?, amount_cents = ? WHERE id = ?",
            params![i.settled_on, f.net, e.id],
        )?;
        moved(db, e.id, today, false)
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReconcileInput {
    pub event_id: i64,
    /// O resgate foi do total disponível.
    #[serde(default)]
    pub total: bool,
    #[serde(default)]
    pub gross_cents: Option<i64>,
    #[serde(default)]
    pub iof_cents: Option<i64>,
    #[serde(default)]
    pub ir_cents: Option<i64>,
    #[serde(default)]
    pub lot_order: Option<Vec<i64>>,
    #[serde(default)]
    pub reason: String,
}

/// Descobriu-se de onde saiu um resgate "A conciliar": a transferência provisória dá lugar às linhas certas, com o
/// mesmo dinheiro na conta.
pub fn reconcile(db: &Db, i: &ReconcileInput, today: &str) -> Res<Moved> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        let e = w
            .book
            .events
            .get(&i.event_id)
            .ok_or(AppError::NotFound("Movimento"))?
            .clone();
        if e.state != EventState::Conciliar {
            return Err(refuse("estado", "Este resgate já está conciliado."));
        }
        let reason = valid_text(&i.reason, 500, "Motivo")?;
        // Sem a linha provisória, a conta volta a ser a de antes do resgate.
        drop_postings(db, &w.book, e.id)?;
        db.run("UPDATE investment_events SET state = 'revertido' WHERE id = ?", [e.id])?;
        let before = World::load(db, today)?;
        let (want, amount) = match (i.total, i.gross_cents) {
            (true, _) => (Want::Total, None),
            (false, Some(g)) => (Want::Bruto, Some(g)),
            (false, None) => (Want::Liquido, Some(e.amount_cents)),
        };
        let sim = simulate_in(
            &before,
            &SimulateInput {
                account_id: e.account_id,
                date: Some(e.requested_on.clone()),
                want,
                amount_cents: amount,
                lot_order: i.lot_order.clone(),
            },
        )?;
        let f = finalize(
            &sim,
            Some(&Effective {
                net_cents: e.amount_cents,
                gross_cents: i.gross_cents,
                iof_cents: i.iof_cents,
                ir_cents: i.ir_cents,
            }),
        )?;
        write_allocations(db, e.id, &f)?;
        let dest = e.counter_account_id.ok_or(AppError::NotFound("Conta"))?;
        let settled = e.settled_on.clone().unwrap_or_else(|| e.requested_on.clone());
        post(db, &before, e.id, e.account_id, dest, &settled, f.book, f.net, &e.note)?;
        bump(db, e.account_id, None)?;
        db.run(
            "UPDATE investment_events SET state = 'confirmado', forecast_net_cents = ?, reason = ? WHERE id = ?",
            params![sim.net_cents, reason, e.id],
        )?;
        moved(db, e.id, today, false)
    })
}
