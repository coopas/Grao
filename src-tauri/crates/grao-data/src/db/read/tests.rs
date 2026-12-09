use super::*;

#[test]
fn como_o_node_le() {
    assert_eq!(js_string(ValueRef::Null), None);
    assert_eq!(
        js_string(ValueRef::Text(b"a\xffb")).as_deref(),
        Some("a\u{FFFD}b")
    );
    assert_eq!(js_string(ValueRef::Integer(-3)).as_deref(), Some("-3"));
    assert_eq!(js_string(ValueRef::Real(1000.0)).as_deref(), Some("1000"));
    assert_eq!(js_string(ValueRef::Real(0.5)).as_deref(), Some("0.5"));
    assert_eq!(
        js_string(ValueRef::Blob(&[1, 255])).as_deref(),
        Some("1,255")
    );
    assert_eq!(js_template(None), "null");
}
