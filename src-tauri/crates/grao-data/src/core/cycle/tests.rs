use super::*;

#[test]
fn dia_preso_ao_fim_do_mes() {
    assert_eq!(day_in_month("2026-02", 31), "2026-02-28");
    assert_eq!(day_in_month("2028-02", 30), "2028-02-29");
    assert_eq!(day_in_month("2026-04", 31), "2026-04-30");
    assert_eq!(day_in_month("2026-12", 5), "2026-12-05");
}

#[test]
fn vencimento_estritamente_depois_do_fechamento() {
    let d = CardDays {
        closing_day: 10,
        due_day: 10,
    };
    assert_eq!(due_date("2026-12", &d), "2027-01-10");
    let d = CardDays {
        closing_day: 31,
        due_day: 30,
    };
    // Fevereiro: fecha 28, vence 28 → não é depois; vai para março.
    assert_eq!(due_date("2026-02", &d), "2026-03-30");
}

#[test]
fn compra_no_dia_do_fechamento_vai_para_a_seguinte() {
    assert_eq!(invoice_month_by_rule("2026-12-09", 10), "2026-12");
    assert_eq!(invoice_month_by_rule("2026-12-10", 10), "2027-01");
}
