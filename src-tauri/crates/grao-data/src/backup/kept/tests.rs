use super::*;

#[test]
fn nomes_das_copias() {
    assert_eq!(
        stamped("pre-importacao-20261207-093000.db"),
        Some((CopyKind::PreImportacao, "20261207-093000"))
    );
    assert_eq!(
        stamped("pre-importacao-20261207-093000-12.db"),
        Some((CopyKind::PreImportacao, "20261207-093000"))
    );
    assert_eq!(
        stamped("corrompido-20261205-120000.db"),
        Some((CopyKind::Anterior, "20261205-120000"))
    );
    assert_eq!(
        stamped("anterior-20261207-101500.db").map(|x| x.0),
        Some(CopyKind::Anterior)
    );
    for n in [
        "anterior-20261207-101500.db-wal",
        "anterior-20261207-101500-.db",
        "anterior-2026120-101500.db",
        "anterior-20261207_101500.db",
        "pre-importacao-20261207-093000-x.db",
        "auto-2026-12-07.db",
    ] {
        assert_eq!(stamped(n), None, "{n}");
    }
    for n in [
        "pre-migracao-v1.db",
        "pre-migracao-v12-3.db",
        "pre-migracao-v1-20261208-101010.db",
        "pre-migracao-v1-20261208-101010-2.db",
        "pre-migracao-v2-20261208.db",
    ] {
        assert!(pre_migration(n), "{n}");
    }
    for n in [
        "pre-migracao-v.db",
        "pre-migracao-1.db",
        "pre-migracao-v1-.db",
        "pre-migracao-v1-20261208-10101.db",
        "pre-migracao-v1.db-wal",
        "pre-migracao-v1-20261208-101010-.db",
    ] {
        assert!(!pre_migration(n), "{n}");
    }
    assert_eq!(stamp_at("20261207-093000"), "2026-12-07T09:30:00");
}
