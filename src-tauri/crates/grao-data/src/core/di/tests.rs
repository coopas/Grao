use super::*;

fn rates(list: &[(&str, &str)]) -> BTreeMap<String, i64> {
    list.iter()
        .map(|(d, v)| (d.to_string(), parse_annual(v).unwrap()))
        .collect()
}

fn terms(bp: i64) -> Vec<(String, i64)> {
    vec![("2025-01-01".to_string(), bp)]
}

/// T04: os três contratos do capítulo 5 (12,15%, 12,15% e 12,25%).
#[test]
fn vetor_de_referencia_da_especificacao() {
    let annual = rates(&[
        ("2025-01-06", "12.15"),
        ("2025-01-07", "12.15"),
        ("2025-01-08", "12.25"),
    ]);
    let s = Series::new(&annual, "2025-01-06", "2025-01-09");
    for (bp, factor, cents) in [
        (10_000, 100_136_955, 1_001_370),
        (11_000, 100_150_658, 1_001_507),
        (12_000, 100_164_362, 1_001_644),
    ] {
        let a = accrue(&s, &terms(bp), "2025-01-06", "2025-01-09");
        assert_eq!(a.factor_e8(), factor, "{bp}");
        assert_eq!(grow(1_000_000, a.factor_e8()), cents, "{bp}");
        assert!(!a.partial);
        assert_eq!(a.last_rate.as_deref(), Some("2025-01-08"));
    }
    // Um dia só e nenhum dia.
    let one = accrue(&s, &terms(10_000), "2025-01-06", "2025-01-07");
    assert_eq!(
        one.factor_e8(),
        FACTOR_ONE + i128::from(daily_e8(12_150_000))
    );
    let none = accrue(&s, &terms(10_000), "2025-01-06", "2025-01-06");
    assert_eq!((none.factor_e8(), none.last_rate), (FACTOR_ONE, None));
}

#[test]
fn taxa_zero_nao_rende_e_nao_e_lacuna() {
    let s = Series::new(&rates(&[("2025-01-06", "0")]), "2025-01-06", "2025-01-07");
    let a = accrue(&s, &terms(12_000), "2025-01-06", "2025-01-07");
    assert_eq!((a.factor_e8(), a.partial), (FACTOR_ONE, false));
}

/// A diária é a raiz 252 arredondada na 8ª casa: o valor do meio e os vizinhos são conferidos com inteiros exatos.
#[test]
fn taxa_diaria_arredondada_sem_erro() {
    // Referências calculadas à parte, com 60 casas decimais.
    for (annual, want) in [
        ("12.15", 45_513),
        ("12.25", 45_867),
        ("13.65", 50_788),
        ("14.90", 55_131),
        ("0.01", 40),
    ] {
        assert_eq!(daily_e8(parse_annual(annual).unwrap()), want, "{annual}");
    }
    let mut last = 0;
    for a in (0..60_000_000).step_by(500_000) {
        let d = daily_e8(a);
        assert!(d >= last, "a diária cresce com a anual");
        last = d;
    }
}

#[test]
fn le_so_a_taxa_em_texto_decimal() {
    assert_eq!(parse_annual("12.15"), Some(12_150_000));
    assert_eq!(parse_annual("0"), Some(0));
    assert_eq!(parse_annual("13.650000"), Some(13_650_000));
    for bad in [
        "",
        "12,15",
        "-1",
        "+1",
        "1e2",
        "NaN",
        "12.",
        ".5",
        "1000.01",
        "12.1234567",
        "<html>",
    ] {
        assert_eq!(parse_annual(bad), None, "{bad}");
    }
}

/// O calendário do DI, conferido com as datas publicadas na série 4389 do Banco Central.
#[test]
fn calendario_do_di() {
    for yes in [
        "2025-12-24",
        "2025-12-26",
        "2025-12-31",
        "2026-12-21",
        "2025-11-21",
    ] {
        assert!(is_di_day(yes), "{yes}");
    }
    for no in [
        "2025-12-25",
        "2026-01-01",
        "2025-11-20",
        "2026-12-20",
        "2027-02-08",
        "2022-12-31",
    ] {
        assert!(!is_di_day(no), "{no}");
    }
    assert_eq!(di_day_on_or_after("2026-12-25"), "2026-12-28");
    assert_eq!(di_day_before("2026-12-28"), "2026-12-24");
    assert_eq!(add_di_days("2026-12-24", 1), "2026-12-28");
    assert_eq!(add_di_days("2026-12-26", 0), "2026-12-26");
}

/// T05: a taxa de sexta conta uma vez, quando o período termina; sábado, domingo e feriado não rendem.
#[test]
fn fim_de_semana_feriado_e_inicio_posterior() {
    let annual = rates(&[
        ("2025-12-24", "14.90"),
        ("2025-12-26", "14.90"),
        ("2025-12-29", "14.90"),
    ]);
    let s = Series::new(&annual, "2025-12-24", "2025-12-30");
    let at = |start: &str, end: &str| accrue(&s, &terms(10_000), start, end).acc;
    let day = i128::from(daily_e8(14_900_000));
    let once = ACC_ONE + day * 100_000_000;
    assert_eq!(at("2025-12-24", "2025-12-25"), once);
    assert_eq!(at("2025-12-24", "2025-12-26"), once, "Natal não rende");
    assert_eq!(at("2025-12-26", "2025-12-27"), once);
    assert_eq!(
        at("2025-12-26", "2025-12-29"),
        once,
        "sexta a segunda é um fator só"
    );
    assert_eq!(
        at("2025-12-27", "2025-12-29"),
        ACC_ONE,
        "entrou no sábado: começa na segunda"
    );
    assert_eq!(at("2025-12-27", "2025-12-30"), once);
}

#[test]
fn taxa_publicada_num_feriado_do_calendario_vale() {
    let s = Series::new(
        &rates(&[("2025-12-25", "14.90")]),
        "2025-12-25",
        "2025-12-26",
    );
    let a = accrue(&s, &terms(10_000), "2025-12-25", "2025-12-26");
    assert!(a.acc > ACC_ONE);
}

/// T06: com um buraco no meio, a conta para no último dia contínuo, mesmo com taxas depois.
#[test]
fn lacuna_para_a_conta_e_diz_onde() {
    let annual = rates(&[("2025-01-06", "12.15"), ("2025-01-08", "12.15")]);
    let s = Series::new(&annual, "2025-01-06", "2025-01-09");
    let a = accrue(&s, &terms(10_000), "2025-01-06", "2025-01-09");
    assert_eq!((a.through.as_str(), a.partial), ("2025-01-07", true));
    assert_eq!(a.last_rate.as_deref(), Some("2025-01-06"));
    assert_eq!(s.missing("2025-01-06", "2025-01-09"), ["2025-01-07"]);
    // A hipótese de juros futuros não preenche a lacuna do histórico.
    let b = accrue(
        &s.clone().assuming(50_000),
        &terms(10_000),
        "2025-01-06",
        "2025-01-09",
    );
    assert_eq!(b.through, "2025-01-07");
}

#[test]
fn percentual_que_muda_vale_da_data_em_diante() {
    let annual = rates(&[("2025-01-06", "12.15"), ("2025-01-07", "12.15")]);
    let s = Series::new(&annual, "2025-01-06", "2025-01-08");
    let d = daily_e8(12_150_000);
    let t = vec![
        ("2025-01-06".to_string(), 10_000),
        ("2025-01-07".to_string(), 12_000),
    ];
    let a = accrue(&s, &t, "2025-01-06", "2025-01-08");
    assert_eq!(a.acc, step(step(ACC_ONE, d, 10_000), d, 12_000));
}
