use super::*;

#[test]
fn dialogos_com_os_textos_do_electron() {
    assert_eq!(
        save_labels(SaveKind::Backup),
        ("Exportar backup", "Backup do Grão", "grao")
    );
    assert_eq!(
        save_labels(SaveKind::Csv),
        ("Exportar CSV", "Planilha CSV", "csv")
    );
}

#[test]
fn dialogo_de_abrir_com_os_textos_do_electron() {
    assert_eq!(
        open_labels(),
        (
            "Importar backup",
            [("Backup do Grão", "grao"), ("Todos os arquivos", "*")]
        )
    );
}

#[test]
fn pasta_abre_no_gerenciador_de_cada_sistema() {
    assert_eq!(folder_opener("windows"), "explorer.exe");
    assert_eq!(folder_opener("macos"), "open");
    assert_eq!(folder_opener("linux"), "xdg-open");
}

#[test]
fn dialogo_que_some_sem_resposta_e_cancelar() {
    // O app saindo: o diálogo descarta o aviso sem chamar.
    assert_eq!(wait_for(drop), None);
    assert_eq!(
        wait_for(|done| done(Some(FilePath::Path(PathBuf::from("/x/a.grao"))))),
        Some(PathBuf::from("/x/a.grao"))
    );
    assert_eq!(wait_for(|done| done(None)), None);
}
