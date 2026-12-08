//! Porta de `src/main/db/schema.ts`: a forma do banco, comparada com a que as migrações do app dão a um banco
//! novo (em `:memory:`). Um arquivo com o carimbo e a versão do Grão mas outra forma não é um banco do Grão.
//!
//! Dois níveis:
//! - Estrutura ([`structure_problem`]): as tabelas (nem a mais, nem a menos), as colunas de cada uma (nome, tipo,
//!   NOT NULL, posição na chave primária), os índices criados pelas migrações (colunas, único, parcial) e nenhum
//!   gatilho nem visão. Restrições (CHECK, chaves estrangeiras, UNIQUE de tabela) ficam de fora: o texto delas
//!   mudou numa versão de desenvolvimento (cf61eab → 14c0988), e um banco desse intervalo é do Grão. É o que a
//!   abertura confere.
//! - Texto ([`schema_problem`]): o `sql` de cada objeto, normalizado, igual ao da referência.
//!
//! Objetos internos do SQLite que ficam de fora: as tabelas `sqlite_sequence`, `sqlite_stat1` e `sqlite_stat4` e
//! os índices automáticos `sqlite_autoindex_*`. Qualquer outro objeto com nome `sqlite_` conta, e é recusado.
//!
//! Tudo sobre `&rusqlite::Connection`, para servir também à conexão crua da abertura e da importação.

use crate::db::connection::Db;
use crate::db::migrate::{migrate, migrations, MigrateError, Migration};
use crate::db::read::{template_at, text_at};
use crate::shared::text::{is_js_space, js_slice, js_trim};
use rusqlite::Connection;
use std::cmp::Ordering;
use std::sync::OnceLock;

const INTERNAL_TABLES: [&str; 3] = ["sqlite_sequence", "sqlite_stat1", "sqlite_stat4"];

struct MasterRow {
    kind: String,
    name: String,
    tbl_name: String,
    sql: Option<String>,
}

fn is_internal(r: &MasterRow) -> bool {
    (r.kind == "table" && INTERNAL_TABLES.contains(&r.name.as_str()))
        || (r.kind == "index" && r.name.starts_with("sqlite_autoindex_"))
}

fn master(c: &Connection) -> rusqlite::Result<Vec<MasterRow>> {
    let mut stmt =
        c.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")?;
    let rows = stmt.query_map([], |r| {
        // Lidos como o node:sqlite: texto que não é UTF-8 vira U+FFFD em vez de erro.
        Ok(MasterRow {
            kind: template_at(r, 0)?,
            name: template_at(r, 1)?,
            tbl_name: template_at(r, 2)?,
            sql: text_at(r, 3)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        let r = r?;
        if !is_internal(&r) {
            out.push(r);
        }
    }
    Ok(out)
}

/// `\w` do JavaScript (sem a flag `u`): só ASCII.
fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `sql` sem diferenças que não mudam nada, como o `normalized` do TS:
/// `.replace(/"(\w+)"/g, '$1').replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1').trim()`.
pub fn normalized(sql: Option<&str>) -> String {
    let sql = sql.unwrap_or("");
    // 1. Aspas em nomes simples.
    let chars: Vec<char> = sql.chars().collect();
    let mut unquoted = String::with_capacity(sql.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '"' {
            let run = chars[i + 1..].iter().take_while(|&&c| is_word(c)).count();
            if run > 0 && chars.get(i + 1 + run) == Some(&'"') {
                unquoted.extend(&chars[i + 1..i + 1 + run]);
                i += run + 2;
                continue;
            }
        }
        unquoted.push(chars[i]);
        i += 1;
    }
    // 2. Cada sequência de espaços vira um espaço.
    let mut spaced = String::with_capacity(unquoted.len());
    let mut in_space = false;
    for c in unquoted.chars() {
        if is_js_space(c) {
            if !in_space {
                spaced.push(' ');
            }
            in_space = true;
        } else {
            spaced.push(c);
            in_space = false;
        }
    }
    // 3. Sem espaço em volta de `(`, `)` e `,`.
    let chars: Vec<char> = spaced.chars().collect();
    let punct = |c: Option<&char>| matches!(c, Some('(' | ')' | ','));
    let mut glued = String::with_capacity(spaced.len());
    for (k, &c) in chars.iter().enumerate() {
        if is_js_space(c) {
            let start = chars[..k]
                .iter()
                .rposition(|&p| !is_js_space(p))
                .map(|p| chars.get(p));
            let end = chars[k..]
                .iter()
                .position(|&p| !is_js_space(p))
                .map(|p| chars.get(k + p));
            if punct(start.flatten()) || punct(end.flatten()) {
                continue;
            }
        }
        glued.push(c);
    }
    // 4. `trim()`.
    js_trim(&glued).to_string()
}

/// `.replace(/^.*\bWHERE\b/i, '')`: tira tudo até o último `WHERE` (palavra inteira, sem caixa).
fn after_last_where(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let word_at = |k: usize| chars.get(k).is_some_and(|&c| is_word(c));
    let mut cut = None;
    for k in 0..chars.len() {
        let is_where = chars.len() - k >= 5
            && chars[k..k + 5]
                .iter()
                .zip("WHERE".chars())
                .all(|(a, b)| a.eq_ignore_ascii_case(&b));
        // `.` não pega quebra de linha; depois de `normalized` não sobra nenhuma.
        if is_where && (k == 0 || !word_at(k - 1)) && !word_at(k + 5) {
            cut = Some(k + 5);
        }
        if matches!(chars[k], '\n' | '\r' | '\u{2028}' | '\u{2029}') {
            break;
        }
    }
    match cut {
        Some(k) => chars[k..].iter().collect(),
        None => s.to_string(),
    }
}

/// Nome entre aspas para um PRAGMA (o nome vem do próprio arquivo, que pode ter sido mexido).
fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Comparação de texto do JavaScript (`<` e o `sort()` sem função): por unidade UTF-16.
pub(crate) fn js_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Retrato pelo texto: uma linha por objeto, em ordem.
pub fn schema_of(c: &Connection) -> rusqlite::Result<Vec<String>> {
    Ok(master(c)?
        .iter()
        .map(|r| {
            format!(
                "{} {} on {}: {}",
                r.kind,
                r.name,
                r.tbl_name,
                normalized(r.sql.as_deref())
            )
        })
        .collect())
}

/// Retrato pela estrutura: tabelas e colunas, índices das migrações, gatilhos e visões.
pub fn structure_of(c: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut out = Vec::new();
    for r in master(c)? {
        if r.kind == "table" {
            let mut stmt = c.prepare(&format!("PRAGMA table_xinfo({})", ident(&r.name)))?;
            let cols = stmt.query_map([], |row| {
                let name = template_at(row, "name")?;
                let kind = text_at(row, "type")?.unwrap_or_default();
                // Os números dos PRAGMAs são sempre inteiros.
                let notnull: i64 = row.get("notnull")?;
                let pk: i64 = row.get("pk")?;
                let hidden: i64 = row.get("hidden")?;
                let mut s = format!("{name} {}", kind.to_uppercase());
                if notnull != 0 {
                    s.push_str(" NOT NULL");
                }
                if pk != 0 {
                    s.push_str(&format!(" pk{pk}"));
                }
                if hidden != 0 {
                    s.push_str(&format!(" hidden{hidden}"));
                }
                Ok(s)
            })?;
            let cols = cols.collect::<rusqlite::Result<Vec<_>>>()?;
            out.push(format!("table {}: {}", r.name, cols.join(", ")));
        } else if r.kind == "index" {
            let mut stmt = c.prepare(&format!("PRAGMA index_list({})", ident(&r.tbl_name)))?;
            let list = stmt.query_map([], |row| {
                Ok((
                    text_at(row, "name")?,
                    row.get::<_, i64>("unique")?,
                    row.get::<_, i64>("partial")?,
                ))
            })?;
            let mut info = None;
            for item in list {
                let item = item?;
                if item.0.as_deref() == Some(r.name.as_str()) {
                    info = Some(item);
                    break;
                }
            }
            let mut stmt = c.prepare(&format!("PRAGMA index_xinfo({})", ident(&r.name)))?;
            let cols = stmt.query_map([], |row| {
                Ok((
                    text_at(row, "name")?,
                    row.get::<_, i64>("desc")?,
                    row.get::<_, i64>("key")?,
                ))
            })?;
            let mut names = Vec::new();
            for col in cols {
                let (name, desc, key) = col?;
                if key == 1 {
                    let name = name.unwrap_or_else(|| "<expr>".to_string());
                    names.push(if desc != 0 {
                        format!("{name} desc")
                    } else {
                        name
                    });
                }
            }
            let mut s = format!("index {} on {}({})", r.name, r.tbl_name, names.join(", "));
            if info.as_ref().is_some_and(|i| i.1 != 0) {
                s.push_str(" unique");
            }
            if info.as_ref().is_some_and(|i| i.2 != 0) {
                s.push_str(&format!(
                    " where {}",
                    after_last_where(&normalized(r.sql.as_deref()))
                ));
            }
            out.push(s);
        } else {
            // Gatilhos e visões não têm forma além do texto (e as migrações não criam nenhum).
            out.push(format!(
                "{} {} on {}: {}",
                r.kind,
                r.name,
                r.tbl_name,
                normalized(r.sql.as_deref())
            ));
        }
    }
    out.sort_by(|a, b| js_cmp(a, b));
    Ok(out)
}

struct Reference {
    text: Vec<String>,
    structure: Vec<String>,
}

/// A referência de uma lista: um `:memory:` migrado por ela. Falha como o `migrate` (lista inválida, migração
/// que falha) ou com o erro do SQLite.
fn build_reference(list: &[Migration]) -> Result<Reference, MigrateError> {
    let mem = Db::open_memory()?;
    migrate(&mem, list)?;
    let reference = Reference {
        text: schema_of(mem.conn())?,
        structure: structure_of(mem.conn())?,
    };
    // Banco em memória: nada a perder se o fechamento reclamar.
    let _ = mem.close();
    Ok(reference)
}

static REFERENCE: OnceLock<Reference> = OnceLock::new();

/// A referência das migrações do app, feita uma vez.
fn app_reference() -> Result<&'static Reference, MigrateError> {
    if let Some(r) = REFERENCE.get() {
        return Ok(r);
    }
    let built = build_reference(migrations())?;
    Ok(REFERENCE.get_or_init(|| built))
}

/// A forma pelo texto que as migrações do app dão a um banco novo (para os testes conferirem com o retrato
/// versionado; a produção passa por `app_reference`). `Err` se o SQLite falhar em memória: nunca uma lista vazia que
/// pareceria uma forma.
pub fn reference_schema() -> Result<&'static [String], MigrateError> {
    app_reference().map(|r| r.text.as_slice())
}

/// A forma pela estrutura que as migrações do app dão a um banco novo (idem).
pub fn reference_structure() -> Result<&'static [String], MigrateError> {
    app_reference().map(|r| r.structure.as_slice())
}

/// `[...new Set(list)]`: sem repetidos, na ordem da primeira vez.
fn dedup(list: &[String]) -> Vec<&String> {
    let mut out: Vec<&String> = Vec::new();
    for s in list {
        if !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

fn compare(expected_list: &[String], actual_list: &[String]) -> Option<String> {
    let expected = dedup(expected_list);
    let actual = dedup(actual_list);
    let missing: Vec<&String> = expected
        .iter()
        .copied()
        .filter(|s| !actual.contains(s))
        .collect();
    let extra: Vec<&String> = actual
        .iter()
        .copied()
        .filter(|s| !expected.contains(s))
        .collect();
    if missing.is_empty() && extra.is_empty() {
        return None;
    }
    let short = |list: &[&String]| {
        list.iter()
            .take(5)
            .map(|s| js_slice(s, 0, 160))
            .collect::<Vec<_>>()
            .join(" | ")
    };
    let mut parts = Vec::new();
    if !missing.is_empty() {
        parts.push(format!("faltando ou diferente: {}", short(&missing)));
    }
    if !extra.is_empty() {
        parts.push(format!("a mais ou diferente: {}", short(&extra)));
    }
    Some(parts.join("; "))
}

/// O texto do esquema difere da referência do app? Em texto para o log; `None` se igual.
/// `Err` só se a referência não puder ser feita (`MigrateError`) ou se ler o banco falhar (`MigrateError::Sqlite`).
pub fn schema_problem(c: &Connection) -> Result<Option<String>, MigrateError> {
    Ok(compare(&app_reference()?.text, &schema_of(c)?))
}

/// A estrutura difere da referência da lista dada (tabela, coluna, índice, gatilho ou visão)? `None` se igual.
/// `Err` se a lista não migra um banco vazio (`InvalidList`, `Failed`) ou se ler o banco falhar (`Sqlite`).
pub fn structure_problem(
    c: &Connection,
    list: &[Migration],
) -> Result<Option<String>, MigrateError> {
    let actual = structure_of(c)?;
    if std::ptr::eq(list, migrations()) {
        return Ok(compare(&app_reference()?.structure, &actual));
    }
    Ok(compare(&build_reference(list)?.structure, &actual))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalized_como_o_ts() {
        assert_eq!(
            normalized(Some("CREATE TABLE \"t\" (\n  a INT ,\n b \"x y\"  )\n")),
            "CREATE TABLE t(a INT,b \"x y\")"
        );
        assert_eq!(normalized(Some("  a  \u{a0}( b )  , c ")), "a(b),c");
        assert_eq!(normalized(None), "");
        // `"a""b"`: o JS casa `"a"` e depois `"b"`.
        assert_eq!(normalized(Some("\"\" \"a\"\"b\"")), "\"\" ab");
    }

    #[test]
    fn where_do_indice_parcial() {
        assert_eq!(
            after_last_where("CREATE INDEX i ON t(a)WHERE a IS NOT NULL"),
            " a IS NOT NULL"
        );
        assert_eq!(after_last_where("x where y WHERE z"), " z");
        assert_eq!(after_last_where("xWHERE y"), "xWHERE y");
        assert_eq!(after_last_where("sem nada"), "sem nada");
    }

    #[test]
    fn ordem_do_js_por_utf16() {
        assert_eq!(js_cmp("\u{FF5E}", "\u{1F600}"), Ordering::Greater);
        assert_eq!(js_cmp("a", "b"), Ordering::Less);
    }
}
