//! A conferência de tipos da abertura: valores gravados por fora (um arquivo mexido à mão) que nenhum CHECK do
//! esquema prende ao tipo e que algum caminho de leitura recusa, o que deixaria telas inteiras com "Algo deu
//! errado". Com algum deles o banco não abre e vai para a recuperação com o motivo `dados-ilegiveis` (diferença
//! declarada do 0.2, que abria e mostrava o valor estranho). A mesma conferência recusa um backup ou uma cópia com
//! esses valores (`backup::import::stage_replacement`).
//!
//! As regras são as dos leitores (`repo/*.rs`), coluna por coluna, e nada além delas:
//! - inteiro: INTEGER, ou REAL sem parte quebrada dentro dos inteiros seguros do JavaScript (o mesmo número JS);
//!   texto, blob, REAL quebrado ou grande demais e NULL numa coluna obrigatória são recusados;
//! - inteiro opcional: NULL ou inteiro;
//! - texto: só TEXT (inclusive o que não é UTF-8, que os leitores decodificam com U+FFFD); blob e número são
//!   recusados;
//! - texto opcional: NULL ou TEXT.
//!
//! As colunas presas por CHECK (tipos em lista, datas, `typeof`, 0/1) não entram: um valor fora delas já reprova o
//! `integrity_check`. As que os leitores toleram (`archived` e `invoice_moved`, lidos como "é o número 1"; os
//! `id` das faturas, que só voltam por filtro de inteiro; os contadores `interno.*`, lidos como o `Number(...)` do
//! JS) também não.
//!
//! A prova é pelos canais, não leitor por leitor: o teste `a_conferencia_marca_exatamente_o_que_algum_canal_recusa`
//! grava cada valor de sonda (NULL, INTEGER, REAL inteiro e quebrado, além de 2^53, TEXT numérico e não, TEXT que não
//! é UTF-8, BLOB) em cada coluna de cada linha de um banco semeado e confere que a conferência marca o valor
//! exatamente quando algum canal de leitura (listas, painel, calendário, cartões, contas fixas, preferências), a
//! planilha ou a geração responde a frase genérica.
//!
//! Alcance: a conferência olha valor por valor. Ela não prevê falhas de conta sobre valores válidos (uma `SUM` de
//! inteiros enormes, mas legítimos, que passe do `i64`).
//!
//! Custo: um comando por tabela conferida (9), cada um com `LIMIT 5`.

use rusqlite::Connection;

/// Como uma coluna é lida.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rule {
    Int,
    OptInt,
    Text,
    OptText,
}

/// O maior inteiro seguro do JavaScript, em texto SQL.
const MAX_SAFE: &str = "9007199254740991.0";

fn bad(rule: Rule, col: &str) -> String {
    let int_ok = format!(
        "(typeof({col}) = 'integer' OR (typeof({col}) = 'real' AND {col} = round({col}) AND abs({col}) <= {MAX_SAFE}))"
    );
    match rule {
        Rule::Int => format!("NOT {int_ok}"),
        Rule::OptInt => format!("(typeof({col}) <> 'null' AND NOT {int_ok})"),
        Rule::Text => format!("typeof({col}) <> 'text'"),
        Rule::OptText => format!("typeof({col}) NOT IN ('text', 'null')"),
    }
}

/// As chaves de `settings` que um canal lê como texto (`settings.get`): as da tela. As `interno.*` são lidas pelos
/// contadores (`repo::sequence::stored`), que aceitam qualquer valor como o `Number(...)` do JS.
const READ_SETTINGS: [&str; 4] = crate::shared::api::SETTING_KEYS;

/// (tabela, palavra da tela, filtro extra, colunas).
type TableRules = (
    &'static str,
    &'static str,
    Option<&'static str>,
    &'static [(&'static str, Rule)],
);

const TABLES: [TableRules; 10] = [
    (
        "accounts",
        "contas",
        None,
        &[("name", Rule::Text), ("initial_balance_cents", Rule::Int)],
    ),
    (
        "categories",
        "categorias",
        None,
        &[
            ("name", Rule::Text),
            ("parent_id", Rule::OptInt),
            ("art_key", Rule::OptText),
        ],
    ),
    (
        "cards",
        "cartões",
        None,
        &[
            ("name", Rule::Text),
            ("pay_account_id", Rule::OptInt),
            ("art_key", Rule::OptText),
        ],
    ),
    ("tags", "etiquetas", None, &[("name", Rule::Text)]),
    (
        "transaction_tags",
        "etiquetas dos lançamentos",
        None,
        &[("transaction_id", Rule::Int)],
    ),
    (
        "settings",
        "preferências",
        Some("key"),
        &[("value", Rule::Text)],
    ),
    (
        "transactions",
        "lançamentos",
        None,
        &[
            ("date", Rule::Text),
            ("amount_cents", Rule::Int),
            ("account_id", Rule::OptInt),
            ("card_id", Rule::OptInt),
            ("dest_account_id", Rule::OptInt),
            ("dest_card_id", Rule::OptInt),
            ("invoice_id", Rule::OptInt),
            ("category_id", Rule::OptInt),
            ("recurrence_id", Rule::OptInt),
            ("description", Rule::Text),
            ("notes", Rule::Text),
        ],
    ),
    (
        "recurrences",
        "contas fixas",
        None,
        &[
            ("account_id", Rule::OptInt),
            ("card_id", Rule::OptInt),
            ("dest_account_id", Rule::OptInt),
            ("category_id", Rule::OptInt),
            ("description", Rule::Text),
            ("notes", Rule::Text),
        ],
    ),
    (
        "recurrence_amounts",
        "valores das contas fixas",
        None,
        &[("recurrence_id", Rule::Int)],
    ),
    // `invoices`: todas as colunas presas por CHECK ou lidas só por filtro de inteiro.
    ("invoices", "faturas", None, &[]),
];

/// Uma tabela com valores que os leitores recusam: a palavra da tela e até cinco linhas (`rowid`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unreadable {
    pub table: &'static str,
    pub word: &'static str,
    pub rows: Vec<i64>,
}

/// O comando de uma tabela, ou `None` se ela não tem coluna a conferir.
fn query(table: &str, filter: Option<&str>, cols: &[(&str, Rule)]) -> Option<String> {
    if cols.is_empty() {
        return None;
    }
    let any = cols
        .iter()
        .map(|(c, r)| bad(*r, c))
        .collect::<Vec<_>>()
        .join(" OR ");
    let only = match filter {
        Some(col) => format!(
            "{col} IN ({}) AND ",
            READ_SETTINGS
                .iter()
                .map(|k| format!("'{k}'"))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        None => String::new(),
    };
    Some(format!(
        "SELECT rowid FROM {table} WHERE {only}({any}) ORDER BY rowid LIMIT 5"
    ))
}

/// Confere o banco: as tabelas (na ordem acima) com valores que os leitores recusam. Vazio = tudo legível.
pub fn type_audit(c: &Connection) -> rusqlite::Result<Vec<Unreadable>> {
    let mut found = Vec::new();
    for (table, word, filter, cols) in TABLES {
        let Some(sql) = query(table, filter, cols) else {
            continue;
        };
        let mut st = c.prepare(&sql)?;
        let rows = st
            .query_map([], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        if !rows.is_empty() {
            found.push(Unreadable { table, word, rows });
        }
    }
    Ok(found)
}

/// O texto da tela de recuperação: cada tabela com as suas linhas.
pub fn unreadable_detail(found: &[Unreadable]) -> String {
    let parts: Vec<String> = found
        .iter()
        .map(|u| {
            let ids: Vec<String> = u.rows.iter().map(i64::to_string).collect();
            let noun = if u.rows.len() == 1 { "linha" } else { "linhas" };
            format!("{} ({noun} {})", u.word, ids.join(", "))
        })
        .collect();
    let list = match parts.as_slice() {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} e {last}", rest.join(", ")),
    };
    format!(
        "O arquivo de dados tem valores que o Grão não consegue ler em {list}, gravados fora do app. Ele não foi apagado nem mudado. As cópias feitas depois que esses valores entraram têm os mesmos valores: restaure uma cópia mais antiga, importe um backup ou comece do zero."
    )
}

#[cfg(test)]
mod tests;
