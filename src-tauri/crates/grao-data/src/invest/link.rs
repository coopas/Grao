//! Vincular uma conta a uma caixinha (ou criar uma nova), editar, trocar entre manual e CDI e desvincular.
//!
//! O dinheiro que já estava guardado nunca vira receita: numa conta que já existe ele está no livro; numa nova, é o
//! saldo inicial. Quando o livro tem mais do que o custo (rendimentos antigos já lançados), a diferença fica no valor
//! contábil dos lotes (`book_cents`), em proporção ao custo, e é descontada do rendimento no resgate.

use super::position::{expected_at, position, Position, World};
use super::refuse;
use super::store::{
    bump, find_profile, get_profile, insert_event, insert_lot, Basis, Book, EventKind, EventState,
    Liquidity, Mode, NewEvent, NewLot, Product, Profile, ProfileState,
};
use crate::core::di::di_day_on_or_after;
use crate::core::tax::TAX_RULE;
use crate::db::connection::Db;
use crate::repo::accounts::{create_account, AccountInput};
use crate::repo::goals::{brl, set_plan, PlanPatch};
use crate::repo::{AppError, Res};
use crate::shared::dates::{add_days, is_tx_date};
use crate::shared::money::MAX_CENTS;
use crate::shared::text::js_trim;
use crate::shared::types::AccountType;
use rusqlite::params;
use serde::{Deserialize, Serialize};

/// O maior percentual do CDI aceito: 500%.
pub const CDI_BP_MAX: i64 = 50_000;

fn yes() -> bool {
    true
}

/// O contrato da caixinha.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileInput {
    pub product: Product,
    #[serde(default)]
    pub institution: String,
    #[serde(default)]
    pub objective: String,
    pub liquidity: Liquidity,
    #[serde(default)]
    pub settle_days: i64,
    #[serde(default = "yes")]
    pub partial: bool,
    #[serde(default)]
    pub cdi_bp: Option<i64>,
    #[serde(default)]
    pub grace_days: Option<i64>,
    #[serde(default)]
    pub maturity: Option<String>,
}

/// Uma aplicação que já existia.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpeningLot {
    pub acquired_on: String,
    #[serde(default)]
    pub yield_start: Option<String>,
    pub cost_cents: i64,
    #[serde(default)]
    pub cdi_bp: Option<i64>,
    #[serde(default)]
    pub maturity: Option<String>,
    #[serde(default)]
    pub grace_until: Option<String>,
}

/// O saldo que o extrato mostra numa data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Verified {
    pub date: String,
    pub basis: Basis,
    pub value_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkInput {
    /// A conta que já existe; ausente: cria uma (tipo investimento) com `name`.
    #[serde(default)]
    pub account_id: Option<i64>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub bank: Option<String>,
    pub profile: ProfileInput,
    #[serde(default)]
    pub goal_cents: Option<i64>,
    #[serde(default)]
    pub goal_date: Option<String>,
    #[serde(default)]
    pub reserve: Option<bool>,
    /// Fora do dinheiro livre (e do saldo total). No CDI é sempre assim.
    #[serde(default = "yes")]
    pub saved: bool,
    #[serde(default)]
    pub lots: Vec<OpeningLot>,
    #[serde(default)]
    pub verified: Option<Verified>,
}

/// O antes e o depois de um vínculo, sem gravar nada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    /// O saldo da conta no livro, antes e depois (numa conta que já existe, sempre igual).
    pub book_before_cents: i64,
    pub book_after_cents: i64,
    /// O dinheiro das contas do dia a dia, antes e depois.
    pub everyday_before_cents: i64,
    pub everyday_after_cents: i64,
    /// Rendimento que já estava no livro e não será contado de novo.
    pub recognized_cents: i64,
    pub position: Position,
}

pub(crate) fn valid_date(d: &str, today: &str, what: &str) -> Res<()> {
    if !is_tx_date(d) || d > today {
        return Err(refuse(
            "data",
            format!("Confira a data {what}: ela precisa existir e ser de hoje ou antes."),
        ));
    }
    Ok(())
}

/// Uma data que pode ser futura (vencimento, carência).
pub(crate) fn valid_later(d: Option<&str>, after: &str, what: &str) -> Res<()> {
    if d.is_some_and(|d| !is_tx_date(d) || d < after) {
        return Err(refuse(
            "data",
            format!("Confira a data {what}: ela precisa ser depois da aplicação."),
        ));
    }
    Ok(())
}

pub(crate) fn valid_cents(c: i64, what: &str) -> Res<()> {
    if !(1..=MAX_CENTS).contains(&c) {
        return Err(refuse(
            "valor",
            format!("Confira o valor {what}: ele precisa ser maior que zero."),
        ));
    }
    Ok(())
}

pub(crate) fn valid_bp(bp: i64) -> Res<()> {
    if !(1..=CDI_BP_MAX).contains(&bp) {
        return Err(refuse(
            "percentual",
            "O percentual do CDI precisa ser de 0,01% a 500% (100% é o CDI inteiro).",
        ));
    }
    Ok(())
}

pub(crate) fn valid_text(s: &str, max: usize, what: &str) -> Res<String> {
    let t = js_trim(s).to_string();
    if t.chars().count() > max || t.contains('\0') {
        return Err(refuse(
            "texto",
            format!("{what}: use até {max} caracteres."),
        ));
    }
    Ok(t)
}

fn check_profile(p: &ProfileInput) -> Res<ProfileInput> {
    let mut p = p.clone();
    p.institution = valid_text(&p.institution, 60, "Instituição")?;
    p.objective = valid_text(&p.objective, 60, "Objetivo")?;
    if !(0..=60).contains(&p.settle_days) {
        return Err(refuse(
            "prazo",
            "O prazo para o dinheiro cair precisa ser de 0 a 60 dias úteis.",
        ));
    }
    if p.grace_days.is_some_and(|d| !(1..=7300).contains(&d)) {
        return Err(refuse(
            "carencia",
            "A carência precisa ser de 1 a 7.300 dias.",
        ));
    }
    if p.maturity.as_deref().is_some_and(|d| !is_tx_date(d)) {
        return Err(refuse("data", "Confira a data do vencimento."));
    }
    if p.liquidity == Liquidity::Vencimento && p.maturity.is_none() && p.product != Product::Manual
    {
        return Err(refuse(
            "vencimento",
            "Com resgate só no vencimento, informe a data do vencimento.",
        ));
    }
    if p.liquidity == Liquidity::Carencia && p.grace_days.is_none() {
        return Err(refuse("carencia", "Informe de quantos dias é a carência."));
    }
    if p.liquidity != Liquidity::Carencia {
        p.grace_days = None;
    }
    if p.product == Product::Manual {
        p.cdi_bp = None;
    } else {
        valid_bp(p.cdi_bp.unwrap_or(0))?;
    }
    Ok(p)
}

fn mode_of(p: Product) -> Mode {
    match p {
        Product::Manual => Mode::Manual,
        _ => Mode::Cdi,
    }
}

/// `total` repartido por `weights`, em centavos, sem sobra: a soma das partes é exatamente `total`.
pub(crate) fn spread(total: i64, weights: &[i64]) -> Vec<i64> {
    let sum: i128 = weights.iter().map(|w| i128::from(*w)).sum();
    let mut seen: i128 = 0;
    let mut given: i128 = 0;
    weights
        .iter()
        .enumerate()
        .map(|(k, w)| {
            seen += i128::from(*w);
            let upto = if k + 1 == weights.len() {
                i128::from(total)
            } else if sum == 0 {
                0
            } else {
                (i128::from(total) * seen + sum / 2) / sum
            };
            let part = upto - given;
            given = upto;
            i64::try_from(part).unwrap_or(0)
        })
        .collect()
}

pub(crate) fn insert_snapshot(
    db: &Db,
    account_id: i64,
    v: &Verified,
    expected: Option<i64>,
    last_rate: Option<&str>,
    reason: &str,
) -> Res<i64> {
    let r = db.run(
        "INSERT INTO investment_snapshots (account_id, date, basis, value_cents, expected_cents, last_rate_date, reason) VALUES (?, ?, ?, ?, ?, ?, ?)",
        params![account_id, v.date, v.basis, v.value_cents, expected, last_rate, reason],
    )?;
    Ok(r.last_insert_rowid)
}

pub(crate) fn valid_verified(v: &Verified, today: &str) -> Res<()> {
    valid_date(&v.date, today, "do extrato")?;
    if !(0..=MAX_CENTS).contains(&v.value_cents) {
        return Err(refuse("valor", "Confira o saldo do extrato."));
    }
    Ok(())
}

/// Grava os lotes da posição de abertura. `book`: o que o livro tem na conta.
fn open_position(
    db: &Db,
    id: i64,
    i: &LinkInput,
    p: &ProfileInput,
    book: i64,
    today: &str,
) -> Res<()> {
    let bp = p.cdi_bp.unwrap_or(0);
    if i.lots.is_empty() && i.verified.is_none() {
        if book == 0 {
            return Ok(());
        }
        return Err(refuse(
            "abertura",
            format!("Esta conta já tem {}. Informe as aplicações (data e valor) ou o saldo bruto do extrato para começar a conta do CDI.", brl(book)),
        ));
    }
    if !i.lots.is_empty() && i.verified.is_some() {
        return Err(refuse(
            "abertura",
            "Escolha um jeito só: as aplicações com data e valor, ou o saldo do extrato.",
        ));
    }
    let event = insert_event(
        db,
        &NewEvent {
            account_id: id,
            kind: EventKind::Abertura,
            state: EventState::Confirmado,
            requested_on: today,
            settled_on: Some(today),
            amount_cents: book,
            counter_account_id: None,
            forecast_net_cents: None,
            request: None,
            note: "",
        },
    )?;
    if let Some(v) = &i.verified {
        valid_verified(v, today)?;
        if v.basis == Basis::Liquido {
            return Err(refuse(
                "base-liquida",
                "Com o saldo líquido não dá para começar a conta do CDI: ele já vem sem os impostos. Use o saldo bruto do extrato ou acompanhe no modo manual.",
            ));
        }
        valid_cents(v.value_cents, "do saldo do extrato")?;
        insert_lot(
            db,
            &NewLot {
                account_id: id,
                event_id: event,
                acquired_on: None,
                yield_start: &v.date,
                cost_cents: None,
                base_cents: v.value_cents,
                book_cents: book,
                maturity: p.maturity.as_deref(),
                grace_until: None,
                cdi_bp: bp,
            },
        )?;
        return Ok(());
    }
    let cost: i64 = i.lots.iter().map(|l| l.cost_cents).sum();
    if cost > book {
        return Err(refuse(
            "custo-maior",
            format!("As aplicações somam {}, mas esta conta tem {} no Grão. Confira os valores ou registre antes o que falta.", brl(cost), brl(book)),
        ));
    }
    let books = spread(
        book,
        &i.lots.iter().map(|l| l.cost_cents).collect::<Vec<_>>(),
    );
    for (l, book_cents) in i.lots.iter().zip(books) {
        let start = match &l.yield_start {
            Some(s) => s.clone(),
            None => di_day_on_or_after(&l.acquired_on),
        };
        let lot_bp = l.cdi_bp.unwrap_or(bp);
        valid_bp(lot_bp)?;
        let maturity = l.maturity.clone().or_else(|| p.maturity.clone());
        valid_later(maturity.as_deref(), &l.acquired_on, "do vencimento")?;
        valid_later(l.grace_until.as_deref(), &l.acquired_on, "da carência")?;
        let grace = l
            .grace_until
            .clone()
            .or_else(|| p.grace_days.map(|d| add_days(&l.acquired_on, d)));
        insert_lot(
            db,
            &NewLot {
                account_id: id,
                event_id: event,
                acquired_on: Some(&l.acquired_on),
                yield_start: &start,
                cost_cents: Some(l.cost_cents),
                base_cents: l.cost_cents,
                book_cents,
                maturity: maturity.as_deref(),
                grace_until: grace.as_deref(),
                cdi_bp: lot_bp,
            },
        )?;
    }
    Ok(())
}

/// Vincula a conta (ou cria uma) e devolve a caixinha. Numa caixinha manual, com um produto do CDI, começa a conta do
/// CDI. Tudo ou nada.
pub fn link(db: &Db, i: &LinkInput, today: &str) -> Res<Position> {
    db.transaction(|| {
        let p = check_profile(&i.profile)?;
        let mode = mode_of(p.product);
        for l in &i.lots {
            valid_cents(l.cost_cents, "de cada aplicação")?;
            valid_date(&l.acquired_on, today, "de cada aplicação")?;
            if l.yield_start.as_deref().is_some_and(|s| !is_tx_date(s) || s < l.acquired_on.as_str()) {
                return Err(refuse("data", "O início do rendimento não pode ser antes da aplicação."));
            }
        }
        if mode == Mode::Manual && !i.lots.is_empty() {
            return Err(refuse("abertura", "No modo manual não há aplicações com data: informe só o saldo do extrato."));
        }
        if mode == Mode::Cdi && !i.saved {
            return Err(refuse("guardado", "O dinheiro de um CDB ou RDB fica sempre fora do livre para gastar."));
        }
        let mut before: Option<Profile> = None;
        let id = match i.account_id {
            Some(id) => {
                let w = World::load(db, today)?;
                if w.account(id)?.archived {
                    return Err(refuse("arquivada", "Esta conta está arquivada. Reative a conta antes de vincular."));
                }
                before = find_profile(db, id)?;
                if before.as_ref().is_some_and(|b| b.mode == Mode::Cdi || mode == Mode::Manual) {
                    return Err(refuse("ja-vinculada", "Esta conta já é uma caixinha."));
                }
                id
            }
            None => {
                let known: i64 = i.lots.iter().map(|l| l.cost_cents).sum();
                let initial = i.verified.as_ref().map_or(known, |v| v.value_cents);
                create_account(
                    db,
                    &AccountInput {
                        name: i.name.clone().unwrap_or_default(),
                        type_: AccountType::Investimento,
                        initial_balance_cents: initial as f64,
                        bank: i.bank.clone(),
                    },
                )?
                .id
            }
        };
        let book = World::load(db, today)?.ledger(id, today);
        if mode == Mode::Cdi && book < 0 {
            return Err(refuse("saldo", "Esta conta está negativa no Grão. Corrija o saldo antes de vincular."));
        }
        let cut_tx: i64 = db
            .conn()
            .query_row("SELECT COALESCE(MAX(id), 0) FROM transactions", [], |r| r.get(0))?;
        if before.is_some() {
            bump(db, id, None)?;
            db.run(
                "UPDATE investment_profiles SET mode = ?, product = ?, institution = ?, objective = ?, liquidity = ?, settle_days = ?, partial = ?, cdi_bp = ?, grace_days = ?, maturity = ?, cut_date = ?, cut_tx_id = ?, tax_rule = ? WHERE account_id = ?",
                params![mode, p.product, p.institution, p.objective, p.liquidity, p.settle_days, i64::from(p.partial), p.cdi_bp, p.grace_days, p.maturity, today, cut_tx, TAX_RULE, id],
            )?;
        } else {
            db.run(
                "INSERT INTO investment_profiles (account_id, mode, product, institution, objective, liquidity, settle_days, partial, cdi_bp, grace_days, maturity, cut_date, cut_tx_id, state, tax_rule, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
                params![id, mode, p.product, p.institution, p.objective, p.liquidity, p.settle_days, i64::from(p.partial), p.cdi_bp, p.grace_days, p.maturity, today, cut_tx, ProfileState::Ativa, TAX_RULE],
            )?;
        }
        match mode {
            Mode::Cdi => open_position(db, id, i, &p, book, today)?,
            Mode::Manual => {
                if let Some(v) = &i.verified {
                    valid_verified(v, today)?;
                    insert_snapshot(db, id, v, None, None, "Saldo ao vincular")?;
                }
            }
        }
        let mut patch = PlanPatch {
            saved: Some(i.saved),
            ..PlanPatch::default()
        };
        if i.goal_cents.is_some() {
            patch.goal_cents = Some(i.goal_cents);
            patch.goal_date = Some(i.goal_date.clone());
        }
        if i.reserve.is_some() {
            patch.reserve = Some(i.reserve);
        }
        if mode == Mode::Cdi {
            // O rendimento mensal antigo e a conta do CDI nunca valem juntos. Os já lançados ficam.
            patch.yield_bp = Some(None);
        }
        set_plan(db, id, &patch)?;
        let w = World::load(db, today)?;
        position(&w, w.book.profile(id)?)
    })
}

/// O desfecho de uma transação que sempre se desfaz.
enum Dry<T> {
    Done(T),
    Failed(AppError),
}

impl<T> From<rusqlite::Error> for Dry<T> {
    fn from(e: rusqlite::Error) -> Self {
        Dry::Failed(e.into())
    }
}

/// Roda `f` e desfaz tudo o que ela gravou.
pub(crate) fn dry<T>(db: &Db, f: impl FnOnce() -> Res<T>) -> Res<T> {
    let out: Result<(), Dry<T>> = db.transaction(|| Err(f().map_or_else(Dry::Failed, Dry::Done)));
    match out {
        Err(Dry::Done(v)) => Ok(v),
        Err(Dry::Failed(e)) => Err(e),
        Ok(()) => Err(AppError::Internal("ensaio gravado".into())),
    }
}

/// O vínculo sem gravar: os saldos antes e depois.
pub fn preview_link(db: &Db, i: &LinkInput, today: &str) -> Res<LinkPreview> {
    let everyday = |w: &World| -> i64 {
        w.accounts
            .iter()
            .filter(|a| !a.archived && !w.is_saved(a.id))
            .map(|a| w.ledger(a.id, today))
            .sum()
    };
    let before = World::load(db, today)?;
    dry(db, || {
        let position = link(db, i, today)?;
        let after = World::load(db, today)?;
        let id = position.profile.account_id;
        let recognized = position
            .lots
            .iter()
            .filter_map(|l| l.cost_cents.map(|c| l.book_cents - c))
            .sum();
        Ok(LinkPreview {
            book_before_cents: i.account_id.map_or(0, |id| before.ledger(id, today)),
            book_after_cents: after.ledger(id, today),
            everyday_before_cents: everyday(&before),
            everyday_after_cents: everyday(&after),
            recognized_cents: recognized,
            position,
        })
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditInput {
    pub account_id: i64,
    pub profile: ProfileInput,
    #[serde(default)]
    pub expected_version: Option<i64>,
}

/// Muda o contrato das aplicações NOVAS (as que já existem ficam como foram contratadas) e os textos. Não troca entre
/// manual e CDI: isso é [`link`] e [`to_manual`].
pub fn edit(db: &Db, i: &EditInput, today: &str) -> Res<Position> {
    db.transaction(|| {
        let p = check_profile(&i.profile)?;
        let current = get_profile(db, i.account_id)?;
        if mode_of(p.product) != current.mode {
            return Err(refuse("modo", "Para trocar entre o saldo manual e o CDI, use a opção própria na caixinha."));
        }
        bump(db, i.account_id, i.expected_version)?;
        db.run(
            "UPDATE investment_profiles SET product = ?, institution = ?, objective = ?, liquidity = ?, settle_days = ?, partial = ?, cdi_bp = ?, grace_days = ?, maturity = ? WHERE account_id = ?",
            params![p.product, p.institution, p.objective, p.liquidity, p.settle_days, i64::from(p.partial), p.cdi_bp, p.grace_days, p.maturity, i.account_id],
        )?;
        let w = World::load(db, today)?;
        position(&w, w.book.profile(i.account_id)?)
    })
}

/// Recusa seguir com um resgate no meio do caminho.
pub(crate) fn no_pending(w: &World, account_id: i64) -> Res<()> {
    pending(&w.book, account_id)
}

pub(crate) fn pending(book: &Book, account_id: i64) -> Res<()> {
    if book
        .events_of(account_id)
        .any(|e| matches!(e.state, EventState::Transito | EventState::Conciliar))
    {
        return Err(refuse(
            "resgate-pendente",
            "Há um resgate a caminho ou a conciliar nesta caixinha. Resolva-o antes.",
        ));
    }
    Ok(())
}

/// Volta ao acompanhamento manual: os lotes param de contar (ficam guardados) e a caixinha passa a valer o saldo do
/// extrato informado, ou o do livro. Nenhum lançamento muda.
pub fn to_manual(
    db: &Db,
    account_id: i64,
    verified: Option<&Verified>,
    today: &str,
) -> Res<Position> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        if w.book.profile(account_id)?.mode == Mode::Manual {
            return Err(refuse("modo", "Esta caixinha já é manual."));
        }
        no_pending(&w, account_id)?;
        bump(db, account_id, None)?;
        db.run("UPDATE investment_lots SET retired = 1 WHERE account_id = ?", [account_id])?;
        db.run(
            "UPDATE investment_profiles SET mode = 'manual', product = 'manual', cdi_bp = NULL WHERE account_id = ?",
            [account_id],
        )?;
        if let Some(v) = verified {
            valid_verified(v, today)?;
            let (expected, last, _) = expected_at(&w, w.book.profile(account_id)?, v.basis, &v.date);
            insert_snapshot(db, account_id, v, expected, last.as_deref(), "Saldo ao voltar para o manual")?;
        }
        let w = World::load(db, today)?;
        position(&w, w.book.profile(account_id)?)
    })
}

/// Desfaz o vínculo: a conta volta a ser uma conta comum, com todos os lançamentos, a meta e a marca de guardado como
/// estão. Os lotes, os eventos e as conferências são apagados.
pub fn unlink(db: &Db, account_id: i64, today: &str) -> Res<()> {
    db.transaction(|| {
        let w = World::load(db, today)?;
        w.book.profile(account_id)?;
        no_pending(&w, account_id)?;
        db.run(
            "DELETE FROM investment_profiles WHERE account_id = ?",
            [account_id],
        )?;
        Ok(())
    })
}
