use super::*;

#[test]
fn integridade_como_no_ts() {
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    assert_eq!(integrity_of(&s(&["ok"])), Integrity::Ok);
    assert_eq!(integrity_of(&s(&[])), Integrity::Damaged);
    assert_eq!(integrity_of(&s(&["ok", "ok"])), Integrity::Damaged);
    assert_eq!(
        integrity_of(&s(&[
            "CHECK constraint failed in transactions",
            "NULL value in \"accounts\".name"
        ])),
        Integrity::Rule("transactions".into())
    );
    assert_eq!(
        integrity_of(&s(&["NULL value in accounts.name"])),
        Integrity::Rule("accounts".into())
    );
    assert_eq!(
        integrity_of(&s(&[
            "CHECK constraint failed in accounts",
            "row 3 missing from index x"
        ])),
        Integrity::Damaged
    );
    // `[A-Za-z_]` no começo; `\w` é só ASCII.
    assert_eq!(
        integrity_of(&s(&["NULL value in 1abc"])),
        Integrity::Damaged
    );
    assert_eq!(
        integrity_of(&s(&["NULL value in _tábua"])),
        Integrity::Rule("_t".into())
    );
    assert_eq!(
        integrity_of(&s(&["CHECK constraint failed in  x"])),
        Integrity::Damaged
    );
}
