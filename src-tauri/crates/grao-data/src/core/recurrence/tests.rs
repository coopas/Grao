use super::*;

fn monthly(start: &str) -> Schedule {
    Schedule {
        unit: RecurrenceUnit::Mes,
        every: 1,
        start_date: start.into(),
        end_date: None,
        business_day: None,
    }
}

fn on_business_day(start: &str, n: i64) -> Schedule {
    Schedule {
        business_day: Some(n),
        ..monthly(start)
    }
}

// Os mesmos vetores de `tests/regras/core/recurrence.test.ts` ("dia útil").
#[test]
fn no_quinto_dia_util_e_no_ultimo() {
    assert_eq!(
        occurrences(
            &on_business_day("2026-01-08", 5),
            "2026-01-01",
            "2026-03-31"
        ),
        ["2026-01-08", "2026-02-06", "2026-03-06"]
    );
    assert_eq!(
        occurrences(
            &on_business_day("2026-10-30", -1),
            "2026-10-01",
            "2026-12-31"
        ),
        ["2026-10-30", "2026-11-30", "2026-12-30"]
    );
    // Começo no meio do mês: a do mês do início, se cair antes, não conta.
    assert_eq!(
        occurrences(
            &on_business_day("2026-01-20", 5),
            "2026-01-01",
            "2026-02-28"
        ),
        ["2026-02-06"]
    );
    assert_eq!(
        next_occurrence(&on_business_day("2026-01-20", 5), "2026-01-01"),
        Some("2026-02-06".to_string())
    );
    assert_eq!(
        next_occurrence(&on_business_day("2026-01-08", 5), "2026-01-08"),
        Some("2026-02-06".to_string())
    );
    // A geração cobra na data do dia útil.
    let p = due_for_generation(
        &on_business_day("2026-01-08", 5),
        Some("2026-01-31"),
        false,
        false,
        "2026-02-06",
    );
    assert_eq!(p.create, ["2026-02-06"]);
    let p = due_for_generation(
        &on_business_day("2026-01-08", 5),
        Some("2026-01-31"),
        false,
        false,
        "2026-02-05",
    );
    assert!(p.create.is_empty());
    // A regra só vale no mensal; fora da faixa, ignorada.
    let weekly = Schedule {
        unit: RecurrenceUnit::Semana,
        ..on_business_day("2026-01-08", 5)
    };
    assert_eq!(
        occurrences(&weekly, "2026-01-08", "2026-01-15"),
        ["2026-01-08", "2026-01-15"]
    );
    assert_eq!(
        occurrences(
            &on_business_day("2026-01-31", 99),
            "2026-01-01",
            "2026-02-28"
        ),
        ["2026-01-31", "2026-02-28"]
    );
}

#[test]
fn dia_31_volta_para_31() {
    assert_eq!(
        occurrences(&monthly("2026-01-31"), "2026-01-01", "2026-04-30"),
        ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]
    );
}

#[test]
fn pausada_anda_o_cursor_e_relogio_voltado_nao_volta() {
    let s = monthly("2026-01-10");
    let p = due_for_generation(&s, Some("2026-02-10"), true, false, "2026-05-01");
    assert_eq!((p.create.len(), p.through.as_str()), (0, "2026-05-01"));
    let p = due_for_generation(&s, Some("2026-05-10"), false, false, "2026-05-01");
    assert_eq!((p.create.len(), p.through.as_str()), (0, "2026-05-10"));
}

#[test]
fn valor_em_empate_vale_o_ultimo_da_lista() {
    let step = |d: &str, c| AmountStep {
        from_date: d.into(),
        amount_cents: c,
    };
    let list = [
        step("2026-03-01", 300),
        step("2026-01-01", 100),
        step("2026-03-01", 350),
    ];
    assert_eq!(amount_on(&list, "2026-03-01"), 350);
    assert_eq!(amount_on(&list, "2025-12-31"), 100);
    assert_eq!(amount_on(&[], "2026-03-01"), 0);
}
