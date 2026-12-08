//! Os diálogos nativos do backup (`nativeUi` de `src/main/index.ts:68-98`), abertos do Rust e presos à janela, e a
//! caixa de erro da abertura. A janela não tem permissão `dialog:*`: nenhum caminho de arquivo sai do renderizador.
//!
//! Os diálogos são chamados de `grao_call`, que roda fora do fio principal (ver `shell::grao_call`) e sem o
//! `DataHost` travado (`grao_data::ipc`). Aqui usamos as versões não bloqueantes do `tauri-plugin-dialog` (que
//! abrem o diálogo pelo fio principal sem travá-lo) e esperamos a resposta num canal: um canal que fecha sem
//! resposta (o app saindo) vale como "cancelou", nunca um pânico.

use std::path::{Path, PathBuf};
use std::sync::mpsc::sync_channel;
use std::time::Duration;

use grao_data::ipc::{BackupUi, SaveKind};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

use super::window::MAIN;

/// Um instante para a resposta da chamada chegar antes de a página sumir (`reload` do TS).
const RELOAD_DELAY: Duration = Duration::from_millis(250);

/// Os diálogos de verdade.
pub struct NativeUi {
    app: AppHandle,
}

impl NativeUi {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }

    /// Começa um diálogo: preso à janela do app (se ela existe) e na pasta Documentos.
    fn file_dialog(&self, title: &str) -> FileDialogBuilder<tauri::Wry> {
        let mut dialog = self.app.dialog().file().set_title(title);
        if let Some(window) = self.app.get_webview_window(MAIN) {
            dialog = dialog.set_parent(&window);
        }
        if let Ok(documents) = self.app.path().document_dir() {
            dialog = dialog.set_directory(documents);
        }
        dialog
    }
}

/// Espera a resposta de um diálogo não bloqueante.
fn wait_for(start: impl FnOnce(Box<dyn FnOnce(Option<FilePath>) + Send>)) -> Option<PathBuf> {
    let (tx, rx) = sync_channel(1);
    start(Box::new(move |path| {
        let _ = tx.send(path);
    }));
    let path = rx.recv().ok().flatten()?;
    match path.into_path() {
        Ok(path) => Some(path),
        Err(error) => {
            grao_data::report!("diálogo: caminho que não é de arquivo: {error}");
            None
        }
    }
}

/// O texto dos diálogos de salvar (título e filtro), como em `chooseSavePath`.
pub fn save_labels(kind: SaveKind) -> (&'static str, &'static str, &'static str) {
    match kind {
        SaveKind::Backup => ("Exportar backup", "Backup do Grão", "grao"),
        SaveKind::Csv => ("Exportar CSV", "Planilha CSV", "csv"),
    }
}

/// O texto do diálogo de abrir (título e filtros, na ordem), como em `chooseBackupFile`.
pub fn open_labels() -> (&'static str, [(&'static str, &'static str); 2]) {
    (
        "Importar backup",
        [("Backup do Grão", "grao"), ("Todos os arquivos", "*")],
    )
}

impl BackupUi for NativeUi {
    fn choose_save_path(&self, kind: SaveKind, suggested_name: &str) -> Option<PathBuf> {
        let (title, filter, extension) = save_labels(kind);
        let dialog = self
            .file_dialog(title)
            .set_file_name(suggested_name)
            .add_filter(filter, &[extension]);
        wait_for(|done| dialog.save_file(done))
    }

    fn choose_backup_file(&self) -> Option<PathBuf> {
        let (title, filters) = open_labels();
        let mut dialog = self.file_dialog(title);
        for (name, extension) in filters {
            dialog = dialog.add_filter(name, &[extension]);
        }
        wait_for(|done| dialog.pick_file(done))
    }

    fn open_folder(&self, path: &Path) {
        open_folder(path);
    }

    fn reload(&self) {
        reload_later(&self.app);
    }
}

/// O programa que mostra uma pasta no gerenciador de arquivos de cada sistema (`shell.openPath` do Electron), com a
/// pasta como argumento separado (nunca uma linha de comando montada em texto).
pub fn folder_opener(os: &str) -> &'static str {
    match os {
        "windows" => "explorer.exe",
        "macos" => "open",
        _ => "xdg-open",
    }
}

/// Abre a pasta sem esperar o programa terminar; uma falha só vai para o log (`console.error('pasta dos dados:')`).
pub fn open_folder(path: &Path) {
    let program = folder_opener(std::env::consts::OS);
    match std::process::Command::new(program).arg(path).spawn() {
        // Quem espera o filho é um fio à parte (no Linux e no macOS, sem isso o processo fica zumbi).
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Err(error) => grao_data::report!("pasta dos dados: {error}"),
    }
}

/// Recarrega a página [`RELOAD_DELAY`] depois, num fio à parte: quem chama (com o `DataHost` travado, no meio de um
/// canal) não espera nada.
pub fn reload_later(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(RELOAD_DELAY);
        if let Some(window) = app.get_webview_window(MAIN) {
            if let Err(error) = window.reload() {
                grao_data::report!("janela: não deu para recarregar: {error}");
            }
        }
    });
}

/// Título e texto da caixa de "falha inesperada na montagem" (`index.ts:204-208`).
pub const UNEXPECTED_TITLE: &str = "O Grão não conseguiu abrir";
pub const UNEXPECTED_TEXT: &str = "Algo inesperado aconteceu ao abrir o app. Seus dados não foram apagados. Feche e abra o Grão de novo.";

/// A caixa de erro nativa (`dialog.showErrorBox`), que espera a pessoa fechar. Funciona sem janela e sem o laço de
/// eventos do Tauri (a abertura falhou antes deles). No Windows é a `MessageBoxW`; no macOS e no Linux, por ora, só
/// o log (ver o relatório da Tarefa 13).
pub fn error_box(title: &str, text: &str) {
    grao_data::report!("{title}: {text}");
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let (title, text) = (wide(title), wide(text));
        // SAFETY: as duas cadeias terminam em zero e vivem durante a chamada; sem janela dona.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
}

#[cfg(test)]
mod tests {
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
}
