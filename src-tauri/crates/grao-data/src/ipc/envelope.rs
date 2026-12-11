//! Porta de `failure`, `usageWords`, `explained` e das frases de `src/main/ipc.ts`: o ÚNICO lugar que transforma
//! um erro na resposta que a tela mostra (`{ ok: false, error, codes? }` dos canais com envelope e a mensagem da
//! rejeição dos canais simples). Texto do SQLite, do disco ou interno nunca chega à tela: vira a frase genérica.

use crate::repo::categories::CategoryUsage;
use crate::repo::AppError;
use crate::shared::limits::GENERIC_ERROR;
use serde_json::{json, Value};

/// A frase genérica, que promete que nada mudou.
pub const GENERIC: &str = GENERIC_ERROR;

/// `CODE_TEXT`: o motivo de cada código de validação, na frase "Confira os dados: …".
const CODE_TEXT: [(&str, &str); 24] = [
    ("valor", "o valor precisa ser maior que zero"),
    ("data", "a data é inválida"),
    ("conta", "a conta é inválida"),
    ("destino", "a conta de destino é inválida"),
    ("categoria", "a categoria é inválida"),
    ("descricao", "a descrição é longa demais"),
    ("nome", "o nome é inválido"),
    ("tipo", "o tipo é inválido"),
    ("saldo", "o saldo inicial é inválido"),
    ("pai", "a categoria mãe é inválida"),
    ("cartao", "o cartão é inválido ou está arquivado"),
    (
        "fatura",
        "a fatura escolhida não serve para essa data ou esse lançamento",
    ),
    (
        "parcelas",
        "o número de parcelas é inválido (de 2 a 24, só em compra nova no cartão e com pelo menos 1 centavo por parcela)",
    ),
    ("limite", "o limite é inválido"),
    ("fechamento", "o dia de fechamento precisa ser de 1 a 31"),
    ("vencimento", "o dia de vencimento precisa ser de 1 a 31"),
    ("arte", "a arte escolhida não existe"),
    ("frequencia", "a frequência é inválida"),
    ("inicio", "a data de início é inválida ou antiga demais"),
    ("fim", "a data de fim é inválida"),
    ("arquivado", "arquivado precisa ser sim ou não"),
    (
        "valor-data",
        "o novo valor só pode valer para cobranças que ainda não foram feitas",
    ),
    ("reparo", "esta recorrência não precisa de reparo"),
    (
        "frequencia-paga",
        "a frequência não pode mudar enquanto houver uma cobrança paga antes do dia; desfaça esse pagamento ou crie outra recorrência",
    ),
];

/// Os códigos que vieram depois do 0.2 (pessoas, orçamento, metas, dia útil), na mesma frase "Confira os dados: …".
/// Ficam fora de [`CODE_TEXT`], que é conferida contra as frases gravadas do TS.
const NEW_CODE_TEXT: [(&str, &str); 4] = [
    (
        "pessoa",
        "a pessoa é inválida (ela pode ter sido apagada, e transferência não tem pessoa)",
    ),
    (
        "orcamento",
        "o limite só vale para uma categoria principal de despesa, ativa",
    ),
    (
        "rendimento",
        "o rendimento precisa ser de 0,01% a 10% ao mês, num mês até o de hoje, sobre um saldo maior que zero no fim do mês anterior",
    ),
    (
        "dia-util",
        "o dia útil só vale em conta fixa mensal: do 1º ao 20º dia útil, ou o último",
    ),
];

/// O texto de um código (`CODE_TEXT[code]`, ou um dos códigos novos), se ele tem um.
pub fn code_text(code: &str) -> Option<&'static str> {
    CODE_TEXT
        .iter()
        .chain(NEW_CODE_TEXT.iter())
        .find(|(c, _)| *c == code)
        .map(|(_, t)| *t)
}

/// `REPEAT_TEXT`: as frases de `recurrences.fromTransaction`.
pub const REPEAT_TEXT: [(&str, &str); 3] = [
    (
        "frequencia",
        "Este lançamento já se repete: ele já faz parte de uma recorrência.",
    ),
    (
        "destino",
        "Pagamento de fatura não se repete sozinho. Pague cada fatura quando ela fechar.",
    ),
    (
        "cartao",
        "Compra parcelada não se repete: as parcelas já estão lançadas.",
    ),
];

/// `SETTLE_TEXT`: as frases de `recurrences.settle`.
pub const SETTLE_TEXT: [(&str, &str); 2] = [
    (
        "cartao",
        "Recorrência no cartão entra sozinha na fatura no dia; não há o que pagar antes.",
    ),
    (
        "data",
        "Confira as datas: a ocorrência precisa ser uma cobrança futura ainda não lançada, e o pagamento, de hoje ou antes.",
    ),
];

/// `explained`: um `ValidationError` de **um** código que tem frase própria vira `ExpectedError` com ela e o
/// mesmo código; o resto passa como está.
pub fn explained(e: AppError, messages: &[(&str, &str)]) -> AppError {
    if let AppError::Validation(codes) = &e {
        if let [code] = codes.as_slice() {
            if let Some((_, text)) = messages.iter().find(|(c, _)| c == code) {
                return AppError::Expected {
                    message: (*text).to_string(),
                    codes: codes.clone(),
                };
            }
        }
    }
    e
}

/// `{ ok: true, value }`; um valor `null` (canal `Result<void>`) sai `{ ok: true }`.
pub fn ok(value: Value) -> Value {
    match value {
        Value::Null => json!({ "ok": true }),
        v => json!({ "ok": true, "value": v }),
    }
}

/// `counted(n, one, many)`.
fn counted(n: i64, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// `usageWords`: "1 lançamento, 2 subcategorias e 1 conta fixa": só o que existe, no singular ou no plural.
pub fn usage_words(u: &CategoryUsage) -> String {
    let parts: Vec<String> = [
        (u.transactions, "lançamento", "lançamentos"),
        (u.children, "subcategoria", "subcategorias"),
        (u.recurrences, "conta fixa", "contas fixas"),
    ]
    .iter()
    .filter(|(n, _, _)| *n > 0)
    .map(|(n, one, many)| counted(*n, one, many))
    .collect();
    match parts.as_slice() {
        // `parts[0]` de uma lista vazia, interpolado.
        [] => "undefined".to_string(),
        [one] => one.clone(),
        [init @ .., last] => format!("{} e {last}", init.join(", ")),
    }
}

/// `failure(e, fallback)`: o envelope de erro. Cada variante do `AppError` é uma classe do TS, então a ordem
/// dos `instanceof` (`AmountDateError` antes do `ValidationError`, de que é subclasse) já está nas variantes.
/// O que não é esperado (SQLite, disco, interno) é registrado e vira `fallback`, sem códigos.
pub fn failure(e: &AppError, fallback: &str) -> Value {
    match e {
        AppError::Guard(m) => json!({ "ok": false, "error": m }),
        AppError::Maintenance => {
            json!({ "ok": false, "error": e.to_string(), "codes": ["manutencao"] })
        }
        AppError::BackupRefused { reason, message } => {
            let reason = serde_json::to_value(reason).unwrap_or(Value::Null);
            json!({ "ok": false, "error": message, "codes": [reason] })
        }
        AppError::DataAtRisk { message, .. } => {
            crate::report!("ipc: {e}");
            json!({ "ok": false, "error": message, "codes": ["dados-em-risco"] })
        }
        AppError::ReplaceUndone(m) => json!({ "ok": false, "error": m, "codes": ["desfeito"] }),
        AppError::AmountDate {
            first_allowed,
            codes,
        } => {
            let mut parts = first_allowed.split('-');
            let mut next = || parts.next().unwrap_or("undefined").to_string();
            let (y, m, d) = (next(), next(), next());
            let extra = if codes.iter().any(|c| c == "valor") {
                format!(" E {}.", code_text("valor").unwrap_or("valor"))
            } else {
                String::new()
            };
            json!({
                "ok": false,
                "error": format!("O novo valor só vale para cobranças ainda não feitas: ele pode valer a partir de {d}/{m}/{y}.{extra}"),
                "codes": codes
            })
        }
        AppError::Validation(codes) => {
            let motivos: Vec<&str> = codes
                .iter()
                .map(|c| code_text(c).unwrap_or(c.as_str()))
                .collect();
            json!({ "ok": false, "error": format!("Confira os dados: {}.", motivos.join("; ")), "codes": codes })
        }
        AppError::CategoryInUse(u) => json!({
            "ok": false,
            "error": format!("Esta categoria tem {}. Escolha outra categoria para receber os itens.", usage_words(u))
        }),
        AppError::TagExists(name) => json!({
            "ok": false,
            "error": format!("Já existe a etiqueta “{name}”. Confirme para juntar as duas."),
            "codes": ["existe"]
        }),
        AppError::Expected { message, codes } => {
            json!({ "ok": false, "error": message, "codes": codes })
        }
        AppError::NotFound(_) => {
            json!({ "ok": false, "error": "Esse item já não existe.", "codes": ["nao-encontrado"] })
        }
        AppError::InvalidDestination => json!({
            "ok": false,
            "error": "Escolha outra categoria de destino: ela precisa ser do mesmo tipo, não pode ser a própria categoria nem uma subcategoria dela e, para receber subcategorias, precisa ser uma categoria principal.",
            "codes": ["destino"]
        }),
        AppError::Sqlite(_) | AppError::Io(_) | AppError::Internal(_) => {
            crate::report!("ipc: {e}");
            json!({ "ok": false, "error": fallback })
        }
    }
}

/// `plain`: a rejeição de um canal simples. Guarda e manutenção mostram a própria mensagem; o resto é
/// registrado e vira [`GENERIC`].
pub fn plain_error(e: &AppError) -> String {
    match e {
        AppError::Guard(_) | AppError::Maintenance => e.to_string(),
        other => {
            crate::report!("ipc: {other}");
            GENERIC.to_string()
        }
    }
}

#[cfg(test)]
mod tests;
