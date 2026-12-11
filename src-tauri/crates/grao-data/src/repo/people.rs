//! Pessoas (migração 3, sem contrapartida no TS): quem usa o meu cartão ou me deve algo.
//!
//! Um lançamento é "de" uma pessoa pela tabela `transaction_people`. O que a pessoa deve é a despesa dela (em
//! conta ou no cartão, cada parcela na data dela) menos o estorno no cartão marcado com ela; o que ela pagou é a
//! receita em conta marcada com ela. Tudo em centavos inteiros, com o sinal: abaixo de zero, a pessoa tem crédito.
//!
//! Apagar uma pessoa nunca apaga o que ela gastou: os lançamentos e as contas fixas voltam a ser "meus" (a cascata
//! do banco tira só o vínculo). Os pagamentos dela são receitas de verdade numa conta: a tela pergunta, e só com
//! `remove_payments` eles são apagados junto; sem, ficam como receitas comuns.

use super::errors::{AppError, Res};
use crate::db::connection::Db;
use crate::shared::dates::{add_days, add_months};
use crate::shared::text::lower;
use crate::shared::types::Person;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;

/// O que uma pessoa tem, para a pergunta antes de apagar.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonUsage {
    /// Despesas e estornos marcados com ela.
    pub charges: i64,
    /// Pagamentos dela (receitas em conta).
    pub payments: i64,
    /// A soma dos pagamentos, em centavos.
    pub payments_cents: i64,
    /// Contas fixas dela.
    pub recurrences: i64,
}

/// As contas de uma pessoa num mês.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonSummary {
    pub person_id: i64,
    pub name: String,
    /// "Neste mês": o que ela gastou com data no mês.
    pub month_cents: i64,
    /// "Falta pagar": o que ela gastou até o fim do mês menos o que pagou até o fim do mês. Abaixo de zero: crédito.
    pub owed_cents: i64,
    /// "A vir": o que ela gastou com data depois do mês (as parcelas futuras, por exemplo).
    pub later_cents: i64,
    /// "Total": tudo o que ela gastou menos tudo o que pagou (inclui o que vem depois do mês).
    pub total_cents: i64,
    /// O que ela pagou no mês.
    pub paid_month_cents: i64,
}

/// Texto de pessoa já conferido pela guarda (1 a 60, aparado). `Err('existe')` se outra pessoa já tem o nome.
fn assert_free_name(db: &Db, name: &str, except: Option<i64>) -> Res<()> {
    let wanted = lower(name);
    for p in list_people(db)? {
        if Some(p.id) != except && lower(&p.name) == wanted {
            return Err(AppError::Expected {
                message: format!("Já existe uma pessoa chamada “{}”.", p.name),
                codes: vec!["existe".to_string()],
            });
        }
    }
    Ok(())
}

/// Todas as pessoas, por nome (sem diferenciar maiúsculas) e, no empate, pela ordem de criação.
pub fn list_people(db: &Db) -> Res<Vec<Person>> {
    let mut st = db
        .conn()
        .prepare("SELECT id, name FROM people ORDER BY id")?;
    let rows = st.query_map([], |r| {
        Ok(Person {
            id: r.get(0)?,
            name: r.get(1)?,
        })
    })?;
    let mut out = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    out.sort_by(|a, b| lower(&a.name).cmp(&lower(&b.name)).then(a.id.cmp(&b.id)));
    Ok(out)
}

fn get_person(db: &Db, id: i64) -> Res<Person> {
    db.conn()
        .query_row("SELECT id, name FROM people WHERE id = ?", [id], |r| {
            Ok(Person {
                id: r.get(0)?,
                name: r.get(1)?,
            })
        })
        .optional()?
        .ok_or(AppError::NotFound("Pessoa"))
}

pub fn create_person(db: &Db, name: &str) -> Res<Person> {
    db.transaction(|| {
        assert_free_name(db, name, None)?;
        let r = db.run("INSERT INTO people (name) VALUES (?)", [name])?;
        get_person(db, r.last_insert_rowid)
    })
}

pub fn rename_person(db: &Db, id: i64, name: &str) -> Res<Person> {
    db.transaction(|| {
        get_person(db, id)?;
        assert_free_name(db, name, Some(id))?;
        db.run("UPDATE people SET name = ? WHERE id = ?", params![name, id])?;
        get_person(db, id)
    })
}

/// Os pagamentos da pessoa: receitas em conta (não estornos no cartão) marcadas com ela.
const PAYMENTS: &str = "SELECT t.id, t.amount_cents FROM transactions t JOIN transaction_people tp ON tp.transaction_id = t.id
   WHERE tp.person_id = ? AND t.kind = 'receita' AND t.card_id IS NULL";

pub fn person_usage(db: &Db, id: i64) -> Res<PersonUsage> {
    get_person(db, id)?;
    let n = |sql: &str| -> Res<i64> { Ok(db.conn().query_row(sql, [id], |r| r.get(0))?) };
    let (payments, payments_cents) = db.conn().query_row(
        &format!("SELECT COUNT(*), COALESCE(SUM(amount_cents), 0) FROM ({PAYMENTS})"),
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(PersonUsage {
        charges: n("SELECT COUNT(*) FROM transaction_people WHERE person_id = ?")? - payments,
        payments,
        payments_cents,
        recurrences: n("SELECT COUNT(*) FROM recurrence_people WHERE person_id = ?")?,
    })
}

/// Apaga a pessoa. O que ela gastou e as contas fixas dela voltam a ser meus; com `remove_payments`, os pagamentos
/// dela são apagados junto, senão ficam como receitas comuns. Devolve quantos pagamentos foram apagados.
pub fn remove_person(db: &Db, id: i64, remove_payments: bool) -> Res<i64> {
    db.transaction(|| {
        get_person(db, id)?;
        let mut removed = 0;
        if remove_payments {
            let ids: Vec<i64> = {
                let mut st = db.conn().prepare(PAYMENTS)?;
                let rows = st.query_map([id], |r| r.get(0))?;
                rows.collect::<rusqlite::Result<_>>()?
            };
            for tx in &ids {
                // Etiquetas, vínculo com a pessoa e rendimento lançado em cascata.
                db.run("DELETE FROM transactions WHERE id = ?", [tx])?;
            }
            removed = ids.len() as i64;
        }
        db.run("DELETE FROM people WHERE id = ?", [id])?;
        Ok(removed)
    })
}

/// O primeiro e o último dia do mês `AAAA-MM` (já conferido pela guarda).
pub(crate) fn month_bounds(month: &str) -> (String, String) {
    let first = format!("{month}-01");
    let last = add_days(&add_months(&first, 1), -1);
    (first, last)
}

/// As contas de cada pessoa no mês `month`, na ordem de [`list_people`]. Uma consulta para todas.
pub fn people_summary(db: &Db, month: &str) -> Res<Vec<PersonSummary>> {
    let (first, last) = month_bounds(month);
    // `charge`: o que a pessoa deve por linha (despesa +, estorno no cartão −); `paid`: o pagamento já recebido (uma
    // receita pendente, como a cobrança de uma conta fixa que ainda não entrou, não abate o que ela deve).
    let mut st = db.conn().prepare(
        "SELECT tp.person_id,
           SUM(CASE WHEN t.date BETWEEN ?1 AND ?2 THEN c.charge ELSE 0 END),
           SUM(CASE WHEN t.date <= ?2 THEN c.charge - c.paid ELSE 0 END),
           SUM(CASE WHEN t.date > ?2 THEN c.charge ELSE 0 END),
           SUM(c.charge - c.paid),
           SUM(CASE WHEN t.date BETWEEN ?1 AND ?2 THEN c.paid ELSE 0 END)
         FROM transaction_people tp
         JOIN transactions t ON t.id = tp.transaction_id
         JOIN (SELECT id,
                 CASE WHEN kind = 'despesa' THEN amount_cents
                      WHEN kind = 'receita' AND card_id IS NOT NULL THEN -amount_cents ELSE 0 END AS charge,
                 CASE WHEN kind = 'receita' AND card_id IS NULL AND status = 'pago' THEN amount_cents ELSE 0 END AS paid
               FROM transactions) c ON c.id = t.id
         GROUP BY tp.person_id",
    )?;
    let rows = st.query_map(params![first, last], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            [
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
            ],
        ))
    })?;
    let sums = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(list_people(db)?
        .into_iter()
        .map(|p| {
            let [month_cents, owed_cents, later_cents, total_cents, paid_month_cents] = sums
                .iter()
                .find(|(id, _)| *id == p.id)
                .map_or([0; 5], |(_, v)| *v);
            PersonSummary {
                person_id: p.id,
                name: p.name,
                month_cents,
                owed_cents,
                later_cents,
                total_cents,
                paid_month_cents,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests;
