use super::*;

#[test]
fn sobra_toda_na_primeira() {
    assert_eq!(split_installments(10001, 3), Some(vec![3335, 3333, 3333]));
    assert_eq!(split_installments(2, 3), None);
    assert_eq!(split_installments(5, 0), None);
}

#[test]
fn data_sempre_a_partir_da_original() {
    let p = plan_installments("2027-01-31", 30000, 3, "2027-02").unwrap();
    let dates: Vec<&str> = p.iter().map(|i| i.date.as_str()).collect();
    assert_eq!(dates, ["2027-01-31", "2027-02-28", "2027-03-31"]);
    assert_eq!(p[2].close_month, "2027-04");
}
