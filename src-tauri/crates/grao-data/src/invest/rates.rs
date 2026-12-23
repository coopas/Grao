//! As taxas do CDI (série 4389 do SGS, Banco Central: % a.a., base 252). Este módulo não vai à rede: diz o que falta
//! buscar ([`needed_ranges`]), confere e grava o que a casca trouxe ([`store_payload`]) e conta a situação
//! ([`status`]). Uma resposta ruim, vazia ou incompleta nunca apaga o que já está guardado.

use super::store::{Book, Mode};
use crate::core::di::{di_day_before, parse_annual, Series, CALENDAR_VERSION};
use crate::db::connection::Db;
use crate::repo::Res;
use crate::shared::dates::{add_days, add_months, is_iso_date};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

/// A série do CDI anualizado, base 252, no SGS.
pub const CDI: i64 = 4389;
pub const UNIT: &str = "PCT_AA_252";
pub const SOURCE: &str = "BCB/SGS";
/// Quantos dias úteis já guardados são conferidos de novo a cada busca (correções do Banco Central).
const REVISIT: usize = 10;
/// Intervalos por busca: buracos antigos além destes ficam para a próxima.
const MAX_RANGES: usize = 6;

/// Por que uma resposta foi recusada (nada foi gravado).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BadPayload {
    /// Não é a lista de `{ data, valor }` (HTML, texto, outro formato).
    Shape,
    /// Data que não existe ou fora do intervalo pedido.
    Date,
    /// Taxa ilegível, negativa ou absurda.
    Value,
    /// A mesma data com duas taxas.
    Conflict,
}

/// O que mudou com uma busca.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stored {
    pub added: usize,
    pub revised: usize,
    /// A primeira data que mudou: as estimativas valem de novo a partir dela.
    pub first_changed: Option<String>,
}

/// `(data, milionésimos de ponto)` de todas as taxas guardadas a partir de `from`.
pub fn annual_from(db: &Db, from: &str) -> Res<BTreeMap<String, i64>> {
    let mut st = db
        .conn()
        .prepare("SELECT date, value FROM market_rates WHERE series = ? AND date >= ?")?;
    let rows = st.query_map(params![CDI, from], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (date, value) = row?;
        // Uma linha ilegível (arquivo mexido) vale como taxa que falta, nunca como zero.
        if let Some(v) = parse_annual(&value) {
            out.insert(date, v);
        }
    }
    Ok(out)
}

/// A última taxa guardada antes de `today`: `(data, milionésimos de ponto)`.
pub fn last_before(db: &Db, today: &str) -> Res<Option<(String, i64)>> {
    let row: Option<(String, String)> = db
        .conn()
        .query_row(
            "SELECT date, value FROM market_rates WHERE series = ? AND date < ? ORDER BY date DESC LIMIT 1",
            params![CDI, today],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.and_then(|(d, v)| parse_annual(&v).map(|v| (d, v))))
}

/// O primeiro dia de que alguma caixinha do CDI precisa.
pub fn first_needed(book: &Book) -> Option<String> {
    book.profiles
        .iter()
        .filter(|p| p.mode == Mode::Cdi)
        .flat_map(|p| book.lots_of(p.account_id))
        .map(|l| l.yield_start.clone())
        .min()
}

/// O que buscar agora: `[de, até]`, com no máximo dez anos cada. Vazio sem nenhuma aplicação pelo CDI. Os dez últimos
/// dias úteis guardados entram sempre (correções); os buracos antigos, cada um no seu intervalo.
pub fn needed_ranges(db: &Db, today: &str) -> Res<Vec<(String, String)>> {
    let Some(first) = first_needed(&Book::load(db)?).filter(|f| f.as_str() <= today) else {
        return Ok(Vec::new());
    };
    let annual = annual_from(db, &first)?;
    let missing = Series::new(&annual, &first, today).missing(&first, today);
    // De onde rever: dez taxas antes da última guardada (sem nenhuma, do começo).
    let revisit = annual
        .keys()
        .rev()
        .nth(REVISIT - 1)
        .cloned()
        .unwrap_or_else(|| first.clone());
    let mut ranges: Vec<(String, String)> = Vec::new();
    for d in missing.iter().filter(|d| **d < revisit) {
        match ranges.last_mut() {
            // Dias úteis seguidos (com fim de semana ou feriado no meio) são um buraco só.
            Some((_, to)) if di_day_before(d) == *to => *to = d.clone(),
            _ => ranges.push((d.clone(), d.clone())),
        }
    }
    ranges.truncate(MAX_RANGES - 1);
    ranges.push((revisit, today.to_string()));
    let mut out = Vec::new();
    for (mut from, to) in ranges {
        while from <= to {
            let limit = add_days(&add_months(&from, 120), -1);
            let end = if limit < to { limit } else { to.clone() };
            let next = add_days(&end, 1);
            out.push((from, end));
            from = next;
        }
    }
    Ok(out)
}

/// `02/01/2025` → `2025-01-02`.
fn sgs_date(text: &str) -> Option<String> {
    let mut p = text.split('/');
    let (d, m, y) = (p.next()?, p.next()?, p.next()?);
    let iso = format!("{y}-{m}-{d}");
    (p.next().is_none() && is_iso_date(&iso)).then_some(iso)
}

/// Confere a resposta inteira antes de gravar qualquer coisa: a lista de `{ data, valor }`, as datas dentro do
/// intervalo pedido, as taxas em texto decimal; duplicata igual não faz mal, diferente recusa tudo.
pub fn parse_payload(
    body: &str,
    from: &str,
    to: &str,
) -> Result<BTreeMap<String, String>, BadPayload> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(body) else {
        return Err(BadPayload::Shape);
    };
    let mut out: BTreeMap<String, String> = BTreeMap::new();
    for item in &items {
        let (Some(date), Some(value)) = (item["data"].as_str(), item["valor"].as_str()) else {
            return Err(BadPayload::Shape);
        };
        let date = sgs_date(date)
            .filter(|d| d.as_str() >= from && d.as_str() <= to)
            .ok_or(BadPayload::Date)?;
        let rate = parse_annual(value).ok_or(BadPayload::Value)?;
        if let Some(old) = out.get(&date) {
            if parse_annual(old) != Some(rate) {
                return Err(BadPayload::Conflict);
            }
        }
        out.insert(date, value.to_string());
    }
    Ok(out)
}

/// Grava as taxas de uma resposta conferida, numa transação: as novas entram, as corrigidas guardam a antiga no
/// histórico e ganham uma revisão, as iguais ficam como estão.
pub fn store_rates(db: &Db, rates: &BTreeMap<String, String>) -> Res<Stored> {
    db.transaction(|| {
        let mut out = Stored::default();
        for (date, value) in rates {
            let old: Option<(String, i64)> = db
                .conn()
                .query_row(
                    "SELECT value, revision FROM market_rates WHERE series = ? AND date = ?",
                    params![CDI, date],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            match old {
                Some((v, _)) if parse_annual(&v) == parse_annual(value) => continue,
                Some((_, revision)) => {
                    db.run(
                        "INSERT INTO market_rate_history (series, date, revision, value, fetched_at, replaced_at)
               SELECT series, date, revision, value, fetched_at, strftime('%Y-%m-%dT%H:%M:%SZ', 'now') FROM market_rates WHERE series = ? AND date = ?",
                        params![CDI, date],
                    )?;
                    db.run(
                        "UPDATE market_rates SET value = ?, revision = ?, source = ?, fetched_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE series = ? AND date = ?",
                        params![value, revision + 1, SOURCE, CDI, date],
                    )?;
                    out.revised += 1;
                }
                None => {
                    db.run(
                        "INSERT INTO market_rates (series, date, value, unit, source, fetched_at, revision)
               VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 1)",
                        params![CDI, date, value, UNIT, SOURCE],
                    )?;
                    out.added += 1;
                }
            }
            if out.first_changed.is_none() {
                out.first_changed = Some(date.clone());
            }
        }
        Ok(out)
    })
}

/// [`parse_payload`] e [`store_rates`].
pub fn store_payload(db: &Db, body: &str, from: &str, to: &str) -> Res<Result<Stored, BadPayload>> {
    match parse_payload(body, from, to) {
        Ok(rates) => Ok(Ok(store_rates(db, &rates)?)),
        Err(why) => Ok(Err(why)),
    }
}

/// Uma busca terminou bem (mesmo sem taxa nova): a hora dela.
pub fn mark_checked(db: &Db) -> Res<()> {
    db.run(
        "INSERT INTO market_checks (series, checked_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
       ON CONFLICT (series) DO UPDATE SET checked_at = excluded.checked_at",
        [CDI],
    )?;
    Ok(())
}

/// A situação das taxas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RatesStatus {
    pub series: i64,
    pub unit: &'static str,
    pub source: &'static str,
    pub calendar_version: &'static str,
    /// Alguma caixinha usa o CDI.
    pub needed: bool,
    pub first_needed: Option<String>,
    /// A data da última taxa guardada.
    pub last_rate_date: Option<String>,
    /// A última taxa, em % a.a., como publicada.
    pub last_rate_pct: Option<String>,
    /// Quando a última busca deu certo (UTC). Não é o dia até onde o dinheiro rendeu.
    pub fetched_at: Option<String>,
    /// Os dias úteis sem taxa, de `first_needed` até ontem.
    pub missing_dates: Vec<String>,
}

pub fn status(db: &Db, today: &str) -> Res<RatesStatus> {
    let first = first_needed(&Book::load(db)?);
    let last: Option<(String, String)> = db
        .conn()
        .query_row(
            "SELECT date, value FROM market_rates WHERE series = ? ORDER BY date DESC LIMIT 1",
            [CDI],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let fetched_at = db
        .conn()
        .query_row(
            "SELECT checked_at FROM market_checks WHERE series = ?",
            [CDI],
            |r| r.get(0),
        )
        .optional()?;
    let missing_dates = match &first {
        Some(f) if f.as_str() < today => {
            Series::new(&annual_from(db, f)?, f, today).missing(f, today)
        }
        _ => Vec::new(),
    };
    let (last_rate_date, last_rate_pct) = last.unzip();
    Ok(RatesStatus {
        series: CDI,
        unit: UNIT,
        source: SOURCE,
        calendar_version: CALENDAR_VERSION,
        needed: first.is_some(),
        first_needed: first,
        last_rate_date,
        last_rate_pct,
        fetched_at,
        missing_dates,
    })
}

/// Uma taxa guardada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rate {
    pub date: String,
    pub annual_pct: String,
    pub revision: i64,
}

/// As taxas guardadas em `[from, to]`.
pub fn list(db: &Db, from: &str, to: &str) -> Res<Vec<Rate>> {
    let mut st = db.conn().prepare(
        "SELECT date, value, revision FROM market_rates WHERE series = ? AND date BETWEEN ? AND ? ORDER BY date",
    )?;
    let rows = st.query_map(params![CDI, from, to], |r| {
        Ok(Rate {
            date: r.get(0)?,
            annual_pct: r.get(1)?,
            revision: r.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
