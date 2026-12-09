use super::*;
use serde_json::json;

#[test]
fn resultado_da_conferencia_no_json_do_ts() {
    let refused = json!({"ok": false, "reason": "nao-e-grao"});
    let r: InspectResult = serde_json::from_value(refused.clone()).unwrap();
    assert_eq!(r, InspectResult::Refused(InspectReason::NaoEGrao));
    assert_eq!(serde_json::to_value(&r).unwrap(), refused);
    let fine = json!({"ok": true, "info": {"schemaVersion": 2, "transactions": 1, "accounts": 0,
        "firstDate": "2026-01-01", "lastDate": null}});
    let r: PickResult = serde_json::from_value(fine.clone()).unwrap();
    assert!(matches!(r, PickResult::Ok(_)));
    assert_eq!(serde_json::to_value(&r).unwrap(), fine);
    assert!(serde_json::from_value::<PickResult>(json!({"ok": true})).is_err());
    let current: PickResult =
        serde_json::from_value(json!({"ok": false, "reason": "banco-atual"})).unwrap();
    assert_eq!(current, PickResult::Refused(RefusalReason::BancoAtual));
}

#[test]
fn copia_guardada_estende_a_automatica() {
    let v = json!({"path": "p", "date": "2026-12-08", "check": {"ok": false, "reason": "corrompido"},
        "kind": "pre-importacao", "at": "2026-12-08T10:20:30"});
    let k: KeptCopy = serde_json::from_value(v.clone()).unwrap();
    assert_eq!(k.kind, CopyKind::PreImportacao);
    assert_eq!(serde_json::to_value(&k).unwrap(), v);
    assert!(best_copy(&[k]).is_none());
}
