use super::*;

#[test]
fn numero_como_o_json_do_js() {
    assert_eq!(js_number(1000.0), json!(1000));
    assert_eq!(js_number(-0.0), json!(0));
    assert_eq!(js_number(1.5), json!(1.5));
    assert_eq!(js_number(f64::INFINITY), Value::Null);
    assert_eq!(js_number(1e19), Value::from(10_000_000_000_000_000_000_u64));
    assert_eq!(js_number(1e300), Value::from(1e300));
}

#[test]
fn hex_ida_e_volta() {
    assert_eq!(hex(&[0, 0xab, 0x10]), "00ab10");
    assert_eq!(unhex("00ab10"), Ok(vec![0, 0xab, 0x10]));
    assert!(unhex("abc").is_err());
    assert!(unhex("zz").is_err());
}
