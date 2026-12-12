//! "Verificar dados" (Configurações › Preferências): procura no banco o que um erro de uma versão antiga deixou para
//! trás e corrige o que a pessoa escolher. Os saldos, faturas e previsões são sempre calculados na hora a partir dos
//! lançamentos; o que fica errado depois de um erro corrigido são os dados que ele gravou. Cada verificação tem
//! uma chave fixa ([`CHECKS`]): a correção de um erro futuro entra aqui como mais uma, e o mesmo botão a aplica.

use super::errors::{AppError, Res};
use super::recurrences::{list_recurrences, repair_recurrence, ATTENTION_REASON};
use super::transactions::{leftovers, remove_leftovers};
use crate::db::connection::Db;
use crate::shared::types::{Transaction, TxKind};
use serde::Serialize;

/// Lançamentos que ficaram de contas fixas excluídas (até a 0.7.0 os pagos sempre ficavam): apagar.
pub const LEFTOVERS: &str = "sobras-de-contas-fixas";
/// Contas fixas com o controle das cobranças inválido ou depois de hoje (relógio voltado): voltar a cobrar.
pub const STUCK: &str = "contas-fixas-paradas";

/// Todas as verificações, na ordem em que aparecem.
pub const CHECKS: [&str; 2] = [LEFTOVERS, STUCK];

/// Uma coisa a corrigir na verificação `key`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FindingItem {
    /// O lançamento (sobras) ou a conta fixa (paradas).
    pub id: i64,
    pub label: String,
    pub kind: TxKind,
    pub date: Option<String>,
    pub amount_cents: i64,
}

/// O que uma verificação achou (só vem quando achou alguma coisa).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub key: &'static str,
    pub items: Vec<FindingItem>,
}

/// O que corrigir: os itens escolhidos de uma verificação.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fix {
    pub key: String,
    pub ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fixed {
    pub key: &'static str,
    pub count: usize,
}

/// O resultado de [`apply`]: quantos itens cada verificação corrigiu e os lançamentos apagados, para o "Desfazer"
/// (`transactions::restore_leftovers`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairOutcome {
    pub fixed: Vec<Fixed>,
    pub removed: Vec<Transaction>,
}

fn label_of(description: &str) -> String {
    let d = description.trim();
    if d.is_empty() {
        "Sem descrição".to_string()
    } else {
        d.to_string()
    }
}

/// Roda todas as verificações sem mudar nada; devolve só as que acharam alguma coisa.
pub fn check(db: &Db, today: &str) -> Res<Vec<Finding>> {
    let mut out = Vec::new();
    let rows = leftovers(db)?;
    if !rows.is_empty() {
        out.push(Finding {
            key: LEFTOVERS,
            items: rows
                .iter()
                .map(|t| FindingItem {
                    id: t.id,
                    label: label_of(&t.description),
                    kind: t.kind,
                    date: Some(t.date.clone()),
                    amount_cents: t.amount_cents,
                })
                .collect(),
        });
    }
    let stuck: Vec<FindingItem> = list_recurrences(db, today)?
        .iter()
        .filter(|r| r.paused_reason.as_deref() == Some(ATTENTION_REASON))
        .map(|r| FindingItem {
            id: r.recurrence.id,
            label: label_of(&r.recurrence.description),
            kind: r.recurrence.kind,
            date: None,
            amount_cents: r.current_amount_cents,
        })
        .collect();
    if !stuck.is_empty() {
        out.push(Finding {
            key: STUCK,
            items: stuck,
        });
    }
    Ok(out)
}

/// Aplica as correções escolhidas, tudo ou nada. Item que já não precisa de correção (mudou desde a verificação)
/// fica como está e não conta.
pub fn apply(db: &Db, fixes: &[Fix], today: &str) -> Res<RepairOutcome> {
    db.transaction(|| {
        let mut fixed = Vec::new();
        let mut removed = Vec::new();
        for fix in fixes {
            let key = CHECKS
                .iter()
                .copied()
                .find(|k| *k == fix.key)
                .ok_or_else(|| {
                    AppError::Internal(format!("verificação desconhecida: {}", fix.key))
                })?;
            let count = match key {
                LEFTOVERS => {
                    let gone = remove_leftovers(db, &fix.ids)?;
                    let n = gone.len();
                    removed.extend(gone);
                    n
                }
                _ => {
                    let stuck: Vec<i64> = list_recurrences(db, today)?
                        .iter()
                        .filter(|r| r.paused_reason.as_deref() == Some(ATTENTION_REASON))
                        .map(|r| r.recurrence.id)
                        .collect();
                    let mut n = 0;
                    for id in fix.ids.iter().filter(|id| stuck.contains(id)) {
                        repair_recurrence(db, *id, today)?;
                        n += 1;
                    }
                    n
                }
            };
            fixed.push(Fixed { key, count });
        }
        Ok(RepairOutcome { fixed, removed })
    })
}
