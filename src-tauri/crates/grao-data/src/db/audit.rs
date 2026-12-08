//! A conferência de tipos da abertura: valores gravados por fora (um arquivo mexido à mão) que nenhum CHECK do
//! esquema prende ao tipo e que algum caminho de leitura recusa, o que deixaria telas inteiras com "Algo deu
//! errado". Com algum deles o banco não abre e vai para a recuperação com o motivo `dados-ilegiveis` (diferença
//! declarada do 0.2, que abria e mostrava o valor estranho). A mesma conferência recusa um backup ou uma cópia com
//! esses valores (`backup::import::stage_replacement`).
//!
//! As regras são as dos leitores (`repo/*.rs`), coluna por coluna:
//! - inteiro: INTEGER, ou REAL sem parte quebrada, dentro de ±(2^53−1) (os inteiros seguros do JavaScript, o limite
//!   da importação; acima disso a tela receberia o número arredondado); texto, blob, REAL quebrado e NULL numa
//!   coluna obrigatória são recusados;
//! - centavos somados (saldo inicial, valor do lançamento, valor da conta fixa): inteiro dentro dos limites de
//!   `backup::columns::COLUMN_SPEC` (até `MAX_CENTS`). Perto de 2^53 a soma de dois valores já sai errada na tela,
//!   e cerca de 1 024 valores de 2^53−1 passam do `i64`; com `MAX_CENTS` seriam precisas 90 mil linhas no teto só
//!   para chegar a 2^53;
//! - inteiro opcional: NULL ou inteiro;
//! - texto: só TEXT (inclusive o que não é UTF-8, que os leitores decodificam com U+FFFD); blob e número são
//!   recusados;
//! - texto opcional: NULL ou TEXT.
//!
//! As colunas presas por CHECK (tipos em lista, datas, `typeof`, 0/1) não entram, a não ser pelo teto que o CHECK não
//! põe (`cards.limit_cents`, `recurrence_amounts.amount_cents`): um valor fora delas já reprova o `integrity_check`.
//! As que os leitores toleram também não: `archived` e `invoice_moved` (lidos como "é o número 1"), os `id` das
//! faturas (só voltam por filtro de inteiro), `settings` (uma preferência da tela que não é texto vale "não
//! gravada"; os contadores `interno.*` são lidos como o `Number(...)` do JS).
//!
//! A prova é pelos canais, não leitor por leitor: o teste `a_conferencia_marca_exatamente_o_que_algum_canal_recusa`
//! grava cada valor de sonda (NULL, INTEGER, REAL inteiro e quebrado, além de 2^53, TEXT numérico e não, TEXT que não
//! é UTF-8, BLOB) em cada coluna de cada linha de um banco semeado e confere que a conferência marca o valor
//! exatamente quando algum canal de leitura (listas, painel, calendário, cartões, contas fixas, preferências), a
//! planilha ou a geração responde a frase genérica, ou o valor passa dos tetos acima (que marcam também o que só
//! sairia errado, sem erro).
//!
//! Alcance: a conferência olha valor por valor. Com os centavos até `MAX_CENTS`, uma soma só passaria do `i64` com
//! cerca de 92 milhões de linhas no teto; se um dia passar, o build de release tem `overflow-checks` ligado: a conta
//! entra em pânico, o `Api::call` o pega e a tela mostra a frase genérica, nunca um total errado.
//!
//! Custo: um comando por tabela conferida (8), cada um com `LIMIT 5`.

use crate::shared::money::MAX_CENTS;
use rusqlite::Connection;

/// Como uma coluna é lida.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rule {
    Int,
    OptInt,
    Text,
    OptText,
    /// Centavos: inteiro de `min` a `MAX_CENTS` (os limites de `backup::columns::COLUMN_SPEC`, os mesmos da
    /// importação).
    Cents(i64),
}

/// O maior inteiro seguro do JavaScript.
const MAX_SAFE: i64 = 9_007_199_254_740_991;

fn bad(rule: Rule, col: &str) -> String {
    // Sem `abs`: `abs(-9223372036854775808)` dá erro de estouro dentro do próprio SQLite.
    let int_ok = format!(
        "((typeof({col}) = 'integer' AND {col} BETWEEN -{MAX_SAFE} AND {MAX_SAFE}) OR (typeof({col}) = 'real' AND {col} = round({col}) AND {col} BETWEEN -{MAX_SAFE}.0 AND {MAX_SAFE}.0))"
    );
    match rule {
        Rule::Int => format!("NOT {int_ok}"),
        Rule::OptInt => format!("(typeof({col}) <> 'null' AND NOT {int_ok})"),
        Rule::Text => format!("typeof({col}) <> 'text'"),
        Rule::OptText => format!("typeof({col}) NOT IN ('text', 'null')"),
        Rule::Cents(min) => format!("NOT ({int_ok} AND {col} BETWEEN {min} AND {})", MAX_CENTS),
    }
}

/// (tabela, palavra da tela, colunas).
type TableRules = (&'static str, &'static str, &'static [(&'static str, Rule)]);

const TABLES: [TableRules; 8] = [
    (
        "accounts",
        "contas",
        &[
            ("name", Rule::Text),
            // Somado em todo saldo: perto de 2^53 a soma passa do que o JS representa (número errado na tela) e,
            // com linhas bastantes, do `i64`.
            ("initial_balance_cents", Rule::Cents(-MAX_CENTS)),
        ],
    ),
    (
        "categories",
        "categorias",
        &[
            ("name", Rule::Text),
            ("parent_id", Rule::OptInt),
            ("art_key", Rule::OptText),
        ],
    ),
    (
        "cards",
        "cartões",
        &[
            ("name", Rule::Text),
            // Preso a inteiro >= 0 pelo CHECK, mas sem teto: acima de 2^53 a tela recebe o número arredondado.
            ("limit_cents", Rule::Int),
            ("pay_account_id", Rule::OptInt),
            ("art_key", Rule::OptText),
        ],
    ),
    ("tags", "etiquetas", &[("name", Rule::Text)]),
    (
        "transaction_tags",
        "etiquetas dos lançamentos",
        &[("transaction_id", Rule::Int)],
    ),
    (
        "transactions",
        "lançamentos",
        &[
            ("date", Rule::Text),
            ("amount_cents", Rule::Cents(1)),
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
        // `amount_cents` é preso a inteiro > 0 pelo CHECK, mas sem teto: somado no total do mês.
        &[
            ("recurrence_id", Rule::Int),
            ("amount_cents", Rule::Cents(1)),
        ],
    ),
    // `invoices`: todas as colunas presas por CHECK ou lidas só por filtro de inteiro. `settings`: as preferências
    // da tela que não são texto valem "não gravada" (`repo::settings::get_ui_setting`), e os contadores `interno.*`
    // aceitam qualquer valor.
];

/// Uma tabela com valores que os leitores recusam: a palavra da tela e até cinco linhas (`rowid`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unreadable {
    pub table: &'static str,
    pub word: &'static str,
    pub rows: Vec<i64>,
}

/// O comando de uma tabela.
fn query(table: &str, cols: &[(&str, Rule)]) -> String {
    let any = cols
        .iter()
        .map(|(c, r)| bad(*r, c))
        .collect::<Vec<_>>()
        .join(" OR ");
    format!("SELECT rowid FROM {table} WHERE {any} ORDER BY rowid LIMIT 5")
}

/// Confere o banco: as tabelas (na ordem acima) com valores que os leitores recusam. Vazio = tudo legível.
pub fn type_audit(c: &Connection) -> rusqlite::Result<Vec<Unreadable>> {
    let mut found = Vec::new();
    for (table, word, cols) in TABLES {
        let mut st = c.prepare(&query(table, cols))?;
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
