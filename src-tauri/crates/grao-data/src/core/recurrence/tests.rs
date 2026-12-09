use super::*;

fn monthly(start: &str) -> Schedule {
    Schedule {
        unit: RecurrenceUnit::Mes,
        every: 1,
        start_date: start.into(),
        end_date: None,
    }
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
