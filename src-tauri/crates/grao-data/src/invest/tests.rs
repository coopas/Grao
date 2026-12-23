//! Os casos T01–T20 do plano (docs do projeto) sobre um banco em memória. T04 e T09 estão em `core/di` e `core/tax`;
//! T17 (a amostra real do Banco Central), aqui, no contrato de [`rates`].

use super::link::*;
use super::month::{self, Horizon};
use super::moves::*;
use super::overview::{self, Range};
use super::plan::{self, MonthInput, PlanInput, Policy, Step};
use super::position::{position, Position, World};
use super::rates::{self, BadPayload};
use super::redeem::*;
use super::store::*;
use super::{alerts, goal};
use crate::core::di::is_di_day;
use crate::db::connection::Db;
use crate::repo::accounts::{create_account, update_account, AccountInput, AccountPatch};
use crate::repo::cards::create_card;
use crate::repo::goals::{launch_yield, set_plan, PlanPatch};
use crate::repo::test_db::{mem, one};
use crate::repo::transactions::{
    create_transaction, pay_invoice, remove_transaction, update_transaction,
};
use crate::repo::AppError;
use crate::shared::dates::{add_days, PeriodKind};
use crate::shared::types::*;
use std::collections::BTreeMap;

/// Uma terça-feira.
const TODAY: &str = "2026-12-22";

fn code(e: AppError) -> String {
    match e {
        AppError::Expected { codes, .. } => codes.join(","),
        other => format!("{other:?}"),
    }
}

fn cash(db: &Db, name: &str, cents: i64) -> i64 {
    create_account(
        db,
        &AccountInput {
            name: name.into(),
            type_: AccountType::Corrente,
            initial_balance_cents: cents as f64,
            bank: None,
        },
    )
    .unwrap()
    .id
}

fn contract(product: Product, bp: Option<i64>) -> ProfileInput {
    ProfileInput {
        product,
        institution: String::new(),
        objective: String::new(),
        liquidity: Liquidity::Diaria,
        settle_days: 0,
        partial: true,
        cdi_bp: bp,
        grace_days: None,
        maturity: None,
    }
}

fn input(name: &str, profile: ProfileInput) -> LinkInput {
    LinkInput {
        account_id: None,
        name: Some(name.into()),
        bank: None,
        profile,
        goal_cents: None,
        goal_date: None,
        reserve: None,
        saved: true,
        lots: Vec::new(),
        verified: None,
    }
}

fn lot(acquired: &str, cents: i64) -> OpeningLot {
    OpeningLot {
        acquired_on: acquired.into(),
        yield_start: None,
        cost_cents: cents,
        cdi_bp: None,
        maturity: None,
        grace_until: None,
    }
}

/// Um CDB a 100% do CDI, vazio, vinculado em `day`.
fn cdb(db: &Db, name: &str, day: &str) -> i64 {
    link(db, &input(name, contract(Product::Cdb, Some(10_000))), day)
        .unwrap()
        .profile
        .account_id
}

fn manual(db: &Db, name: &str, day: &str) -> i64 {
    link(db, &input(name, contract(Product::Manual, None)), day)
        .unwrap()
        .profile
        .account_id
}

/// A mesma taxa em todos os dias úteis de `[from, to]`.
fn flat(db: &Db, from: &str, to: &str, pct: &str) {
    let mut m = BTreeMap::new();
    let mut d = from.to_string();
    while d.as_str() <= to {
        if is_di_day(&d) {
            m.insert(d.clone(), pct.to_string());
        }
        d = add_days(&d, 1);
    }
    rates::store_rates(db, &m).unwrap();
}

fn put(db: &Db, account: i64, source: i64, cents: i64, day: &str) -> Moved {
    contribute(
        db,
        &ContributeInput {
            account_id: account,
            source_account_id: Some(source),
            amount_cents: cents,
            date: day.into(),
            ..ContributeInput::default()
        },
        day,
    )
    .unwrap()
}

fn sim(account: i64, want: Want, cents: Option<i64>) -> SimulateInput {
    SimulateInput {
        account_id: account,
        date: None,
        want,
        amount_cents: cents,
        lot_order: None,
    }
}

fn out(account: i64, dest: i64, want: Want, cents: Option<i64>, day: &str) -> RedeemInput {
    RedeemInput {
        account_id: account,
        dest_account_id: dest,
        date: day.into(),
        want,
        amount_cents: cents,
        lot_order: None,
        settled_on: Some(day.into()),
        effective: None,
        only_credit: false,
        note: String::new(),
        request_id: None,
        expected_version: None,
    }
}

fn pos(db: &Db, id: i64, today: &str) -> Position {
    let w = World::load(db, today).unwrap();
    position(&w, w.book.profile(id).unwrap()).unwrap()
}

fn ledger(db: &Db, id: i64, at: &str) -> i64 {
    World::load(db, at).unwrap().ledger(id, at)
}

fn category(db: &Db, art: &str) -> i64 {
    one(
        db,
        &format!("SELECT id FROM categories WHERE art_key = '{art}'"),
    )
}

fn tx(
    kind: TxKind,
    status: TxStatus,
    date: &str,
    cents: i64,
    account: i64,
    category: i64,
) -> TransactionInput {
    TransactionInput {
        category_id: Some(category),
        status,
        ..ledger_row(kind, date, cents, account, None, None, "linha".into(), "")
    }
}

/// O estado de todas as tabelas que guardam fatos, para provar que nada foi gravado.
fn everything(db: &Db) -> String {
    crate::db::dump::dump(db.conn(), false).unwrap().to_string()
}

fn steps(list: &[(&str, i64)]) -> Vec<Step> {
    list.iter()
        .map(|(m, c)| Step {
            from_month: m.to_string(),
            amount_cents: *c,
        })
        .collect()
}

fn save_plan(db: &Db, account: i64, source: i64, day: i64, list: &[(&str, i64)], today: &str) {
    plan::save(
        db,
        &PlanInput {
            account_id: account,
            source_account_id: Some(source),
            day,
            policy: Policy::Mesmo,
            steps: steps(list),
        },
        today,
    )
    .unwrap();
}

#[test]
fn t01_livre_do_mes_sem_contar_credito_futuro() {
    let db = mem();
    let today = "2027-05-05";
    let c = cash(&db, "Conta", 300_000);
    let box_ = manual(&db, "Reserva", today);
    save_plan(&db, box_, c, 10, &[("2027-05", 80_000)], today);
    let bill = category(&db, "categorias/moradia");
    let pay = category(&db, "categorias/salario");
    create_transaction(
        &db,
        &tx(
            TxKind::Despesa,
            TxStatus::Pendente,
            "2027-05-20",
            123_426,
            c,
            bill,
        ),
    )
    .unwrap();
    create_transaction(
        &db,
        &tx(
            TxKind::Receita,
            TxStatus::Pendente,
            "2027-05-28",
            500_000,
            c,
            pay,
        ),
    )
    .unwrap();
    let s = month::summary(&db, None, today).unwrap();
    assert_eq!(s.cash_settled_cents, 300_000);
    assert_eq!(s.bills_pending_cents, 123_426);
    assert_eq!(s.remaining_contribution_cents, 80_000);
    assert_eq!(s.free_today_cents, 96_574);
    assert_eq!(s.expected_income_cents, 500_000);
    assert_eq!(s.month_end_cents, 596_574);
    assert_eq!(
        (s.month.as_str(), s.status, s.until.as_str()),
        ("2027-05", "pendente", "2027-05-31")
    );
    // Até a véspera da próxima renda: a conta do dia 20 ainda entra; a de depois, não.
    let n = month::summary(&db, Some(Horizon::ProximaRenda), today).unwrap();
    assert_eq!(
        (n.until.as_str(), n.free_today_cents),
        ("2027-05-27", 96_574)
    );
    create_transaction(
        &db,
        &tx(
            TxKind::Despesa,
            TxStatus::Pendente,
            "2027-05-30",
            1_000,
            c,
            bill,
        ),
    )
    .unwrap();
    let a = month::summary(&db, None, today).unwrap();
    let b = month::summary(&db, Some(Horizon::ProximaRenda), today).unwrap();
    assert_eq!((a.free_today_cents, b.free_today_cents), (95_574, 96_574));
    // A margem protegida sai do livre.
    crate::repo::settings::set_setting(&db, "margemProtegida", "10000").unwrap();
    assert_eq!(
        month::summary(&db, None, today).unwrap().free_today_cents,
        85_574
    );
}

#[test]
fn t02_aportes_parciais_nao_mudam_o_livre() {
    let db = mem();
    let today = "2027-05-05";
    let c = cash(&db, "Conta", 300_000);
    let box_ = manual(&db, "Reserva", today);
    save_plan(&db, box_, c, 10, &[("2027-05", 80_000)], today);
    let bill = category(&db, "categorias/moradia");
    create_transaction(
        &db,
        &tx(
            TxKind::Despesa,
            TxStatus::Pendente,
            "2027-05-20",
            123_426,
            c,
            bill,
        ),
    )
    .unwrap();
    for (cents, left, status) in [(30_000, 50_000, "parcial"), (50_000, 0, "feito")] {
        put(&db, box_, c, cents, today);
        let s = month::summary(&db, None, today).unwrap();
        assert_eq!(s.remaining_contribution_cents, left);
        assert_eq!(s.free_today_cents, 96_574);
        assert_eq!(s.status, status);
        assert_eq!(s.planned_contribution_cents, 80_000);
    }
    let paid: i64 = one(
        &db,
        "SELECT COUNT(*) FROM transactions WHERE kind = 'despesa' AND status = 'pago'",
    );
    assert_eq!(paid, 0);
    assert_eq!(pos(&db, box_, today).gross_cents, 80_000);
}

#[test]
fn t03_pagar_parte_da_fatura_tira_igual_dos_dois_lados() {
    let db = mem();
    let today = "2027-05-10";
    let c = cash(&db, "Conta", 300_000);
    let card = create_card(
        &db,
        &CardInput {
            name: "Cartão".into(),
            limit_cents: 500_000,
            closing_day: 5,
            due_day: 15,
            pay_account_id: Some(c),
            art_key: None,
        },
    )
    .unwrap();
    let food = category(&db, "categorias/moradia");
    let mut buy = tx(
        TxKind::Despesa,
        TxStatus::Pago,
        "2027-05-02",
        40_000,
        c,
        food,
    );
    buy.account_id = None;
    buy.card_id = Some(card.id);
    create_transaction(&db, &buy).unwrap();
    let before = month::summary(&db, None, today).unwrap();
    assert_eq!(before.bills_pending_cents, 40_000);
    let invoice: i64 = one(
        &db,
        "SELECT invoice_id FROM transactions WHERE card_id IS NOT NULL",
    );
    pay_invoice(
        &db,
        &PaymentInput {
            card_id: card.id,
            invoice_id: invoice,
            account_id: c,
            amount_cents: 15_000,
            date: today.into(),
        },
        today,
    )
    .unwrap();
    let after = month::summary(&db, None, today).unwrap();
    assert_eq!(after.cash_settled_cents, before.cash_settled_cents - 15_000);
    assert_eq!(after.bills_pending_cents, 25_000);
    assert_eq!(after.free_today_cents, before.free_today_cents);
    assert_eq!(
        (after.bills_paid_cents, after.bills_total_cents),
        (15_000, 40_000)
    );
}

/// As contas em aberto do "Meu mês" são as do painel, com vencida, cartão, conta fixa e linha paga adiantada.
#[test]
fn contas_do_mes_batem_com_o_painel() {
    let db = mem();
    let today = "2027-05-10";
    let c = cash(&db, "Conta", 1_000_000);
    let bill = category(&db, "categorias/moradia");
    let pay = category(&db, "categorias/salario");
    for (kind, status, date, cents, cat) in [
        (
            TxKind::Despesa,
            TxStatus::Pendente,
            "2027-03-20",
            1_111,
            bill,
        ),
        (
            TxKind::Despesa,
            TxStatus::Pendente,
            "2027-05-25",
            2_222,
            bill,
        ),
        (TxKind::Despesa, TxStatus::Pago, "2027-05-28", 3_333, bill),
        (
            TxKind::Despesa,
            TxStatus::Pendente,
            "2027-06-01",
            4_444,
            bill,
        ),
        (
            TxKind::Receita,
            TxStatus::Pendente,
            "2027-05-30",
            5_555,
            pay,
        ),
        (
            TxKind::Receita,
            TxStatus::Pendente,
            "2027-04-30",
            6_666,
            pay,
        ),
    ] {
        create_transaction(&db, &tx(kind, status, date, cents, c, cat)).unwrap();
    }
    crate::repo::recurrences::create_recurrence(
        &db,
        &RecurrenceInput {
            kind: TxKind::Despesa,
            account_id: Some(c),
            card_id: None,
            dest_account_id: None,
            category_id: Some(bill),
            description: "Aluguel".into(),
            notes: String::new(),
            unit: RecurrenceUnit::Mes,
            every: 1,
            start_date: "2027-05-20".into(),
            end_date: None,
            auto: false,
            amount_cents: 7_777,
            person_id: None,
            business_day: None,
        },
        today,
    )
    .unwrap();
    let d = crate::views::dashboard(&db, PeriodKind::Mes, today, today).unwrap();
    let s = month::summary(&db, None, today).unwrap();
    assert_eq!(s.bills_pending_cents, d.month_to_pay_cents);
    assert_eq!(s.bills_pending_cents, 1_111 + 2_222 + 3_333 + 7_777);
    assert_eq!(s.expected_income_cents, d.month_to_receive_cents);
    assert_eq!(s.next_month_bills_cents, 4_444 + 7_777);
    assert_eq!(s.cash_settled_cents, d.accounts_cents);
}

#[test]
fn t05_aporte_no_fim_de_semana_comeca_no_dia_util() {
    let db = mem();
    let sat = "2026-12-05";
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", sat);
    let m = put(&db, id, c, 100_000, sat);
    assert_eq!(m.position.lots[0].yield_start, "2026-12-07");
    assert_eq!(m.position.gross_cents, 100_000);
    flat(&db, "2026-12-01", "2026-12-08", "14.90");
    // Segunda: a taxa de sexta não é do lote.
    assert_eq!(pos(&db, id, "2026-12-07").lots[0].factor, "1.00000000");
    // Terça: só a de segunda.
    let p = pos(&db, id, "2026-12-08");
    assert_eq!(p.lots[0].factor, "1.00055131");
    assert_eq!(p.gross_cents, 100_055);
    // Depois do horário: a pessoa diz que rende a partir do dia seguinte.
    let late = contribute(
        &db,
        &ContributeInput {
            account_id: id,
            source_account_id: Some(c),
            amount_cents: 1_000,
            date: "2026-12-08".into(),
            yield_start: Some("2026-12-09".into()),
            ..ContributeInput::default()
        },
        "2026-12-08",
    )
    .unwrap();
    assert_eq!(late.position.lots[1].yield_start, "2026-12-09");
    // 25/12 (sexta, feriado) não rende nem falta.
    let xmas = cdb(&db, "Natal", "2026-12-24");
    put(&db, xmas, c, 100_000, "2026-12-24");
    flat(&db, "2026-12-09", "2026-12-24", "14.90");
    let p = pos(&db, xmas, "2026-12-28");
    assert_eq!(
        (p.lots[0].factor.as_str(), p.status),
        ("1.00055131", "em-dia")
    );
}

const REAL: &str = r#"[{"data":"02/01/2025","valor":"12.15"},{"data":"03/01/2025","valor":"12.15"},{"data":"06/01/2025","valor":"12.15"},{"data":"07/01/2025","valor":"12.15"},{"data":"08/01/2025","valor":"12.15"},{"data":"09/01/2025","valor":"12.15"},{"data":"10/01/2025","valor":"12.15"}]"#;

/// T17: a resposta de verdade do Banco Central para 02 a 10/01/2025 (guardada em 22/12/2026).
#[test]
fn t17_contrato_da_resposta_do_banco_central() {
    let got = rates::parse_payload(REAL, "2025-01-02", "2025-01-10").unwrap();
    assert_eq!(got.len(), 7);
    assert!(got.values().all(|v| v == "12.15"));
    assert!(got.keys().all(|d| is_di_day(d)));
    assert_eq!((rates::CDI, rates::UNIT), (4389, "PCT_AA_252"));
}

#[test]
fn t06_resposta_ruim_nao_apaga_nem_inventa() {
    let db = mem();
    rates::store_payload(&db, REAL, "2025-01-02", "2025-01-10")
        .unwrap()
        .unwrap();
    let before = everything(&db);
    for (body, why) in [
        ("<html>erro</html>", BadPayload::Shape),
        ("", BadPayload::Shape),
        (r#"{"erro":"x"}"#, BadPayload::Shape),
        (
            r#"[{"data":"02/01/2025","valor":12.15}]"#,
            BadPayload::Shape,
        ),
        (
            r#"[{"data":"30/02/2025","valor":"12.15"}]"#,
            BadPayload::Date,
        ),
        (
            r#"[{"data":"02/01/2024","valor":"12.15"}]"#,
            BadPayload::Date,
        ),
        (
            r#"[{"data":"02/01/2025","valor":"NaN"}]"#,
            BadPayload::Value,
        ),
        (r#"[{"data":"02/01/2025","valor":"-1"}]"#, BadPayload::Value),
        (
            r#"[{"data":"02/01/2025","valor":"9.99"},{"data":"02/01/2025","valor":"9.98"}]"#,
            BadPayload::Conflict,
        ),
    ] {
        assert_eq!(
            rates::store_payload(&db, body, "2025-01-02", "2025-01-10").unwrap(),
            Err(why),
            "{body}"
        );
    }
    // Lista vazia e duplicata igual: nada muda.
    for body in [
        "[]",
        r#"[{"data":"02/01/2025","valor":"12.15"},{"data":"02/01/2025","valor":"12.150"}]"#,
    ] {
        let s = rates::store_payload(&db, body, "2025-01-02", "2025-01-10")
            .unwrap()
            .unwrap();
        assert_eq!((s.added, s.revised), (0, 0));
    }
    assert_eq!(everything(&db), before);
}

#[test]
fn t06_lacuna_para_a_conta_e_e_avisada() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", "2026-12-14");
    put(&db, id, c, 100_000, "2026-12-14");
    assert_eq!(pos(&db, id, TODAY).status, "sem-taxa");
    flat(&db, "2026-12-14", "2026-12-15", "14.90");
    let p = pos(&db, id, TODAY);
    assert_eq!(
        (p.status, p.position_date.as_str()),
        ("atrasada", "2026-12-16")
    );
    // Quarta falta, quinta em diante existe: a conta para na quarta e não usa as outras.
    let two = p.gross_cents;
    flat(&db, "2026-12-17", "2026-12-21", "14.90");
    let p = pos(&db, id, TODAY);
    assert_eq!((p.status, p.gross_cents), ("lacuna", two));
    assert_eq!(p.missing_dates, ["2026-12-16"]);
    let s = simulate(&db, &sim(id, Want::Total, None), TODAY).unwrap();
    assert!(!s.complete);
    assert_eq!(s.gaps, ["falta-taxa"]);
    flat(&db, "2026-12-16", "2026-12-16", "14.90");
    assert_eq!(pos(&db, id, TODAY).status, "em-dia");
    // Amanhã, sem a taxa de hoje: é só esperar.
    let p = pos(&db, id, "2026-12-23");
    assert_eq!(
        (p.status, p.last_rate_date.as_deref()),
        ("aguardando", Some("2026-12-21"))
    );
}

#[test]
fn t07_taxa_corrigida_recalcula_e_nao_mexe_no_resgate_feito() {
    let db = mem();
    let c = cash(&db, "Conta", 10_000_000);
    let id = cdb(&db, "CDB", "2026-12-01");
    put(&db, id, c, 5_000_000, "2026-12-01");
    flat(&db, "2026-12-01", "2026-12-21", "14.90");
    let done = redeem(&db, &out(id, c, Want::Bruto, Some(1_000_000), TODAY), TODAY).unwrap();
    let before = pos(&db, id, TODAY).gross_cents;
    let fix = BTreeMap::from([("2026-12-10".to_string(), "19.90".to_string())]);
    let s = rates::store_rates(&db, &fix).unwrap();
    assert_eq!(
        (s.added, s.revised, s.first_changed.as_deref()),
        (0, 1, Some("2026-12-10"))
    );
    let after = pos(&db, id, TODAY).gross_cents;
    assert!(after > before);
    let again = rates::store_rates(&db, &fix).unwrap();
    assert_eq!((again.added, again.revised), (0, 0));
    assert_eq!(pos(&db, id, TODAY).gross_cents, after);
    let kept: String = one(
        &db,
        "SELECT value || '/' || revision FROM market_rate_history",
    );
    assert_eq!(kept, "14.90/1");
    let d = overview::detail(&db, id, 0, TODAY).unwrap();
    assert_eq!(d.events[0], done.event);
}

/// Põe o bruto de um lote em `cents` (o rendimento de antes), sem depender de taxa: os exemplos de imposto do plano.
fn worth(db: &Db, lot: i64, cents: i64) {
    db.run(
        "UPDATE investment_lots SET base_cents = ?, yield_start = ? WHERE id = ?",
        rusqlite::params![cents, TODAY, lot],
    )
    .unwrap();
    db.run(
        "UPDATE investment_terms SET from_date = ? WHERE lot_id = ?",
        rusqlite::params![TODAY, lot],
    )
    .unwrap();
}

/// Uma caixinha com aplicações de `(idade em dias, custo, bruto)`.
fn aged(db: &Db, list: &[(i64, i64, i64)]) -> i64 {
    let mut i = input("CDB", contract(Product::Cdb, Some(10_000)));
    i.lots = list
        .iter()
        .map(|(age, cost, _)| lot(&add_days(TODAY, -age), *cost))
        .collect();
    let p = link(db, &i, TODAY).unwrap();
    // Os mais antigos primeiro, como a leitura.
    for l in &p.lots {
        let (_, _, gross) = list
            .iter()
            .find(|(age, cost, _)| Some(*age) == l.age_days && Some(*cost) == l.cost_cents)
            .unwrap();
        worth(db, l.id, *gross);
    }
    p.profile.account_id
}

#[test]
fn t08_resgate_que_atravessa_dois_lotes() {
    let db = mem();
    let id = aged(&db, &[(10, 100_000, 101_000), (200, 100_000, 110_000)]);
    let s = simulate(&db, &sim(id, Want::Bruto, Some(150_000)), TODAY).unwrap();
    assert_eq!(s.order, "mais-antigos");
    let view: Vec<_> = s
        .lots
        .iter()
        .map(|l| (l.age_days, l.gross_cents, l.whole))
        .collect();
    assert_eq!(
        view,
        [(Some(200), 110_000, true), (Some(10), 40_000, false)]
    );
    // Velho: 10.000 de ganho, 20% → 2.000. Novo: custo 39.604, ganho 396, IOF 66% → 261, IR 22,5% de 135 → 30.
    assert_eq!(
        (s.lots[0].iof_cents, s.lots[0].ir_cents),
        (Some(0), Some(2_000))
    );
    assert_eq!(s.lots[1].cost_cents, Some(39_604));
    assert_eq!(
        (s.lots[1].iof_cents, s.lots[1].ir_cents),
        (Some(261), Some(30))
    );
    assert_eq!(s.net_cents, Some(150_000 - 2_000 - 291));
    // A ordem escolhida pela pessoa.
    let order = s.lots.iter().rev().map(|l| l.lot_id).collect();
    let mut i = sim(id, Want::Bruto, Some(150_000));
    i.lot_order = Some(order);
    let r = simulate(&db, &i, TODAY).unwrap();
    assert_eq!(
        (r.order, r.lots[0].age_days, r.lots[0].gross_cents),
        ("escolhida", Some(10), 101_000)
    );
}

#[test]
fn liquido_pedido_usa_o_menor_bruto() {
    let db = mem();
    let id = aged(&db, &[(10, 100_000, 101_000), (200, 100_000, 110_000)]);
    for want in [1, 777, 53_875, 107_999, 108_000, 108_001, 150_000] {
        let s = simulate(&db, &sim(id, Want::Liquido, Some(want)), TODAY).unwrap();
        assert!(s.net_cents.unwrap() >= want, "{want}");
        assert!(
            s.net_cents.unwrap() <= want + 1,
            "{want}: {:?}",
            s.net_cents
        );
        if s.gross_cents > 1 {
            let less =
                simulate(&db, &sim(id, Want::Bruto, Some(s.gross_cents - 1)), TODAY).unwrap();
            assert!(less.net_cents.unwrap() < want, "{want}");
        }
    }
    let e = simulate(&db, &sim(id, Want::Liquido, Some(999_999)), TODAY).unwrap_err();
    assert_eq!(code(e), "acima");
}

#[test]
fn t10_resgate_parcial_do_exemplo() {
    let db = mem();
    let c = cash(&db, "Conta", 0);
    let id = aged(&db, &[(60, 100_000, 110_000)]);
    let s = simulate(&db, &sim(id, Want::Bruto, Some(55_000)), TODAY).unwrap();
    assert_eq!((s.cost_cents, s.gain_cents), (Some(50_000), Some(5_000)));
    assert_eq!(
        (s.ir_cents, s.iof_cents, s.net_cents),
        (Some(1_125), Some(0), Some(53_875))
    );
    let r = redeem(&db, &out(id, c, Want::Bruto, Some(55_000), TODAY), TODAY).unwrap();
    assert_eq!(ledger(&db, c, TODAY), 53_875);
    assert_eq!(ledger(&db, id, TODAY), 50_000);
    let rows: Vec<_> = r
        .transactions
        .iter()
        .map(|t| (t.kind, t.amount_cents, t.account_id))
        .collect();
    assert_eq!(
        rows,
        [
            (TxKind::Transferencia, 50_000, Some(id)),
            (TxKind::Receita, 3_875, Some(c))
        ]
    );
    let p = &r.position;
    assert_eq!(
        (p.principal_cents, p.gross_cents, p.unlinked_cents),
        (Some(50_000), 55_000, 0)
    );
    assert_eq!(
        (r.event.gross_cents, r.event.ir_cents),
        (Some(55_000), Some(1_125))
    );
}

/// Os exemplos de IOF do capítulo 5: R$ 1.000 que valem R$ 1.010 no 15º e no 30º dia.
#[test]
fn iof_do_exemplo_e_a_comparacao_com_depois() {
    let db = mem();
    let id = aged(&db, &[(15, 100_000, 101_000)]);
    let s = simulate(&db, &sim(id, Want::Total, None), TODAY).unwrap();
    assert_eq!(
        (s.iof_cents, s.ir_cents, s.net_cents),
        (Some(500), Some(113), Some(100_387))
    );
    // Sem taxa nenhuma guardada não há hipótese para o depois.
    assert_eq!(s.later, None);
    flat(&db, "2026-12-21", "2026-12-21", "14.90");
    let s = simulate(&db, &sim(id, Want::Total, None), TODAY).unwrap();
    let later = s.later.unwrap();
    assert!(
        later.date.as_str() > TODAY && later.net_cents > 100_387,
        "{later:?}"
    );
    let db = mem();
    let id = aged(&db, &[(30, 100_000, 101_000)]);
    let s = simulate(&db, &sim(id, Want::Total, None), TODAY).unwrap();
    assert_eq!(
        (s.iof_cents, s.ir_cents, s.net_cents),
        (Some(0), Some(225), Some(100_775))
    );
}

#[test]
fn t11_repeticao_conflito_versao_e_falha_no_meio() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", TODAY);
    let version = pos(&db, id, TODAY).profile.version;
    let mut i = ContributeInput {
        account_id: id,
        source_account_id: Some(c),
        amount_cents: 80_000,
        date: TODAY.into(),
        request_id: Some("clique-1".into()),
        expected_version: Some(version),
        ..ContributeInput::default()
    };
    let first = contribute(&db, &i, TODAY).unwrap();
    // O segundo clique e a outra máquina repetem o pedido: o mesmo evento, nada de novo.
    let again = contribute(&db, &i, TODAY).unwrap();
    assert!(again.repeated && !first.repeated);
    assert_eq!(again.event, first.event);
    assert_eq!(ledger(&db, c, TODAY), 920_000);
    i.amount_cents = 90_000;
    assert_eq!(code(contribute(&db, &i, TODAY).unwrap_err()), "conflito");
    i.request_id = Some("clique-2".into());
    assert_eq!(code(contribute(&db, &i, TODAY).unwrap_err()), "versao");
    // Uma falha entre as gravações desfaz tudo.
    let before = everything(&db);
    db.exec("CREATE TEMP TRIGGER quebra BEFORE INSERT ON investment_lots BEGIN SELECT RAISE(ABORT, 'x'); END")
        .unwrap();
    i.expected_version = None;
    assert!(contribute(&db, &i, TODAY).is_err());
    db.exec("DROP TRIGGER quebra").unwrap();
    assert_eq!(everything(&db), before);
    // Sem dinheiro na origem, só confirmando.
    i.amount_cents = 5_000_000;
    assert_eq!(
        code(contribute(&db, &i, TODAY).unwrap_err()),
        "saldo-insuficiente"
    );
}

#[test]
fn t11_reversao_volta_tudo_e_exige_ordem() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", "2026-12-01");
    let put_ = put(&db, id, c, 100_000, "2026-12-01");
    flat(&db, "2026-12-01", "2026-12-21", "14.90");
    let before = pos(&db, id, TODAY);
    let r = redeem(&db, &out(id, c, Want::Total, None, TODAY), TODAY).unwrap();
    assert_eq!((r.position.gross_cents, r.position.book_cents), (0, 0));
    assert!(ledger(&db, c, TODAY) > 1_000_000);
    // O aporte já foi resgatado: primeiro o resgate.
    assert_eq!(
        code(revert(&db, put_.event.id, "", None, TODAY).unwrap_err()),
        "sem-cobertura"
    );
    let back = revert(&db, r.event.id, "digitei errado", None, TODAY).unwrap();
    assert_eq!(
        (back.event.state, back.event.reason.as_str()),
        (EventState::Revertido, "digitei errado")
    );
    assert_eq!(back.position.gross_cents, before.gross_cents);
    assert_eq!(back.position.lots, before.lots);
    assert!(revert(&db, r.event.id, "", None, TODAY).unwrap().repeated);
    revert(&db, put_.event.id, "", None, TODAY).unwrap();
    assert_eq!(ledger(&db, c, TODAY), 1_000_000);
    assert_eq!(ledger(&db, id, TODAY), 0);
    let left: i64 = one(&db, "SELECT COUNT(*) FROM transactions");
    assert_eq!(left, 0);
}

#[test]
fn lancamento_de_caixinha_nao_muda_por_fora() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", TODAY);
    let m = put(&db, id, c, 100_000, TODAY);
    let t = &m.transactions[0];
    assert_eq!(
        code(remove_transaction(&db, t.id).unwrap_err()),
        "vinculado"
    );
    let row = ledger_row(
        TxKind::Transferencia,
        TODAY,
        1,
        c,
        Some(id),
        None,
        "x".into(),
        "",
    );
    assert_eq!(
        code(update_transaction(&db, t.id, &row).unwrap_err()),
        "vinculado"
    );
    assert_eq!(
        code(launch_yield(&db, id, "2026-12", TODAY).unwrap_err()),
        "caixinha-cdi"
    );
    let patch = |yield_bp, saved| PlanPatch {
        yield_bp,
        saved,
        ..PlanPatch::default()
    };
    assert_eq!(
        code(set_plan(&db, id, &patch(Some(Some(80)), None)).unwrap_err()),
        "caixinha-cdi"
    );
    assert_eq!(
        code(set_plan(&db, id, &patch(None, Some(false))).unwrap_err()),
        "caixinha-cdi"
    );
    let archive = AccountPatch {
        archived: Some(true),
        ..AccountPatch::default()
    };
    assert_eq!(
        code(update_account(&db, id, &archive).unwrap_err()),
        "com-saldo"
    );
    assert_eq!(
        code(set_closed(&db, id, true, TODAY).unwrap_err()),
        "com-saldo"
    );
    revert(&db, m.event.id, "", None, TODAY).unwrap();
    set_closed(&db, id, true, TODAY).unwrap();
    update_account(&db, id, &archive).unwrap();
}

#[test]
fn aporte_adota_a_transferencia_que_ja_existe() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", TODAY);
    let mut row = ledger_row(
        TxKind::Transferencia,
        "2026-12-30",
        50_000,
        c,
        Some(id),
        None,
        "Agendada".into(),
        "",
    );
    row.status = TxStatus::Pendente;
    let t = create_transaction(&db, &row).unwrap();
    let i = ContributeInput {
        account_id: id,
        amount_cents: 50_000,
        date: TODAY.into(),
        transaction_id: Some(t.id),
        ..ContributeInput::default()
    };
    let m = contribute(&db, &i, TODAY).unwrap();
    assert_eq!(m.transactions.len(), 1);
    assert_eq!(
        (m.transactions[0].id, m.transactions[0].status),
        (t.id, TxStatus::Pago)
    );
    assert_eq!(
        (m.position.gross_cents, m.position.unlinked_cents),
        (50_000, 0)
    );
    // Revertido, o lançamento da pessoa continua lá.
    revert(&db, m.event.id, "", None, TODAY).unwrap();
    assert_eq!(ledger(&db, id, TODAY), 50_000);
    assert_eq!(pos(&db, id, TODAY).unlinked_cents, 50_000);
}

#[test]
fn t12_carencia_transito_e_vencimento_ficam_separados() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let mut p = contract(Product::Cdb, Some(10_000));
    p.liquidity = Liquidity::Carencia;
    p.grace_days = Some(30);
    p.settle_days = 1;
    let mut i = input("Carência", p);
    i.lots = vec![lot("2026-10-01", 100_000), lot("2026-12-10", 200_000)];
    let id = link(&db, &i, TODAY).unwrap().profile.account_id;
    flat(&db, "2026-10-01", "2026-12-21", "14.90");
    let now = pos(&db, id, TODAY);
    let (old, new) = (&now.lots[0], &now.lots[1]);
    assert!(old.available && !new.available);
    assert_eq!(
        (now.blocked_cents, now.available_cents),
        (new.gross_cents, old.net_cents)
    );
    let e = simulate(&db, &sim(id, Want::Bruto, Some(old.gross_cents + 1)), TODAY).unwrap_err();
    assert_eq!(code(e), "acima");
    // Pedido hoje, cai amanhã: sai do resgatável, não entra na conta nem no livre.
    let free = month::summary(&db, None, TODAY).unwrap().free_today_cents;
    let mut r = out(id, c, Want::Total, None, TODAY);
    r.settled_on = None;
    let asked = redeem(&db, &r, TODAY).unwrap();
    assert_eq!(asked.event.state, EventState::Transito);
    assert_eq!(asked.event.settled_on.as_deref(), Some("2026-12-23"));
    assert!(asked.transactions.is_empty());
    let p = &asked.position;
    assert_eq!(
        (p.available_cents, p.in_transit_cents),
        (Some(0), asked.event.amount_cents)
    );
    assert_eq!((p.gross_cents, p.unlinked_cents), (new.gross_cents, 0));
    assert_eq!(ledger(&db, c, TODAY), 1_000_000);
    let s = month::summary(&db, None, TODAY).unwrap();
    assert_eq!(
        (s.free_today_cents, s.in_transit_cents),
        (free, asked.event.amount_cents)
    );
    assert_eq!(code(redeem(&db, &r, TODAY).unwrap_err()), "indisponivel");
    assert_eq!(
        code(unlink(&db, id, TODAY).unwrap_err()),
        "resgate-pendente"
    );
    // Caiu com um centavo a mais do que o previsto.
    let net = asked.event.amount_cents + 1;
    let done = settle(
        &db,
        &SettleInput {
            event_id: asked.event.id,
            settled_on: "2026-12-23".into(),
            effective: Some(Effective {
                net_cents: net,
                ..Effective::default()
            }),
        },
        "2026-12-23",
    )
    .unwrap();
    assert_eq!(done.event.forecast_net_cents, Some(net - 1));
    assert_eq!(ledger(&db, c, "2026-12-23"), 1_000_000 + net);
    assert_eq!(
        (done.position.in_transit_cents, done.position.unlinked_cents),
        (0, 0)
    );
}

#[test]
fn t12_vencido_para_de_render_e_nao_reaplica() {
    let db = mem();
    let mut p = contract(Product::Cdb, Some(10_000));
    p.liquidity = Liquidity::Vencimento;
    p.maturity = Some("2026-12-15".into());
    let mut i = input("Vence", p);
    i.lots = vec![lot("2026-12-01", 100_000)];
    let id = link(&db, &i, "2026-12-10").unwrap().profile.account_id;
    assert_eq!(pos(&db, id, "2026-12-10").available_cents, Some(0));
    flat(&db, "2026-12-01", "2026-12-21", "14.90");
    let at = pos(&db, id, "2026-12-15").gross_cents;
    let p = pos(&db, id, TODAY);
    assert_eq!(p.gross_cents, at);
    assert!(p.lots[0].matured && p.lots[0].available);
    assert_eq!((p.blocked_cents, p.status), (0, "em-dia"));
}

#[test]
fn t13_rendimento_antigo_nao_conta_duas_vezes() {
    let db = mem();
    let c = cash(&db, "Conta", 0);
    let old = create_account(
        &db,
        &AccountInput {
            name: "CDB antigo".into(),
            type_: AccountType::Investimento,
            initial_balance_cents: 100_000.0,
            bank: None,
        },
    )
    .unwrap()
    .id;
    set_plan(
        &db,
        old,
        &PlanPatch {
            yield_bp: Some(Some(100)),
            saved: Some(true),
            ..PlanPatch::default()
        },
    )
    .unwrap();
    launch_yield(&db, old, "2026-11", TODAY).unwrap();
    assert_eq!(ledger(&db, old, TODAY), 101_000);
    let mut i = input("", contract(Product::Cdb, Some(10_000)));
    i.account_id = Some(old);
    // Sem dizer o que há na conta, não começa.
    assert_eq!(code(link(&db, &i, TODAY).unwrap_err()), "abertura");
    i.lots = vec![lot("2026-10-15", 100_000)];
    let everyday = month::summary(&db, None, TODAY).unwrap().cash_settled_cents;
    let before = everything(&db);
    let pre = preview_link(&db, &i, TODAY).unwrap();
    assert_eq!(everything(&db), before, "a prévia não grava");
    assert_eq!(
        (
            pre.book_before_cents,
            pre.book_after_cents,
            pre.recognized_cents
        ),
        (101_000, 101_000, 1_000)
    );
    assert_eq!(pre.everyday_before_cents, pre.everyday_after_cents);
    let p = link(&db, &i, TODAY).unwrap();
    assert_eq!(
        (p.principal_cents, p.book_cents, p.unlinked_cents),
        (Some(100_000), 101_000, 0)
    );
    assert_eq!(
        month::summary(&db, None, TODAY).unwrap().cash_settled_cents,
        everyday
    );
    let kept: i64 = one(&db, "SELECT COUNT(*) FROM account_yields");
    assert_eq!(kept, 1);
    flat(&db, "2026-10-01", "2026-12-21", "14.90");
    let r = redeem(&db, &out(old, c, Want::Total, None, TODAY), TODAY).unwrap();
    // Só o que ainda não estava no livro vira receita.
    let new: i64 = r
        .transactions
        .iter()
        .filter(|t| t.kind == TxKind::Receita)
        .map(|t| t.amount_cents)
        .sum();
    assert_eq!(new, r.event.amount_cents - 101_000);
    assert_eq!(ledger(&db, old, TODAY), 0);
}

#[test]
fn t13_sem_historico_nao_inventa_liquido() {
    let db = mem();
    let mut i = input("CDB", contract(Product::Rdb, Some(11_000)));
    i.verified = Some(Verified {
        date: "2026-12-18".into(),
        basis: Basis::Bruto,
        value_cents: 523_400,
    });
    let p = link(&db, &i, TODAY).unwrap();
    assert_eq!(
        (p.gross_cents, p.principal_cents, p.net_cents),
        (523_400, None, None)
    );
    assert_eq!(
        (p.available_cents, p.net_reason),
        (None, Some("falta-data"))
    );
    let id = p.profile.account_id;
    let s = simulate(&db, &sim(id, Want::Total, None), TODAY).unwrap();
    assert_eq!((s.net_cents, s.complete), (None, false));
    let c = cash(&db, "Conta", 0);
    let e = redeem(&db, &out(id, c, Want::Total, None, TODAY), TODAY).unwrap_err();
    assert_eq!(code(e), "liquido-indisponivel");
    // Com o comprovante, vale ele.
    let mut r = out(id, c, Want::Total, None, TODAY);
    r.effective = Some(Effective {
        net_cents: 523_000,
        gross_cents: Some(523_500),
        ..Effective::default()
    });
    let m = redeem(&db, &r, TODAY).unwrap();
    assert_eq!(
        (
            m.event.gross_cents,
            m.event.ir_cents,
            m.position.gross_cents
        ),
        (Some(523_500), None, 0)
    );
    assert_eq!(ledger(&db, c, TODAY), 523_000);
    // Líquido 400 abaixo do que estava no livro: perda na caixinha, não gasto.
    let loss: i64 = one(
        &db,
        "SELECT amount_cents FROM transactions WHERE kind = 'despesa'",
    );
    assert_eq!((loss, ledger(&db, id, TODAY)), (400, 0));
    let d = crate::views::dashboard(&db, PeriodKind::Mes, TODAY, TODAY).unwrap();
    assert_eq!(d.expense_cents, 0);
    // O saldo líquido não serve de base bruta.
    i.verified = Some(Verified {
        date: TODAY.into(),
        basis: Basis::Liquido,
        value_cents: 1_000,
    });
    assert_eq!(code(link(&db, &i, TODAY).unwrap_err()), "base-liquida");
}

#[test]
fn t14_entre_caixinhas_nao_e_dinheiro_novo() {
    let db = mem();
    let day = "2026-12-10";
    let c = cash(&db, "Conta", 1_000_000);
    let a = manual(&db, "Reserva", day);
    let b = manual(&db, "Viagem", day);
    save_plan(&db, b, c, 15, &[("2026-12", 30_000)], day);
    put(&db, a, c, 100_000, day);
    let one_ = overview::overview(&db, TODAY).unwrap().totals;
    put(&db, b, a, 40_000, day);
    let two = overview::overview(&db, TODAY).unwrap();
    assert_eq!(two.totals.gross_cents, one_.gross_cents);
    assert_eq!(two.totals.month_yield_cents, 0);
    assert_eq!(
        (
            pos(&db, a, TODAY).gross_cents,
            pos(&db, b, TODAY).gross_cents
        ),
        (60_000, 40_000)
    );
    let s = month::summary(&db, None, TODAY).unwrap();
    assert_eq!(s.confirmed_contribution_cents, 100_000);
    assert_eq!(s.remaining_contribution_cents, 30_000);
}

#[test]
fn t15_metas_sem_divisao_por_zero() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = manual(&db, "Reserva", TODAY);
    let ask = |goal: i64, date: Option<&str>| {
        goal::simulate(
            &db,
            &goal::GoalInput {
                account_id: Some(id),
                goal_cents: Some(goal),
                goal_date: date.map(Into::into),
                ..goal::GoalInput::default()
            },
            TODAY,
        )
    };
    assert_eq!(code(ask(0, None).unwrap_err()), "meta");
    let g = ask(100_000, None).unwrap();
    assert_eq!((g.per_month_cents, g.without_yield.date), (None, None));
    // Vencida: sem conta por mês, com uma data possível assim que houver plano.
    save_plan(&db, id, c, 28, &[("2026-12", 40_000)], TODAY);
    let g = ask(100_000, Some("2026-01-01")).unwrap();
    assert!(g.past_date);
    assert_eq!(
        (g.per_month_cents, g.suggested_date.as_deref()),
        (None, Some("2027-02-28"))
    );
    // Quatro aportes até 31/03: dezembro, janeiro, fevereiro e março.
    let g = ask(100_000, Some("2027-03-31")).unwrap();
    assert_eq!(
        (g.contributions_left, g.per_month_cents),
        (Some(4), Some(25_000))
    );
    let g = ask(9_000_000, Some("2027-01-31")).unwrap();
    assert_eq!(g.per_month_cents, Some(4_500_000));
    assert_eq!(g.over_free_cents, Some(4_500_000 - 1_000_000));
    put(&db, id, c, 100_000, TODAY);
    let g = ask(100_000, Some("2027-03-31")).unwrap();
    assert!(g.reached);
    assert_eq!((g.left_cents, g.per_month_cents), (0, Some(0)));
}

#[test]
fn t15_pular_adiar_e_mudar_daqui_para_frente() {
    let db = mem();
    let today = "2027-05-05";
    let c = cash(&db, "Conta", 1_000_000);
    let id = manual(&db, "Reserva", today);
    save_plan(
        &db,
        id,
        c,
        10,
        &[("2027-05", 80_000), ("2027-08", 120_000)],
        today,
    );
    let targets = |from: &str, n: i64| -> Vec<i64> {
        let w = World::load(&db, today).unwrap();
        let p = plan::find(&db, id).unwrap().unwrap();
        plan::schedule(&w, &p, from, n)
            .iter()
            .map(|o| o.target_cents)
            .collect()
    };
    let set = |month: &str, amount_cents, following| {
        plan::set_month(
            &db,
            &MonthInput {
                account_id: id,
                month: month.into(),
                amount_cents,
                following,
            },
            today,
        )
    };
    set("2027-06", 0, false).unwrap();
    assert_eq!(targets("2027-05", 5), [80_000, 0, 80_000, 120_000, 120_000]);
    plan::postpone(&db, id, "2027-05", today).unwrap();
    assert_eq!(targets("2027-05", 5), [0, 80_000, 80_000, 120_000, 120_000]);
    assert_eq!(
        code(plan::postpone(&db, id, "2027-05", today).unwrap_err()),
        "valor"
    );
    set("2027-07", 50_000, true).unwrap();
    assert_eq!(targets("2027-05", 5), [0, 80_000, 50_000, 50_000, 50_000]);
    assert_eq!(code(set("2027-04", 1, false).unwrap_err()), "mes");
    assert_eq!(code(set("2027-07", -1, false).unwrap_err()), "valor");
}

#[test]
fn dia_do_aporte_fica_dentro_do_mes() {
    // 31/01/2027 é domingo; 01/05/2027, feriado num sábado.
    assert_eq!(plan::date_in("2027-01", 31, Policy::Mesmo), "2027-01-31");
    assert_eq!(plan::date_in("2027-01", 31, Policy::Antes), "2027-01-29");
    assert_eq!(plan::date_in("2027-01", 31, Policy::Depois), "2027-01-29");
    assert_eq!(plan::date_in("2027-05", 1, Policy::Antes), "2027-05-03");
    assert_eq!(plan::date_in("2027-02", 31, Policy::Mesmo), "2027-02-28");
}

#[test]
fn t16_simular_nao_grava_e_bate_com_o_resgate() {
    let db = mem();
    let c = cash(&db, "Conta", 0);
    let mut i = input("CDB", contract(Product::Cdb, Some(11_000)));
    i.lots = vec![lot("2026-08-03", 300_000), lot("2026-12-01", 150_000)];
    let id = link(&db, &i, TODAY).unwrap().profile.account_id;
    flat(&db, "2026-08-03", "2026-12-21", "14.90");
    let before = everything(&db);
    let s = simulate(&db, &sim(id, Want::Total, None), TODAY).unwrap();
    let later = simulate(
        &db,
        &SimulateInput {
            date: Some("2027-01-15".into()),
            ..sim(id, Want::Total, None)
        },
        TODAY,
    )
    .unwrap();
    overview::overview(&db, TODAY).unwrap();
    overview::curve(&db, None, Range::All, TODAY).unwrap();
    alerts::list(&db, TODAY).unwrap();
    goal::simulate(
        &db,
        &goal::GoalInput {
            account_id: Some(id),
            goal_cents: Some(1_000_000),
            monthly_cents: Some(10_000),
            ..Default::default()
        },
        TODAY,
    )
    .unwrap();
    assert_eq!(everything(&db), before);
    assert!(later.assumed_rate && !s.assumed_rate);
    let p = pos(&db, id, TODAY);
    assert_eq!(
        (s.gross_cents, s.net_cents, s.cost_cents),
        (p.gross_cents, p.net_cents, p.principal_cents)
    );
    assert_eq!(p.available_cents, p.net_cents);
    let r = redeem(&db, &out(id, c, Want::Total, None, TODAY), TODAY).unwrap();
    assert_eq!(
        (Some(r.event.amount_cents), r.event.gross_cents),
        (s.net_cents, Some(s.gross_cents))
    );
    assert_eq!(r.event.ir_cents, s.ir_cents);
}

#[test]
fn t18_parciais_ate_zerar_sem_centavo_perdido() {
    let db = mem();
    let c = cash(&db, "Conta", 0);
    let mut i = input("CDB", contract(Product::Cdb, Some(10_300)));
    i.lots = vec![
        lot("2026-09-01", 100_001),
        lot("2026-10-05", 33_333),
        lot("2026-12-01", 7),
    ];
    let id = link(&db, &i, TODAY).unwrap().profile.account_id;
    flat(&db, "2026-09-01", "2026-12-21", "14.90");
    for cents in [1, 333, 9_999, 50_001, 12_345, 1, 1, 40_000] {
        let m = redeem(&db, &out(id, c, Want::Bruto, Some(cents), TODAY), TODAY).unwrap();
        assert_eq!(m.position.unlinked_cents, 0);
        assert!(m
            .position
            .lots
            .iter()
            .all(|l| l.cost_cents >= Some(0) && l.book_cents >= 0));
    }
    let m = redeem(&db, &out(id, c, Want::Total, None, TODAY), TODAY).unwrap();
    assert_eq!((m.position.gross_cents, m.position.book_cents), (0, 0));
    let sums: String = one(&db, "SELECT SUM(cost_cents) || '/' || SUM(book_cents) || '/' || SUM(base_cents) FROM redemption_allocations");
    assert_eq!(sums, "133341/133341/133341");
    // O que caiu na conta é o bruto menos os impostos de cada lote, uma vez só.
    let net: i64 = one(
        &db,
        "SELECT SUM(gross_cents - iof_cents - ir_cents) FROM redemption_allocations",
    );
    assert_eq!(ledger(&db, c, TODAY), net);
    set_closed(&db, id, true, TODAY).unwrap();
}

#[test]
fn t19_cronograma_de_abril_a_dezembro() {
    let db = mem();
    let start = "2027-01-04";
    let c = cash(&db, "Conta", 2_000_000);
    let id = manual(&db, "Reserva", start);
    save_plan(
        &db,
        id,
        c,
        5,
        &[
            ("2027-01", 0),
            ("2027-04", 40_000),
            ("2027-05", 80_000),
            ("2027-08", 120_000),
            ("2027-09", 150_000),
        ],
        start,
    );
    let p = plan::find(&db, id).unwrap().unwrap();
    let mut total = 0;
    for o in plan::schedule(&World::load(&db, start).unwrap(), &p, "2027-01", 12) {
        if o.target_cents > 0 {
            put(&db, id, c, o.target_cents, &o.date);
            total += o.target_cents;
        }
    }
    assert_eq!(total, 1_000_000);
    let w = World::load(&db, "2027-12-31").unwrap();
    let all = plan::schedule(&w, &p, "2027-01", 12);
    assert_eq!(
        all.iter().map(|o| o.confirmed_cents).sum::<i64>(),
        1_000_000
    );
    assert!(all.iter().all(|o| o.remaining_cents == 0));
}

#[test]
fn t20_um_mes_sem_rede_da_o_mesmo_resultado() {
    let build = |online: bool| -> Db {
        let db = mem();
        let c = cash(&db, "Conta", 1_000_000);
        let id = cdb(&db, "CDB", "2026-11-16");
        put(&db, id, c, 300_000, "2026-11-16");
        if online {
            flat(&db, "2026-11-16", "2026-12-21", "14.90");
        } else {
            flat(&db, "2026-11-16", "2026-11-20", "14.90");
        }
        put(&db, id, c, 100_000, "2026-12-07");
        db
    };
    let off = build(false);
    let id = pos(&off, 2, TODAY).profile.account_id;
    let stale = pos(&off, id, TODAY);
    assert_eq!(
        (stale.status, stale.principal_cents),
        ("atrasada", Some(400_000))
    );
    let ranges = rates::needed_ranges(&off, TODAY).unwrap();
    assert_eq!(ranges.first().unwrap().0, "2026-11-16");
    assert_eq!(ranges.last().unwrap().1, TODAY);
    flat(&off, "2026-11-16", "2026-12-21", "14.90");
    assert_eq!(pos(&off, id, TODAY), pos(&build(true), id, TODAY));
}

#[test]
fn so_o_credito_conhecido_e_depois_conciliado() {
    let db = mem();
    let c = cash(&db, "Conta", 0);
    let id = aged(&db, &[(60, 100_000, 110_000)]);
    let mut r = out(id, c, Want::Liquido, Some(53_875), TODAY);
    r.only_credit = true;
    let m = redeem(&db, &r, TODAY).unwrap();
    assert_eq!(m.event.state, EventState::Conciliar);
    assert_eq!(ledger(&db, c, TODAY), 53_875);
    let p = &m.position;
    assert!(p.to_reconcile);
    assert_eq!(
        (p.net_cents, p.gross_cents, p.net_reason),
        (None, 110_000 - 53_875, Some("a-conciliar"))
    );
    assert!(overview::overview(&db, TODAY).unwrap().totals.incomplete);
    assert_eq!(code(redeem(&db, &r, TODAY).unwrap_err()), "a-conciliar");
    let fixed = reconcile(
        &db,
        &ReconcileInput {
            event_id: m.event.id,
            total: false,
            gross_cents: None,
            iof_cents: None,
            ir_cents: None,
            lot_order: None,
            reason: "comprovante".into(),
        },
        TODAY,
    )
    .unwrap();
    assert_eq!(fixed.event.state, EventState::Confirmado);
    assert_eq!(
        (fixed.event.gross_cents, fixed.event.cost_cents),
        (Some(55_000), Some(50_000))
    );
    assert_eq!(ledger(&db, c, TODAY), 53_875);
    assert_eq!(
        (fixed.position.book_cents, fixed.position.gross_cents),
        (50_000, 55_000)
    );
}

#[test]
fn conferencia_so_mostra_a_diferenca() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", "2026-12-01");
    put(&db, id, c, 500_000, "2026-12-01");
    flat(&db, "2026-12-01", "2026-12-21", "14.90");
    let now = pos(&db, id, TODAY);
    let txs: i64 = one(&db, "SELECT COUNT(*) FROM transactions");
    let i = CheckInput {
        account_id: id,
        date: TODAY.into(),
        basis: Basis::Bruto,
        value_cents: now.gross_cents + 7,
        reason: String::new(),
        dry: false,
    };
    let k = check(&db, &i, TODAY).unwrap();
    assert_eq!((k.difference_cents, k.review), (Some(7), true));
    assert_eq!(k.position.gross_cents, now.gross_cents);
    assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM transactions"), txs);
    // No manual, o extrato passa a ser o valor; o que vier depois soma.
    let m = manual(&db, "Poupança", "2026-12-01");
    put(&db, m, c, 100_000, "2026-12-01");
    let i = CheckInput {
        account_id: m,
        date: "2026-12-10".into(),
        value_cents: 100_500,
        basis: Basis::Liquido,
        ..i
    };
    let k = check(&db, &i, TODAY).unwrap();
    assert_eq!(
        (k.position.gross_cents, k.position.month_yield_cents),
        (100_500, 500)
    );
    put(&db, m, c, 10_000, "2026-12-15");
    let r = redeem(&db, &out(m, c, Want::Total, None, TODAY), TODAY).unwrap();
    assert_eq!(r.event.amount_cents, 110_500);
    assert_eq!(
        (
            r.position.gross_cents,
            r.position.book_cents,
            r.position.month_yield_cents
        ),
        (0, 0, 500)
    );
}

#[test]
fn percentual_novo_vale_de_uma_data_em_diante() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", "2026-12-14");
    put(&db, id, c, 500_000, "2026-12-14");
    flat(&db, "2026-12-14", "2026-12-21", "14.90");
    let base = pos(&db, id, TODAY);
    assert_eq!(base.versus_cdi_cents, Some(0));
    let only_new = change_rate(&db, id, TODAY, 12_000, false, TODAY).unwrap();
    assert_eq!(
        (only_new.gross_cents, only_new.profile.cdi_bp),
        (base.gross_cents, Some(12_000))
    );
    let all = change_rate(&db, id, "2026-12-18", 12_000, true, TODAY).unwrap();
    assert!(all.gross_cents > base.gross_cents);
    assert_eq!(
        all.versus_cdi_cents,
        Some(all.gross_cents - base.gross_cents)
    );
    let m = to_manual(&db, id, None, TODAY).unwrap();
    assert_eq!((m.profile.mode, m.gross_cents), (Mode::Manual, 500_000));
    unlink(&db, id, TODAY).unwrap();
    assert_eq!(ledger(&db, id, TODAY), 500_000);
    assert!(overview::overview(&db, TODAY)
        .unwrap()
        .loose
        .iter()
        .any(|l| l.account_id == id));
}

#[test]
fn curva_termina_na_posicao_e_marca_os_movimentos() {
    let db = mem();
    let c = cash(&db, "Conta", 1_000_000);
    let id = cdb(&db, "CDB", "2026-11-03");
    put(&db, id, c, 200_000, "2026-11-03");
    put(&db, id, c, 100_000, "2026-12-01");
    flat(&db, "2026-11-03", "2026-12-21", "14.90");
    redeem(&db, &out(id, c, Want::Bruto, Some(50_000), TODAY), TODAY).unwrap();
    let k = overview::curve(&db, Some(id), Range::All, TODAY).unwrap();
    let last = k.points.last().unwrap();
    let p = pos(&db, id, TODAY);
    assert_eq!(
        (
            last.date.as_str(),
            last.gross_cents,
            Some(last.principal_cents)
        ),
        (TODAY, p.gross_cents, p.principal_cents)
    );
    assert_eq!(k.points[0].gross_cents, 200_000);
    assert_eq!(k.flows.len(), 3);
    assert!(!k.partial);
    let short = overview::curve(&db, None, Range::Month, TODAY).unwrap();
    assert_eq!(short.points[0].date, "2026-11-22");
}

#[test]
fn projecao_com_juros_chega_antes() {
    let db = mem();
    let g = goal::simulate(
        &db,
        &goal::GoalInput {
            goal_cents: Some(10_000_000),
            monthly_cents: Some(100_000),
            annual_pct: Some("13.65".into()),
            ..Default::default()
        },
        TODAY,
    )
    .unwrap();
    assert_eq!(g.without_yield.months, Some(99));
    let y = g.with_yield.unwrap();
    assert!(
        y.months < g.without_yield.months && y.months > Some(60),
        "{y:?}"
    );
    assert!(y.amount_cents.unwrap() >= 10_000_000);
    assert!(y.contributed_cents < 10_000_000);
}

#[test]
fn avisos_uma_vez_por_ocorrencia_e_sem_valores() {
    let db = mem();
    let today = "2027-05-09";
    let c = cash(&db, "Conta", 1_000);
    let id = manual(&db, "Reserva", today);
    assert!(alerts::list(&db, today).unwrap().is_empty());
    save_plan(&db, id, c, 10, &[("2027-05", 80_000)], today);
    let kinds = |d: &str| -> Vec<&'static str> {
        alerts::list(&db, d)
            .unwrap()
            .iter()
            .map(|a| a.kind)
            .collect()
    };
    assert_eq!(kinds(today), ["aporte", "saldo"]);
    let first = alerts::list(&db, today).unwrap().remove(0);
    assert!(!serde_json::to_string(&first).unwrap().contains("R$"));
    alerts::dismiss(&db, &first.key).unwrap();
    alerts::dismiss(&db, &first.key).unwrap();
    assert_eq!(kinds(today), ["saldo"]);
    assert_eq!(kinds("2027-06-10"), ["aporte", "saldo"]);
    crate::repo::settings::set_setting(&db, "avisosInvestimentos", "nao").unwrap();
    assert!(kinds(today).is_empty());
}

#[test]
fn sem_caixinha_nada_e_pedido_a_rede() {
    let db = mem();
    cash(&db, "Conta", 1_000);
    manual(&db, "Poupança", TODAY);
    assert!(rates::needed_ranges(&db, TODAY).unwrap().is_empty());
    let s = rates::status(&db, TODAY).unwrap();
    assert!(!s.needed && s.missing_dates.is_empty());
    // Um buraco velho vai num pedido à parte; os dez últimos dias são sempre revistos.
    let c = cash(&db, "Outra", 1_000_000);
    let id = cdb(&db, "CDB", "2026-10-01");
    put(&db, id, c, 100_000, "2026-10-01");
    flat(&db, "2026-10-01", "2026-12-21", "14.90");
    db.run(
        "DELETE FROM market_rates WHERE date IN ('2026-10-08', '2026-10-09')",
        [],
    )
    .unwrap();
    assert_eq!(
        rates::needed_ranges(&db, TODAY).unwrap(),
        [
            ("2026-10-08".to_string(), "2026-10-09".to_string()),
            ("2026-12-08".to_string(), TODAY.to_string())
        ]
    );
}

#[test]
fn comprar_agora_so_mexe_no_aporte_se_a_pessoa_escolher() {
    let db = mem();
    let today = "2027-05-05";
    let c = cash(&db, "Conta", 300_000);
    let id = manual(&db, "Reserva", today);
    save_plan(&db, id, c, 10, &[("2027-05", 80_000)], today);
    set_plan(
        &db,
        id,
        &PlanPatch {
            goal_cents: Some(Some(240_000)),
            ..PlanPatch::default()
        },
    )
    .unwrap();
    let bill = category(&db, "categorias/moradia");
    create_transaction(
        &db,
        &tx(
            TxKind::Despesa,
            TxStatus::Pendente,
            "2027-05-20",
            123_426,
            c,
            bill,
        ),
    )
    .unwrap();
    let ask = |cents, installments, reduce_contribution| {
        month::simulate_purchase(
            &db,
            &month::PurchaseInput {
                amount_cents: cents,
                installments,
                first_month: None,
                reduce_contribution,
                account_id: Some(id),
            },
            today,
        )
        .unwrap()
    };
    let before = everything(&db);
    let keep = ask(20_000, 1, false);
    assert_eq!(
        (keep.free_before_cents, keep.free_after_cents),
        (96_574, 76_574)
    );
    assert_eq!(keep.months[0].contribution_cents, Some(80_000));
    assert_eq!(
        (keep.goal_before.as_deref(), keep.goal_after.as_deref()),
        (Some("2027-07-10"), Some("2027-07-10"))
    );
    let less = ask(20_000, 2, true);
    assert_eq!((less.free_after_cents, less.months.len()), (96_574, 2));
    assert_eq!(less.months[1].contribution_cents, Some(70_000));
    assert_eq!(less.goal_after.as_deref(), Some("2027-08-10"));
    assert_eq!(everything(&db), before);
}
