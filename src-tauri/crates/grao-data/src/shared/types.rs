//! Porta de `src/shared/types.ts`: os tipos de dados com os mesmos nomes e o mesmo JSON (camelCase). Campo
//! `T | null` do TS é `Option<T>` que sai `null`; campo opcional (`?:`) é `Option<T>` que some quando `None`.
//! Dinheiro em centavos `i64`; datas como texto `AAAA-MM-DD`; mês da fatura (`MonthKey`) como `AAAA-MM`.

use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccountType {
    Corrente,
    Poupanca,
    Dinheiro,
    Carteira,
    Investimento,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: i64,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: AccountType,
    pub initial_balance_cents: i64,
    pub archived: bool,
    /// O banco (`src/shared/bank-list.json`), só quando a conta tem um (migração 5): sem ele a chave não aparece.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bank: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CategoryKind {
    Despesa,
    Receita,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub kind: CategoryKind,
    pub parent_id: Option<i64>,
    pub art_key: Option<String>,
    pub archived: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TxKind {
    Despesa,
    Receita,
    Transferencia,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TxStatus {
    Pago,
    Pendente,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: i64,
    pub name: String,
    pub limit_cents: i64,
    pub closing_day: i64,
    pub due_day: i64,
    pub pay_account_id: Option<i64>,
    pub art_key: Option<String>,
    pub archived: bool,
}

/// `Omit<Card, 'id' | 'archived'>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardInput {
    pub name: String,
    pub limit_cents: i64,
    pub closing_day: i64,
    pub due_day: i64,
    pub pay_account_id: Option<i64>,
    pub art_key: Option<String>,
}

/// `Partial<Omit<Card, 'id'>>`. Nos campos que aceitam `null`, ausente (`None`) é "não mexer" e `null`
/// (`Some(None)`) é "apagar".
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_cents: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closing_day: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_day: Option<i64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub pay_account_id: Option<Option<i64>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub art_key: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
}

/// Campo presente no JSON (mesmo `null`): `Some(...)`. Com `#[serde(default)]`, ausente fica `None`.
pub(crate) fn present<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Invoice {
    pub id: i64,
    pub card_id: i64,
    pub close_month: String,
    pub closing_date: String,
    pub due_date: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InvoiceState {
    Aberta,
    Fechada,
    Paga,
    Vencida,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceSums {
    pub invoice_id: i64,
    pub purchases_cents: i64,
    /// Estornos com data até o dia da leitura (um estorno com data futura ainda não abate nada).
    pub credits_cents: i64,
    pub payments_cents: i64,
    /// Parte de `purchases_cents` com data depois do dia da leitura (ainda não é devida: é comprometido).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later_purchases_cents: Option<i64>,
    /// Estornos e pagamentos lançados na fatura com data depois do dia da leitura (ainda não abatem nada).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later_credits_cents: Option<i64>,
}

/// Abatimento lançado numa fatura (estorno ou pagamento).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CreditKind {
    Pagamento,
    Estorno,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceCredit {
    pub invoice_id: i64,
    pub kind: CreditKind,
    pub date: String,
    pub cents: i64,
    /// Desempate estável.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
}

/// Parte de um abatimento lançado na fatura `from_month` que a regra usou na fatura `to_month`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreditAllocation {
    pub kind: CreditKind,
    pub from_month: String,
    pub to_month: String,
    pub cents: i64,
}

/// Fatura como as telas leem (`InvoiceView extends Invoice, Omit<InvoiceSums, ...>`): ver os comentários de
/// `src/shared/types.ts`, que valem aqui campo a campo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceView {
    #[serde(flatten)]
    pub invoice: Invoice,
    pub purchases_cents: i64,
    pub credits_cents: i64,
    pub payments_cents: i64,
    /// Saldo anterior (negativo = crédito).
    pub previous_cents: i64,
    /// previous + purchases − credits.
    pub total_cents: i64,
    /// total − payments.
    pub remaining_cents: i64,
    pub own_remaining_cents: i64,
    pub due_cents: i64,
    pub counted_purchases_cents: i64,
    pub later_purchases_cents: i64,
    pub allocations: Vec<CreditAllocation>,
    pub settled_on: Option<String>,
    pub unallocated_cents: i64,
    pub later_credits_cents: i64,
    pub rolled_over: bool,
    pub rolled_to_month: Option<String>,
    pub state: InvoiceState,
    /// Das compras desta fatura, a parte que é de outras pessoas (menos os estornos marcados com elas). Some quando
    /// é zero: as respostas de antes das pessoas ficam iguais.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub people_cents: i64,
}

fn is_zero(v: &i64) -> bool {
    *v == 0
}

/// Agregado de um cartão por fatura, separado por data ≤ asOf (o sinal de `cents` diz se é compra ou abatimento).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardFlow {
    pub card_id: i64,
    pub close_month: String,
    pub up_to_as_of: bool,
    pub cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardPosition {
    pub owed_cents: i64,
    pub committed_cents: i64,
    pub available_cents: Option<i64>,
    pub open_month: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installment {
    pub group: i64,
    pub number: i64,
    pub count: i64,
}

/// `Transaction.recurrence`: a recorrência e a ocorrência que o lançamento cobre.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceLink {
    pub id: i64,
    pub date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transaction {
    pub id: i64,
    pub kind: TxKind,
    pub status: TxStatus,
    pub date: String,
    pub amount_cents: i64,
    /// `None` quando é no cartão.
    pub account_id: Option<i64>,
    /// Compra ou estorno no cartão.
    pub card_id: Option<i64>,
    pub dest_account_id: Option<i64>,
    /// Pagamento de fatura: o cartão que recebe.
    pub dest_card_id: Option<i64>,
    /// Fatura da compra, do estorno ou do pagamento.
    pub invoice_id: Option<i64>,
    /// A pessoa moveu para outra fatura.
    pub invoice_moved: bool,
    pub installment: Option<Installment>,
    pub recurrence: Option<RecurrenceLink>,
    pub category_id: Option<i64>,
    pub description: String,
    pub notes: String,
    pub tags: Vec<String>,
    /// De quem é (migração 3): a despesa (ou o estorno no cartão) que a pessoa deve, ou o pagamento dela (receita em
    /// conta). Some quando é meu: as respostas de antes das pessoas ficam iguais.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionInput {
    pub kind: TxKind,
    pub status: TxStatus,
    pub date: String,
    pub amount_cents: i64,
    pub account_id: Option<i64>,
    pub card_id: Option<i64>,
    pub dest_account_id: Option<i64>,
    pub category_id: Option<i64>,
    pub description: String,
    pub notes: String,
    pub tags: Vec<String>,
    /// Só em compra/estorno no cartão: fatura escolhida; ausente (`None`) ou `null` (`Some(None)`) = regra do
    /// fechamento (o TS confere sempre com `== null`).
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub invoice_month: Option<Option<String>>,
    /// Só ao criar despesa no cartão: 1 a 24; `amount_cents` é o total.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installments: Option<i64>,
    /// De quem é: ausente = como estava (meu, num lançamento novo); `null` = meu; um id = da pessoa.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub person_id: Option<Option<i64>>,
}

/// Pagamento de fatura: transferência paga da conta para o cartão, na fatura escolhida.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentInput {
    pub card_id: i64,
    pub invoice_id: i64,
    pub account_id: i64,
    pub amount_cents: i64,
    pub date: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TxFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<TxKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<TxStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invoice_id: Option<i64>,
    /// Só os lançamentos da pessoa (os dela e os pagamentos dela).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person_id: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RecurrenceUnit {
    Dia,
    Semana,
    Mes,
    Ano,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmountStep {
    pub from_date: String,
    pub amount_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recurrence {
    pub id: i64,
    pub kind: TxKind,
    pub account_id: Option<i64>,
    pub card_id: Option<i64>,
    pub dest_account_id: Option<i64>,
    pub category_id: Option<i64>,
    pub description: String,
    pub notes: String,
    pub unit: RecurrenceUnit,
    pub every: i64,
    pub start_date: String,
    pub end_date: Option<String>,
    pub auto: bool,
    pub paused: bool,
    pub generated_through: Option<String>,
    /// Crescente por `from_date`; o primeiro é `start_date`.
    pub amounts: Vec<AmountStep>,
    /// De quem é (migração 3): as cobranças geradas herdam. Some quando é minha.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person_id: Option<i64>,
    /// Mensal num dia útil (migração 3): o N-ésimo do mês (1 a 20) ou o último (-1). Some sem a regra.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub business_day: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceInput {
    pub kind: TxKind,
    pub account_id: Option<i64>,
    pub card_id: Option<i64>,
    pub dest_account_id: Option<i64>,
    pub category_id: Option<i64>,
    pub description: String,
    pub notes: String,
    pub unit: RecurrenceUnit,
    pub every: i64,
    pub start_date: String,
    pub end_date: Option<String>,
    pub auto: bool,
    /// Valor a partir de `start_date` (só na criação).
    pub amount_cents: i64,
    /// De quem é: ausente = como estava (minha, numa nova); `null` = minha; um id = da pessoa.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub person_id: Option<Option<i64>>,
    /// Dia útil: ausente = como estava (sem, numa nova); `null` = sem; -1 ou 1 a 20 = a regra.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub business_day: Option<Option<i64>>,
}

/// `Omit<RecurrenceInput, 'amountCents'>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrencePatch {
    pub kind: TxKind,
    pub account_id: Option<i64>,
    pub card_id: Option<i64>,
    pub dest_account_id: Option<i64>,
    pub category_id: Option<i64>,
    pub description: String,
    pub notes: String,
    pub unit: RecurrenceUnit,
    pub every: i64,
    pub start_date: String,
    pub end_date: Option<String>,
    pub auto: bool,
    /// De quem é: ausente = como estava (minha, numa nova); `null` = minha; um id = da pessoa.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub person_id: Option<Option<i64>>,
    /// Dia útil: ausente = como estava (sem, numa nova); `null` = sem; -1 ou 1 a 20 = a regra.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub business_day: Option<Option<i64>>,
}

/// `Omit<RecurrenceInput, 'endDate'>`: a recorrência nova de um [`RecurrenceMove`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceMoveInput {
    pub kind: TxKind,
    pub account_id: Option<i64>,
    pub card_id: Option<i64>,
    pub dest_account_id: Option<i64>,
    pub category_id: Option<i64>,
    pub description: String,
    pub notes: String,
    pub unit: RecurrenceUnit,
    pub every: i64,
    pub start_date: String,
    pub auto: bool,
    pub amount_cents: i64,
    /// De quem é: ausente = como estava (minha, numa nova); `null` = minha; um id = da pessoa.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub person_id: Option<Option<i64>>,
    /// Dia útil: ausente = como estava (sem, numa nova); `null` = sem; -1 ou 1 a 20 = a regra.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub business_day: Option<Option<i64>>,
}

/// "Mudar o dia ou onde cobra" de uma conta fixa que já cobrou: a antiga para em `last_date`, a nova nasce com
/// `input` (a data final é a da antiga) e recebe as mudanças de valor `steps`. Tudo ou nada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceMove {
    pub last_date: String,
    pub input: RecurrenceMoveInput,
    pub steps: Vec<AmountStep>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RecurrenceState {
    Ativa,
    Pausada,
    Encerrada,
}

/// `RecurrenceView extends Recurrence`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceView {
    #[serde(flatten)]
    pub recurrence: Recurrence,
    pub state: RecurrenceState,
    /// Por que a geração está parada (conta, cartão ou categoria arquivados).
    pub paused_reason: Option<String>,
    pub current_amount_cents: i64,
    pub next_date: Option<String>,
}

/// O que `removeRecurrence` tirou: a recorrência, as linhas apagadas e os ids das linhas que ficaram desligadas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceRemoval {
    pub recurrence: Recurrence,
    pub removed: Vec<Transaction>,
    pub unlinked: Vec<i64>,
}

#[cfg(test)]
mod tests;

/// Uma pessoa que usa o cartão ou deve algo (migração 3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: i64,
    pub name: String,
}
