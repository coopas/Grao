//! Testes de `repo::transactions` (os 17 casos de base e alguns a mais). Os valores esperados são os dos roteiros
//! `lancamentos` e `cartao-compras-parcelas` e dos testes TS (`tests/main/repo/*transactions.test.ts`).

use super::*;
use crate::repo::accounts::{create_account, update_account, AccountInput, AccountPatch};
use crate::repo::cards::{create_card, ensure_invoice};
use crate::repo::categories::list_categories;
use crate::repo::settings::{get_setting, set_setting};
use crate::repo::test_db::{mem, one, with_clock, Stamp};
use crate::shared::types::{
    AccountType, Card, CardInput, CategoryKind, RecurrenceLink, TxKind, TxStatus,
};

const GROUP_KEY: &str = "interno.proximoGrupoParcelas";

struct Env {
    db: Db,
    conta: i64,
    destino: i64,
    arquivada: i64,
    mercado: i64,
    restaurante: i64,
    cartao: Card,
}

/// O `makeEnv` de `tests/main/repo/fixtures.ts`.
fn setup(db: Db) -> Env {
    let account = |name: &str, type_| {
        let i = AccountInput {
            name: name.into(),
            type_,
            initial_balance_cents: 0.0,
            bank: None,
        };
        create_account(&db, &i).unwrap().id
    };
    let conta = account("Conta", AccountType::Corrente);
    let destino = account("Poupança", AccountType::Poupanca);
    let arquivada = account("Antiga", AccountType::Dinheiro);
    let p = AccountPatch {
        archived: Some(true),
        ..Default::default()
    };
    update_account(&db, arquivada, &p).unwrap();
    let cats = list_categories(&db).unwrap();
    let by_name = |name: &str| {
        cats.iter()
            .find(|c| c.name == name && c.kind == CategoryKind::Despesa)
            .unwrap()
            .id
    };
    let (mercado, restaurante) = (by_name("Mercado"), by_name("Restaurante"));
    let cartao = create_card(&db, &card_input("Nubank", 10, conta)).unwrap();
    Env {
        db,
        conta,
        destino,
        arquivada,
        mercado,
        restaurante,
        cartao,
    }
}

fn env() -> Env {
    setup(mem())
}

fn clocked() -> (Env, Stamp) {
    let (db, stamp) = with_clock();
    (setup(db), stamp)
}

fn card_input(name: &str, closing_day: i64, pay: i64) -> CardInput {
    CardInput {
        name: name.into(),
        limit_cents: 500_000,
        closing_day,
        due_day: 20,
        pay_account_id: Some(pay),
        art_key: None,
    }
}

impl Env {
    fn despesa(&self) -> TransactionInput {
        TransactionInput {
            person_id: None,
            kind: TxKind::Despesa,
            status: TxStatus::Pago,
            date: "2026-12-01".into(),
            amount_cents: 1500,
            account_id: Some(self.conta),
            card_id: None,
            dest_account_id: None,
            category_id: Some(self.mercado),
            description: "Padaria do bairro".into(),
            notes: String::new(),
            tags: vec![],
            invoice_month: None,
            installments: None,
        }
    }

    fn compra(&self, date: &str, cents: i64) -> TransactionInput {
        TransactionInput {
            date: date.into(),
            amount_cents: cents,
            account_id: None,
            card_id: Some(self.cartao.id),
            description: "Fone de ouvido".into(),
            ..self.despesa()
        }
    }

    fn parcelada(&self, date: &str, cents: i64, n: i64) -> TransactionInput {
        TransactionInput {
            installments: Some(n),
            ..self.compra(date, cents)
        }
    }

    fn month_of(&self, t: &Transaction) -> String {
        self.db
            .conn()
            .query_row(
                "SELECT close_month FROM invoices WHERE id = ?",
                [t.invoice_id.unwrap()],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn months(&self, rows: &[Transaction]) -> Vec<String> {
        rows.iter().map(|r| self.month_of(r)).collect()
    }

    fn count(&self, table: &str) -> i64 {
        one(&self.db, &format!("SELECT COUNT(*) FROM {table}"))
    }

    /// As parcelas do grupo de `first`, em ordem de número.
    fn group(&self, first: &Transaction) -> Vec<Transaction> {
        let g = first.installment.as_ref().unwrap().group;
        let mut rows: Vec<Transaction> = all_transactions(&self.db)
            .unwrap()
            .into_iter()
            .filter(|r| r.installment.as_ref().is_some_and(|i| i.group == g))
            .collect();
        rows.sort_by_key(|r| r.installment.as_ref().unwrap().number);
        rows
    }

    fn stamps(&self, id: i64) -> (String, String) {
        self.db
            .conn()
            .query_row(
                "SELECT created_at, updated_at FROM transactions WHERE id = ?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
    }
}

fn codes<T: std::fmt::Debug>(r: Res<T>) -> Vec<String> {
    match r {
        Err(AppError::Validation(c)) => c,
        other => panic!("esperava Validation, veio {other:?}"),
    }
}

fn input_of(t: &Transaction) -> TransactionInput {
    TransactionInput {
        person_id: None,
        kind: t.kind,
        status: t.status,
        date: t.date.clone(),
        amount_cents: t.amount_cents,
        account_id: t.account_id,
        card_id: t.card_id,
        dest_account_id: t.dest_account_id,
        category_id: t.category_id,
        description: t.description.clone(),
        notes: t.notes.clone(),
        tags: t.tags.clone(),
        invoice_month: None,
        installments: None,
    }
}

fn month(m: &str) -> Option<Option<String>> {
    Some(Some(m.to_string()))
}

#[test]
fn cem_reais_em_tres_parcelas_sobra_na_primeira() {
    let e = env();
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 10_000, 3)).unwrap();
    let f = TxFilter {
        card_id: Some(e.cartao.id),
        ..Default::default()
    };
    let mut rows = list_transactions(&e.db, &f).unwrap().rows;
    rows.reverse();
    let g = first.installment.as_ref().unwrap().group;
    type Row<'a> = (i64, &'a str, String, (i64, i64, i64));
    let got: Vec<Row> = rows
        .iter()
        .map(|r| {
            let i = r.installment.as_ref().unwrap();
            (
                r.amount_cents,
                r.date.as_str(),
                e.month_of(r),
                (i.group, i.number, i.count),
            )
        })
        .collect();
    assert_eq!(
        got,
        [
            (3_334, "2026-12-15", "2027-01".to_string(), (g, 1, 3)),
            (3_333, "2027-01-15", "2027-02".to_string(), (g, 2, 3)),
            (3_333, "2027-02-15", "2027-03".to_string(), (g, 3, 3)),
        ]
    );
    // Devolve a parcela 1; todas levam descrição, categoria e etiquetas.
    assert_eq!(first, rows[0]);
    let first = create_transaction(
        &e.db,
        &TransactionInput {
            tags: vec!["Casa".into(), "casa".into(), " mês ".into()],
            ..e.parcelada("2026-12-15", 10_001, 3)
        },
    )
    .unwrap();
    let group = e.group(&first);
    assert_eq!(
        group.iter().map(|r| r.amount_cents).collect::<Vec<_>>(),
        [3_335, 3_333, 3_333]
    );
    assert!(group.iter().all(|r| r.tags == ["Casa", "mês"]));
    assert_ne!(first.installment.unwrap().group, g);
}

#[test]
fn compra_em_31_de_janeiro_em_tres_parcelas_usa_a_data_original() {
    let e = env();
    for (date, want) in [
        ("2027-01-31", ["2027-01-31", "2027-02-28", "2027-03-31"]),
        ("2028-01-31", ["2028-01-31", "2028-02-29", "2028-03-31"]),
    ] {
        let first = create_transaction(&e.db, &e.parcelada(date, 30_000, 3)).unwrap();
        let group = e.group(&first);
        let dates: Vec<&str> = group.iter().map(|r| r.date.as_str()).collect();
        assert_eq!(dates, want);
        // Faturas consecutivas a partir da primeira (31 ≥ fechamento 10: a seguinte).
        let first_month = e.month_of(&group[0]);
        assert_eq!(
            e.months(&group),
            [0, 1, 2].map(|k| crate::core::cycle::add_months_to_key(&first_month, k))
        );
    }
}

#[test]
fn compra_no_dia_do_fechamento_vai_para_a_fatura_seguinte() {
    let e = env();
    let no_dia = create_transaction(&e.db, &e.compra("2026-12-10", 1_000)).unwrap();
    let vespera = create_transaction(&e.db, &e.compra("2026-12-09", 1_000)).unwrap();
    assert_eq!(e.month_of(&no_dia), "2027-01");
    assert_eq!(e.month_of(&vespera), "2026-12");
    assert!(!no_dia.invoice_moved && !vespera.invoice_moved);
    assert_eq!(
        (no_dia.account_id, no_dia.card_id),
        (None, Some(e.cartao.id))
    );
}

#[test]
fn fatura_escolhida_fora_de_anterior_regra_seguinte_recusa_com_fatura() {
    let e = env();
    for (m, moved) in [("2026-12", true), ("2027-01", false), ("2027-02", true)] {
        let t = create_transaction(
            &e.db,
            &TransactionInput {
                invoice_month: month(m),
                ..e.compra("2026-12-12", 1_000)
            },
        )
        .unwrap();
        assert_eq!((e.month_of(&t), t.invoice_moved), (m.to_string(), moved));
    }
    // `null` é a regra.
    let t = create_transaction(
        &e.db,
        &TransactionInput {
            invoice_month: Some(None),
            ..e.compra("2026-12-12", 1_000)
        },
    )
    .unwrap();
    assert_eq!((e.month_of(&t), t.invoice_moved), ("2027-01".into(), false));
    let (rows, invoices) = (e.count("transactions"), e.count("invoices"));
    for m in ["2027-03", "2026-11"] {
        let r = create_transaction(
            &e.db,
            &TransactionInput {
                invoice_month: month(m),
                ..e.compra("2026-12-12", 1_000)
            },
        );
        assert_eq!(codes(r), ["fatura"]);
    }
    // Em conta, fatura escolhida é recusada pela validação.
    let r = create_transaction(
        &e.db,
        &TransactionInput {
            invoice_month: month("2027-01"),
            ..e.despesa()
        },
    );
    assert_eq!(codes(r), ["fatura"]);
    assert_eq!(
        (e.count("transactions"), e.count("invoices")),
        (rows, invoices)
    );
}

#[test]
fn editar_a_data_realoca_e_limpa_movida_e_a_mesma_data_mantem() {
    let (e, stamp) = clocked();
    stamp.set("2026-12-02 10:00:00");
    let t = create_transaction(
        &e.db,
        &TransactionInput {
            invoice_month: month("2027-02"),
            ..e.compra("2026-12-12", 1_000)
        },
    )
    .unwrap();
    assert_eq!((e.month_of(&t), t.invoice_moved), ("2027-02".into(), true));
    // Mesma data, sem escolha (ausente ou `null`) ou com a mesma fatura: fica onde está, movida.
    for invoice_month in [None, Some(None), month("2027-02")] {
        let u = update_transaction(
            &e.db,
            t.id,
            &TransactionInput {
                invoice_month,
                description: "Outra".into(),
                ..e.compra("2026-12-12", 1_000)
            },
        )
        .unwrap();
        assert_eq!((e.month_of(&u), u.invoice_moved), ("2027-02".into(), true));
    }
    // Toda edição marca `updated_at`; `created_at` fica.
    stamp.set("2026-12-03 11:00:00");
    let u = update_transaction(&e.db, t.id, &e.compra("2026-12-05", 1_000)).unwrap();
    assert_eq!((e.month_of(&u), u.invoice_moved), ("2026-12".into(), false));
    assert_eq!(
        e.stamps(t.id),
        ("2026-12-02 10:00:00".into(), "2026-12-03 11:00:00".into())
    );
    // Outra data com fatura vizinha da nova regra: movida de novo; fora das vizinhas recusa sem mudar.
    let u = update_transaction(
        &e.db,
        t.id,
        &TransactionInput {
            invoice_month: month("2027-01"),
            ..e.compra("2026-12-06", 1_000)
        },
    )
    .unwrap();
    assert_eq!((e.month_of(&u), u.invoice_moved), ("2027-01".into(), true));
    let r = update_transaction(
        &e.db,
        t.id,
        &TransactionInput {
            invoice_month: month("2027-03"),
            ..e.compra("2026-12-12", 1_000)
        },
    );
    assert_eq!(codes(r), ["fatura"]);
    // Da conta para o cartão e de volta.
    let c = create_transaction(&e.db, &e.despesa()).unwrap();
    let u = update_transaction(&e.db, c.id, &e.compra("2026-12-12", 1_500)).unwrap();
    assert_eq!(e.month_of(&u), "2027-01");
    let u = update_transaction(&e.db, c.id, &e.despesa()).unwrap();
    assert_eq!(
        (u.invoice_id, u.invoice_moved, u.card_id),
        (None, false, None)
    );
    assert!(matches!(
        update_transaction(&e.db, 999, &e.despesa()),
        Err(AppError::NotFound("Lançamento"))
    ));
}

#[test]
fn parcela_nao_muda_de_cartao_nem_de_tipo() {
    let e = env();
    let outro = create_card(&e.db, &card_input("Inter", 5, e.conta)).unwrap();
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 3)).unwrap();
    let two = e.group(&first)[1].clone();
    let base = input_of(&two);
    let tries = [
        TransactionInput {
            card_id: Some(outro.id),
            ..base.clone()
        },
        TransactionInput {
            kind: TxKind::Receita,
            ..base.clone()
        },
        TransactionInput {
            card_id: None,
            account_id: Some(e.conta),
            ..base.clone()
        },
        TransactionInput {
            invoice_month: month("2027-03"),
            ..base.clone()
        },
    ];
    for i in tries {
        assert_eq!(codes(update_transaction(&e.db, two.id, &i)), ["parcelas"]);
    }
    // "Só esta": outra data e a mesma fatura escolhida mudam só ela, sem sair da fatura.
    let u = update_transaction(
        &e.db,
        two.id,
        &TransactionInput {
            date: "2027-01-20".into(),
            amount_cents: 2_000,
            invoice_month: month("2027-02"),
            ..base.clone()
        },
    )
    .unwrap();
    assert_eq!(
        (u.date.as_str(), e.month_of(&u), u.installment.clone()),
        ("2027-01-20", "2027-02".into(), two.installment.clone())
    );
    let amounts: Vec<i64> = e.group(&first).iter().map(|r| r.amount_cents).collect();
    assert_eq!(amounts, [3_000, 2_000, 3_000]);
    // "Esta e as próximas": data diferente da gravada ou compra à vista são recusadas.
    let r = update_group(
        &e.db,
        two.id,
        &TransactionInput {
            date: "2027-01-15".into(),
            ..base.clone()
        },
    );
    assert_eq!(codes(r), ["parcelas"]);
    let avista = create_transaction(&e.db, &e.compra("2026-12-12", 1_000)).unwrap();
    assert_eq!(
        codes(update_group(&e.db, avista.id, &input_of(&avista))),
        ["parcelas"]
    );
    assert_eq!(codes(remove_group(&e.db, avista.id)), ["parcelas"]);
}

#[test]
fn pagamento_de_fatura_nao_e_editado() {
    let e = env();
    let dez = ensure_invoice(&e.db, e.cartao.id, "2026-12").unwrap();
    let p = pay_invoice(
        &e.db,
        &PaymentInput {
            card_id: e.cartao.id,
            invoice_id: dez.id,
            account_id: e.conta,
            amount_cents: 10_000,
            date: "2026-12-15".into(),
        },
        "2026-12-15",
    )
    .unwrap();
    assert_eq!(
        (
            p.kind,
            p.status,
            p.account_id,
            p.dest_card_id,
            p.invoice_id,
            p.description.as_str()
        ),
        (
            TxKind::Transferencia,
            TxStatus::Pago,
            Some(e.conta),
            Some(e.cartao.id),
            Some(dez.id),
            "Pagamento da fatura · Nubank"
        )
    );
    let i = TransactionInput {
        kind: TxKind::Transferencia,
        account_id: Some(e.conta),
        dest_account_id: Some(e.destino),
        category_id: None,
        ..e.despesa()
    };
    assert_eq!(codes(update_transaction(&e.db, p.id, &i)), ["fatura"]);
    assert_eq!(all_transactions(&e.db).unwrap(), [p]);
}

#[test]
fn pagar_fatura_ja_paga_ou_a_mais_e_aceito_e_o_resto_recusa_com_codigo() {
    let e = env();
    let dez = ensure_invoice(&e.db, e.cartao.id, "2026-12").unwrap();
    let outro = create_card(&e.db, &card_input("Inter", 5, e.conta)).unwrap();
    let de_outro = ensure_invoice(&e.db, outro.id, "2026-12").unwrap();
    let base = PaymentInput {
        card_id: e.cartao.id,
        invoice_id: dez.id,
        account_id: e.conta,
        amount_cents: 10_000,
        date: "2026-12-15".into(),
    };
    let tries: [(PaymentInput, &[&str]); 5] = [
        (
            PaymentInput {
                date: "2026-12-16".into(),
                ..base.clone()
            },
            &["data"],
        ),
        (
            PaymentInput {
                invoice_id: de_outro.id,
                ..base.clone()
            },
            &["fatura"],
        ),
        (
            PaymentInput {
                account_id: e.arquivada,
                ..base.clone()
            },
            &["conta"],
        ),
        (
            PaymentInput {
                amount_cents: 0,
                ..base.clone()
            },
            &["valor"],
        ),
        (
            PaymentInput {
                card_id: 99_999,
                ..base.clone()
            },
            &["cartao", "fatura"],
        ),
    ];
    for (p, want) in tries {
        assert_eq!(codes(pay_invoice(&e.db, &p, "2026-12-15")), want);
    }
    assert_eq!(e.count("transactions"), 0);
    // A mesma fatura duas vezes (a segunda já quitada) e um valor maior que o devido: aceitos.
    pay_invoice(&e.db, &base, "2026-12-15").unwrap();
    pay_invoice(&e.db, &base, "2026-12-15").unwrap();
    assert_eq!(e.count("transactions"), 2);
}

#[test]
fn mover_grupo_leva_todas_as_parcelas_e_voltar_a_regra_limpa_movida() {
    let (e, stamp) = clocked();
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 10_000, 3)).unwrap();
    let two = e.group(&first)[1].id;
    stamp.set("2026-12-04 09:00:00");
    let moved = move_to_invoice(&e.db, two, 1).unwrap();
    assert_eq!(e.months(&moved), ["2027-02", "2027-03", "2027-04"]);
    assert!(moved.iter().all(|r| r.invoice_moved));
    assert_eq!(
        moved
            .iter()
            .map(|r| r.installment.as_ref().unwrap().number)
            .collect::<Vec<_>>(),
        [1, 2, 3]
    );
    assert!(moved
        .iter()
        .all(|r| e.stamps(r.id).1 == "2026-12-04 09:00:00"));
    let back = move_to_invoice(&e.db, first.id, -1).unwrap();
    assert_eq!(e.months(&back), ["2027-01", "2027-02", "2027-03"]);
    assert!(back.iter().all(|r| !r.invoice_moved));
    let earlier = move_to_invoice(&e.db, two, -1).unwrap();
    assert_eq!(e.months(&earlier), ["2026-12", "2027-01", "2027-02"]);
    assert!(earlier.iter().all(|r| r.invoice_moved));
    let before = all_transactions(&e.db).unwrap();
    assert_eq!(codes(move_to_invoice(&e.db, two, -1)), ["fatura"]);
    assert_eq!(all_transactions(&e.db).unwrap(), before);
    // À vista: anterior, volta para a regra (limpa), seguinte; além disso, recusa.
    let t = create_transaction(&e.db, &e.compra("2026-12-12", 1_000)).unwrap();
    let step = |d: i64| {
        let r = move_to_invoice(&e.db, t.id, d).unwrap();
        (e.month_of(&r[0]), r[0].invoice_moved)
    };
    assert_eq!(step(-1), ("2026-12".into(), true));
    assert_eq!(step(1), ("2027-01".into(), false));
    assert_eq!(step(1), ("2027-02".into(), true));
    assert_eq!(codes(move_to_invoice(&e.db, t.id, 1)), ["fatura"]);
    // Conta, direção inválida, pagamento: 'fatura'. Inexistente: não encontrado.
    let c = create_transaction(&e.db, &e.despesa()).unwrap();
    assert_eq!(codes(move_to_invoice(&e.db, c.id, 1)), ["fatura"]);
    assert_eq!(codes(move_to_invoice(&e.db, t.id, 2)), ["fatura"]);
    assert!(matches!(
        move_to_invoice(&e.db, 999, 1),
        Err(AppError::NotFound("Lançamento"))
    ));
}

#[test]
fn grupo_movido_com_votos_empatados_usa_a_regra_da_menor_parcela() {
    // `groupRule`: datas editadas em "só esta" não mandam; empate → regra pela data da primeira linha.
    let e = env();
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 10_000, 3)).unwrap();
    move_to_invoice(&e.db, first.id, 1).unwrap(); // 02, 03, 04 (movidas)
    let g = e.group(&first);
    for (r, date) in g.iter().zip(["2026-12-05", "2027-03-05", "2027-01-05"]) {
        e.db.run(
            "UPDATE transactions SET date = ? WHERE id = ?",
            rusqlite::params![date, r.id],
        )
        .unwrap();
    }
    // Regra de cada parcela pela própria data, descontado o número: 2026-12, 2027-02 e 2026-11. Em 02 (anterior
    // 01, seguinte 03) ninguém vota: empate → a da parcela 1, 2026-12. Voltar para 01 fica a uma dela: movida.
    let r = move_to_invoice(&e.db, first.id, -1).unwrap();
    assert_eq!(e.months(&r), ["2027-01", "2027-02", "2027-03"]);
    assert!(r.iter().all(|x| x.invoice_moved));
    let r = move_to_invoice(&e.db, first.id, -1).unwrap();
    assert_eq!(e.months(&r), ["2026-12", "2027-01", "2027-02"]);
    assert!(r.iter().all(|x| !x.invoice_moved));
}

#[test]
fn excluir_e_desfazer_devolve_o_mesmo_id_fatura_parcela_e_etiquetas() {
    let (e, stamp) = clocked();
    stamp.set("2026-12-02 10:00:00");
    let first = create_transaction(
        &e.db,
        &TransactionInput {
            invoice_month: month("2026-12"),
            tags: vec!["Viagem".into()],
            ..e.parcelada("2026-12-15", 10_000, 3)
        },
    )
    .unwrap();
    let group = e.group(&first);
    let removed = remove_group(&e.db, first.id).unwrap();
    assert_eq!(removed, group);
    assert_eq!(
        (e.count("transactions"), e.count("transaction_tags")),
        (0, 0)
    );
    assert_eq!(list_tags(&e.db).unwrap(), Vec::<String>::new());
    // A categoria e o cartão arquivados no meio não impedem.
    e.db.exec(&format!(
        "UPDATE categories SET archived = 1 WHERE id = {}; UPDATE cards SET archived = 1",
        e.mercado
    ))
    .unwrap();
    stamp.set("2026-12-09 18:30:00");
    assert_eq!(restore_many(&e.db, &removed).unwrap(), group);
    assert_eq!(e.group(&first), group);
    assert!(group
        .iter()
        .all(|r| r.invoice_moved && r.tags == ["Viagem"]));
    assert_eq!(list_tags(&e.db).unwrap(), ["Viagem"]);
    e.db.exec("UPDATE categories SET archived = 0; UPDATE cards SET archived = 0")
        .unwrap();
    // O desfazer grava a linha de novo: as duas horas são as do desfazer.
    assert_eq!(
        e.stamps(first.id),
        ("2026-12-09 18:30:00".into(), "2026-12-09 18:30:00".into())
    );
    // À vista e "só esta" de uma parcela.
    let t = create_transaction(
        &e.db,
        &TransactionInput {
            tags: vec!["b".into(), "A".into()],
            ..e.despesa()
        },
    )
    .unwrap();
    assert_eq!(t.tags, ["A", "b"]);
    let gone = remove_transaction(&e.db, t.id).unwrap();
    assert_eq!(gone, t);
    assert_eq!(restore_transaction(&e.db, &gone).unwrap(), t);
    let two = group[1].clone();
    let gone = remove_transaction(&e.db, two.id).unwrap();
    assert_eq!(restore_transaction(&e.db, &gone).unwrap(), two);
    assert!(matches!(
        remove_transaction(&e.db, 999),
        Err(AppError::NotFound("Lançamento"))
    ));
    // O que não existe mais é recusado com código, sem gravar.
    let gone = remove_transaction(&e.db, t.id).unwrap();
    let bad = Transaction {
        account_id: Some(99_999),
        ..gone.clone()
    };
    assert_eq!(codes(restore_transaction(&e.db, &bad)), ["conta"]);
    let bad = Transaction {
        invoice_id: Some(1),
        ..gone
    };
    assert_eq!(codes(restore_transaction(&e.db, &bad)), ["fatura"]);
}

#[test]
fn desfazer_com_id_ocupado_da_id_novo_e_os_livres_entram_primeiro() {
    let e = env();
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 3)).unwrap();
    let removed = remove_group(&e.db, first.id).unwrap();
    assert_eq!(removed.iter().map(|r| r.id).collect::<Vec<_>>(), [1, 2, 3]);
    // O SQLite reaproveita o id 1 para uma compra nova.
    let other = create_transaction(&e.db, &e.despesa()).unwrap();
    assert_eq!(other.id, 1);
    let back = restore_many(&e.db, &removed).unwrap();
    // 2 e 3 estavam livres e entram primeiro; a parcela 1 ganha id novo depois deles (não rouba o 2).
    assert_eq!(back.iter().map(|r| r.id).collect::<Vec<_>>(), [4, 2, 3]);
    let g = first.installment.as_ref().unwrap().group;
    assert!(back
        .iter()
        .zip(1..)
        .all(|(r, n)| r.installment.as_ref().unwrap().group == g
            && r.installment.as_ref().unwrap().number == n));
    assert_eq!(
        all_transactions(&e.db).unwrap().iter().find(|r| r.id == 1),
        Some(&other)
    );
    // Linha diferente com o mesmo id (o maior, que o SQLite reaproveita): id novo, a outra fica.
    let last = create_transaction(&e.db, &e.despesa()).unwrap();
    assert_eq!(last.id, 5);
    let gone = remove_transaction(&e.db, last.id).unwrap();
    let now = create_transaction(
        &e.db,
        &TransactionInput {
            description: "Outra".into(),
            ..e.despesa()
        },
    )
    .unwrap();
    assert_eq!(now.id, gone.id);
    let r = restore_transaction(&e.db, &gone).unwrap();
    assert_eq!(r, Transaction { id: 6, ..gone });
}

#[test]
fn desfazer_duas_vezes_nao_duplica() {
    let e = env();
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 3)).unwrap();
    let dez = ensure_invoice(&e.db, e.cartao.id, "2026-12").unwrap();
    let pay = PaymentInput {
        card_id: e.cartao.id,
        invoice_id: dez.id,
        account_id: e.conta,
        amount_cents: 1_000,
        date: "2026-12-08".into(),
    };
    let p = pay_invoice(&e.db, &pay, "2026-12-08").unwrap();
    let removed = remove_group(&e.db, first.id).unwrap();
    let gone = remove_transaction(&e.db, p.id).unwrap();
    // O pagamento volta com a conta arquivada no meio (era a dele).
    e.db.exec(&format!(
        "UPDATE accounts SET archived = 1 WHERE id = {}",
        e.conta
    ))
    .unwrap();
    let once = restore_many(&e.db, &removed).unwrap();
    let twice = restore_many(&e.db, &removed).unwrap();
    assert_eq!(once, twice);
    let p1 = restore_transaction(&e.db, &gone).unwrap();
    let p2 = restore_transaction(&e.db, &gone).unwrap();
    assert_eq!((p1.clone(), p2), (gone.clone(), gone));
    assert_eq!(e.count("transactions"), 4);
    // Pagamento com a fatura apagada: recusado com código.
    remove_transaction(&e.db, p1.id).unwrap();
    e.db.exec(&format!("DELETE FROM invoices WHERE id = {}", dez.id))
        .unwrap();
    assert_eq!(codes(restore_transaction(&e.db, &p1)), ["fatura"]);
}

#[test]
fn grupo_restaurado_empurra_o_contador_de_grupos() {
    let e = env();
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 3)).unwrap();
    let g = first.installment.as_ref().unwrap().group;
    assert_eq!(
        get_setting(&e.db, GROUP_KEY).unwrap(),
        Some((g + 1).to_string())
    );
    let removed = remove_group(&e.db, first.id).unwrap();
    // Contador atrás (backup antigo) e igual ao grupo devolvido: vai para depois dele.
    for behind in [g - 1, g] {
        set_setting(&e.db, GROUP_KEY, &behind.to_string()).unwrap();
        restore_many(&e.db, &removed).unwrap();
        assert_eq!(
            get_setting(&e.db, GROUP_KEY).unwrap(),
            Some((g + 1).to_string())
        );
        remove_group(&e.db, first.id).unwrap();
    }
    // À frente: não volta.
    set_setting(&e.db, GROUP_KEY, &(g + 7).to_string()).unwrap();
    restore_many(&e.db, &removed).unwrap();
    assert_eq!(
        get_setting(&e.db, GROUP_KEY).unwrap(),
        Some((g + 7).to_string())
    );
    // Sem parcela no pacote, o contador não é tocado.
    let t = create_transaction(&e.db, &e.despesa()).unwrap();
    let gone = remove_transaction(&e.db, t.id).unwrap();
    set_setting(&e.db, GROUP_KEY, "1").unwrap();
    restore_transaction(&e.db, &gone).unwrap();
    assert_eq!(get_setting(&e.db, GROUP_KEY).unwrap().as_deref(), Some("1"));
    // Pacote com números repetidos ou cartões diferentes no mesmo grupo: 'parcelas'.
    let dup = [removed[0].clone(), removed[0].clone()];
    remove_group(&e.db, first.id).unwrap();
    assert_eq!(codes(restore_many(&e.db, &dup)), ["parcelas"]);
}

#[test]
fn numero_de_grupo_nunca_e_reaproveitado_depois_de_apagar_o_grupo_inteiro() {
    let e = env();
    let a = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 3)).unwrap();
    let ga = a.installment.as_ref().unwrap().group;
    remove_group(&e.db, a.id).unwrap();
    let b = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 3)).unwrap();
    let gb = b.installment.as_ref().unwrap().group;
    assert!(gb > ga, "{ga} {gb}");
    // Sem a chave (banco de antes do contador): depois de todo grupo e de todo id.
    e.db.exec("DELETE FROM settings").unwrap();
    for _ in 0..5 {
        create_transaction(&e.db, &e.despesa()).unwrap();
    }
    let max_id: i64 = one(&e.db, "SELECT MAX(id) FROM transactions");
    let c = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 2)).unwrap();
    assert_eq!(c.installment.as_ref().unwrap().group, max_id + 1);
    // Com a chave guardada e atrasada: o maior grupo + 1 (os ids não contam).
    set_setting(&e.db, GROUP_KEY, "1").unwrap();
    let d = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 2)).unwrap();
    assert_eq!(d.installment.as_ref().unwrap().group, max_id + 2);
}

#[test]
fn busca_ignora_caixa_com_acento_e_trata_porcento_como_texto() {
    let e = env();
    let add = |description: &str, notes: &str, tags: &[&str]| {
        create_transaction(
            &e.db,
            &TransactionInput {
                description: description.into(),
                notes: notes.into(),
                tags: tags.iter().map(|t| t.to_string()).collect(),
                ..e.despesa()
            },
        )
        .unwrap()
    };
    add("ÁGUA e luz", "", &["Casa"]);
    add("Outro", "comprei na PADARIA", &[]);
    add("desconto 10%", "", &[]);
    add("a_b", "", &[]);
    add("axb", "", &[]);
    let search = |s: &str| {
        let f = TxFilter {
            search: Some(s.into()),
            ..Default::default()
        };
        let p = list_transactions(&e.db, &f).unwrap();
        (
            p.total,
            p.rows
                .into_iter()
                .map(|r| r.description)
                .collect::<Vec<_>>(),
        )
    };
    assert_eq!(search("água"), (1, vec!["ÁGUA e luz".to_string()]));
    assert_eq!(search("  padaria "), (1, vec!["Outro".to_string()]));
    assert_eq!(search("%"), (1, vec!["desconto 10%".to_string()]));
    assert_eq!(search("a_b"), (1, vec!["a_b".to_string()]));
    // Só espaços: sem busca.
    assert_eq!(search("   ").0, 5);
    // Etiqueta sem diferenciar maiúsculas; inexistente casa nada.
    let tag = |t: &str| {
        let f = TxFilter {
            tag: Some(t.into()),
            ..Default::default()
        };
        list_transactions(&e.db, &f).unwrap().total
    };
    assert_eq!((tag(" CASA "), tag("nenhuma")), (1, 0));
    // Paginação com busca mantém o total.
    for i in 0..5 {
        add(&format!("luz {i}"), "", &[]);
    }
    let f = TxFilter {
        search: Some("luz".into()),
        limit: Some(2),
        offset: Some(4),
        ..Default::default()
    };
    let p = list_transactions(&e.db, &f).unwrap();
    assert_eq!((p.total, p.rows.len()), (6, 2));
}

#[test]
fn limite_da_lista_fica_entre_1_e_500_e_o_padrao_e_100() {
    let e = env();
    e.db.transaction(|| -> Res<()> {
        for i in 0..600 {
            create_transaction(
                &e.db,
                &TransactionInput {
                    description: format!("n{i}"),
                    ..e.despesa()
                },
            )?;
        }
        Ok(())
    })
    .unwrap();
    let page = |limit: Option<i64>, offset: Option<i64>| {
        let f = TxFilter {
            limit,
            offset,
            ..Default::default()
        };
        let p = list_transactions(&e.db, &f).unwrap();
        (p.total, p.rows.len(), p.rows.first().map(|r| r.id))
    };
    assert_eq!(page(None, None), (600, 100, Some(600)));
    assert_eq!(page(Some(9999), None), (600, 500, Some(600)));
    assert_eq!(page(Some(0), None), (600, 1, Some(600)));
    assert_eq!(page(Some(-3), Some(-7)), (600, 1, Some(600)));
    assert_eq!(page(Some(100), Some(550)), (600, 50, Some(50)));
    assert_eq!(all_transactions(&e.db).unwrap().len(), 600);
}

#[test]
fn filtros_ordem_dias_e_calendario() {
    let e = env();
    let add = |i: TransactionInput| create_transaction(&e.db, &i).unwrap();
    let a = add(TransactionInput {
        date: "2026-11-30".into(),
        ..e.despesa()
    });
    let b = add(TransactionInput {
        date: "2026-12-10".into(),
        status: TxStatus::Pendente,
        category_id: Some(e.restaurante),
        ..e.despesa()
    });
    let c = add(TransactionInput {
        kind: TxKind::Transferencia,
        date: "2026-11-30".into(),
        dest_account_id: Some(e.destino),
        category_id: None,
        amount_cents: 5_000,
        ..e.despesa()
    });
    let d = add(e.compra("2026-12-12", 2_000));
    let total = |f: TxFilter| list_transactions(&e.db, &f).unwrap().total;
    assert_eq!(
        total(TxFilter {
            from: Some("2026-12-01".into()),
            ..Default::default()
        }),
        2
    );
    assert_eq!(
        total(TxFilter {
            account_id: Some(e.destino),
            ..Default::default()
        }),
        1
    );
    assert_eq!(
        total(TxFilter {
            category_id: Some(e.mercado),
            ..Default::default()
        }),
        2
    );
    assert_eq!(
        total(TxFilter {
            card_id: Some(e.cartao.id),
            ..Default::default()
        }),
        1
    );
    assert_eq!(
        total(TxFilter {
            invoice_id: d.invoice_id,
            ..Default::default()
        }),
        1
    );
    assert_eq!(
        total(TxFilter {
            kind: Some(TxKind::Transferencia),
            status: Some(TxStatus::Pago),
            ..Default::default()
        }),
        1
    );
    let ids: Vec<i64> = all_transactions(&e.db)
        .unwrap()
        .iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(ids, [d.id, b.id, c.id, a.id]);
    // Somas por dia: só pagas, sem transferência; compra no cartão conta como gasto.
    assert_eq!(
        day_sums(&e.db, "2026-11-01", "2026-12-31").unwrap(),
        [
            DaySum {
                date: "2026-11-30".into(),
                spent_cents: 1500,
                received_cents: 0,
                count: 1
            },
            DaySum {
                date: "2026-12-12".into(),
                spent_cents: 2000,
                received_cents: 0,
                count: 1
            }
        ]
    );
    // Calendário: pendentes da faixa, em ordem de data.
    let cal = calendar_rows(&e.db, "2026-12-01", "2026-12-31").unwrap();
    assert_eq!(cal, [b]);
}

#[test]
fn linha_desligada_de_recorrencia_guarda_a_data_da_ocorrencia_ao_ser_editada() {
    let (e, stamp) = clocked();
    let t = create_transaction(&e.db, &e.despesa()).unwrap();
    // Desligada de uma recorrência excluída: sem o id, com a data da ocorrência.
    e.db.exec(&format!(
        "UPDATE transactions SET recurrence_date = '2026-12-01' WHERE id = {}",
        t.id
    ))
    .unwrap();
    stamp.set("2026-12-05 07:00:00");
    let u = update_transaction(
        &e.db,
        t.id,
        &TransactionInput {
            description: "Editada".into(),
            ..e.despesa()
        },
    )
    .unwrap();
    assert_eq!((u.recurrence, u.description.as_str()), (None, "Editada"));
    let kept: Option<String> = one(
        &e.db,
        &format!(
            "SELECT recurrence_date FROM transactions WHERE id = {}",
            t.id
        ),
    );
    assert_eq!(kept.as_deref(), Some("2026-12-01"));
    assert_eq!(e.stamps(t.id).1, "2026-12-05 07:00:00");
}

#[test]
fn ultima_parcela_fora_da_faixa_de_datas_recusa_com_data() {
    let e = env();
    // Última parcela em 3000-01: recusa com 'data', sem gravar linha, fatura ou contador.
    let r = create_transaction(&e.db, &e.parcelada("2999-11-05", 9_000, 3));
    assert_eq!(codes(r), ["data"]);
    // Compra à vista cuja fatura da regra seria 3000-01.
    let r = create_transaction(&e.db, &e.compra("2999-12-20", 1_000));
    assert_eq!(codes(r), ["data"]);
    assert_eq!((e.count("transactions"), e.count("invoices")), (0, 0));
    assert_eq!(get_setting(&e.db, GROUP_KEY).unwrap(), None);
    // Na fronteira: a última em 2999-12 é aceita.
    let ok = create_transaction(&e.db, &e.parcelada("2999-10-05", 9_000, 3)).unwrap();
    assert_eq!(e.months(&e.group(&ok)), ["2999-10", "2999-11", "2999-12"]);
}

#[test]
fn etiquetas_reaproveitam_a_existente_e_list_tags_so_as_em_uso() {
    let e = env();
    let t = create_transaction(
        &e.db,
        &TransactionInput {
            tags: vec!["Água".into(), "b".into()],
            ..e.despesa()
        },
    )
    .unwrap();
    let u = update_transaction(
        &e.db,
        t.id,
        &TransactionInput {
            tags: vec!["ÁGUA".into(), "C".into(), "".into(), "  ".into()],
            ..e.despesa()
        },
    )
    .unwrap();
    // Reaproveita "Água" (gravada) em vez de criar "ÁGUA".
    assert_eq!(u.tags, ["C", "Água"]);
    // `ORDER BY name COLLATE NOCASE`: o NOCASE só dobra ASCII, e "Á" vem depois de "C".
    assert_eq!(list_tags(&e.db).unwrap(), ["C", "Água"]);
    assert_eq!(e.count("tags"), 3);
}

#[test]
fn parcelamento_desfazer_e_mover_sao_tudo_ou_nada() {
    let e = env();
    let snapshot = |e: &Env| {
        (
            e.count("transactions"),
            e.count("transaction_tags"),
            e.count("invoices"),
            e.count("tags"),
            get_setting(&e.db, GROUP_KEY).unwrap(),
        )
    };
    let before = snapshot(&e);
    // Falha na parcela 3: nem linha, nem etiqueta, nem fatura, nem avanço do contador.
    e.db.exec(
        "CREATE TRIGGER boom BEFORE INSERT ON transactions WHEN NEW.installment_number = 3
         BEGIN SELECT RAISE(ABORT, 'boom'); END",
    )
    .unwrap();
    let r = create_transaction(
        &e.db,
        &TransactionInput {
            tags: vec!["x".into()],
            ..e.parcelada("2026-12-15", 9_000, 3)
        },
    );
    assert_eq!(r.unwrap_err().to_string(), "boom");
    assert_eq!(snapshot(&e), before);
    e.db.exec("DROP TRIGGER boom").unwrap();
    // Desfazer de um pacote que falha no meio não deixa nada.
    let first = create_transaction(&e.db, &e.parcelada("2026-12-15", 9_000, 3)).unwrap();
    let removed = remove_group(&e.db, first.id).unwrap();
    let before = snapshot(&e);
    e.db.exec(
        "CREATE TRIGGER boom BEFORE INSERT ON transactions WHEN NEW.installment_number = 2
         BEGIN SELECT RAISE(ABORT, 'boom'); END",
    )
    .unwrap();
    assert!(restore_many(&e.db, &removed).is_err());
    assert_eq!(snapshot(&e), before);
    e.db.exec("DROP TRIGGER boom").unwrap();
    // Mover o grupo falha na última: nenhuma linha muda de fatura.
    restore_many(&e.db, &removed).unwrap();
    let rows = e.group(&first);
    e.db.exec(&format!(
        "CREATE TRIGGER boom BEFORE UPDATE OF invoice_id ON transactions WHEN NEW.id = {}
         BEGIN SELECT RAISE(ABORT, 'boom'); END",
        rows[2].id
    ))
    .unwrap();
    assert!(move_to_invoice(&e.db, first.id, 1).is_err());
    assert_eq!(e.group(&first), rows);
}

#[test]
fn linha_lida_como_o_js_e_fora_das_regras_vira_erro_sem_panico() {
    let e = env();
    let t = create_transaction(
        &e.db,
        &TransactionInput {
            tags: vec!["Casa".into()],
            ..e.despesa()
        },
    )
    .unwrap();
    // REAL inteiro numa coluna INTEGER é número; texto que não é UTF-8 vira U+FFFD (descrição e etiqueta).
    e.db.exec(&format!(
        "UPDATE transactions SET amount_cents = CAST(1500 AS REAL), description = CAST(X'41FF42' AS TEXT) WHERE id = {0};
         UPDATE tags SET name = CAST(X'43FF' AS TEXT)",
        t.id
    ))
    .unwrap();
    let got = all_transactions(&e.db).unwrap();
    assert_eq!(
        (
            got[0].amount_cents,
            got[0].description.as_str(),
            got[0].tags.clone()
        ),
        (1500, "A\u{FFFD}B", vec!["C\u{FFFD}".to_string()])
    );
    assert_eq!(list_tags(&e.db).unwrap(), ["C\u{FFFD}"]);
    // Fora das CHECKs (tipo desconhecido, valor quebrado): erro, nunca pânico.
    e.db.exec(&format!(
        "PRAGMA ignore_check_constraints = ON;
         UPDATE transactions SET amount_cents = 10.5 WHERE id = {0};
         PRAGMA ignore_check_constraints = OFF",
        t.id
    ))
    .unwrap();
    assert!(matches!(
        all_transactions(&e.db),
        Err(AppError::Internal(_))
    ));
    assert!(matches!(
        list_transactions(&e.db, &TxFilter::default()),
        Err(AppError::Internal(_))
    ));
    e.db.exec(&format!(
        "PRAGMA ignore_check_constraints = ON;
         UPDATE transactions SET amount_cents = 1, kind = 'outro' WHERE id = {0};
         PRAGMA ignore_check_constraints = OFF",
        t.id
    ))
    .unwrap();
    assert!(matches!(
        remove_transaction(&e.db, t.id),
        Err(AppError::Internal(_))
    ));
    assert_eq!(e.count("transactions"), 1);
}

// ---- Fix round 1: valores esperados tirados do TypeScript nos mesmos passos ----

#[test]
fn filtro_por_cartao_inclui_o_pagamento_da_fatura() {
    let e = env();
    let c = create_transaction(&e.db, &e.compra("2026-12-05", 30_000)).unwrap();
    create_transaction(&e.db, &e.despesa()).unwrap();
    let p = pay_invoice(
        &e.db,
        &PaymentInput {
            card_id: e.cartao.id,
            invoice_id: c.invoice_id.unwrap(),
            account_id: e.conta,
            amount_cents: 100,
            date: "2026-12-08".into(),
        },
        "2026-12-08",
    )
    .unwrap();
    let ids = |f: TxFilter| -> Vec<i64> {
        list_transactions(&e.db, &f)
            .unwrap()
            .rows
            .iter()
            .map(|r| r.id)
            .collect()
    };
    // TS: `{ cardId }` → [3, 1] (o pagamento casa por `dest_card_id`); `{ invoiceId }` → [3, 1].
    let card = TxFilter {
        card_id: Some(e.cartao.id),
        ..Default::default()
    };
    assert_eq!(ids(card), [p.id, c.id]);
    let invoice = TxFilter {
        invoice_id: c.invoice_id,
        ..Default::default()
    };
    assert_eq!(ids(invoice), [p.id, c.id]);
}

#[test]
fn desfazer_com_a_ocorrencia_ja_ocupada_volta_sem_a_recorrencia() {
    let e = env();
    e.db.run(
        "INSERT INTO recurrences (kind, account_id, category_id, description, unit, start_date) VALUES ('despesa', ?, ?, 'Luz', 'mes', '2026-12-01')",
        [e.conta, e.mercado],
    )
    .unwrap();
    let link = |id: i64| {
        e.db.run(
            "UPDATE transactions SET recurrence_id = 1, recurrence_date = '2026-12-01' WHERE id = ?",
            [id],
        )
        .unwrap();
    };
    let a = create_transaction(&e.db, &e.despesa()).unwrap();
    link(a.id);
    let gone = remove_transaction(&e.db, a.id).unwrap();
    let occurrence = Some(RecurrenceLink {
        id: 1,
        date: "2026-12-01".into(),
    });
    assert_eq!(gone.recurrence, occurrence);
    // Livre: volta ligada.
    let back = restore_transaction(&e.db, &gone).unwrap();
    assert_eq!(back.recurrence, occurrence);
    // Outra linha ocupou a mesma ocorrência (e o id): TS → id 2, `recurrence: null`.
    let gone = remove_transaction(&e.db, back.id).unwrap();
    let b = create_transaction(
        &e.db,
        &TransactionInput {
            description: "Outra".into(),
            ..e.despesa()
        },
    )
    .unwrap();
    link(b.id);
    let again = restore_transaction(&e.db, &gone).unwrap();
    assert_eq!((again.id, again.recurrence), (2, None));
}

#[test]
fn desfazer_apara_a_descricao_e_o_segundo_desfazer_reconhece_a_linha() {
    let e = env();
    let t = create_transaction(&e.db, &e.despesa()).unwrap();
    let gone = remove_transaction(&e.db, t.id).unwrap();
    let padded = Transaction {
        description: "  Padaria do bairro \u{a0}".into(),
        ..gone
    };
    // TS: [1, "Padaria do bairro"], depois o mesmo id 1, e uma linha só.
    let r = restore_transaction(&e.db, &padded).unwrap();
    assert_eq!((r.id, r.description.as_str()), (1, "Padaria do bairro"));
    let r2 = restore_transaction(&e.db, &padded).unwrap();
    assert_eq!(r2.id, 1);
    assert_eq!(e.count("transactions"), 1);
}

#[test]
fn segundo_desfazer_depois_de_mover_a_linha_de_fatura_grava_de_novo() {
    let e = env();
    let a = create_transaction(&e.db, &e.compra("2026-12-05", 30_000)).unwrap();
    let gone = remove_transaction(&e.db, a.id).unwrap();
    restore_transaction(&e.db, &gone).unwrap();
    let moved = move_to_invoice(&e.db, a.id, 1).unwrap();
    assert_eq!(
        (moved[0].id, moved[0].invoice_id, moved[0].invoice_moved),
        (1, Some(2), true)
    );
    // A fatura mudou: não é "a mesma linha" (`alreadyBack` compara a fatura). TS: id 2 na fatura 1, sem "movida".
    let again = restore_transaction(&e.db, &gone).unwrap();
    assert_eq!(
        (again.id, again.invoice_id, again.invoice_moved),
        (2, Some(1), false)
    );
    let all: Vec<(i64, Option<i64>)> = all_transactions(&e.db)
        .unwrap()
        .iter()
        .map(|r| (r.id, r.invoice_id))
        .collect();
    assert_eq!(all, [(2, Some(1)), (1, Some(2))]);
}

#[test]
fn ids_repetidos_no_mesmo_pacote_o_segundo_ganha_id_novo() {
    let e = env();
    let t = create_transaction(&e.db, &e.despesa()).unwrap();
    let gone = remove_transaction(&e.db, t.id).unwrap();
    let second = Transaction {
        description: "Segunda".into(),
        ..gone.clone()
    };
    // TS: [[1, "Padaria do bairro"], [2, "Segunda"]].
    let r = restore_many(&e.db, &[gone, second]).unwrap();
    let got: Vec<(i64, &str)> = r.iter().map(|x| (x.id, x.description.as_str())).collect();
    assert_eq!(got, [(1, "Padaria do bairro"), (2, "Segunda")]);
}

#[test]
fn calendario_no_mesmo_dia_vai_por_id_crescente() {
    let e = env();
    let add = |description: &str, date: &str| {
        create_transaction(
            &e.db,
            &TransactionInput {
                status: TxStatus::Pendente,
                description: description.into(),
                date: date.into(),
                ..e.despesa()
            },
        )
        .unwrap()
        .id
    };
    let a = add("a", "2026-12-10");
    let b = add("b", "2026-12-09");
    let c = add("c", "2026-12-10");
    // TS: [2, 1, 3].
    let ids: Vec<i64> = calendar_rows(&e.db, "2026-12-01", "2026-12-31")
        .unwrap()
        .iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(ids, [b, a, c]);
}

/// Duas etiquetas iguais em minúsculas mas distintas para o NOCASE do SQLite (só dobra ASCII).
fn twin_tags(e: &Env) {
    e.db.exec("INSERT INTO tags (id, name) VALUES (1, 'água'), (2, 'Água')")
        .unwrap();
}

#[test]
fn filtro_de_etiqueta_usa_a_primeira_que_casa() {
    let e = env();
    twin_tags(&e);
    let add = |d: &str| {
        let i = TransactionInput {
            description: d.into(),
            ..e.despesa()
        };
        create_transaction(&e.db, &i).unwrap().id
    };
    let (a, b) = (add("a"), add("b"));
    e.db.run(
        "INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, 1), (?, 2)",
        [a, b],
    )
    .unwrap();
    // TS (`.find`): "água" e "ÁGUA " casam a etiqueta 1 → só [a].
    for tag in ["água", "ÁGUA "] {
        let f = TxFilter {
            tag: Some(tag.into()),
            ..Default::default()
        };
        let ids: Vec<i64> = list_transactions(&e.db, &f)
            .unwrap()
            .rows
            .iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ids, [a], "{tag:?}");
    }
}

#[test]
fn etiqueta_reaproveitada_e_a_ultima_que_casa() {
    let e = env();
    twin_tags(&e);
    // TS (`new Map(...)`, a última vence): ["Água"], sem criar etiqueta nova.
    let t = create_transaction(
        &e.db,
        &TransactionInput {
            tags: vec!["água".into()],
            ..e.despesa()
        },
    )
    .unwrap();
    assert_eq!(t.tags, ["Água"]);
    assert_eq!(e.count("tags"), 2);
}

#[test]
fn pagamento_restaurado_movido_receita_ou_pendente_recusa_com_fatura() {
    let e = env();
    let dez = ensure_invoice(&e.db, e.cartao.id, "2026-12").unwrap();
    let p = pay_invoice(
        &e.db,
        &PaymentInput {
            card_id: e.cartao.id,
            invoice_id: dez.id,
            account_id: e.conta,
            amount_cents: 100,
            date: "2026-12-08".into(),
        },
        "2026-12-08",
    )
    .unwrap();
    let gone = remove_transaction(&e.db, p.id).unwrap();
    // TS: cada um → ["fatura"], nada gravado.
    let tries = [
        Transaction {
            invoice_moved: true,
            ..gone.clone()
        },
        Transaction {
            kind: TxKind::Receita,
            ..gone.clone()
        },
        Transaction {
            status: TxStatus::Pendente,
            ..gone
        },
    ];
    for t in tries {
        assert_eq!(codes(restore_transaction(&e.db, &t)), ["fatura"], "{t:?}");
    }
    assert_eq!(e.count("transactions"), 0);
}

#[test]
fn conta_com_saldo_quebrado_ainda_valida_lancamento_e_pagamento() {
    let e = env();
    // `initial_balance_cents` não tem CHECK de tipo: o TS segue lendo as contas para validar (só id e
    // arquivada importam). TS: criar [1, 1500], editar [1, 999], pagar [3, conta 1, 100], desfazer → 3; 3 linhas.
    e.db.run(
        "UPDATE accounts SET initial_balance_cents = 10.5 WHERE id = ?",
        [e.conta],
    )
    .unwrap();
    let a = create_transaction(&e.db, &e.despesa()).unwrap();
    assert_eq!((a.id, a.amount_cents), (1, 1500));
    let u = update_transaction(
        &e.db,
        a.id,
        &TransactionInput {
            amount_cents: 999,
            ..e.despesa()
        },
    )
    .unwrap();
    assert_eq!((u.id, u.amount_cents), (1, 999));
    let c = create_transaction(&e.db, &e.compra("2026-12-05", 30_000)).unwrap();
    let p = pay_invoice(
        &e.db,
        &PaymentInput {
            card_id: e.cartao.id,
            invoice_id: c.invoice_id.unwrap(),
            account_id: e.conta,
            amount_cents: 100,
            date: "2026-12-08".into(),
        },
        "2026-12-08",
    )
    .unwrap();
    assert_eq!(
        (p.id, p.account_id, p.amount_cents),
        (3, Some(e.conta), 100)
    );
    let gone = remove_transaction(&e.db, p.id).unwrap();
    assert_eq!(restore_transaction(&e.db, &gone).unwrap().id, 3);
    assert_eq!(e.count("transactions"), 3);
}
