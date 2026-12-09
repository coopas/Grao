use super::*;
use serde_json::json;

#[test]
fn itens_do_calendario_levam_o_tipo() {
    let closing = ClosingItem {
        date: "2026-12-10".into(),
        card_id: 1,
        card_name: "Nubank".into(),
        invoice_id: 2,
        so_far_cents: None,
        amount_cents: 0,
    };
    let v = serde_json::to_value(CalendarEntry::Closing(closing.clone())).unwrap();
    assert_eq!(
        v,
        json!({"type": "fechamento", "date": "2026-12-10", "cardId": 1, "cardName": "Nubank", "invoiceId": 2,
            "soFarCents": null, "amountCents": 0})
    );
    assert_eq!(
        serde_json::from_value::<CalendarEntry>(v).unwrap(),
        CalendarEntry::Closing(closing)
    );

    let day = json!({"type": "dia", "date": "2026-12-05", "spentCents": 0, "receivedCents": 600000, "count": 1, "amountCents": 0});
    assert!(matches!(
        serde_json::from_value::<CalendarEntry>(day.clone()).unwrap(),
        CalendarEntry::Day(_)
    ));
    let fatura = json!({"type": "fatura", "date": "2026-12-20", "cardId": 1, "cardName": "Nubank", "invoiceId": 2,
        "amountCents": 13000, "state": "fechada"});
    let item: CalendarEntry = serde_json::from_value(fatura.clone()).unwrap();
    assert!(matches!(
        item,
        CalendarEntry::Agenda(AgendaItem::Fatura { .. })
    ));
    assert_eq!(serde_json::to_value(item).unwrap(), fatura);
}
