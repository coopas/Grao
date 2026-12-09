use super::*;

#[test]
fn mensagens_iguais_as_do_ts() {
    assert_eq!(
        AppError::validation(&["nome", "saldo"]).to_string(),
        "Dados inválidos: nome, saldo"
    );
    assert_eq!(
        AppError::NotFound("Conta").to_string(),
        "Conta não encontrado(a)"
    );
    assert_eq!(
        AppError::InvalidDestination.to_string(),
        "Categoria de destino inválida"
    );
    let usage = CategoryUsage {
        transactions: 1,
        children: 2,
        recurrences: 1,
    };
    assert_eq!(
        AppError::CategoryInUse(usage).to_string(),
        "Categoria em uso por 4 item(ns)"
    );
    assert_eq!(
        AppError::TagExists("Ímã".into()).to_string(),
        "Já existe a etiqueta “Ímã”"
    );
    assert_eq!(
        AppError::AmountDate {
            first_allowed: "2026-12-09".into(),
            codes: vec!["valor-data".into(), "valor".into()]
        }
        .to_string(),
        "Dados inválidos: valor-data, valor"
    );
}

#[test]
fn erro_do_sqlite_sem_o_trecho_do_sql() {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    let e: AppError = c.execute("SELECT * FROM nada", []).unwrap_err().into();
    assert_eq!(e.to_string(), "no such table: nada");
}
