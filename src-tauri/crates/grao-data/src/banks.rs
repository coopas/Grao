//! Os logos dos bancos (Configurações › Bancos). A lista vem de `src/shared/bank-list.json`, a mesma do TS: cada
//! banco tem um `id` (o que a conta grava em `accounts.bank` e o cartão em `bancos/<id>`) e o caminho do arquivo no
//! repositório Tgentil/Bancos-em-SVG. Os logos nunca vêm no app: a casca os baixa para `<pasta de dados>/bancos/`
//! quando o dono pede (`shell/banks.rs`), e aqui só se lê e se confere o que está lá.
//!
//! Um SVG vindo da rede é conferido ao gravar e de novo ao ler ([`check_svg`]): a tela o mostra num `<img>` (onde
//! nada roda), mas um arquivo que tenha script, evento ou `foreignObject` nem chega até ela.

use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// A pasta dos logos dentro da pasta de dados.
pub const LOGOS_DIR: &str = "bancos";
/// O maior arquivo aceito.
pub const MAX_SVG: usize = 2_097_152;
/// Os canais de leitura (o celular também chama).
pub const BANK_CHANNELS: [&str; 2] = ["grao:banks.available", "grao:banks.logo"];

#[derive(Debug, Clone, Deserialize)]
pub struct Bank {
    pub id: String,
    pub name: String,
    pub path: String,
}

/// A lista, lida uma vez do JSON embutido.
pub fn banks() -> &'static [Bank] {
    static LIST: OnceLock<Vec<Bank>> = OnceLock::new();
    LIST.get_or_init(|| {
        serde_json::from_str(include_str!("../../../../src/shared/bank-list.json"))
            .expect("bank-list.json inválido")
    })
}

pub fn is_bank_id(id: &str) -> bool {
    banks().iter().any(|b| b.id == id)
}

/// O SVG pode ser mostrado: até [`MAX_SVG`], UTF-8, raiz `<svg` (depois de BOM, declaração, comentários e doctype),
/// sem `<script`, atributo de evento (`on…=`), `<foreignObject` nem `javascript:`.
pub fn check_svg(bytes: &[u8]) -> Result<(), &'static str> {
    if bytes.is_empty() || bytes.len() > MAX_SVG {
        return Err("tamanho");
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "texto")?;
    let low = text.to_ascii_lowercase();
    if !root_is_svg(&low) {
        return Err("raiz");
    }
    if low.contains("<script") || low.contains("<foreignobject") || low.contains("javascript:") {
        return Err("conteúdo");
    }
    if has_event_attribute(&low) {
        return Err("evento");
    }
    Ok(())
}

/// Pula BOM, espaços, `<?…?>`, `<!--…-->` e `<!…>` e confere que o primeiro elemento é `<svg`.
fn root_is_svg(low: &str) -> bool {
    let mut rest = low.trim_start_matches('\u{feff}');
    loop {
        rest = rest.trim_start();
        let skip = if rest.starts_with("<?") {
            rest.find("?>").map(|i| i + 2)
        } else if rest.starts_with("<!--") {
            rest.find("-->").map(|i| i + 3)
        } else if rest.starts_with("<!") {
            rest.find('>').map(|i| i + 1)
        } else {
            return rest.starts_with("<svg")
                && rest[4..]
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_whitespace() || c == '>' || c == '/');
        };
        match skip {
            Some(n) => rest = &rest[n..],
            None => return false,
        }
    }
}

/// Um atributo `on<letras>` seguido de `=` (com espaços opcionais), precedido de espaço.
fn has_event_attribute(low: &str) -> bool {
    let b = low.as_bytes();
    let mut i = 0;
    while i + 2 < b.len() {
        if b[i].is_ascii_whitespace() && b[i + 1] == b'o' && b[i + 2] == b'n' {
            let mut j = i + 3;
            let start = j;
            while j < b.len() && b[j].is_ascii_alphabetic() {
                j += 1;
            }
            if j > start {
                while j < b.len() && b[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < b.len() && b[j] == b'=' {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn logo_path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join(LOGOS_DIR).join(format!("{id}.svg"))
}

/// Os ids da lista cujo arquivo existe, na ordem da lista.
pub fn available(data_dir: &Path) -> Vec<String> {
    banks()
        .iter()
        .filter(|b| logo_path(data_dir, &b.id).is_file())
        .map(|b| b.id.clone())
        .collect()
}

/// O texto do SVG de um banco da lista, se o arquivo existe e passa em [`check_svg`].
pub fn logo(data_dir: &Path, id: &str) -> Option<String> {
    if !is_bank_id(id) {
        return None;
    }
    let bytes = std::fs::read(logo_path(data_dir, id)).ok()?;
    check_svg(&bytes).ok()?;
    String::from_utf8(bytes).ok()
}

/// Os canais de [`BANK_CHANNELS`] (simples: erro vira rejeição).
pub fn call(data_dir: &Path, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "grao:banks.available" => Ok(json!(available(data_dir))),
        "grao:banks.logo" => Ok(match args.first().and_then(Value::as_str) {
            Some(id) => json!(logo(data_dir, id)),
            None => Value::Null,
        }),
        _ => Err(format!("Canal desconhecido: {channel}")),
    }
}

#[cfg(test)]
mod tests;
