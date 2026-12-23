//! Metas das contas (migração 3, sem contrapartida no TS): qualquer conta pode ter uma meta (valor, data e
//! ilustração), um rendimento estimado ao mês e a marca de reserva de emergência. Guardar e retirar são
//! transferências comuns; o rendimento do mês é uma receita lançada uma vez por conta e mês.
//!
//! O rendimento fica em centésimos de ponto percentual (85 = 0,85% ao mês), sempre inteiro: o valor do mês é
//! `saldo × taxa / 10 000`, arredondado para o centavo mais perto (meio centavo sobe), em inteiros.

use super::accounts::list_accounts;
use super::categories::categories_for_validation;
use super::errors::{AppError, Res};
use super::people::month_bounds;
use super::transactions::{all_transactions, create_transaction};
use crate::core::balances::account_balance;
use crate::db::connection::Db;
use crate::invest::store::is_cdi_account;
use crate::shared::dates::add_days;
use crate::shared::money::MAX_CENTS;
use crate::shared::types::{
    AccountType, CategoryKind, Transaction, TransactionInput, TxKind, TxStatus,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

/// As ilustrações das metas (`assets/art/metas/*`, as do manifesto da tela).
pub const GOAL_ART_KEYS: [&str; 10] = [
    "metas/viagem",
    "metas/casa",
    "metas/carro",
    "metas/reserva",
    "metas/estudos",
    "metas/eletronico",
    "metas/casamento",
    "metas/bebe",
    "metas/aposentadoria",
    "metas/outro",
];

fn is_goal_art(key: &str) -> bool {
    GOAL_ART_KEYS.contains(&key)
}

/// O maior rendimento aceito: 10% ao mês.
pub const YIELD_BP_MAX: i64 = 1000;

/// O plano de uma conta. Sem linha (ou tudo vazio): a conta não tem meta, nem rendimento, e a reserva é pelo tipo.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPlan {
    pub account_id: i64,
    pub goal_cents: Option<i64>,
    pub goal_date: Option<String>,
    pub goal_art: Option<String>,
    pub yield_bp: Option<i64>,
    /// `None`: pelo tipo (poupança e investimento entram na reserva).
    pub reserve: Option<bool>,
    /// Dinheiro guardado (migração 4): o saldo não entra no saldo total e as receitas e despesas dela não entram
    /// nas entradas e saídas. Falso não vai no JSON (a saída das versões de antes fica igual).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub saved: bool,
}

/// O que mudar no plano: cada campo ausente fica como está; `Some(None)` limpa.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PlanPatch {
    pub goal_cents: Option<Option<i64>>,
    pub goal_date: Option<Option<String>>,
    pub goal_art: Option<Option<String>>,
    pub yield_bp: Option<Option<i64>>,
    pub reserve: Option<Option<bool>>,
    pub saved: Option<bool>,
}

/// O rendimento lançado num mês (para a tela dizer "já lançado").
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YieldEntry {
    pub account_id: i64,
    pub month: String,
    pub transaction_id: i64,
}

/// `saldo × taxa / 10 000`, para o centavo mais perto (meio sobe). Saldo zero ou abaixo, ou sem taxa: nada.
pub fn yield_cents(balance_cents: i64, yield_bp: i64) -> i64 {
    if balance_cents <= 0 || yield_bp <= 0 {
        return 0;
    }
    // i128: saldo até MAX_CENTS e taxa até YIELD_BP_MAX cabem com folga.
    let raw = i128::from(balance_cents) * i128::from(yield_bp);
    i64::try_from((raw + 5_000) / 10_000).unwrap_or(i64::MAX)
}

/// A conta entra na reserva de emergência: a marca, ou pelo tipo (poupança e investimento).
pub fn in_reserve(kind: AccountType, reserve: Option<bool>) -> bool {
    reserve.unwrap_or(matches!(
        kind,
        AccountType::Poupanca | AccountType::Investimento
    ))
}

pub fn list_plans(db: &Db) -> Res<Vec<AccountPlan>> {
    let mut st = db.conn().prepare(
        "SELECT account_id, goal_cents, goal_date, goal_art, yield_bp, reserve, saved FROM account_plans ORDER BY account_id",
    )?;
    let rows = st.query_map([], |r| {
        Ok(AccountPlan {
            account_id: r.get(0)?,
            goal_cents: r.get(1)?,
            goal_date: r.get(2)?,
            goal_art: r.get(3)?,
            yield_bp: r.get(4)?,
            reserve: r.get::<_, Option<i64>>(5)?.map(|v| v == 1),
            saved: r.get::<_, Option<i64>>(6)? == Some(1),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn plan_of(db: &Db, account_id: i64) -> Res<AccountPlan> {
    Ok(list_plans(db)?
        .into_iter()
        .find(|p| p.account_id == account_id)
        .unwrap_or(AccountPlan {
            account_id,
            ..AccountPlan::default()
        }))
}

/// Muda o plano da conta. Valor da meta de 1 centavo a `MAX_CENTS` ('valor'), data real ('data'), ilustração das
/// metas ('arte'), rendimento de 1 a 1 000 centésimos de ponto ('rendimento'). Tudo vazio apaga a linha.
pub fn set_plan(db: &Db, account_id: i64, p: &PlanPatch) -> Res<AccountPlan> {
    db.transaction(|| {
        if !list_accounts(db)?.iter().any(|a| a.id == account_id) {
            return Err(AppError::NotFound("Conta"));
        }
        // Na conta do CDI, o rendimento é o dos lotes, e o dinheiro fica sempre fora do livre.
        if (matches!(p.yield_bp, Some(Some(_))) || p.saved == Some(false))
            && is_cdi_account(db, account_id)?
        {
            return Err(cdi_refusal());
        }
        let mut plan = plan_of(db, account_id)?;
        if let Some(v) = p.goal_cents {
            plan.goal_cents = v;
        }
        if let Some(v) = &p.goal_date {
            plan.goal_date = v.clone();
        }
        if let Some(v) = &p.goal_art {
            plan.goal_art = v.clone();
        }
        if let Some(v) = p.yield_bp {
            plan.yield_bp = v;
        }
        if let Some(v) = p.reserve {
            plan.reserve = v;
        }
        if let Some(v) = p.saved {
            plan.saved = v;
        }
        let mut errors = Vec::new();
        if plan.goal_cents.is_some_and(|c| !(1..=MAX_CENTS).contains(&c)) {
            errors.push("valor");
        }
        if plan
            .goal_date
            .as_deref()
            .is_some_and(|d| !crate::shared::dates::is_tx_date(d))
        {
            errors.push("data");
        }
        if plan.goal_art.as_deref().is_some_and(|a| !is_goal_art(a)) {
            errors.push("arte");
        }
        if plan
            .yield_bp
            .is_some_and(|b| !(1..=YIELD_BP_MAX).contains(&b))
        {
            errors.push("rendimento");
        }
        if !errors.is_empty() {
            return Err(AppError::validation(&errors));
        }
        let empty = plan.goal_cents.is_none()
            && plan.goal_date.is_none()
            && plan.goal_art.is_none()
            && plan.yield_bp.is_none()
            && plan.reserve.is_none()
            && !plan.saved;
        db.run(
            "DELETE FROM account_plans WHERE account_id = ?",
            [account_id],
        )?;
        if !empty {
            db.run(
                "INSERT INTO account_plans (account_id, goal_cents, goal_date, goal_art, yield_bp, reserve, saved)
           VALUES (?, ?, ?, ?, ?, ?, ?)",
                params![
                    account_id,
                    plan.goal_cents,
                    plan.goal_date,
                    plan.goal_art,
                    plan.yield_bp,
                    plan.reserve.map(i64::from),
                    plan.saved.then_some(1i64)
                ],
            )?;
        }
        Ok(plan)
    })
}

/// Os rendimentos lançados, do mais recente para o mais antigo.
pub fn list_yields(db: &Db) -> Res<Vec<YieldEntry>> {
    let mut st = db.conn().prepare(
        "SELECT account_id, month, transaction_id FROM account_yields ORDER BY month DESC, account_id",
    )?;
    let rows = st.query_map([], |r| {
        Ok(YieldEntry {
            account_id: r.get(0)?,
            month: r.get(1)?,
            transaction_id: r.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// A categoria do rendimento: Rendimentos (pela arte ou pelo nome), de receita e ativa.
pub(crate) fn yield_category(db: &Db) -> Res<Option<i64>> {
    let cats = categories_for_validation(db)?;
    let active = cats
        .iter()
        .filter(|c| c.kind == CategoryKind::Receita && !c.archived);
    let by_art = active
        .clone()
        .find(|c| c.art_key.as_deref() == Some("categorias/rendimentos"));
    let by_name = active.clone().find(|c| {
        crate::shared::text::lower(crate::shared::text::js_trim(&c.name)) == "rendimentos"
    });
    Ok(by_art.or(by_name).map(|c| c.id))
}

const MONTH_NAMES: [&str; 12] = [
    "janeiro",
    "fevereiro",
    "março",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
];

pub(crate) fn month_name(month: &str) -> &'static str {
    let m: usize = month.get(5..7).and_then(|s| s.parse().ok()).unwrap_or(1);
    MONTH_NAMES[(m.clamp(1, 12)) - 1]
}

/// `1234` → `12,34%`.
fn percent_text(bp: i64) -> String {
    format!("{},{:02}%", bp / 100, bp % 100)
}

/// `R$ 1.234,56` (para a observação do lançamento).
pub(crate) fn brl(cents: i64) -> String {
    let reais = (cents / 100).to_string();
    let mut grouped = String::new();
    for (i, c) in reais.chars().enumerate() {
        if i > 0 && (reais.len() - i).is_multiple_of(3) {
            grouped.push('.');
        }
        grouped.push(c);
    }
    format!("R$ {grouped},{:02}", cents % 100)
}

fn cdi_refusal() -> AppError {
    AppError::Expected {
        message: "Esta conta é uma caixinha que rende pelo CDI: o rendimento sai das aplicações dela, em Investimentos.".into(),
        codes: vec!["caixinha-cdi".to_string()],
    }
}

/// Lança o rendimento do mês `month` na conta: uma receita (Rendimentos) de `saldo no fim do mês anterior × taxa`,
/// com a data de hoje (no mês de hoje) ou do último dia do mês (num mês que já passou). Uma só por conta e mês:
/// já lançado → `rendimento-lancado`, com a frase. Mês depois do de hoje, conta sem rendimento ou sem saldo no fim do
/// mês anterior → 'rendimento'; sem a categoria Rendimentos → 'categoria'.
pub fn launch_yield(db: &Db, account_id: i64, month: &str, today: &str) -> Res<Transaction> {
    db.transaction(|| {
        let account = list_accounts(db)?
            .into_iter()
            .find(|a| a.id == account_id)
            .ok_or(AppError::NotFound("Conta"))?;
        if is_cdi_account(db, account_id)? {
            return Err(cdi_refusal());
        }
        let done: Option<(i64, String, i64)> = db
            .conn()
            .query_row(
                "SELECT t.id, t.date, t.amount_cents FROM account_yields y JOIN transactions t ON t.id = y.transaction_id
           WHERE y.account_id = ? AND y.month = ?",
                params![account_id, month],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((_, date, cents)) = done {
            return Err(AppError::Expected {
                message: format!(
                    "O rendimento de {} desta conta já foi lançado ({} em {}/{}). Para lançar de novo, apague esse lançamento.",
                    month_name(month),
                    brl(cents),
                    &date[8..10],
                    &date[5..7]
                ),
                codes: vec!["rendimento-lancado".to_string()],
            });
        }
        let current = &today[..7];
        let plan = plan_of(db, account_id)?;
        let bp = plan.yield_bp.unwrap_or(0);
        let (first, last) = month_bounds(month);
        let base = account_balance(&account, &all_transactions(db)?, &add_days(&first, -1));
        let cents = yield_cents(base, bp);
        if month > current || cents == 0 {
            return Err(AppError::validation(&["rendimento"]));
        }
        let category = yield_category(db)?.ok_or_else(|| AppError::validation(&["categoria"]))?;
        let date = if month == current { today.to_string() } else { last };
        let t = create_transaction(
            db,
            &TransactionInput {
                kind: TxKind::Receita,
                status: TxStatus::Pago,
                date,
                amount_cents: cents,
                account_id: Some(account_id),
                card_id: None,
                dest_account_id: None,
                category_id: Some(category),
                description: format!("Rendimento de {}", month_name(month)),
                notes: format!(
                    "{} ao mês sobre {} (saldo no fim do mês anterior)",
                    percent_text(bp),
                    brl(base)
                ),
                tags: Vec::new(),
                invoice_month: None,
                installments: None,
                person_id: None,
            },
        )?;
        db.run(
            "INSERT INTO account_yields (account_id, month, transaction_id) VALUES (?, ?, ?)",
            params![account_id, month, t.id],
        )?;
        Ok(t)
    })
}

#[cfg(test)]
mod tests;
