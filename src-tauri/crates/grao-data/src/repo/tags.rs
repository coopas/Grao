//! Porta de `src/main/repo/tags.ts`.

use super::errors::{AppError, Res};
use super::JsValue;
use crate::db::connection::Db;
use crate::shared::limits::TAG_MAX;
use crate::shared::text::{js_len, js_trim, lower};
use serde::{Deserialize, Serialize};

/// Uma etiqueta em uso e quantos lançamentos a têm.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagUsage {
    pub name: String,
    pub count: i64,
}

struct TagRow {
    id: i64,
    name: String,
}

/// A etiqueta pelo nome, sem diferenciar maiúsculas (inclusive acentuadas): `toLocaleLowerCase('pt-BR')` dos dois
/// lados, em Rust e não no SQL (o `lower()` do SQLite só conhece ASCII). A primeira na ordem da consulta. `name`
/// não tem CHECK de tipo: texto que não é UTF-8 é lido com U+FFFD, como no TS; um blob faz o TS lançar
/// (`toLocaleLowerCase` de um Uint8Array) quando a busca chega nele, e aqui dá `Internal` no mesmo ponto.
fn find(db: &Db, name: &str) -> Res<Option<TagRow>> {
    let key = lower(js_trim(name));
    let mut st = db.conn().prepare("SELECT id, name FROM tags")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let id: i64 = r.get(0)?;
        let tag = TagRow {
            id,
            name: JsValue::at(r, 1)?.into_text(&format!("etiqueta {id}"))?,
        };
        if lower(&tag.name) == key {
            return Ok(Some(tag));
        }
    }
    Ok(None)
}

/// Etiquetas em uso, em ordem alfabética (do SQLite, `COLLATE NOCASE`), com quantos lançamentos cada uma tem.
pub fn list_tags_with_usage(db: &Db) -> Res<Vec<TagUsage>> {
    let mut st = db.conn().prepare(
        "SELECT g.name, COUNT(*) AS count FROM tags g JOIN transaction_tags tt ON tt.tag_id = g.id
     GROUP BY g.id ORDER BY g.name COLLATE NOCASE",
    )?;
    let mut rows = st.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        out.push(TagUsage {
            name: JsValue::at(r, 0)?.into_text("etiqueta")?,
            count: r.get(1)?,
        });
    }
    Ok(out)
}

/// Renomeia em todos os lançamentos. Se o novo nome já é de outra etiqueta, só com `merge`: os lançamentos passam
/// para ela (sem repetir no mesmo lançamento) e a antiga some. Devolve se juntou.
pub fn rename_tag(db: &Db, from: &str, to: &str, merge: bool) -> Res<bool> {
    db.transaction(|| {
        let name = js_trim(to);
        let len = js_len(name);
        if !(1..=TAG_MAX).contains(&len) {
            return Err(AppError::validation(&["nome"]));
        }
        let source = find(db, from)?.ok_or(AppError::NotFound("Etiqueta"))?;
        let target = match find(db, name)? {
            Some(t) if t.id != source.id => t,
            _ => {
                db.run(
                    "UPDATE tags SET name = ? WHERE id = ?",
                    rusqlite::params![name, source.id],
                )?;
                return Ok(false);
            }
        };
        if !merge {
            return Err(AppError::TagExists(target.name));
        }
        db.run(
            "INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id)
       SELECT transaction_id, ? FROM transaction_tags WHERE tag_id = ?",
            [target.id, source.id],
        )?;
        db.run("DELETE FROM transaction_tags WHERE tag_id = ?", [source.id])?;
        db.run("DELETE FROM tags WHERE id = ?", [source.id])?;
        Ok(true)
    })
}

/// Tira a etiqueta de todos os lançamentos (que continuam) e a apaga. Devolve quantos eram.
pub fn remove_tag(db: &Db, name: &str) -> Res<i64> {
    db.transaction(|| {
        let tag = find(db, name)?.ok_or(AppError::NotFound("Etiqueta"))?;
        let r = db.run("DELETE FROM transaction_tags WHERE tag_id = ?", [tag.id])?;
        db.run("DELETE FROM tags WHERE id = ?", [tag.id])?;
        Ok(i64::try_from(r.changes).unwrap_or(i64::MAX))
    })
}

#[cfg(test)]
mod tests;
