//! Os tipos das tabelas da migração 6 e a leitura delas de uma vez ([`Book::load`]): o número de consultas não cresce
//! com o de caixinhas nem com o de lotes.

use crate::db::connection::Db;
use crate::repo::{AppError, Res};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, ValueRef};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

macro_rules! text_enum {
    ($(#[$doc:meta])* $name:ident { $($variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        pub enum $name { $(#[serde(rename = $text)] $variant),+ }
        impl $name {
            pub fn text(self) -> &'static str { match self { $($name::$variant => $text),+ } }
        }
        impl ToSql for $name {
            fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> { Ok(ToSqlOutput::from(self.text())) }
        }
        impl FromSql for $name {
            fn column_result(v: ValueRef<'_>) -> FromSqlResult<Self> {
                match v.as_str()? { $($text => Ok($name::$variant),)+ _ => Err(FromSqlError::InvalidType) }
            }
        }
    };
}

text_enum!(
    /// Quem diz quanto a caixinha vale: a pessoa (`manual`) ou a conta do CDI (`cdi`).
    Mode { Manual = "manual", Cdi = "cdi" }
);
text_enum!(Product { Manual = "manual", Cdb = "cdb", Rdb = "rdb" });
text_enum!(
    /// Quando dá para resgatar.
    Liquidity { Diaria = "diaria", Carencia = "carencia", Vencimento = "vencimento" }
);
text_enum!(ProfileState { Ativa = "ativa", Encerrada = "encerrada" });
text_enum!(EventKind { Abertura = "abertura", Aporte = "aporte", Resgate = "resgate" });
text_enum!(
    /// `transito`: o resgate foi pedido e o dinheiro ainda não caiu; `conciliar`: caiu, mas não se sabe de qual lote
    /// nem o imposto.
    EventState { Confirmado = "confirmado", Transito = "transito", Conciliar = "conciliar", Revertido = "revertido" }
);
text_enum!(Role { Aporte = "aporte", Custo = "custo", Rendimento = "rendimento", Perda = "perda", Provisorio = "provisorio" });
text_enum!(Source { Estimado = "estimado", Extrato = "extrato" });
text_enum!(Basis { Bruto = "bruto", Liquido = "liquido" });

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub account_id: i64,
    pub mode: Mode,
    pub product: Product,
    pub institution: String,
    pub objective: String,
    pub liquidity: Liquidity,
    /// Dias úteis entre o pedido do resgate e o dinheiro na conta.
    pub settle_days: i64,
    pub partial: bool,
    pub cdi_bp: Option<i64>,
    pub grace_days: Option<i64>,
    pub maturity: Option<String>,
    pub cut_date: String,
    #[serde(skip)]
    pub cut_tx_id: i64,
    pub state: ProfileState,
    pub tax_rule: String,
    pub version: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lot {
    pub id: i64,
    pub account_id: i64,
    pub event_id: i64,
    pub acquired_on: Option<String>,
    pub yield_start: String,
    pub cost_cents: Option<i64>,
    pub base_cents: i64,
    pub book_cents: i64,
    pub maturity: Option<String>,
    pub grace_until: Option<String>,
    pub retired: bool,
    /// `(a partir de, percentual)`, em ordem de data.
    pub terms: Vec<(String, i64)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub id: i64,
    pub account_id: i64,
    pub kind: EventKind,
    pub state: EventState,
    pub requested_on: String,
    pub settled_on: Option<String>,
    pub amount_cents: i64,
    pub counter_account_id: Option<i64>,
    pub forecast_net_cents: Option<i64>,
    pub note: String,
    pub reason: String,
}

impl Event {
    pub fn live(&self) -> bool {
        self.state != EventState::Revertido
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Allocation {
    pub lot_id: i64,
    pub cost_cents: Option<i64>,
    #[serde(skip)]
    pub base_cents: i64,
    pub book_cents: i64,
    pub gross_cents: i64,
    pub iof_cents: Option<i64>,
    pub ir_cents: Option<i64>,
    pub source: Source,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Posting {
    pub transaction_id: i64,
    pub event_id: i64,
    pub role: Role,
    pub linked: bool,
}

/// O que o extrato disse numa data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: i64,
    #[serde(skip)]
    pub account_id: i64,
    pub date: String,
    pub basis: Basis,
    pub value_cents: i64,
    pub expected_cents: Option<i64>,
    pub last_rate_date: Option<String>,
    pub reason: String,
}

/// Quanto de um lote ainda está aplicado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Open {
    pub cost_cents: Option<i64>,
    pub base_cents: i64,
    pub book_cents: i64,
}

/// Todos os fatos das caixinhas.
#[derive(Debug, Clone, Default)]
pub struct Book {
    pub profiles: Vec<Profile>,
    pub lots: Vec<Lot>,
    pub events: BTreeMap<i64, Event>,
    /// Por lote: `(evento, o que saiu)`.
    pub allocations: BTreeMap<i64, Vec<(i64, Allocation)>>,
    pub postings: BTreeMap<i64, Posting>,
    pub snapshots: Vec<Snapshot>,
}

const PROFILE_COLUMNS: &str = "account_id, mode, product, institution, objective, liquidity, settle_days, partial, cdi_bp, grace_days, maturity, cut_date, cut_tx_id, state, tax_rule, version";

fn profile_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Profile> {
    Ok(Profile {
        account_id: r.get(0)?,
        mode: r.get(1)?,
        product: r.get(2)?,
        institution: r.get(3)?,
        objective: r.get(4)?,
        liquidity: r.get(5)?,
        settle_days: r.get(6)?,
        partial: r.get::<_, i64>(7)? == 1,
        cdi_bp: r.get(8)?,
        grace_days: r.get(9)?,
        maturity: r.get(10)?,
        cut_date: r.get(11)?,
        cut_tx_id: r.get(12)?,
        state: r.get(13)?,
        tax_rule: r.get(14)?,
        version: r.get(15)?,
    })
}

/// A caixinha da conta, se ela tem uma.
pub fn find_profile(db: &Db, account_id: i64) -> Res<Option<Profile>> {
    Ok(db
        .conn()
        .query_row(
            &format!("SELECT {PROFILE_COLUMNS} FROM investment_profiles WHERE account_id = ?"),
            [account_id],
            profile_row,
        )
        .optional()?)
}

pub fn get_profile(db: &Db, account_id: i64) -> Res<Profile> {
    find_profile(db, account_id)?.ok_or(AppError::NotFound("Caixinha"))
}

/// A conta rende pela conta do CDI: o rendimento mensal antigo não vale nela.
pub fn is_cdi_account(db: &Db, account_id: i64) -> Res<bool> {
    Ok(find_profile(db, account_id)?.is_some_and(|p| p.mode == Mode::Cdi))
}

/// Recusa mexer por fora num lançamento de um aporte ou resgate (`vinculado`).
pub fn assert_free(db: &Db, transaction_id: i64) -> Res<()> {
    let linked: Option<i64> = db
        .conn()
        .query_row(
            "SELECT event_id FROM investment_postings WHERE transaction_id = ?",
            [transaction_id],
            |r| r.get(0),
        )
        .optional()?;
    match linked {
        None => Ok(()),
        Some(_) => Err(super::refuse(
            "vinculado",
            "Este lançamento faz parte de um aporte ou resgate de uma caixinha. Para mudar ou apagar, reverta o movimento em Investimentos.",
        )),
    }
}

impl Book {
    pub fn load(db: &Db) -> Res<Book> {
        let c = db.conn();
        let mut book = Book::default();
        let mut st = c.prepare(&format!(
            "SELECT {PROFILE_COLUMNS} FROM investment_profiles ORDER BY account_id"
        ))?;
        book.profiles = st.query_map([], profile_row)?.collect::<Result<_, _>>()?;
        if book.profiles.is_empty() {
            return Ok(book);
        }
        let mut st = c.prepare(
            "SELECT id, account_id, kind, state, requested_on, settled_on, amount_cents, counter_account_id, forecast_net_cents, note, reason
         FROM investment_events ORDER BY id",
        )?;
        for e in st.query_map([], |r| {
            Ok(Event {
                id: r.get(0)?,
                account_id: r.get(1)?,
                kind: r.get(2)?,
                state: r.get(3)?,
                requested_on: r.get(4)?,
                settled_on: r.get(5)?,
                amount_cents: r.get(6)?,
                counter_account_id: r.get(7)?,
                forecast_net_cents: r.get(8)?,
                note: r.get(9)?,
                reason: r.get(10)?,
            })
        })? {
            let e = e?;
            book.events.insert(e.id, e);
        }
        let mut terms: BTreeMap<i64, Vec<(String, i64)>> = BTreeMap::new();
        let mut st = c.prepare(
            "SELECT lot_id, from_date, cdi_bp FROM investment_terms ORDER BY lot_id, from_date",
        )?;
        for t in st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get(1)?, r.get(2)?)))? {
            let (lot, from, bp) = t?;
            terms.entry(lot).or_default().push((from, bp));
        }
        // Os mais antigos primeiro (sem data, antes): a ordem padrão de um resgate.
        let mut st = c.prepare(
            "SELECT id, account_id, event_id, acquired_on, yield_start, cost_cents, base_cents, book_cents, maturity, grace_until, retired
         FROM investment_lots ORDER BY account_id, acquired_on, id",
        )?;
        for l in st.query_map([], |r| {
            Ok(Lot {
                id: r.get(0)?,
                account_id: r.get(1)?,
                event_id: r.get(2)?,
                acquired_on: r.get(3)?,
                yield_start: r.get(4)?,
                cost_cents: r.get(5)?,
                base_cents: r.get(6)?,
                book_cents: r.get(7)?,
                maturity: r.get(8)?,
                grace_until: r.get(9)?,
                retired: r.get::<_, i64>(10)? == 1,
                terms: Vec::new(),
            })
        })? {
            let mut l = l?;
            l.terms = terms.remove(&l.id).unwrap_or_default();
            book.lots.push(l);
        }
        let mut st = c.prepare(
            "SELECT event_id, lot_id, cost_cents, base_cents, book_cents, gross_cents, iof_cents, ir_cents, source
         FROM redemption_allocations ORDER BY event_id, lot_id",
        )?;
        for a in st.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                Allocation {
                    lot_id: r.get(1)?,
                    cost_cents: r.get(2)?,
                    base_cents: r.get(3)?,
                    book_cents: r.get(4)?,
                    gross_cents: r.get(5)?,
                    iof_cents: r.get(6)?,
                    ir_cents: r.get(7)?,
                    source: r.get(8)?,
                },
            ))
        })? {
            let (event, a) = a?;
            book.allocations
                .entry(a.lot_id)
                .or_default()
                .push((event, a));
        }
        let mut st = c.prepare(
            "SELECT transaction_id, event_id, role, linked FROM investment_postings ORDER BY transaction_id",
        )?;
        for p in st.query_map([], |r| {
            Ok(Posting {
                transaction_id: r.get(0)?,
                event_id: r.get(1)?,
                role: r.get(2)?,
                linked: r.get::<_, i64>(3)? == 1,
            })
        })? {
            let p = p?;
            book.postings.insert(p.transaction_id, p);
        }
        let mut st = c.prepare(
            "SELECT id, account_id, date, basis, value_cents, expected_cents, last_rate_date, reason
         FROM investment_snapshots ORDER BY account_id, date, id",
        )?;
        book.snapshots = st
            .query_map([], |r| {
                Ok(Snapshot {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    date: r.get(2)?,
                    basis: r.get(3)?,
                    value_cents: r.get(4)?,
                    expected_cents: r.get(5)?,
                    last_rate_date: r.get(6)?,
                    reason: r.get(7)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(book)
    }

    pub fn profile(&self, account_id: i64) -> Res<&Profile> {
        self.profiles
            .iter()
            .find(|p| p.account_id == account_id)
            .ok_or(AppError::NotFound("Caixinha"))
    }

    /// Os eventos da caixinha, do mais antigo para o mais novo (revertidos inclusive).
    pub fn events_of(&self, account_id: i64) -> impl DoubleEndedIterator<Item = &Event> {
        self.events
            .values()
            .filter(move |e| e.account_id == account_id)
    }

    /// Os lotes que contam: não aposentados e de um evento que não foi revertido.
    pub fn lots_of(&self, account_id: i64) -> impl Iterator<Item = &Lot> {
        self.lots.iter().filter(move |l| {
            l.account_id == account_id
                && !l.retired
                && self.events.get(&l.event_id).is_some_and(Event::live)
        })
    }

    /// As saídas de um lote que valem (o evento não foi revertido) e foram pedidas até `until` (sem ele, todas).
    pub fn taken<'a>(
        &'a self,
        lot_id: i64,
        until: Option<&'a str>,
    ) -> impl Iterator<Item = (&'a Event, &'a Allocation)> {
        self.allocations
            .get(&lot_id)
            .into_iter()
            .flatten()
            .filter_map(|(e, a)| self.events.get(e).map(|e| (e, a)))
            .filter(move |(e, _)| e.live() && until.is_none_or(|u| e.requested_on.as_str() <= u))
    }

    /// O que resta do lote. O resgate em trânsito já conta como saído: o dinheiro não pode ser resgatado de novo.
    pub fn open(&self, lot: &Lot, until: Option<&str>) -> Open {
        let mut left = Open {
            cost_cents: lot.cost_cents,
            base_cents: lot.base_cents,
            book_cents: lot.book_cents,
        };
        for (_, a) in self.taken(lot.id, until) {
            left.cost_cents = match (left.cost_cents, a.cost_cents) {
                (Some(c), Some(t)) => Some(c - t),
                _ => None,
            };
            left.base_cents -= a.base_cents;
            left.book_cents -= a.book_cents;
        }
        left
    }

    /// Um resgate que caiu e ainda não se sabe de onde saiu.
    pub fn to_reconcile(&self, account_id: i64) -> Option<&Event> {
        self.events_of(account_id)
            .find(|e| e.state == EventState::Conciliar)
    }

    pub fn last_snapshot(&self, account_id: i64, until: &str) -> Option<&Snapshot> {
        self.snapshots
            .iter()
            .rfind(|s| s.account_id == account_id && s.date.as_str() <= until)
    }
}

/// Toda gravação numa caixinha anda a versão; com `expected`, confere antes se ninguém gravou no meio (`versao`).
pub fn bump(db: &Db, account_id: i64, expected: Option<i64>) -> Res<()> {
    let current = get_profile(db, account_id)?.version;
    if expected.is_some_and(|e| e != current) {
        return Err(super::refuse(
            "versao",
            "Esta caixinha mudou depois que você abriu esta tela. Confira os valores de novo antes de confirmar.",
        ));
    }
    db.run(
        "UPDATE investment_profiles SET version = version + 1 WHERE account_id = ?",
        [account_id],
    )?;
    Ok(())
}

/// O evento já gravado com este `request_id`: o mesmo pedido devolve o mesmo evento; outros dados, `conflito`.
pub fn replay(db: &Db, request_id: Option<&str>, data: &str) -> Res<Option<i64>> {
    let Some(id) = request_id else {
        return Ok(None);
    };
    let found: Option<(i64, Option<String>)> = db
        .conn()
        .query_row(
            "SELECT id, request_data FROM investment_events WHERE request_id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match found {
        None => Ok(None),
        Some((event, stored)) if stored.as_deref() == Some(data) => Ok(Some(event)),
        Some(_) => Err(super::refuse(
            "conflito",
            "Este pedido já foi usado com outros valores. Nada foi gravado de novo; abra a tela outra vez e confira.",
        )),
    }
}

/// O que gravar num evento novo.
pub struct NewEvent<'a> {
    pub account_id: i64,
    pub kind: EventKind,
    pub state: EventState,
    pub requested_on: &'a str,
    pub settled_on: Option<&'a str>,
    pub amount_cents: i64,
    pub counter_account_id: Option<i64>,
    pub forecast_net_cents: Option<i64>,
    pub request: Option<(&'a str, &'a str)>,
    pub note: &'a str,
}

pub fn insert_event(db: &Db, e: &NewEvent) -> Res<i64> {
    let r = db.run(
        "INSERT INTO investment_events (account_id, kind, state, requested_on, settled_on, amount_cents, counter_account_id, forecast_net_cents, request_id, request_data, note, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')",
        params![
            e.account_id,
            e.kind,
            e.state,
            e.requested_on,
            e.settled_on,
            e.amount_cents,
            e.counter_account_id,
            e.forecast_net_cents,
            e.request.map(|r| r.0),
            e.request.map(|r| r.1),
            e.note
        ],
    )?;
    Ok(r.last_insert_rowid)
}

pub fn insert_posting(
    db: &Db,
    transaction_id: i64,
    event_id: i64,
    role: Role,
    linked: bool,
) -> Res<()> {
    db.run(
        "INSERT INTO investment_postings (transaction_id, event_id, role, linked) VALUES (?, ?, ?, ?)",
        params![transaction_id, event_id, role, i64::from(linked)],
    )?;
    Ok(())
}

/// O que gravar num lote novo.
pub struct NewLot<'a> {
    pub account_id: i64,
    pub event_id: i64,
    pub acquired_on: Option<&'a str>,
    pub yield_start: &'a str,
    pub cost_cents: Option<i64>,
    pub base_cents: i64,
    pub book_cents: i64,
    pub maturity: Option<&'a str>,
    pub grace_until: Option<&'a str>,
    pub cdi_bp: i64,
}

pub fn insert_lot(db: &Db, l: &NewLot) -> Res<i64> {
    let r = db.run(
        "INSERT INTO investment_lots (account_id, event_id, acquired_on, yield_start, cost_cents, base_cents, book_cents, maturity, grace_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![
            l.account_id,
            l.event_id,
            l.acquired_on,
            l.yield_start,
            l.cost_cents,
            l.base_cents,
            l.book_cents,
            l.maturity,
            l.grace_until
        ],
    )?;
    db.run(
        "INSERT INTO investment_terms (lot_id, from_date, cdi_bp) VALUES (?, ?, ?)",
        params![r.last_insert_rowid, l.yield_start, l.cdi_bp],
    )?;
    Ok(r.last_insert_rowid)
}
