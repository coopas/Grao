//! Porta dos tipos de saída de `src/shared/api.ts` (o que os canais devolvem) e de `SETTING_KEYS`. Os comentários
//! de cada campo em `api.ts` valem aqui. `PaymentPreview` é de `src/core/cards.ts` e fica no porte do core.

use super::types::{
    Card, CardPosition, InvoiceState, InvoiceView, RecurrenceView, Transaction, TxKind,
};
use serde::{Deserialize, Serialize};

/// Chaves de configuração aceitas (lista fechada).
pub const SETTING_KEYS: [&str; 4] = [
    "ultimaConta",
    "ultimoOnde",
    "periodoInicio",
    "reduzirMovimento",
];

/// Cartão com a posição de hoje, a fatura aberta e a fatura a pagar (`CardSummary extends Card`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardSummary {
    #[serde(flatten)]
    pub card: Card,
    pub position: CardPosition,
    pub current: Option<InvoiceView>,
    pub due: Option<InvoiceView>,
    pub unallocated_cents: i64,
    pub advance_cents: i64,
}

/// Uma fatura possível para uma compra (anterior, a da regra ou a seguinte), com as datas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceChoice {
    pub close_month: String,
    pub closing_date: String,
    pub due_date: String,
}

/// Item de "Próximas contas" e do calendário (o campo `type` diz qual).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum AgendaItem {
    #[serde(rename_all = "camelCase")]
    Lancamento {
        date: String,
        tx: Transaction,
        /// O valor do item: `tx.amount_cents`.
        amount_cents: i64,
    },
    #[serde(rename_all = "camelCase")]
    Previsto {
        date: String,
        recurrence_id: i64,
        kind: TxKind,
        description: String,
        amount_cents: i64,
        account_id: Option<i64>,
        card_id: Option<i64>,
        dest_account_id: Option<i64>,
        category_id: Option<i64>,
        /// Lançada sozinha no dia (automática, ou no cartão); senão vira um pendente.
        auto: bool,
    },
    #[serde(rename_all = "camelCase")]
    Fatura {
        date: String,
        card_id: i64,
        card_name: String,
        invoice_id: i64,
        amount_cents: i64,
        state: InvoiceState,
    },
}

/// Fechamento de uma fatura no calendário (`type: 'fechamento'`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename = "fechamento", rename_all = "camelCase")]
pub struct ClosingItem {
    pub date: String,
    pub card_id: i64,
    pub card_name: String,
    pub invoice_id: i64,
    pub so_far_cents: Option<i64>,
    pub amount_cents: i64,
}

/// O dia inteiro somado no calendário (`type: 'dia'`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename = "dia", rename_all = "camelCase")]
pub struct DayItem {
    pub date: String,
    pub spent_cents: i64,
    pub received_cents: i64,
    pub count: i64,
    /// O gasto do dia (`spent_cents`), para quem lê todo item pelo mesmo campo.
    pub amount_cents: i64,
}

/// O total de um dia (`transactions.daySums`): os campos de [`DayItem`] sem o tipo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaySum {
    pub date: String,
    pub spent_cents: i64,
    pub received_cents: i64,
    pub count: i64,
}

/// `CalendarItem | DayItem` (`CalendarItem = AgendaItem | ClosingItem`): cada um já traz o próprio `type`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
// Um lançamento por item é o caso comum do calendário; caixa nenhuma compensaria.
#[allow(clippy::large_enum_variant)]
pub enum CalendarEntry {
    Agenda(AgendaItem),
    Closing(ClosingItem),
    Day(DayItem),
}

/// Recorrência com o total do mês corrente (`RecurrenceSummary extends RecurrenceView`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceSummary {
    #[serde(flatten)]
    pub view: RecurrenceView,
    pub month_cents: i64,
    pub attention: bool,
}

/// Uma linha de `byCategory` (`ReturnType<typeof spendingByCategory>`, de `src/core/summary.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategorySpending {
    pub category_id: i64,
    pub name: String,
    pub art_key: Option<String>,
    pub cents: i64,
}

/// Um ponto de `netWorth` (`{ month, cents }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetWorthPoint {
    pub month: String,
    pub cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dashboard {
    pub total_cents: i64,
    pub income_cents: i64,
    pub expense_cents: i64,
    pub accounts_cents: i64,
    pub cards_owed_cents: i64,
    pub cards_committed_cents: i64,
    pub agenda: Vec<AgendaItem>,
    pub month_to_pay_cents: i64,
    pub overdue_before_month_cents: i64,
    pub month_to_receive_cents: i64,
    pub receive_overdue_before_month_cents: i64,
    pub by_category: Vec<CategorySpending>,
    pub net_worth: Vec<NetWorthPoint>,
    pub recent: Vec<Transaction>,
    pub pending_count: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn itens_do_calendario_levam_o_tipo() {
        let closing = ClosingItem {
            date: "2026-12-10".into(),
            card_id: 1,
            card_name: "Nubank".into(),
            invoice_id: 2,
            so_far_cents: None,
            amount_cents: 0,
        };
        let v = serde_json::to_value(CalendarEntry::Closing(closing.clone())).unwrap();
        assert_eq!(
            v,
            json!({"type": "fechamento", "date": "2026-12-10", "cardId": 1, "cardName": "Nubank", "invoiceId": 2,
                "soFarCents": null, "amountCents": 0})
        );
        assert_eq!(
            serde_json::from_value::<CalendarEntry>(v).unwrap(),
            CalendarEntry::Closing(closing)
        );

        let day = json!({"type": "dia", "date": "2026-12-05", "spentCents": 0, "receivedCents": 600000, "count": 1, "amountCents": 0});
        assert!(matches!(
            serde_json::from_value::<CalendarEntry>(day.clone()).unwrap(),
            CalendarEntry::Day(_)
        ));
        let fatura = json!({"type": "fatura", "date": "2026-12-20", "cardId": 1, "cardName": "Nubank", "invoiceId": 2,
            "amountCents": 13000, "state": "fechada"});
        let item: CalendarEntry = serde_json::from_value(fatura.clone()).unwrap();
        assert!(matches!(
            item,
            CalendarEntry::Agenda(AgendaItem::Fatura { .. })
        ));
        assert_eq!(serde_json::to_value(item).unwrap(), fatura);
    }
}
