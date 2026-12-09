use super::*;

#[test]
fn anos_de_0_a_99_sao_1900_mais_ano() {
    assert!(!is_iso_date("0000-02-29"));
    assert!(is_iso_date("0004-02-29"));
    assert_eq!(add_days("0050-01-01", 1), "1950-01-02");
    assert_eq!(days_in_month(0, 2), 28);
    assert_eq!(days_in_month(2000, 2), 29);
    assert_eq!(days_in_month(2100, 2), 28);
}

#[test]
fn meses_e_dias() {
    assert_eq!(add_months("2026-01-31", 1), "2026-02-28");
    assert_eq!(add_months("2028-02-29", 12), "2029-02-28");
    assert_eq!(add_months("0001-01-31", -40), "00-3-09-30");
    assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
    assert_eq!(add_days("2028-03-01", -1), "2028-02-29");
}

#[test]
fn semana_de_domingo_a_sabado() {
    // 2026-12-08 é terça.
    assert_eq!(
        period_range(PeriodKind::Semana, "2026-12-08"),
        ("2026-12-06".into(), "2026-12-12".into())
    );
    assert_eq!(
        period_range(PeriodKind::Mes, "2028-02-10"),
        ("2028-02-01".into(), "2028-02-29".into())
    );
}

#[test]
fn texto_que_nao_e_data_vira_nan_como_no_js() {
    assert_eq!(add_days("lixo", 1), "0NaN-NaN-NaN");
    assert_eq!(add_months("lixo", 1), "0NaN-NaN-NaN");
    assert_eq!(add_days("2026-02-30", 0), "2026-03-02");
    assert_eq!(day_number("1970-01-02"), 1);
    assert_eq!(day_number("1969-12-31"), -1);
}

#[test]
fn ano_de_cinco_digitos_como_no_js() {
    // Valores tirados do TS: os pedaços são '1000', '-0' e '-0'.
    let s = "10000-01-01";
    assert!(!is_iso_date(s) && !is_tx_date(s));
    assert_eq!(add_days(s, 1), "0999-12-01");
    assert_eq!(add_months(s, 1), "1000-01-00");
    assert_eq!(
        period_range(PeriodKind::Semana, s),
        ("0999-11-24".into(), "0999-11-30".into())
    );
    assert_eq!(
        period_range(PeriodKind::Mes, s),
        ("1000-00-01".into(), "1000-00-31".into())
    );
    assert_eq!(month_key(s), "10000-0");
}

#[test]
fn anos_muito_negativos_com_a_truncagem_do_v8() {
    // Esperado tirado do Node.
    assert_eq!(add_days("-9e5-01-01", 330_000_000), "3509-04-26");
    assert_eq!(add_days("-5e5-01-01", 183_000_000), "1036-12-26");
    assert_eq!(
        date_utc(-1_000_000.0, 0.0, 400_000_000.0),
        2_940_880_780_800_000.0
    );
}

#[test]
fn chave_do_mes() {
    assert_eq!(month_key("2026-12-08"), "2026-12");
    assert_eq!(month_key("2026"), "2026");
    assert_eq!(month_key("😀😀😀😀"), "😀😀😀");
}
