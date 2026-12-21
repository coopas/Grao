use super::*;
use crate::core::cycle::{invoice_month_for, StoredCycle};
use crate::repo::accounts::{create_account, update_account, AccountInput, AccountPatch};
use crate::repo::test_db::{mem, one, with_clock};
use crate::shared::types::{AccountType, CreditKind};

const CONTA: i64 = 1;
const MERCADO: i64 = 1;

struct Env {
    db: Db,
    nubank: Card,
    reembolso: i64,
}

fn setup(db: Db) -> Env {
    create_account(
        &db,
        &AccountInput {
            name: "Conta".into(),
            type_: AccountType::Corrente,
            initial_balance_cents: 0.0,
            bank: None,
        },
    )
    .unwrap();
    let nubank = create_card(&db, &input("Nubank", 10, 20)).unwrap();
    let reembolso = one(
        &db,
        "SELECT id FROM categories WHERE name = 'Reembolso' AND kind = 'receita'",
    );
    Env {
        db,
        nubank,
        reembolso,
    }
}

fn env() -> Env {
    setup(mem())
}

fn input(name: &str, closing_day: i64, due_day: i64) -> CardInput {
    CardInput {
        name: name.into(),
        limit_cents: 100_000,
        closing_day,
        due_day,
        pay_account_id: Some(CONTA),
        art_key: None,
    }
}

fn patch_closing(day: i64) -> CardPatch {
    CardPatch {
        closing_day: Some(day),
        ..Default::default()
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Compra,
    Estorno,
    Pagamento,
}

/// Grava uma linha de cartão direto no banco (sem passar pelo fluxo de compra). Devolve o id.
fn row(e: &Env, card: &Card, month: &str, date: &str, cents: i64, kind: Kind, moved: bool) -> i64 {
    let inv = ensure_invoice(&e.db, card.id, month).unwrap();
    if kind == Kind::Pagamento {
        return e
            .db
            .run(
                "INSERT INTO transactions (kind, status, date, amount_cents, account_id, dest_card_id, invoice_id) VALUES ('transferencia', 'pago', ?, ?, ?, ?, ?)",
                rusqlite::params![date, cents, CONTA, card.id, inv.id],
            )
            .unwrap()
            .last_insert_rowid;
    }
    let (k, cat) = if kind == Kind::Compra {
        ("despesa", MERCADO)
    } else {
        ("receita", e.reembolso)
    };
    e.db.run(
        "INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, invoice_moved, category_id) VALUES (?, 'pago', ?, ?, ?, ?, ?, ?)",
        rusqlite::params![k, date, cents, card.id, inv.id, i64::from(moved), cat],
    )
    .unwrap()
    .last_insert_rowid
}

fn compra(e: &Env, card: &Card, month: &str, date: &str, cents: i64) -> i64 {
    row(e, card, month, date, cents, Kind::Compra, false)
}

fn parcela(e: &Env, card: &Card, month: &str, date: &str, group: Option<i64>, n: i64) -> i64 {
    let id = compra(e, card, month, date, 3_000);
    e.db.run(
        "UPDATE transactions SET installment_group = ?, installment_number = ?, installment_count = 2 WHERE id = ?",
        rusqlite::params![group.unwrap_or(id), n, id],
    )
    .unwrap();
    id
}

fn month_of(e: &Env, id: i64) -> String {
    e.db.conn()
        .query_row(
            "SELECT i.close_month FROM transactions t JOIN invoices i ON i.id = t.invoice_id WHERE t.id = ?",
            [id],
            |r| r.get(0),
        )
        .unwrap()
}

fn invoice_of(e: &Env, card: &Card, m: &str) -> Option<Invoice> {
    list_invoices(&e.db, card.id)
        .unwrap()
        .into_iter()
        .find(|i| i.close_month == m)
}

fn dates(i: &Option<Invoice>) -> (String, String) {
    let i = i.as_ref().unwrap();
    (i.closing_date.clone(), i.due_date.clone())
}

fn d(a: &str, b: &str) -> (String, String) {
    (a.into(), b.into())
}

fn codes<T: std::fmt::Debug>(r: Res<T>) -> Vec<String> {
    match r {
        Err(AppError::Validation(c)) => c,
        other => panic!("esperava Validation, veio {other:?}"),
    }
}

#[test]
fn cria_lista_e_le_com_nome_aparado_e_recusa_o_invalido() {
    let e = env();
    let c = create_card(
        &e.db,
        &CardInput {
            name: "  Inter  ".into(),
            art_key: Some("contas/corrente".into()),
            ..input("", 20, 28)
        },
    )
    .unwrap();
    assert_eq!(
        c,
        Card {
            id: 2,
            name: "Inter".into(),
            limit_cents: 100_000,
            closing_day: 20,
            due_day: 28,
            pay_account_id: Some(CONTA),
            art_key: Some("contas/corrente".into()),
            archived: false
        }
    );
    assert_eq!(get_card(&e.db, c.id).unwrap(), c);
    assert_eq!(list_cards(&e.db).unwrap(), [e.nubank.clone(), c]);
    assert!(matches!(
        get_card(&e.db, 999),
        Err(AppError::NotFound("Cartão"))
    ));
    assert!(matches!(
        update_card(&e.db, 999, &CardPatch::default(), "2026-12-07"),
        Err(AppError::NotFound("Cartão"))
    ));
    assert!(matches!(
        ensure_invoice(&e.db, 999, "2026-12"),
        Err(AppError::NotFound("Cartão"))
    ));
    let arquivada = create_account(
        &e.db,
        &AccountInput {
            name: "Antiga".into(),
            type_: AccountType::Dinheiro,
            initial_balance_cents: 0.0,
            bank: None,
        },
    )
    .unwrap();
    let ap = AccountPatch {
        archived: Some(true),
        ..Default::default()
    };
    update_account(&e.db, arquivada.id, &ap).unwrap();
    let bad = CardInput {
        name: "".into(),
        limit_cents: -1,
        closing_day: 0,
        due_day: 32,
        pay_account_id: Some(arquivada.id),
        art_key: Some("x".into()),
    };
    assert_eq!(
        codes(create_card(&e.db, &bad)),
        [
            "nome",
            "limite",
            "fechamento",
            "vencimento",
            "conta",
            "arte"
        ]
    );
    assert_eq!(list_cards(&e.db).unwrap().len(), 2);
}

#[test]
fn conta_que_paga_arquivada_vale_se_for_a_mesma() {
    let e = env();
    let ap = AccountPatch {
        archived: Some(true),
        ..Default::default()
    };
    update_account(&e.db, CONTA, &ap).unwrap();
    let p = CardPatch {
        name: Some("Roxinho".into()),
        ..Default::default()
    };
    let c = update_card(&e.db, e.nubank.id, &p, "2026-12-07").unwrap();
    assert_eq!(
        (c.name.as_str(), c.pay_account_id),
        ("Roxinho", Some(CONTA))
    );
    let outro = create_card(
        &e.db,
        &CardInput {
            pay_account_id: None,
            ..input("Inter", 20, 28)
        },
    )
    .unwrap();
    let p = CardPatch {
        pay_account_id: Some(Some(CONTA)),
        ..Default::default()
    };
    assert_eq!(
        codes(update_card(&e.db, outro.id, &p, "2026-12-07")),
        ["conta"]
    );
    // `null` apaga; inválido não muda nada.
    let p = CardPatch {
        pay_account_id: Some(None),
        archived: Some(true),
        ..Default::default()
    };
    let c = update_card(&e.db, e.nubank.id, &p, "2026-12-07").unwrap();
    assert_eq!((c.pay_account_id, c.archived), (None, true));
    let p = CardPatch {
        name: Some("Novo".into()),
        closing_day: Some(32),
        ..Default::default()
    };
    assert_eq!(
        codes(update_card(&e.db, e.nubank.id, &p, "2026-12-07")),
        ["fechamento"]
    );
    assert_eq!(get_card(&e.db, e.nubank.id).unwrap(), c);
}

#[test]
fn fatura_e_criada_uma_vez_com_as_datas_do_cartao_naquele_momento() {
    let e = env();
    let a = ensure_invoice(&e.db, e.nubank.id, "2027-01").unwrap();
    assert_eq!(
        (a.closing_date.as_str(), a.due_date.as_str()),
        ("2027-01-10", "2027-01-20")
    );
    assert_eq!(ensure_invoice(&e.db, e.nubank.id, "2027-01").unwrap(), a);
    // Trocar só o nome não refaz; a fatura existente não é recriada com os dias novos.
    e.db.exec("UPDATE cards SET due_day = 25").unwrap();
    assert_eq!(ensure_invoice(&e.db, e.nubank.id, "2027-01").unwrap(), a);
    let c = create_card(&e.db, &input("Fim", 31, 7)).unwrap();
    let fev = ensure_invoice(&e.db, c.id, "2027-02").unwrap();
    assert_eq!(
        (fev.closing_date.as_str(), fev.due_date.as_str()),
        ("2027-02-28", "2027-03-07")
    );
    for m in ["2026-13", "2026-1", "26-12", "2026-12-01", "", "1899-12"] {
        assert_eq!(
            codes(ensure_invoice(&e.db, e.nubank.id, m)),
            ["fatura"],
            "{m:?}"
        );
    }
    assert_eq!(
        list_invoices(&e.db, e.nubank.id)
            .unwrap()
            .iter()
            .map(|i| i.close_month.as_str())
            .collect::<Vec<_>>(),
        ["2027-01"]
    );
}

#[test]
fn trocar_o_fechamento_refaz_so_as_faturas_nao_fechadas() {
    let e = env();
    let n = e.nubank.clone(); // fechamento 10, vencimento 20
    let nov = ensure_invoice(&e.db, n.id, "2026-11").unwrap();
    let dez = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
    let c = compra(&e, &n, "2027-01", "2026-12-12", 4_000);
    ensure_invoice(&e.db, n.id, "2027-02").unwrap();
    // Só o vencimento: abertas e futuras.
    let p = CardPatch {
        due_day: Some(25),
        ..Default::default()
    };
    update_card(&e.db, n.id, &p, "2026-12-15").unwrap();
    assert_eq!(invoice_of(&e, &n, "2026-11").unwrap(), nov);
    assert_eq!(invoice_of(&e, &n, "2026-12").unwrap(), dez);
    assert_eq!(
        dates(&invoice_of(&e, &n, "2027-01")),
        d("2027-01-10", "2027-01-25")
    );
    assert_eq!(
        dates(&invoice_of(&e, &n, "2027-02")),
        d("2027-02-10", "2027-02-25")
    );
    assert_eq!(month_of(&e, c), "2027-01");
    // Nome e limite não mexem nas faturas.
    let before = list_invoices(&e.db, n.id).unwrap();
    let p = CardPatch {
        name: Some("Outro".into()),
        limit_cents: Some(1),
        ..Default::default()
    };
    update_card(&e.db, n.id, &p, "2026-12-05").unwrap();
    assert_eq!(list_invoices(&e.db, n.id).unwrap(), before);
}

#[test]
fn fatura_aberta_so_muda_se_o_novo_fechamento_ainda_nao_passou() {
    for (today, closing, month) in [
        ("2026-12-09", "2026-12-10", "2027-01"),
        ("2026-12-10", "2026-12-20", "2026-12"),
        ("2026-12-11", "2026-12-20", "2026-12"),
    ] {
        let e = env();
        let c = create_card(&e.db, &input("Inter", 20, 28)).unwrap();
        let id = compra(&e, &c, "2026-12", "2026-12-10", 5_000);
        update_card(&e.db, c.id, &patch_closing(10), today).unwrap();
        assert_eq!(
            invoice_of(&e, &c, "2026-12").unwrap().closing_date,
            closing,
            "{today}"
        );
        assert_eq!(month_of(&e, id), month, "{today}");
    }
    // A aberta que manteve o fechamento antigo tem o vencimento refeito depois dele.
    let e = env();
    let c = create_card(&e.db, &input("Inter", 20, 28)).unwrap();
    ensure_invoice(&e.db, c.id, "2026-12").unwrap();
    update_card(&e.db, c.id, &patch_closing(10), "2026-12-15").unwrap();
    let p = CardPatch {
        due_day: Some(15),
        ..Default::default()
    };
    update_card(&e.db, c.id, &p, "2026-12-15").unwrap();
    assert_eq!(
        dates(&invoice_of(&e, &c, "2026-12")),
        d("2026-12-20", "2027-01-15")
    );
    let jan = ensure_invoice(&e.db, c.id, "2027-01").unwrap();
    assert_eq!(
        (jan.closing_date.as_str(), jan.due_date.as_str()),
        ("2027-01-10", "2027-01-15")
    );
    // Fechamento para mais tarde: fechamento e vencimento mudam juntos.
    let e = env();
    let n = create_card(&e.db, &input("N", 10, 20)).unwrap();
    let dez = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
    update_card(&e.db, n.id, &patch_closing(25), "2026-12-05").unwrap();
    assert_eq!(
        invoice_of(&e, &n, "2026-12").unwrap(),
        Invoice {
            closing_date: "2026-12-25".into(),
            due_date: "2027-01-20".into(),
            ..dez
        }
    );
}

#[test]
fn compras_a_vista_nao_movidas_sao_realocadas_e_parcelas_ficam() {
    let (db, stamp) = with_clock();
    let e = setup(db);
    let n = create_card(&e.db, &input("N", 10, 20)).unwrap();
    ensure_invoice(&e.db, n.id, "2026-12").unwrap();
    let compra15 = compra(&e, &n, "2027-01", "2026-12-15", 4_000);
    let estorno = row(&e, &n, "2027-01", "2026-12-16", 1_000, Kind::Estorno, false);
    let movida = row(&e, &n, "2027-01", "2026-12-15", 4_000, Kind::Compra, true);
    let p1 = parcela(&e, &n, "2027-01", "2026-12-15", None, 1);
    let p2 = parcela(&e, &n, "2027-02", "2027-01-15", Some(p1), 2);
    let pagamento = row(
        &e,
        &n,
        "2027-01",
        "2026-12-04",
        2_000,
        Kind::Pagamento,
        false,
    );
    let ja_na_regra = compra(&e, &n, "2027-01", "2026-12-28", 500);
    // Compra numa fatura cuja regra nova aponta para uma fechada (nov, nunca guardada): fica.
    let fechada = compra(&e, &n, "2026-12", "2026-11-15", 700);
    stamp.set("2026-12-05 09:30:00");
    update_card(&e.db, n.id, &patch_closing(25), "2026-12-05").unwrap();
    let months: Vec<String> = [
        compra15,
        estorno,
        movida,
        p1,
        p2,
        pagamento,
        ja_na_regra,
        fechada,
    ]
    .iter()
    .map(|id| month_of(&e, *id))
    .collect();
    assert_eq!(
        months,
        ["2026-12", "2026-12", "2027-01", "2027-01", "2027-02", "2027-01", "2027-01", "2026-12"]
    );
    assert!(invoice_of(&e, &n, "2026-11").is_none());
    // Só as linhas que mudaram de fatura ganham `updated_at` novo.
    let touched: Vec<i64> = {
        let mut st = e
            .db
            .conn()
            .prepare(
                "SELECT id FROM transactions WHERE updated_at = '2026-12-05 09:30:00' ORDER BY id",
            )
            .unwrap();
        let ids = st.query_map([], |r| r.get(0)).unwrap();
        ids.map(Result::unwrap).collect()
    };
    assert_eq!(touched, [compra15, estorno]);
}

#[test]
fn fechamento_preso_ao_fim_do_mes_realoca_todas_as_nao_fechadas() {
    // 30 → 31 (hoje 15/01/2027): jan e mar mudam, fev e abr não; compras de 30/01 e 30/03 voltam.
    let e = env();
    let today = "2027-01-15";
    let c = create_card(&e.db, &input("Fim", 30, 5)).unwrap();
    for m in [
        "2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05",
    ] {
        ensure_invoice(&e.db, c.id, m).unwrap();
    }
    let specs = [
        ("2026-12", "2026-12-10"),
        ("2027-01", "2027-01-10"),
        ("2027-02", "2027-01-30"),
        ("2027-02", "2027-02-10"),
        ("2027-03", "2027-02-28"),
        ("2027-04", "2027-03-30"),
        ("2027-04", "2027-04-10"),
    ];
    let ids: Vec<i64> = specs
        .iter()
        .enumerate()
        .map(|(k, (m, date))| compra(&e, &c, m, date, 1_000 + k as i64))
        .collect();
    let movida = row(&e, &c, "2027-02", "2027-01-10", 999, Kind::Compra, true);
    let closed_before: Vec<Invoice> = list_invoices(&e.db, c.id)
        .unwrap()
        .into_iter()
        .filter(|i| i.closing_date.as_str() <= today)
        .collect();
    update_card(&e.db, c.id, &patch_closing(31), today).unwrap();
    let after = list_invoices(&e.db, c.id).unwrap();
    for inv in &closed_before {
        assert!(after.contains(inv));
    }
    let stored: Vec<StoredCycle> = after.iter().map(StoredCycle::from).collect();
    let months: Vec<String> = ids.iter().map(|id| month_of(&e, *id)).collect();
    assert_eq!(
        months,
        ["2026-12", "2027-01", "2027-01", "2027-02", "2027-03", "2027-03", "2027-04"]
    );
    for (k, (_, date)) in specs.iter().enumerate() {
        assert_eq!(months[k], invoice_month_for(date, 31, &stored), "{date}");
    }
    assert_eq!(month_of(&e, movida), "2027-02");
}

#[test]
fn somas_e_fluxos_separam_o_que_tem_data_depois_de_hoje() {
    let e = env();
    let n = e.nubank.clone();
    compra(&e, &n, "2026-12", "2026-12-01", 30_000);
    let pag = row(
        &e,
        &n,
        "2026-12",
        "2026-12-12",
        10_000,
        Kind::Pagamento,
        false,
    );
    compra(&e, &n, "2027-01", "2026-12-12", 15_000);
    compra(&e, &n, "2027-01", "2026-12-18", 1_000);
    let est = row(&e, &n, "2027-01", "2026-12-20", 2_000, Kind::Estorno, false);
    let dez = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
    let jan = ensure_invoice(&e.db, n.id, "2027-01").unwrap();
    ensure_invoice(&e.db, n.id, "2027-02").unwrap(); // sem movimento: não aparece
    let sums = |inv: &Invoice, p: i64, lp: i64, c: i64, pay: i64, lc: i64| InvoiceSums {
        invoice_id: inv.id,
        purchases_cents: p,
        later_purchases_cents: Some(lp),
        credits_cents: c,
        payments_cents: pay,
        later_credits_cents: Some(lc),
    };
    assert_eq!(
        invoice_sums(&e.db, n.id, "9999-12-31").unwrap(),
        [
            sums(&dez, 30_000, 0, 0, 10_000, 0),
            sums(&jan, 16_000, 0, 2_000, 0, 0)
        ]
    );
    assert_eq!(
        invoice_sums(&e.db, n.id, "2026-12-15").unwrap(),
        [
            sums(&dez, 30_000, 0, 0, 10_000, 0),
            sums(&jan, 16_000, 1_000, 0, 0, 2_000)
        ]
    );
    let flow = |m: &str, up: bool, cents: i64| CardFlow {
        card_id: n.id,
        close_month: m.into(),
        up_to_as_of: up,
        cents,
    };
    assert_eq!(
        card_flows(&e.db, "2026-12-15").unwrap(),
        [
            flow("2026-12", true, 30_000),
            flow("2026-12", true, -10_000),
            flow("2027-01", true, 15_000),
            flow("2027-01", false, 1_000),
            flow("2027-01", false, -2_000),
        ]
    );
    let credit = |id: i64, inv: &Invoice, kind: CreditKind, date: &str, cents: i64| InvoiceCredit {
        invoice_id: inv.id,
        kind,
        date: date.into(),
        cents,
        id: Some(id),
    };
    assert_eq!(
        invoice_credits(&e.db, n.id, "2026-12-15").unwrap(),
        [credit(
            pag,
            &dez,
            CreditKind::Pagamento,
            "2026-12-12",
            10_000
        )]
    );
    assert_eq!(
        invoice_credits(&e.db, n.id, "2026-12-31").unwrap(),
        [
            credit(pag, &dez, CreditKind::Pagamento, "2026-12-12", 10_000),
            credit(est, &jan, CreditKind::Estorno, "2026-12-20", 2_000)
        ]
    );
    // Cartão arquivado fica fora dos fluxos, mas as somas continuam.
    let p = CardPatch {
        archived: Some(true),
        ..Default::default()
    };
    update_card(&e.db, n.id, &p, "2026-12-15").unwrap();
    assert!(card_flows(&e.db, "2026-12-15").unwrap().is_empty());
    assert_eq!(invoice_sums(&e.db, n.id, "9999-12-31").unwrap().len(), 2);
}
#[test]
fn parcela_seguinte_conta_desde_que_a_fatura_abre() {
    // A 2ª parcela tem a data da compra + 1 mês, mas o banco a lança quando a fatura dela abre: não fica
    // "com data depois de hoje". A 1ª parcela (a compra em si) com data futura continua de fora.
    let e = env();
    let n = e.nubank.clone();
    let p1 = parcela(&e, &n, "2026-12", "2026-12-08", None, 1);
    parcela(&e, &n, "2027-01", "2027-01-08", Some(p1), 2);
    parcela(&e, &n, "2027-01", "2027-01-05", None, 1); // 1ª parcela com data futura
    let jan = ensure_invoice(&e.db, n.id, "2027-01").unwrap();
    let s = invoice_sums(&e.db, n.id, "2026-12-21").unwrap();
    let j = s.iter().find(|x| x.invoice_id == jan.id).unwrap();
    assert_eq!(j.purchases_cents, 6_000);
    assert_eq!(j.later_purchases_cents, Some(3_000));
    let flows: Vec<(bool, i64)> = card_flows(&e.db, "2026-12-21")
        .unwrap()
        .into_iter()
        .filter(|f| f.close_month == "2027-01")
        .map(|f| (f.up_to_as_of, f.cents))
        .collect();
    assert_eq!(flows, [(true, 3_000), (false, 3_000)]);
}

#[test]
fn abatimentos_da_mesma_fatura_saem_por_data_e_nao_por_id() {
    let e = env();
    let n = e.nubank.clone();
    // O id mais baixo tem a data mais tarde: a ordem é `close_month, date, id`.
    let tarde = row(&e, &n, "2026-12", "2026-12-09", 1_000, Kind::Estorno, false);
    let cedo = row(
        &e,
        &n,
        "2026-12",
        "2026-12-02",
        2_000,
        Kind::Pagamento,
        false,
    );
    let ids: Vec<Option<i64>> = invoice_credits(&e.db, n.id, "2026-12-31")
        .unwrap()
        .iter()
        .map(|c| c.id)
        .collect();
    assert!(tarde < cedo);
    assert_eq!(ids, [Some(cedo), Some(tarde)]);
}

/// Uma linha gravada como num arquivo mexido à mão (sem chaves estrangeiras nem CHECKs).
fn raw(db: &Db, sql: &str) {
    db.exec(&format!(
        "PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON; {sql}; PRAGMA ignore_check_constraints = OFF; PRAGMA foreign_keys = ON"
    ))
    .unwrap();
}

// Os esperados destes testes saíram do TS (`src/main/repo/cards.ts` rodado sobre as mesmas linhas).

#[test]
fn conta_que_paga_gravada_fora_do_tipo_segue_como_no_ts() {
    for value in ["1.5", "'abc'"] {
        let db = mem();
        create_account(
            &db,
            &AccountInput {
                name: "A".into(),
                type_: AccountType::Corrente,
                initial_balance_cents: 0.0,
                bank: None,
            },
        )
        .unwrap();
        raw(&db, &format!("INSERT INTO cards (id, name, closing_day, due_day, pay_account_id) VALUES (1, 'C', 10, 20, {value})"));
        // TS: a lista traz 1.5 / "abc"; `Card.pay_account_id` não guarda.
        assert!(
            matches!(list_cards(&db), Err(AppError::Internal(_))),
            "{value}"
        );
        // TS: editar sem trocar a conta → ['conta']; trocando, grava.
        let name = CardPatch {
            name: Some("D".into()),
            ..Default::default()
        };
        assert_eq!(
            codes(update_card(&db, 1, &name, "2026-12-08")),
            ["conta"],
            "{value}"
        );
        let pay = |p: Option<i64>| CardPatch {
            pay_account_id: Some(p),
            ..Default::default()
        };
        assert_eq!(
            update_card(&db, 1, &pay(Some(1)), "2026-12-08")
                .unwrap()
                .pay_account_id,
            Some(1)
        );
        raw(&db, &format!("UPDATE cards SET pay_account_id = {value}"));
        assert_eq!(
            update_card(&db, 1, &pay(None), "2026-12-08")
                .unwrap()
                .pay_account_id,
            None
        );
        raw(&db, &format!("UPDATE cards SET pay_account_id = {value}"));
        // TS: a fatura sai com os dias do cartão.
        let inv = ensure_invoice(&db, 1, "2026-12").unwrap();
        assert_eq!(
            (inv.closing_date.as_str(), inv.due_date.as_str()),
            ("2026-12-10", "2026-12-20")
        );
    }
}

#[test]
fn nome_e_arte_que_nao_sao_utf8_ou_sao_blob_leem_como_no_ts() {
    let db = mem();
    raw(&db, "INSERT INTO cards (id, name, closing_day, due_day, art_key) VALUES (1, CAST(X'2043FF' AS TEXT), 10, 20, CAST(X'63FF' AS TEXT))");
    let c = get_card(&db, 1).unwrap();
    assert_eq!(
        (c.name.as_str(), c.art_key.as_deref()),
        (" C\u{FFFD}", Some("c\u{FFFD}"))
    );
    // TS: a arte decodificada não está na lista → ['arte']; sem arte, grava o nome decodificado e aparado.
    assert_eq!(
        codes(update_card(&db, 1, &CardPatch::default(), "2026-12-08")),
        ["arte"]
    );
    let no_art = CardPatch {
        art_key: Some(None),
        ..Default::default()
    };
    assert_eq!(
        update_card(&db, 1, &no_art, "2026-12-08").unwrap().name,
        "C\u{FFFD}"
    );
    assert_eq!(
        one::<String>(&db, "SELECT hex(name) FROM cards"),
        "43EFBFBD"
    );
    // Blob no nome e na arte: TS ['nome', 'arte']; trocando o nome, ['arte'].
    raw(&db, "INSERT INTO cards (id, name, closing_day, due_day, art_key) VALUES (2, X'43', 10, 20, X'63')");
    assert!(matches!(list_cards(&db), Err(AppError::Internal(_))));
    assert_eq!(
        codes(update_card(&db, 2, &CardPatch::default(), "2026-12-08")),
        ["nome", "arte"]
    );
    let name = CardPatch {
        name: Some("X".into()),
        ..Default::default()
    };
    assert_eq!(codes(update_card(&db, 2, &name, "2026-12-08")), ["arte"]);
}

#[test]
fn conta_com_saldo_fora_do_tipo_ainda_paga_cartao_como_no_ts() {
    for value in ["10.5", "'abc'", "X'35'"] {
        let db = mem();
        raw(&db, &format!("INSERT INTO accounts (id, name, type, initial_balance_cents) VALUES (1, 'A', 'corrente', {value})"));
        // TS: criar e editar o cartão funcionam (o `validateCard` só olha id e arquivada).
        let c = create_card(&db, &input("C", 10, 20)).unwrap();
        let p = CardPatch {
            name: Some("D".into()),
            ..Default::default()
        };
        assert_eq!(
            update_card(&db, c.id, &p, "2026-12-08").unwrap().name,
            "D",
            "{value}"
        );
    }
}

#[test]
fn lancamento_com_valor_ou_data_fora_do_tipo_nas_somas_como_no_ts() {
    let e = env();
    let n = e.nubank.clone();
    let inv = ensure_invoice(&e.db, n.id, "2026-12").unwrap();
    raw(&e.db, &format!(
        "INSERT INTO transactions (id, kind, status, date, amount_cents, card_id, invoice_id, category_id) VALUES (20, 'receita', 'pago', CAST(X'323032362D31322D3032FF' AS TEXT), 300, {}, {}, {})",
        n.id, inv.id, e.reembolso
    ));
    // TS: a data vem decodificada ("2026-12-02�").
    let c = invoice_credits(&e.db, n.id, "9999-12-31").unwrap();
    assert_eq!(
        (c[0].date.as_str(), c[0].cents),
        ("2026-12-02\u{FFFD}", 300)
    );
    // TS: 10.5 nas somas e nos fluxos e "abc" no abatimento; os centavos i64 não guardam.
    raw(&e.db, &format!(
        "INSERT INTO transactions (id, kind, status, date, amount_cents, card_id, invoice_id, category_id) VALUES (21, 'despesa', 'pago', '2026-12-01', 10.5, {}, {}, 1)",
        n.id, inv.id
    ));
    assert!(matches!(
        invoice_sums(&e.db, n.id, "2026-12-15"),
        Err(AppError::Internal(_))
    ));
    assert!(matches!(
        card_flows(&e.db, "2026-12-15"),
        Err(AppError::Internal(_))
    ));
    raw(
        &e.db,
        "UPDATE transactions SET amount_cents = 'abc' WHERE id = 20",
    );
    assert!(matches!(
        invoice_credits(&e.db, n.id, "9999-12-31"),
        Err(AppError::Internal(_))
    ));
    // TS: trocar o fechamento realoca lendo essas linhas sem falhar.
    update_card(&e.db, n.id, &patch_closing(25), "2026-11-01").unwrap();
    assert_eq!(month_of(&e, 21), "2026-12");
}

#[test]
fn arte_do_cartao_aceita_o_logo_de_um_banco_da_lista() {
    let e = env();
    let card = |art: &str| CardInput {
        name: "Cartão".into(),
        limit_cents: 0,
        closing_day: 10,
        due_day: 20,
        pay_account_id: None,
        art_key: Some(art.into()),
    };
    for ok in ["contas/poupanca", "bancos/nubank", "bancos/itau"] {
        assert_eq!(
            create_card(&e.db, &card(ok)).unwrap().art_key.as_deref(),
            Some(ok)
        );
    }
    for bad in [
        "bancos/nao-existe",
        "bancos/",
        "bancos",
        "categorias/mercado",
        "bancos/../x",
    ] {
        assert_eq!(codes(create_card(&e.db, &card(bad))), ["arte"], "{bad}");
    }
}
