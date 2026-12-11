//! Porta de `src/main/repo/categories.ts`.

use super::errors::{AppError, Res};
use super::JsValue;
use crate::db::connection::Db;
use crate::shared::text::js_trim;
use crate::shared::types::{Category, CategoryKind};
use crate::shared::validate::validate_category_name;
use rusqlite::{params, OptionalExtension, Row, ToSql};
use serde::{Deserialize, Serialize};

/// O que depende de uma categoria: lançamentos, subcategorias e contas fixas (recorrências, encerradas inclusive).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryUsage {
    pub transactions: i64,
    pub children: i64,
    pub recurrences: i64,
}

/// `Omit<Category, 'id' | 'archived'>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CategoryInput {
    pub name: String,
    pub kind: CategoryKind,
    pub parent_id: Option<i64>,
    pub art_key: Option<String>,
}

/// `Partial<Omit<Category, 'id' | 'kind'>>`: `None` = não mexer; `Some(None)` = `null`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CategoryPatch {
    pub name: Option<String>,
    pub parent_id: Option<Option<i64>>,
    pub art_key: Option<Option<String>>,
    pub archived: Option<bool>,
}

const COLUMNS: &str = "id, name, kind, parent_id, art_key, archived";

/// A linha como o `node:sqlite` a devolve (o `CategoryRow` do TS). `kind` tem CHECK (os dois textos); nome, mãe,
/// arte e `archived` não têm CHECK de tipo e são lidos como o JS os vê ([`JsValue`]): a mãe só tem a chave
/// estrangeira, que um arquivo mexido com as chaves desligadas não respeita.
struct CategoryRow {
    id: i64,
    name: JsValue,
    kind: JsValue,
    parent_id: JsValue,
    art_key: JsValue,
    archived: JsValue,
}

fn read_row(r: &Row) -> rusqlite::Result<CategoryRow> {
    Ok(CategoryRow {
        id: r.get(0)?,
        name: JsValue::at(r, 1)?,
        kind: JsValue::at(r, 2)?,
        parent_id: JsValue::at(r, 3)?,
        art_key: JsValue::at(r, 4)?,
        archived: JsValue::at(r, 5)?,
    })
}

fn kind_text(k: CategoryKind) -> &'static str {
    match k {
        CategoryKind::Despesa => "despesa",
        CategoryKind::Receita => "receita",
    }
}

/// `toCategory`. O que o tipo `Category` não guarda (mãe quebrada, em texto ou em blob; nome ou arte em blob;
/// tipo fora da lista, que só entra com as CHECKs desligadas) vira `Internal`; o TS devolveria o valor cru.
fn to_category(r: CategoryRow) -> Res<Category> {
    let what = format!("categoria {}", r.id);
    let kind = match r.kind.text() {
        Some("despesa") => CategoryKind::Despesa,
        Some("receita") => CategoryKind::Receita,
        _ => return Err(AppError::Internal(format!("{what}: tipo fora da lista"))),
    };
    Ok(Category {
        id: r.id,
        kind,
        parent_id: r.parent_id.to_opt_int(&format!("{what}: mãe"))?,
        archived: r.archived.is_one(),
        name: r.name.into_text(&format!("{what}: nome"))?,
        art_key: r.art_key.into_opt_text(&format!("{what}: arte"))?,
    })
}

/// `listCategories(db)` para as regras de lançamentos e recorrências (validação, nome de reserva de "Repetir todo
/// mês"): id, tipo, `archived` e o nome como `${c.name}` o escreve. Nunca falha por causa de uma coluna sem CHECK
/// (nome, mãe, arte), como o TS, que devolve o valor cru; mãe e arte que o tipo não guarda vêm `None` (nenhuma
/// dessas regras as olha). Uma linha com o tipo fora da lista (só com as CHECKs desligadas) fica de fora: para a
/// validação, categoria ausente e categoria de outro tipo dão o mesmo código 'categoria'.
pub(crate) fn categories_for_validation(db: &Db) -> Res<Vec<Category>> {
    let mut st = db
        .conn()
        .prepare(&format!("SELECT {COLUMNS} FROM categories ORDER BY id"))?;
    let rows = st.query_map([], read_row)?;
    let mut out = Vec::new();
    for r in rows {
        let r = r?;
        let kind = match r.kind.text() {
            Some("despesa") => CategoryKind::Despesa,
            Some("receita") => CategoryKind::Receita,
            _ => continue,
        };
        out.push(Category {
            id: r.id,
            kind,
            parent_id: r.parent_id.to_opt_int("").unwrap_or(None),
            archived: r.archived.is_one(),
            name: super::cards::js_text(&r.name),
            art_key: r.art_key.into_opt_text("").unwrap_or(None),
        });
    }
    Ok(out)
}

/// `db.get(SELECT ... WHERE id = ?)`: a linha ou nada. O id vai como o TS o passa (inclusive a mãe crua de uma
/// linha, que, sendo quebrada, texto ou blob, não acha nada).
fn find_row(db: &Db, id: &dyn ToSql) -> Res<Option<CategoryRow>> {
    Ok(db
        .conn()
        .query_row(
            &format!("SELECT {COLUMNS} FROM categories WHERE id = ?"),
            [id],
            read_row,
        )
        .optional()?)
}

pub fn list_categories(db: &Db) -> Res<Vec<Category>> {
    let mut st = db
        .conn()
        .prepare(&format!("SELECT {COLUMNS} FROM categories ORDER BY id"))?;
    let rows = st.query_map([], read_row)?;
    rows.map(|r| to_category(r?)).collect()
}

/// O `getCategory` do TS antes do `toCategory`: só a existência importa para quem chama.
fn get_row(db: &Db, id: i64) -> Res<CategoryRow> {
    find_row(db, &id)?.ok_or(AppError::NotFound("Categoria"))
}

fn get_category(db: &Db, id: i64) -> Res<Category> {
    to_category(get_row(db, id)?)
}

/// Sobe a cadeia de mães de `start` (inclusive) e diz se passa por `ancestor_id`. Para num ciclo.
fn is_self_or_descendant_of(db: &Db, start: CategoryRow, ancestor_id: i64) -> Res<bool> {
    let mut seen: Vec<i64> = Vec::new();
    let mut cur = Some(start);
    while let Some(c) = cur {
        if seen.contains(&c.id) {
            break;
        }
        if c.id == ancestor_id {
            return Ok(true);
        }
        seen.push(c.id);
        cur = match c.parent_id {
            JsValue::Null => None,
            p => find_row(db, &p)?,
        };
    }
    Ok(false)
}

/// A mãe precisa existir, ser do mesmo tipo e não pode ser a própria categoria nem uma descendente dela. A
/// árvore tem dois níveis: a mãe é uma categoria principal, e quem já tem filhas não ganha mãe.
fn parent_errors(
    db: &Db,
    kind: &str,
    parent_id: Option<i64>,
    self_id: Option<i64>,
) -> Res<Vec<&'static str>> {
    let Some(parent_id) = parent_id else {
        return Ok(Vec::new());
    };
    let pai = || Ok(vec!["pai"]);
    let parent = match find_row(db, &parent_id)? {
        Some(p) if p.kind.text() == Some(kind) => p,
        _ => return pai(),
    };
    // `parent.parent_id !== null`: qualquer valor, mesmo um que não acha mãe nenhuma.
    let parent_has_parent = parent.parent_id != JsValue::Null;
    if let Some(self_id) = self_id {
        if is_self_or_descendant_of(db, parent, self_id)? {
            return pai();
        }
    }
    if parent_has_parent {
        return pai();
    }
    if let Some(self_id) = self_id {
        let has_children = db
            .conn()
            .query_row(
                "SELECT 1 FROM categories WHERE parent_id = ? LIMIT 1",
                [self_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if has_children {
            return pai();
        }
    }
    Ok(Vec::new())
}

pub fn create_category(db: &Db, i: &CategoryInput) -> Res<Category> {
    // O tipo fora da lista (código `pai` no TS) o enum já barrou.
    let mut errors = validate_category_name(&i.name);
    errors.extend(parent_errors(db, kind_text(i.kind), i.parent_id, None)?);
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    let r = db.run(
        "INSERT INTO categories (name, kind, parent_id, art_key) VALUES (?, ?, ?, ?)",
        params![js_trim(&i.name), kind_text(i.kind), i.parent_id, i.art_key],
    )?;
    get_category(db, r.last_insert_rowid)
}

/// Só `name`, `parentId`, `artKey` e `archived`; `kind` não muda. Trabalha sobre a linha crua, como o TS: uma mãe
/// ou uma arte gravada fora do tipo é regravada como está (e a chave estrangeira pode recusar).
pub fn update_category(db: &Db, id: i64, p: &CategoryPatch) -> Res<Category> {
    let current = get_row(db, id)?;
    // Um nome gravado que não é texto (blob) não passa no `isName` do TS: aqui vale como vazio, e dá `nome`.
    let name = match &p.name {
        Some(n) => n.clone(),
        None => current.name.text().unwrap_or("").to_string(),
    };
    let parent_id = match p.parent_id {
        Some(Some(x)) => JsValue::Int(x),
        Some(None) => JsValue::Null,
        None => current.parent_id.clone(),
    };
    let art_key = match &p.art_key {
        Some(Some(a)) => JsValue::Text(a.clone()),
        Some(None) => JsValue::Null,
        None => current.art_key.clone(),
    };
    let archived = p.archived.unwrap_or_else(|| current.archived.is_one());
    // A mãe só é conferida quando muda: um dado antigo fora da regra ainda pode ser renomeado ou arquivado.
    let mut errors = validate_category_name(&name);
    if parent_id != current.parent_id {
        // Mudou, então veio do patch: `null` ou um id inteiro.
        let next = parent_id.to_opt_int("mãe")?;
        errors.extend(parent_errors(
            db,
            current.kind.text().unwrap_or(""),
            next,
            Some(id),
        )?);
    }
    if !errors.is_empty() {
        return Err(AppError::validation(&errors));
    }
    db.run(
        "UPDATE categories SET name = ?, parent_id = ?, art_key = ?, archived = ? WHERE id = ?",
        params![js_trim(&name), parent_id, art_key, i64::from(archived), id],
    )?;
    if parent_id != current.parent_id && parent_id != JsValue::Null {
        // Virou subcategoria: o gasto dela passa a contar na mãe, e o limite dela não teria mais o que medir.
        super::budgets::drop_budget(db, id)?;
    }
    get_category(db, id)
}

/// Arquiva ou restaura numa transação só. Arquivar uma mãe leva as subcategorias junto; restaurar uma
/// subcategoria restaura a mãe também.
pub fn set_category_archived(db: &Db, id: i64, archived: bool) -> Res<()> {
    db.transaction(|| {
        let cat = get_row(db, id)?;
        db.run(
            "UPDATE categories SET archived = ? WHERE id = ?",
            params![i64::from(archived), id],
        )?;
        if archived {
            db.run(
                "UPDATE categories SET archived = 1 WHERE parent_id = ?",
                [id],
            )?;
        } else if cat.parent_id != JsValue::Null {
            db.run(
                "UPDATE categories SET archived = 0 WHERE id = ?",
                [&cat.parent_id],
            )?;
        }
        Ok(())
    })
}

fn count(db: &Db, sql: &str, id: i64) -> Res<i64> {
    Ok(db.conn().query_row(sql, [id], |r| r.get(0))?)
}

/// Quantos lançamentos, subcategorias e contas fixas dependem da categoria.
pub fn category_usage(db: &Db, id: i64) -> Res<CategoryUsage> {
    get_row(db, id)?;
    usage_of(db, id)
}

fn usage_of(db: &Db, id: i64) -> Res<CategoryUsage> {
    Ok(CategoryUsage {
        transactions: count(
            db,
            "SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?",
            id,
        )?,
        children: count(
            db,
            "SELECT COUNT(*) AS n FROM categories WHERE parent_id = ?",
            id,
        )?,
        recurrences: count(
            db,
            "SELECT COUNT(*) AS n FROM recurrences WHERE category_id = ?",
            id,
        )?,
    })
}

/// Sem destino, só apaga a categoria sem uso. Com destino, move lançamentos, filhas e contas fixas para ele.
pub fn remove_category(db: &Db, id: i64, move_to: Option<i64>) -> Res<()> {
    db.transaction(|| {
        let cat = get_row(db, id)?;
        let usage = usage_of(db, id)?;
        match move_to {
            None => {
                if usage.transactions + usage.children + usage.recurrences > 0 {
                    return Err(AppError::CategoryInUse(usage));
                }
            }
            Some(move_to) => {
                // O destino não pode ser a própria categoria nem descendente dela.
                let target = match find_row(db, &move_to)? {
                    Some(t) if t.kind == cat.kind => t,
                    _ => return Err(AppError::InvalidDestination),
                };
                let target_has_parent = target.parent_id != JsValue::Null;
                if is_self_or_descendant_of(db, target, id)? {
                    return Err(AppError::InvalidDestination);
                }
                // Dois níveis: filhas só podem passar para uma categoria principal.
                if usage.children > 0 && target_has_parent {
                    return Err(AppError::InvalidDestination);
                }
                db.run(
                    "UPDATE transactions SET category_id = ? WHERE category_id = ?",
                    [move_to, id],
                )?;
                db.run(
                    "UPDATE categories SET parent_id = ? WHERE parent_id = ?",
                    [move_to, id],
                )?;
                db.run(
                    "UPDATE recurrences SET category_id = ? WHERE category_id = ?",
                    [move_to, id],
                )?;
            }
        }
        db.run("DELETE FROM categories WHERE id = ?", [id])?;
        Ok(())
    })
}

#[cfg(test)]
mod tests;
