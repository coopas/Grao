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
/// Uma linha gravada como num arquivo mexido à mão (sem chaves estrangeiras nem CHECKs).
fn raw(db: &Db, sql: &str) {
    db.exec(&format!(
        "PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON; {sql}; PRAGMA ignore_check_constraints = OFF; PRAGMA foreign_keys = ON"
    ))
    .unwrap();
}

// Os esperados destes testes saíram do TS (`src/main/repo/categories.ts` rodado sobre as mesmas linhas).

#[test]
fn mae_gravada_fora_do_tipo_segue_como_no_ts() {
    for value in ["1.5", "'abc'", "X'01'"] {
        let db = mem();
        raw(&db, &format!("INSERT INTO categories (id, name, kind, parent_id) VALUES (40, 'Odd', 'despesa', {value})"));
        raw(&db, "INSERT INTO categories (id, name, kind, parent_id) VALUES (41, 'Filha', 'despesa', 40)");
        // TS: a lista traz a mãe crua (1.5, "abc", Uint8Array); `Category.parent_id` não guarda.
        assert!(
            matches!(list_categories(&db), Err(AppError::Internal(_))),
            "{value}"
        );
        // TS: renomear regrava a mãe como está, e a chave estrangeira recusa.
        let rename = CategoryPatch {
            name: Some("Odd2".into()),
            ..Default::default()
        };
        assert!(
            matches!(update_category(&db, 40, &rename), Err(AppError::Sqlite(ref e)) if crate::db::connection::error_message(e) == "FOREIGN KEY constraint failed"),
            "{value}"
        );
        let to = |p: Option<i64>| CategoryPatch {
            parent_id: Some(p),
            ..Default::default()
        };
        // TS: ['pai'] (ela tem filha); sob ela, ['pai'] (a mãe dela não é null).
        assert_eq!(validation(update_category(&db, 40, &to(Some(2)))), ["pai"]);
        let under = CategoryInput {
            name: "N".into(),
            kind: CategoryKind::Despesa,
            parent_id: Some(40),
            art_key: None,
        };
        assert_eq!(validation(create_category(&db, &under)), ["pai"]);
        assert_eq!(validation(update_category(&db, 3, &to(Some(40)))), ["pai"]);
        // TS: arquivar, restaurar (procura a mãe crua: nada) e contar funcionam.
        set_category_archived(&db, 40, true).unwrap();
        set_category_archived(&db, 40, false).unwrap();
        assert_eq!(
            category_usage(&db, 40).unwrap(),
            CategoryUsage {
                transactions: 0,
                children: 1,
                recurrences: 0
            }
        );
        // TS: ela serve de destino (sem filhas para mover, ou sendo a própria cadeia que não sobe).
        remove_category(&db, 1, Some(40)).unwrap();
        remove_category(&db, 41, Some(40)).unwrap();
        assert_eq!(
            one::<String>(
                &db,
                "SELECT typeof(parent_id) || '/' || archived FROM categories WHERE id = 40"
            ),
            match value {
                "1.5" => "real/0",
                "'abc'" => "text/0",
                _ => "blob/0",
            }
        );
        // TS: tirar a mãe conserta a linha.
        assert_eq!(update_category(&db, 40, &to(None)).unwrap().parent_id, None);
        remove_category(&db, 40, None).unwrap();
    }
}

#[test]
fn nome_e_arte_que_nao_sao_utf8_ou_sao_blob_leem_como_no_ts() {
    let db = mem();
    raw(&db, "INSERT INTO categories (id, name, kind, art_key, archived) VALUES (40, CAST(X'41FF' AS TEXT), 'despesa', CAST(X'61FF' AS TEXT), 0.5)");
    let c = by_id(&db, 40);
    assert_eq!(
        (c.name.as_str(), c.art_key.as_deref(), c.archived),
        ("A\u{FFFD}", Some("a\u{FFFD}"), false)
    );
    // TS: a edição sem mudanças grava os textos decodificados.
    update_category(&db, 40, &CategoryPatch::default()).unwrap();
    assert_eq!(
        one::<String>(&db, "SELECT hex(name) || '/' || hex(art_key) || '/' || archived FROM categories WHERE id = 40"),
        "41EFBFBD/61EFBFBD/0"
    );
    // Arte em blob: o TS devolve um Uint8Array (o tipo não guarda) e regrava o blob como está.
    raw(
        &db,
        "INSERT INTO categories (id, name, kind, art_key) VALUES (42, 'B', 'despesa', X'61')",
    );
    assert!(matches!(
        update_category(&db, 42, &CategoryPatch::default()),
        Err(AppError::Internal(_))
    ));
    assert_eq!(
        one::<String>(&db, "SELECT typeof(art_key) FROM categories WHERE id = 42"),
        "blob"
    );
    // Nome em blob: o `isName` do TS recusa com `nome`.
    raw(
        &db,
        "INSERT INTO categories (id, name, kind) VALUES (43, X'41', 'despesa')",
    );
    assert_eq!(
        validation(update_category(&db, 43, &CategoryPatch::default())),
        ["nome"]
    );
}
