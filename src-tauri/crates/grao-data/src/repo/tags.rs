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
mod tests {
    use super::*;
    use crate::repo::test_db::{mem, one};

    /// Um lançamento com as etiquetas dadas (criadas se faltarem, pelo nome exato). Devolve o id.
    fn add(db: &Db, tags: &[&str]) -> i64 {
        db.exec("INSERT OR IGNORE INTO accounts (id, name, type) VALUES (1, 'Conta', 'corrente')")
            .unwrap();
        let tx = db
            .run(
                "INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id) VALUES ('despesa', 'pago', '2026-12-01', 1500, 1, 1)",
                [],
            )
            .unwrap()
            .last_insert_rowid;
        for t in tags {
            db.run("INSERT OR IGNORE INTO tags (name) VALUES (?)", [t])
                .unwrap();
            db.run(
                "INSERT INTO transaction_tags (transaction_id, tag_id) SELECT ?, id FROM tags WHERE name = ?",
                rusqlite::params![tx, t],
            )
            .unwrap();
        }
        tx
    }

    fn tags_of(db: &Db, tx: i64) -> Vec<String> {
        let mut st = db
            .conn()
            .prepare("SELECT g.name FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.transaction_id = ? ORDER BY g.name")
            .unwrap();
        let names = st.query_map([tx], |r| r.get(0)).unwrap();
        names.map(Result::unwrap).collect()
    }

    fn usage(db: &Db) -> Vec<(String, i64)> {
        list_tags_with_usage(db)
            .unwrap()
            .into_iter()
            .map(|t| (t.name, t.count))
            .collect()
    }

    fn u(list: &[(&str, i64)]) -> Vec<(String, i64)> {
        list.iter().map(|(n, c)| (n.to_string(), *c)).collect()
    }

    #[test]
    fn lista_as_em_uso_em_ordem_sem_diferenciar_maiusculas() {
        let db = mem();
        add(&db, &["casa", "Viagem"]);
        add(&db, &["casa", "Água"]);
        add(&db, &[]);
        db.exec("INSERT INTO tags (name) VALUES ('sobra')").unwrap(); // sem uso: não aparece
        assert_eq!(usage(&db), u(&[("casa", 2), ("Viagem", 1), ("Água", 1)]));
    }

    #[test]
    fn renomear_para_nome_de_outra_so_com_merge() {
        let db = mem();
        let t1 = add(&db, &["casa", "Mercado"]);
        let t2 = add(&db, &["casa"]);
        let t3 = add(&db, &["Mercado"]);
        assert!(matches!(
            rename_tag(&db, "casa", " mercado ", false),
            Err(AppError::TagExists(n)) if n == "Mercado"
        ));
        assert_eq!(usage(&db), u(&[("casa", 2), ("Mercado", 2)]));
        assert!(rename_tag(&db, "CASA", "MERCADO", true).unwrap());
        assert_eq!(usage(&db), u(&[("Mercado", 3)]));
        for t in [t1, t2, t3] {
            assert_eq!(tags_of(&db, t), ["Mercado"]);
        }
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM tags"), 1);
        // Renomear para o próprio nome (só maiúsculas): não junta.
        assert!(!rename_tag(&db, "mercado", "MERCADO", false).unwrap());
        assert_eq!(usage(&db), u(&[("MERCADO", 3)]));
    }

    #[test]
    fn etiqueta_e_achada_sem_diferenciar_acentuada_maiuscula() {
        let db = mem();
        add(&db, &["água", "Ímã"]);
        add(&db, &["Ações"]);
        assert!(!rename_tag(&db, " ÁGUA ", "Agua", false).unwrap());
        // NOCASE só dobra ASCII: "Ç" (0xC3) vem depois de "g".
        assert_eq!(usage(&db), u(&[("Agua", 1), ("Ações", 1), ("Ímã", 1)]));
        // `lower` do pt-BR dos dois lados: "AÇÕES" acha "Ações".
        assert!(matches!(
            rename_tag(&db, "ímã", "AÇÕES", false),
            Err(AppError::TagExists(n)) if n == "Ações"
        ));
        assert_eq!(remove_tag(&db, "ÍMÃ").unwrap(), 1);
        assert_eq!(usage(&db), u(&[("Agua", 1), ("Ações", 1)]));
    }

    #[test]
    fn nome_invalido_e_etiqueta_que_nao_existe() {
        let db = mem();
        add(&db, &["casa"]);
        let long = "x".repeat(41);
        let emoji = "😀".repeat(21); // 42 unidades UTF-16
        for bad in ["", "   ", long.as_str(), emoji.as_str()] {
            assert!(
                matches!(rename_tag(&db, "casa", bad, false), Err(AppError::Validation(c)) if c == ["nome"]),
                "{bad:?}"
            );
        }
        // O nome é conferido antes de procurar a etiqueta.
        assert!(matches!(
            rename_tag(&db, "nada", "", false),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            rename_tag(&db, "nada", "algo", false),
            Err(AppError::NotFound("Etiqueta"))
        ));
        assert!(matches!(
            remove_tag(&db, "nada"),
            Err(AppError::NotFound("Etiqueta"))
        ));
        // 20 emojis = 40 unidades: cabe.
        assert!(!rename_tag(&db, "casa", &"😀".repeat(20), false).unwrap());
    }

    #[test]
    fn excluir_tira_dos_lancamentos_e_devolve_quantos_eram() {
        let db = mem();
        let t1 = add(&db, &["casa", "mês"]);
        let t2 = add(&db, &["casa"]);
        assert_eq!(remove_tag(&db, "Casa").unwrap(), 2);
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM transactions"), 2);
        assert_eq!(tags_of(&db, t1), ["mês"]);
        assert!(tags_of(&db, t2).is_empty());
        assert_eq!(usage(&db), u(&[("mês", 1)]));
    }

    // Os esperados saíram do TS (`src/main/repo/tags.ts` rodado sobre as mesmas linhas).
    #[test]
    fn nome_que_nao_e_utf8_ou_e_blob_le_como_no_ts() {
        let db = mem();
        let tx = add(&db, &["b"]);
        db.exec("INSERT INTO tags (id, name) VALUES (5, CAST(X'41FF' AS TEXT))")
            .unwrap();
        db.run("INSERT INTO transaction_tags VALUES (?, 5)", [tx])
            .unwrap();
        // TS: não acha → NotFoundError; a lista traz "A�".
        assert!(matches!(
            remove_tag(&db, "nada"),
            Err(AppError::NotFound("Etiqueta"))
        ));
        assert_eq!(usage(&db), u(&[("A\u{FFFD}", 1), ("b", 1)]));
        // TS: "a�" acha a etiqueta e renomeia.
        assert!(!rename_tag(&db, "a\u{FFFD}", "Z", false).unwrap());
        assert_eq!(
            one::<String>(&db, "SELECT hex(name) FROM tags WHERE id = 5"),
            "5A"
        );
        // Blob: o TS lança ao chegar nele (TypeError) e lista um Uint8Array; o que vem antes ainda é achado.
        db.exec("INSERT INTO tags (id, name) VALUES (9, X'43')")
            .unwrap();
        db.run("INSERT INTO transaction_tags VALUES (?, 9)", [tx])
            .unwrap();
        assert_eq!(remove_tag(&db, "B").unwrap(), 1);
        assert!(matches!(
            remove_tag(&db, "nada"),
            Err(AppError::Internal(_))
        ));
        assert!(matches!(
            list_tags_with_usage(&db),
            Err(AppError::Internal(_))
        ));
    }
}
