use super::*;

#[test]
fn a_lista_do_app_e_valida_e_schema_version_e_a_maior() {
    assert_eq!(assert_migration_list(migrations()), Ok(()));
    assert_eq!(
        migrations().iter().map(|m| m.version).max(),
        Some(SCHEMA_VERSION)
    );
}

#[test]
fn frases_dos_erros_iguais_as_do_ts() {
    assert_eq!(
        MigrateError::Newer(3).to_string(),
        "Banco na versão 3, mais nova que a deste app"
    );
    assert_eq!(
        MigrateError::Foreign.to_string(),
        "O arquivo não é um banco do Grão"
    );
    let failed = MigrateError::Failed {
        version: 2,
        message: "quebrou".into(),
    };
    assert_eq!(failed.to_string(), "Falha na migração 2: quebrou");
    let none = |_: &Db| Ok(());
    let m = |version| Migration { version, up: none };
    assert_eq!(
        assert_migration_list(&[m(0)]),
        Err("Lista de migrações inválida: versão 0 não é um inteiro a partir de 1".into())
    );
}
