use super::*;

// Os mesmos vetores de `tests/regras/core/businessDays.test.ts`.

#[test]
fn pascoa_por_meeus_butcher() {
    for (year, want) in [
        (2000, "2000-04-23"),
        (2019, "2019-04-21"),
        (2024, "2024-03-31"),
        (2025, "2025-04-20"),
        (2026, "2026-04-05"),
        (2027, "2027-03-28"),
        (2038, "2038-04-25"),
    ] {
        assert_eq!(easter(year), want, "{year}");
    }
}

#[test]
fn feriados_bancarios_de_2026() {
    assert_eq!(
        bank_holidays(2026),
        [
            "2026-01-01",
            "2026-02-16",
            "2026-02-17",
            "2026-04-03",
            "2026-04-21",
            "2026-05-01",
            "2026-06-04",
            "2026-09-07",
            "2026-10-12",
            "2026-11-02",
            "2026-11-15",
            "2026-11-20",
            "2026-12-25",
            "2026-12-31"
        ]
    );
    // 20 de novembro só a partir de 2024.
    assert!(!bank_holidays(2023).contains(&"2023-11-20".to_string()));
    assert!(bank_holidays(2024).contains(&"2024-11-20".to_string()));
}

#[test]
fn dias_uteis() {
    for (date, want) in [
        ("2026-01-01", false), // feriado
        ("2026-01-02", true),  // sexta
        ("2026-01-03", false), // sábado
        ("2026-01-04", false), // domingo
        ("2026-02-17", false), // terça de Carnaval
        ("2026-02-18", true),  // quarta de cinzas
        ("2026-04-03", false), // Sexta-feira Santa
        ("2026-06-04", false), // Corpus Christi
        ("2026-12-31", false), // sem expediente bancário
        ("2023-11-20", true),  // antes de 2024
    ] {
        assert_eq!(is_business_day(date), want, "{date}");
    }
}

#[test]
fn n_esimo_e_ultimo_dia_util() {
    for (month, n, want) in [
        ("2026-01", 5, "2026-01-08"),
        ("2026-02", 5, "2026-02-06"),
        ("2026-02", 12, "2026-02-19"),
        ("2026-02", 20, "2026-02-27"), // fevereiro com Carnaval tem 18: vale o último
        ("2026-03", 5, "2026-03-06"),
        ("2026-05", -1, "2026-05-29"),
        ("2026-10", -1, "2026-10-30"),
        ("2026-11", 1, "2026-11-03"),
        ("2026-11", -1, "2026-11-30"),
        ("2026-12", -1, "2026-12-30"),
    ] {
        assert_eq!(business_day_of(month, n), want, "{month} {n}");
    }
    assert!(valid_rule(-1) && valid_rule(1) && valid_rule(20));
    assert!(!valid_rule(0) && !valid_rule(21) && !valid_rule(-2));
}
