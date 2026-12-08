use super::*;
use crate::shared::backup::RefusalReason;
use std::path::PathBuf;

fn messages() -> Value {
    let path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../conformance/golden/messages.json");
    let text = std::fs::read_to_string(&path).unwrap();
    serde_json::from_str(&text).unwrap()
}

#[test]
fn code_text_igual_ao_do_ts() {
    let m = messages();
    let table = m["CODE_TEXT"].as_object().unwrap();
    assert_eq!(table.len(), CODE_TEXT.len());
    for (code, text) in table {
        assert_eq!(code_text(code), text.as_str(), "{code}");
    }
    assert_eq!(code_text("desconhecido"), None);
    assert_eq!(GENERIC, m["GENERIC_ERROR"].as_str().unwrap());
}

#[test]
fn manutencao_tem_codigo_e_frase() {
    let m = messages();
    assert_eq!(
        failure(&AppError::Maintenance, GENERIC),
        json!({"ok": false, "error": "O Grão está trocando ou recuperando os dados agora (manutenção). Tente de novo em instantes.", "codes": ["manutencao"]})
    );
    assert_eq!(
        AppError::Maintenance.to_string(),
        m["MaintenanceError"].as_str().unwrap()
    );
    assert_eq!(
        plain_error(&AppError::Maintenance),
        AppError::Maintenance.to_string()
    );
}

#[test]
fn erro_de_sqlite_vira_generico_sem_codigos() {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    let e: AppError = c.execute("SELECT * FROM nada", []).unwrap_err().into();
    assert_eq!(failure(&e, GENERIC), json!({"ok": false, "error": GENERIC}));
    assert_eq!(
        failure(&e, "Outra frase."),
        json!({"ok": false, "error": "Outra frase."})
    );
    assert_eq!(plain_error(&e), GENERIC);
    let io = AppError::Io(std::io::Error::other("disco cheio"));
    assert_eq!(
        failure(&io, GENERIC),
        json!({"ok": false, "error": GENERIC})
    );
    let internal = AppError::Internal("x".into());
    assert_eq!(plain_error(&internal), GENERIC);
    // Erro com envelope próprio, num canal simples, também vira a genérica.
    assert_eq!(plain_error(&AppError::NotFound("Conta")), GENERIC);
}

#[test]
fn categoria_em_uso_fala_no_singular_e_no_plural() {
    let e = |transactions, children, recurrences| {
        failure(
            &AppError::CategoryInUse(CategoryUsage {
                transactions,
                children,
                recurrences,
            }),
            GENERIC,
        )
    };
    assert_eq!(
        e(1, 2, 1),
        json!({"ok": false, "error": "Esta categoria tem 1 lançamento, 2 subcategorias e 1 conta fixa. Escolha outra categoria para receber os itens."})
    );
    assert_eq!(
        e(2, 0, 2)["error"],
        "Esta categoria tem 2 lançamentos e 2 contas fixas. Escolha outra categoria para receber os itens."
    );
    assert_eq!(
        e(0, 1, 0)["error"],
        "Esta categoria tem 1 subcategoria. Escolha outra categoria para receber os itens."
    );
    assert_eq!(
        e(0, 0, 1)["error"],
        "Esta categoria tem 1 conta fixa. Escolha outra categoria para receber os itens."
    );
}

#[test]
fn validacao_e_valor_data_montam_a_frase() {
    assert_eq!(
        failure(&AppError::validation(&["nome", "xyz", "valor"]), GENERIC),
        json!({"ok": false, "error": "Confira os dados: o nome é inválido; xyz; o valor precisa ser maior que zero.", "codes": ["nome", "xyz", "valor"]})
    );
    let e = AppError::AmountDate {
        first_allowed: "2027-01-05".into(),
        codes: vec!["valor-data".into(), "valor".into()],
    };
    assert_eq!(
        failure(&e, GENERIC),
        json!({"ok": false, "error": "O novo valor só vale para cobranças ainda não feitas: ele pode valer a partir de 05/01/2027. E o valor precisa ser maior que zero.", "codes": ["valor-data", "valor"]})
    );
    let e = AppError::AmountDate {
        first_allowed: "2027-01-05".into(),
        codes: vec!["valor-data".into()],
    };
    assert_eq!(
        failure(&e, GENERIC)["error"],
        "O novo valor só vale para cobranças ainda não feitas: ele pode valer a partir de 05/01/2027."
    );
}

#[test]
fn os_outros_erros_esperados() {
    assert_eq!(
        failure(&AppError::Guard("Dados inválidos: nome.".into()), GENERIC),
        json!({"ok": false, "error": "Dados inválidos: nome."})
    );
    assert_eq!(
        plain_error(&AppError::Guard("Dados inválidos: nome.".into())),
        "Dados inválidos: nome."
    );
    assert_eq!(
        failure(&AppError::TagExists("Ímã".into()), GENERIC),
        json!({"ok": false, "error": "Já existe a etiqueta “Ímã”. Confirme para juntar as duas.", "codes": ["existe"]})
    );
    assert_eq!(
        failure(&AppError::NotFound("Conta"), GENERIC),
        json!({"ok": false, "error": "Esse item já não existe.", "codes": ["nao-encontrado"]})
    );
    assert_eq!(
        failure(&AppError::InvalidDestination, GENERIC)["codes"],
        json!(["destino"])
    );
    assert_eq!(
        failure(
            &AppError::Expected {
                message: "M.".into(),
                codes: vec![]
            },
            GENERIC
        ),
        json!({"ok": false, "error": "M.", "codes": []})
    );
    let refused = AppError::BackupRefused {
        reason: RefusalReason::NaoEGrao,
        message: "R.".into(),
    };
    assert_eq!(
        failure(&refused, GENERIC),
        json!({"ok": false, "error": "R.", "codes": ["nao-e-grao"]})
    );
    assert_eq!(
        failure(&AppError::ReplaceUndone("U.".into()), GENERIC),
        json!({"ok": false, "error": "U.", "codes": ["desfeito"]})
    );
}

#[test]
fn explicado_so_com_um_codigo_que_tem_frase() {
    let one = explained(AppError::validation(&["cartao"]), &SETTLE_TEXT);
    assert!(matches!(&one, AppError::Expected { message, codes }
        if message.starts_with("Recorrência no cartão") && codes == &vec!["cartao".to_string()]));
    let two = explained(AppError::validation(&["cartao", "data"]), &SETTLE_TEXT);
    assert!(matches!(two, AppError::Validation(_)));
    let other = explained(AppError::validation(&["valor"]), &SETTLE_TEXT);
    assert!(matches!(other, AppError::Validation(_)));
    let guard = explained(AppError::Guard("g".into()), &REPEAT_TEXT);
    assert!(matches!(guard, AppError::Guard(_)));
}

#[test]
fn ok_sem_valor_e_sem_a_chave() {
    assert_eq!(ok(Value::Null), json!({"ok": true}));
    assert_eq!(ok(json!([])), json!({"ok": true, "value": []}));
}
