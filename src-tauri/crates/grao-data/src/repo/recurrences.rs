//! Porta de `src/main/repo/recurrences.ts`: recorrências (contas fixas) e a geração das suas cobranças.
//!
//! O cursor `generated_through` diz até que dia a agenda já foi olhada: as ocorrências em (cursor, hoje] são as
//! que faltam. As linhas de uma passada e o cursor novo são gravados juntos, numa transação por recorrência
//! (cursor sem as linhas perderia cobranças; linhas sem o cursor duplicariam). O índice único
//! (recurrence_id, recurrence_date) é a última rede: uma ocorrência que já tem linha é pulada.
//!
//! Pausada: o cursor anda até hoje sem cobrar. Bloqueada (conta, destino, cartão ou categoria arquivados): o
//! cursor anda sem cobrar, até ontem quando hoje tem cobrança; assim, desarquivando hoje, ela ainda entra.
//! Retomar (e reativar uma encerrada) leva o cursor para ontem: o período parado nunca é cobrado, e a cobrança
//! do dia da retomada é.
//!
//! Cada comando SQL é o do TS, como está, na mesma ordem e com as mesmas fronteiras de transação. Nenhum UPDATE
//! deste arquivo marca `updated_at` (o TS também não): `recurrences` só tem `created_at` (o `DEFAULT` na hora do
//! INSERT, inclusive no "Desfazer"), e os dois UPDATE em `transactions` (ligar a linha paga antes do dia ou o
//! lançamento de "Repetir todo mês") deixam o carimbo como está.
//!
//! Linhas gravadas fora das CHECKs (arquivo mexido de fora) são lidas como o JS as veria. A geração
//! ([`run_generation`], por onde passa toda leitura do app) trabalha sobre os valores crus ([`GenRec`]) e faz o
//! que o TS faz com cada um: agenda inválida não gera nada e o cursor anda até hoje; tipo desconhecido falha no
//! INSERT e fica em `failed`; cursor que não é data fica parado à espera do reparo. Nas leituras que devolvem
//! uma [`Recurrence`], o que o tipo não representa (frequência desconhecida, `every` que não é inteiro, tipo
//! desconhecido, valor que não é inteiro) vira [`AppError::Internal`], nunca pânico; o TS devolveria a linha
//! crua.

use super::accounts::accounts_for_validation;
use super::cards::{cards_for_validation, ensure_invoice, js_text, list_invoices};
use super::categories::categories_for_validation;
use super::errors::{AppError, Res};
use super::sequence::{keep_sequence_above, next_in_sequence};
use super::transactions::{
    create_transaction, get_transaction, linked_to_recurrence, restore_many,
};
use super::{is_one, JsValue};
use crate::core::cycle::{invoice_month_for, StoredCycle};
use crate::core::recurrence::{
    amount_on, due_for_generation, next_occurrence, occurrences, GenPlan, Schedule,
};
use crate::db::connection::{error_message, Db};
use crate::db::read::js_string;
use crate::db::schema::js_cmp;
use crate::shared::dates::{add_days, is_iso_date, is_tx_date};
use crate::shared::money::MAX_CENTS;
use crate::shared::text::{js_slice, js_trim};
use crate::shared::types::{
    AmountStep, Card, Recurrence, RecurrenceInput, RecurrenceMove, RecurrencePatch,
    RecurrenceRemoval, RecurrenceState, RecurrenceUnit, RecurrenceView, Transaction,
    TransactionInput, TxKind, TxStatus,
};
use crate::shared::validate::{validate_recurrence, RecCtx};
use rusqlite::types::{Value, ValueRef};
use rusqlite::{params, params_from_iter, OptionalExtension};
use std::cmp::Ordering;
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

/// Motivo mostrado quando o cursor guardado não é uma data (arquivo mexido de fora) ou está depois de hoje (o
/// relógio voltou no tempo depois de cobrar): a geração fica em espera, e o estado some sozinho quando a data de
/// hoje alcança o cursor; [`repair_recurrence`] sai antes disso.
pub const ATTENTION_REASON: &str =
    "O relógio do computador voltou no tempo. As cobranças ficam em espera até a data voltar ao normal.";

/// O resultado de uma passada: quantas linhas criou, as paradas (arquivadas e as que pedem atenção) e as que
/// falharam, com a mensagem do erro (o `e.message` do TS).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GenerationSummary {
    pub created: usize,
    pub blocked: Vec<(i64, Option<String>)>,
    pub failed: Vec<(i64, String)>,
}

/// As duas últimas colunas são a pessoa e o dia útil (migração 3), lidas na mesma consulta: nenhum comando a mais por leitura nem por
/// passada da geração.
const COLUMNS: &str =
    "id, kind, account_id, card_id, dest_account_id, category_id, description, notes, unit, every,
  start_date, end_date, auto, paused, generated_through,
  (SELECT rp.person_id FROM recurrence_people rp WHERE rp.recurrence_id = recurrences.id) AS person_id,
  (SELECT rr.business_day FROM recurrence_rules rr WHERE rr.recurrence_id = recurrences.id) AS business_day";
/// Quantas colunas [`COLUMNS`] lê.
const COLUMN_COUNT: usize = 17;

/// Contador dos ids de recorrência: nunca volta atrás, então um id excluído nunca é dado a outra.
const ID_KEY: &str = "interno.proximaRecorrencia";

/// Sem contrapartida no TS: `every` acima disto é tratado como agenda inválida (nada gera, nenhuma próxima data),
/// para o `i64` do [`Schedule`] não estourar. Só é alcançável por uma linha que viola a CHECK de `every` (1 a 99);
/// ali o TS faria contas de datas sem sentido.
const EVERY_SANE_MAX: i64 = i32::MAX as i64;

// ---- Ler como o JS ----

/// Um valor lido pelo `node:sqlite`: texto que não é UTF-8 vira U+FFFD.
fn cell(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Integer(i),
        ValueRef::Real(f) => Value::Real(f),
        ValueRef::Text(t) => Value::Text(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Value::Blob(b.to_vec()),
    }
}

fn odd(what: &str, v: &Value) -> AppError {
    AppError::Internal(format!(
        "recorrência: {what} fora das regras ({})",
        kind_of(v)
    ))
}

/// O tipo guardado, sem o valor (a mensagem vai para o log, que nunca leva o conteúdo de uma linha).
fn kind_of(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Integer(_) => "inteiro",
        Value::Real(_) => "real",
        Value::Text(_) => "texto",
        Value::Blob(_) => "blob",
    }
}

/// Inteiro como o JS o veria (INTEGER, ou REAL inteiro dentro dos inteiros seguros).
fn int(v: &Value, what: &str) -> Res<i64> {
    match v {
        Value::Integer(i) => Ok(*i),
        Value::Real(f) if f.trunc() == *f && f.abs() <= 9_007_199_254_740_991.0 => Ok(*f as i64),
        other => Err(odd(what, other)),
    }
}

fn opt_int(v: &Value, what: &str) -> Res<Option<i64>> {
    match v {
        Value::Null => Ok(None),
        v => int(v, what).map(Some),
    }
}

fn text(v: &Value, what: &str) -> Res<String> {
    match v {
        Value::Text(s) => Ok(s.clone()),
        other => Err(odd(what, other)),
    }
}

fn opt_text(v: &Value, what: &str) -> Res<Option<String>> {
    match v {
        Value::Null => Ok(None),
        v => text(v, what).map(Some),
    }
}

/// A chave de um `Map` do TS: só um número acha a conta/cartão/categoria (um texto nunca casa).
fn key(v: &Value) -> Option<i64> {
    match v {
        Value::Integer(i) => Some(*i),
        _ => None,
    }
}

fn opt(v: Option<i64>) -> Value {
    v.map_or(Value::Null, Value::Integer)
}

fn kind_text(k: TxKind) -> &'static str {
    match k {
        TxKind::Despesa => "despesa",
        TxKind::Receita => "receita",
        TxKind::Transferencia => "transferencia",
    }
}

fn unit_text(u: RecurrenceUnit) -> &'static str {
    match u {
        RecurrenceUnit::Dia => "dia",
        RecurrenceUnit::Semana => "semana",
        RecurrenceUnit::Mes => "mes",
        RecurrenceUnit::Ano => "ano",
    }
}

fn parse_unit(v: &Value) -> Option<RecurrenceUnit> {
    match v {
        Value::Text(s) if s == "dia" => Some(RecurrenceUnit::Dia),
        Value::Text(s) if s == "semana" => Some(RecurrenceUnit::Semana),
        Value::Text(s) if s == "mes" => Some(RecurrenceUnit::Mes),
        Value::Text(s) if s == "ano" => Some(RecurrenceUnit::Ano),
        _ => None,
    }
}

fn parse_kind(v: &Value) -> Res<TxKind> {
    match v {
        Value::Text(s) if s == "despesa" => Ok(TxKind::Despesa),
        Value::Text(s) if s == "receita" => Ok(TxKind::Receita),
        Value::Text(s) if s == "transferencia" => Ok(TxKind::Transferencia),
        other => Err(odd("tipo", other)),
    }
}

/// `a < b` do JS entre textos (unidades UTF-16).
fn lt(a: &str, b: &str) -> bool {
    js_cmp(a, b) == Ordering::Less
}

fn gt(a: &str, b: &str) -> bool {
    js_cmp(a, b) == Ordering::Greater
}

/// A linha crua de `recurrences` ([`COLUMNS`], em ordem).
type RawRow = Vec<Value>;

fn raw_rows<P: rusqlite::Params>(db: &Db, sql: &str, p: P) -> Res<Vec<RawRow>> {
    let mut st = db.conn().prepare(sql)?;
    let rows = st.query_map(p, |r| {
        (0..COLUMN_COUNT).map(|i| Ok(cell(r.get_ref(i)?))).collect()
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Passos de valor crus de uma recorrência: (`from_date` como o JS compara, `amount_cents` como foi gravado).
type RawSteps = Vec<(String, Value)>;

/// Passos de valor de todas as recorrências (ou de uma), em ordem de data. Uma consulta. A ordem dos grupos é a
/// da primeira aparição (o `Map` do TS).
fn amounts_by(db: &Db, id: Option<i64>) -> Res<Vec<(i64, RawSteps)>> {
    let sql = format!(
        "SELECT recurrence_id, from_date, amount_cents FROM recurrence_amounts {}
     ORDER BY recurrence_id, from_date",
        if id.is_some() {
            "WHERE recurrence_id = ?"
        } else {
            ""
        }
    );
    let mut st = db.conn().prepare(&sql)?;
    let rows = st.query_map(params_from_iter(id), |r| {
        Ok((
            cell(r.get_ref(0)?),
            js_string(r.get_ref(1)?).unwrap_or_default(),
            cell(r.get_ref(2)?),
        ))
    })?;
    let mut map: Vec<(i64, RawSteps)> = Vec::new();
    for row in rows {
        let (rid, from, cents) = row?;
        let rid = int(&rid, "recorrência do valor")?;
        match map.iter_mut().find(|(k, _)| *k == rid) {
            Some((_, steps)) => steps.push((from, cents)),
            None => map.push((rid, vec![(from, cents)])),
        }
    }
    Ok(map)
}

fn steps_of(map: &[(i64, RawSteps)], id: i64) -> RawSteps {
    map.iter()
        .find(|(k, _)| *k == id)
        .map(|(_, s)| s.clone())
        .unwrap_or_default()
}

/// `toRecurrence`: o que o tipo [`Recurrence`] representa; o resto vira [`AppError::Internal`].
fn to_recurrence(r: &[Value], steps: &RawSteps) -> Res<Recurrence> {
    let amounts = steps
        .iter()
        .map(|(from, cents)| {
            Ok(AmountStep {
                from_date: from.clone(),
                amount_cents: int(cents, "valor")?,
            })
        })
        .collect::<Res<Vec<_>>>()?;
    Ok(Recurrence {
        id: int(&r[0], "id")?,
        kind: parse_kind(&r[1])?,
        account_id: opt_int(&r[2], "conta")?,
        card_id: opt_int(&r[3], "cartão")?,
        dest_account_id: opt_int(&r[4], "conta de destino")?,
        category_id: opt_int(&r[5], "categoria")?,
        description: text(&r[6], "descrição")?,
        notes: text(&r[7], "observações")?,
        unit: parse_unit(&r[8]).ok_or_else(|| odd("frequência", &r[8]))?,
        every: match &r[9] {
            Value::Integer(i) => *i,
            other => return Err(odd("a cada", other)),
        },
        start_date: text(&r[10], "início")?,
        end_date: opt_text(&r[11], "fim")?,
        auto: is_one(&r[12]),
        paused: is_one(&r[13]),
        generated_through: opt_text(&r[14], "cursor")?,
        amounts,
        person_id: opt_int(&r[15], "pessoa")?,
        business_day: opt_int(&r[16], "dia útil")?,
    })
}

fn get_recurrence(db: &Db, id: i64) -> Res<Recurrence> {
    let row = raw_rows(
        db,
        &format!("SELECT {COLUMNS} FROM recurrences WHERE id = ?"),
        [id],
    )?
    .pop()
    .ok_or(AppError::NotFound("Recorrência"))?;
    to_recurrence(&row, &steps_of(&amounts_by(db, Some(id))?, id))
}

// ---- A agenda e o cursor ----

/// A agenda, se for utilizável pelo tipo: frequência conhecida, `every` inteiro (até [`EVERY_SANE_MAX`]), datas
/// em texto. `None` é a agenda inválida do TS (`validSchedule` falso: nada gera, nenhuma próxima data). O resto
/// da validade (`every >= 1`, datas reais, fim depois do início) é conferido pelo próprio `core::recurrence`.
fn schedule_of(
    unit: &Value,
    every: &Value,
    start: &Value,
    end: &Value,
    business_day: &Value,
) -> Option<Schedule> {
    let every = match every {
        Value::Integer(i) if *i <= EVERY_SANE_MAX => *i,
        _ => return None,
    };
    Some(Schedule {
        unit: parse_unit(unit)?,
        every,
        start_date: match start {
            Value::Text(s) => s.clone(),
            _ => return None,
        },
        end_date: match end {
            Value::Null => None,
            Value::Text(s) => Some(s.clone()),
            _ => return None,
        },
        business_day: match business_day {
            Value::Integer(n) => Some(*n),
            _ => None,
        },
    })
}

fn schedule_of_rec(r: &Recurrence) -> Option<Schedule> {
    (r.every <= EVERY_SANE_MAX).then(|| Schedule::from(r))
}

fn occurrences_of(s: Option<&Schedule>, from: &str, to: &str) -> Vec<String> {
    s.map(|s| occurrences(s, from, to)).unwrap_or_default()
}

/// O cursor como o JS o vê: `null`, um texto, ou outra coisa (um blob, que nunca é data).
#[derive(Debug, Clone, PartialEq, Eq)]
enum Cursor {
    Null,
    Text(String),
    NotText,
}

impl Cursor {
    fn of(v: &Value) -> Cursor {
        match v {
            Value::Null => Cursor::Null,
            Value::Text(s) => Cursor::Text(s.clone()),
            _ => Cursor::NotText,
        }
    }

    fn of_opt(c: Option<&str>) -> Cursor {
        c.map_or(Cursor::Null, |s| Cursor::Text(s.to_string()))
    }

    /// `badCursor`: não nulo e não uma data real.
    fn bad(&self) -> bool {
        match self {
            Cursor::Null => false,
            Cursor::Text(s) => !is_iso_date(s),
            Cursor::NotText => true,
        }
    }

    /// `needsAttention`: inválido, ou válido mas depois de hoje.
    fn needs_attention(&self, today: &str) -> bool {
        self.bad() || matches!(self, Cursor::Text(s) if gt(s, today))
    }
}

fn yesterday_of(today: &str) -> String {
    add_days(today, -1)
}

/// Cursor de quem volta a cobrar: ontem (o período parado fica para trás); relógio voltado mantém o guardado.
fn reopened_cursor(cursor: Option<&str>, today: &str) -> String {
    match cursor {
        Some(c) if gt(c, today) => c.to_string(),
        _ => yesterday_of(today),
    }
}

/// O que a geração precisa de uma recorrência, com os valores como foram gravados (vão de volta ao banco como
/// estão, como o `node:sqlite` os devolveria).
struct GenRec {
    id: i64,
    kind: Value,
    account_id: Value,
    card_id: Value,
    dest_account_id: Value,
    category_id: Value,
    description: Value,
    notes: Value,
    schedule: Option<Schedule>,
    auto: bool,
    paused: bool,
    cursor: Cursor,
    amounts: RawSteps,
    /// De quem é (`Null`: minha): as cobranças geradas herdam.
    person: Value,
}

impl GenRec {
    fn of_row(r: &[Value], amounts: RawSteps) -> Res<GenRec> {
        Ok(GenRec {
            id: int(&r[0], "id")?,
            kind: r[1].clone(),
            account_id: r[2].clone(),
            card_id: r[3].clone(),
            dest_account_id: r[4].clone(),
            category_id: r[5].clone(),
            description: r[6].clone(),
            notes: r[7].clone(),
            schedule: schedule_of(&r[8], &r[9], &r[10], &r[11], &r[16]),
            auto: is_one(&r[12]),
            paused: is_one(&r[13]),
            cursor: Cursor::of(&r[14]),
            amounts,
            person: r[15].clone(),
        })
    }

    fn of_rec(r: &Recurrence) -> GenRec {
        GenRec {
            id: r.id,
            kind: Value::Text(kind_text(r.kind).into()),
            account_id: opt(r.account_id),
            card_id: opt(r.card_id),
            dest_account_id: opt(r.dest_account_id),
            category_id: opt(r.category_id),
            description: Value::Text(r.description.clone()),
            notes: Value::Text(r.notes.clone()),
            schedule: schedule_of_rec(r),
            auto: r.auto,
            paused: r.paused,
            cursor: Cursor::of_opt(r.generated_through.as_deref()),
            amounts: r
                .amounts
                .iter()
                .map(|a| (a.from_date.clone(), Value::Integer(a.amount_cents)))
                .collect(),
            person: opt(r.person_id),
        }
    }

    /// `amountOn` sobre os passos crus: o mais recente com `fromDate <= date` (empate: o último da lista); antes
    /// do primeiro, o primeiro; sem passos, 0.
    fn amount_on(&self, date: &str) -> Value {
        let mut best: Option<&(String, Value)> = None;
        let mut first: Option<&(String, Value)> = None;
        for a in &self.amounts {
            if first.is_none_or(|f| !gt(&a.0, &f.0)) {
                first = Some(a);
            }
            if !gt(&a.0, date) && best.is_none_or(|b| !lt(&a.0, &b.0)) {
                best = Some(a);
            }
        }
        best.or(first)
            .map_or(Value::Integer(0), |(_, cents)| cents.clone())
    }
}

/// Uma conta ou categoria como o motivo do bloqueio e o "Repetir todo mês" a veem: o id, o nome cru (o motivo
/// escreve `${name}`; um nome que não é texto quebra o `.trim()` do TS) e `archived === 1`.
struct RefRow {
    id: i64,
    name: JsValue,
    archived: bool,
}

/// `listAccounts(db)`/`listCategories(db)` (o mesmo SQL) lidos só no que as recorrências usam. Nunca falha por
/// causa de um nome, saldo, mãe ou arte fora do tipo: o TS lê qualquer valor ali.
fn ref_rows(db: &Db, sql: &str, archived_at: usize) -> Res<Vec<RefRow>> {
    let mut st = db.conn().prepare(sql)?;
    let rows = st.query_map([], |r| {
        Ok(RefRow {
            id: r.get(0)?,
            name: JsValue::at(r, 1)?,
            archived: JsValue::at(r, archived_at)?.is_one(),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Contas, cartões e categorias, lidos uma vez por passada. Só o que o TS usa delas aqui: id, `archived`, nome
/// (no motivo) e, do cartão, o dia de fechamento (fatura da regra).
struct Refs {
    accounts: Vec<RefRow>,
    cards: Vec<Card>,
    categories: Vec<RefRow>,
}

fn load_refs(db: &Db) -> Res<Refs> {
    Ok(Refs {
        accounts: ref_rows(
            db,
            "SELECT id, name, type, initial_balance_cents, archived FROM accounts ORDER BY id",
            4,
        )?,
        cards: cards_for_validation(db)?,
        categories: ref_rows(
            db,
            "SELECT id, name, kind, parent_id, art_key, archived FROM categories ORDER BY id",
            5,
        )?,
    })
}

/// Uma referência do motivo: o nome (como `${name}` o escreve) e se está arquivada.
type Ref = Option<(String, bool)>;

/// A primeira referência arquivada (conta, destino, cartão, categoria) em texto, ou `None`.
fn archived_reason(account: Ref, dest: Ref, card: Ref, category: Ref) -> Option<String> {
    for (name, archived) in [account, dest].into_iter().flatten() {
        if archived {
            return Some(format!("A conta {name} está arquivada."));
        }
    }
    if let Some((name, true)) = card {
        return Some(format!("O cartão {name} está arquivado."));
    }
    if let Some((name, true)) = category {
        return Some(format!("A categoria {name} está arquivada."));
    }
    None
}

/// Por que a geração está parada: a primeira referência arquivada, ou `None`.
fn blocked_reason(r: &GenRec, refs: &Refs) -> Option<String> {
    let of = |list: &[RefRow], v: &Value| {
        key(v)
            .and_then(|id| list.iter().find(|a| a.id == id))
            .map(|a| (js_text(&a.name), a.archived))
    };
    let card = key(&r.card_id)
        .and_then(|id| refs.cards.iter().find(|c| c.id == id))
        .map(|c| (c.name.clone(), c.archived));
    archived_reason(
        of(&refs.accounts, &r.account_id),
        of(&refs.accounts, &r.dest_account_id),
        card,
        of(&refs.categories, &r.category_id),
    )
}

/// Cursores quebrados já avisados no log neste processo (cada um aparece uma vez, não a cada leitura).
fn report_broken(id: i64, cursor: &str) {
    static REPORTED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let key = format!("{id}:{cursor}");
    let set = REPORTED.get_or_init(|| Mutex::new(HashSet::new()));
    let fresh = set.lock().map(|mut s| s.insert(key)).unwrap_or(true);
    if fresh {
        crate::report!("recorrências: a recorrência {id} tem a data de controle inválida; fica parada até ser reparada");
    }
}

/// As recorrências não encerradas que estão paradas: por referência arquivada (o motivo dela) ou por cursor que
/// pede atenção ([`ATTENTION_REASON`], que vence), qualquer que seja o cursor. Uma consulta.
fn blocked_list(db: &Db, today: &str) -> Res<Vec<(i64, Option<String>)>> {
    let mut st = db.conn().prepare(
        "SELECT r.id, r.generated_through AS gt, a.name AS an, a.archived AS aa, d.name AS dn, d.archived AS da,
       c.name AS cn, c.archived AS ca, g.name AS gn, g.archived AS ga
     FROM recurrences r
       LEFT JOIN accounts a ON a.id = r.account_id
       LEFT JOIN accounts d ON d.id = r.dest_account_id
       LEFT JOIN cards c ON c.id = r.card_id
       LEFT JOIN categories g ON g.id = r.category_id
     WHERE (r.end_date IS NULL OR r.end_date >= ?)
       AND (a.archived = 1 OR d.archived = 1 OR c.archived = 1 OR g.archived = 1 OR (r.generated_through IS NOT NULL
         AND (date(r.generated_through) IS NOT r.generated_through OR r.generated_through > ?)))
     ORDER BY r.id",
    )?;
    let rows = st.query_map(params![today, today], |r| {
        (0..10)
            .map(|i| Ok(cell(r.get_ref(i)?)))
            .collect::<rusqlite::Result<Vec<Value>>>()
    })?;
    let mut out = Vec::new();
    for row in rows {
        let x = row?;
        let id = int(&x[0], "id")?;
        let cursor = Cursor::of(&x[1]);
        if cursor.needs_attention(today) {
            report_broken(
                id,
                &js_string(rusqlite::types::ValueRef::from(&x[1])).unwrap_or_else(|| "null".into()),
            );
            out.push((id, Some(ATTENTION_REASON.to_string())));
            continue;
        }
        let names: Vec<Option<String>> = [2, 4, 6, 8]
            .iter()
            .map(|&i| js_string(ValueRef::from(&x[i])))
            .collect();
        let reference =
            |i: usize| -> Ref { names[i].clone().map(|n| (n, is_one(&x[2 + 2 * i + 1]))) };
        // O `!` do TS não muda nada: se nenhuma referência estiver arquivada pelo `=== 1` do JS, o motivo é `null`
        // (`None`), como lá.
        let reason = archived_reason(reference(0), reference(1), reference(2), reference(3));
        out.push((id, reason));
    }
    Ok(out)
}

fn has_row(db: &Db, id: i64, date: &str) -> Res<bool> {
    Ok(db
        .conn()
        .query_row(
            "SELECT 1 AS x FROM transactions WHERE recurrence_id = ? AND recurrence_date = ?",
            params![id, date],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// Lançamento da ocorrência `date`, sem etiquetas: em conta, `pago` se automática, senão `pendente`; em cartão,
/// `pago` na fatura da regra para a data. Ocorrência que já tem linha é pulada (`false`).
fn insert_occurrence(db: &Db, r: &GenRec, date: &str, refs: &Refs) -> Res<bool> {
    if has_row(db, r.id, date)? {
        return Ok(false);
    }
    let mut invoice_id = Value::Null;
    if r.card_id != Value::Null {
        let card = key(&r.card_id)
            .and_then(|id| refs.cards.iter().find(|c| c.id == id))
            .ok_or(AppError::NotFound("Cartão"))?;
        let stored: Vec<StoredCycle> = list_invoices(db, card.id)?
            .iter()
            .map(StoredCycle::from)
            .collect();
        let month = invoice_month_for(date, card.closing_day, &stored);
        invoice_id = Value::Integer(ensure_invoice(db, card.id, &month)?.id);
    }
    let status = if r.card_id != Value::Null || r.auto {
        "pago"
    } else {
        "pendente"
    };
    let res = db.run(
        "INSERT INTO transactions (kind, status, date, amount_cents, account_id, card_id, dest_account_id, invoice_id,
       recurrence_id, recurrence_date, category_id, description, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (recurrence_id, recurrence_date) WHERE recurrence_id IS NOT NULL DO NOTHING",
        params![
            r.kind,
            status,
            date,
            r.amount_on(date),
            r.account_id,
            r.card_id,
            r.dest_account_id,
            invoice_id,
            r.id,
            date,
            r.category_id,
            r.description,
            r.notes
        ],
    )?;
    if res.changes == 1 && r.person != Value::Null {
        // Só quando a conta fixa é de alguém: as outras não custam um comando a mais por cobrança.
        db.run(
            "INSERT INTO transaction_people (transaction_id, person_id) VALUES (?, ?)",
            params![res.last_insert_rowid, r.person],
        )?;
    }
    Ok(res.changes == 1)
}

/// `dueForGeneration` com a agenda que pode ser inválida (`None`: nenhuma data, o cursor anda como no TS).
fn due(s: Option<&Schedule>, cursor: Option<&str>, paused: bool, today: &str) -> GenPlan {
    match s {
        Some(s) => due_for_generation(s, cursor, paused, false, today),
        None => GenPlan {
            create: Vec::new(),
            through: match cursor {
                Some(c) if is_iso_date(c) && lt(today, c) => c.to_string(),
                _ => today.to_string(),
            },
        },
    }
}

/// Uma passada de uma recorrência: as linhas devidas e o cursor novo, numa transação. Falha (nada fica gravado)
/// se algo falhar. Cursor inválido no banco: nada é gerado nem gravado (o guardado fica, à espera de
/// [`repair_recurrence`]); assim pausar, encerrar e excluir continuam funcionando nela.
fn generate_one(db: &Db, r: &GenRec, refs: &Refs, today: &str) -> Res<usize> {
    if !is_iso_date(today) {
        return Err(AppError::Internal(format!(
            "recorrência {}: data de hoje inválida ({today})",
            r.id
        )));
    }
    let cursor = match &r.cursor {
        Cursor::Null => None,
        Cursor::Text(c) if is_iso_date(c) => Some(c.as_str()),
        _ => return Ok(0),
    };
    let plan = if blocked_reason(r, refs).is_some() {
        // Só segura o dia de hoje se houver cobrança hoje (desarquivando hoje, ela ainda entra); nos outros dias
        // fica em dia, e a passada seguinte não precisa nem olhar para ela.
        let until = if occurrences_of(r.schedule.as_ref(), today, today).is_empty() {
            today.to_string()
        } else {
            yesterday_of(today)
        };
        GenPlan {
            create: Vec::new(),
            through: match cursor {
                Some(c) if gt(c, &until) => c.to_string(),
                _ => until,
            },
        }
    } else {
        due(r.schedule.as_ref(), cursor, r.paused, today)
    };
    if !is_iso_date(&plan.through) {
        return Err(AppError::Internal(format!(
            "recorrência {}: cursor calculado inválido ({})",
            r.id, plan.through
        )));
    }
    db.transaction(|| {
        let mut created = 0;
        for d in &plan.create {
            if insert_occurrence(db, r, d, refs)? {
                created += 1;
            }
        }
        if Some(plan.through.as_str()) != cursor {
            db.run(
                "UPDATE recurrences SET generated_through = ? WHERE id = ?",
                params![plan.through, r.id],
            )?;
        }
        Ok(created)
    })
}

/// O `e.message` do TS.
fn message(e: &AppError) -> String {
    match e {
        AppError::Sqlite(e) => error_message(e),
        e => e.to_string(),
    }
}

/// Gera as ocorrências devidas de todas as recorrências, cada uma na sua transação (uma que falha não segura as
/// outras). Nunca falha: falhas vão para o log e para `failed`. `blocked` traz todas as não encerradas paradas
/// por arquivamento e as que pedem atenção ([`ATTENTION_REASON`]: cursor inválido ou depois de hoje; cursor
/// mantido, nada gerado, avisadas no log uma vez por processo).
pub fn run_generation(db: &Db, today: &str) -> GenerationSummary {
    let mut summary = GenerationSummary::default();
    if let Err(e) = run_into(db, today, &mut summary) {
        crate::report!("recorrências: a geração falhou: {}", message(&e));
    }
    summary
}

fn run_into(db: &Db, today: &str, summary: &mut GenerationSummary) -> Res<()> {
    if !is_iso_date(today) {
        return Err(AppError::Internal(format!(
            "data de hoje inválida ({today})"
        )));
    }
    // As paradas (arquivadas e as que pedem atenção) vêm desta consulta; as de cursor quebrado não entram na
    // seguinte, então não custam nada a mais a cada leitura.
    summary.blocked = blocked_list(db, today)?;
    let rows = raw_rows(
        db,
        &format!(
            "SELECT {COLUMNS} FROM recurrences
       WHERE generated_through IS NULL OR (generated_through < ? AND date(generated_through) IS generated_through)
       ORDER BY id"
        ),
        [today],
    )?;
    if rows.is_empty() {
        return Ok(());
    }
    // Passos e referências: se a leitura falhar onde o TS não falharia (uma coluna presa por CHECK, gravada fora
    // dela), cada recorrência devida fica em `failed` com o motivo; a geração nunca para calada.
    let shared = amounts_by(db, None).and_then(|a| Ok((a, load_refs(db)?)));
    for row in rows {
        let id = int(&row[0], "id")?;
        let result = match &shared {
            Ok((amounts, refs)) => GenRec::of_row(&row, steps_of(amounts, id))
                .and_then(|r| generate_one(db, &r, refs, today)),
            Err(e) => Err(AppError::Internal(message(e))),
        };
        match result {
            Ok(n) => summary.created += n,
            Err(e) => {
                let m = message(&e);
                crate::report!("recorrências: a geração da recorrência {id} falhou: {m}");
                summary.failed.push((id, m));
            }
        }
    }
    Ok(())
}

/// Gera as ocorrências devidas de todas as recorrências; idempotente. Devolve quantas linhas criou. Nunca falha.
pub fn generate_due(db: &Db, today: &str) -> usize {
    run_generation(db, today).created
}

/// Chamar logo ANTES de arquivar uma conta, cartão ou categoria: tudo o que vence até hoje, inclusive a cobrança
/// do próprio dia, é cobrado (uma vez) enquanto a referência ainda está ativa. Par com [`prepare_unarchive`].
pub fn prepare_archive(db: &Db, today: &str) {
    run_generation(db, today);
}

/// Chamar logo ANTES de desarquivar: o cursor das bloqueadas anda pela regra do bloqueio, e o período bloqueado
/// nunca é cobrado depois. Desarquivando no dia de uma cobrança, ela ainda entra (uma vez).
pub fn prepare_unarchive(db: &Db, today: &str) {
    run_generation(db, today);
}

/// Gera a recorrência `id` agora, dentro da transação de quem chamou (falha desfaz a operação inteira).
fn generate_now(db: &Db, id: i64, today: &str) -> Res<Recurrence> {
    let r = get_recurrence(db, id)?;
    generate_one(db, &GenRec::of_rec(&r), &load_refs(db)?, today)?;
    get_recurrence(db, id)
}

// ---- Escrita ----

/// O que se grava de uma recorrência (`RecurrencePatch` do TS), depois de `normalized`.
struct Fields {
    kind: TxKind,
    account_id: Option<i64>,
    card_id: Option<i64>,
    dest_account_id: Option<i64>,
    category_id: Option<i64>,
    description: String,
    notes: String,
    unit: RecurrenceUnit,
    every: i64,
    start_date: String,
    end_date: Option<String>,
    auto: bool,
}

/// A pessoa de uma conta fixa: `person` (já conferida) ou ninguém.
fn set_person(db: &Db, id: i64, person: Option<i64>) -> Res<()> {
    db.run(
        "DELETE FROM recurrence_people WHERE recurrence_id = ?",
        [id],
    )?;
    if let Some(p) = person {
        db.run(
            "INSERT INTO recurrence_people (recurrence_id, person_id) VALUES (?, ?)",
            [id, p],
        )?;
    }
    Ok(())
}

fn person_exists(db: &Db, id: i64) -> Res<bool> {
    Ok(db
        .conn()
        .query_row("SELECT 1 FROM people WHERE id = ?", [id], |_| Ok(()))
        .optional()?
        .is_some())
}

/// A pessoa que a conta fixa fica tendo: a pedida (ausente = a que já tinha, ou ninguém numa nova). Pessoa que não
/// existe, ou numa transferência → 'pessoa'; uma transferência sem pessoa pedida fica sem a que tinha.
fn person_for(
    db: &Db,
    kind: TxKind,
    asked: Option<Option<i64>>,
    stored: Option<i64>,
) -> Res<Option<i64>> {
    let chosen = match asked {
        Some(p) => p,
        None if kind == TxKind::Transferencia => None,
        None => stored,
    };
    if let Some(p) = chosen {
        if kind == TxKind::Transferencia || !person_exists(db, p)? {
            return Err(AppError::validation(&["pessoa"]));
        }
    }
    Ok(chosen)
}

/// A regra do dia útil de uma conta fixa: a dada (já conferida) ou nenhuma.
fn set_rule(db: &Db, id: i64, rule: Option<i64>) -> Res<()> {
    db.run("DELETE FROM recurrence_rules WHERE recurrence_id = ?", [id])?;
    if let Some(n) = rule {
        db.run(
            "INSERT INTO recurrence_rules (recurrence_id, business_day) VALUES (?, ?)",
            [id, n],
        )?;
    }
    Ok(())
}

/// A regra que a conta fixa fica tendo: a pedida (ausente = a que já tinha, ou nenhuma numa nova). Só no mensal, -1
/// ou de 1 a 20 → senão 'dia-util'. Uma que deixa de ser mensal sem pedir perde a regra.
fn rule_for(
    unit: RecurrenceUnit,
    asked: Option<Option<i64>>,
    stored: Option<i64>,
) -> Res<Option<i64>> {
    let chosen = match asked {
        Some(r) => r,
        None if unit != RecurrenceUnit::Mes => None,
        None => stored,
    };
    if let Some(n) = chosen {
        if unit != RecurrenceUnit::Mes || !crate::core::business_days::valid_rule(n) {
            return Err(AppError::validation(&["dia-util"]));
        }
    }
    Ok(chosen)
}

/// O início de uma conta fixa nova num dia útil: a primeira cobrança pela regra de `start` em diante (a do mês de
/// `start`, ou a do mês seguinte da agenda se a do mês já passou). Assim o início é sempre uma cobrança.
fn first_on_rule(start: &str, every: i64, rule: Option<i64>) -> String {
    let Some(n) = rule else {
        return start.to_string();
    };
    let here = crate::core::business_days::business_day_of(&start[..7], n);
    if here.as_str() >= start {
        return here;
    }
    let next = crate::shared::dates::add_months(&format!("{}-01", &start[..7]), every.max(1));
    crate::core::business_days::business_day_of(&next[..7], n)
}

/// Cartão é sempre automático (a observação já é texto: a guarda e o tipo garantem).
fn normalized_input(i: &RecurrenceInput) -> RecurrenceInput {
    RecurrenceInput {
        auto: i.card_id.is_some() || i.auto,
        ..i.clone()
    }
}

fn fields_of(i: &RecurrenceInput) -> Fields {
    Fields {
        kind: i.kind,
        account_id: i.account_id,
        card_id: i.card_id,
        dest_account_id: i.dest_account_id,
        category_id: i.category_id,
        description: i.description.clone(),
        notes: i.notes.clone(),
        unit: i.unit,
        every: i.every,
        start_date: i.start_date.clone(),
        end_date: i.end_date.clone(),
        auto: i.auto,
    }
}

fn input_of_patch(p: &RecurrencePatch, amount_cents: i64) -> RecurrenceInput {
    RecurrenceInput {
        kind: p.kind,
        account_id: p.account_id,
        card_id: p.card_id,
        dest_account_id: p.dest_account_id,
        category_id: p.category_id,
        description: p.description.clone(),
        notes: p.notes.clone(),
        unit: p.unit,
        every: p.every,
        start_date: p.start_date.clone(),
        end_date: p.end_date.clone(),
        auto: p.auto,
        amount_cents,
        person_id: p.person_id,
        business_day: p.business_day,
    }
}

fn assert_valid(db: &Db, i: &RecurrenceInput, today: &str, stored: Option<&Recurrence>) -> Res<()> {
    let (accounts, categories, cards) = (
        accounts_for_validation(db)?,
        categories_for_validation(db)?,
        cards_for_validation(db)?,
    );
    let ctx = RecCtx {
        accounts: &accounts,
        categories: &categories,
        cards: &cards,
        today,
        stored,
    };
    let errors = validate_recurrence(i, &ctx);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(AppError::validation(&errors))
    }
}

fn id_floor(db: &Db) -> Res<i64> {
    let n = db.conn().query_row(
        "SELECT MAX(COALESCE((SELECT MAX(id) FROM recurrences), 0),
              COALESCE((SELECT MAX(recurrence_id) FROM transactions), 0)) + 1 AS n",
        [],
        |r| Ok(cell(r.get_ref(0)?)),
    )?;
    int(&n, "piso do contador")
}

/// O que `insertRecurrence` recebe a mais: o id (restaurar), a marca de pausa e o cursor.
#[derive(Default)]
struct Extra<'a> {
    id: Option<i64>,
    paused: bool,
    generated_through: Option<&'a str>,
}

/// Grava a recorrência com um id novo do contador, ou com `extra.id` (restaurar: o id dela, nunca dado a outra).
fn insert_recurrence(db: &Db, i: &Fields, extra: &Extra) -> Res<i64> {
    let id = match extra.id {
        Some(id) => id,
        None => next_in_sequence(db, ID_KEY, || id_floor(db))?,
    };
    db.run(
        "INSERT INTO recurrences (id, kind, account_id, card_id, dest_account_id, category_id, description, notes,
       unit, every, start_date, end_date, auto, paused, generated_through)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![
            id,
            kind_text(i.kind),
            i.account_id,
            i.card_id,
            i.dest_account_id,
            i.category_id,
            js_trim(&i.description),
            i.notes,
            unit_text(i.unit),
            i.every,
            i.start_date,
            i.end_date,
            i64::from(i.auto),
            i64::from(extra.paused),
            extra.generated_through
        ],
    )?;
    if extra.id.is_some() {
        keep_sequence_above(db, ID_KEY, id)?;
    }
    Ok(id)
}

fn insert_amounts(db: &Db, id: i64, amounts: &[AmountStep]) -> Res<()> {
    for a in amounts {
        db.run(
            "INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (?, ?, ?)",
            params![id, a.from_date, a.amount_cents],
        )?;
    }
    Ok(())
}

/// Datas depois do cursor que já têm linha (pagas antes do dia), por recorrência. Uma consulta.
fn settled_ahead(db: &Db) -> Res<Vec<(i64, Vec<String>)>> {
    let mut st = db.conn().prepare(
        "SELECT t.recurrence_id AS id, t.recurrence_date AS d FROM transactions t JOIN recurrences r ON r.id = t.recurrence_id
     WHERE r.generated_through IS NULL OR t.recurrence_date > r.generated_through",
    )?;
    let rows = st.query_map([], |r| Ok((cell(r.get_ref(0)?), js_string(r.get_ref(1)?))))?;
    let mut map: Vec<(i64, Vec<String>)> = Vec::new();
    for row in rows {
        let (id, d) = row?;
        let id = int(&id, "recorrência paga antes")?;
        let d = d.unwrap_or_else(|| "null".into());
        match map.iter_mut().find(|(k, _)| *k == id) {
            Some((_, set)) => set.push(d),
            None => map.push((id, vec![d])),
        }
    }
    Ok(map)
}

/// Recorrências com estado, motivo da pausa, valor de hoje e a próxima cobrança, em ordem de criação.
pub fn list_recurrences(db: &Db, today: &str) -> Res<Vec<RecurrenceView>> {
    let amounts = amounts_by(db, None)?;
    let refs = load_refs(db)?;
    let ahead = settled_ahead(db)?;
    let yesterday = yesterday_of(today);
    let rows = raw_rows(
        db,
        &format!("SELECT {COLUMNS} FROM recurrences ORDER BY id"),
        [],
    )?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let id = int(&row[0], "id")?;
        let r = to_recurrence(&row, &steps_of(&amounts, id))?;
        let cursor = Cursor::of_opt(r.generated_through.as_deref());
        let blocked = if cursor.needs_attention(today) {
            Some(ATTENTION_REASON.to_string())
        } else {
            blocked_reason(&GenRec::of_rec(&r), &refs)
        };
        let state = if r.end_date.as_deref().is_some_and(|e| lt(e, today)) {
            RecurrenceState::Encerrada
        } else if r.paused || blocked.is_some() {
            RecurrenceState::Pausada
        } else {
            RecurrenceState::Ativa
        };
        let mut next_date = None;
        if state != RecurrenceState::Encerrada {
            let mut after = r
                .generated_through
                .clone()
                .unwrap_or_else(|| add_days(&r.start_date, -1));
            if state == RecurrenceState::Pausada && lt(&after, &yesterday) {
                after = yesterday.clone();
            }
            if !is_iso_date(&after) {
                after = yesterday.clone();
            }
            let paid = ahead.iter().find(|(k, _)| *k == r.id).map(|(_, s)| s);
            let schedule = schedule_of_rec(&r);
            for _ in 0..100 {
                next_date = schedule.as_ref().and_then(|s| next_occurrence(s, &after));
                match &next_date {
                    Some(d) if paid.is_some_and(|p| p.contains(d)) => after = d.clone(),
                    _ => break,
                }
            }
        }
        let current = amount_on(&r.amounts, today);
        out.push(RecurrenceView {
            paused_reason: if state == RecurrenceState::Pausada {
                blocked
            } else {
                None
            },
            state,
            current_amount_cents: current,
            next_date,
            recurrence: r,
        });
    }
    Ok(out)
}

/// Cria (cartão força automática) e gera na hora o que já é devido, numa transação.
pub fn create_recurrence(db: &Db, i: &RecurrenceInput, today: &str) -> Res<Recurrence> {
    db.transaction(|| {
        let mut input = normalized_input(i);
        assert_valid(db, &input, today, None)?;
        let person = person_for(db, input.kind, input.person_id, None)?;
        let rule = rule_for(input.unit, input.business_day, None)?;
        input.start_date = first_on_rule(&input.start_date, input.every, rule);
        if input
            .end_date
            .as_deref()
            .is_some_and(|e| e < input.start_date.as_str())
        {
            return Err(AppError::validation(&["fim"]));
        }
        let id = insert_recurrence(db, &fields_of(&input), &Extra::default())?;
        set_person(db, id, person)?;
        set_rule(db, id, rule)?;
        insert_amounts(
            db,
            id,
            &[AmountStep {
                from_date: input.start_date.clone(),
                amount_cents: input.amount_cents,
            }],
        )?;
        generate_now(db, id, today)
    })
}

/// Passos de valor com o início movido para `start`: o valor que valia em `start` passa a ser o primeiro.
fn rebased(amounts: &[AmountStep], start: &str) -> Vec<AmountStep> {
    let mut out = vec![AmountStep {
        from_date: start.to_string(),
        amount_cents: amount_on(amounts, start),
    }];
    out.extend(amounts.iter().filter(|a| gt(&a.from_date, start)).cloned());
    out
}

/// Ocorrência depois do cursor que já tem linha (paga antes do dia).
fn paid_ahead(db: &Db, r: &Recurrence) -> Res<bool> {
    Ok(db
        .conn()
        .query_row(
            "SELECT 1 AS x FROM transactions WHERE recurrence_id = ? AND (? IS NULL OR recurrence_date > ?)",
            params![r.id, r.generated_through, r.generated_through],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// Data final aceita ao encerrar: de ontem em diante e não antes do início → senão 'fim'.
fn assert_end_date(last_date: &str, start_date: &str, today: &str) -> Res<()> {
    if !is_tx_date(last_date) || lt(last_date, &yesterday_of(today)) || lt(last_date, start_date) {
        return Err(AppError::validation(&["fim"]));
    }
    Ok(())
}

/// Grava a data final (já conferida). Reativar (`None`) uma já encerrada gera antes o que faltava até o fim
/// antigo e só então leva o cursor para ontem: o período encerrado nunca é cobrado, o de antes dele sim.
fn apply_end(db: &Db, r: &Recurrence, last_date: Option<&str>, today: &str) -> Res<()> {
    let ended = r.end_date.as_deref().is_some_and(|e| lt(e, today));
    if last_date.is_none() && ended && !Cursor::of_opt(r.generated_through.as_deref()).bad() {
        generate_one(db, &GenRec::of_rec(r), &load_refs(db)?, today)?;
        let cursor = get_recurrence(db, r.id)?.generated_through;
        db.run(
            "UPDATE recurrences SET end_date = NULL, generated_through = ? WHERE id = ?",
            params![reopened_cursor(cursor.as_deref(), today), r.id],
        )?;
    } else {
        db.run(
            "UPDATE recurrences SET end_date = ? WHERE id = ?",
            params![last_date, r.id],
        )?;
    }
    Ok(())
}

/// Muda o que vale para as próximas cobranças; as linhas já criadas não mudam. O início só muda se nada foi
/// gerado ainda (nenhuma linha e o cursor antes do início) → senão 'inicio'; mudando, a agenda recomeça.
/// Frequência com uma ocorrência futura já paga antes do dia → 'frequencia-paga'. A data final segue a regra de
/// [`end_recurrence`] quando muda ('fim'; reativar não cobra o período encerrado).
pub fn update_recurrence(db: &Db, id: i64, p: &RecurrencePatch, today: &str) -> Res<Recurrence> {
    db.transaction(|| {
        let stored = get_recurrence(db, id)?;
        let input = normalized_input(&input_of_patch(p, amount_on(&stored.amounts, today)));
        assert_valid(db, &input, today, Some(&stored))?;
        let person = person_for(db, input.kind, input.person_id, stored.person_id)?;
        let rule = rule_for(input.unit, input.business_day, stored.business_day)?;
        let start_changed = input.start_date != stored.start_date;
        if start_changed {
            let generated = stored
                .generated_through
                .as_deref()
                .is_some_and(|g| !lt(g, &stored.start_date))
                || db
                    .conn()
                    .query_row(
                        "SELECT 1 AS x FROM transactions WHERE recurrence_id = ?",
                        [id],
                        |_| Ok(()),
                    )
                    .optional()?
                    .is_some();
            if generated {
                return Err(AppError::validation(&["inicio"]));
            }
        }
        if (input.unit != stored.unit || input.every != stored.every || rule != stored.business_day)
            && paid_ahead(db, &stored)?
        {
            return Err(AppError::validation(&["frequencia-paga"]));
        }
        let end_date = input.end_date.as_deref();
        if end_date != stored.end_date.as_deref() {
            if let Some(end) = end_date {
                assert_end_date(end, &input.start_date, today)?;
            }
            // Com o início mudando nada foi gerado e a agenda recomeça: não há o que gerar antes.
            if !start_changed {
                apply_end(db, &stored, end_date, today)?;
            }
        }
        let cursor = if start_changed {
            None
        } else {
            get_recurrence(db, id)?.generated_through
        };
        let f = fields_of(&input);
        db.run(
            "UPDATE recurrences SET kind = ?, account_id = ?, card_id = ?, dest_account_id = ?, category_id = ?, description = ?,
         notes = ?, unit = ?, every = ?, start_date = ?, end_date = ?, auto = ?, generated_through = ? WHERE id = ?",
            params![
                kind_text(f.kind),
                f.account_id,
                f.card_id,
                f.dest_account_id,
                f.category_id,
                js_trim(&f.description),
                f.notes,
                unit_text(f.unit),
                f.every,
                f.start_date,
                end_date,
                i64::from(f.auto),
                cursor,
                id
            ],
        )?;
        if person != stored.person_id {
            set_person(db, id, person)?;
        }
        if rule != stored.business_day {
            set_rule(db, id, rule)?;
        }
        if start_changed {
            db.run(
                "DELETE FROM recurrence_amounts WHERE recurrence_id = ?",
                [id],
            )?;
            insert_amounts(db, id, &rebased(&stored.amounts, &input.start_date))?;
        }
        generate_now(db, id, today)
    })
}

/// Saída para uma recorrência que pede atenção (cursor inválido ou depois de hoje): o cursor vai para ontem.
/// Nada do passado desconhecido é cobrado; a cobrança volta na próxima ocorrência de hoje em diante (a de hoje
/// entra). Recorrência que não pede atenção → 'reparo'.
pub fn repair_recurrence(db: &Db, id: i64, today: &str) -> Res<Recurrence> {
    db.transaction(|| {
        let r = get_recurrence(db, id)?;
        if !is_iso_date(today)
            || !Cursor::of_opt(r.generated_through.as_deref()).needs_attention(today)
        {
            return Err(AppError::validation(&["reparo"]));
        }
        db.run(
            "UPDATE recurrences SET generated_through = ? WHERE id = ?",
            params![yesterday_of(today), id],
        )?;
        generate_now(db, id, today)
    })
}

/// Pausar gera antes o que já venceu (até hoje). Retomar põe o cursor em ontem (o período pausado nunca é
/// cobrado) e gera: a cobrança do dia da retomada entra.
pub fn set_paused(db: &Db, id: i64, paused: bool, today: &str) -> Res<Recurrence> {
    db.transaction(|| {
        let r = get_recurrence(db, id)?;
        if paused {
            generate_one(db, &GenRec::of_rec(&r), &load_refs(db)?, today)?;
            db.run("UPDATE recurrences SET paused = 1 WHERE id = ?", [id])?;
            return get_recurrence(db, id);
        }
        // Cursor quebrado não é reescrito (fica à espera do reparo); só a marca muda.
        let cursor = r.generated_through.as_deref();
        if r.paused && Cursor::of_opt(cursor).bad() {
            db.run("UPDATE recurrences SET paused = 0 WHERE id = ?", [id])?;
        } else if r.paused {
            db.run(
                "UPDATE recurrences SET paused = 0, generated_through = ? WHERE id = ?",
                params![reopened_cursor(cursor, today), id],
            )?;
        }
        generate_now(db, id, today)
    })
}

/// Encerrar: a última cobrança possível é `last_date` (de ontem em diante, nunca antes do início → senão 'fim');
/// nada é apagado e os pendentes continuam pendentes. `None` reativa; uma já encerrada primeiro gera o que
/// faltava até o fim antigo e volta a cobrar a partir de hoje, sem o período encerrado.
pub fn end_recurrence(db: &Db, id: i64, last_date: Option<&str>, today: &str) -> Res<Recurrence> {
    db.transaction(|| {
        let r = get_recurrence(db, id)?;
        if let Some(d) = last_date {
            assert_end_date(d, &r.start_date, today)?;
        }
        apply_end(db, &r, last_date, today)?;
        generate_now(db, id, today)
    })
}

/// Valor novo a partir de `from_date`, que tem de ser depois do cursor (a última data já olhada pela geração) e
/// não antes do início → senão [`AppError::AmountDate`] (código 'valor-data', com a primeira data aceita). Assim o
/// valor de uma data já cobrada nunca muda. Um passo que começa nessa mesma data permitida é trocado.
pub fn change_amount(db: &Db, id: i64, from_date: &str, amount_cents: i64) -> Res<Recurrence> {
    db.transaction(|| {
        let r = get_recurrence(db, id)?;
        let after_cursor = match r.generated_through.as_deref() {
            Some(c) if is_iso_date(c) => add_days(c, 1),
            _ => r.start_date.clone(),
        };
        let first_allowed = if gt(&after_cursor, &r.start_date) {
            after_cursor
        } else {
            r.start_date.clone()
        };
        let value_ok = (1..=MAX_CENTS).contains(&amount_cents);
        if !is_tx_date(from_date) || lt(from_date, &first_allowed) {
            let mut codes = vec!["valor-data".to_string()];
            if !value_ok {
                codes.push("valor".into());
            }
            return Err(AppError::AmountDate {
                first_allowed,
                codes,
            });
        }
        if !value_ok {
            return Err(AppError::validation(&["valor"]));
        }
        db.run(
            "INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (?, ?, ?)
       ON CONFLICT (recurrence_id, from_date) DO UPDATE SET amount_cents = excluded.amount_cents",
            params![id, from_date, amount_cents],
        )?;
        get_recurrence(db, id)
    })
}

/// "Mudar o dia ou onde cobra" numa transação só: encerra a antiga em `m.last_date` (regra de
/// [`end_recurrence`]), cria a nova com a data final da antiga (regra de [`create_recurrence`]) e passa para ela
/// as mudanças de valor (regra de [`change_amount`]). Qualquer recusa desfaz tudo. A antiga que já para em
/// `last_date` ou antes → 'encerrada': um segundo envio do mesmo pedido nunca cria outra nova. Devolve a nova.
pub fn move_recurrence(db: &Db, id: i64, m: &RecurrenceMove, today: &str) -> Res<Recurrence> {
    db.transaction(|| {
        let old = get_recurrence(db, id)?;
        if old.end_date.as_deref().is_some_and(|e| !gt(e, &m.last_date)) {
            return Err(AppError::Expected {
                message: "Esta conta fixa já foi encerrada nessa data, e nada foi mudado agora. Feche e abra de novo para ver como ela está.".into(),
                codes: vec!["encerrada".into()],
            });
        }
        assert_end_date(&m.last_date, &old.start_date, today)?;
        apply_end(db, &old, Some(&m.last_date), today)?;
        generate_now(db, id, today)?;
        let i = &m.input;
        let input = RecurrenceInput {
            kind: i.kind,
            account_id: i.account_id,
            card_id: i.card_id,
            dest_account_id: i.dest_account_id,
            category_id: i.category_id,
            description: i.description.clone(),
            notes: i.notes.clone(),
            unit: i.unit,
            every: i.every,
            start_date: i.start_date.clone(),
            end_date: old.end_date.clone(),
            auto: i.auto,
            amount_cents: i.amount_cents,
            // A nova é de quem a antiga era, a não ser que o pedido diga outra coisa.
            person_id: Some(match i.person_id {
                Some(p) => p,
                None if i.kind == TxKind::Transferencia => None,
                None => old.person_id,
            }),
            // E cobra no dia útil da antiga, idem (só no mensal).
            business_day: Some(match i.business_day {
                Some(r) => r,
                None if i.unit != RecurrenceUnit::Mes => None,
                None => old.business_day,
            }),
        };
        let created = create_recurrence(db, &input, today)?;
        for step in &m.steps {
            change_amount(db, created.id, &step.from_date, step.amount_cents)?;
        }
        get_recurrence(db, created.id)
    })
}

/// Paga antes do dia uma ocorrência real da agenda ainda não gerada (depois do cursor e sem linha → senão
/// 'data'): linha paga na data e conta do pagamento, com `recurrence_date` = a ocorrência, que a geração depois
/// pula. Pagamento depois de `today` → 'data'. Recorrência no cartão → 'cartao' (é sempre automática).
pub fn settle_occurrence(
    db: &Db,
    id: i64,
    occurrence: &str,
    pay_date: &str,
    pay_account_id: i64,
    today: &str,
) -> Res<Transaction> {
    db.transaction(|| {
        let r = get_recurrence(db, id)?;
        if r.card_id.is_some() {
            return Err(AppError::validation(&["cartao"]));
        }
        let real = is_iso_date(occurrence)
            && occurrences_of(schedule_of_rec(&r).as_ref(), occurrence, occurrence)
                .iter()
                .any(|d| d == occurrence);
        let generated = r
            .generated_through
            .as_deref()
            .is_some_and(|g| !gt(occurrence, g));
        if !real || generated || has_row(db, id, occurrence)? || gt(pay_date, today) {
            return Err(AppError::validation(&["data"]));
        }
        let t = create_transaction(
            db,
            &TransactionInput {
                kind: r.kind,
                status: TxStatus::Pago,
                date: pay_date.to_string(),
                amount_cents: amount_on(&r.amounts, occurrence),
                account_id: Some(pay_account_id),
                card_id: None,
                dest_account_id: r.dest_account_id,
                category_id: r.category_id,
                description: r.description.clone(),
                notes: r.notes.clone(),
                tags: Vec::new(),
                invoice_month: None,
                installments: None,
                person_id: Some(r.person_id),
            },
        )?;
        db.run(
            "UPDATE transactions SET recurrence_id = ?, recurrence_date = ? WHERE id = ?",
            params![id, occurrence, t.id],
        )?;
        Ok(Transaction {
            recurrence: Some(crate::shared::types::RecurrenceLink {
                id,
                date: occurrence.to_string(),
            }),
            ..t
        })
    })
}

/// "Repetir todo mês": recorrência mensal com início na data do lançamento, ligada a ele, com o cursor nessa
/// data (o mês dele não é cobrado de novo). Lançamento já ligado → 'frequencia'; pagamento de fatura →
/// 'destino'; parcela → 'cartao'. Descrição vazia usa o nome da categoria (ou "Transferência").
pub fn from_transaction(db: &Db, tx_id: i64, auto: bool, today: &str) -> Res<Recurrence> {
    db.transaction(|| {
        // Ação rara, de um clique.
        let t = get_transaction(db, tx_id)?.ok_or(AppError::NotFound("Lançamento"))?;
        if t.recurrence.is_some() {
            return Err(AppError::validation(&["frequencia"]));
        }
        if t.dest_card_id.is_some() {
            return Err(AppError::validation(&["destino"]));
        }
        if t.installment.is_some() {
            return Err(AppError::validation(&["cartao"]));
        }
        // `listCategories(db).find(...)?.name ?? ''`: o nome cru. Um nome que não é texto (blob) só importa se a
        // descrição estiver vazia: aí o TS chama `.trim()` num `Uint8Array` e lança (TypeError).
        let fallback: JsValue = if t.kind == TxKind::Transferencia {
            JsValue::Text("Transferência".into())
        } else {
            ref_rows(
                db,
                "SELECT id, name, kind, parent_id, art_key, archived FROM categories ORDER BY id",
                5,
            )?
            .into_iter()
            .find(|c| Some(c.id) == t.category_id)
            .map_or(JsValue::Text(String::new()), |c| c.name)
        };
        let trimmed = js_trim(&t.description);
        let source = if trimmed.is_empty() {
            match &fallback {
                JsValue::Text(s) => s.as_str(),
                _ => {
                    return Err(AppError::Internal(
                        "TypeError: (t.description.trim() || fallback).slice(...).trim is not a function"
                            .into(),
                    ))
                }
            }
        } else {
            trimmed
        };
        let description = js_trim(&js_slice(source, 0, 60)).to_string();
        let input = normalized_input(&RecurrenceInput {
            business_day: None,
            kind: t.kind,
            account_id: t.account_id,
            card_id: t.card_id,
            dest_account_id: t.dest_account_id,
            category_id: t.category_id,
            description,
            notes: t.notes.clone(),
            unit: RecurrenceUnit::Mes,
            every: 1,
            start_date: t.date.clone(),
            end_date: None,
            auto,
            amount_cents: t.amount_cents,
            person_id: Some(t.person_id),
        });
        assert_valid(db, &input, today, None)?;
        // Lançamento com data futura: o cursor fica em hoje (cursor depois de hoje pede atenção); a ocorrência da
        // data dele já tem a linha ligada e a geração a pula.
        let cursor = if lt(&t.date, today) {
            t.date.as_str()
        } else {
            today
        };
        let extra = Extra {
            generated_through: Some(cursor),
            ..Extra::default()
        };
        let id = insert_recurrence(db, &fields_of(&input), &extra)?;
        set_person(db, id, t.person_id.filter(|_| t.kind != TxKind::Transferencia))?;
        insert_amounts(
            db,
            id,
            &[AmountStep {
                from_date: input.start_date.clone(),
                amount_cents: input.amount_cents,
            }],
        )?;
        db.run(
            "UPDATE transactions SET recurrence_id = ?, recurrence_date = ? WHERE id = ?",
            params![id, t.date, t.id],
        )?;
        generate_now(db, id, today)
    })
}

/// Exclui a recorrência. Com `remove_unpaid`, as linhas pendentes dela são apagadas (e devolvidas); as outras
/// ficam, desligadas pelo banco (`SET NULL`), com a data da ocorrência. Devolve tudo para desfazer.
pub fn remove_recurrence(db: &Db, id: i64, remove_unpaid: bool) -> Res<RecurrenceRemoval> {
    remove_recurrence_rows(db, id, remove_unpaid, false)
}

/// [`remove_recurrence`] que, com `remove_paid`, apaga também as linhas pagas dela (o saldo volta a ser o de
/// antes da conta fixa). Tudo o que sai vai em `removed`, para o desfazer pôr de volta.
pub fn remove_recurrence_rows(
    db: &Db,
    id: i64,
    remove_unpaid: bool,
    remove_paid: bool,
) -> Res<RecurrenceRemoval> {
    db.transaction(|| {
        let recurrence = get_recurrence(db, id)?;
        let date_of = |t: &Transaction| {
            t.recurrence
                .as_ref()
                .map(|r| r.date.clone())
                .unwrap_or_default()
        };
        let mut linked: Vec<Transaction> = linked_to_recurrence(db, id)?
            .into_iter()
            .filter(|t| t.recurrence.as_ref().is_some_and(|r| r.id == id))
            .collect();
        linked.sort_by(|a, b| js_cmp(&date_of(a), &date_of(b)).then(a.id.cmp(&b.id)));
        let removed: Vec<Transaction> = linked
            .iter()
            .filter(|t| match t.status {
                TxStatus::Pendente => remove_unpaid,
                TxStatus::Pago => remove_paid,
            })
            .cloned()
            .collect();
        for t in &removed {
            // O que virou aporte de uma caixinha só sai por lá.
            crate::invest::store::assert_free(db, t.id)?;
            // Etiquetas em cascata.
            db.run("DELETE FROM transactions WHERE id = ?", [t.id])?;
        }
        // Passos em cascata; linhas desligadas.
        db.run("DELETE FROM recurrences WHERE id = ?", [id])?;
        let unlinked = linked
            .iter()
            .filter(|t| !removed.iter().any(|x| x.id == t.id))
            .map(|t| t.id)
            .collect();
        Ok(RecurrenceRemoval {
            recurrence,
            removed,
            unlinked,
        })
    })
}

/// Confere o que vai voltar: a forma (referências arquivadas valem, são as dela), passos, cursor e marcas.
fn restore_errors(db: &Db, r: &Recurrence) -> Res<Vec<String>> {
    let mut first: Option<&AmountStep> = None;
    for a in &r.amounts {
        if first.is_none_or(|f| lt(&a.from_date, &f.from_date)) {
            first = Some(a);
        }
    }
    let input = RecurrenceInput {
        kind: r.kind,
        account_id: r.account_id,
        card_id: r.card_id,
        dest_account_id: r.dest_account_id,
        category_id: r.category_id,
        description: r.description.clone(),
        notes: r.notes.clone(),
        unit: r.unit,
        every: r.every,
        start_date: r.start_date.clone(),
        end_date: r.end_date.clone(),
        auto: r.auto,
        amount_cents: first.map_or(0, |a| a.amount_cents),
        person_id: None,
        business_day: None,
    };
    let (accounts, categories, cards) = (
        accounts_for_validation(db)?,
        categories_for_validation(db)?,
        cards_for_validation(db)?,
    );
    let ctx = RecCtx {
        accounts: &accounts,
        categories: &categories,
        cards: &cards,
        today: &r.start_date,
        stored: Some(r),
    };
    let mut errors: Vec<String> = Vec::new();
    let mut add = |c: &str| {
        if !errors.iter().any(|e| e == c) {
            errors.push(c.to_string());
        }
    };
    for e in validate_recurrence(&input, &ctx) {
        add(e);
    }
    let mut dates: Vec<&str> = Vec::new();
    for a in &r.amounts {
        if !dates.contains(&a.from_date.as_str()) {
            dates.push(&a.from_date);
        }
    }
    if r.amounts.is_empty()
        || dates.len() != r.amounts.len()
        || r.amounts
            .iter()
            .any(|a| !is_tx_date(&a.from_date) || a.amount_cents < 1 || a.amount_cents > MAX_CENTS)
    {
        add("valor");
    }
    if r.generated_through
        .as_deref()
        .is_some_and(|g| !is_iso_date(g))
    {
        add("inicio");
    }
    if r.card_id.is_some() && !r.auto {
        add("frequencia");
    }
    Ok(errors)
}

/// Desfaz [`remove_recurrence`] numa transação. O id de uma recorrência nunca é dado a outra (contador), então a
/// pergunta "já voltou?" é só pelo id: não existe → volta com o mesmo id, passos, cursor e marcas (o contador
/// fica depois dele; `created_at` é a hora do desfazer); já existe (um desfazer repetido) → nada é criado. Nos
/// dois casos as linhas apagadas que faltam voltam por `restore_many` e as desligadas do pacote que continuam
/// soltas, com a data da ocorrência guardada, são religadas se essa data não tiver sido ocupada.
pub fn restore_recurrence(db: &Db, removal: &RecurrenceRemoval) -> Res<Recurrence> {
    db.transaction(|| {
        let r = &removal.recurrence;
        if r.id < 1 || r.id > 9_007_199_254_740_991 {
            return Err(AppError::validation(&["frequencia"]));
        }
        let id = r.id;
        let exists = db
            .conn()
            .query_row("SELECT 1 AS x FROM recurrences WHERE id = ?", [id], |_| {
                Ok(())
            })
            .optional()?
            .is_some();
        if !exists {
            let errors = restore_errors(db, r)?;
            if !errors.is_empty() {
                return Err(AppError::Validation(errors));
            }
            let fields = Fields {
                kind: r.kind,
                account_id: r.account_id,
                card_id: r.card_id,
                dest_account_id: r.dest_account_id,
                category_id: r.category_id,
                description: r.description.clone(),
                notes: r.notes.clone(),
                unit: r.unit,
                every: r.every,
                start_date: r.start_date.clone(),
                end_date: r.end_date.clone(),
                auto: r.auto,
            };
            let extra = Extra {
                id: Some(id),
                paused: r.paused,
                generated_through: r.generated_through.as_deref(),
            };
            insert_recurrence(db, &fields, &extra)?;
            insert_amounts(db, id, &r.amounts)?;
            // A pessoa volta se ainda existir.
            let person = match r.person_id {
                Some(p) if r.kind != TxKind::Transferencia && person_exists(db, p)? => Some(p),
                _ => None,
            };
            set_person(db, id, person)?;
            let rule = r
                .business_day
                .filter(|n| r.unit == RecurrenceUnit::Mes && crate::core::business_days::valid_rule(*n));
            set_rule(db, id, rule)?;
        }
        let mut missing = Vec::new();
        for t in &removal.removed {
            let back = match &t.recurrence {
                Some(link) if link.id == id => has_row(db, id, &link.date)?,
                _ => false,
            };
            if !back {
                missing.push(t.clone());
            }
        }
        if !missing.is_empty() {
            restore_many(db, &missing)?;
        }
        // Religa só linha do pacote que está solta (sem recorrência) e guarda a data de uma ocorrência: a agenda
        // atual não manda (a linha pode ser de antes de uma mudança de frequência, ou paga antes de um fim novo).
        for tx_id in &removal.unlinked {
            db.run(
                "UPDATE transactions SET recurrence_id = ? WHERE id = ? AND recurrence_id IS NULL AND recurrence_date IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM transactions o WHERE o.recurrence_id = ? AND o.recurrence_date = transactions.recurrence_date)",
                params![id, tx_id, id],
            )?;
        }
        get_recurrence(db, id)
    })
}

#[cfg(test)]
mod tests;
