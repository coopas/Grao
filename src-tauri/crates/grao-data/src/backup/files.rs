//! Porta de `src/main/backup/files.ts`: peças comuns de backup, importação e recuperação — nomes, temporários,
//! trocas de arquivo e comparação de caminhos.
//!
//! Os caminhos são comparados e convertidos em URI como o Node faz (`path.resolve`, `realpathSync.native`,
//! `toLowerCase`, `pathToFileURL`), portados em [`js_path`] sobre o texto UTF-16 do caminho. Nunca pelo
//! `std::fs::canonicalize` cru: no Windows ele devolve `\\?\C:\…`, e aqui o prefixo sai como o libuv tira.

pub mod js_path;

#[cfg(test)]
mod tests;

use crate::clock::LocalNow;
use crate::db::connection::node_defaults;
use crate::repo::{AppError, Res};
use js_path::{encode_uri_component, file_url_path, url_path_segments};
use rusqlite::{Connection, OpenFlags};
use std::ffi::OsString;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Prefixo de todo arquivo temporário; o que sobrar de uma tentativa interrompida é apagado na abertura.
pub const TEMP_PREFIX: &str = ".grao-temp-";

/// Arquivos que o SQLite mantém ao lado do banco: `-wal`, `-shm`, `-journal`.
pub fn side_files(path: &Path) -> [PathBuf; 3] {
    let with = |suffix: &str| {
        let mut s: OsString = path.as_os_str().to_owned();
        s.push(suffix);
        PathBuf::from(s)
    };
    [with("-wal"), with("-shm"), with("-journal")]
}

/// Seis dígitos hexadecimais sorteados (o `randomBytes(3)` do TS), sem crate de sorteio: a semente aleatória do
/// `RandomState` misturada com a hora.
fn random_hex() -> String {
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    h.write_u128(nanos);
    format!("{:06x}", h.finish() & 0xff_ffff)
}

/// A pasta de um caminho (`dirname`); um nome solto fica na pasta atual.
fn parent_of(path: &Path) -> &Path {
    path.parent().unwrap_or(Path::new(""))
}

/// Caminho temporário na mesma pasta do alvo (a renomeação final fica no mesmo disco):
/// `.grao-temp-AAAAMMDD-HHMMSS-xxxxxx.db`.
pub fn temp_beside(target: &Path, now: &LocalNow) -> PathBuf {
    parent_of(target).join(format!("{TEMP_PREFIX}{}-{}.db", now.stamp(), random_hex()))
}

/// `rmSync(p, { force: true })`: apaga o arquivo; "não existe" não é erro, o resto é. Um arquivo marcado
/// "somente leitura" também sai no Windows, como no `unlink` do libuv (o `remove_file` do Rust já faz isso:
/// conferido em `apagar_com_anexos_e_temporarios`).
pub(crate) fn remove_file_force(p: &Path) -> io::Result<()> {
    match fs::remove_file(p) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}

/// Apaga um arquivo e seus anexos do SQLite, sem reclamar dos que não existem. Como o TS, para no primeiro
/// erro de verdade (arquivo ocupado, sem permissão) e o devolve.
pub fn remove_with_side_files(path: &Path) -> io::Result<()> {
    remove_file_force(path)?;
    for p in side_files(path) {
        remove_file_force(&p)?;
    }
    Ok(())
}

/// `rmSync(p, { force: true, recursive: true })`.
fn remove_tree_force(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) if m.is_dir() => match fs::remove_dir_all(p) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            r => r,
        },
        Ok(_) => remove_file_force(p),
    }
}

/// Apaga os temporários (`.grao-temp-*`, arquivos ou pastas) deixados por uma tentativa interrompida. Pasta que
/// não existe: nada a fazer.
pub fn clean_temp(dir: &Path) -> io::Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name();
        if name.to_string_lossy().starts_with(TEMP_PREFIX) {
            remove_tree_force(&dir.join(name))?;
        }
    }
    Ok(())
}

/// Primeiro nome livre: `base.db`, `base-2.db`, `base-3.db`... Livre quer dizer sem o arquivo e sem nenhum anexo
/// (`-wal`, `-shm`, `-journal`): um anexo guardado sozinho com o mesmo nome não pode ser sobrescrito por outro
/// guardado depois.
pub fn free_path(dir: &Path, base: &str) -> PathBuf {
    let taken = |p: &Path| p.exists() || side_files(p).iter().any(|f| f.exists());
    let mut path = dir.join(format!("{base}.db"));
    let mut n = 2u64;
    while taken(&path) {
        path = dir.join(format!("{base}-{n}.db"));
        n += 1;
    }
    path
}

// --- Caminhos como o Node os vê ---------------------------------------------------------------------------

#[cfg(windows)]
fn to_units(p: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    p.as_os_str().encode_wide().collect()
}

#[cfg(not(windows))]
fn to_units(p: &Path) -> Vec<u16> {
    js_path::units(&p.to_string_lossy())
}

#[cfg(windows)]
fn from_units(u: &[u16]) -> PathBuf {
    use std::os::windows::ffi::OsStringExt;
    PathBuf::from(OsString::from_wide(u))
}

#[cfg(not(windows))]
fn from_units(u: &[u16]) -> PathBuf {
    PathBuf::from(String::from_utf16_lossy(u))
}

/// `process.cwd()`.
fn cwd_units() -> Vec<u16> {
    std::env::current_dir()
        .map(|d| to_units(&d))
        .unwrap_or_default()
}

/// `path.resolve(p)` da plataforma.
fn node_resolve(p: &Path) -> Vec<u16> {
    let u = to_units(p);
    if cfg!(windows) {
        // `process.env['=C:']`: o diretório atual guardado para cada unidade.
        let drive_cwd = |device: &[u16]| {
            std::env::var_os(format!("={}", String::from_utf16_lossy(device)))
                .map(|v| to_units(Path::new(&v)))
        };
        js_path::win32_resolve(&u, &cwd_units(), &drive_cwd)
    } else {
        js_path::posix_resolve(&u, &cwd_units())
    }
}

fn starts_with_units(s: &[u16], prefix: &str) -> bool {
    let p = js_path::units(prefix);
    s.len() >= p.len() && s[..p.len()] == p[..]
}

/// `fs.realpathSync.native`: o caminho real (ligações seguidas, nomes longos e com as maiúsculas gravadas).
/// No Windows o libuv tira o `\\?\` (e troca `\\?\UNC\` por `\\`) do que o sistema devolve; sem nenhum dos dois
/// prefixos, falha.
fn realpath_native(full: &[u16]) -> Option<Vec<u16>> {
    let real = to_units(&fs::canonicalize(from_units(full)).ok()?);
    if cfg!(windows) {
        if starts_with_units(&real, "\\\\?\\UNC\\") {
            let mut out = js_path::units("\\\\");
            out.extend_from_slice(&real[8..]);
            Some(out)
        } else if starts_with_units(&real, "\\\\?\\") {
            Some(real[4..].to_vec())
        } else {
            None
        }
    } else {
        Some(real)
    }
}

fn is_sep(c: u16) -> bool {
    c == u16::from(b'/') || (cfg!(windows) && c == u16::from(b'\\'))
}

/// `dirname` e `basename` de um caminho já resolvido (sem separador no fim, salvo na raiz).
fn split_dir_base(full: &[u16]) -> (Vec<u16>, Vec<u16>) {
    match full.iter().rposition(|&c| is_sep(c)) {
        None => (Vec::new(), full.to_vec()),
        Some(i) => {
            let dir = &full[..i];
            let base = full[i + 1..].to_vec();
            // A raiz guarda o separador: `C:\x` → `C:\`, `/x` → `/`.
            let root =
                dir.is_empty() || (cfg!(windows) && dir.len() == 2 && dir[1] == u16::from(b':'));
            if root {
                (full[..=i].to_vec(), base)
            } else {
                (dir.to_vec(), base)
            }
        }
    }
}

/// `canonical` de `files.ts`: resolve o caminho real; se o arquivo não existe (um destino a criar), resolve a
/// pasta e põe o nome de volta; se nem a pasta existe, fica o caminho resolvido. Em minúsculas no Windows e no
/// macOS (sistemas de arquivos que não distinguem maiúsculas).
fn canonical(p: &Path) -> Vec<u16> {
    let full = node_resolve(p);
    let real = realpath_native(&full).or_else(|| {
        let (dir, base) = split_dir_base(&full);
        realpath_native(&dir).map(|mut d| {
            if !base.is_empty() {
                if !d.last().is_some_and(|&c| is_sep(c)) {
                    d.push(if cfg!(windows) {
                        u16::from(b'\\')
                    } else {
                        u16::from(b'/')
                    });
                }
                d.extend_from_slice(&base);
            }
            d
        })
    });
    let full = real.unwrap_or(full);
    if cfg!(any(windows, target_os = "macos")) {
        js_path::js_lower(&full)
    } else {
        full
    }
}

/// Os dois caminhos apontam para o mesmo arquivo (ignora maiúsculas no Windows e no macOS).
pub fn same_path(a: &Path, b: &Path) -> bool {
    canonical(a) == canonical(b)
}

/// O caminho é o banco vivo ou um dos seus anexos (-wal, -shm, -journal).
pub fn touches_live(path: &Path, live: &Path) -> bool {
    std::iter::once(live.to_path_buf())
        .chain(side_files(live))
        .any(|p| same_path(path, &p))
}

/// O caminho fica dentro de `dir` (ou é a própria pasta): `path.relative(canonical(dir), canonical(path))` vazio,
/// ou que não começa com `..` e não é absoluto (outra unidade).
pub fn is_inside(path: &Path, dir: &Path) -> bool {
    let (from, to) = (canonical(dir), canonical(path));
    let dots = js_path::units("..");
    if cfg!(windows) {
        let none = |_: &[u16]| None;
        let from = js_path::win32_resolve(&from, &cwd_units(), &none);
        let to = js_path::win32_resolve(&to, &cwd_units(), &none);
        let rel = js_path::win32_relative(&from, &to);
        rel.is_empty() || (!rel.starts_with(&dots) && !js_path::win32_is_absolute(&rel))
    } else {
        // `path.posix.relative` de dois caminhos absolutos: vazio se iguais; o resto de `to` se ele está dentro
        // de `from`; senão começa com `..`.
        let from = js_path::posix_resolve(&from, &cwd_units());
        let to = js_path::posix_resolve(&to, &cwd_units());
        if from == to {
            return true;
        }
        let slash = u16::from(b'/');
        let mut prefix = from.clone();
        if prefix.last() != Some(&slash) {
            prefix.push(slash);
        }
        to.starts_with(&prefix) && !to[prefix.len()..].starts_with(&dots)
    }
}

/// `pathToFileURL(resolved).href` do Node 24, para um caminho já resolvido. `None` onde o Node lança.
fn path_to_file_url(resolved: &[u16]) -> Option<String> {
    if !cfg!(windows) {
        return Some(format!("file://{}", file_url_path(resolved, false)));
    }
    let back = u16::from(b'\\');
    if resolved.len() >= 2 && resolved[0] == back && resolved[1] == back {
        // `\\servidor\pasta\…`, `\\?\…` e `\\.\…`: o trecho depois das duas barras até a próxima vira o servidor.
        let prefix = if starts_with_units(resolved, "\\\\?\\UNC\\") {
            8
        } else {
            2
        };
        let end = prefix + resolved.get(prefix..)?.iter().position(|&c| c == back)?;
        if end == 2 {
            return None;
        }
        let hostname = String::from_utf16_lossy(&resolved[prefix..end]);
        // O servidor termina no primeiro `/`, `?` ou `#` (`\\?\C:\x` fica sem servidor).
        let host: String = hostname
            .chars()
            .take_while(|c| !matches!(c, '/' | '?' | '#'))
            .collect::<String>()
            .to_lowercase();
        let ipv6 = host.starts_with('[') && host.ends_with(']');
        if !ipv6
            && host.chars().any(|c| {
                c <= ' '
                    || matches!(
                        c,
                        ':' | '<' | '>' | '@' | '[' | '\\' | ']' | '^' | '|' | '%' | '\u{7f}'
                    )
            })
        {
            return None; // `Invalid URL`
        }
        let host = if host == "localhost" {
            String::new()
        } else {
            host
        };
        // Servidor não ASCII: o Node passaria pelo IDNA (`xn--…`); aqui fica o texto. O SQLite recusa qualquer
        // servidor que não seja vazio ou `localhost`, então o desfecho (não abre) é o mesmo.
        return Some(format!(
            "file://{host}{}",
            file_url_path(&resolved[end..], true)
        ));
    }
    let path = file_url_path(resolved, true);
    Some(if path.starts_with('/') {
        format!("file://{path}")
    } else {
        format!("file:///{path}")
    })
}

/// URI `file:` para o SQLite, com `?immutable=1` (o `readOnlyUrl(path).href` do TS). Caminho de rede
/// (`\\servidor\pasta\arquivo`) vira `file:////servidor/...`: o SQLite recusa URI com servidor, e com quatro
/// barras o servidor fica no caminho e o Windows abre como UNC. (`\\?\` e `\\.\` seguem pelo caminho comum.)
/// `None` onde o TS lança ao montar a URL (a conferência então diz `ilegivel`).
pub fn read_only_uri(path: &Path) -> Option<String> {
    let u = to_units(path);
    let slash = |c: u16| c == u16::from(b'\\') || c == u16::from(b'/');
    let unc = u.len() >= 3
        && slash(u[0])
        && slash(u[1])
        && !slash(u[2])
        && u[2] != u16::from(b'?')
        && u[2] != u16::from(b'.');
    let href = if unc {
        let mut segments = vec![String::new()];
        for part in u[2..].split(|&c| slash(c)).filter(|p| !p.is_empty()) {
            segments.push(encode_uri_component(part)?);
        }
        format!("file:///{}", url_path_segments(&segments).join("/"))
    } else {
        path_to_file_url(&node_resolve(path))?
    };
    Some(format!("{href}?immutable=1"))
}

/// Abre um arquivo de outra origem só para leitura e sem trava (`immutable`): o SQLite não cria `-wal` nem
/// `-shm` ao lado e não escreve nada, mesmo se o arquivo estiver em modo WAL. Com as opções padrão do
/// `node:sqlite` ([`node_defaults`]: aspas duplas só para nomes, modo defensivo, espera zero). O
/// `trusted_schema` fica como o do `node:sqlite` (ligado: o Node 24 não o desliga).
pub fn open_read_only(path: &Path) -> rusqlite::Result<Connection> {
    let uri =
        read_only_uri(path).ok_or_else(|| rusqlite::Error::InvalidPath(path.to_path_buf()))?;
    let c = Connection::open_with_flags(
        &uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    node_defaults(&c)?;
    Ok(c)
}

// --- Gravação segura ----------------------------------------------------------------------------------------

fn destination_exists(dest: &Path) -> AppError {
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    AppError::Internal(format!("O destino já existe: {name}"))
}

/// Grava `dest` por um temporário na mesma pasta, renomeado no fim: nunca fica um arquivo pela metade com o nome
/// final. `write` recebe o caminho do temporário. Falha se `dest` já existe (antes e de novo logo antes de
/// renomear). Em qualquer falha o temporário (e os anexos dele) sai; se apagá-lo também falhar, volta esse erro,
/// como no TS. O temporário vai para o disco ([`sync_file`]) antes de ganhar o nome final, e a pasta depois.
pub fn write_via(dest: &Path, now: &LocalNow, write: impl FnOnce(&Path) -> Res<()>) -> Res<()> {
    if dest.exists() {
        return Err(destination_exists(dest));
    }
    let temp = temp_beside(dest, now);
    let done = (|| {
        write(&temp)?;
        sync_file(&temp)?;
        if dest.exists() || failpoint::hit("check") {
            return Err(destination_exists(dest));
        }
        rename_retrying(&temp, dest)?;
        Ok(())
    })();
    if let Err(e) = done {
        remove_with_side_files(&temp)?;
        return Err(e);
    }
    sync_dir(parent_of(dest));
    Ok(())
}

/// Manda para o disco o que está no cache do sistema (`fsync`; `FlushFileBuffers` no Windows). O SQLite não faz
/// isso no arquivo que o `VACUUM INTO` gera: sem isto, uma queda de energia logo depois da renomeação poderia
/// deixar com o nome final um arquivo pela metade.
pub fn sync_file(path: &Path) -> io::Result<()> {
    if failpoint::hit("sync") {
        return Err(io::Error::other("falha simulada: sync"));
    }
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)?
        .sync_all()
}

/// Grava no disco a entrada da pasta (a renomeação), onde o sistema deixa abrir a pasta para isso. No Windows a
/// pasta não abre como arquivo: fica a renomeação que o sistema já fez (o TS também ignora o erro).
pub fn sync_dir(dir: &Path) {
    let dir = if dir.as_os_str().is_empty() {
        Path::new(".")
    } else {
        dir
    };
    if let Ok(f) = fs::File::open(dir) {
        let _ = f.sync_all();
    }
}

/// Os erros em que o TS tenta de novo: `EPERM`, `EBUSY` e `EACCES` do libuv. No Windows, os códigos do sistema
/// que o libuv traduz para eles: acesso negado (5) e privilégio ausente (1314) → `EPERM`; arquivo em uso por outro
/// processo (32), ocupado (170, 231) → `EBUSY`; 998, 10013, 740 e 1920 → `EACCES`.
fn retriable(e: &io::Error) -> bool {
    match e.raw_os_error() {
        Some(code) if cfg!(windows) => {
            matches!(code, 5 | 1314 | 32 | 170 | 231 | 998 | 10013 | 740 | 1920)
        }
        // EPERM, EACCES e EBUSY têm os mesmos números no Linux e no macOS.
        Some(code) => matches!(code, 1 | 13 | 16),
        None => false,
    }
}

/// A renomeação do `renameSync` do Node no Windows: o libuv chama `MoveFileExW(de, para,
/// MOVEFILE_REPLACE_EXISTING)` e nada mais. O `std::fs::rename` do Rust chama o mesmo, mas, se ele falha com acesso
/// negado (5), tenta de novo com a semântica POSIX (`FileRenameInfoEx`), que substitui um destino aberto por outro
/// programa com `FILE_SHARE_DELETE` (um antivírus, o indexador, outro processo do Node). Aí o Rust trocaria o banco
/// vivo onde o TS recusa (EPERM, cinco tentativas e a volta da cópia de segurança). Por isso aqui é a chamada do
/// libuv, sem o segundo passo: o mesmo desfecho em todos os casos (destino aberto com ou sem `FILE_SHARE_DELETE`,
/// somente leitura, pasta, outro disco).
#[cfg(windows)]
fn os_rename(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    // O caminho vai como o `fs` do Node o entrega ao libuv: `path.toNamespacedPath` (resolvido e com `\\?\`). Sem
    // isso, um caminho de 260 ou mais unidades falharia (o executável não declara `longPathAware`) e um nome
    // terminado em ponto ou espaço perderia o ponto ou o espaço.
    let wide = |p: &Path| -> io::Result<Vec<u16>> {
        let raw: Vec<u16> = p.as_os_str().encode_wide().collect();
        let mut v = js_path::win32_to_namespaced_path(&raw, &node_resolve(p));
        if v.contains(&0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "caminho com um caractere nulo",
            ));
        }
        v.push(0);
        Ok(v)
    };
    let (from, to) = (wide(from)?, wide(to)?);
    // SAFETY: dois textos UTF-16 terminados em zero, vivos durante a chamada; a função só os lê. É o único bloco
    // `unsafe` do `grao-data` fora dos testes; a casca tem mais dois (`MessageBoxW` em `shell/dialogs.rs` e
    // `DwmSetWindowAttribute` em `shell/title_bar.rs`).
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_REPLACE_EXISTING) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(windows))]
fn os_rename(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)
}

/// Quantas vezes `rename_retrying` tenta, no máximo.
pub const RENAME_ATTEMPTS: usize = 5;
/// A espera entre duas tentativas.
pub const RENAME_DELAY: Duration = Duration::from_millis(100);

/// No Windows um antivírus ou o indexador às vezes segura o arquivo por um instante: tenta de novo, até
/// [`RENAME_ATTEMPTS`] vezes com [`RENAME_DELAY`] entre elas, só para permissão negada ou arquivo ocupado.
pub fn rename_retrying(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempt = 0;
    loop {
        let r = if failpoint::hit("rename") {
            Err(io::Error::from_raw_os_error(if cfg!(windows) {
                32
            } else {
                16
            }))
        } else {
            os_rename(from, to)
        };
        match r {
            Ok(()) => return Ok(()),
            Err(e) => {
                if attempt + 1 >= RENAME_ATTEMPTS || !retriable(&e) {
                    return Err(e);
                }
                failpoint::pause(RENAME_DELAY);
            }
        }
        attempt += 1;
    }
}

/// Pontos de falha dos testes, por fio: `fail(op, after)` faz a chamada `op` de número `after` (contando do zero)
/// e as seguintes falharem; `fail_times` limita quantas falham. `op`: `"rename"` (uma tentativa de renomear),
/// `"sync"` ([`sync_file`]) e `"check"` (a segunda conferência do destino em [`write_via`], que passa a vê-lo
/// ocupado). A importação e a recuperação (`backup::import`, `backup::recover`) acrescentam os delas. Só existe em
/// teste: fora dele, `hit` é sempre `false` e `pause` é só o `sleep`.
///
/// As esperas entre tentativas passam por [`failpoint::pause`]: em teste ela registra cada espera ([`pauses`]) e
/// chama a ação de [`on_pause`] (com o número da espera, do zero) antes de dormir, para um teste soltar um arquivo
/// num ponto exato em vez de depender do relógio.
///
/// [`pauses`]: failpoint::pauses
/// [`on_pause`]: failpoint::on_pause
#[cfg(test)]
pub mod failpoint {
    use std::cell::RefCell;
    use std::time::Duration;

    type PauseAction = Box<dyn FnMut(usize)>;

    thread_local! {
        static PAUSES: RefCell<Vec<Duration>> = const { RefCell::new(Vec::new()) };
        static ON_PAUSE: RefCell<Option<PauseAction>> = const { RefCell::new(None) };
    }

    /// As esperas desde o último [`fail`]/[`fail_times`]/[`clear`] (ou desde o começo do fio).
    pub fn pauses() -> Vec<Duration> {
        PAUSES.with(|p| p.borrow().clone())
    }

    /// `action(n)` roda antes da espera `n` (do zero), até o próximo [`clear`].
    pub fn on_pause(action: impl FnMut(usize) + 'static) {
        ON_PAUSE.with(|a| *a.borrow_mut() = Some(Box::new(action)));
    }

    pub(crate) fn pause(d: Duration) {
        let n = PAUSES.with(|p| {
            let mut p = p.borrow_mut();
            p.push(d);
            p.len() - 1
        });
        ON_PAUSE.with(|a| {
            if let Some(action) = a.borrow_mut().as_mut() {
                action(n);
            }
        });
        std::thread::sleep(d);
    }

    struct Rule {
        op: &'static str,
        after: usize,
        times: usize,
        seen: usize,
    }

    thread_local! {
        static RULES: RefCell<Vec<Rule>> = const { RefCell::new(Vec::new()) };
    }

    pub fn fail(op: &'static str, after: usize) {
        fail_times(op, after, usize::MAX);
    }

    pub fn fail_times(op: &'static str, after: usize, times: usize) {
        PAUSES.with(|p| p.borrow_mut().clear());
        RULES.with(|r| {
            let mut r = r.borrow_mut();
            r.retain(|x| x.op != op);
            r.push(Rule {
                op,
                after,
                times,
                seen: 0,
            });
        });
    }

    /// Quantas chamadas `op` passaram pelo ponto desde o `fail`.
    pub fn calls(op: &str) -> usize {
        RULES.with(|r| r.borrow().iter().find(|x| x.op == op).map_or(0, |x| x.seen))
    }

    pub fn clear() {
        RULES.with(|r| r.borrow_mut().clear());
        PAUSES.with(|p| p.borrow_mut().clear());
        ON_PAUSE.with(|a| *a.borrow_mut() = None);
    }

    pub(crate) fn hit(op: &str) -> bool {
        RULES.with(|r| {
            let mut r = r.borrow_mut();
            let Some(rule) = r.iter_mut().find(|x| x.op == op) else {
                return false;
            };
            let n = rule.seen;
            rule.seen += 1;
            n >= rule.after && n - rule.after < rule.times
        })
    }
}

#[cfg(not(test))]
pub(crate) mod failpoint {
    #[inline(always)]
    pub(crate) fn hit(_op: &str) -> bool {
        false
    }

    #[inline(always)]
    pub(crate) fn pause(d: std::time::Duration) {
        std::thread::sleep(d);
    }
}
