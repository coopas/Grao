//! O dinheiro na conversa com a IA: em reais, como texto decimal (`"1234.56"`), em vez dos centavos inteiros do app.
//!
//! Só o nome do campo decide: `amountCents` sai como `amountReais` (e `cents` como `reais`), e o rendimento em
//! centésimos de ponto percentual (`yieldBp`) sai como `yieldPercent` (`"0.85"`). Na entrada, o caminho de volta.

use serde_json::{Map, Number, Value};

/// O formato que as mensagens de recusa mostram.
const FORMAT: &str =
    "use reais com ponto e até 2 casas, sem separador de milhar (exemplo: \"1234.56\")";

/// O nome do campo para a IA, se ele guarda centésimos.
fn outside(key: &str) -> Option<String> {
    if key == "cents" {
        return Some("reais".into());
    }
    if let Some(stem) = key.strip_suffix("Cents") {
        return Some(format!("{stem}Reais"));
    }
    key.strip_suffix("Bp").map(|stem| format!("{stem}Percent"))
}

/// O nome do campo do app, se `key` é um valor em reais ou por cento.
fn inside(key: &str) -> Option<String> {
    if key == "reais" {
        return Some("cents".into());
    }
    if let Some(stem) = key.strip_suffix("Reais") {
        return Some(format!("{stem}Cents"));
    }
    key.strip_suffix("Percent").map(|stem| format!("{stem}Bp"))
}

/// `123456` → `"1234.56"`; negativo com o sinal na frente.
pub fn decimal(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    format!("{sign}{}.{:02}", abs / 100, abs % 100)
}

/// `123456` → `"R$ 1.234,56"`, para as frases que a pessoa lê.
pub fn brl(cents: i64) -> String {
    let abs = cents.unsigned_abs();
    let digits = (abs / 100).to_string();
    let mut whole = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            whole.push('.');
        }
        whole.push(c);
    }
    let sign = if cents < 0 { "-" } else { "" };
    format!("{sign}R$ {whole},{:02}", abs % 100)
}

/// `"1234.56"` → `123456`. Só dígitos, um sinal de menos na frente e um ponto com 1 ou 2 casas.
fn cents_of_text(text: &str) -> Option<i64> {
    let (negative, body) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (whole, fraction) = body.split_once('.').unwrap_or((body, "00"));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || !digits(fraction) || fraction.len() > 2 || whole.len() > 15 {
        return None;
    }
    let mut cents: i64 = fraction.parse().ok()?;
    if fraction.len() == 1 {
        cents *= 10;
    }
    let total = whole
        .parse::<i64>()
        .ok()?
        .checked_mul(100)?
        .checked_add(cents)?;
    Some(if negative { -total } else { total })
}

/// Um número JSON vale pelo texto mais curto dele (`12.5`), sem conta em ponto flutuante.
fn cents_of_number(n: &Number) -> Option<i64> {
    cents_of_text(&n.to_string())
}

/// Troca os centavos pelos reais em toda a resposta.
pub fn to_reais(value: Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.into_iter().map(to_reais).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .map(|(key, v)| match (outside(&key), v.as_i64()) {
                    (Some(name), Some(cents)) => (name, Value::String(decimal(cents))),
                    (Some(name), None) if v.is_null() => (name, v),
                    _ => (key, to_reais(v)),
                })
                .collect::<Map<_, _>>(),
        ),
        other => other,
    }
}

/// Troca os reais pelos centavos nos argumentos; `Err` é a frase com o caminho do campo recusado.
pub fn to_cents(value: Value, path: &str) -> Result<Value, String> {
    match value {
        Value::Array(items) => items
            .into_iter()
            .enumerate()
            .map(|(i, v)| to_cents(v, &format!("{path}[{i}]")))
            .collect::<Result<Vec<_>, _>>()
            .map(Value::Array),
        Value::Object(fields) => {
            let mut out = Map::new();
            for (key, v) in fields {
                let here = super::schema::join(path, &key);
                let Some(name) = inside(&key) else {
                    out.insert(key, to_cents(v, &here)?);
                    continue;
                };
                let cents = match &v {
                    Value::Null => {
                        out.insert(name, Value::Null);
                        continue;
                    }
                    Value::String(s) => cents_of_text(s.trim()),
                    Value::Number(n) => cents_of_number(n),
                    _ => None,
                };
                let cents = cents.ok_or_else(|| format!("{here}: {FORMAT}."))?;
                out.insert(name, Value::from(cents));
            }
            Ok(Value::Object(out))
        }
        other => Ok(other),
    }
}
