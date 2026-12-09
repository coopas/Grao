use super::*;
use serde_json::json;

#[test]
fn patch_distingue_ausente_de_null() {
    let p: CardPatch = serde_json::from_value(json!({"payAccountId": null})).unwrap();
    assert_eq!(p.pay_account_id, Some(None));
    assert_eq!(p.art_key, None);
    assert_eq!(
        serde_json::to_value(&p).unwrap(),
        json!({"payAccountId": null})
    );
    let p: CardPatch = serde_json::from_value(json!({"artKey": "contas/corrente"})).unwrap();
    assert_eq!(p.art_key, Some(Some("contas/corrente".to_string())));
}

#[test]
fn opcional_some_e_nulo_sai_null() {
    let i = InvoiceCredit {
        invoice_id: 1,
        kind: CreditKind::Estorno,
        date: "2026-12-08".into(),
        cents: 5,
        id: None,
    };
    assert_eq!(
        serde_json::to_value(&i).unwrap(),
        json!({"invoiceId": 1, "kind": "estorno", "date": "2026-12-08", "cents": 5})
    );
    let p = CardPosition {
        owed_cents: 0,
        committed_cents: 0,
        available_cents: None,
        open_month: "2026-12".into(),
    };
    assert_eq!(
        serde_json::to_value(&p).unwrap()["availableCents"],
        json!(null)
    );
}
