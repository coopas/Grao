//! O arquivo de diagnóstico `<pasta dos dados>/grao.log`: no Windows o app de release não tem console, e sem isto
//! um "Algo deu errado" não deixaria rastro. Cada linha: data e hora locais e a mensagem de `grao_data::report!`
//! (ou de um pânico).
//!
//! - **Sem dados pessoais:** as mensagens nunca levam o conteúdo de uma linha (veja `grao_data::log`). Antes de
//!   gravar, [`sanitize`] acha cada caminho absoluto no texto e o reduz: dentro da pasta dos dados vira
//!   `<dados>\…`; fora dela, só `…\<nome do arquivo>`. Assim nem o nome do usuário do Windows (que está na pasta
//!   do perfil, numa forma curta 8.3 ou num URI `file:` codificado) nem as pastas que a pessoa escolheu vão para o
//!   arquivo.
//! - **Pequeno:** passou de [`CAP`], o arquivo vira `grao.log.1` (o anterior sai) e um novo começa: dois arquivos
//!   no máximo. Se a troca falhar (outro programa segura o arquivo), a gravação para em duas vezes o limite.
//! - **Nunca atrapalha:** um erro ao gravar é ignorado; nada aqui espera o banco (a trava é só do arquivo). O
//!   gancho de pânico só tenta a trava (`try_lock`): um pânico dentro da própria gravação não trava o app.
//! - O arquivo não é um banco nem tem nome de cópia: a abertura, a lista de cópias e a limpeza de temporários o
//!   ignoram.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, TryLockError};

use grao_data::clock::{Clock, SystemClock};

/// Nome do arquivo na pasta dos dados.
pub const LOG_FILE: &str = "grao.log";
/// Tamanho a partir do qual o arquivo é trocado por um novo.
pub const CAP: u64 = 256 * 1024;

struct Target {
    file: PathBuf,
    data: String,
}

static TARGET: OnceLock<Mutex<Target>> = OnceLock::new();

/// Liga o arquivo de diagnóstico na pasta `data_dir` (a pasta é criada pela abertura; antes disso as linhas só se
/// perdem). Também manda os pânicos para lá. Uma vez por processo.
pub fn install(data_dir: &Path) {
    let target = Target {
        file: data_dir.join(LOG_FILE),
        data: data_dir.to_string_lossy().into_owned(),
    };
    if TARGET.set(Mutex::new(target)).is_err() {
        return;
    }
    grao_data::log::set_sink(|line| write_line(line, false));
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
        write_line(&format!("pânico: {payload}{at}"), true);
        previous(info);
    }));
}

/// Grava uma linha (e a repete na saída de erro em depuração). Nunca falha. `only_try`: do gancho de pânico, que
/// não espera a trava (o pânico pode ter vindo de dentro de uma gravação, com a trava presa): ocupada, a linha sai.
fn write_line(line: &str, only_try: bool) {
    let Some(target) = TARGET.get() else {
        eprintln!("{line}");
        return;
    };
    let guard = if only_try {
        match target.try_lock() {
            Ok(g) => g,
            Err(TryLockError::Poisoned(p)) => p.into_inner(),
            Err(TryLockError::WouldBlock) => return,
        }
    } else {
        match target.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        }
    };
    let clean = sanitize(line, &guard.data);
    if cfg!(debug_assertions) {
        eprintln!("{clean}");
    }
    let now = SystemClock.now();
    let stamp = format!(
        "{} {:02}:{:02}:{:02}",
        now.date, now.hour, now.minute, now.second
    );
    append(&guard.file, &format!("{stamp} {clean}\n"));
}

/// Acrescenta ao arquivo, trocando por um novo depois de [`CAP`]. Se a troca não der (o arquivo preso por outro
/// programa), não passa de duas vezes o limite. Erros são ignorados.
fn append(file: &Path, text: &str) {
    if fs::metadata(file).is_ok_and(|m| m.len() >= CAP) {
        let mut old = file.as_os_str().to_owned();
        old.push(".1");
        let _ = fs::remove_file(&old);
        let _ = fs::rename(file, &old);
        if fs::metadata(file).is_ok_and(|m| m.len() >= 2 * CAP) {
            return;
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(file) {
        let _ = f.write_all(text.as_bytes());
    }
}

/// O texto com cada caminho absoluto reduzido ([`reduce`]): caminhos do Windows (`X:\…`, `\\servidor\…`,
/// `\\?\…`), do POSIX (`/a/b…`, com duas partes ou mais) e URIs `file:` (decodificados antes). Datas como
/// `08/12/2026` e frações não são caminhos e ficam.
pub fn sanitize(line: &str, data: &str) -> String {
    let c: Vec<char> = line.chars().collect();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < c.len() {
        let prev = if i == 0 { None } else { Some(c[i - 1]) };
        if let Some(after) = file_uri_at(&c, i) {
            let end = path_end(&c, after);
            let raw: String = c[after..end].iter().collect();
            let decoded = percent_decode(&raw);
            let path = decoded.trim_start_matches('/');
            let path = if is_drive(&path.chars().collect::<Vec<_>>(), 0) {
                path.to_string()
            } else {
                format!("/{path}")
            };
            out.push_str(&reduce(&path, data));
            i = end;
        } else if path_start(&c, i, prev) {
            let end = path_end(&c, i);
            let token: String = c[i..end].iter().collect();
            out.push_str(&reduce(&token, data));
            i = end;
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

fn is_sep(c: char) -> bool {
    c == '\\' || c == '/'
}

/// `X:\` ou `X:/` em `i`.
fn is_drive(c: &[char], i: usize) -> bool {
    c.get(i).is_some_and(|x| x.is_ascii_alphabetic())
        && c.get(i + 1) == Some(&':')
        && c.get(i + 2).is_some_and(|x| is_sep(*x))
}

/// Depois de `file:` + barras: onde começa o caminho do URI.
fn file_uri_at(c: &[char], i: usize) -> Option<usize> {
    let head: String = c.iter().skip(i).take(5).collect();
    if !head.eq_ignore_ascii_case("file:") || (i > 0 && c[i - 1].is_alphanumeric()) {
        return None;
    }
    let mut j = i + 5;
    if c.get(j) != Some(&'/') || c.get(j + 1) != Some(&'/') {
        return None;
    }
    j += 2;
    Some(j)
}

fn path_start(c: &[char], i: usize, prev: Option<char>) -> bool {
    let boundary = prev.is_none_or(|p| !p.is_alphanumeric() && p != '\\' && p != '/');
    if !boundary {
        return false;
    }
    if is_drive(c, i) {
        return true;
    }
    if c[i] == '\\'
        && c.get(i + 1) == Some(&'\\')
        && c.get(i + 2).is_some_and(|x| !x.is_whitespace())
    {
        return true;
    }
    // POSIX: `/a/b`, depois de um espaço, aspas, parêntese, `=` ou do começo; duas partes ou mais.
    if c[i] == '/'
        && c.get(i + 1)
            .is_some_and(|x| !x.is_whitespace() && *x != '/')
        && prev.is_none_or(|p| " \t\"'(=[,:".contains(p))
    {
        let end = path_end(c, i);
        let parts = c[i..end]
            .iter()
            .collect::<String>()
            .split('/')
            .filter(|s| !s.is_empty())
            .count();
        return parts >= 2;
    }
    false
}

/// Onde o caminho que começa em `start` termina: no fim do texto, numa aspa ou quebra de linha, num `: `/`, `/`; `
/// (o separador das mensagens), num ` (` (o `(os error N)`), ou num espaço seguido de outro caminho.
fn path_end(c: &[char], start: usize) -> usize {
    let mut j = start;
    while j < c.len() {
        let ch = c[j];
        let next = c.get(j + 1).copied();
        if matches!(ch, '"' | '\'' | '<' | '>' | '|' | '\n' | '\r' | '\t' | '`') {
            break;
        }
        if matches!(ch, ':' | ',' | ';') && next.is_none_or(|n| n == ' ') && j > start + 1 {
            break;
        }
        if ch == ' ' && (next == Some('(') || is_drive(c, j + 1) || next == Some('\\')) {
            break;
        }
        j += 1;
    }
    // Um ponto final de frase não é do nome.
    while j > start && matches!(c[j - 1], '.' | ' ') && (j == c.len() || c[j] == ' ') {
        j -= 1;
    }
    j
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if let (Some(h), Some(l)) = (
                b.get(i + 1).and_then(|x| (*x as char).to_digit(16)),
                b.get(i + 2).and_then(|x| (*x as char).to_digit(16)),
            ) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn norm(c: char) -> char {
    if c == '/' {
        '\\'
    } else {
        c.to_lowercase().next().unwrap_or(c)
    }
}

/// Tira `\\?\` (e `\\?\UNC\`) da frente, para comparar com a pasta dos dados.
fn plain(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}")
    } else if let Some(rest) = path.strip_prefix("\\\\?\\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// Um caminho: dentro da pasta dos dados (só na fronteira de um nome: `C:\Users\Maria` não casa com
/// `C:\Users\Mariana`), `<dados>` + o resto; fora, `…` + o separador + o último nome.
fn reduce(path: &str, data: &str) -> String {
    let p = plain(path);
    let pc: Vec<char> = p.chars().collect();
    let dc: Vec<char> = data.trim_end_matches(is_sep).chars().map(norm).collect();
    if !dc.is_empty()
        && pc.len() >= dc.len()
        && pc[..dc.len()].iter().zip(&dc).all(|(a, b)| norm(*a) == *b)
        && pc.get(dc.len()).is_none_or(|x| is_sep(*x))
    {
        return format!("<dados>{}", pc[dc.len()..].iter().collect::<String>());
    }
    let sep = if p.contains('\\') { '\\' } else { '/' };
    match p.split(is_sep).rfind(|s| !s.is_empty()) {
        Some(name) if !(name.len() == 2 && name.ends_with(':')) => format!("…{sep}{name}"),
        _ => "…".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DATA: &str = r"C:\Users\Maria\AppData\Roaming\grao";

    #[test]
    fn cada_caminho_e_reduzido_e_o_resto_fica() {
        let cases: &[(&str, &str)] = &[
            // Dentro da pasta dos dados: `<dados>` e o resto.
            (
                r"abertura: o banco não abriu: C:\Users\Maria\AppData\Roaming\grao\grao.db",
                r"abertura: o banco não abriu: <dados>\grao.db",
            ),
            (
                "cópia: c:/users/maria/appdata/roaming/GRAO/backups/x.db",
                "cópia: <dados>/backups/x.db",
            ),
            (
                r"troca: \\?\C:\Users\Maria\AppData\Roaming\grao\.grao-temp-ab12",
                r"troca: <dados>\.grao-temp-ab12",
            ),
            // Fora dela: só o nome do arquivo.
            (
                r"destino numa pasta com ponto ou espaço no fim do nome: C:\Users\Maria\Documentos\a.\x.csv",
                r"destino numa pasta com ponto ou espaço no fim do nome: …\x.csv",
            ),
            (
                r"unable to open database file: D:\Backups\maria\x.grao",
                r"unable to open database file: …\x.grao",
            ),
            (
                r"C:\Users\Mariana\AppData\Roaming\grao\y.db: acesso negado (os error 5)",
                r"…\y.db: acesso negado (os error 5)",
            ),
            (
                r"O sistema não pode encontrar o caminho especificado. (os error 3): C:\Users\MARIA~1\a b\c d.db",
                r"O sistema não pode encontrar o caminho especificado. (os error 3): …\c d.db",
            ),
            (
                r"de C:\Program Files\Grão\grao.exe para \\servidor\pasta\copia.grao",
                r"de …\grao.exe para …\copia.grao",
            ),
            (
                r"\\?\UNC\servidor\pasta\x\b.grao não abriu",
                r"…\b.grao não abriu",
            ),
            (
                "arquivo: file:///C:/Users/Jo%C3%A3o/Documentos/b.grao",
                "arquivo: …/b.grao",
            ),
            ("FILE://localhost/home/joao/b.grao", "…/b.grao"),
            (
                "leitura: /home/joao/.config/grao/grao.db (os error 13)",
                "leitura: …/grao.db (os error 13)",
            ),
            (
                "posix: \"/Users/maria/Library/a.grao\"",
                "posix: \"…/a.grao\"",
            ),
            (r"pasta: C:\Users\Maria\", r"pasta: …\Maria"),
            (r"disco: D:\", "disco: …"),
            (r"fim de frase: C:\x\y.db.", r"fim de frase: …\y.db."),
            (
                r"lista: C:\a\b.db, C:\c\d.db; fim",
                r"lista: …\b.db, …\d.db; fim",
            ),
            // Não são caminhos: ficam.
            (
                "data 08/12/2026 e fração 1/2",
                "data 08/12/2026 e fração 1/2",
            ),
            (
                "ipc: falha inesperada em grao:accounts.list",
                "ipc: falha inesperada em grao:accounts.list",
            ),
            (
                "UNIQUE constraint failed: tags.name",
                "UNIQUE constraint failed: tags.name",
            ),
            (
                "janela: navegação recusada para https://exemplo.com",
                "janela: navegação recusada para https://exemplo.com",
            ),
            (
                "pânico: algo (crates/grao-data/src/x.rs:12)",
                "pânico: algo (crates/grao-data/src/x.rs:12)",
            ),
            (
                "abertura: valores que os leitores recusam em transactions (linhas [2, 3])",
                "abertura: valores que os leitores recusam em transactions (linhas [2, 3])",
            ),
            ("a / b e /x sozinho", "a / b e /x sozinho"),
        ];
        let mut wrong = Vec::new();
        for (input, want) in cases {
            let got = sanitize(input, DATA);
            if got != *want {
                wrong.push(format!("{input}\n  esperado: {want}\n  obtido:   {got}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
        // Nenhum resto do nome do usuário em nenhuma saída de caminho.
        for (input, _) in cases {
            let got = sanitize(input, DATA).to_lowercase();
            assert!(
                !got.contains("maria\\") && !got.contains("jo%c3") && !got.contains("joao/"),
                "{got}"
            );
        }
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

    /// Troca que não dá (o `.1` é uma pasta que não sai): o arquivo para em duas vezes o limite.
    #[test]
    fn sem_troca_o_arquivo_para_em_duas_vezes_o_limite() {
        let dir = std::env::temp_dir().join(format!("grao-log-cheio-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("grao.log.1").join("preso")).unwrap();
        let file = dir.join(LOG_FILE);
        fs::write(&file, vec![b'x'; (2 * CAP) as usize]).unwrap();
        append(&file, "mais\n");
        assert_eq!(fs::metadata(&file).unwrap().len(), 2 * CAP);
        let _ = fs::remove_dir_all(&dir);
    }
}
