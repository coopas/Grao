//! Testes de `repo::recurrences` (os 21 casos de base e alguns a mais). Os valores esperados são os de
//! `tests/main/repo/recurrences.test.ts` e dos roteiros `contas-fixas` e `geracao-e-relogio`.

use super::*;
use crate::repo::accounts::{create_account, update_account, AccountInput, AccountPatch};
use crate::repo::cards::{create_card, list_invoices, update_card};
use crate::repo::categories::{list_categories, set_category_archived};
use crate::repo::settings::{get_setting, set_setting};
use crate::repo::test_db::{mem, one, with_clock, Stamp};
use crate::repo::transactions::{all_transactions, create_transaction, update_transaction};
use crate::shared::types::{
    AccountType, AmountStep, Card, CardInput, CardPatch, CategoryKind, RecurrenceMoveInput,
    RecurrenceState, RecurrenceUnit, TransactionInput, TxKind, TxStatus,
};

const ID_KEY: &str = "interno.proximaRecorrencia";

struct Env {
    db: Db,
    conta: i64,
    destino: i64,
    mercado: i64,
    cartao: Card,
    internet: RecurrenceInput,
    streaming: RecurrenceInput,
}

/// O `makeEnv` de `tests/main/repo/fixtures.ts` e as duas recorrências-modelo do teste TS.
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
    let cat = |name: &str| {
        cats.iter()
            .find(|c| c.name == name && c.kind == CategoryKind::Despesa)
            .unwrap()
            .id
    };
    let mercado = cat("Mercado");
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
    let internet = RecurrenceInput {
        business_day: None,
        person_id: None,
        kind: TxKind::Despesa,
        account_id: Some(conta),
        card_id: None,
        dest_account_id: None,
        category_id: Some(cat("Internet e telefone")),
        description: "Internet".into(),
        notes: String::new(),
        unit: RecurrenceUnit::Mes,
        every: 1,
        start_date: "2026-12-05".into(),
        end_date: None,
        auto: true,
        amount_cents: 9_990,
    };
    let streaming = RecurrenceInput {
        account_id: None,
        category_id: Some(cat("Assinaturas")),
        description: "Streaming".into(),
        start_date: "2027-01-05".into(),
        amount_cents: 5_590,
        ..internet.clone()
    };
    Env {
        db,
        conta,
        destino,
        mercado,
        cartao,
        internet,
        streaming,
    }
}

fn env() -> Env {
    setup(mem())
}

fn clocked() -> (Env, Stamp) {
    let (db, stamp) = with_clock();
    (setup(db), stamp)
}

impl Env {
    fn rec(&self, f: impl FnOnce(&mut RecurrenceInput)) -> RecurrenceInput {
        let mut i = self.internet.clone();
        f(&mut i);
        i
    }

    fn create(&self, i: &RecurrenceInput, today: &str) -> Recurrence {
        create_recurrence(&self.db, i, today).unwrap()
    }

    /// Linhas da recorrência, pela data da ocorrência e pelo id.
    fn rows_of(&self, id: i64) -> Vec<Transaction> {
        let mut rows: Vec<Transaction> = all_transactions(&self.db)
            .unwrap()
            .into_iter()
            .filter(|t| t.recurrence.as_ref().is_some_and(|r| r.id == id))
            .collect();
        rows.sort_by(|a, b| {
            let (da, db) = (
                &a.recurrence.as_ref().unwrap().date,
                &b.recurrence.as_ref().unwrap().date,
            );
            da.cmp(db).then(a.id.cmp(&b.id))
        });
        rows
    }

    fn dates_of(&self, id: i64) -> Vec<String> {
        self.rows_of(id).into_iter().map(|t| t.date).collect()
    }

    fn cursor_of(&self, id: i64) -> Option<String> {
        self.db
            .conn()
            .query_row(
                "SELECT generated_through FROM recurrences WHERE id = ?",
                [id],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn view(&self, id: i64, today: &str) -> RecurrenceView {
        list_recurrences(&self.db, today)
            .unwrap()
            .into_iter()
            .find(|v| v.recurrence.id == id)
            .unwrap()
    }

    /// Grava um cursor fora da regra, como um arquivo mexido de fora.
    fn break_cursor(&self, id: i64, sql_value: &str) {
        self.db
            .exec(&format!(
                "PRAGMA ignore_check_constraints = ON;
                 UPDATE recurrences SET generated_through = {sql_value} WHERE id = {id};
                 PRAGMA ignore_check_constraints = OFF"
            ))
            .unwrap();
    }

    fn count(&self) -> i64 {
        one(&self.db, "SELECT COUNT(*) FROM recurrences")
    }
}

fn codes<T: std::fmt::Debug>(r: Res<T>) -> Vec<String> {
    match r {
        Err(AppError::Validation(c)) => c,
        Err(AppError::AmountDate { codes, .. }) => codes,
        Err(AppError::Expected { codes, .. }) => codes,
        other => panic!("esperava recusa com códigos, veio {other:?}"),
    }
}

fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn as_input(t: &Transaction) -> TransactionInput {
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

// ---- Os 21 casos de base ----

#[test]
fn gerar_duas_vezes_no_mesmo_dia_nao_cria_nada_na_segunda() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    assert_eq!(e.dates_of(r.id), ["2026-12-05"]);
    assert_eq!(generate_due(&e.db, "2027-01-10"), 1);
    for _ in 0..3 {
        assert_eq!(generate_due(&e.db, "2027-01-10"), 0);
    }
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-01-05"]);
    // Relógio voltado e depois certo: nenhuma duplicada.
    let r2 = e.create(&e.rec(|i| i.description = "Celular".into()), "2027-01-10");
    generate_due(&e.db, "2026-12-20");
    generate_due(&e.db, "2027-01-10");
    assert_eq!(e.rows_of(r2.id).len(), 2);
}

#[test]
fn tres_meses_fechado_cria_exatamente_tres_cobrancas_cada_uma_na_sua_data() {
    let e = env();
    let r = e.create(&e.rec(|i| i.start_date = "2026-09-05".into()), "2026-09-30");
    assert_eq!(generate_due(&e.db, "2026-12-31"), 3);
    let rows: Vec<(String, TxStatus, i64)> = e
        .rows_of(r.id)
        .into_iter()
        .map(|t| (t.date, t.status, t.amount_cents))
        .collect();
    let pago = |d: &str| (d.to_string(), TxStatus::Pago, 9_990);
    assert_eq!(
        rows,
        [
            pago("2026-09-05"),
            pago("2026-10-05"),
            pago("2026-11-05"),
            pago("2026-12-05")
        ]
    );
    assert_eq!(generate_due(&e.db, "2026-12-31"), 0);
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2026-12-31"));
    // Sem "automático": pendente na data e nunca no futuro.
    let p = e.create(
        &e.rec(|i| {
            i.description = "Pendente".into();
            i.auto = false;
            i.start_date = "2027-01-05".into();
        }),
        "2027-01-01",
    );
    assert!(e.rows_of(p.id).is_empty());
    generate_due(&e.db, "2027-01-05");
    let st: Vec<TxStatus> = e.rows_of(p.id).iter().map(|t| t.status).collect();
    assert_eq!(st, [TxStatus::Pendente]);
}

#[test]
fn conta_fixa_no_dia_31_cobra_no_ultimo_dia_de_fevereiro_uma_vez() {
    let e = env();
    let r = e.create(&e.rec(|i| i.start_date = "2027-01-31".into()), "2027-01-31");
    assert_eq!(generate_due(&e.db, "2027-05-01"), 3);
    assert_eq!(
        e.dates_of(r.id),
        ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]
    );
    // Dia a dia em volta do fim de fevereiro: 28/02 entra uma vez, 01/03 nada, 31/03 entra.
    let d = e.create(
        &e.rec(|i| {
            i.description = "Dia 31".into();
            i.start_date = "2027-01-31".into();
        }),
        "2027-01-31",
    );
    for (day, n) in [
        ("2027-02-27", 0),
        ("2027-02-28", 1),
        ("2027-02-28", 0),
        ("2027-03-01", 0),
        ("2027-03-30", 0),
        ("2027-03-31", 1),
    ] {
        let before = e.rows_of(d.id).len();
        generate_due(&e.db, day);
        assert_eq!(e.rows_of(d.id).len() - before, n, "{day}");
    }
    assert_eq!(e.dates_of(d.id), ["2027-01-31", "2027-02-28", "2027-03-31"]);
    // Dia 29 e 30 também presos ao último dia de fevereiro.
    let t = e.create(
        &e.rec(|i| {
            i.description = "Dia 30".into();
            i.start_date = "2027-01-30".into();
        }),
        "2027-03-30",
    );
    assert_eq!(e.dates_of(t.id), ["2027-01-30", "2027-02-28", "2027-03-30"]);
}

#[test]
fn relogio_voltado_nao_cria_nada_nem_volta_o_cursor_e_pede_atencao() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    assert_eq!(generate_due(&e.db, "2027-01-10"), 1);
    let s = run_generation(&e.db, "2026-12-20");
    assert_eq!(s.created, 0);
    assert_eq!(s.blocked, [(r.id, Some(ATTENTION_REASON.to_string()))]);
    assert!(s.failed.is_empty());
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2027-01-10"));
    let v = e.view(r.id, "2026-12-20");
    assert_eq!(v.state, RecurrenceState::Pausada);
    assert_eq!(v.paused_reason.as_deref(), Some(ATTENTION_REASON));
    // O relógio volta ao normal: nada é pulado nem duplicado.
    assert_eq!(generate_due(&e.db, "2027-02-10"), 1);
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-01-05", "2027-02-05"]);
    assert_eq!(e.view(r.id, "2027-02-10").state, RecurrenceState::Ativa);
}

#[test]
fn cursor_que_nao_e_data_fica_como_esta_ate_o_reparo() {
    let e = env();
    for (k, bad) in ["'lixo'", "'2027-02-30'", "20270101"]
        .into_iter()
        .enumerate()
    {
        let r = e.create(&e.rec(|i| i.description = format!("R{k}")), "2026-12-10");
        e.break_cursor(r.id, bad);
        let stored = e.cursor_of(r.id);
        let s = run_generation(&e.db, "2027-03-10");
        assert_eq!(s.created, 0);
        assert!(s
            .blocked
            .contains(&(r.id, Some(ATTENTION_REASON.to_string()))));
        assert!(s.failed.is_empty(), "{:?}", s.failed);
        assert_eq!(e.cursor_of(r.id), stored);
        assert_eq!(e.rows_of(r.id).len(), 1);
        // A lista lê a linha (não vira erro) e mostra a espera.
        let v = e.view(r.id, "2027-03-10");
        assert_eq!(v.recurrence.generated_through, stored);
        assert_eq!(
            (v.state, v.paused_reason.as_deref()),
            (RecurrenceState::Pausada, Some(ATTENTION_REASON))
        );
        assert_eq!(v.next_date.as_deref(), Some("2027-04-05"));
        // Pausar, retomar e encerrar funcionam e não tocam no cursor guardado.
        assert!(set_paused(&e.db, r.id, true, "2027-03-10").unwrap().paused);
        assert!(!set_paused(&e.db, r.id, false, "2027-03-10").unwrap().paused);
        let end = end_recurrence(&e.db, r.id, Some("2027-03-10"), "2027-03-10").unwrap();
        assert_eq!(end.end_date.as_deref(), Some("2027-03-10"));
        assert_eq!(
            end_recurrence(&e.db, r.id, None, "2027-03-10")
                .unwrap()
                .end_date,
            None
        );
        assert_eq!(e.cursor_of(r.id), stored);
        assert_eq!(e.rows_of(r.id).len(), 1);
    }
    // O inteiro vira texto (afinidade TEXT) e é lido como o JS lê.
    let last = list_recurrences(&e.db, "2027-03-10")
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(
        last.recurrence.generated_through.as_deref(),
        Some("20270101")
    );
    // Reparar sai da espera: cursor em ontem, nada do passado desconhecido é cobrado.
    let r = e.create(&e.rec(|i| i.description = "Reparo".into()), "2026-12-10");
    e.break_cursor(r.id, "'zzz-reparo'");
    repair_recurrence(&e.db, r.id, "2027-01-20").unwrap();
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2027-01-20"));
    assert_eq!(e.dates_of(r.id), ["2026-12-05"]);
    let before = e.rows_of(r.id).len();
    generate_due(&e.db, "2027-02-05");
    assert_eq!(e.rows_of(r.id).len(), before + 1);
}

#[test]
fn reparar_poe_o_cursor_em_ontem_e_cobra_a_de_hoje() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    e.break_cursor(r.id, "'2027-06-30'");
    assert_eq!(
        run_generation(&e.db, "2027-02-05").blocked,
        [(r.id, Some(ATTENTION_REASON.to_string()))]
    );
    assert_eq!(e.rows_of(r.id).len(), 1);
    let back = repair_recurrence(&e.db, r.id, "2027-02-05").unwrap();
    // Ontem (04/02) e a geração de hoje leva o cursor a hoje.
    assert_eq!(back.generated_through.as_deref(), Some("2027-02-05"));
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-02-05"]);
    let v = e.view(r.id, "2027-02-05");
    assert_eq!((v.state, v.paused_reason), (RecurrenceState::Ativa, None));
}

#[test]
fn reparar_sem_precisar_recusa_com_reparo() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    assert_eq!(
        codes(repair_recurrence(&e.db, r.id, "2026-12-10")),
        ["reparo"]
    );
    assert_eq!(
        codes(repair_recurrence(&e.db, r.id, "2027-03-10")),
        ["reparo"]
    );
    assert!(matches!(
        repair_recurrence(&e.db, 9999, "2026-12-10"),
        Err(AppError::NotFound("Recorrência"))
    ));
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2026-12-10"));
}

#[test]
fn pausar_cobra_o_vencido_e_retomar_nunca_cobra_o_periodo_pausado() {
    let e = env();
    // Pausar gera antes o que já venceu.
    let r = e.create(&e.internet, "2026-12-10");
    set_paused(&e.db, r.id, true, "2027-02-10").unwrap();
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-01-05", "2027-02-05"]);
    assert_eq!(generate_due(&e.db, "2027-05-10"), 0);
    // Pausar no dia de uma cobrança: ela entra; as do período pausado nunca; a do dia da retomada entra.
    let d = e.create(
        &e.rec(|i| {
            i.description = "A cada 5 dias".into();
            i.unit = RecurrenceUnit::Dia;
            i.every = 5;
            i.start_date = "2027-03-10".into();
        }),
        "2027-03-10",
    );
    set_paused(&e.db, d.id, true, "2027-03-10").unwrap();
    for day in ["2027-03-15", "2027-03-20", "2027-03-25"] {
        generate_due(&e.db, day);
    }
    let v = e.view(d.id, "2027-03-25");
    assert_eq!((v.state, v.paused_reason), (RecurrenceState::Pausada, None));
    let resumed = set_paused(&e.db, d.id, false, "2027-03-25").unwrap();
    assert_eq!(resumed.generated_through.as_deref(), Some("2027-03-25"));
    generate_due(&e.db, "2027-03-31");
    assert_eq!(e.dates_of(d.id), ["2027-03-10", "2027-03-25", "2027-03-30"]);
}

#[test]
fn bloqueada_segura_o_dia_de_hoje_so_se_ha_cobranca_hoje() {
    let e = env();
    let r = e.create(
        &RecurrenceInput {
            card_id: Some(e.cartao.id),
            ..e.streaming.clone()
        },
        "2027-01-05",
    );
    let archive = |v: bool, today: &str| {
        let p = CardPatch {
            archived: Some(v),
            ..Default::default()
        };
        update_card(&e.db, e.cartao.id, &p, today).unwrap();
    };
    archive(true, "2027-01-06");
    assert_eq!(generate_due(&e.db, "2027-01-20"), 0);
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2027-01-20")); // dia sem cobrança: em dia
    assert_eq!(generate_due(&e.db, "2027-02-05"), 0);
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2027-02-04")); // dia de cobrança: segura hoje
    let v = e.view(r.id, "2027-02-05");
    assert_eq!(v.state, RecurrenceState::Pausada);
    assert_eq!(
        v.paused_reason.as_deref(),
        Some("O cartão Nubank está arquivado.")
    );
    let s = run_generation(&e.db, "2027-03-05");
    assert_eq!(
        s.blocked,
        [(r.id, Some("O cartão Nubank está arquivado.".to_string()))]
    );
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2027-03-04"));
    archive(false, "2027-03-05");
    assert_eq!(generate_due(&e.db, "2027-03-05"), 1);
    assert_eq!(e.dates_of(r.id), ["2027-01-05", "2027-03-05"]);

    // Conta arquivada; desarquivada no dia seguinte ao da cobrança (prepareUnarchive antes): D não é cobrado.
    let e = env();
    let r = e.create(&e.internet, "2026-12-05");
    let account = |v: bool| {
        let p = AccountPatch {
            archived: Some(v),
            ..Default::default()
        };
        update_account(&e.db, e.conta, &p).unwrap();
    };
    account(true);
    prepare_unarchive(&e.db, "2026-12-20");
    generate_due(&e.db, "2027-01-05");
    assert_eq!(
        e.view(r.id, "2027-01-05").paused_reason.as_deref(),
        Some("A conta Conta está arquivada.")
    );
    prepare_unarchive(&e.db, "2027-01-06");
    account(false);
    generate_due(&e.db, "2027-01-06");
    generate_due(&e.db, "2027-02-05");
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-02-05"]);

    // Arquivar no dia de uma cobrança (prepareArchive antes): ela entra uma vez; as seguintes não.
    let e = env();
    let r = e.create(&e.internet, "2026-12-05");
    prepare_archive(&e.db, "2027-01-05");
    update_account(
        &e.db,
        e.conta,
        &AccountPatch {
            archived: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(generate_due(&e.db, "2027-01-05"), 0);
    assert_eq!(generate_due(&e.db, "2027-03-10"), 0);
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-01-05"]);

    // Categoria arquivada também pausa com o motivo; encerrada não aparece entre as bloqueadas.
    let e = env();
    let r = e.create(&e.internet, "2026-12-05");
    set_category_archived(&e.db, e.internet.category_id.unwrap(), true).unwrap();
    assert_eq!(generate_due(&e.db, "2027-01-10"), 0);
    assert_eq!(
        e.view(r.id, "2027-01-10").paused_reason.as_deref(),
        Some("A categoria Internet e telefone está arquivada.")
    );
    end_recurrence(&e.db, r.id, Some("2027-01-10"), "2027-01-10").unwrap();
    assert_eq!(run_generation(&e.db, "2027-01-10").blocked.len(), 1);
    assert!(run_generation(&e.db, "2027-01-11").blocked.is_empty());
}

#[test]
fn encerrar_antes_de_ontem_ou_antes_do_inicio_recusa_com_fim() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    assert_eq!(
        codes(end_recurrence(
            &e.db,
            r.id,
            Some("2026-12-08"),
            "2026-12-10"
        )),
        ["fim"]
    );
    let futura = e.create(
        &e.rec(|i| {
            i.description = "Futura".into();
            i.start_date = "2027-03-01".into();
        }),
        "2026-12-10",
    );
    assert_eq!(
        codes(end_recurrence(
            &e.db,
            futura.id,
            Some("2027-02-01"),
            "2026-12-10"
        )),
        ["fim"]
    );
    let ended = end_recurrence(&e.db, r.id, Some("2026-12-09"), "2026-12-10").unwrap();
    assert_eq!(ended.end_date.as_deref(), Some("2026-12-09"));
    assert_eq!(generate_due(&e.db, "2027-02-05"), 0);
    let v = e.view(r.id, "2027-02-05");
    assert_eq!((v.state, v.next_date), (RecurrenceState::Encerrada, None));
    // Reativar volta a cobrar só dali para a frente.
    end_recurrence(&e.db, r.id, None, "2027-02-05").unwrap();
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-02-05"]);
    let v = e.view(r.id, "2027-02-05");
    assert_eq!(
        (v.state, v.recurrence.end_date, v.next_date.as_deref()),
        (RecurrenceState::Ativa, None, Some("2027-03-05"))
    );
    // Pela edição: a data final segue a mesma regra.
    let x = e.create(&e.rec(|i| i.description = "Edição".into()), "2027-01-10");
    let patch = |end: Option<&str>| RecurrencePatch {
        business_day: None,
        person_id: None,
        kind: TxKind::Despesa,
        account_id: e.internet.account_id,
        card_id: None,
        dest_account_id: None,
        category_id: e.internet.category_id,
        description: "Edição".into(),
        notes: String::new(),
        unit: RecurrenceUnit::Mes,
        every: 1,
        start_date: "2026-12-05".into(),
        end_date: end.map(str::to_string),
        auto: true,
    };
    assert_eq!(
        codes(update_recurrence(
            &e.db,
            x.id,
            &patch(Some("2027-01-08")),
            "2027-01-10"
        )),
        ["fim"]
    );
    update_recurrence(&e.db, x.id, &patch(Some("2027-01-09")), "2027-01-10").unwrap();
    assert_eq!(e.view(x.id, "2027-01-10").state, RecurrenceState::Encerrada);
    update_recurrence(&e.db, x.id, &patch(None), "2027-02-10").unwrap();
    generate_due(&e.db, "2027-02-10");
    assert_eq!(e.dates_of(x.id), ["2026-12-05", "2027-01-05"]);
    let v = e.view(x.id, "2027-02-10");
    assert_eq!(
        (v.state, v.next_date.as_deref()),
        (RecurrenceState::Ativa, Some("2027-03-05"))
    );
}

#[test]
fn reativar_gera_ate_o_fim_antigo_e_pula_o_periodo_encerrado() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    end_recurrence(&e.db, r.id, Some("2027-01-20"), "2026-12-10").unwrap(); // nenhuma geração até 10/02
    let back = end_recurrence(&e.db, r.id, None, "2027-02-10").unwrap();
    assert_eq!(back.generated_through.as_deref(), Some("2027-02-10"));
    generate_due(&e.db, "2027-03-05");
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-01-05", "2027-03-05"]);
}

#[test]
fn valor_novo_antes_do_cursor_recusa_com_a_primeira_data_aceita() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-08"); // cursor 08/12
    for d in ["2026-12-05", "2026-12-08"] {
        match change_amount(&e.db, r.id, d, 100) {
            Err(AppError::AmountDate {
                first_allowed,
                codes,
            }) => assert_eq!(
                (first_allowed.as_str(), codes),
                ("2026-12-09", strings(&["valor-data"]))
            ),
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(
        e.view(r.id, "2026-12-08").recurrence.amounts,
        [AmountStep {
            from_date: "2026-12-05".into(),
            amount_cents: 9_990
        }]
    );
    // A primeira aceita; outro passo na mesma data é trocado.
    change_amount(&e.db, r.id, "2026-12-09", 100).unwrap();
    let r2 = change_amount(&e.db, r.id, "2026-12-09", 11_000).unwrap();
    assert_eq!(
        r2.amounts,
        [
            AmountStep {
                from_date: "2026-12-05".into(),
                amount_cents: 9_990
            },
            AmountStep {
                from_date: "2026-12-09".into(),
                amount_cents: 11_000
            }
        ]
    );
    // O que já foi cobrado não muda; a próxima cobrança usa o valor novo.
    generate_due(&e.db, "2027-01-10");
    let amounts: Vec<i64> = e.rows_of(r.id).iter().map(|t| t.amount_cents).collect();
    assert_eq!(amounts, [9_990, 11_000]);
    assert_eq!(e.view(r.id, "2027-01-10").current_amount_cents, 11_000);
    // Início ainda no futuro: a primeira data aceita é o início, e o passo dele pode ser trocado.
    let f = e.create(
        &e.rec(|i| {
            i.description = "Futura".into();
            i.start_date = "2027-02-05".into();
        }),
        "2026-12-10",
    );
    match change_amount(&e.db, f.id, "2027-02-04", 1) {
        Err(AppError::AmountDate { first_allowed, .. }) => assert_eq!(first_allowed, "2027-02-05"),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        change_amount(&e.db, f.id, "2027-02-05", 12_345)
            .unwrap()
            .amounts,
        [AmountStep {
            from_date: "2027-02-05".into(),
            amount_cents: 12_345
        }]
    );
}

#[test]
fn valor_novo_com_data_e_valor_ruins_traz_os_dois_codigos() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-08");
    match change_amount(&e.db, r.id, "2026-12-08", 0) {
        Err(AppError::AmountDate {
            first_allowed,
            codes,
        }) => {
            assert_eq!(
                (first_allowed.as_str(), codes),
                ("2026-12-09", strings(&["valor-data", "valor"]))
            )
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(
        codes(change_amount(&e.db, r.id, "2026-12-20", 0)),
        ["valor"]
    );
    assert_eq!(
        codes(change_amount(&e.db, r.id, "2026-12-20", 100_000_000_000)),
        ["valor"]
    );
    assert_eq!(
        codes(change_amount(&e.db, r.id, "3000-01-01", 100)),
        ["valor-data"]
    );
    assert_eq!(
        one::<i64>(&e.db, "SELECT COUNT(*) FROM recurrence_amounts"),
        1
    );
}

fn move_plan(e: &Env, last: &str, start: &str, steps: &[(&str, i64)]) -> RecurrenceMove {
    let i = &e.internet;
    RecurrenceMove {
        last_date: last.into(),
        input: RecurrenceMoveInput {
            business_day: None,
            person_id: None,
            kind: i.kind,
            account_id: i.account_id,
            card_id: None,
            dest_account_id: None,
            category_id: i.category_id,
            description: "Internet nova".into(),
            notes: String::new(),
            unit: RecurrenceUnit::Mes,
            every: 1,
            start_date: start.into(),
            auto: true,
            amount_cents: 9_990,
        },
        steps: steps
            .iter()
            .map(|(d, c)| AmountStep {
                from_date: d.to_string(),
                amount_cents: *c,
            })
            .collect(),
    }
}

#[test]
fn mudar_o_dia_e_tudo_ou_nada_e_o_segundo_envio_recusa_com_encerrada() {
    let e = env();
    let old = e.create(
        &e.rec(|i| i.end_date = Some("2027-12-31".into())),
        "2026-12-10",
    );
    let plan = move_plan(&e, "2027-01-14", "2027-01-15", &[("2027-03-01", 12_000)]);
    let counter = get_setting(&e.db, ID_KEY).unwrap();
    // Um passo de valor recusado desfaz tudo: a antiga continua sem fim novo e nada é criado.
    let bad = move_plan(&e, "2027-01-14", "2027-01-15", &[("2027-01-01", 12_000)]);
    assert_eq!(
        codes(move_recurrence(&e.db, old.id, &bad, "2027-01-10")),
        ["valor-data"]
    );
    assert_eq!(e.count(), 1);
    assert_eq!(
        e.view(old.id, "2027-01-10").recurrence.end_date.as_deref(),
        Some("2027-12-31")
    );
    assert_eq!(get_setting(&e.db, ID_KEY).unwrap(), counter);
    assert_eq!(e.dates_of(old.id), ["2026-12-05"]);
    // Data final antes de ontem: 'fim', nada muda.
    let early = move_plan(&e, "2027-01-08", "2027-01-15", &[]);
    assert_eq!(
        codes(move_recurrence(&e.db, old.id, &early, "2027-01-10")),
        ["fim"]
    );
    assert_eq!(e.count(), 1);

    let new = move_recurrence(&e.db, old.id, &plan, "2027-01-10").unwrap();
    assert_eq!(new.id, old.id + 1);
    // A nova nasce com a data final da antiga lida antes de encerrar.
    assert_eq!(
        (
            new.start_date.as_str(),
            new.end_date.as_deref(),
            new.description.as_str()
        ),
        ("2027-01-15", Some("2027-12-31"), "Internet nova")
    );
    assert_eq!(
        new.amounts,
        [
            AmountStep {
                from_date: "2027-01-15".into(),
                amount_cents: 9_990
            },
            AmountStep {
                from_date: "2027-03-01".into(),
                amount_cents: 12_000
            }
        ]
    );
    let o = e.view(old.id, "2027-01-10");
    assert_eq!(o.recurrence.end_date.as_deref(), Some("2027-01-14"));
    // A antiga gerou o que venceu até hoje antes de encerrar.
    assert_eq!(e.dates_of(old.id), ["2026-12-05", "2027-01-05"]);
    // O segundo envio do mesmo pedido: 'encerrada', nada criado.
    match move_recurrence(&e.db, old.id, &plan, "2027-01-10") {
        Err(AppError::Expected { message, codes }) => {
            assert_eq!(codes, ["encerrada"]);
            assert_eq!(
                message,
                "Esta conta fixa já foi encerrada nessa data, e nada foi mudado agora. Feche e abra de novo para ver como ela está."
            );
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(e.count(), 2);
    generate_due(&e.db, "2027-03-20");
    assert_eq!(e.dates_of(old.id), ["2026-12-05", "2027-01-05"]);
    let amounts: Vec<(String, i64)> = e
        .rows_of(new.id)
        .into_iter()
        .map(|t| (t.date, t.amount_cents))
        .collect();
    assert_eq!(
        amounts,
        [
            ("2027-01-15".to_string(), 9_990),
            ("2027-02-15".to_string(), 9_990),
            ("2027-03-15".to_string(), 12_000)
        ]
    );
}

#[test]
fn pagar_antes_do_dia_cria_a_linha_que_a_geracao_depois_pula() {
    let e = env();
    let r = e.create(
        &e.rec(|i| {
            i.auto = false;
            i.start_date = "2027-01-05".into();
        }),
        "2026-12-20",
    );
    let t = settle_occurrence(
        &e.db,
        r.id,
        "2027-01-05",
        "2026-12-20",
        e.conta,
        "2026-12-20",
    )
    .unwrap();
    assert_eq!(
        (
            t.date.as_str(),
            t.status,
            t.amount_cents,
            t.recurrence.as_ref().map(|x| (x.id, x.date.as_str()))
        ),
        (
            "2026-12-20",
            TxStatus::Pago,
            9_990,
            Some((r.id, "2027-01-05"))
        )
    );
    assert_eq!(
        e.view(r.id, "2026-12-20").next_date.as_deref(),
        Some("2027-02-05")
    );
    assert_eq!(generate_due(&e.db, "2027-01-10"), 0);
    let rows: Vec<(String, TxStatus, String)> = e
        .rows_of(r.id)
        .into_iter()
        .map(|t| (t.date, t.status, t.recurrence.unwrap().date))
        .collect();
    assert_eq!(
        rows,
        [(
            "2026-12-20".to_string(),
            TxStatus::Pago,
            "2027-01-05".to_string()
        )]
    );
    // A mesma ocorrência de novo, uma que não é da agenda, uma já gerada e pagamento no futuro: 'data'.
    assert_eq!(
        codes(settle_occurrence(
            &e.db,
            r.id,
            "2027-01-05",
            "2027-01-10",
            e.conta,
            "2027-01-10"
        )),
        ["data"]
    );
    assert_eq!(
        codes(settle_occurrence(
            &e.db,
            r.id,
            "2027-02-06",
            "2027-01-10",
            e.conta,
            "2027-01-10"
        )),
        ["data"]
    );
    assert_eq!(
        codes(settle_occurrence(
            &e.db,
            r.id,
            "2027-02-05",
            "2027-01-11",
            e.conta,
            "2027-01-10"
        )),
        ["data"]
    );
    // Pagar antes usa o preço em vigor na data da ocorrência.
    change_amount(&e.db, r.id, "2027-03-01", 11_000).unwrap();
    let t = settle_occurrence(
        &e.db,
        r.id,
        "2027-03-05",
        "2027-01-10",
        e.conta,
        "2027-01-10",
    )
    .unwrap();
    assert_eq!(t.amount_cents, 11_000);
    // No cartão: 'cartao'.
    let c = e.create(
        &RecurrenceInput {
            card_id: Some(e.cartao.id),
            ..e.streaming.clone()
        },
        "2026-12-10",
    );
    assert_eq!(
        codes(settle_occurrence(
            &e.db,
            c.id,
            "2027-01-05",
            "2026-12-10",
            e.conta,
            "2026-12-10"
        )),
        ["cartao"]
    );
}

#[test]
fn mudar_a_frequencia_com_ocorrencia_paga_antes_recusa_com_frequencia_paga() {
    let e = env();
    let r = e.create(&e.rec(|i| i.auto = false), "2026-12-10");
    settle_occurrence(
        &e.db,
        r.id,
        "2027-01-05",
        "2026-12-10",
        e.conta,
        "2026-12-10",
    )
    .unwrap();
    let patch = |f: &dyn Fn(&mut RecurrencePatch)| {
        let mut p = RecurrencePatch {
            business_day: None,
            person_id: None,
            kind: TxKind::Despesa,
            account_id: e.internet.account_id,
            card_id: None,
            dest_account_id: None,
            category_id: e.internet.category_id,
            description: "Internet".into(),
            notes: String::new(),
            unit: RecurrenceUnit::Mes,
            every: 1,
            start_date: "2026-12-05".into(),
            end_date: None,
            auto: false,
        };
        f(&mut p);
        p
    };
    assert_eq!(
        codes(update_recurrence(
            &e.db,
            r.id,
            &patch(&|p| p.unit = RecurrenceUnit::Semana),
            "2026-12-10"
        )),
        ["frequencia-paga"]
    );
    assert_eq!(
        codes(update_recurrence(
            &e.db,
            r.id,
            &patch(&|p| p.every = 2),
            "2026-12-10"
        )),
        ["frequencia-paga"]
    );
    let ok = update_recurrence(
        &e.db,
        r.id,
        &patch(&|p| p.description = "Fibra".into()),
        "2026-12-10",
    )
    .unwrap();
    assert_eq!(ok.description, "Fibra");
    generate_due(&e.db, "2027-01-10");
    assert_eq!(e.rows_of(r.id).len(), 2);
    // O início só muda se nada foi gerado.
    assert_eq!(
        codes(update_recurrence(
            &e.db,
            r.id,
            &patch(&|p| p.start_date = "2026-12-06".into()),
            "2027-01-10"
        )),
        ["inicio"]
    );
    let f = e.create(
        &e.rec(|i| {
            i.description = "Futura".into();
            i.start_date = "2027-03-01".into()
        }),
        "2027-01-10",
    );
    let moved = update_recurrence(
        &e.db,
        f.id,
        &patch(&|p| {
            p.description = "Futura".into();
            p.start_date = "2026-12-20".into();
            p.auto = true
        }),
        "2027-01-10",
    )
    .unwrap();
    assert_eq!(moved.start_date, "2026-12-20");
    // `rebased`: o valor do novo início primeiro, e os passos depois dele ficam (o do início antigo também).
    assert_eq!(
        moved.amounts,
        [
            AmountStep {
                from_date: "2026-12-20".into(),
                amount_cents: 9_990
            },
            AmountStep {
                from_date: "2027-03-01".into(),
                amount_cents: 9_990
            }
        ]
    );
    assert_eq!(e.dates_of(f.id), ["2026-12-20"]);
}

#[test]
fn repetir_todo_mes_liga_o_lancamento_e_nao_cobra_o_mes_dele_de_novo() {
    let (e, stamp) = clocked();
    let despesa = TransactionInput {
        person_id: None,
        kind: TxKind::Despesa,
        status: TxStatus::Pago,
        date: "2026-12-10".into(),
        amount_cents: 1_500,
        account_id: Some(e.conta),
        card_id: None,
        dest_account_id: None,
        category_id: Some(e.mercado),
        description: "Internet".into(),
        notes: String::new(),
        tags: vec![],
        invoice_month: None,
        installments: None,
    };
    let t = create_transaction(&e.db, &despesa).unwrap();
    stamp.set("2026-12-10 09:00:00");
    let r = from_transaction(&e.db, t.id, true, "2026-12-10").unwrap();
    assert_eq!(
        (
            r.unit,
            r.every,
            r.start_date.as_str(),
            r.generated_through.as_deref(),
            r.auto
        ),
        (
            RecurrenceUnit::Mes,
            1,
            "2026-12-10",
            Some("2026-12-10"),
            true
        )
    );
    // O lançamento ligado não ganha carimbo novo (o UPDATE do TS não marca `updated_at`).
    let updated: String =
        e.db.conn()
            .query_row(
                "SELECT updated_at FROM transactions WHERE id = ?",
                [t.id],
                |x| x.get(0),
            )
            .unwrap();
    assert_eq!(updated, "2026-12-01 08:00:00");
    generate_due(&e.db, "2027-01-10");
    assert_eq!(e.dates_of(r.id), ["2026-12-10", "2027-01-10"]);
    assert_eq!(
        codes(from_transaction(&e.db, t.id, true, "2027-01-10")),
        ["frequencia"]
    );
    assert!(matches!(
        from_transaction(&e.db, 999, true, "2027-01-10"),
        Err(AppError::NotFound("Lançamento"))
    ));
    // Data no futuro: o cursor fica em hoje. Descrição vazia: o nome da categoria.
    let future = create_transaction(
        &e.db,
        &TransactionInput {
            date: "2027-03-01".into(),
            description: "  ".into(),
            ..despesa.clone()
        },
    )
    .unwrap();
    let f = from_transaction(&e.db, future.id, false, "2027-01-10").unwrap();
    assert_eq!(
        (f.generated_through.as_deref(), f.description.as_str()),
        (Some("2027-01-10"), "Mercado")
    );
    // No cartão: recorrência no cartão, automática.
    let compra = create_transaction(
        &e.db,
        &TransactionInput {
            account_id: None,
            card_id: Some(e.cartao.id),
            date: "2026-12-08".into(),
            description: "Fone".into(),
            ..despesa.clone()
        },
    )
    .unwrap();
    let c = from_transaction(&e.db, compra.id, false, "2026-12-08").unwrap();
    assert_eq!((c.card_id, c.auto), (Some(e.cartao.id), true));
    let ids: Vec<i64> = e.rows_of(c.id).iter().map(|x| x.id).collect();
    assert_eq!(ids, [compra.id]);
}

#[test]
fn excluir_com_pendentes_e_desfazer_volta_tudo_com_os_mesmos_ids() {
    let (e, stamp) = clocked();
    let r = e.create(
        &e.rec(|i| {
            i.auto = false;
            i.start_date = "2026-10-05".into();
        }),
        "2026-12-10",
    );
    change_amount(&e.db, r.id, "2027-02-01", 11_000).unwrap();
    let oct = e.rows_of(r.id)[0].clone();
    update_transaction(
        &e.db,
        oct.id,
        &TransactionInput {
            status: TxStatus::Pago,
            ..as_input(&oct)
        },
    )
    .unwrap();
    let pending: Vec<i64> = e
        .rows_of(r.id)
        .iter()
        .filter(|t| t.status == TxStatus::Pendente)
        .map(|t| t.id)
        .collect();
    assert_eq!(pending.len(), 2);
    let removal = remove_recurrence(&e.db, r.id, true).unwrap();
    assert_eq!(
        removal.removed.iter().map(|t| t.id).collect::<Vec<_>>(),
        pending
    );
    assert_eq!(removal.unlinked, [oct.id]);
    assert_eq!(e.count(), 0);
    // A que ficou guarda a data da ocorrência, desligada.
    let left: (Option<i64>, String) =
        e.db.conn()
            .query_row(
                "SELECT recurrence_id, recurrence_date FROM transactions WHERE id = ?",
                [oct.id],
                |x| Ok((x.get(0)?, x.get(1)?)),
            )
            .unwrap();
    assert_eq!(left, (None, "2026-10-05".to_string()));
    // Com a conta arquivada no meio, desfazer devolve tudo: mesmo id, passos, cursor e linhas.
    update_account(
        &e.db,
        e.conta,
        &AccountPatch {
            archived: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    stamp.set("2026-12-11 10:00:00");
    let back = restore_recurrence(&e.db, &removal).unwrap();
    assert_eq!(back, removal.recurrence);
    assert_eq!(back.generated_through.as_deref(), Some("2026-12-10"));
    assert_eq!(back.amounts.len(), 2);
    let rows: Vec<(i64, TxStatus)> = e.rows_of(r.id).iter().map(|t| (t.id, t.status)).collect();
    let mut expected = vec![(oct.id, TxStatus::Pago)];
    expected.extend(pending.iter().map(|id| (*id, TxStatus::Pendente)));
    assert_eq!(rows, expected);
    // Recriada no desfazer: `created_at` é a hora do desfazer.
    let created: String =
        e.db.conn()
            .query_row(
                "SELECT created_at FROM recurrences WHERE id = ?",
                [r.id],
                |x| x.get(0),
            )
            .unwrap();
    assert_eq!(created, "2026-12-11 10:00:00");
    assert_eq!(generate_due(&e.db, "2026-12-10"), 0);
    // Excluir uma que não existe: NotFound.
    assert!(matches!(
        remove_recurrence(&e.db, 999, false),
        Err(AppError::NotFound("Recorrência"))
    ));
}

#[test]
fn desfazer_duas_vezes_nao_duplica_a_recorrencia() {
    let e = env();
    let r = e.create(
        &e.rec(|i| {
            i.auto = false;
            i.start_date = "2026-11-05".into();
        }),
        "2026-12-10",
    );
    let removal = remove_recurrence(&e.db, r.id, true).unwrap();
    let first = restore_recurrence(&e.db, &removal).unwrap();
    let second = restore_recurrence(&e.db, &removal).unwrap();
    assert_eq!((first.id, second.id, e.count()), (r.id, r.id, 1));
    assert_eq!(e.rows_of(r.id).len(), 2);
    assert_eq!(generate_due(&e.db, "2027-01-10"), 1);
    // Mantendo as linhas: religadas uma vez.
    let k = e.create(&e.rec(|i| i.description = "Mantida".into()), "2026-12-10");
    let removal = remove_recurrence(&e.db, k.id, false).unwrap();
    restore_recurrence(&e.db, &removal).unwrap();
    restore_recurrence(&e.db, &removal).unwrap();
    assert_eq!(e.count(), 2);
    let ids: Vec<i64> = e.rows_of(k.id).iter().map(|t| t.id).collect();
    assert_eq!(ids, removal.unlinked);
}

#[test]
fn id_de_recorrencia_excluida_nunca_e_dado_a_outra() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    let removal = remove_recurrence(&e.db, r.id, false).unwrap();
    let other = e.create(&e.rec(|i| i.description = "Celular".into()), "2026-12-10");
    assert!(other.id > r.id);
    assert_eq!(restore_recurrence(&e.db, &removal).unwrap().id, r.id);
    let third = e.create(&e.rec(|i| i.description = "Gás".into()), "2026-12-10");
    assert!(third.id > other.id);
    // Sem a chave do contador: depois do maior id em uso, inclusive o que só sobrou num lançamento.
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    e.db.run(
        "DELETE FROM settings WHERE key = 'interno.proximaRecorrencia'",
        [],
    )
    .unwrap();
    assert_eq!(
        e.create(&e.rec(|i| i.description = "B".into()), "2026-12-10")
            .id,
        r.id + 1
    );
    assert_eq!(
        get_setting(&e.db, ID_KEY).unwrap(),
        Some((r.id + 2).to_string())
    );
    set_setting(&e.db, ID_KEY, "lixo").unwrap(); // estragada: tratada como ausente
    assert_eq!(
        e.create(&e.rec(|i| i.description = "C".into()), "2026-12-10")
            .id,
        r.id + 2
    );
    e.db.exec("DELETE FROM settings; PRAGMA foreign_keys = OFF; UPDATE transactions SET recurrence_id = 40 WHERE recurrence_id = 1; PRAGMA foreign_keys = ON").unwrap();
    assert_eq!(
        e.create(&e.rec(|i| i.description = "D".into()), "2026-12-10")
            .id,
        41
    );
    // Criação que falha desfaz o avanço do contador.
    let before = get_setting(&e.db, ID_KEY).unwrap();
    assert_eq!(
        codes(create_recurrence(
            &e.db,
            &e.rec(|i| i.amount_cents = 0),
            "2026-12-10"
        )),
        ["valor"]
    );
    e.db.exec("CREATE TRIGGER falha_passo BEFORE INSERT ON recurrence_amounts BEGIN SELECT RAISE(ABORT, 'falha forçada'); END").unwrap();
    assert!(
        create_recurrence(&e.db, &e.rec(|i| i.description = "E".into()), "2026-12-10").is_err()
    );
    assert_eq!(get_setting(&e.db, ID_KEY).unwrap(), before);
    e.db.exec("DROP TRIGGER falha_passo").unwrap();
    // Restaurar com o contador atrás empurra o contador para depois do id restaurado.
    let e = env();
    e.create(&e.rec(|i| i.description = "A".into()), "2026-12-10");
    let r = e.create(&e.internet, "2026-12-10");
    let removal = remove_recurrence(&e.db, r.id, false).unwrap();
    set_setting(&e.db, ID_KEY, "1").unwrap();
    restore_recurrence(&e.db, &removal).unwrap();
    assert_eq!(
        get_setting(&e.db, ID_KEY).unwrap(),
        Some((r.id + 1).to_string())
    );
}

#[test]
fn no_cartao_a_cobranca_nasce_paga_na_fatura_da_regra() {
    let e = env();
    let card = |start: &str, auto: bool| RecurrenceInput {
        card_id: Some(e.cartao.id),
        start_date: start.into(),
        auto,
        ..e.streaming.clone()
    };
    let dia5 = e.create(&card("2027-01-05", false), "2027-01-05");
    assert!(dia5.auto, "cartão é sempre automático");
    let dia15 = e.create(&card("2027-01-15", true), "2027-01-15");
    let month = |t: &Transaction| {
        list_invoices(&e.db, t.card_id.unwrap())
            .unwrap()
            .into_iter()
            .find(|i| Some(i.id) == t.invoice_id)
            .unwrap()
            .close_month
    };
    let first = e.rows_of(dia5.id)[0].clone();
    assert_eq!(
        (month(&first).as_str(), first.status, first.account_id),
        ("2027-01", TxStatus::Pago, None)
    );
    assert_eq!(month(&e.rows_of(dia15.id)[0]), "2027-02");
    generate_due(&e.db, "2027-03-20");
    let rows: Vec<(String, String, TxStatus)> = e
        .rows_of(dia15.id)
        .iter()
        .map(|t| (t.date.clone(), month(t), t.status))
        .collect();
    assert_eq!(
        rows,
        [
            (
                "2027-01-15".to_string(),
                "2027-02".to_string(),
                TxStatus::Pago
            ),
            (
                "2027-02-15".to_string(),
                "2027-03".to_string(),
                TxStatus::Pago
            ),
            (
                "2027-03-15".to_string(),
                "2027-04".to_string(),
                TxStatus::Pago
            )
        ]
    );
    // Transferência sem "automático": pendente na data, da conta para o destino.
    let tr = e.create(
        &e.rec(|i| {
            i.kind = TxKind::Transferencia;
            i.dest_account_id = Some(e.destino);
            i.category_id = None;
            i.description = "Reserva".into();
            i.auto = false;
        }),
        "2026-12-05",
    );
    let t = e.rows_of(tr.id)[0].clone();
    assert_eq!(
        (t.kind, t.status, t.account_id, t.dest_account_id),
        (
            TxKind::Transferencia,
            TxStatus::Pendente,
            Some(e.conta),
            Some(e.destino)
        )
    );
}

// ---- A mais ----

#[test]
fn linhas_e_cursor_juntos_e_uma_que_falha_nao_segura_as_outras() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    e.db.exec("CREATE TRIGGER falha_cursor BEFORE UPDATE OF generated_through ON recurrences BEGIN SELECT RAISE(ABORT, 'falha forçada'); END").unwrap();
    let s = run_generation(&e.db, "2027-03-10");
    assert_eq!(
        (s.created, s.failed.clone()),
        (0, vec![(r.id, "falha forçada".to_string())])
    );
    assert_eq!(e.dates_of(r.id), ["2026-12-05"]);
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2026-12-10"));
    e.db.exec("DROP TRIGGER falha_cursor").unwrap();
    assert_eq!(generate_due(&e.db, "2027-03-10"), 3);

    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    let outra = e.create(
        &e.rec(|i| {
            i.description = "Celular".into();
            i.start_date = "2026-12-08".into()
        }),
        "2026-12-10",
    );
    e.db.exec(&format!("CREATE TRIGGER falha_linha BEFORE INSERT ON transactions WHEN NEW.recurrence_id = {} AND NEW.recurrence_date = '2027-02-05' BEGIN SELECT RAISE(ABORT, 'falha forçada'); END", r.id)).unwrap();
    assert_eq!(generate_due(&e.db, "2027-03-10"), 3);
    assert_eq!(e.dates_of(r.id), ["2026-12-05"]);
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2026-12-10"));
    assert_eq!(
        e.dates_of(outra.id),
        ["2026-12-08", "2027-01-08", "2027-02-08", "2027-03-08"]
    );
    e.db.exec("DROP TRIGGER falha_linha").unwrap();
    assert_eq!(generate_due(&e.db, "2027-03-10"), 3);
    // Ocorrência que já tem linha (índice único): pulada, sem erro.
    let e = env();
    let r = e.create(&e.internet, "2027-01-10");
    e.db.run(
        "UPDATE recurrences SET generated_through = ? WHERE id = ?",
        rusqlite::params!["2026-11-30", r.id],
    )
    .unwrap();
    let s = run_generation(&e.db, "2027-02-10");
    assert_eq!((s.created, s.failed.len()), (1, 0));
    assert_eq!(e.dates_of(r.id), ["2026-12-05", "2027-01-05", "2027-02-05"]);
    // "Hoje" inválido: nada gravado, nada lançado.
    assert_eq!(
        run_generation(&e.db, "2027-02-30"),
        GenerationSummary::default()
    );
    assert_eq!(generate_due(&e.db, "lixo"), 0);
    assert_eq!(e.cursor_of(r.id).as_deref(), Some("2027-02-10"));
}

#[test]
fn cobranca_gerada_tem_o_carimbo_da_geracao_e_a_conta_fixa_so_created_at() {
    let (e, stamp) = clocked();
    stamp.set("2026-12-10 07:00:00");
    let r = e.create(&e.internet, "2026-12-10");
    stamp.set("2027-01-10 09:30:00");
    generate_due(&e.db, "2027-01-10");
    let jan = e.rows_of(r.id)[1].id;
    let (c, u): (String, String) =
        e.db.conn()
            .query_row(
                "SELECT created_at, updated_at FROM transactions WHERE id = ?",
                [jan],
                |x| Ok((x.get(0)?, x.get(1)?)),
            )
            .unwrap();
    assert_eq!(
        (c.as_str(), u.as_str()),
        ("2027-01-10 09:30:00", "2027-01-10 09:30:00")
    );
    // Pausar e mudar não mexem no `created_at` da conta fixa.
    set_paused(&e.db, r.id, true, "2027-01-10").unwrap();
    let created: String = one(&e.db, "SELECT created_at FROM recurrences");
    assert_eq!(created, "2026-12-10 07:00:00");
}

/// Linhas gravadas fora das CHECKs (arquivo mexido de fora): a geração faz o que o TS faz (nunca falha por
/// causa delas, nunca entra em pânico); o que o tipo `Recurrence` não representa vira erro na leitura.
#[test]
fn linha_fora_das_regras_na_geracao_e_na_lista() {
    let broken = |col: &str, value: &str| {
        let e = env();
        let r = e.create(&e.rec(|i| i.auto = false), "2026-12-10");
        e.db.exec(&format!(
            "PRAGMA ignore_check_constraints = ON; UPDATE recurrences SET {col} = {value} WHERE id = {}; PRAGMA ignore_check_constraints = OFF",
            r.id
        ))
        .unwrap();
        (e, r.id)
    };
    // Agenda inválida (o TS: nada gerado, cursor até hoje, sem falha). Valores de `node` num rascunho.
    for (col, value) in [
        ("unit", "'quinzena'"),
        ("every", "1.5"),
        ("every", "'abc'"),
        ("every", "0"),
        ("every", "200"),
        ("start_date", "'lixo'"),
        ("end_date", "'lixo'"),
    ] {
        let (e, id) = broken(col, value);
        let s = run_generation(&e.db, "2027-02-10");
        let every_200 = value == "200"; // agenda válida: a próxima está muito longe
        assert_eq!(
            (s.created, s.failed.len(), s.blocked.len()),
            (0, 0, 0),
            "{col} {value}"
        );
        assert_eq!(
            e.cursor_of(id).as_deref(),
            Some("2027-02-10"),
            "{col} {value}"
        );
        assert_eq!(e.rows_of(id).len(), 1, "{col} {value}");
        let listed = list_recurrences(&e.db, "2027-02-10");
        match (col, value) {
            ("unit", _) | ("every", "1.5") | ("every", "'abc'") => {
                assert!(
                    matches!(listed, Err(AppError::Internal(_))),
                    "{col} {value}: {listed:?}"
                )
            }
            _ => {
                let v = listed.unwrap().pop().unwrap();
                let next = if every_200 { Some("2043-08-05") } else { None };
                assert_eq!(
                    (v.state, v.next_date.as_deref()),
                    (RecurrenceState::Ativa, next),
                    "{col} {value}"
                );
            }
        }
    }
    // Tipo desconhecido com agenda válida: o INSERT bate na CHECK e a falha fica com ela, cursor parado.
    let (e, id) = broken("kind", "'x'");
    let s = run_generation(&e.db, "2027-02-10");
    assert_eq!(
        s.failed,
        [(
            id,
            "CHECK constraint failed: kind IN ('despesa','receita','transferencia')".to_string()
        )]
    );
    assert_eq!(e.cursor_of(id).as_deref(), Some("2026-12-10"));
    // `auto` e `paused` fora de 0/1 valem "não" (`=== 1`).
    let (e, id) = broken("paused", "2");
    assert_eq!(generate_due(&e.db, "2027-02-10"), 2);
    let st: Vec<TxStatus> = e.rows_of(id).iter().map(|t| t.status).collect();
    assert_eq!(st, [TxStatus::Pendente; 3]);
}

// ---- Fix round 1: leituras que não podem parar a geração, e os mutantes que sobreviviam ----

/// Muda o banco como um arquivo mexido de fora: CHECKs e chaves estrangeiras desligadas.
fn tamper(e: &Env, sql: &str) {
    e.db.exec(&format!(
        "PRAGMA ignore_check_constraints = ON; PRAGMA foreign_keys = OFF; {sql}; PRAGMA foreign_keys = ON; PRAGMA ignore_check_constraints = OFF"
    ))
    .unwrap();
}

fn transfer(e: &Env) -> RecurrenceInput {
    e.rec(|i| {
        i.kind = TxKind::Transferencia;
        i.dest_account_id = Some(e.destino);
        i.category_id = None;
        i.description = "Reserva".into();
        i.auto = false;
    })
}

fn on_card(e: &Env) -> RecurrenceInput {
    RecurrenceInput {
        card_id: Some(e.cartao.id),
        ..e.streaming.clone()
    }
}

/// Conta, cartão e categoria com valores que o TS lê sem falhar (saldo REAL, nome em blob): a geração cria as
/// mesmas cobranças do TS, a lista e cada mutador se comportam como lá. Valores do TS num rascunho (`node`).
#[test]
fn conta_cartao_ou_categoria_fora_do_tipo_nao_param_a_geracao_nem_os_mutadores() {
    for sql in [
        "UPDATE accounts SET initial_balance_cents = 10.5 WHERE id = 1",
        "UPDATE accounts SET name = X'4142' WHERE id = 1",
        "UPDATE categories SET name = X'4142' WHERE name = 'Mercado'",
        "UPDATE cards SET name = X'4142' WHERE id = 1",
    ] {
        let e = env();
        let a = e.create(&e.internet, "2026-12-10");
        let b = e.create(&on_card(&e), "2026-12-10");
        let c = e.create(&transfer(&e), "2026-12-10");
        tamper(&e, sql);
        let s = run_generation(&e.db, "2027-03-10");
        assert_eq!(
            (s.created, s.blocked.len(), s.failed.len()),
            (9, 0, 0),
            "{sql}: {s:?}"
        );
        assert_eq!(
            e.dates_of(a.id),
            ["2026-12-05", "2027-01-05", "2027-02-05", "2027-03-05"],
            "{sql}"
        );
        assert_eq!(
            e.dates_of(b.id),
            ["2027-01-05", "2027-02-05", "2027-03-05"],
            "{sql}"
        );
        assert_eq!(e.dates_of(c.id).len(), 4, "{sql}");
        let views: Vec<(RecurrenceState, Option<String>)> = list_recurrences(&e.db, "2027-03-10")
            .unwrap()
            .into_iter()
            .map(|v| (v.state, v.next_date))
            .collect();
        assert_eq!(
            views,
            vec![(RecurrenceState::Ativa, Some("2027-04-05".to_string())); 3],
            "{sql}"
        );
        assert!(
            set_paused(&e.db, a.id, true, "2027-03-10").unwrap().paused,
            "{sql}"
        );
        let resumed = set_paused(&e.db, a.id, false, "2027-03-10").unwrap();
        assert_eq!(
            resumed.generated_through.as_deref(),
            Some("2027-03-10"),
            "{sql}"
        );
        let patch = RecurrencePatch {
            business_day: None,
            person_id: None,
            kind: TxKind::Despesa,
            account_id: e.internet.account_id,
            card_id: None,
            dest_account_id: None,
            category_id: e.internet.category_id,
            description: "Fibra".into(),
            notes: String::new(),
            unit: RecurrenceUnit::Mes,
            every: 1,
            start_date: "2026-12-05".into(),
            end_date: None,
            auto: true,
        };
        assert_eq!(
            update_recurrence(&e.db, a.id, &patch, "2027-03-10")
                .unwrap()
                .description,
            "Fibra"
        );
        let ended = end_recurrence(&e.db, b.id, Some("2027-03-31"), "2027-03-10").unwrap();
        assert_eq!(ended.end_date.as_deref(), Some("2027-03-31"));
        assert_eq!(
            change_amount(&e.db, c.id, "2027-04-01", 100)
                .unwrap()
                .amounts
                .len(),
            2
        );
        assert_eq!(
            e.create(&e.rec(|i| i.description = "Nova".into()), "2027-03-10")
                .id,
            4
        );
        let paid = settle_occurrence(
            &e.db,
            c.id,
            "2027-04-05",
            "2027-03-10",
            e.conta,
            "2027-03-10",
        )
        .unwrap();
        assert_eq!(paid.amount_cents, 100);
        // Compra no cartão (lançamentos usam as mesmas leituras de validação e de regra).
        let purchase = create_transaction(
            &e.db,
            &TransactionInput {
                person_id: None,
                kind: TxKind::Despesa,
                status: TxStatus::Pago,
                date: "2027-03-10".into(),
                amount_cents: 100,
                account_id: None,
                card_id: Some(e.cartao.id),
                dest_account_id: None,
                category_id: Some(e.mercado),
                description: "x".into(),
                notes: String::new(),
                tags: vec![],
                invoice_month: None,
                installments: None,
            },
        )
        .unwrap();
        assert_eq!(purchase.invoice_id, Some(4), "{sql}");
    }
}

/// O motivo escreve o nome como `${name}`: um blob sai como os bytes separados por vírgula.
#[test]
fn motivo_do_bloqueio_com_nome_em_blob_e_o_do_ts() {
    for (sql, blocked_id, reason) in [
        (
            "UPDATE accounts SET name = X'4142', archived = 1 WHERE id = 1",
            1,
            "A conta 65,66 está arquivada.",
        ),
        (
            "UPDATE cards SET name = X'4142', archived = 1 WHERE id = 1",
            2,
            "O cartão 65,66 está arquivado.",
        ),
    ] {
        let e = env();
        e.create(&e.internet, "2026-12-10");
        e.create(&on_card(&e), "2026-12-10");
        tamper(&e, sql);
        let s = run_generation(&e.db, "2027-03-10");
        assert_eq!((s.created, s.failed.len()), (3, 0), "{sql}");
        assert_eq!(s.blocked, [(blocked_id, Some(reason.to_string()))]);
        let v = e.view(blocked_id, "2027-03-10");
        assert_eq!(
            (v.state, v.paused_reason.as_deref()),
            (RecurrenceState::Pausada, Some(reason))
        );
    }
}

/// "Repetir todo mês" sem descrição e com a categoria de nome em blob: o TS lança (`.trim` de um `Uint8Array`);
/// com descrição, o nome nem é lido.
#[test]
fn repetir_com_categoria_de_nome_em_blob_so_falha_sem_descricao() {
    let e = env();
    let tx = |description: &str| {
        create_transaction(
            &e.db,
            &TransactionInput {
                person_id: None,
                kind: TxKind::Despesa,
                status: TxStatus::Pago,
                date: "2026-12-10".into(),
                amount_cents: 1_500,
                account_id: Some(e.conta),
                card_id: None,
                dest_account_id: None,
                category_id: Some(e.mercado),
                description: description.into(),
                notes: String::new(),
                tags: vec![],
                invoice_month: None,
                installments: None,
            },
        )
        .unwrap()
    };
    let (empty, named) = (tx("  "), tx("Feira"));
    tamper(
        &e,
        "UPDATE categories SET name = X'4142' WHERE name = 'Mercado'",
    );
    assert!(matches!(
        from_transaction(&e.db, empty.id, true, "2026-12-10"),
        Err(AppError::Internal(_))
    ));
    assert_eq!(e.count(), 0);
    assert_eq!(
        from_transaction(&e.db, named.id, true, "2026-12-10")
            .unwrap()
            .description,
        "Feira"
    );
}

/// Colunas de `recurrences` sem CHECK: a geração faz o que o TS faz; UTF-8 inválido lê como U+FFFD; um valor que o
/// tipo não guarda numa linha não impede os mutadores de outra; a lista com essa linha falha fechada.
#[test]
fn colunas_sem_check_da_recorrencia_na_geracao_na_lista_e_nos_mutadores() {
    let rows = |e: &Env| -> Vec<(i64, String, String)> {
        let mut st = e
            .db
            .conn()
            .prepare("SELECT recurrence_id, date, CAST(description AS BLOB) FROM transactions ORDER BY recurrence_id, date")
            .unwrap();
        st.query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                String::from_utf8_lossy(&r.get::<_, Vec<u8>>(2)?).into_owned(),
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    };
    for (sql, created, failed, listed) in [
        (
            "UPDATE recurrences SET description = X'4142' WHERE id = 2",
            4,
            vec![],
            false,
        ),
        (
            "UPDATE recurrences SET description = CAST(X'41FF42' AS TEXT) WHERE id = 1",
            4,
            vec![],
            true,
        ),
        (
            "UPDATE recurrences SET account_id = 'abc' WHERE id = 2",
            2,
            vec![(2, "FOREIGN KEY constraint failed".to_string())],
            false,
        ),
        (
            "UPDATE recurrences SET notes = X'00' WHERE id = 2",
            4,
            vec![],
            false,
        ),
    ] {
        let e = env();
        let a = e.create(&e.internet, "2026-12-10");
        e.create(&e.rec(|i| i.description = "Celular".into()), "2026-12-10");
        tamper(&e, sql);
        let s = run_generation(&e.db, "2027-02-10");
        assert_eq!(
            (s.created, s.failed.clone(), s.blocked.len()),
            (created, failed, 0),
            "{sql}"
        );
        if sql.contains("41FF42") {
            let r = rows(&e);
            assert_eq!(
                r[1],
                (1, "2027-01-05".to_string(), "A\u{FFFD}B".to_string())
            );
        }
        match list_recurrences(&e.db, "2027-02-10") {
            Ok(v) if listed => assert_eq!(v[0].recurrence.description, "A\u{FFFD}B"),
            Err(AppError::Internal(_)) if !listed => {}
            other => panic!("{sql}: {other:?}"),
        }
        // Mutadores na outra recorrência (ou na própria, quando o valor é só texto inválido) funcionam.
        let paused = set_paused(&e.db, a.id, true, "2027-02-10").unwrap();
        assert_eq!(
            paused.description,
            if listed { "A\u{FFFD}B" } else { "Internet" }
        );
        let end = end_recurrence(&e.db, a.id, Some("2027-03-31"), "2027-02-10").unwrap();
        assert_eq!(end.end_date.as_deref(), Some("2027-03-31"));
        assert_eq!(
            remove_recurrence(&e.db, a.id, false)
                .unwrap()
                .unlinked
                .len(),
            3,
            "{sql}"
        );
    }
}

#[test]
fn encerrada_hoje_ainda_esta_ativa_na_lista() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    end_recurrence(&e.db, r.id, Some("2027-01-10"), "2027-01-10").unwrap();
    let v = e.view(r.id, "2027-01-10");
    assert_eq!(
        (v.state, v.next_date, v.recurrence.end_date.as_deref()),
        (RecurrenceState::Ativa, None, Some("2027-01-10"))
    );
}

#[test]
fn retomar_com_o_cursor_no_futuro_mantem_o_cursor() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    set_paused(&e.db, r.id, true, "2026-12-10").unwrap();
    e.db.run(
        "UPDATE recurrences SET generated_through = '2027-06-30' WHERE id = ?",
        [r.id],
    )
    .unwrap();
    let back = set_paused(&e.db, r.id, false, "2027-02-05").unwrap();
    assert_eq!(
        (back.paused, back.generated_through.as_deref()),
        (false, Some("2027-06-30"))
    );
    assert_eq!(e.rows_of(r.id).len(), 1);
}

#[test]
fn reparar_nao_apaga_as_cobrancas_feitas_depois_de_hoje() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    generate_due(&e.db, "2027-03-10");
    let back = repair_recurrence(&e.db, r.id, "2027-01-20").unwrap();
    assert_eq!(back.generated_through.as_deref(), Some("2027-01-20"));
    assert_eq!(
        e.dates_of(r.id),
        ["2026-12-05", "2027-01-05", "2027-02-05", "2027-03-05"]
    );
    assert_eq!(generate_due(&e.db, "2027-03-10"), 0);
}

#[test]
fn desfazer_religa_sem_carimbar_a_linha() {
    let (e, stamp) = clocked();
    stamp.set("2026-12-10 08:00:00");
    let r = e.create(&e.internet, "2026-12-10");
    let removal = remove_recurrence(&e.db, r.id, false).unwrap();
    stamp.set("2030-01-01 00:00:00");
    restore_recurrence(&e.db, &removal).unwrap();
    let (updated, link): (String, i64) =
        e.db.conn()
            .query_row(
                "SELECT updated_at, recurrence_id FROM transactions",
                [],
                |x| Ok((x.get(0)?, x.get(1)?)),
            )
            .unwrap();
    assert_eq!((updated.as_str(), link), ("2026-12-10 08:00:00", r.id));
    assert_eq!(
        one::<String>(&e.db, "SELECT created_at FROM recurrences"),
        "2030-01-01 00:00:00"
    );
}

#[test]
fn no_cartao_a_cobranca_do_dia_do_fechamento_vai_para_a_fatura_seguinte() {
    let e = env();
    let mut months = Vec::new();
    for start in ["2027-01-09", "2027-01-10", "2027-01-11"] {
        let r = e.create(
            &RecurrenceInput {
                start_date: start.into(),
                ..on_card(&e)
            },
            start,
        );
        months.push(r.id);
    }
    generate_due(&e.db, "2027-03-11");
    let month_of = |id: i64| -> Vec<(String, String)> {
        let inv = list_invoices(&e.db, e.cartao.id).unwrap();
        e.rows_of(id)
            .into_iter()
            .map(|t| {
                (
                    t.date,
                    inv.iter()
                        .find(|i| Some(i.id) == t.invoice_id)
                        .unwrap()
                        .close_month
                        .clone(),
                )
            })
            .collect()
    };
    let pairs = |v: &[(&str, &str)]| {
        v.iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        month_of(months[0]),
        pairs(&[
            ("2027-01-09", "2027-01"),
            ("2027-02-09", "2027-02"),
            ("2027-03-09", "2027-03")
        ])
    );
    assert_eq!(
        month_of(months[1]),
        pairs(&[
            ("2027-01-10", "2027-02"),
            ("2027-02-10", "2027-03"),
            ("2027-03-10", "2027-04")
        ])
    );
    assert_eq!(
        month_of(months[2]),
        pairs(&[
            ("2027-01-11", "2027-02"),
            ("2027-02-11", "2027-03"),
            ("2027-03-11", "2027-04")
        ])
    );
}

#[test]
fn desfazer_a_exclusao_de_uma_pausada_volta_pausada() {
    let e = env();
    let r = e.create(&e.internet, "2026-12-10");
    set_paused(&e.db, r.id, true, "2026-12-10").unwrap();
    let removal = remove_recurrence(&e.db, r.id, false).unwrap();
    let back = restore_recurrence(&e.db, &removal).unwrap();
    assert!(back.paused);
    assert_eq!(e.view(r.id, "2026-12-10").state, RecurrenceState::Pausada);
    assert_eq!(generate_due(&e.db, "2027-02-10"), 0);
}

#[test]
fn reativar_encerrada_hoje_nao_refaz_a_cobranca_de_hoje() {
    let e = env();
    let r = e.create(&e.internet, "2027-01-05");
    end_recurrence(&e.db, r.id, Some("2027-01-05"), "2027-01-05").unwrap();
    let jan = e
        .rows_of(r.id)
        .into_iter()
        .find(|t| t.date == "2027-01-05")
        .unwrap();
    crate::repo::transactions::remove_transaction(&e.db, jan.id).unwrap();
    let back = end_recurrence(&e.db, r.id, None, "2027-01-05").unwrap();
    assert_eq!(
        (back.end_date, back.generated_through.as_deref()),
        (None, Some("2027-01-05"))
    );
    assert_eq!(e.dates_of(r.id), ["2026-12-05"]);
}

/// O que ainda falha fechado na leitura das referências (uma coluna presa por CHECK, gravada fora dela: aqui o dia
/// de fechamento em texto) nunca para a geração calada: cada recorrência devida fica em `failed`, com o motivo. O
/// TS seguiria (com uma fatura sem sentido para a do cartão); ver o relatório.
#[test]
fn referencia_que_ainda_falha_na_leitura_vai_para_failed() {
    let e = env();
    let a = e.create(&e.internet, "2026-12-10");
    let b = e.create(&on_card(&e), "2026-12-10");
    tamper(&e, "UPDATE cards SET closing_day = 'x' WHERE id = 1");
    let s = run_generation(&e.db, "2027-03-10");
    assert_eq!(s.created, 0);
    assert_eq!(
        s.failed.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
        [a.id, b.id]
    );
    assert!(
        s.failed.iter().all(|(_, m)| !m.is_empty()),
        "{:?}",
        s.failed
    );
    assert_eq!(e.cursor_of(a.id).as_deref(), Some("2026-12-10"));
}

// ---- Dia útil (migração 3) ----------------------------------------------------------------------------------

mod dia_util {
    use crate::clock::FixedClock;
    use crate::db::connection::Db;
    use crate::ipc::handlers::call_data;
    use crate::repo::test_db::mem;
    use serde_json::{json, Value};

    fn call(db: &Db, now: &str, channel: &str, args: Value) -> Value {
        let clock = FixedClock::at(now).unwrap();
        match call_data(Some(db), &clock, channel, args.as_array().unwrap()) {
            Ok(v) => v,
            Err(e) => json!({ "rejected": e }),
        }
    }

    fn salary(start: &str, rule: Value) -> Value {
        json!({ "kind": "receita", "accountId": 1, "cardId": null, "destAccountId": null, "categoryId": 25,
            "description": "Salário", "unit": "mes", "every": 1, "startDate": start, "endDate": null,
            "auto": true, "amountCents": 500_000, "businessDay": rule })
    }

    fn setup() -> Db {
        let db = mem();
        let v = call(
            &db,
            "2026-01-02T09:00:00",
            "grao:accounts.create",
            json!([{ "name": "Conta", "type": "corrente", "initialBalanceCents": 0 }]),
        );
        assert_eq!(v["ok"], true, "{v}");
        db
    }

    fn dates(db: &Db, now: &str) -> Vec<String> {
        let page = call(
            db,
            now,
            "grao:transactions.list",
            json!([{ "kind": "receita" }]),
        );
        let mut out: Vec<String> = page["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["date"].as_str().unwrap().to_string())
            .collect();
        out.sort();
        out
    }

    #[test]
    fn no_quinto_dia_util_cobra_na_data_certa() {
        let db = setup();
        // Começando em 20/01, o 5º dia útil de janeiro (08/01) já passou: a primeira é a de fevereiro.
        let r = call(
            &db,
            "2026-01-02T09:00:00",
            "grao:recurrences.create",
            json!([salary("2026-01-20", json!(5))]),
        );
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(r["value"]["startDate"], "2026-02-06");
        assert_eq!(r["value"]["businessDay"], 5);
        assert_eq!(r["value"]["amounts"][0]["fromDate"], "2026-02-06");
        // Antes do dia, nada; no dia, a cobrança; em março, no 6.
        assert!(dates(&db, "2026-02-05T09:00:00").is_empty());
        assert_eq!(dates(&db, "2026-02-06T09:00:00"), ["2026-02-06"]);
        assert_eq!(
            dates(&db, "2026-03-10T09:00:00"),
            ["2026-02-06", "2026-03-06"]
        );
        let list = call(
            &db,
            "2026-03-10T09:00:00",
            "grao:recurrences.list",
            json!([]),
        );
        assert_eq!(list[0]["nextDate"], "2026-04-08"); // abril: 1 (qua), 2, 6, 7, 8 (a Sexta-feira Santa é 03/04)
                                                       // O calendário prevê no dia útil.
        let cal = call(
            &db,
            "2026-03-10T09:00:00",
            "grao:calendar.get",
            json!(["2026-04-01", "2026-04-30"]),
        );
        let planned: Vec<&str> = cal
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["type"] == "previsto")
            .map(|i| i["date"].as_str().unwrap())
            .collect();
        assert_eq!(planned, ["2026-04-08"]);
    }

    #[test]
    fn ultimo_dia_util_e_as_recusas() {
        let db = setup();
        let r = call(
            &db,
            "2026-01-02T09:00:00",
            "grao:recurrences.create",
            json!([salary("2026-01-02", json!(-1))]),
        );
        assert_eq!(r["value"]["startDate"], "2026-01-30");
        assert_eq!(
            dates(&db, "2026-03-31T09:00:00"),
            ["2026-01-30", "2026-02-27", "2026-03-31"]
        );
        for (unit, rule) in [("semana", json!(1)), ("mes", json!(0)), ("mes", json!(21))] {
            let mut input = salary("2026-01-02", rule);
            input["unit"] = json!(unit);
            let v = call(
                &db,
                "2026-01-02T09:00:00",
                "grao:recurrences.create",
                json!([input]),
            );
            assert_eq!(v["codes"], json!(["dia-util"]), "{unit}: {v}");
            assert!(v["error"]
                .as_str()
                .unwrap()
                .contains("o dia útil só vale em conta fixa mensal"));
        }
        let v = call(
            &db,
            "2026-01-02T09:00:00",
            "grao:recurrences.create",
            json!([salary("2026-01-02", json!("5"))]),
        );
        assert_eq!(v["error"], "Dados inválidos: dia útil.");
    }

    #[test]
    fn editar_mudar_o_dia_excluir_e_desfazer_mantem_a_regra() {
        let db = setup();
        let now = "2026-01-02T09:00:00";
        let r = call(
            &db,
            now,
            "grao:recurrences.create",
            json!([salary("2026-02-01", json!(5))]),
        )["value"]
            .clone();
        let id = r["id"].clone();
        // Editar sem `businessDay` mantém; `null` tira.
        let mut patch = salary("2026-02-06", Value::Null);
        patch.as_object_mut().unwrap().remove("amountCents");
        patch.as_object_mut().unwrap().remove("businessDay");
        let v = call(
            &db,
            now,
            "grao:recurrences.update",
            json!([id, patch.clone()]),
        );
        assert_eq!(v["value"]["businessDay"], 5, "{v}");
        patch["businessDay"] = json!(-1);
        let v = call(
            &db,
            now,
            "grao:recurrences.update",
            json!([id, patch.clone()]),
        );
        assert_eq!(v["value"]["businessDay"], -1, "{v}");
        // Deixar de ser mensal sem pedir: a regra sai.
        patch.as_object_mut().unwrap().remove("businessDay");
        patch["unit"] = json!("semana");
        let v = call(&db, now, "grao:recurrences.update", json!([id, patch]));
        assert!(v["value"].get("businessDay").is_none(), "{v}");
        // Outra com regra: mudar o dia leva a regra junto; excluir e desfazer, idem.
        let r = call(
            &db,
            now,
            "grao:recurrences.create",
            json!([salary("2026-01-02", json!(5))]),
        )["value"]
            .clone();
        let moved = call(
            &db,
            "2026-01-10T09:00:00",
            "grao:recurrences.move",
            json!([r["id"], { "lastDate": "2026-01-31", "input": {
                "kind": "receita", "accountId": 1, "cardId": null, "destAccountId": null, "categoryId": 25,
                "description": "Salário", "unit": "mes", "every": 1, "startDate": "2026-02-01",
                "auto": true, "amountCents": 500_000 }, "steps": [] }]),
        );
        assert_eq!(moved["value"]["businessDay"], 5, "{moved}");
        assert_eq!(moved["value"]["startDate"], "2026-02-06");
        let removal = call(
            &db,
            "2026-01-10T09:00:00",
            "grao:recurrences.remove",
            json!([moved["value"]["id"], false]),
        );
        assert_eq!(removal["value"]["recurrence"]["businessDay"], 5);
        let back = call(
            &db,
            "2026-01-10T09:00:00",
            "grao:recurrences.restore",
            json!([removal["value"]]),
        );
        assert_eq!(back["value"]["businessDay"], 5, "{back}");
    }
}

/// "Apagar tudo": as linhas pagas saem também e o saldo volta ao de antes da conta fixa; desfazer devolve tudo.
#[test]
fn excluir_apagando_os_pagos_devolve_o_saldo() {
    use crate::core::balances::account_balance;
    use crate::repo::accounts::list_accounts;
    let e = env();
    let saldo = |db: &Db| {
        let a = list_accounts(db)
            .unwrap()
            .into_iter()
            .find(|a| a.id == e.conta)
            .unwrap();
        account_balance(&a, &all_transactions(db).unwrap(), "2027-02-10")
    };
    let antes = saldo(&e.db);
    // Automática desde outubro: três cobranças pagas até 10/12.
    let r = e.create(&e.rec(|i| i.start_date = "2026-10-05".into()), "2026-12-10");
    let rows = e.rows_of(r.id);
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|t| t.status == TxStatus::Pago));
    assert_eq!(saldo(&e.db), antes - 3 * 9_990);
    // Excluir mantendo: o saldo continua descontado.
    let kept = remove_recurrence_rows(&e.db, r.id, true, false).unwrap();
    assert!(kept.removed.is_empty());
    assert_eq!(saldo(&e.db), antes - 3 * 9_990);
    restore_recurrence(&e.db, &kept).unwrap();
    assert_eq!(e.rows_of(r.id).len(), 3);
    // Apagando tudo: nenhuma linha fica e o saldo volta.
    let removal = remove_recurrence_rows(&e.db, r.id, true, true).unwrap();
    assert_eq!(removal.removed.len(), 3);
    assert!(removal.unlinked.is_empty());
    assert_eq!(saldo(&e.db), antes);
    assert!(all_transactions(&e.db)
        .unwrap()
        .iter()
        .all(|t| t.description != "Internet"));
    // Desfazer devolve as três, ligadas de novo.
    restore_recurrence(&e.db, &removal).unwrap();
    assert_eq!(e.rows_of(r.id).len(), 3);
    assert_eq!(saldo(&e.db), antes - 3 * 9_990);
}

#[test]
fn verificar_dados_acha_e_apaga_as_sobras_de_conta_fixa_excluida() {
    use crate::core::balances::account_balance;
    use crate::repo::accounts::list_accounts;
    use crate::repo::maintenance::{apply, check, Fix, LEFTOVERS};
    use crate::repo::transactions::restore_leftovers;
    let e = env();
    let saldo = |db: &Db| {
        let a = list_accounts(db)
            .unwrap()
            .into_iter()
            .find(|a| a.id == e.conta)
            .unwrap();
        account_balance(&a, &all_transactions(db).unwrap(), "2027-02-10")
    };
    let antes = saldo(&e.db);
    assert!(check(&e.db, "2026-12-10").unwrap().is_empty());
    // Como na 0.6: excluída mantendo as pagas, as três cobranças ficam e o saldo continua descontado.
    let r = e.create(&e.rec(|i| i.start_date = "2026-10-05".into()), "2026-12-10");
    remove_recurrence_rows(&e.db, r.id, true, false).unwrap();
    assert_eq!(saldo(&e.db), antes - 3 * 9_990);
    let found = check(&e.db, "2026-12-10").unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].key, LEFTOVERS);
    assert_eq!(found[0].items.len(), 3);
    assert!(found[0]
        .items
        .iter()
        .all(|i| i.label == "Internet" && i.amount_cents == 9_990));
    // Corrige duas: o saldo devolve as duas; a terceira continua na lista.
    let ids: Vec<i64> = found[0].items.iter().take(2).map(|i| i.id).collect();
    let fix = |ids: Vec<i64>| Fix {
        key: LEFTOVERS.into(),
        ids,
    };
    let out = apply(&e.db, &[fix(ids.clone())], "2026-12-10").unwrap();
    assert_eq!(out.fixed[0].count, 2);
    assert_eq!(out.removed.len(), 2);
    assert_eq!(saldo(&e.db), antes - 9_990);
    assert_eq!(check(&e.db, "2026-12-10").unwrap()[0].items.len(), 1);
    // Aplicar de novo as mesmas não apaga nada.
    assert_eq!(
        apply(&e.db, &[fix(ids)], "2026-12-10").unwrap().fixed[0].count,
        0
    );
    // Desfazer: voltam e continuam marcadas como sobra.
    restore_leftovers(&e.db, &out.removed).unwrap();
    assert_eq!(saldo(&e.db), antes - 3 * 9_990);
    assert_eq!(check(&e.db, "2026-12-10").unwrap()[0].items.len(), 3);
    // Lançamento comum nunca aparece nem é apagado por aqui.
    let n = all_transactions(&e.db).unwrap().len();
    let ids: Vec<i64> = all_transactions(&e.db)
        .unwrap()
        .iter()
        .map(|t| t.id)
        .collect();
    apply(&e.db, &[fix(ids)], "2026-12-10").unwrap();
    assert_eq!(all_transactions(&e.db).unwrap().len(), n - 3);
}

#[test]
fn verificar_dados_faz_voltar_a_cobrar_a_conta_fixa_parada_pelo_relogio() {
    use crate::repo::maintenance::{apply, check, Fix, STUCK};
    let e = env();
    let r = e.create(&e.rec(|i| i.start_date = "2026-10-05".into()), "2026-12-10");
    assert!(check(&e.db, "2026-12-10").unwrap().is_empty());
    // O relógio voltou: a conta fixa pede atenção.
    let found = check(&e.db, "2026-11-01").unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].key, STUCK);
    assert_eq!(found[0].items[0].id, r.id);
    let out = apply(
        &e.db,
        &[Fix {
            key: STUCK.into(),
            ids: vec![r.id],
        }],
        "2026-11-01",
    )
    .unwrap();
    assert_eq!(out.fixed[0].count, 1);
    assert!(out.removed.is_empty());
    assert!(check(&e.db, "2026-11-01").unwrap().is_empty());
}
