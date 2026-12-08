//! Porta de `src/main/backup/csv.ts`: a planilha dos lançamentos para pt-BR — UTF-8 com BOM (o Excel reconhece os
//! acentos), separador `;`, vírgula decimal, datas dd/mm/aaaa e linhas terminadas em CRLF (a última também).
//!
//! As colunas da primeira entrega ficam no mesmo lugar; as da entrega 2 vêm depois delas (ver o TS: `cartao`,
//! `fatura`, `parcela` "k de n", `total_parcelas_restantes` só das parcelas que ainda existem, `fatura_movida`,
//! `conta_fixa`).

use crate::db::connection::Db;
use crate::db::read::js_string;
use crate::repo::accounts::list_accounts;
use crate::repo::cards::{list_cards, list_invoices};
use crate::repo::categories::list_categories;
use crate::repo::transactions::all_transactions;
use crate::repo::Res;
use crate::shared::text::{is_js_space, js_slice};
use crate::shared::types::{Transaction, TxKind, TxStatus};
use rusqlite::types::ValueRef;

const COLUMNS: [&str; 16] = [
    "data",
    "tipo",
    "situacao",
    "descricao",
    "categoria",
    "conta",
    "conta_destino",
    "valor",
    "etiquetas",
    "observacao",
    "cartao",
    "fatura",
    "parcela",
    "total_parcelas_restantes",
    "fatura_movida",
    "conta_fixa",
];

/// `FORMULA_START` = `/^(\s*[=+\-@＝＋－＠]|[\t\r])/`: começo que a planilha pode ler como
/// fórmula — `=`, `+`, `-` ou `@`, mesmo depois de espaços (o `\s` do JavaScript), também nas formas de largura
/// total; ou tabulação e retorno de carro, que ela pode descartar antes de ler o "=".
fn formula_start(value: &str) -> bool {
    let first = value.chars().find(|c| !is_js_space(*c));
    matches!(
        first,
        Some('=' | '+' | '-' | '@' | '\u{FF1D}' | '\u{FF0B}' | '\u{FF0D}' | '\u{FF20}')
    ) || value.starts_with(['\t', '\r'])
}

/// Célula de texto: neutraliza fórmula (apóstrofo na frente) e põe entre aspas o que precisa.
fn text(value: &str) -> String {
    if formula_start(value) {
        quote(&format!("'{value}"))
    } else {
        quote(value)
    }
}

fn quote(value: &str) -> String {
    if value.contains([';', '"', '\r', '\n']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

/// `AAAA-MM-DD` → `DD/MM/AAAA` (fatias em unidades UTF-16, como o `slice` do JS).
fn br_date(iso: &str) -> String {
    format!(
        "{}/{}/{}",
        js_slice(iso, 8, 10),
        js_slice(iso, 5, 7),
        js_slice(iso, 0, 4)
    )
}

/// `AAAA-MM` → `mm/aaaa`.
fn br_month(m: &str) -> String {
    format!("{}/{}", js_slice(m, 5, 7), js_slice(m, 0, 4))
}

/// Centavos com vírgula decimal, sem separador de milhar; `negative` põe o sinal de menos.
fn cents(value: i64, negative: bool) -> String {
    let abs = value.unsigned_abs();
    let body = format!("{},{:02}", abs / 100, abs % 100);
    if negative {
        format!("-{body}")
    } else {
        body
    }
}

fn kind_text(k: TxKind) -> &'static str {
    match k {
        TxKind::Despesa => "despesa",
        TxKind::Receita => "receita",
        TxKind::Transferencia => "transferencia",
    }
}

fn status_text(s: TxStatus) -> &'static str {
    match s {
        TxStatus::Pago => "pago",
        TxStatus::Pendente => "pendente",
    }
}

/// `new Map(list)`.get(id) ?? '' — mapas pequenos, procurados na ordem.
fn name_of(map: &[(i64, String)], id: Option<i64>) -> String {
    id.and_then(|id| map.iter().find(|(k, _)| *k == id).map(|(_, v)| v.clone()))
        .unwrap_or_default()
}

/// Os nomes das contas fixas (`SELECT id, description FROM recurrences`), lidos como o `node:sqlite` os entrega.
fn fixed_bills(db: &Db) -> Res<Vec<(i64, String)>> {
    let mut stmt = db
        .conn()
        .prepare("SELECT id, description FROM recurrences")?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let id = match r.get_ref(0)? {
            ValueRef::Integer(i) => i,
            _ => continue, // `id` é INTEGER PRIMARY KEY: sempre inteiro
        };
        out.push((id, js_string(r.get_ref(1)?).unwrap_or_default()));
    }
    Ok(out)
}

/// A planilha inteira, da mais antiga para a mais recente. Falha como `all_transactions` (uma linha fora das regras
/// é `Internal`, onde o TS seguiria com o valor cru).
pub fn transactions_csv(db: &Db) -> Res<String> {
    let accounts: Vec<(i64, String)> = list_accounts(db)?
        .into_iter()
        .map(|a| (a.id, a.name))
        .collect();
    let categories: Vec<(i64, String)> = list_categories(db)?
        .into_iter()
        .map(|c| (c.id, c.name))
        .collect();
    let card_list = list_cards(db)?;
    let cards: Vec<(i64, String)> = card_list.iter().map(|c| (c.id, c.name.clone())).collect();
    let mut invoice_months: Vec<(i64, String)> = Vec::new();
    for c in &card_list {
        for i in list_invoices(db, c.id)? {
            // `new Map(...)`: um id repetido fica com o último valor, na posição do primeiro.
            match invoice_months.iter_mut().find(|(k, _)| *k == i.id) {
                Some(e) => e.1 = i.close_month,
                None => invoice_months.push((i.id, i.close_month)),
            }
        }
    }
    let bills = fixed_bills(db)?;
    let mut txs: Vec<Transaction> = all_transactions(db)?;
    let mut group_totals: Vec<(i64, i64)> = Vec::new();
    for t in &txs {
        if let Some(inst) = &t.installment {
            match group_totals.iter_mut().find(|(g, _)| *g == inst.group) {
                Some(e) => e.1 += t.amount_cents,
                None => group_totals.push((inst.group, t.amount_cents)),
            }
        }
    }

    // Da mais antiga para a mais recente, como numa planilha de controle.
    txs.reverse();
    let mut lines = vec![COLUMNS.join(";")];
    for t in &txs {
        let month = t.invoice_id.and_then(|id| {
            invoice_months
                .iter()
                .find(|(k, _)| *k == id)
                .map(|(_, m)| m.as_str())
        });
        let negative = t.kind == TxKind::Despesa;
        let cells = [
            br_date(&t.date),
            kind_text(t.kind).to_string(),
            status_text(t.status).to_string(),
            text(&t.description),
            text(&name_of(&categories, t.category_id)),
            text(&name_of(&accounts, t.account_id)),
            text(&name_of(&accounts, t.dest_account_id)),
            cents(t.amount_cents, negative),
            text(&t.tags.join(", ")),
            text(&t.notes),
            text(&name_of(&cards, t.card_id.or(t.dest_card_id))),
            match month {
                Some(m) if !m.is_empty() => br_month(m),
                _ => String::new(),
            },
            t.installment
                .as_ref()
                .map_or_else(String::new, |i| format!("{} de {}", i.number, i.count)),
            t.installment.as_ref().map_or_else(String::new, |i| {
                let total = group_totals
                    .iter()
                    .find(|(g, _)| *g == i.group)
                    .map_or(0, |e| e.1);
                cents(total, negative)
            }),
            if t.invoice_moved {
                "sim".to_string()
            } else {
                String::new()
            },
            t.recurrence
                .as_ref()
                .map_or_else(String::new, |r| text(&name_of(&bills, Some(r.id)))),
        ];
        lines.push(cells.join(";"));
    }
    Ok(format!("\u{FEFF}{}\r\n", lines.join("\r\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formula_neutralizada_como_no_ts() {
        for v in [
            "=1",
            "+1",
            "-2",
            "@x",
            "\t=1",
            "\r=2",
            " =1",
            "\u{a0}=1",
            "\u{feff}=1",
            "\u{3000}+1",
            "\u{2028}-1",
            "\u{FF1D}1",
            "\u{FF0B}1",
            "\u{FF0D}1",
            "\u{FF20}x",
            "\tqualquer",
            "\rqualquer",
            " \u{FF20}x",
        ] {
            assert!(formula_start(v), "{v:?}");
        }
        // U+0085 e U+180E não são `\s` no JavaScript; `\n` no começo também não é fórmula sozinho.
        for v in [
            "\u{85}=1",
            "\u{180e}=1",
            "a=1",
            "",
            " ",
            "\nx",
            "1-2",
            "\u{200b}=1",
        ] {
            assert!(!formula_start(v), "{v:?}");
        }
        assert_eq!(text("=SOMA(A1);\"teste\""), "\"'=SOMA(A1);\"\"teste\"\"\"");
        assert_eq!(text("\t=1+1"), "'\t=1+1");
        assert_eq!(text("\r=2"), "\"'\r=2\"");
        assert_eq!(text("linha 1\nlinha 2"), "\"linha 1\nlinha 2\"");
    }

    #[test]
    fn centavos_e_datas() {
        assert_eq!(cents(8640, true), "-86,40");
        assert_eq!(cents(5, false), "0,05");
        assert_eq!(cents(123_456_789, false), "1234567,89");
        assert_eq!(br_date("2026-12-03"), "03/12/2026");
        assert_eq!(br_month("2026-12"), "12/2026");
    }
}
