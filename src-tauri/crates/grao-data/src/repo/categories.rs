//! Porta de `src/main/repo/categories.ts`.

use super::errors::{AppError, Res};
use super::is_one;
use crate::db::connection::Db;
use crate::shared::text::js_trim;
use crate::shared::types::{Category, CategoryKind};
use crate::shared::validate::validate_category_name;
use rusqlite::types::Value;
use rusqlite::{params, OptionalExtension, Row};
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

/// A linha como o SQLite a devolve (o `CategoryRow` do TS).
struct CategoryRow {
    id: i64,
    name: String,
    kind: String,
    parent_id: Option<i64>,
    art_key: Option<String>,
    archived: Value,
}

fn read_row(r: &Row) -> rusqlite::Result<CategoryRow> {
    Ok(CategoryRow {
        id: r.get(0)?,
        name: r.get(1)?,
        kind: r.get(2)?,
        parent_id: r.get(3)?,
        art_key: r.get(4)?,
        archived: r.get(5)?,
    })
}

fn kind_text(k: CategoryKind) -> &'static str {
    match k {
        CategoryKind::Despesa => "despesa",
        CategoryKind::Receita => "receita",
    }
}

fn to_category(r: CategoryRow) -> Res<Category> {
    let kind = match r.kind.as_str() {
        "despesa" => CategoryKind::Despesa,
        "receita" => CategoryKind::Receita,
        other => {
            return Err(AppError::Internal(format!(
                "categoria {}: tipo desconhecido “{other}”",
                r.id
            )))
        }
    };
    Ok(Category {
        id: r.id,
        name: r.name,
        kind,
        parent_id: r.parent_id,
        art_key: r.art_key,
        archived: is_one(&r.archived),
    })
}

/// `db.get(SELECT ... WHERE id = ?)`: a linha ou nada.
fn find_row(db: &Db, id: i64) -> Res<Option<CategoryRow>> {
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

fn get_category(db: &Db, id: i64) -> Res<Category> {
    to_category(find_row(db, id)?.ok_or(AppError::NotFound("Categoria"))?)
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
            None => None,
            Some(p) => find_row(db, p)?,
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
    let parent = match find_row(db, parent_id)? {
        Some(p) if p.kind == kind => p,
        _ => return pai(),
    };
    let parent_parent = parent.parent_id;
    if let Some(self_id) = self_id {
        if is_self_or_descendant_of(db, parent, self_id)? {
            return pai();
        }
    }
    if parent_parent.is_some() {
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

/// Só `name`, `parentId`, `artKey` e `archived`; `kind` não muda.
pub fn update_category(db: &Db, id: i64, p: &CategoryPatch) -> Res<Category> {
    let current = get_category(db, id)?;
    let name = p.name.clone().unwrap_or(current.name);
    let parent_id = p.parent_id.unwrap_or(current.parent_id);
    let art_key = p.art_key.clone().unwrap_or(current.art_key);
    let archived = p.archived.unwrap_or(current.archived);
    // A mãe só é conferida quando muda: um dado antigo fora da regra ainda pode ser renomeado ou arquivado.
    let mut errors = validate_category_name(&name);
    if parent_id != current.parent_id {
        errors.extend(parent_errors(
            db,
            kind_text(current.kind),
            parent_id,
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
    get_category(db, id)
}

/// Arquiva ou restaura numa transação só. Arquivar uma mãe leva as subcategorias junto; restaurar uma
/// subcategoria restaura a mãe também.
pub fn set_category_archived(db: &Db, id: i64, archived: bool) -> Res<()> {
    db.transaction(|| {
        let cat = get_category(db, id)?;
        db.run(
            "UPDATE categories SET archived = ? WHERE id = ?",
            params![i64::from(archived), id],
        )?;
        if archived {
            db.run(
                "UPDATE categories SET archived = 1 WHERE parent_id = ?",
                [id],
            )?;
        } else if let Some(parent) = cat.parent_id {
            db.run("UPDATE categories SET archived = 0 WHERE id = ?", [parent])?;
        }
        Ok(())
    })
}

fn count(db: &Db, sql: &str, id: i64) -> Res<i64> {
    Ok(db.conn().query_row(sql, [id], |r| r.get(0))?)
}

/// Quantos lançamentos, subcategorias e contas fixas dependem da categoria.
pub fn category_usage(db: &Db, id: i64) -> Res<CategoryUsage> {
    get_category(db, id)?;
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
        let cat = get_category(db, id)?;
        let usage = usage_of(db, id)?;
        match move_to {
            None => {
                if usage.transactions + usage.children + usage.recurrences > 0 {
                    return Err(AppError::CategoryInUse(usage));
                }
            }
            Some(move_to) => {
                // O destino não pode ser a própria categoria nem descendente dela.
                let target = match find_row(db, move_to)? {
                    Some(t) if t.kind == kind_text(cat.kind) => t,
                    _ => return Err(AppError::InvalidDestination),
                };
                let target_parent = target.parent_id;
                if is_self_or_descendant_of(db, target, id)? {
                    return Err(AppError::InvalidDestination);
                }
                // Dois níveis: filhas só podem passar para uma categoria principal.
                if usage.children > 0 && target_parent.is_some() {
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
mod tests {
    use super::*;
    use crate::repo::test_db::{mem, one};

    const MERCADO: i64 = 1;
    const RESTAURANTE: i64 = 2;

    fn salario(db: &Db) -> i64 {
        one(
            db,
            "SELECT id FROM categories WHERE name = 'Salário' AND kind = 'receita'",
        )
    }

    fn cat(db: &Db, name: &str, parent_id: Option<i64>) -> Category {
        create_category(
            db,
            &CategoryInput {
                name: name.into(),
                kind: CategoryKind::Despesa,
                parent_id,
                art_key: None,
            },
        )
        .unwrap()
    }

    fn by_id(db: &Db, id: i64) -> Category {
        list_categories(db)
            .unwrap()
            .into_iter()
            .find(|c| c.id == id)
            .unwrap()
    }

    /// Uma conta e um lançamento pago na categoria `category_id`.
    fn spend(db: &Db, category_id: i64) {
        db.exec("INSERT OR IGNORE INTO accounts (id, name, type) VALUES (1, 'Conta', 'corrente')")
            .unwrap();
        db.run(
            "INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id) VALUES ('despesa', 'pago', '2026-12-01', 1500, 1, ?)",
            [category_id],
        )
        .unwrap();
    }

    fn recurring(db: &Db, category_id: i64) {
        db.exec("INSERT OR IGNORE INTO accounts (id, name, type) VALUES (1, 'Conta', 'corrente')")
            .unwrap();
        db.run(
            "INSERT INTO recurrences (kind, account_id, category_id, description, unit, every, start_date) VALUES ('despesa', 1, ?, 'Feira', 'semana', 1, '2026-12-10')",
            [category_id],
        )
        .unwrap();
    }

    fn validation(r: Res<Category>) -> Vec<String> {
        match r {
            Err(AppError::Validation(c)) => c,
            other => panic!("esperava Validation, veio {other:?}"),
        }
    }

    #[test]
    fn lista_as_32_do_seed_e_cria_com_nome_aparado() {
        let db = mem();
        let all = list_categories(&db).unwrap();
        assert_eq!(all.len(), 32);
        assert_eq!(
            all[0],
            Category {
                id: 1,
                name: "Mercado".into(),
                kind: CategoryKind::Despesa,
                parent_id: None,
                art_key: Some("categorias/mercado".into()),
                archived: false
            }
        );
        let c = create_category(
            &db,
            &CategoryInput {
                name: " Feira ".into(),
                kind: CategoryKind::Despesa,
                parent_id: Some(MERCADO),
                art_key: Some("categorias/mercado".into()),
            },
        )
        .unwrap();
        assert_eq!(
            (c.id, c.name.as_str(), c.parent_id),
            (33, "Feira", Some(MERCADO))
        );
        let bad = CategoryInput {
            name: " ".into(),
            kind: CategoryKind::Despesa,
            parent_id: Some(9999),
            art_key: None,
        };
        assert_eq!(validation(create_category(&db, &bad)), ["nome", "pai"]);
        let other_kind = CategoryInput {
            name: "x".into(),
            kind: CategoryKind::Receita,
            parent_id: Some(MERCADO),
            art_key: None,
        };
        assert_eq!(validation(create_category(&db, &other_kind)), ["pai"]);
        // Dois níveis: sob uma subcategoria, não.
        let neta = CategoryInput {
            name: "Neta".into(),
            kind: CategoryKind::Despesa,
            parent_id: Some(c.id),
            art_key: None,
        };
        assert_eq!(validation(create_category(&db, &neta)), ["pai"]);
    }

    #[test]
    fn arquivar_a_mae_leva_as_filhas_e_restaurar_a_filha_traz_a_mae() {
        let db = mem();
        let a = cat(&db, "A", Some(MERCADO));
        let b = cat(&db, "B", Some(MERCADO));
        set_category_archived(&db, MERCADO, true).unwrap();
        let archived = |db: &Db| [MERCADO, a.id, b.id].map(|id| by_id(db, id).archived);
        assert_eq!(archived(&db), [true, true, true]);
        set_category_archived(&db, a.id, false).unwrap();
        assert_eq!(archived(&db), [false, false, true]);
        // Restaurar a mãe não traz as filhas.
        set_category_archived(&db, MERCADO, false).unwrap();
        assert_eq!(archived(&db), [false, false, true]);
        assert!(matches!(
            set_category_archived(&db, 99_999, true),
            Err(AppError::NotFound("Categoria"))
        ));
    }

    #[test]
    fn excluir_em_uso_sem_destino_devolve_a_contagem() {
        let db = mem();
        spend(&db, MERCADO);
        match remove_category(&db, MERCADO, None) {
            Err(AppError::CategoryInUse(u)) => assert_eq!(
                u,
                CategoryUsage {
                    transactions: 1,
                    children: 0,
                    recurrences: 0
                }
            ),
            other => panic!("{other:?}"),
        }
        let filha = cat(&db, "Filha", Some(RESTAURANTE));
        recurring(&db, RESTAURANTE);
        let usage = CategoryUsage {
            transactions: 0,
            children: 1,
            recurrences: 1,
        };
        assert_eq!(category_usage(&db, RESTAURANTE).unwrap(), usage);
        assert!(
            matches!(remove_category(&db, RESTAURANTE, None), Err(AppError::CategoryInUse(u)) if u == usage)
        );
        assert_eq!(list_categories(&db).unwrap().len(), 33);
        assert_eq!(by_id(&db, filha.id).parent_id, Some(RESTAURANTE));
        assert!(matches!(
            category_usage(&db, 9999),
            Err(AppError::NotFound("Categoria"))
        ));
        // Sem uso: apaga sem destino.
        let vazia = cat(&db, "Vazia", None);
        remove_category(&db, vazia.id, None).unwrap();
        assert_eq!(list_categories(&db).unwrap().len(), 33);
    }

    #[test]
    fn excluir_com_mover_leva_lancamentos_filhas_e_contas_fixas() {
        let db = mem();
        spend(&db, MERCADO);
        recurring(&db, MERCADO);
        let filha = cat(&db, "Filha", Some(MERCADO));
        remove_category(&db, MERCADO, Some(RESTAURANTE)).unwrap();
        assert_eq!(
            one::<i64>(&db, "SELECT category_id FROM transactions"),
            RESTAURANTE
        );
        assert_eq!(
            one::<i64>(&db, "SELECT category_id FROM recurrences"),
            RESTAURANTE
        );
        assert_eq!(by_id(&db, filha.id).parent_id, Some(RESTAURANTE));
        assert_eq!(
            one::<i64>(&db, "SELECT COUNT(*) FROM categories WHERE id = 1"),
            0
        );
        // O lançamento movido não ganha `updated_at` novo: o TS não marca.
        assert_eq!(
            one::<i64>(
                &db,
                "SELECT COUNT(*) FROM transactions WHERE updated_at = created_at"
            ),
            1
        );
        // Sem filhas, os lançamentos podem ir para uma subcategoria.
        spend(&db, 3);
        remove_category(&db, 3, Some(filha.id)).unwrap();
        assert_eq!(
            one::<i64>(
                &db,
                "SELECT category_id FROM transactions ORDER BY id DESC LIMIT 1"
            ),
            filha.id
        );
    }

    #[test]
    fn destino_de_outro_tipo_a_propria_ou_uma_filha_e_invalido() {
        let db = mem();
        spend(&db, MERCADO);
        let filha = cat(&db, "Filha", Some(MERCADO));
        let sub = cat(&db, "Sub de restaurante", Some(RESTAURANTE));
        let before = list_categories(&db).unwrap();
        for dest in [salario(&db), MERCADO, filha.id, 99_999, sub.id] {
            assert!(
                matches!(
                    remove_category(&db, MERCADO, Some(dest)),
                    Err(AppError::InvalidDestination)
                ),
                "destino {dest}"
            );
        }
        // Neta (árvore de três níveis, só em dado antigo).
        db.run(
            "INSERT INTO categories (name, kind, parent_id) VALUES ('Neta', 'despesa', ?)",
            [filha.id],
        )
        .unwrap();
        let neta = one::<i64>(&db, "SELECT MAX(id) FROM categories");
        assert!(matches!(
            remove_category(&db, MERCADO, Some(neta)),
            Err(AppError::InvalidDestination)
        ));
        assert_eq!(list_categories(&db).unwrap()[..before.len()], before[..]);
        assert_eq!(
            one::<i64>(&db, "SELECT category_id FROM transactions"),
            MERCADO
        );
        assert!(matches!(
            remove_category(&db, 99_999, Some(MERCADO)),
            Err(AppError::NotFound("Categoria"))
        ));
    }

    #[test]
    fn a_mae_so_e_conferida_quando_muda() {
        let db = mem();
        let filha = cat(&db, "Filha", Some(MERCADO));
        // Dado antigo fora da regra: neta sob a filha.
        db.run(
            "INSERT INTO categories (name, kind, parent_id) VALUES ('Neta', 'despesa', ?)",
            [filha.id],
        )
        .unwrap();
        let neta = one::<i64>(&db, "SELECT MAX(id) FROM categories");
        let renamed = update_category(
            &db,
            neta,
            &CategoryPatch {
                name: Some("Neta velha".into()),
                parent_id: Some(Some(filha.id)),
                archived: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            (renamed.name.as_str(), renamed.parent_id, renamed.archived),
            ("Neta velha", Some(filha.id), true)
        );
        let p = |parent: Option<i64>| CategoryPatch {
            parent_id: Some(parent),
            ..Default::default()
        };
        // Mudando, confere: a própria, uma descendente, uma subcategoria, quem tem filhas, outro tipo, inexistente.
        assert_eq!(
            validation(update_category(&db, filha.id, &p(Some(filha.id)))),
            ["pai"]
        );
        assert_eq!(
            validation(update_category(&db, MERCADO, &p(Some(filha.id)))),
            ["pai"]
        );
        assert_eq!(
            validation(update_category(&db, RESTAURANTE, &p(Some(filha.id)))),
            ["pai"]
        );
        assert_eq!(
            validation(update_category(&db, MERCADO, &p(Some(RESTAURANTE)))),
            ["pai"]
        );
        assert_eq!(
            validation(update_category(&db, RESTAURANTE, &p(Some(salario(&db))))),
            ["pai"]
        );
        assert_eq!(
            validation(update_category(&db, RESTAURANTE, &p(Some(9999)))),
            ["pai"]
        );
        let np = CategoryPatch {
            name: Some("".into()),
            parent_id: Some(Some(9999)),
            ..Default::default()
        };
        assert_eq!(
            validation(update_category(&db, RESTAURANTE, &np)),
            ["nome", "pai"]
        );
        // Mudanças válidas: mãe nova, sem mãe, arte apagada; `kind` não muda.
        let f = update_category(&db, filha.id, &p(Some(RESTAURANTE)));
        assert!(
            matches!(f, Err(AppError::Validation(_))),
            "filha tem a neta: não ganha mãe"
        );
        let solta = cat(&db, "Solta", None);
        assert_eq!(
            update_category(&db, solta.id, &p(Some(RESTAURANTE)))
                .unwrap()
                .parent_id,
            Some(RESTAURANTE)
        );
        assert_eq!(
            update_category(&db, solta.id, &p(None)).unwrap().parent_id,
            None
        );
        let sem_arte = update_category(
            &db,
            MERCADO,
            &CategoryPatch {
                art_key: Some(None),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            (sem_arte.art_key, sem_arte.kind),
            (None, CategoryKind::Despesa)
        );
        assert!(matches!(
            update_category(&db, 9999, &CategoryPatch::default()),
            Err(AppError::NotFound("Categoria"))
        ));
    }
}
