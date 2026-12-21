//! Testes de `views` (os 10 casos de base e alguns a mais). Os valores esperados são os de
//! `tests/main/ipc-cards.test.ts` e `tests/main/ipc.test.ts` (o mesmo `makeEnv`, a conta com 100.000 e o
//! `seed()`), e dos roteiros gravados deles.

use super::*;
use crate::repo::accounts::{create_account, update_account, AccountInput, AccountPatch};
use crate::repo::cards::{create_card, list_invoices, update_card};
use crate::repo::categories::list_categories;
use crate::repo::recurrences::{create_recurrence, set_paused, settle_occurrence};
use crate::repo::test_db::{mem, one};
use crate::repo::transactions::{all_transactions, create_transaction, pay_invoice};
use crate::shared::api::AgendaItem;
use crate::shared::money::MAX_CENTS;
use crate::shared::types::{
    AccountType, Card, CardInput, CardPatch, CategoryKind, InvoiceState, PaymentInput,
    RecurrenceInput, RecurrenceUnit, TransactionInput, TxKind, TxStatus,
};
use serde_json::json;

const DEZ15: &str = "2026-12-15";

struct Env {
    db: Db,
    conta: i64,
    destino: i64,
    mercado: i64,
    restaurante: i64,
    salario: i64,
    cartao: Card,
    /// `env.despesa`: paga, na conta, Mercado.
    despesa: TransactionInput,
    /// `env.compra`: no cartão, Mercado.
    compra: TransactionInput,
    /// `conta` de `ipc-cards.test.ts`: Internet, mensal, automática, 9.990 a partir de 05/01/2027.
    internet: RecurrenceInput,
}

/// `makeEnv()` + `updateAccount(conta, { initialBalanceCents: 100_000 })` do `beforeEach` de `ipc-cards`.
fn env() -> Env {
    let db = mem();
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
    let antiga = account("Antiga", AccountType::Dinheiro);
    let archive = AccountPatch {
        archived: Some(true),
        ..Default::default()
    };
    update_account(&db, antiga, &archive).unwrap();
    let cats = list_categories(&db).unwrap();
    let cat = |name: &str, kind| {
        cats.iter()
            .find(|c| c.name == name && c.kind == kind)
            .unwrap()
            .id
    };
    let mercado = cat("Mercado", CategoryKind::Despesa);
    let restaurante = cat("Restaurante", CategoryKind::Despesa);
    let salario = cat("Salário", CategoryKind::Receita);
    let internet_cat = cat("Internet e telefone", CategoryKind::Despesa);
    let cartao = create_card(
        &db,
        &CardInput {
            name: "Nubank".into(),
            limit_cents: 500_000,
            closing_day: 10,
            due_day: 20,
            pay_account_id: Some(conta),
            art_key: None,
        },
    )
    .unwrap();
    let balance = AccountPatch {
        initial_balance_cents: Some(100_000.0),
        ..Default::default()
    };
    update_account(&db, conta, &balance).unwrap();
    let despesa = TransactionInput {
        person_id: None,
        kind: TxKind::Despesa,
        status: TxStatus::Pago,
        date: "2026-12-01".into(),
        amount_cents: 1500,
        account_id: Some(conta),
        card_id: None,
        dest_account_id: None,
        category_id: Some(mercado),
        description: "Padaria do bairro".into(),
        notes: String::new(),
        tags: vec![],
        invoice_month: None,
        installments: None,
    };
    let compra = TransactionInput {
        amount_cents: 30_000,
        account_id: None,
        card_id: Some(cartao.id),
        description: "Fone de ouvido".into(),
        ..despesa.clone()
    };
    let internet = RecurrenceInput {
        business_day: None,
        person_id: None,
        kind: TxKind::Despesa,
        account_id: Some(conta),
        card_id: None,
        dest_account_id: None,
        category_id: Some(internet_cat),
        description: "Internet".into(),
        notes: String::new(),
        unit: RecurrenceUnit::Mes,
        every: 1,
        start_date: "2027-01-05".into(),
        end_date: None,
        auto: true,
        amount_cents: 9_990,
    };
    Env {
        db,
        conta,
        destino,
        mercado,
        restaurante,
        salario,
        cartao,
        despesa,
        compra,
        internet,
    }
}

impl Env {
    fn tx(&self, base: &TransactionInput, f: impl FnOnce(&mut TransactionInput)) -> i64 {
        let mut i = base.clone();
        f(&mut i);
        create_transaction(&self.db, &i).unwrap().id
    }

    fn buy(&self, date: &str, cents: i64) -> i64 {
        self.tx(&self.compra, |i| {
            i.date = date.into();
            i.amount_cents = cents;
        })
    }

    fn pending(&self, date: &str, cents: i64) -> i64 {
        self.tx(&self.despesa, |i| {
            i.status = TxStatus::Pendente;
            i.date = date.into();
            i.amount_cents = cents;
        })
    }

    fn invoice_id(&self, card: i64, month: &str) -> i64 {
        list_invoices(&self.db, card)
            .unwrap()
            .into_iter()
            .find(|i| i.close_month == month)
            .unwrap()
            .id
    }

    fn pay(&self, month: &str, cents: i64, date: &str, today: &str) {
        let p = PaymentInput {
            card_id: self.cartao.id,
            invoice_id: self.invoice_id(self.cartao.id, month),
            account_id: self.conta,
            amount_cents: cents,
            date: date.into(),
        };
        pay_invoice(&self.db, &p, today).unwrap();
    }

    /// `seed()`: 30.000 no cartão em 20/11 (fatura de dezembro, fecha 10/12) e 10.000 em 3x em 12/12.
    fn seed(&self) {
        self.buy("2026-11-20", 30_000);
        self.tx(&self.compra, |i| {
            i.date = "2026-12-12".into();
            i.amount_cents = 10_000;
            i.installments = Some(3);
        });
    }

    fn months(&self) -> Vec<String> {
        list_invoices(&self.db, self.cartao.id)
            .unwrap()
            .into_iter()
            .map(|i| i.close_month)
            .collect()
    }
}

fn brief(items: &[CalendarEntry]) -> Vec<(String, String)> {
    items
        .iter()
        .map(|i| {
            let v = serde_json::to_value(i).unwrap();
            (
                v["type"].as_str().unwrap().to_string(),
                v["date"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect()
}

fn net_worth(d: &Dashboard) -> Vec<(String, i64)> {
    d.net_worth
        .iter()
        .map(|p| (p.month.clone(), p.cents))
        .collect()
}

#[test]
fn painel_saldo_total_e_contas_menos_devido() {
    let e = env();
    e.seed();
    let d = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!(
        (
            d.accounts_cents,
            d.cards_owed_cents,
            d.cards_committed_cents,
            d.total_cents
        ),
        (100_000, 33_334, 6_666, 66_666)
    );
    // jul a out: só a conta; nov: − 30.000 (já devida em 30/11); dez: − 33.334 (só a 1ª parcela).
    assert_eq!(
        net_worth(&d),
        [
            ("2026-07".to_string(), 100_000),
            ("2026-08".to_string(), 100_000),
            ("2026-09".to_string(), 100_000),
            ("2026-10".to_string(), 100_000),
            ("2026-11".to_string(), 70_000),
            ("2026-12".to_string(), 66_666),
        ]
    );
    // A compra de 20/11 conta em novembro; em dezembro, só a 1ª parcela.
    assert_eq!((d.income_cents, d.expense_cents), (0, 3_334));
}

#[test]
fn pagar_a_fatura_nao_muda_o_saldo_total() {
    let e = env();
    e.seed();
    let before = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    e.pay("2026-12", 30_000, DEZ15, DEZ15);
    let after = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!(after.total_cents, before.total_cents);
    assert_eq!(net_worth(&after), net_worth(&before));
    assert_eq!(
        (after.accounts_cents, after.cards_owed_cents),
        (70_000, 3_334)
    );
    assert_eq!(
        (after.income_cents, after.expense_cents),
        (before.income_cents, before.expense_cents)
    );
    // Dezembro está pago; a aberta não é conta a vencer: a agenda fica sem fatura.
    assert!(!after
        .agenda
        .iter()
        .any(|i| matches!(i, AgendaItem::Fatura { .. })));
}

#[test]
fn agenda_tem_no_maximo_seis_e_o_contador_conta_todos_os_pendentes() {
    // `ipc.test.ts`: sete pendentes de 10 a 16/12 e um pago; hoje 07/12.
    let e = env();
    for d in 10..=16 {
        e.pending(&format!("2026-12-{d}"), 1_000);
    }
    e.tx(&e.despesa, |i| {
        i.date = "2026-12-03".into();
        i.amount_cents = 500;
    });
    let d = dashboard(&e.db, PeriodKind::Mes, "2026-12-07", "2026-12-07").unwrap();
    assert_eq!(d.agenda.len(), 6);
    assert_eq!(d.pending_count, 7);
    let dates: Vec<&str> = d
        .agenda
        .iter()
        .map(|i| match i {
            AgendaItem::Lancamento { date, .. } => date.as_str(),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(
        dates,
        [
            "2026-12-10",
            "2026-12-11",
            "2026-12-12",
            "2026-12-13",
            "2026-12-14",
            "2026-12-15"
        ]
    );

    // `ipc-cards`: a aberta de outro cartão vence antes das contas e nunca toma um dos 6 lugares (fica de fora
    // antes do limite).
    let e = env();
    e.seed();
    let outro = create_card(
        &e.db,
        &CardInput {
            name: "Outro".into(),
            limit_cents: 100_000,
            closing_day: 1,
            due_day: 5,
            pay_account_id: Some(e.conta),
            art_key: None,
        },
    )
    .unwrap();
    e.tx(&e.compra, |i| {
        i.card_id = Some(outro.id);
        i.date = "2026-12-12".into();
        i.amount_cents = 2_000;
    });
    for d in 6..=12 {
        e.pending(&format!("2027-01-{d:02}"), 1_000 + d);
    }
    let d = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    let got: Vec<(String, String)> = d
        .agenda
        .iter()
        .map(|i| match i {
            AgendaItem::Lancamento { date, .. } => ("lancamento".to_string(), date.clone()),
            AgendaItem::Fatura { date, .. } => ("fatura".to_string(), date.clone()),
            AgendaItem::Previsto { date, .. } => ("previsto".to_string(), date.clone()),
        })
        .collect();
    assert_eq!(
        got,
        pairs(&[
            ("fatura", "2026-12-20"),
            ("lancamento", "2027-01-06"),
            ("lancamento", "2027-01-07"),
            ("lancamento", "2027-01-08"),
            ("lancamento", "2027-01-09"),
            ("lancamento", "2027-01-10"),
        ])
    );
    assert_eq!(d.pending_count, 7);
    // O devido dos dois cartões continua inteiro (as abertas contam no cartão, não na agenda).
    assert_eq!(d.cards_owed_cents, 30_000 + 3_334 + 2_000);
}

#[test]
fn cartao_arquivado_vem_zerado_sem_fatura_aberta_nem_a_pagar() {
    let e = env();
    e.seed();
    let archive = CardPatch {
        archived: Some(true),
        ..Default::default()
    };
    update_card(&e.db, e.cartao.id, &archive, DEZ15).unwrap();
    let list = card_summaries(&e.db, DEZ15).unwrap();
    assert_eq!(list.len(), 1);
    let v = serde_json::to_value(&list[0]).unwrap();
    assert_eq!(v["archived"], json!(true));
    assert_eq!(v["current"], json!(null));
    assert_eq!(v["due"], json!(null));
    // `availableCents: 0`, não `null`; o mês aberto é calculado.
    assert_eq!(
        v["position"],
        json!({ "owedCents": 0, "committedCents": 0, "availableCents": 0, "openMonth": "2027-01" })
    );
    assert_eq!(
        (v["unallocatedCents"].clone(), v["advanceCents"].clone()),
        (json!(0), json!(0))
    );
    // Arquivado não grava faturas, nem lendo bem depois.
    let before = e.months();
    let later = card_summaries(&e.db, "2027-06-15").unwrap();
    assert_eq!(later[0].position.open_month, "2027-07");
    let card = crate::repo::cards::get_card(&e.db, e.cartao.id).unwrap();
    assert_eq!(card_invoices(&e.db, &card, "2027-06-15").unwrap().len(), 4);
    assert_eq!(e.months(), before);
    // O painel tira o devido dele do saldo total.
    let d = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!((d.cards_owed_cents, d.total_cents), (0, 100_000));
}

#[test]
fn ler_as_faturas_cria_as_linhas_que_faltam_ate_a_aberta() {
    // "fatura seguinte nunca gravada": só novembro existe; a leitura em 15/12 grava dezembro e janeiro.
    let e = env();
    e.buy("2026-11-05", 30_000);
    assert_eq!(e.months(), ["2026-11"]);
    let views = card_invoices(&e.db, &e.cartao, DEZ15).unwrap();
    assert_eq!(e.months(), ["2026-11", "2026-12", "2027-01"]);
    let got: Vec<(String, InvoiceState, bool, i64)> = views
        .iter()
        .map(|v| {
            (
                v.invoice.close_month.clone(),
                v.state,
                v.rolled_over,
                v.due_cents,
            )
        })
        .collect();
    assert_eq!(
        got,
        [
            ("2026-11".to_string(), InvoiceState::Fechada, true, 0),
            ("2026-12".to_string(), InvoiceState::Fechada, false, 30_000),
            ("2027-01".to_string(), InvoiceState::Aberta, false, 0),
        ]
    );
    // A de novembro vencida ainda é a pagar em dezembro, pela de dezembro.
    let list = card_summaries(&e.db, DEZ15).unwrap();
    let due = list[0].due.as_ref().unwrap();
    assert_eq!(
        (due.invoice.close_month.as_str(), due.due_cents),
        ("2026-12", 30_000)
    );

    // Se a gravação falhar, a leitura segue com o que há.
    e.db.exec(
        "CREATE TEMP TRIGGER falha BEFORE INSERT ON invoices BEGIN SELECT RAISE(ABORT, 'disco cheio'); END",
    )
    .unwrap();
    let views = card_invoices(&e.db, &e.cartao, "2027-04-15").unwrap();
    assert_eq!(views.len(), 3);
    assert_eq!(e.months(), ["2026-11", "2026-12", "2027-01"]);
    let list = card_summaries(&e.db, "2027-04-15").unwrap();
    assert!(list[0].current.is_none());
    dashboard(&e.db, PeriodKind::Mes, "2027-04-15", "2027-04-15").unwrap();
    calendar(&e.db, "2027-04-01", "2027-04-30", "2027-04-15", false).unwrap();
    e.db.exec("DROP TRIGGER falha").unwrap();
    // De volta: a cadeia inteira até a aberta (maio), sem pular mês.
    card_invoices(&e.db, &e.cartao, "2027-04-15").unwrap();
    assert_eq!(
        e.months(),
        ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05"]
    );
}

#[test]
fn calendario_com_dias_traz_o_total_so_ate_hoje() {
    let e = env();
    e.tx(&e.despesa, |i| {
        i.date = "2026-12-03".into();
        i.amount_cents = 1_000;
    });
    e.tx(&e.despesa, |i| {
        i.date = "2026-12-03".into();
        i.amount_cents = 500;
    });
    e.buy("2026-12-03", 2_000);
    e.tx(&e.compra, |i| {
        i.kind = TxKind::Receita;
        i.date = "2026-12-03".into();
        i.amount_cents = 300;
    });
    e.tx(&e.despesa, |i| {
        i.kind = TxKind::Receita;
        i.category_id = Some(e.salario);
        i.date = "2026-12-05".into();
        i.amount_cents = 9_000;
    });
    e.tx(&e.despesa, |i| {
        i.kind = TxKind::Transferencia;
        i.dest_account_id = Some(e.destino);
        i.category_id = None;
        i.date = "2026-12-05".into();
        i.amount_cents = 5_000;
    });
    e.pay("2026-12", 100, "2026-12-05", DEZ15);
    e.pending("2026-12-06", 77);
    // Hoje conta; depois de hoje, não.
    e.tx(&e.despesa, |i| {
        i.date = DEZ15.into();
        i.amount_cents = 250;
    });
    e.tx(&e.despesa, |i| {
        i.date = "2026-12-20".into();
        i.amount_cents = 400;
    });
    let mut fixa = e.internet.clone();
    fixa.start_date = "2026-12-07".into();
    create_recurrence(&e.db, &fixa, DEZ15).unwrap();

    let items = calendar(&e.db, "2026-12-01", "2026-12-31", DEZ15, true).unwrap();
    let days: Vec<serde_json::Value> = items
        .iter()
        .filter(|i| matches!(i, CalendarEntry::Day(_)))
        .map(|i| serde_json::to_value(i).unwrap())
        .collect();
    assert_eq!(
        days,
        [
            json!({ "type": "dia", "date": "2026-12-03", "spentCents": 3_200, "receivedCents": 0, "count": 4, "amountCents": 3_200 }),
            json!({ "type": "dia", "date": "2026-12-05", "spentCents": 0, "receivedCents": 9_000, "count": 1, "amountCents": 0 }),
            json!({ "type": "dia", "date": "2026-12-07", "spentCents": 9_990, "receivedCents": 0, "count": 1, "amountCents": 9_990 }),
            json!({ "type": "dia", "date": "2026-12-15", "spentCents": 250, "receivedCents": 0, "count": 1, "amountCents": 250 }),
        ]
    );
    // No mesmo dia o total vem antes do lançamento (a conta fixa continua item).
    let b = brief(&items);
    let at = |t: &str, d: &str| b.iter().position(|x| x.0 == t && x.1 == d).unwrap();
    assert_eq!(at("lancamento", "2026-12-07"), at("dia", "2026-12-07") + 1);
    // Sem `days`, nenhum total; com a faixa toda depois de hoje, também nenhum.
    let plain = calendar(&e.db, "2026-12-01", "2026-12-31", DEZ15, false).unwrap();
    assert!(!plain.iter().any(|i| matches!(i, CalendarEntry::Day(_))));
    assert_eq!(plain.len() + days.len(), items.len());
    let ahead = calendar(&e.db, "2027-01-01", "2027-01-31", DEZ15, true).unwrap();
    assert!(!ahead.iter().any(|i| matches!(i, CalendarEntry::Day(_))));
}

#[test]
fn fatura_que_passou_o_resto_adiante_nao_marca_vencimento() {
    // Dez: 30.000 com 10.000 pagos (sobram 20.000); jan: 5.000 de compras novas. Hoje 20/01: jan vence hoje.
    let e = env();
    e.buy("2026-11-20", 30_000);
    e.pay("2026-12", 10_000, DEZ15, DEZ15);
    e.buy("2026-12-20", 5_000);
    let jan20 = "2027-01-20";
    let cal = calendar(&e.db, "2026-12-01", "2027-01-31", jan20, false).unwrap();
    let faturas: Vec<serde_json::Value> = cal
        .iter()
        .filter(|i| matches!(i, CalendarEntry::Agenda(AgendaItem::Fatura { .. })))
        .map(|i| serde_json::to_value(i).unwrap())
        .collect();
    assert_eq!(faturas.len(), 1, "{faturas:?}");
    assert_eq!(faturas[0]["date"], json!("2027-01-20"));
    assert_eq!(faturas[0]["amountCents"], json!(25_000));
    assert_eq!(faturas[0]["state"], json!("fechada"));
    let dez = card_invoices(&e.db, &e.cartao, jan20).unwrap();
    assert!(dez[0].rolled_over);
    let d = dashboard(&e.db, PeriodKind::Mes, jan20, jan20).unwrap();
    let agenda: Vec<(i64, i64)> = d
        .agenda
        .iter()
        .filter_map(|i| match i {
            AgendaItem::Fatura {
                invoice_id,
                amount_cents,
                ..
            } => Some((*invoice_id, *amount_cents)),
            _ => None,
        })
        .collect();
    assert_eq!(agenda, [(e.invoice_id(e.cartao.id, "2027-01"), 25_000)]);
    assert_eq!((d.month_to_pay_cents, d.cards_owed_cents), (25_000, 25_000));
}

#[test]
fn fechamento_leva_o_valor_ate_agora_e_null_depois_de_fechar() {
    let e = env();
    e.seed(); // dez fechada (30.000); jan aberta (3.334); fev, mar futuras
    let items = calendar(&e.db, "2026-12-01", "2027-01-31", DEZ15, false).unwrap();
    assert_eq!(
        brief(&items),
        pairs(&[
            ("fechamento", "2026-12-10"),
            ("fatura", "2026-12-20"),
            ("fechamento", "2027-01-10"),
            ("fatura", "2027-01-20"),
        ])
    );
    let v: Vec<serde_json::Value> = items
        .iter()
        .map(|i| serde_json::to_value(i).unwrap())
        .collect();
    assert_eq!(v[0]["soFarCents"], json!(null));
    assert_eq!(v[0]["amountCents"], json!(0));
    assert_eq!(v[1]["amountCents"], json!(30_000));
    assert_eq!(v[1]["state"], json!("fechada"));
    assert_eq!(v[2]["soFarCents"], json!(3_334));
    assert_eq!(v[2]["amountCents"], json!(3_334));
    assert_eq!(v[3]["amountCents"], json!(3_334));
    assert_eq!(v[3]["state"], json!("aberta"));
    for i in &v {
        assert!(i["amountCents"].is_i64(), "{i}");
        assert!(i.get("remainingCents").is_none(), "{i}");
    }
}

#[test]
fn total_do_mes_da_recorrencia_soma_o_cobrado_e_o_previsto() {
    let e = env();
    let mut semanal = e.internet.clone();
    semanal.unit = RecurrenceUnit::Semana;
    semanal.start_date = "2026-12-01".into();
    semanal.amount_cents = 1_000;
    let r = create_recurrence(&e.db, &semanal, DEZ15).unwrap();
    // 01, 08 e 15 já cobrados; 22 e 29 ainda caem em dezembro.
    let month = |e: &Env| {
        recurrence_summaries(&e.db, DEZ15)
            .unwrap()
            .into_iter()
            .find(|s| s.view.recurrence.id == r.id)
            .unwrap()
    };
    let s = month(&e);
    assert_eq!((s.month_cents, s.attention), (5_000, false));
    set_paused(&e.db, r.id, true, DEZ15).unwrap();
    assert_eq!(month(&e).month_cents, 3_000);
    // O JSON leva os campos da recorrência, `monthCents` e `attention`.
    let v = serde_json::to_value(month(&e)).unwrap();
    assert_eq!(
        (
            v["monthCents"].clone(),
            v["attention"].clone(),
            v["state"].clone()
        ),
        (json!(3_000), json!(false), json!("pausada"))
    );
}

#[test]
fn previa_de_pagamento_com_valor_zero_ou_data_futura_recusa() {
    let e = env();
    // Cartão sem fatura guardada: nada a abater, tudo vira crédito.
    assert_eq!(
        serde_json::to_value(card_payment_preview(&e.db, e.cartao.id, 700, DEZ15, DEZ15).unwrap())
            .unwrap(),
        json!({ "movements": [], "unallocatedCents": 700 })
    );
    e.seed(); // dez fechada 30.000; jan aberta 3.334; fev 3.333; mar 3.333
    let rows = all_transactions(&e.db).unwrap().len();
    let months = e.months();
    let p = card_payment_preview(&e.db, e.cartao.id, 45_000, DEZ15, DEZ15).unwrap();
    assert_eq!(
        serde_json::to_value(p).unwrap(),
        json!({
            "movements": [
                { "toMonth": "2026-12", "cents": 30_000 }, { "toMonth": "2027-01", "cents": 3_334 },
                { "toMonth": "2027-02", "cents": 3_333 }, { "toMonth": "2027-03", "cents": 3_333 }
            ],
            "unallocatedCents": 5_000
        })
    );
    let codes =
        |cents: i64, date: &str| match card_payment_preview(&e.db, e.cartao.id, cents, date, DEZ15)
        {
            Err(AppError::Validation(c)) => c,
            other => panic!("{other:?}"),
        };
    assert_eq!(codes(0, DEZ15), ["valor"]);
    assert_eq!(codes(-5, DEZ15), ["valor"]);
    assert_eq!(codes(MAX_CENTS + 1, DEZ15), ["valor"]);
    assert_eq!(codes(100, "2026-12-16"), ["data"]);
    assert_eq!(codes(0, "2026-12-16"), ["valor", "data"]);
    assert!(card_payment_preview(&e.db, e.cartao.id, MAX_CENTS, DEZ15, DEZ15).is_ok());
    // O cartão é procurado antes de conferir o valor.
    assert!(matches!(
        card_payment_preview(&e.db, 999, 0, DEZ15, DEZ15),
        Err(AppError::NotFound("Cartão"))
    ));
    // Só leitura.
    assert_eq!(all_transactions(&e.db).unwrap().len(), rows);
    assert_eq!(e.months(), months);
}

#[test]
fn estorno_com_data_futura_nao_abate_o_que_pagar_hoje() {
    // As faturas e a prévia leem as somas até hoje (`asOf` = hoje, nunca o padrão `9999-12-31`).
    let e = env();
    e.buy("2026-11-20", 30_000);
    e.tx(&e.compra, |i| {
        i.kind = TxKind::Receita;
        i.date = "2026-12-20".into();
        i.amount_cents = 10_000;
    });
    let facts = |today: &str| {
        let list = card_summaries(&e.db, today).unwrap();
        let due = list[0].due.as_ref().map(|d| d.due_cents);
        (list[0].position.owed_cents, due)
    };
    assert_eq!(facts(DEZ15), (30_000, Some(30_000)));
    assert_eq!(facts("2026-12-20"), (20_000, Some(20_000)));
    // O estorno de 20/12 cai na fatura de janeiro e aparece à parte (`laterCreditsCents`).
    let views = card_invoices(&e.db, &e.cartao, DEZ15).unwrap();
    let jan = views
        .iter()
        .find(|v| v.invoice.close_month == "2027-01")
        .unwrap();
    assert_eq!(
        (
            jan.credits_cents,
            jan.later_credits_cents,
            jan.unallocated_cents,
            jan.allocations.len()
        ),
        (0, 10_000, 0, 0)
    );
    // A prévia conta só as compras até hoje: a de 20/12 (na aberta) ainda não é devida, e o resto do pagamento
    // fica de crédito.
    e.buy("2026-12-20", 5_000);
    let p = card_payment_preview(&e.db, e.cartao.id, 40_000, DEZ15, DEZ15).unwrap();
    assert_eq!(
        serde_json::to_value(p).unwrap(),
        json!({ "movements": [{ "toMonth": "2026-12", "cents": 30_000 }], "unallocatedCents": 10_000 })
    );
}

#[test]
fn conta_fixa_paga_antes_do_dia_fica_no_dia_da_ocorrencia() {
    let e = env();
    let mut fixa = e.internet.clone();
    fixa.auto = false;
    let r = create_recurrence(&e.db, &fixa, DEZ15).unwrap();
    let paid = settle_occurrence(&e.db, r.id, "2027-01-05", DEZ15, e.conta, DEZ15).unwrap();
    let jan = calendar(&e.db, "2027-01-01", "2027-01-31", DEZ15, false).unwrap();
    let fifth: Vec<serde_json::Value> = jan
        .iter()
        .map(|i| serde_json::to_value(i).unwrap())
        .filter(|v| v["date"] == json!("2027-01-05"))
        .collect();
    assert_eq!(
        fifth,
        [
            json!({ "type": "lancamento", "date": "2027-01-05", "tx": paid, "amountCents": paid.amount_cents })
        ]
    );
    assert!(brief(&jan)
        .iter()
        .all(|(_, d)| d.as_str() >= "2027-01-01" && d.as_str() <= "2027-01-31"));
    // Em dezembro, no dia do pagamento.
    let dez = calendar(&e.db, "2026-12-01", "2026-12-31", DEZ15, false).unwrap();
    assert_eq!(brief(&dez), pairs(&[("lancamento", "2026-12-15")]));
    // As previstas, só de amanhã em diante: a de 05/02 está, a de 05/01 não (já tem linha).
    let ahead = calendar(&e.db, "2027-01-01", "2027-02-28", DEZ15, false).unwrap();
    assert_eq!(
        brief(&ahead),
        pairs(&[("lancamento", "2027-01-05"), ("previsto", "2027-02-05")])
    );
}

#[test]
fn gasto_por_categoria_empata_na_ordem_de_aparicao() {
    // `allTransactions` vem da mais recente para a mais antiga: Restaurante (02/12) aparece antes de Mercado
    // (01/12); no empate, a ordem de primeira aparição fica.
    let e = env();
    e.tx(&e.despesa, |i| {
        i.date = "2026-12-01".into();
        i.amount_cents = 1_000;
    });
    e.tx(&e.despesa, |i| {
        i.date = "2026-12-02".into();
        i.amount_cents = 1_000;
        i.category_id = Some(e.restaurante);
    });
    let academia = list_categories(&e.db)
        .unwrap()
        .into_iter()
        .find(|c| c.name == "Academia")
        .unwrap()
        .id;
    e.tx(&e.despesa, |i| {
        i.date = "2026-12-03".into();
        i.amount_cents = 2_000;
        i.category_id = Some(academia);
    });
    let d = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    let got: Vec<(i64, i64)> = d
        .by_category
        .iter()
        .map(|c| (c.category_id, c.cents))
        .collect();
    assert_eq!(
        got,
        [
            (academia, 2_000),
            (e.restaurante, 1_000),
            (e.mercado, 1_000)
        ]
    );
    // `recent`: os pagos até hoje, do mais recente.
    let recent: Vec<&str> = d.recent.iter().map(|t| t.date.as_str()).collect();
    assert_eq!(recent, ["2026-12-03", "2026-12-02", "2026-12-01"]);
    assert_eq!(one::<i64>(&e.db, "SELECT COUNT(*) FROM transactions"), 3);
}

#[test]
fn escolhas_de_fatura_usam_a_guardada_ou_a_regra() {
    let e = env();
    e.seed();
    let o = invoice_options(&e.db, e.cartao.id, "2026-12-12").unwrap();
    assert_eq!(
        serde_json::to_value(o).unwrap(),
        json!({ "rule": "2027-01", "options": [
            { "closeMonth": "2026-12", "closingDate": "2026-12-10", "dueDate": "2026-12-20" },
            { "closeMonth": "2027-01", "closingDate": "2027-01-10", "dueDate": "2027-01-20" },
            { "closeMonth": "2027-02", "closingDate": "2027-02-10", "dueDate": "2027-02-20" }
        ] })
    );
    // Um mês não guardado sai da regra, e nada é gravado.
    let months = e.months();
    let o = invoice_options(&e.db, e.cartao.id, "2027-05-10").unwrap();
    assert_eq!(o.rule, "2027-06");
    assert_eq!(o.options[2].due_date, "2027-07-20");
    assert_eq!(e.months(), months);
    assert!(matches!(
        invoice_options(&e.db, 999, "2026-12-12"),
        Err(AppError::NotFound("Cartão"))
    ));
}

// ---- Fix round 1: as fronteiras que as fixtures não pegam. Valores do TS (`views.ts` e os repositórios) rodado
// com os mesmos passos.

/// `[type, date, soFarCents, amountCents, state]` de cada item, como o TS mostra (ausente = `null`).
fn closing_brief(items: &[CalendarEntry]) -> Vec<serde_json::Value> {
    items
        .iter()
        .map(|i| {
            let v = serde_json::to_value(i).unwrap();
            json!([
                v["type"],
                v["date"],
                v["soFarCents"],
                v["amountCents"],
                v["state"]
            ])
        })
        .collect()
}

#[test]
fn vencido_antes_do_mes_e_so_o_de_antes_do_dia_1() {
    // Pendentes no dia 1 do mês não são "de antes do mês"; o de 30/11 é.
    let e = env();
    e.pending("2026-12-01", 1_000);
    e.tx(&e.despesa, |i| {
        i.kind = TxKind::Receita;
        i.category_id = Some(e.salario);
        i.status = TxStatus::Pendente;
        i.date = "2026-12-01".into();
        i.amount_cents = 2_000;
    });
    e.pending("2026-11-30", 300);
    let d = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!(
        (
            d.month_to_pay_cents,
            d.overdue_before_month_cents,
            d.month_to_receive_cents,
            d.receive_overdue_before_month_cents
        ),
        (1_300, 300, 2_000, 0)
    );
}

#[test]
fn no_dia_do_fechamento_a_fatura_ja_fechou() {
    // Hoje é 10/01, o fechamento de janeiro (com a 1ª parcela): o fechamento sai sem valor e o vencimento leva o
    // devido das fechadas.
    let e = env();
    e.seed();
    let items = calendar(&e.db, "2027-01-01", "2027-01-31", "2027-01-10", false).unwrap();
    assert_eq!(
        closing_brief(&items),
        [
            json!(["fechamento", "2027-01-10", null, 0, null]),
            json!(["fatura", "2027-01-20", null, 33_334, "fechada"]),
        ]
    );
}

#[test]
fn total_do_mes_usa_o_valor_de_cada_ocorrencia() {
    // Semanal de 1.000 desde 01/12, 2.000 a partir de 20/12: 01, 08 e 15 cobrados (3.000), 22 e 29 a 2.000.
    let e = env();
    let mut semanal = e.internet.clone();
    semanal.unit = RecurrenceUnit::Semana;
    semanal.start_date = "2026-12-01".into();
    semanal.amount_cents = 1_000;
    let r = create_recurrence(&e.db, &semanal, DEZ15).unwrap();
    crate::repo::recurrences::change_amount(&e.db, r.id, "2026-12-20", 2_000).unwrap();
    let s = recurrence_summaries(&e.db, DEZ15).unwrap();
    assert_eq!(
        s.iter()
            .map(|s| (s.month_cents, s.view.current_amount_cents))
            .collect::<Vec<_>>(),
        [(7_000, 1_000)]
    );
}

#[test]
fn calendario_com_dias_que_comeca_hoje_traz_o_dia_de_hoje() {
    let e = env();
    e.tx(&e.despesa, |i| {
        i.date = DEZ15.into();
        i.amount_cents = 250;
    });
    let items = calendar(&e.db, DEZ15, "2026-12-31", DEZ15, true).unwrap();
    assert_eq!(
        closing_brief(&items),
        [json!(["dia", "2026-12-15", null, 250, null])]
    );
}

#[test]
fn previa_sem_a_aberta_guardada_lanca_na_ultima_guardada() {
    // Guardadas só outubro e novembro (a aberta, janeiro, não). Um pagamento de 5.000 já lançado em novembro no
    // mesmo dia vem antes do de prova (mesma fatura, id menor): ele quita metade de outubro, e a prova o resto.
    // Na primeira guardada (outubro) a prova viria antes dele.
    let e = env();
    e.buy("2026-10-05", 10_000);
    e.buy("2026-11-05", 10_000);
    e.pay("2026-11", 5_000, DEZ15, DEZ15);
    assert_eq!(e.months(), ["2026-10", "2026-11"]);
    let p = card_payment_preview(&e.db, e.cartao.id, 20_000, DEZ15, DEZ15).unwrap();
    assert_eq!(
        serde_json::to_value(p).unwrap(),
        json!({ "movements": [{ "toMonth": "2026-10", "cents": 5_000 }, { "toMonth": "2026-11", "cents": 10_000 }],
            "unallocatedCents": 5_000 })
    );
    assert_eq!(e.months(), ["2026-10", "2026-11"]);
}

#[test]
fn fatura_so_com_estorno_marca_o_calendario() {
    // O único movimento de janeiro é um estorno de 12/12 (até hoje): conta como atividade.
    let e = env();
    e.tx(&e.compra, |i| {
        i.kind = TxKind::Receita;
        i.date = "2026-12-12".into();
        i.amount_cents = 300;
    });
    assert_eq!(e.months(), ["2027-01"]);
    let items = calendar(&e.db, "2027-01-01", "2027-01-31", DEZ15, false).unwrap();
    assert_eq!(
        closing_brief(&items),
        [
            json!(["fechamento", "2027-01-10", 0, 0, null]),
            json!(["fatura", "2027-01-20", null, 0, "aberta"]),
        ]
    );
}

#[test]
fn escolhas_usam_as_datas_guardadas_depois_de_mudar_o_cartao() {
    // Fechamento 10 → 15 e vencimento 20 → 25 em 15/12: dezembro (fechada) fica 10/20; janeiro a março mudam.
    let e = env();
    e.seed();
    let p = CardPatch {
        closing_day: Some(15),
        due_day: Some(25),
        ..Default::default()
    };
    update_card(&e.db, e.cartao.id, &p, DEZ15).unwrap();
    let opts = |date: &str| {
        serde_json::to_value(invoice_options(&e.db, e.cartao.id, date).unwrap()).unwrap()
    };
    let c = |m: &str, closing: &str, due: &str| json!({ "closeMonth": m, "closingDate": closing, "dueDate": due });
    assert_eq!(
        opts("2026-12-05"),
        json!({ "rule": "2026-12", "options": [
            c("2026-11", "2026-11-15", "2026-11-25"), c("2026-12", "2026-12-10", "2026-12-20"),
            c("2027-01", "2027-01-15", "2027-01-25")] })
    );
    assert_eq!(
        opts("2027-01-12"),
        json!({ "rule": "2027-01", "options": [
            c("2026-12", "2026-12-10", "2026-12-20"), c("2027-01", "2027-01-15", "2027-01-25"),
            c("2027-02", "2027-02-15", "2027-02-25")] })
    );
    assert_eq!(
        opts("2027-04-20"),
        json!({ "rule": "2027-05", "options": [
            c("2027-04", "2027-04-15", "2027-04-25"), c("2027-05", "2027-05-15", "2027-05-25"),
            c("2027-06", "2027-06-15", "2027-06-25")] })
    );
}

#[test]
fn estorno_maior_que_as_compras_nunca_deixa_valor_negativo() {
    // Janeiro (aberta): compra 1.000, estorno 3.000; fevereiro (futura): compra 500, estorno 2.000. O restante
    // fica negativo, o que falta delas é 0, e os itens do calendário levam 0.
    let e = env();
    e.buy("2026-12-12", 1_000);
    e.tx(&e.compra, |i| {
        i.kind = TxKind::Receita;
        i.date = "2026-12-13".into();
        i.amount_cents = 3_000;
    });
    e.buy("2027-01-12", 500);
    e.tx(&e.compra, |i| {
        i.kind = TxKind::Receita;
        i.date = "2026-12-14".into();
        i.amount_cents = 2_000;
        i.invoice_month = Some(Some("2027-02".into()));
    });
    assert_eq!(e.months(), ["2027-01", "2027-02"]);
    let views: Vec<(String, InvoiceState, i64, i64, i64)> = card_invoices(&e.db, &e.cartao, DEZ15)
        .unwrap()
        .into_iter()
        .map(|v| {
            (
                v.invoice.close_month,
                v.state,
                v.own_remaining_cents,
                v.due_cents,
                v.remaining_cents,
            )
        })
        .collect();
    assert_eq!(
        views,
        [
            ("2027-01".to_string(), InvoiceState::Aberta, 0, 0, -2_000),
            ("2027-02".to_string(), InvoiceState::Aberta, 0, 0, -3_500),
        ]
    );
    let items = calendar(&e.db, "2027-01-01", "2027-02-28", DEZ15, false).unwrap();
    assert_eq!(
        closing_brief(&items),
        [
            json!(["fechamento", "2027-01-10", 0, 0, null]),
            json!(["fatura", "2027-01-20", null, 0, "aberta"]),
            json!(["fechamento", "2027-02-10", 0, 0, null]),
            json!(["fatura", "2027-02-20", null, 0, "aberta"]),
        ]
    );
}

#[test]
fn cobranca_paga_depois_da_faixa_fica_no_dia_da_ocorrencia() {
    // A cobrança de 05/12 foi marcada paga em 03/01: em dezembro aparece no dia 05; em janeiro, no dia 03.
    let e = env();
    let mut fixa = e.internet.clone();
    fixa.start_date = "2026-12-05".into();
    fixa.auto = false;
    let r = create_recurrence(&e.db, &fixa, DEZ15).unwrap();
    let row = all_transactions(&e.db)
        .unwrap()
        .into_iter()
        .find(|t| t.recurrence.as_ref().is_some_and(|l| l.id == r.id))
        .unwrap();
    let input = TransactionInput {
        person_id: None,
        kind: row.kind,
        status: TxStatus::Pago,
        date: "2027-01-03".into(),
        amount_cents: row.amount_cents,
        account_id: row.account_id,
        card_id: row.card_id,
        dest_account_id: row.dest_account_id,
        category_id: row.category_id,
        description: row.description.clone(),
        notes: row.notes.clone(),
        tags: row.tags.clone(),
        invoice_month: None,
        installments: None,
    };
    let moved = crate::repo::transactions::update_transaction(&e.db, row.id, &input).unwrap();
    assert_eq!(
        (
            moved.date.as_str(),
            moved.recurrence.as_ref().map(|l| l.date.as_str())
        ),
        ("2027-01-03", Some("2026-12-05"))
    );
    let tx_date = |items: &[CalendarEntry]| -> Vec<serde_json::Value> {
        items
            .iter()
            .map(|i| {
                let v = serde_json::to_value(i).unwrap();
                json!([v["type"], v["date"], v["tx"]["date"]])
            })
            .collect()
    };
    let dez = calendar(&e.db, "2026-12-01", "2026-12-31", DEZ15, false).unwrap();
    assert_eq!(
        tx_date(&dez),
        [json!(["lancamento", "2026-12-05", "2027-01-03"])]
    );
    let jan = calendar(&e.db, "2027-01-01", "2027-01-31", DEZ15, false).unwrap();
    assert_eq!(
        tx_date(&jan),
        [
            json!(["lancamento", "2027-01-03", "2027-01-03"]),
            json!(["previsto", "2027-01-05", null]),
        ]
    );
}

#[test]
fn depois_de_9999_12_o_mes_volta_para_tras() {
    // `addMonthsToKey` do TS dá os mesmos textos: '10000-0' e depois '1000-01', os dois "antes" de '9999-12'. Com
    // a aberta em 9999-12 o laço do TS (`views.ts:53`) nunca termina; o de `card_invoices` para no primeiro passo
    // que não anda.
    use crate::core::cycle::add_months_to_key;
    let a = add_months_to_key("9999-12", 1);
    let b = add_months_to_key(&a, 1);
    assert_eq!((a.as_str(), b.as_str()), ("10000-0", "1000-01"));
    assert!(a.as_str() <= "9999-12" && b.as_str() <= "9999-12");
}

#[test]
fn entradas_e_saidas_de_cada_mes() {
    let db = crate::repo::test_db::mem();
    db.exec(
        "INSERT INTO accounts (id, name, type) VALUES (1, 'Conta', 'corrente');
         INSERT INTO cards (id, name, closing_day, due_day) VALUES (1, 'Cartão', 1, 10);
         INSERT INTO invoices (id, card_id, close_month, closing_date, due_date) VALUES (1, 1, '2026-12', '2026-12-01', '2026-12-10');
         INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id)
           VALUES ('receita', 'pago', '2026-10-05', 500000, 1, 25),
                  ('despesa', 'pago', '2026-10-06', 120000, 1, 1),
                  ('despesa', 'pendente', '2026-11-06', 99900, 1, 1),
                  ('despesa', 'pago', '2026-12-02', 30000, 1, 1);
         INSERT INTO transactions (kind, status, date, amount_cents, card_id, invoice_id, category_id)
           VALUES ('receita', 'pago', '2026-12-03', 5000, 1, 1, 1);",
    )
    .unwrap();
    let got = super::month_flows(&db, "2026-12", 3).unwrap();
    assert_eq!(
        serde_json::to_value(got).unwrap(),
        serde_json::json!([
            { "month": "2026-10", "incomeCents": 500000, "expenseCents": 120000 },
            { "month": "2026-11", "incomeCents": 0, "expenseCents": 0 },
            { "month": "2026-12", "incomeCents": 0, "expenseCents": 25000 }
        ])
    );
    // Virada de ano.
    let got = super::month_flows(&db, "2027-01", 2).unwrap();
    assert_eq!(got[0].month, "2026-12");
    assert_eq!(got[1].month, "2027-01");
}

#[test]
fn parcelamentos_em_andamento() {
    use crate::clock::FixedClock;
    use crate::ipc::handlers::call_data;
    use serde_json::json;
    let db = crate::repo::test_db::mem();
    let clock = FixedClock::at("2026-12-10T09:00:00").unwrap();
    let call = |channel: &str, args: serde_json::Value| {
        call_data(Some(&db), &clock, channel, args.as_array().unwrap()).unwrap()
    };
    call(
        "grao:accounts.create",
        json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
    );
    call(
        "grao:cards.create",
        json!([{ "name": "Cartão", "limitCents": 900000, "closingDay": 1, "dueDay": 10, "payAccountId": 1 }]),
    );
    call("grao:people.create", json!(["Ana"]));
    let buy = |date: &str, cents: i64, n: i64, what: &str, person: serde_json::Value| {
        let v = call(
            "grao:transactions.create",
            json!([{ "kind": "despesa", "status": "pago", "date": date, "amountCents": cents, "accountId": null,
                "cardId": 1, "categoryId": 1, "installments": n, "description": what, "personId": person }]),
        );
        assert_eq!(v["ok"], true, "{v}");
    };
    // TV: 10 x R$ 100,01 (R$ 1.000,10) desde setembro; Fone: 3 x desde outubro (termina em dezembro: sai); Sofá:
    // 6 x a partir de janeiro (nenhuma chegou ainda).
    buy("2026-09-05", 100_010, 10, "TV", serde_json::Value::Null);
    buy("2026-10-05", 30_000, 3, "Fone", serde_json::Value::Null);
    buy("2027-01-05", 60_000, 6, "Sofá", json!(1));
    let list = call("grao:cards.installments", json!([]));
    let rows = list.as_array().unwrap();
    assert_eq!(rows.len(), 2, "{list}");
    let tv = &rows[0];
    assert_eq!(
        (
            tv["description"].clone(),
            tv["current"].clone(),
            tv["count"].clone(),
            tv["installmentCents"].clone(),
            tv["remainingCents"].clone(),
            tv["remainingCount"].clone(),
            tv["lastDate"].clone(),
            tv["lastDueDate"].clone()
        ),
        (
            json!("TV"),
            json!(4),
            json!(10),
            json!(10_001),
            json!(60_006),
            json!(6),
            json!("2027-06-05"),
            json!("2027-07-10")
        )
    );
    assert!(tv.get("personId").is_none());
    let sofa = &rows[1];
    assert_eq!(
        (
            sofa["current"].clone(),
            sofa["remainingCount"].clone(),
            sofa["personId"].clone()
        ),
        (json!(0), json!(6), json!(1))
    );
    assert_eq!(sofa["remainingCents"], 60_000);
}

/// Dinheiro guardado: o saldo da conta marcada sai do total (e da evolução) e vai para `saved_cents`; guardar
/// (transferir para ela) diminui o total; a receita lançada nela (o rendimento) não é entrada.
#[test]
fn conta_guardada_fica_fora_do_saldo_total_e_das_entradas() {
    use crate::repo::goals::{set_plan, PlanPatch};
    let e = env();
    let tx = |i: TransactionInput| create_transaction(&e.db, &i).unwrap();
    // Guardar 30.000 na Poupança e um rendimento de 250 lançado nela.
    tx(TransactionInput {
        kind: TxKind::Transferencia,
        date: "2026-12-02".into(),
        amount_cents: 30_000,
        dest_account_id: Some(e.destino),
        category_id: None,
        description: "Guardar".into(),
        ..e.despesa.clone()
    });
    tx(TransactionInput {
        kind: TxKind::Receita,
        date: "2026-12-10".into(),
        amount_cents: 250,
        account_id: Some(e.destino),
        category_id: Some(e.salario),
        description: "Rendimento".into(),
        ..e.despesa.clone()
    });
    let before = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!(
        (
            before.accounts_cents,
            before.saved_cents,
            before.income_cents
        ),
        (100_250, 0, 250)
    );
    set_plan(
        &e.db,
        e.destino,
        &PlanPatch {
            saved: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let d = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!(
        (d.accounts_cents, d.total_cents, d.saved_cents),
        (70_000, 70_000, 30_250)
    );
    assert_eq!((d.income_cents, d.expense_cents), (0, 0));
    assert_eq!(net_worth(&d).last().unwrap().1, 70_000);
    assert_eq!(month_flows(&e.db, "2026-12", 1).unwrap()[0].income_cents, 0);
    // Desmarcar volta tudo.
    set_plan(
        &e.db,
        e.destino,
        &PlanPatch {
            saved: Some(false),
            ..Default::default()
        },
    )
    .unwrap();
    let back = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!((back.accounts_cents, back.saved_cents), (100_250, 0));
    assert_eq!(one::<i64>(&e.db, "SELECT COUNT(*) FROM account_plans"), 0);
}

/// Uma despesa (ou receita) lançada como paga com data de amanhã ao fim do mês ainda não mexeu no saldo de hoje: ela
/// entra no "a pagar" (ou "a receber") do mês, senão o previsto do fim do mês sairia sem ela.
#[test]
fn pago_com_data_futura_no_mes_entra_no_a_pagar_e_no_a_receber() {
    let e = env();
    let before = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    let tx = |i: TransactionInput| create_transaction(&e.db, &i).unwrap();
    tx(TransactionInput {
        date: "2026-12-20".into(),
        amount_cents: 80_000,
        description: "Aluguel".into(),
        ..e.despesa.clone()
    });
    tx(TransactionInput {
        kind: TxKind::Receita,
        date: "2026-12-28".into(),
        amount_cents: 5_000,
        category_id: Some(e.salario),
        description: "Extra".into(),
        ..e.despesa.clone()
    });
    // Em janeiro: fora do mês.
    tx(TransactionInput {
        date: "2027-01-02".into(),
        amount_cents: 7_000,
        description: "Janeiro".into(),
        ..e.despesa.clone()
    });
    let d = dashboard(&e.db, PeriodKind::Mes, DEZ15, DEZ15).unwrap();
    assert_eq!(d.accounts_cents, before.accounts_cents);
    assert_eq!(d.month_to_pay_cents, before.month_to_pay_cents + 80_000);
    assert_eq!(
        d.month_to_receive_cents,
        before.month_to_receive_cents + 5_000
    );
    // No dia, já está no saldo e sai do "a pagar".
    let day = dashboard(&e.db, PeriodKind::Mes, "2026-12-20", "2026-12-20").unwrap();
    assert_eq!(day.month_to_pay_cents, before.month_to_pay_cents);
}

/// A fatura aberta que vence neste mês entra no "a pagar" com as compras dela de data depois de hoje (uma parcela que
/// cai antes do fechamento também vence agora).
#[test]
fn a_pagar_do_mes_inclui_compra_futura_da_fatura_aberta_que_vence_no_mes() {
    let e = env();
    let today = "2026-12-05"; // o cartão fecha dia 10 e vence dia 20: a aberta vence em 20/12
    let before = dashboard(&e.db, PeriodKind::Mes, today, today).unwrap();
    create_transaction(
        &e.db,
        &TransactionInput {
            date: "2026-12-03".into(),
            amount_cents: 1_000,
            ..e.compra.clone()
        },
    )
    .unwrap();
    create_transaction(
        &e.db,
        &TransactionInput {
            date: "2026-12-08".into(),
            amount_cents: 20_000,
            ..e.compra.clone()
        },
    )
    .unwrap();
    let d = dashboard(&e.db, PeriodKind::Mes, today, today).unwrap();
    assert_eq!(d.month_to_pay_cents, before.month_to_pay_cents + 21_000);
}
