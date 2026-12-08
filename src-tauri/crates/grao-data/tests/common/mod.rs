//! Apoio dos testes de conformidade: lê os vetores dourados de `conformance/golden/`, decodifica as
//! codificações do gravador TS (`tests/conformance/record.ts`) e compara do jeito canônico.
//!
//! Formato de um vetor: `{"fn": "modulo.funcao", "args": [...], "result": ...}` ou, quando a função lançou,
//! `{"fn", "args", "threw": "RangeError: ..."}` (o `String(e)` do JavaScript). Codificações:
//! - `Set` → `{"$set": [...]}` (na ordem de inserção, que é a de percorrer);
//! - NaN e infinitos → `{"$num": "NaN" | "Infinity" | "-Infinity"}`;
//! - função passada como argumento → `{"$fn": {entrada: saída}}` (a tabela das respostas que ela deu);
//! - `undefined` no fim dos argumentos é cortado; chave com `undefined` some; resultado `undefined` → `null`.
//!
//! Uso: `run_golden("dates.json", |f, args| ...)`, em que o adaptador casa o nome da função, tira os
//! argumentos com [`arg`]/[`field`] (que devolvem `None` quando o valor não cabe no tipo Rust: o vetor é
//! pulado e contado) e devolve o resultado com [`ok`]. Função sem adaptador: [`unknown`] (falha, não pula).

// Cada binário de teste usa só uma parte do apoio.
#![allow(dead_code)]

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Map, Value};
use std::path::PathBuf;

/// O que o adaptador devolve: `None` = argumentos fora da assinatura Rust (pulado); `Err` = a função falhou
/// (comparado com `threw`).
pub type Outcome = Option<Result<Value, String>>;

/// `conformance/` na raiz do repositório.
pub fn conformance_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../conformance")
}

/// Os vetores de `conformance/golden/<file>`.
pub fn golden_vectors(file: &str) -> Vec<Value> {
    let path = conformance_dir().join("golden").join(file);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("não deu para ler {}: {e}", path.display()));
    match serde_json::from_str(&text) {
        Ok(Value::Array(list)) => list,
        Ok(_) => panic!("{file}: esperava uma lista de vetores"),
        Err(e) => panic!("{file}: JSON inválido: {e}"),
    }
}

/// Lê um JSON qualquer de `conformance/` (por exemplo `golden/messages.json`).
pub fn conformance_json(rel: &str) -> Value {
    let path = conformance_dir().join(rel);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("não deu para ler {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{rel}: JSON inválido: {e}"))
}

/// Igualdade canônica: objetos sem ordem de chaves, listas em ordem, números pelo valor (`1 == 1.0`).
pub fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => x == y,
        },
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| json_eq(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|w| json_eq(v, w)))
        }
        _ => a == b,
    }
}

/// Roda cada vetor de `conformance/golden/<file>`; `run` devolve `None` quando os argumentos não cabem na
/// assinatura Rust. Devolve quantos pulou. Falha (com o primeiro vetor divergente) se algum diverge.
pub fn run_golden(file: &str, run: impl Fn(&str, &[Value]) -> Outcome) -> usize {
    run_vectors(file, &golden_vectors(file), run)
}

/// O mesmo que [`run_golden`], sobre uma lista já lida (`name` só aparece nas mensagens).
pub fn run_vectors(
    name: &str,
    vectors: &[Value],
    run: impl Fn(&str, &[Value]) -> Outcome,
) -> usize {
    let mut skipped = 0;
    let mut wrong = 0;
    let mut first: Option<String> = None;
    for (i, v) in vectors.iter().enumerate() {
        let f = v
            .get("fn")
            .and_then(Value::as_str)
            .unwrap_or_else(|| panic!("{name} #{i}: vetor sem \"fn\""));
        let args = v
            .get("args")
            .and_then(Value::as_array)
            .unwrap_or_else(|| panic!("{name} #{i} ({f}): vetor sem \"args\""));
        let expected = match (v.get("result"), v.get("threw")) {
            (Some(r), None) => Ok(r.clone()),
            (None, Some(Value::String(t))) => Err(t.clone()),
            _ => panic!("{name} #{i} ({f}): vetor sem \"result\" nem \"threw\""),
        };
        let Some(actual) = run(f, args) else {
            skipped += 1;
            // `GRAO_GOLDEN_SKIPS=1 cargo test ... -- --nocapture` lista os pulados (para escrever o comentário
            // da constante `*_SKIPS`).
            if std::env::var_os("GRAO_GOLDEN_SKIPS").is_some() {
                eprintln!("{name} #{i} pulado: {f} {}", Value::Array(args.clone()));
            }
            continue;
        };
        let same = match (&expected, &actual) {
            (Ok(e), Ok(a)) => json_eq(e, a),
            (Err(e), Err(a)) => e == a,
            _ => false,
        };
        if !same {
            wrong += 1;
            if first.is_none() {
                first = Some(format!(
                    "#{i} {f}\n  args:     {}\n  esperado: {}\n  obtido:   {}",
                    Value::Array(args.clone()),
                    show(&expected),
                    show(&actual)
                ));
            }
        }
    }
    if let Some(first) = first {
        panic!(
            "{name}: {wrong} de {} vetores divergem. O primeiro:\n{first}",
            vectors.len()
        );
    }
    skipped
}

fn show(r: &Result<Value, String>) -> String {
    match r {
        Ok(v) => v.to_string(),
        Err(e) => format!("lançou {e:?}"),
    }
}

/// Vetor de uma função sem adaptador: falha (nunca pula).
pub fn unknown(f: &str) -> ! {
    panic!("função sem adaptador no Rust: {f}")
}

/// Resultado de sucesso, em JSON.
pub fn ok<T: Serialize>(v: T) -> Outcome {
    Some(Ok(serde_json::to_value(v).expect("resultado serializável")))
}

/// O argumento `i` no tipo `T`; `None` se ausente (cortado por ser `undefined`) ou se não cabe no tipo.
/// (`{"$num": ...}` não cabe em tipo serde nenhum: um `f64` que pode ser NaN sai com [`num_arg`].)
pub fn arg<T: DeserializeOwned>(args: &[Value], i: usize) -> Option<T> {
    serde_json::from_value(args.get(i)?.clone()).ok()
}

/// O argumento `i` como número do JavaScript (aceita `{"$num": ...}`).
pub fn num_arg(args: &[Value], i: usize) -> Option<f64> {
    num(args.get(i)?)
}

/// O campo `key` de um objeto, no tipo `T`; `None` se ausente ou se não cabe no tipo.
pub fn field<T: DeserializeOwned>(obj: &Value, key: &str) -> Option<T> {
    serde_json::from_value(obj.get(key)?.clone()).ok()
}

/// Campo opcional (`key?: T`): ausente ou `null` → `Some(None)`; presente e do tipo → `Some(Some(v))`;
/// presente e fora do tipo → `None` (pular).
pub fn opt_field<T: DeserializeOwned>(obj: &Value, key: &str) -> Option<Option<T>> {
    match obj.get(key) {
        None | Some(Value::Null) => Some(None),
        Some(v) => serde_json::from_value(v.clone()).ok().map(Some),
    }
}

fn num_of(v: &Value) -> Option<f64> {
    let map = v.as_object()?;
    if map.len() != 1 {
        return None;
    }
    match map.get("$num")?.as_str()? {
        "NaN" => Some(f64::NAN),
        "Infinity" => Some(f64::INFINITY),
        "-Infinity" => Some(f64::NEG_INFINITY),
        _ => None,
    }
}

/// Um número de vetor: número JSON ou `{"$num": "NaN" | "Infinity" | "-Infinity"}`.
pub fn num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| num_of(v))
}

/// O número no formato dos vetores (o contrário de [`num`]); `-0` vira `0`, como o gravador faz.
pub fn encode_num(n: f64) -> Value {
    if n.is_nan() {
        serde_json::json!({ "$num": "NaN" })
    } else if n.is_infinite() {
        serde_json::json!({ "$num": if n > 0.0 { "Infinity" } else { "-Infinity" } })
    } else if n == n.trunc() && n.abs() < 9_007_199_254_740_992.0 {
        Value::from(n as i64)
    } else {
        Value::from(n)
    }
}

/// Os itens de `{"$set": [...]}`, na ordem gravada.
pub fn set_items(v: &Value) -> Option<&Vec<Value>> {
    let map = v.as_object()?;
    if map.len() != 1 {
        return None;
    }
    map.get("$set")?.as_array()
}

/// Um `Set` no formato dos vetores (o contrário de [`set_items`]).
pub fn encode_set(items: Vec<Value>) -> Value {
    serde_json::json!({ "$set": items })
}

/// A tabela de `{"$fn": {entrada: saída}}`.
pub fn fn_table(v: &Value) -> Option<&Map<String, Value>> {
    let map = v.as_object()?;
    if map.len() != 1 {
        return None;
    }
    map.get("$fn")?.as_object()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn json_eq_canonico() {
        assert!(json_eq(
            &json!({"a": 1, "b": [1, 2]}),
            &json!({"b": [1.0, 2], "a": 1.0})
        ));
        assert!(!json_eq(&json!([1, 2]), &json!([2, 1])));
        assert!(!json_eq(&json!({"a": 1}), &json!({"a": 1, "b": null})));
        assert!(!json_eq(&json!("1"), &json!(1)));
    }

    #[test]
    fn decodifica_num_set_e_fn() {
        assert!(num(&json!({"$num": "NaN"})).is_some_and(f64::is_nan));
        assert_eq!(num(&json!({"$num": "Infinity"})), Some(f64::INFINITY));
        assert_eq!(num(&json!({"$num": "-Infinity"})), Some(f64::NEG_INFINITY));
        assert_eq!(num(&json!(1.5)), Some(1.5));
        assert_eq!(num(&json!({"$num": "lixo"})), None);
        assert_eq!(encode_num(f64::NAN), json!({"$num": "NaN"}));
        assert_eq!(encode_num(-0.0), json!(0));
        assert_eq!(encode_num(f64::NEG_INFINITY), json!({"$num": "-Infinity"}));

        let set = json!({"$set": ["b", "a"]});
        assert_eq!(set_items(&set), Some(&vec![json!("b"), json!("a")]));
        assert_eq!(encode_set(vec![json!("b"), json!("a")]), set);
        assert_eq!(set_items(&json!(["b"])), None);

        let f = json!({"$fn": {"2026-12-31": 5000}});
        assert_eq!(
            fn_table(&f).and_then(|t| t.get("2026-12-31")),
            Some(&json!(5000))
        );
    }

    #[test]
    fn argumentos_que_nao_cabem_pulam() {
        let args = [json!(1.5), json!("x"), json!({"k": null})];
        assert_eq!(arg::<i64>(&args, 0), None);
        assert_eq!(arg::<String>(&args, 1), Some("x".to_string()));
        assert_eq!(arg::<String>(&args, 9), None);
        assert_eq!(opt_field::<i64>(&args[2], "k"), Some(None));
        assert_eq!(opt_field::<i64>(&args[2], "ausente"), Some(None));
        assert_eq!(opt_field::<i64>(&json!({"k": "x"}), "k"), None);
    }

    #[test]
    fn roda_vetores_conta_pulos_e_confere_lancamentos() {
        let vectors = [
            json!({"fn": "m.dobro", "args": [2], "result": 4}),
            json!({"fn": "m.dobro", "args": ["x"], "result": "xx"}),
            json!({"fn": "m.falha", "args": [], "threw": "RangeError: não"}),
        ];
        let skipped = run_vectors("teste", &vectors, |f, a| match f {
            "m.dobro" => ok(arg::<i64>(a, 0)? * 2),
            "m.falha" => Some(Err("RangeError: não".to_string())),
            _ => unknown(f),
        });
        assert_eq!(skipped, 1);
    }

    #[test]
    #[should_panic(expected = "#1 m.dobro")]
    fn diverge_aponta_o_primeiro() {
        let vectors = [
            json!({"fn": "m.dobro", "args": [2], "result": 4}),
            json!({"fn": "m.dobro", "args": [3], "result": 7}),
        ];
        run_vectors("teste", &vectors, |_, a| ok(arg::<i64>(a, 0)? * 2));
    }

    #[test]
    #[should_panic(expected = "função sem adaptador no Rust: m.outra")]
    fn funcao_desconhecida_falha() {
        let vectors = [json!({"fn": "m.outra", "args": [], "result": null})];
        run_vectors("teste", &vectors, |f, _| unknown(f));
    }
}
