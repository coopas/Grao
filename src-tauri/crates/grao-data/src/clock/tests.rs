use super::*;

#[test]
fn stamp_e_parse() {
    let n = LocalNow::parse("2026-12-07T10:20:30").unwrap();
    assert_eq!(n.stamp(), "20261207-102030");
    assert_eq!(n.date, "2026-12-07");
}

#[test]
fn parse_recusa_o_que_nao_e_hora_local() {
    for s in [
        "2026-12-07 10:20:30",
        "2026-02-30T10:20:30",
        "2026-12-07T24:00:00",
        "2026-12-07T10:60:00",
        "2026-12-07T10:20",
        "2026-12-07T10:20:30Z",
        "２026-12-07T10:20:30",
    ] {
        assert_eq!(LocalNow::parse(s), None, "{s}");
    }
}

#[test]
fn relogio_parado_anda_com_set() {
    let c = FixedClock::at("2026-12-07T23:59:59").unwrap();
    assert_eq!(c.today(), "2026-12-07");
    c.set("2026-12-08T00:00:00").unwrap();
    assert_eq!(c.today(), "2026-12-08");
    assert!(c.set("lixo").is_err());
    assert_eq!(c.now().stamp(), "20261208-000000");
}

#[test]
fn relogio_do_sistema_da_uma_data_valida() {
    let n = SystemClock.now();
    assert!(is_iso_date(&n.date), "{}", n.date);
    assert!(n.hour < 24 && n.minute < 60 && n.second < 60);
}
