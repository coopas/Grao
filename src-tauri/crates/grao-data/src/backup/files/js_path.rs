//! O que `files.ts` usa do Node para caminhos, portado sobre texto UTF-16 (a string do JavaScript):
//! `path.win32.resolve`, `path.win32.relative`, `path.win32.isAbsolute`, `path.posix.resolve` (de `lib/path.js`
//! do Node 24), o `toLowerCase` do JS, a codificação de `pathToFileURL` e a de `encodeURIComponent`, mais o que
//! o analisador de URL (WHATWG) faz com os segmentos `.` e `..` de uma URL `file:`.
//!
//! As funções recebem o diretório atual (e, no Windows, o de cada unidade) de fora, para os testes darem os
//! mesmos resultados do Node em qualquer máquina.

const BACK: u16 = b'\\' as u16;
const SLASH: u16 = b'/' as u16;
const DOT: u16 = b'.' as u16;
const COLON: u16 = b':' as u16;

/// O texto em UTF-16, como a string do JS.
pub fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn is_sep_win(c: u16) -> bool {
    c == SLASH || c == BACK
}

fn is_sep_posix(c: u16) -> bool {
    c == SLASH
}

fn is_device_root(c: u16) -> bool {
    (u16::from(b'A')..=u16::from(b'Z')).contains(&c)
        || (u16::from(b'a')..=u16::from(b'z')).contains(&c)
}

/// `String.prototype.toLowerCase` (sem localidade). Texto válido passa pelo `str::to_lowercase`, que trata o
/// sigma final como o JS; uma meia de par sozinha fica como está (o JS também a deixa).
pub fn js_lower(s: &[u16]) -> Vec<u16> {
    match String::from_utf16(s) {
        Ok(t) => units(&t.to_lowercase()),
        Err(_) => {
            let mut out = Vec::with_capacity(s.len());
            for r in char::decode_utf16(s.iter().copied()) {
                match r {
                    Ok(c) => {
                        let mut buf = [0u16; 2];
                        for l in c.to_lowercase() {
                            out.extend_from_slice(l.encode_utf16(&mut buf));
                        }
                    }
                    Err(e) => out.push(e.unpaired_surrogate()),
                }
            }
            out
        }
    }
}

/// `normalizeString` de `lib/path.js`: resolve `.` e `..` num caminho sem raiz.
fn normalize_string(
    path: &[u16],
    allow_above_root: bool,
    sep: u16,
    is_sep: fn(u16) -> bool,
) -> Vec<u16> {
    let mut res: Vec<u16> = Vec::new();
    let mut last_segment_length: usize = 0;
    let mut last_slash: isize = -1;
    let mut dots: i32 = 0;
    let mut code: u16 = 0;
    let len = path.len();
    let mut i = 0usize;
    while i <= len {
        if i < len {
            code = path[i];
        } else if is_sep(code) {
            break;
        } else {
            code = SLASH;
        }
        if is_sep(code) {
            if last_slash == i as isize - 1 || dots == 1 {
                // nada
            } else if dots == 2 {
                if res.len() < 2
                    || last_segment_length != 2
                    || res[res.len() - 1] != DOT
                    || res[res.len() - 2] != DOT
                {
                    if res.len() > 2 {
                        // `lastSlashIndex = res.length - lastSegmentLength - 1`: -1 quando só há um segmento.
                        match res.len().checked_sub(last_segment_length + 1) {
                            None => {
                                res.clear();
                                last_segment_length = 0;
                            }
                            Some(cut) => {
                                res.truncate(cut);
                                last_segment_length = match res.iter().rposition(|&c| c == sep) {
                                    Some(p) => res.len() - 1 - p,
                                    None => res.len(), // `res.length - 1 - (-1)`
                                };
                            }
                        }
                        last_slash = i as isize;
                        dots = 0;
                        i += 1;
                        continue;
                    } else if !res.is_empty() {
                        res.clear();
                        last_segment_length = 0;
                        last_slash = i as isize;
                        dots = 0;
                        i += 1;
                        continue;
                    }
                }
                if allow_above_root {
                    if res.is_empty() {
                        res.extend_from_slice(&[DOT, DOT]);
                    } else {
                        res.extend_from_slice(&[sep, DOT, DOT]);
                    }
                    last_segment_length = 2;
                }
            } else {
                let start = (last_slash + 1) as usize;
                if !res.is_empty() {
                    res.push(sep);
                }
                res.extend_from_slice(&path[start..i]);
                last_segment_length = i - start;
            }
            last_slash = i as isize;
            dots = 0;
        } else if code == DOT && dots != -1 {
            dots += 1;
        } else {
            dots = -1;
        }
        i += 1;
    }
    res
}

fn eq_lower(a: &[u16], b: &[u16]) -> bool {
    js_lower(a) == js_lower(b)
}

/// `path.win32.resolve(path)` com um argumento. `cwd` é o `process.cwd()`; `drive_cwd(d)` é o
/// `process.env['=' + d]` (o diretório atual guardado para a unidade `d`, como `C:`).
pub fn win32_resolve(
    path: &[u16],
    cwd: &[u16],
    drive_cwd: &dyn Fn(&[u16]) -> Option<Vec<u16>>,
) -> Vec<u16> {
    let mut resolved_device: Vec<u16> = Vec::new();
    let mut resolved_tail: Vec<u16> = Vec::new();
    let mut resolved_absolute = false;

    for i in [0i32, -1] {
        let p: Vec<u16> = if i >= 0 {
            if path.is_empty() {
                continue;
            }
            path.to_vec()
        } else if resolved_device.is_empty() {
            let p = cwd.to_vec();
            // Atalho do Node para '' e '.' quando o cwd começa com separador.
            if (path.is_empty() || path == [DOT]) && p.first().is_some_and(|&c| is_sep_win(c)) {
                return p;
            }
            p
        } else {
            // `process.env['=C:'] || process.cwd()`: texto vazio também cai no cwd.
            let mut p = drive_cwd(&resolved_device)
                .filter(|d| !d.is_empty())
                .unwrap_or_else(|| cwd.to_vec());
            let head = &p[..p.len().min(2)];
            if !eq_lower(head, &resolved_device) && p.get(2) == Some(&BACK) {
                p = resolved_device.clone();
                p.push(BACK);
            }
            p
        };

        let len = p.len();
        let mut root_end = 0usize;
        let mut device: Vec<u16> = Vec::new();
        let mut is_absolute = false;
        // `charCodeAt(0)` de um texto vazio (o diretório atual não se lê) é NaN no JS: nem separador nem letra de
        // unidade, e o Node segue sem raiz. Aqui 0, que também não é nenhum dos dois (e `p[1]` só é lido quando
        // `code` é um deles).
        let code = p.first().copied().unwrap_or(0);

        if len == 1 {
            if is_sep_win(code) {
                root_end = 1;
                is_absolute = true;
            }
        } else if is_sep_win(code) {
            is_absolute = true;
            if is_sep_win(p[1]) {
                let mut j = 2;
                let mut last = j;
                while j < len && !is_sep_win(p[j]) {
                    j += 1;
                }
                if j < len && j != last {
                    let first_part = p[last..j].to_vec();
                    last = j;
                    while j < len && is_sep_win(p[j]) {
                        j += 1;
                    }
                    if j < len && j != last {
                        last = j;
                        while j < len && !is_sep_win(p[j]) {
                            j += 1;
                        }
                        if j == len || j != last {
                            if first_part != [DOT] && first_part != units("?") {
                                device = vec![BACK, BACK];
                                device.extend_from_slice(&first_part);
                                device.push(BACK);
                                device.extend_from_slice(&p[last..j]);
                                root_end = j;
                            } else {
                                device = vec![BACK, BACK];
                                device.extend_from_slice(&first_part);
                                root_end = 4;
                            }
                        }
                    }
                }
            } else {
                root_end = 1;
            }
        } else if is_device_root(code) && p[1] == COLON {
            device = p[..2].to_vec();
            root_end = 2;
            if len > 2 && is_sep_win(p[2]) {
                is_absolute = true;
                root_end = 3;
            }
        }

        if !device.is_empty() {
            if !resolved_device.is_empty() {
                if !eq_lower(&device, &resolved_device) {
                    continue;
                }
            } else {
                resolved_device = device;
            }
        }

        if resolved_absolute {
            if !resolved_device.is_empty() {
                break;
            }
        } else {
            let mut tail = p[root_end.min(len)..].to_vec();
            tail.push(BACK);
            tail.extend_from_slice(&resolved_tail);
            resolved_tail = tail;
            resolved_absolute = is_absolute;
            if is_absolute && !resolved_device.is_empty() {
                break;
            }
        }
    }

    let tail = normalize_string(&resolved_tail, !resolved_absolute, BACK, is_sep_win);
    let mut out = resolved_device;
    if resolved_absolute {
        out.push(BACK);
        out.extend_from_slice(&tail);
        out
    } else {
        out.extend_from_slice(&tail);
        if out.is_empty() {
            vec![DOT]
        } else {
            out
        }
    }
}

/// `path.win32.toNamespacedPath(path)` do Node 24 (o que o `fs` faz com o caminho antes de chamar o Windows), com
/// `resolved` = `win32.resolve(path)` já feito por quem chama: vazio fica vazio; resolvido com até 2 unidades volta o
/// caminho como veio; `\\servidor\…` vira `\\?\UNC\servidor\…`; `X:\…` vira `\\?\X:\…`; o resto (`\\?\…`, `\\.\…`)
/// volta resolvido.
pub fn win32_to_namespaced_path(path: &[u16], resolved: &[u16]) -> Vec<u16> {
    if path.is_empty() {
        return Vec::new();
    }
    if resolved.len() <= 2 {
        return path.to_vec();
    }
    let back = u16::from(b'\\');
    if resolved[0] == back {
        if resolved[1] == back {
            let code = resolved[2];
            if code != u16::from(b'?') && code != DOT {
                let mut out = units(r"\\?\UNC\");
                out.extend_from_slice(&resolved[2..]);
                return out;
            }
        }
    } else if is_device_root(resolved[0]) && resolved[1] == u16::from(b':') && resolved[2] == back {
        let mut out = units(r"\\?\");
        out.extend_from_slice(resolved);
        return out;
    }
    resolved.to_vec()
}

/// `path.posix.resolve(path)` com um argumento.
pub fn posix_resolve(path: &[u16], cwd: &[u16]) -> Vec<u16> {
    if (path.is_empty() || path == [DOT]) && cwd.first() == Some(&SLASH) {
        return cwd.to_vec();
    }
    let mut resolved: Vec<u16> = Vec::new();
    let mut absolute = false;
    if !path.is_empty() {
        resolved = path.to_vec();
        resolved.push(SLASH);
        absolute = path[0] == SLASH;
    }
    if !absolute {
        let mut r = cwd.to_vec();
        r.push(SLASH);
        r.extend_from_slice(&resolved);
        resolved = r;
        absolute = cwd.first() == Some(&SLASH);
    }
    let norm = normalize_string(&resolved, !absolute, SLASH, is_sep_posix);
    if absolute {
        let mut out = vec![SLASH];
        out.extend_from_slice(&norm);
        out
    } else if norm.is_empty() {
        vec![DOT]
    } else {
        norm
    }
}

/// `path.win32.isAbsolute`.
pub fn win32_is_absolute(path: &[u16]) -> bool {
    let len = path.len();
    if len == 0 {
        return false;
    }
    let code = path[0];
    is_sep_win(code) || (len > 2 && is_device_root(code) && path[1] == COLON && is_sep_win(path[2]))
}

fn split_back(s: &[u16]) -> Vec<&[u16]> {
    s.split(|&c| c == BACK).collect()
}

/// `path.win32.relative(from, to)`, com os dois já resolvidos por quem chama (`win32_resolve` de um caminho
/// absoluto não depende do diretório atual; o `resolve` de dentro do Node devolve o mesmo texto).
pub fn win32_relative(from_orig: &[u16], to_orig: &[u16]) -> Vec<u16> {
    if from_orig == to_orig {
        return Vec::new();
    }
    let from = js_lower(from_orig);
    let to = js_lower(to_orig);
    if from == to {
        return Vec::new();
    }

    if from_orig.len() != from.len() || to_orig.len() != to.len() {
        let mut from_split = split_back(from_orig);
        let mut to_split = split_back(to_orig);
        if from_split.last().is_some_and(|s| s.is_empty()) {
            from_split.pop();
        }
        if to_split.last().is_some_and(|s| s.is_empty()) {
            to_split.pop();
        }
        let from_len = from_split.len();
        let to_len = to_split.len();
        let length = from_len.min(to_len);
        let mut i = 0;
        while i < length {
            if js_lower(from_split[i]) != js_lower(to_split[i]) {
                break;
            }
            i += 1;
        }
        if i == 0 {
            return to_orig.to_vec();
        } else if i == length {
            if to_len > length {
                return to_split[i..].join(&BACK);
            }
            if from_len > length {
                let mut out = units(&"..\\".repeat(from_len - 1 - i));
                out.extend_from_slice(&units(".."));
                return out;
            }
            return Vec::new();
        }
        let mut out = units(&"..\\".repeat(from_len - i));
        out.extend(to_split[i..].join(&BACK));
        return out;
    }

    let mut from_start = 0;
    while from_start < from.len() && from[from_start] == BACK {
        from_start += 1;
    }
    let mut from_end = from.len();
    while from_end > from_start + 1 && from[from_end - 1] == BACK {
        from_end -= 1;
    }
    let from_len = from_end - from_start;

    let mut to_start = 0;
    while to_start < to.len() && to[to_start] == BACK {
        to_start += 1;
    }
    let mut to_end = to.len();
    while to_end > to_start + 1 && to[to_end - 1] == BACK {
        to_end -= 1;
    }
    let to_len = to_end - to_start;

    let length = from_len.min(to_len);
    let mut last_common_sep: isize = -1;
    let mut i = 0usize;
    while i < length {
        let from_code = from[from_start + i];
        if from_code != to[to_start + i] {
            break;
        } else if from_code == BACK {
            last_common_sep = i as isize;
        }
        i += 1;
    }

    if i != length {
        if last_common_sep == -1 {
            return to_orig.to_vec();
        }
    } else {
        if to_len > length {
            if to[to_start + i] == BACK {
                return to_orig[to_start + i + 1..].to_vec();
            }
            if i == 2 {
                return to_orig[to_start + i..].to_vec();
            }
        }
        if from_len > length {
            if from[from_start + i] == BACK {
                last_common_sep = i as isize;
            } else if i == 2 {
                last_common_sep = 3;
            }
        }
        if last_common_sep == -1 {
            last_common_sep = 0;
        }
    }

    let mut out: Vec<u16> = Vec::new();
    let mut k = from_start + last_common_sep as usize + 1;
    while k <= from_end {
        if k == from_end || from[k] == BACK {
            if out.is_empty() {
                out.extend_from_slice(&units(".."));
            } else {
                out.extend_from_slice(&units("\\.."));
            }
        }
        k += 1;
    }

    let mut to_start = to_start + last_common_sep as usize;
    if !out.is_empty() {
        out.extend_from_slice(&to_orig[to_start..to_end]);
        return out;
    }
    if to_orig.get(to_start) == Some(&BACK) {
        to_start += 1;
    }
    to_orig[to_start..to_end].to_vec()
}

/// Escreve `%XX` (hex maiúsculo) de cada byte UTF-8 de `c`.
fn percent(out: &mut String, c: char) {
    let mut buf = [0u8; 4];
    for b in c.encode_utf8(&mut buf).bytes() {
        out.push_str(&format!("%{b:02X}"));
    }
}

/// Os caracteres de um caminho que a `pathToFileURL` do Node 24 transforma em `%XX`: os da tabela do Node
/// (`\0`, TAB, LF, CR, espaço, `"`, `#`, `%`, `?`, `[`, `]`, `^`, `|`, `~` e, fora do Windows, `\`) mais os
/// do conjunto de caminho do WHATWG que o `pathname` aplica (controles C0, `<`, `>`, `` ` ``, `{`, `}`, DEL e
/// tudo acima de U+007E). No Windows, `\` vira `/`. Uma meia de par sozinha vira U+FFFD (a URL é USVString).
pub fn file_url_path(path: &[u16], windows: bool) -> String {
    let mut out = String::new();
    for r in char::decode_utf16(path.iter().copied()) {
        let c = r.unwrap_or(char::REPLACEMENT_CHARACTER);
        match c {
            '\\' if windows => out.push('/'),
            '\\' => out.push_str("%5C"),
            ' ' | '"' | '#' | '%' | '?' | '[' | ']' | '^' | '|' | '~' | '<' | '>' | '`' | '{'
            | '}' => percent(&mut out, c),
            c if (c as u32) < 0x20 || (c as u32) > 0x7E => percent(&mut out, c),
            c => out.push(c),
        }
    }
    out
}

/// `encodeURIComponent`: `None` onde o JS lança (`URIError`, meia de par sozinha).
pub fn encode_uri_component(s: &[u16]) -> Option<String> {
    let mut out = String::new();
    for r in char::decode_utf16(s.iter().copied()) {
        let c = r.ok()?;
        if c.is_ascii_alphanumeric() || "-_.!~*'()".contains(c) {
            out.push(c);
        } else {
            percent(&mut out, c);
        }
    }
    Some(out)
}

/// Os segmentos de caminho de uma URL `file:` depois do analisador WHATWG: `.` some, `..` tira o anterior; no
/// fim do caminho os dois deixam um segmento vazio (a URL termina em `/`). Os segmentos já vêm codificados por
/// `encodeURIComponent`, então só `.` e `..` literais são segmentos de ponto e nenhum parece letra de unidade.
pub fn url_path_segments(segments: &[String]) -> Vec<String> {
    let mut path: Vec<String> = Vec::new();
    let n = segments.len();
    for (k, s) in segments.iter().enumerate() {
        let last = k + 1 == n;
        if s == ".." {
            path.pop();
            if last {
                path.push(String::new());
            }
        } else if s == "." {
            if last {
                path.push(String::new());
            }
        } else {
            path.push(s.clone());
        }
    }
    path
}
