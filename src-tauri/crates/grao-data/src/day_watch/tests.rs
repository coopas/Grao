use super::*;

#[test]
fn avisa_uma_vez_por_mudanca_tambem_para_tras() {
    let mut w = DayWatch::new("2026-12-07".into());
    assert_eq!(w.check("2026-12-07"), None);
    assert_eq!(w.check("2026-12-08").as_deref(), Some("2026-12-08"));
    assert_eq!(w.check("2026-12-08"), None);
    // Pulou dias.
    assert_eq!(w.check("2026-12-11").as_deref(), Some("2026-12-11"));
    // Voltou.
    assert_eq!(w.check("2026-12-09").as_deref(), Some("2026-12-09"));
    assert_eq!(w.check("2026-12-09"), None);
    assert_eq!(w.today(), "2026-12-09");
}

#[test]
fn espera_no_maximo_um_minuto_e_no_minimo_um_segundo() {
    assert_eq!(next_wait_ms(0), 1000);
    assert_eq!(next_wait_ms(5_000), 6_000);
    assert_eq!(next_wait_ms(3_600_000), 60_000);
    assert_eq!(next_wait_ms(59_000), 60_000);
    assert_eq!(next_wait_ms(u64::MAX), 60_000);
}
