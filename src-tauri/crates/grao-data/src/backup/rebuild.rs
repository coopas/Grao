//! Porta de `src/main/backup/rebuild.ts`: importar os DADOS, não o esquema. O banco que entra no lugar do vivo é
//! sempre criado pelas migrações do próprio app; o arquivo do backup só entrega as linhas. Assim nenhuma restrição,
//! padrão, ordenação (collate) ou chave estrangeira escrita no arquivo (mexido, estragado ou de uma versão de
//! desenvolvimento) vale depois da importação: valem as de hoje, e uma linha que não passa nelas faz a importação
//! inteira falhar antes da troca (nunca uma importação pela metade, nunca linhas puladas).
//!
//! Nada do esquema do arquivo roda: quem chama já recusou qualquer gatilho ou visão e conferiu a estrutura; as
//! linhas saem por SELECTs simples, numa conexão só de leitura e imutável, com as opções padrão do `node:sqlite` e
//! `trusted_schema` desligado. Cada valor de cada linha passa pelo tipo declarado da coluna
//! ([`super::columns::COLUMN_SPEC`]) antes de entrar.

use super::columns::{bad_column, JsValue};
use super::files::open_read_only;
use crate::db::connection::Db;
use crate::db::migrate::{migrate, migrations, MigrateError};
use crate::db::read::js_string;
use crate::repo::{AppError, Res};
use rusqlite::params_from_iter;
use std::path::Path;

/// Nome de cada tabela para a mensagem (a pessoa não vê nomes em inglês).
const TABLE_WORDS: [(&str, &str); 30] = [
    ("accounts", "contas"),
    ("categories", "categorias"),
    ("tags", "etiquetas"),
    ("transaction_tags", "etiquetas dos lançamentos"),
    ("settings", "preferências"),
    ("cards", "cartões"),
    ("invoices", "faturas"),
    ("recurrences", "contas fixas"),
    ("recurrence_amounts", "valores das contas fixas"),
    ("transactions", "lançamentos"),
    ("people", "pessoas"),
    ("transaction_people", "pessoas dos lançamentos"),
    ("recurrence_people", "pessoas das contas fixas"),
    ("recurrence_rules", "dias úteis das contas fixas"),
    ("category_budgets", "orçamentos"),
    ("account_plans", "metas das contas"),
    ("account_yields", "rendimentos lançados"),
    ("investment_profiles", "caixinhas"),
    ("investment_events", "movimentos das caixinhas"),
    ("investment_lots", "aplicações das caixinhas"),
    ("investment_terms", "percentuais das aplicações"),
    ("investment_postings", "lançamentos das caixinhas"),
    ("redemption_allocations", "resgates das caixinhas"),
    ("market_rates", "taxas do CDI"),
    ("market_rate_history", "correções das taxas do CDI"),
    ("investment_snapshots", "conferências com o banco"),
    ("contribution_plans", "planos de aporte"),
    ("contribution_amounts", "valores dos planos de aporte"),
    ("investment_alerts", "avisos dispensados"),
    ("market_checks", "consultas do CDI"),
];

/// `unreadableData(table, cause)`: o backup tem linhas que as regras de hoje recusam (`dados-ilegiveis`).
pub fn unreadable_data(table: &str, cause: Option<&str>) -> AppError {
    if let Some(cause) = cause {
        crate::report!("importação: linha recusada em {table}: {cause}");
    }
    let word = TABLE_WORDS
        .iter()
        .find(|(t, _)| *t == table)
        .map_or(table, |(_, w)| w);
    AppError::Expected {
        message: format!(
            "Este backup tem dados que o Grão não consegue ler ({word}). Os seus dados atuais não foram alterados."
        ),
        codes: vec!["dados-ilegiveis".to_string()],
    }
}

/// Erro do `migrate` na importação, como o TS o deixa subir: o `MigrationError` vira a recusa da migração (os dois
/// que chamam fazem isso, [`super::import::migration_refused`]); o SQLite sobe cru; o resto é interno.
pub(crate) fn from_migrate(e: MigrateError) -> AppError {
    match e {
        MigrateError::Failed { .. } => {
            crate::report!("importação: o backup não migrou: {e}");
            super::import::migration_refused()
        }
        MigrateError::Sqlite(e) => AppError::Sqlite(e),
        other => AppError::Internal(other.to_string()),
    }
}

/// `ident`: nome entre aspas duplas, com as aspas de dentro dobradas.
fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Uma tabela do banco novo: o nome, as colunas comuns e se o rowid é copiado à parte (sem `INTEGER PRIMARY KEY`).
struct TablePlan {
    name: String,
    columns: Vec<String>,
    with_rowid: bool,
}

/// Tabelas do banco novo em ordem de dependência (quem é referenciado vem antes), com as colunas comuns de cada uma.
fn plan(db: &Db) -> Res<Vec<TablePlan>> {
    let c = db.conn();
    let names: Vec<String> = {
        let mut stmt = c.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
        )?;
        let rows = stmt.query_map([], |r| Ok(js_string(r.get_ref(0)?).unwrap_or_default()))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    // `new Map(names.map(n => [n, new Set(fk tables sem a própria)]))`: ordem de inserção.
    let mut deps: Vec<(String, Vec<String>)> = Vec::new();
    for n in &names {
        let mut stmt = c.prepare(&format!("PRAGMA foreign_key_list({})", ident(n)))?;
        let rows = stmt.query_map([], |r| {
            Ok(js_string(r.get_ref("table")?).unwrap_or_default())
        })?;
        let mut set: Vec<String> = Vec::new();
        for t in rows {
            let t = t?;
            if &t != n && !set.contains(&t) {
                set.push(t);
            }
        }
        deps.push((n.clone(), set));
    }
    fn visit(
        n: &str,
        seen: &mut Vec<String>,
        ordered: &mut Vec<String>,
        deps: &[(String, Vec<String>)],
    ) {
        if ordered.iter().any(|o| o == n) || seen.iter().any(|s| s == n) {
            return;
        }
        seen.push(n.to_string());
        if let Some((_, ds)) = deps.iter().find(|(k, _)| k == n) {
            for d in ds {
                if deps.iter().any(|(k, _)| k == d) {
                    visit(d, seen, ordered, deps);
                }
            }
        }
        ordered.push(n.to_string());
    }
    let mut ordered: Vec<String> = Vec::new();
    for n in &names {
        visit(n, &mut Vec::new(), &mut ordered, &deps);
    }
    let mut out = Vec::new();
    for name in ordered {
        let mut stmt = c.prepare(&format!("PRAGMA table_xinfo({})", ident(&name)))?;
        // (nome, tipo, pk, hidden): números de PRAGMA, sempre inteiros.
        let cols: Vec<(String, String, i64, i64)> = stmt
            .query_map([], |r| {
                Ok((
                    js_string(r.get_ref("name")?).unwrap_or_default(),
                    js_string(r.get_ref("type")?).unwrap_or_default(),
                    r.get::<_, i64>("pk")?,
                    r.get::<_, i64>("hidden")?,
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let pk: Vec<&(String, String, i64, i64)> = cols.iter().filter(|c| c.2 > 0).collect();
        let aliases_rowid = pk.len() == 1 && pk[0].1.to_uppercase() == "INTEGER";
        out.push(TablePlan {
            name,
            columns: cols
                .iter()
                .filter(|c| c.3 == 0)
                .map(|c| c.0.clone())
                .collect(),
            with_rowid: !aliases_rowid,
        });
    }
    Ok(out)
}

/// Copia as linhas de uma tabela da origem para o banco novo, conferindo cada valor.
fn copy_table(source: &rusqlite::Connection, fresh: &Db, t: &TablePlan) -> Res<()> {
    let mut cols: Vec<String> = Vec::new();
    if t.with_rowid {
        cols.push("rowid".to_string());
    }
    cols.extend(t.columns.iter().map(|c| ident(c)));
    // Os nomes de cada coluna lida (os do `Object.entries` da linha do TS).
    let mut keys: Vec<String> = Vec::new();
    if t.with_rowid {
        keys.push("rowid".to_string());
    }
    keys.extend(t.columns.iter().cloned());
    let table = ident(&t.name);
    let mut read = source.prepare(&format!(
        "SELECT {} FROM {table} ORDER BY rowid",
        cols.join(", ")
    ))?;
    let marks = vec!["?"; cols.len()].join(", ");
    let mut write = fresh.conn().prepare(&format!(
        "INSERT INTO {table} ({}) VALUES ({marks})",
        cols.join(", ")
    ))?;
    let mut rows = read.query([])?;
    while let Some(row) = rows.next()? {
        // Texto com bytes que não são UTF-8 válido chega já trocado pelo caractere de substituição (U+FFFD): a
        // linha entra legível e não é recusada por isso. Inteiro além de ±(2^53−1): o `node:sqlite` não lê a linha
        // como números; é um valor fora do tipo, não falha de disco.
        let mut values = Vec::with_capacity(keys.len());
        for i in 0..keys.len() {
            match JsValue::read(row.get_ref(i)?) {
                Ok(v) => values.push(v),
                Err(_) => {
                    return Err(unreadable_data(
                        &t.name,
                        Some("ERR_OUT_OF_RANGE: inteiro além de 2^53"),
                    ))
                }
            }
        }
        for (i, key) in keys.iter().enumerate() {
            if bad_column(&t.name, key, row.get_ref(i)?).map_err(AppError::Internal)? {
                return Err(unreadable_data(
                    &t.name,
                    Some(&format!("coluna {key} fora do tipo declarado")),
                ));
            }
        }
        let bound = values.iter().map(JsValue::bound);
        if let Err(e) = write.execute(params_from_iter(bound)) {
            return Err(unreadable_data(
                &t.name,
                Some(&crate::db::connection::error_message(&e)),
            ));
        }
    }
    Ok(())
}

/// Dentro da transação do banco novo: apaga o que a migração 1 semeou, copia cada tabela e confere as categorias e
/// as chaves estrangeiras.
fn copy_all(source: &rusqlite::Connection, fresh: &Db, tables: &[TablePlan]) -> Res<()> {
    // A migração 1 semeia as categorias: o banco novo fica vazio antes de receber as linhas do backup.
    fresh.exec("PRAGMA defer_foreign_keys = ON")?;
    for t in tables.iter().rev() {
        fresh.exec(&format!("DELETE FROM {}", ident(&t.name)))?;
    }
    for t in tables {
        copy_table(source, fresh, t)?;
    }
    // Categorias: dois níveis, como o app deixa (a mãe é uma categoria principal); isso também recusa ciclos.
    let deep = fresh
        .conn()
        .prepare("SELECT c.id FROM categories c JOIN categories p ON p.id = c.parent_id WHERE p.parent_id IS NOT NULL LIMIT 1")?
        .exists([])?;
    if deep {
        return Err(unreadable_data(
            "categories",
            Some("categoria com mais de dois níveis (ou em ciclo)"),
        ));
    }
    let broken: Vec<String> = {
        let mut stmt = fresh.conn().prepare("PRAGMA foreign_key_check")?;
        let rows = stmt.query_map([], |r| Ok(js_string(r.get_ref(0)?).unwrap_or_default()))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    if let Some(first) = broken.first() {
        return Err(unreadable_data(
            first,
            Some(&format!("chave estrangeira quebrada ({})", broken.len())),
        ));
    }
    Ok(())
}

/// Cria `fresh` pelas migrações do app e copia para ele as linhas de `staged` (já conferido e migrado à versão
/// atual), tabela por tabela, numa transação só, com as chaves estrangeiras ligadas (conferidas no fim da
/// transação). Ids e rowids iguais; `settings` inteira (inclusive os contadores `interno.*`, cujo piso vale no
/// próximo uso). Falha com `dados-ilegiveis` ([`unreadable_data`]) se alguma linha não passar nas regras de hoje.
pub fn rebuild_from_rows(staged: &Path, fresh: &Path) -> Res<()> {
    let conn = Db::open_plain(fresh)?;
    conn.execute_batch("PRAGMA trusted_schema = OFF")?;
    conn.execute_batch("PRAGMA foreign_keys = ON")?;
    let db = Db::from_connection(conn);
    migrate(&db, migrations()).map_err(from_migrate)?;
    let tables = plan(&db)?;
    {
        let source = open_read_only(staged)?;
        source.execute_batch("PRAGMA trusted_schema = OFF")?;
        db.exec("BEGIN")?;
        match copy_all(&source, &db, &tables) {
            Ok(()) => {
                if let Err(e) = db.exec("COMMIT") {
                    // O erro original é o que importa.
                    let _ = db.exec("ROLLBACK");
                    return Err(e.into());
                }
            }
            Err(e) => {
                let _ = db.exec("ROLLBACK");
                return Err(e);
            }
        }
    }
    let check: Vec<String> = {
        let mut stmt = db.conn().prepare("PRAGMA integrity_check(1)")?;
        let rows = stmt.query_map([], |r| Ok(js_string(r.get_ref(0)?).unwrap_or_default()))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    if check.len() != 1 || check[0] != "ok" {
        return Err(AppError::Internal(
            "o banco novo não passou na verificação".to_string(),
        ));
    }
    if let Err(e) = db.close() {
        crate::report!("importação: o banco novo não fechou: {e}");
    }
    Ok(())
}
