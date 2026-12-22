//! O formato dos argumentos de cada ferramenta: um JSON Schema pequeno, montado aqui e conferido aqui. Campo com
//! nome errado é recusado em vez de ignorado: a IA que escreve `amount` no lugar de `amountReais` fica sabendo.

use serde_json::{json, Map, Value};

/// O caminho de um campo dentro de outro (`items[0].amountReais`).
pub fn join(path: &str, key: &str) -> String {
    if path.is_empty() {
        key.to_string()
    } else {
        format!("{path}.{key}")
    }
}

/// Um campo do objeto: o nome, o formato e se é obrigatório.
pub type Field = (&'static str, Value, bool);

pub fn required(name: &'static str, schema: Value) -> Field {
    (name, schema, true)
}

pub fn optional(name: &'static str, schema: Value) -> Field {
    (name, schema, false)
}

pub fn object(fields: Vec<Field>) -> Value {
    let needed: Vec<&str> = fields.iter().filter(|f| f.2).map(|f| f.0).collect();
    let mut out = json!({ "type": "object", "additionalProperties": false });
    if !needed.is_empty() {
        out["required"] = json!(needed);
    }
    out["properties"] = Value::Object(
        fields
            .into_iter()
            .map(|(name, schema, _)| (name.to_string(), schema))
            .collect::<Map<_, _>>(),
    );
    out
}

pub fn text(about: &str) -> Value {
    json!({ "type": "string", "description": about })
}

pub fn integer(about: &str) -> Value {
    json!({ "type": "integer", "description": about })
}

pub fn between(about: &str, min: i64, max: i64) -> Value {
    json!({ "type": "integer", "description": about, "minimum": min, "maximum": max })
}

pub fn boolean(about: &str) -> Value {
    json!({ "type": "boolean", "description": about })
}

pub fn one_of(about: &str, options: &[&str]) -> Value {
    json!({ "type": "string", "description": about, "enum": options })
}

pub fn date(about: &str) -> Value {
    text(&format!("{about} (AAAA-MM-DD)"))
}

pub fn month(about: &str) -> Value {
    text(&format!("{about} (AAAA-MM)"))
}

pub fn money(about: &str) -> Value {
    json!({ "type": ["string", "number"], "description": format!("{about}, em reais (\"1234.56\")") })
}

pub fn percent(about: &str) -> Value {
    json!({ "type": ["string", "number"], "description": format!("{about}, em por cento (\"0.85\")") })
}

pub fn list(about: &str, items: Value, min: usize, max: usize) -> Value {
    json!({ "type": "array", "description": about, "items": items, "minItems": min, "maxItems": max })
}

/// O mesmo formato, aceitando também `null`.
pub fn nullable(mut schema: Value) -> Value {
    let mut kinds = match schema["type"].take() {
        Value::Array(kinds) => kinds,
        one => vec![one],
    };
    kinds.push(json!("null"));
    schema["type"] = Value::Array(kinds);
    if let Some(options) = schema.get_mut("enum").and_then(Value::as_array_mut) {
        options.push(Value::Null);
    }
    schema
}

fn is_kind(kind: &str, v: &Value) -> bool {
    match kind {
        "object" => v.is_object(),
        "array" => v.is_array(),
        "string" => v.is_string(),
        "boolean" => v.is_boolean(),
        "null" => v.is_null(),
        "integer" => v.is_i64(),
        "number" => v.is_number(),
        _ => false,
    }
}

fn kind_name(kind: &str) -> &str {
    match kind {
        "object" => "objeto",
        "array" => "lista",
        "string" => "texto",
        "boolean" => "true ou false",
        "integer" => "número inteiro",
        "number" => "número",
        other => other,
    }
}

/// Confere `v` contra `schema`; `Err` é a frase com o caminho do que está errado.
pub fn check(schema: &Value, v: &Value, path: &str) -> Result<(), String> {
    let here = if path.is_empty() { "argumentos" } else { path };
    let kinds: Vec<&str> = match &schema["type"] {
        Value::Array(kinds) => kinds.iter().filter_map(Value::as_str).collect(),
        one => one.as_str().into_iter().collect(),
    };
    if !kinds.iter().any(|k| is_kind(k, v)) {
        let names: Vec<&str> = kinds.iter().map(|k| kind_name(k)).collect();
        return Err(format!("{here}: precisa ser {}.", names.join(" ou ")));
    }
    if let Some(options) = schema["enum"].as_array() {
        if !options.contains(v) {
            let names: Vec<String> = options.iter().map(Value::to_string).collect();
            return Err(format!(
                "{here}: precisa ser um destes: {}.",
                names.join(", ")
            ));
        }
    }
    if let Some(n) = v.as_i64() {
        let low = schema["minimum"].as_i64().is_some_and(|min| n < min);
        let high = schema["maximum"].as_i64().is_some_and(|max| n > max);
        if low || high {
            return Err(format!(
                "{here}: precisa ser de {} a {}.",
                schema["minimum"], schema["maximum"]
            ));
        }
    }
    match v {
        Value::Array(items) if schema["items"].is_object() => {
            let (min, max) = (&schema["minItems"], &schema["maxItems"]);
            let n = items.len() as u64;
            if min.as_u64().is_some_and(|m| n < m) || max.as_u64().is_some_and(|m| n > m) {
                return Err(format!("{here}: precisa ter de {min} a {max} itens."));
            }
            for (i, item) in items.iter().enumerate() {
                check(&schema["items"], item, &format!("{path}[{i}]"))?;
            }
        }
        Value::Object(fields) => {
            let Some(known) = schema["properties"].as_object() else {
                return Ok(());
            };
            for key in fields.keys() {
                if !known.contains_key(key) {
                    let names: Vec<&str> = known.keys().map(String::as_str).collect();
                    return Err(format!(
                        "{}: campo desconhecido. Os campos aceitos são: {}.",
                        join(path, key),
                        names.join(", ")
                    ));
                }
            }
            for key in schema["required"].as_array().into_iter().flatten() {
                let key = key.as_str().unwrap_or_default();
                if !fields.contains_key(key) {
                    return Err(format!("{}: campo obrigatório.", join(path, key)));
                }
            }
            for (key, value) in fields {
                check(&known[key], value, &join(path, key))?;
            }
        }
        _ => {}
    }
    Ok(())
}
