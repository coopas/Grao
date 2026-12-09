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
