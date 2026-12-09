use super::*;

#[test]
fn vencidos_primeiro_depois_data_tipo_e_chave() {
    let mut list = vec![
        ("2026-12-09", 0, 1),
        ("2026-12-01", 2, 9),
        ("2026-12-08", 2, 1),
        ("2026-12-08", 0, 7),
        ("2026-12-08", 0, 3),
    ];
    list.sort_by(|a, b| agenda_cmp("2026-12-08", *a, *b));
    assert_eq!(
        list,
        [
            ("2026-12-01", 2, 9),
            ("2026-12-08", 0, 3),
            ("2026-12-08", 0, 7),
            ("2026-12-08", 2, 1),
            ("2026-12-09", 0, 1),
        ]
    );
}

#[test]
fn estorno_no_cartao_nao_e_entrada() {
    assert!(is_refund(TxKind::Receita, Some(1)));
    assert!(!is_refund(TxKind::Receita, None));
    assert!(!is_refund(TxKind::Despesa, Some(1)));
}
