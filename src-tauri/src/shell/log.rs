//! O arquivo de diagnóstico `<pasta dos dados>/grao.log`: no Windows o app de release não tem console, e sem isto
//! um "Algo deu errado" não deixaria rastro. Cada linha: data e hora locais e a mensagem de `grao_data::report!`
//! (ou de um pânico).
//!
//! - **Sem dados pessoais:** as mensagens nunca levam o conteúdo de uma linha (veja `grao_data::log`), e antes de
//!   gravar a pasta do usuário e a pasta dos dados viram `~` e `<dados>` ([`sanitize`]): o nome do usuário do
//!   Windows não vai para o arquivo.
//! - **Pequeno:** passou de [`CAP`], o arquivo vira `grao.log.1` (o anterior sai) e um novo começa: dois arquivos
//!   no máximo.
//! - **Nunca atrapalha:** um erro ao gravar é ignorado; nada aqui espera o banco (a trava é só do arquivo).
//! - O arquivo não é um banco nem tem nome de cópia: a abertura, a lista de cópias e a limpeza de temporários o
//!   ignoram.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use grao_data::clock::{Clock, SystemClock};

/// Nome do arquivo na pasta dos dados.
pub const LOG_FILE: &str = "grao.log";
/// Tamanho a partir do qual o arquivo é trocado por um novo.
pub const CAP: u64 = 256 * 1024;

struct Target {
    file: PathBuf,
    home: Option<String>,
    data: String,
}

static TARGET: OnceLock<Mutex<Target>> = OnceLock::new();

/// Liga o arquivo de diagnóstico na pasta `data_dir` (a pasta é criada pela abertura; antes disso as linhas só se
/// perdem). Também manda os pânicos para lá. Uma vez por processo.
pub fn install(data_dir: &Path) {
    let target = Target {
        file: data_dir.join(LOG_FILE),
        home: std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            .map(|h| h.to_string_lossy().into_owned())
            .filter(|h| !h.is_empty()),
        data: data_dir.to_string_lossy().into_owned(),
    };
    if TARGET.set(Mutex::new(target)).is_err() {
        return;
    }
    grao_data::log::set_sink(write_line);
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_default();
        let at = info
            .location()
            .map(|l| format!(" ({}:{})", l.file(), l.line()))
            .unwrap_or_default();
        write_line(&format!("pânico: {payload}{at}"));
        previous(info);
    }));
}

/// Grava uma linha (e a repete na saída de erro em depuração). Nunca falha.
fn write_line(line: &str) {
    let Some(target) = TARGET.get() else {
        eprintln!("{line}");
        return;
    };
    let Ok(target) = target.lock() else {
        return;
    };
    let clean = sanitize(line, target.home.as_deref(), &target.data);
    if cfg!(debug_assertions) {
        eprintln!("{clean}");
    }
    let now = SystemClock.now();
    let stamp = format!(
        "{} {:02}:{:02}:{:02}",
        now.date, now.hour, now.minute, now.second
    );
    append(&target.file, &format!("{stamp} {clean}\n"));
}

/// Acrescenta ao arquivo, trocando por um novo depois de [`CAP`]. Erros são ignorados.
fn append(file: &Path, text: &str) {
    if fs::metadata(file).is_ok_and(|m| m.len() >= CAP) {
        let mut old = file.as_os_str().to_owned();
        old.push(".1");
        let _ = fs::remove_file(&old);
        let _ = fs::rename(file, &old);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(file) {
        let _ = f.write_all(text.as_bytes());
    }
}

/// O texto com a pasta dos dados trocada por `<dados>` e a do usuário por `~`, sem diferenciar maiúsculas nem `\`
/// de `/` (o Windows aceita os dois e não diferencia maiúsculas). A dos dados primeiro: ela fica dentro da do
/// usuário.
pub fn sanitize(line: &str, home: Option<&str>, data: &str) -> String {
    let mut out = replace_path(line, data, "<dados>");
    if let Some(home) = home {
        out = replace_path(&out, home, "~");
    }
    out
}

fn norm(c: char) -> char {
    if c == '/' {
        '\\'
    } else {
        c.to_lowercase().next().unwrap_or(c)
    }
}

/// Troca toda ocorrência de `prefix` (comparado com [`norm`]) em `text` por `with`.
fn replace_path(text: &str, prefix: &str, with: &str) -> String {
    let trimmed = prefix.trim_end_matches(['\\', '/']);
    let pat: Vec<char> = trimmed.chars().map(norm).collect();
    if pat.is_empty() {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let hit = i + pat.len() <= chars.len()
            && chars[i..i + pat.len()]
                .iter()
                .zip(&pat)
                .all(|(a, b)| norm(*a) == *b);
        if hit {
            out.push_str(with);
            i += pat.len();
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn troca_as_pastas_nos_dois_estilos_de_barra_e_sem_diferenciar_maiusculas() {
        let home = r"C:\Users\Maria";
        let data = r"C:\Users\Maria\AppData\Roaming\grao";
        let s = |l: &str| sanitize(l, Some(home), data);
        assert_eq!(
            s(r"abertura: o banco não abriu: C:\Users\Maria\AppData\Roaming\grao\grao.db"),
            r"abertura: o banco não abriu: <dados>\grao.db"
        );
        assert_eq!(
            s("cópia: c:/users/maria/appdata/roaming/GRAO/backups/x.db"),
            "cópia: <dados>/backups/x.db"
        );
        assert_eq!(
            s(r"destino numa pasta: \\?\C:\USERS\MARIA\Documents\a.csv"),
            r"destino numa pasta: \\?\~\Documents\a.csv"
        );
        assert_eq!(s("D:/Users/Maria/x"), "D:/Users/Maria/x", "outro disco");
        assert_eq!(s("sem caminho"), "sem caminho");
        assert_eq!(sanitize("x", None, ""), "x");
        // Barra no fim do prefixo não muda nada.
        assert_eq!(
            sanitize(r"C:\Users\Maria\a", Some(r"C:\Users\Maria\"), "/x"),
            r"~\a"
        );
    }

    #[test]
    fn grava_com_hora_e_troca_o_arquivo_cheio() {
        let dir = std::env::temp_dir().join(format!("grao-log-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(LOG_FILE);
        append(&file, "a\n");
        append(&file, "b\n");
        assert_eq!(fs::read_to_string(&file).unwrap(), "a\nb\n");
        fs::write(&file, vec![b'x'; CAP as usize]).unwrap();
        append(&file, "c\n");
        assert_eq!(fs::read_to_string(&file).unwrap(), "c\n");
        assert_eq!(fs::metadata(dir.join("grao.log.1")).unwrap().len(), CAP);
        // Pasta que não existe: nada acontece, nada falha.
        append(&dir.join("nao-existe").join(LOG_FILE), "d\n");
        let _ = fs::remove_dir_all(&dir);
    }
}
