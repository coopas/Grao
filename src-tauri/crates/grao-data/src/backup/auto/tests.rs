use super::*;

#[test]
fn nome_da_automatica() {
    assert_eq!(date_in("auto-2026-12-07.db", PREFIX), Some("2026-12-07"));
    for n in [
        "auto-2026-12-7.db",
        "auto-2026-12-07.db-wal",
        "auto-2026-12-07.DB",
        "Auto-2026-12-07.db",
        "auto-2026_12-07.db",
        "auto-２026-12-07.db",
        "xauto-2026-12-07.db",
    ] {
        assert_eq!(date_in(n, PREFIX), None, "{n}");
    }
}
