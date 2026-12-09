use super::*;

#[test]
fn normalized_como_o_ts() {
    assert_eq!(
        normalized(Some("CREATE TABLE \"t\" (\n  a INT ,\n b \"x y\"  )\n")),
        "CREATE TABLE t(a INT,b \"x y\")"
    );
    assert_eq!(normalized(Some("  a  \u{a0}( b )  , c ")), "a(b),c");
    assert_eq!(normalized(None), "");
    // `"a""b"`: o JS casa `"a"` e depois `"b"`.
    assert_eq!(normalized(Some("\"\" \"a\"\"b\"")), "\"\" ab");
}

#[test]
fn where_do_indice_parcial() {
    assert_eq!(
        after_last_where("CREATE INDEX i ON t(a)WHERE a IS NOT NULL"),
        " a IS NOT NULL"
    );
    assert_eq!(after_last_where("x where y WHERE z"), " z");
    assert_eq!(after_last_where("xWHERE y"), "xWHERE y");
    assert_eq!(after_last_where("sem nada"), "sem nada");
}

#[test]
fn ordem_do_js_por_utf16() {
    assert_eq!(js_cmp("\u{FF5E}", "\u{1F600}"), Ordering::Greater);
    assert_eq!(js_cmp("a", "b"), Ordering::Less);
}
