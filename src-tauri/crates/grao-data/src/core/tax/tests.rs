use super::*;

fn t(gross: i64, cost: i64, age: i64) -> (i64, i64, i64) {
    let x = taxes(gross, cost, age).unwrap();
    (x.iof_cents, x.ir_cents, x.net_cents)
}

#[test]
fn exemplos_da_especificacao() {
    assert_eq!(t(101_000, 100_000, 15), (500, 113, 100_387));
    assert_eq!(t(101_000, 100_000, 30), (0, 225, 100_775));
    // O resgate de R$ 550 no 60º dia: custo 500, ganho 50.
    assert_eq!(t(55_000, 50_000, 60), (0, 1_125, 53_875));
}

/// T09: as bordas do IOF e do IR.
#[test]
fn bordas_do_iof_e_do_ir() {
    // 1º dia: 1% do valor (10,10) e 96% do ganho (9,60): vale o menor.
    assert_eq!(t(101_000, 100_000, 1), (960, 9, 100_031));
    // Ganho grande no 1º dia: o limite de 1% ao dia do valor resgatado manda.
    assert_eq!(t(150_000, 100_000, 1).0, 1_500);
    assert_eq!(t(101_000, 100_000, 29).0, 30);
    assert_eq!(t(101_000, 100_000, 30).0, 0);
    for (age, ir) in [
        (180, 2_250),
        (181, 2_000),
        (360, 2_000),
        (361, 1_750),
        (720, 1_750),
        (721, 1_500),
    ] {
        assert_eq!(t(110_000, 100_000, age), (0, ir, 110_000 - ir), "{age}");
    }
}

#[test]
fn sem_ganho_sem_imposto_e_idade_zero_pede_o_extrato() {
    assert_eq!(t(100_000, 100_000, 0), (0, 0, 100_000));
    assert_eq!(t(99_000, 100_000, 5), (0, 0, 99_000));
    assert_eq!(taxes(100_001, 100_000, 0), None);
    assert_eq!(taxes(100_001, 100_000, -3), None);
}

#[test]
fn a_tabela_do_iof_tem_30_dias_e_so_cai() {
    assert_eq!((IOF.len(), IOF[0], IOF[29]), (30, 96, 0));
    assert!(IOF.windows(2).all(|w| w[1] < w[0]));
    assert_eq!(
        [
            next_change(3),
            next_change(30),
            next_change(181),
            next_change(721)
        ],
        [Some(30), Some(181), Some(361), None]
    );
}
