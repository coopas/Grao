//! Orçamento por categoria (migração 3, sem contrapartida no TS): um limite mensal opcional para cada categoria
//! principal de despesa. O gasto do mês é o do gráfico "Gastos por categoria" do Início (despesas menos estornos no
//! cartão, as subcategorias somadas na mãe), calculado na tela a partir do painel do mês: aqui só os limites.

use super::categories::categories_for_validation;
use super::errors::{AppError, Res};
use crate::db::connection::Db;
use crate::shared::money::MAX_CENTS;
use crate::shared::types::CategoryKind;
use rusqlite::params;
use serde::{Deserialize, Serialize};

/// O limite de uma categoria, em centavos por mês.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Budget {
    pub category_id: i64,
    pub limit_cents: i64,
}

/// Os limites, em ordem de categoria.
pub fn list_budgets(db: &Db) -> Res<Vec<Budget>> {
    let mut st = db
        .conn()
        .prepare("SELECT category_id, limit_cents FROM category_budgets ORDER BY category_id")?;
    let rows = st.query_map([], |r| {
        Ok(Budget {
            category_id: r.get(0)?,
            limit_cents: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Põe (ou, com `None`, tira) o limite. Só categoria principal de despesa → senão 'orcamento'; valor de 1 centavo a
/// `MAX_CENTS` → senão 'valor'. Uma categoria arquivada pode ter o limite tirado, não posto.
pub fn set_budget(db: &Db, category_id: i64, limit_cents: Option<i64>) -> Res<Option<Budget>> {
    db.transaction(|| {
        let cats = categories_for_validation(db)?;
        let cat = cats
            .iter()
            .find(|c| c.id == category_id)
            .ok_or(AppError::NotFound("Categoria"))?;
        let Some(limit) = limit_cents else {
            drop_budget(db, category_id)?;
            return Ok(None);
        };
        let mut errors = Vec::new();
        if cat.kind != CategoryKind::Despesa || cat.parent_id.is_some() || cat.archived {
            errors.push("orcamento");
        }
        if !(1..=MAX_CENTS).contains(&limit) {
            errors.push("valor");
        }
        if !errors.is_empty() {
            return Err(AppError::validation(&errors));
        }
        db.run(
            "INSERT INTO category_budgets (category_id, limit_cents) VALUES (?, ?)
       ON CONFLICT (category_id) DO UPDATE SET limit_cents = excluded.limit_cents",
            params![category_id, limit],
        )?;
        Ok(Some(Budget {
            category_id,
            limit_cents: limit,
        }))
    })
}

/// Tira o limite (dentro da transação de quem chama).
pub(crate) fn drop_budget(db: &Db, category_id: i64) -> Res<()> {
    db.run(
        "DELETE FROM category_budgets WHERE category_id = ?",
        [category_id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
