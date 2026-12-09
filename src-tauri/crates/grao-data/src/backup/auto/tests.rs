use super::*;

#[test]
fn nome_da_automatica() {
    assert_eq!(auto_date("auto-2026-12-07.db"), Some("2026-12-07"));
    for n in [
        "auto-2026-12-7.db",
        "auto-2026-12-07.db-wal",
        "auto-2026-12-07.DB",
        "Auto-2026-12-07.db",
        "auto-2026_12-07.db",
        "auto-２026-12-07.db",
        "xauto-2026-12-07.db",
    ] {
        assert_eq!(auto_date(n), None, "{n}");
    }
}
