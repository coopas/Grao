import type { ISODate } from './dates'

export type AccountType = 'corrente' | 'poupanca' | 'dinheiro' | 'carteira' | 'investimento'
export interface Account {
  id: number; name: string; type: AccountType; initialBalanceCents: number; archived: boolean
  /** O banco (`bank-list.json`), só quando a conta tem um. Um id que saiu da lista vale como sem banco na tela. */
  bank?: string
}
export type CategoryKind = 'despesa' | 'receita'
export interface Category { id: number; name: string; kind: CategoryKind; parentId: number | null; artKey: string | null; archived: boolean }
export type TxKind = 'despesa' | 'receita' | 'transferencia'
export type TxStatus = 'pago' | 'pendente'
export type MonthKey = string // 'AAAA-MM' (mês em que a fatura fecha)
export interface Card {
  id: number; name: string; limitCents: number; closingDay: number; dueDay: number
  payAccountId: number | null; artKey: string | null; archived: boolean
}
export type CardInput = Omit<Card, 'id' | 'archived'>
export type CardPatch = Partial<Omit<Card, 'id'>>
export interface Invoice { id: number; cardId: number; closeMonth: MonthKey; closingDate: ISODate; dueDate: ISODate }
export type InvoiceState = 'aberta' | 'fechada' | 'paga' | 'vencida'
export interface InvoiceSums {
  invoiceId: number; purchasesCents: number
  /** Estornos com data até o dia da leitura (um estorno com data futura ainda não abate nada). */
  creditsCents: number
  paymentsCents: number
  /** Parte de `purchasesCents` com data depois do dia da leitura (ainda não é devida: é comprometido). */
  laterPurchasesCents?: number
  /** Estornos e pagamentos lançados na fatura com data depois do dia da leitura (ainda não abatem nada). */
  laterCreditsCents?: number
}
/** Abatimento lançado numa fatura (estorno ou pagamento), com a data, para a conta de para onde ele foi. */
export type CreditKind = 'pagamento' | 'estorno'
export interface InvoiceCredit { invoiceId: number; kind: CreditKind; date: ISODate; cents: number; /** desempate estável */ id?: number }
/** Parte de um abatimento lançado na fatura `fromMonth` que a regra (dívida mais antiga primeiro) usou na fatura `toMonth`. */
export interface CreditAllocation { kind: CreditKind; fromMonth: MonthKey; toMonth: MonthKey; cents: number }
/**
 * Fatura como as telas leem. As telas NÃO refazem a conta de para onde foi cada abatimento: usam
 * `allocations`, `countedPurchasesCents`, `laterPurchasesCents`, `settledOn`, `ownRemainingCents` e `dueCents`.
 * Ordem da regra: os abatimentos entram por data (o mais antigo primeiro); no mesmo dia, estornos antes de
 * pagamentos, depois a fatura em que foram lançados (a mais antiga primeiro); cada um quita a dívida mais
 * antiga. (`invoiceViews` sem a lista datada de abatimentos só serve para `dueCents`, `ownRemainingCents`,
 * `remainingCents` e `state`: os campos de alocação saem por ordem de fatura e não valem para a tela. Todo
 * caminho da API passa a lista.)
 */
export interface InvoiceView extends Invoice, Omit<InvoiceSums, 'invoiceId' | 'laterPurchasesCents' | 'laterCreditsCents'> {
  previousCents: number      // saldo anterior (negativo = crédito)
  totalCents: number         // previous + purchases − credits
  remainingCents: number     // total − payments
  /** Tela: "destas compras, falta R$ X" (o que falta só das compras desta fatura; pagamentos quitam antes as mais antigas). */
  ownRemainingCents: number
  /**
   * Tela: "falta pagar R$ X" — o valor a pagar por esta fatura agora (na fechada mais recente, o que falta de
   * todas as fechadas; na aberta, só a parte dela; nas outras, 0). Nunca some `remainingCents` para isso.
   */
  dueCents: number
  /**
   * Tela: as compras que a regra conta hoje (nas fechadas e na aberta, sem as com data depois de hoje; nas
   * futuras, todas).
   */
  countedPurchasesCents: number
  /** Tela: "Compras com data depois de hoje: R$ X" (parte de `purchasesCents` que ainda não conta). */
  laterPurchasesCents: number
  /**
   * Tela: de onde veio e para onde foi cada abatimento que toca esta fatura ("Estorno que abateu a fatura de
   * dezembro", "Pagamento da fatura de janeiro"). Inclui o abatimento usado na própria fatura (from === to).
   * O mesmo movimento aparece igual na fatura de origem e na de destino.
   */
  allocations: CreditAllocation[]
  /**
   * Tela: "Paga em <data>" — só em fatura fechada: a data do abatimento (em ordem de data) com que as compras
   * contadas dela ficaram cobertas, mesmo que lançado em outra fatura. Null se ainda falta, se não teve
   * compras, ou se está aberta/futura (essas podem voltar a dever). Nunca muda por um lançamento de data
   * posterior.
   */
  settledOn: ISODate | null
  /**
   * Tela: "Crédito de R$ X" nesta fatura — estornos e pagamentos lançados nela (até hoje) que a regra não usou
   * em fatura nenhuma (o crédito do cartão). Lançado até hoje = Σ `allocations` que saem dela + isto.
   *
   */
  unallocatedCents: number
  /**
   * Tela: "Estorno (ou pagamento) com data depois de hoje: R$ X, ainda não abate" — lançados nesta fatura com
   * data futura, que a regra ignora até o dia deles.
   */
  laterCreditsCents: number
  /**
   * Tela: enquanto `settledOn` for null, "passou para a fatura de <rolledToMonth>" em vez de "falta pagar" (o
   * resto está na seguinte; nunca vencida). Com `settledOn`, mostra como paga, com a data — as duas marcas
   * podem vir juntas (o resto passou adiante e depois foi pago).
   */
  rolledOver: boolean
  /** Mês da fatura que carrega o saldo desta, quando `rolledOver`; senão null. */
  rolledToMonth: MonthKey | null
  state: InvoiceState
  /** Das compras desta fatura, a parte de outras pessoas (menos os estornos marcados com elas). Só em `cards.invoices`; ausente = 0. */
  peopleCents?: number
}
/**
 * Agregado de um cartão: compras (+), estornos (−) e pagamentos (−) por fatura, separados por data ≤ asOf.
 * Compras e abatimentos vêm em linhas separadas (o sinal de `cents` diz qual é).
 */
export interface CardFlow { cardId: number; closeMonth: MonthKey; upToAsOf: boolean; cents: number }
export interface CardPosition { owedCents: number; committedCents: number; availableCents: number | null; openMonth: MonthKey }
export interface Installment { group: number; number: number; count: number }
export interface Transaction {
  id: number; kind: TxKind; status: TxStatus; date: ISODate; amountCents: number
  accountId: number | null        // null quando é no cartão
  cardId: number | null           // compra ou estorno no cartão
  destAccountId: number | null
  destCardId: number | null       // pagamento de fatura: o cartão que recebe
  invoiceId: number | null        // fatura da compra, do estorno ou do pagamento
  invoiceMoved: boolean           // a pessoa moveu para outra fatura
  installment: Installment | null
  recurrence: { id: number; date: ISODate } | null
  categoryId: number | null; description: string; notes: string; tags: string[]
  /** De quem é (a despesa, ou o estorno no cartão, que a pessoa deve; a receita em conta é o pagamento dela). Ausente: meu. */
  personId?: number | null
}
export interface TransactionInput {
  kind: TxKind; status: TxStatus; date: ISODate; amountCents: number
  accountId: number | null; cardId: number | null; destAccountId: number | null; categoryId: number | null
  description: string; notes: string; tags: string[]
  /** Só em compra/estorno no cartão: fatura escolhida; ausente ou null = regra do fechamento. */
  invoiceMonth?: MonthKey | null
  /** Só ao criar despesa no cartão: 1 a 24; `amountCents` é o total. */
  installments?: number
  /** De quem é: ausente = como estava (meu, num novo); `null` = meu; um id = da pessoa. Nunca em transferência. */
  personId?: number | null
}
/** Pagamento de fatura: transferência paga da conta para o cartão, na fatura escolhida. */
export interface PaymentInput { cardId: number; invoiceId: number; accountId: number; amountCents: number; date: ISODate }
export interface TxFilter {
  from?: ISODate; to?: ISODate; accountId?: number; categoryId?: number
  tag?: string; kind?: TxKind; status?: TxStatus; search?: string; limit?: number; offset?: number
  cardId?: number; invoiceId?: number
  /** Só os lançamentos da pessoa (os dela e os pagamentos dela). */
  personId?: number
}
export type RecurrenceUnit = 'dia' | 'semana' | 'mes' | 'ano'
export interface AmountStep { fromDate: ISODate; amountCents: number }
export interface Recurrence {
  id: number; kind: TxKind; accountId: number | null; cardId: number | null; destAccountId: number | null
  categoryId: number | null; description: string; notes: string
  unit: RecurrenceUnit; every: number; startDate: ISODate; endDate: ISODate | null
  auto: boolean; paused: boolean; generatedThrough: ISODate | null
  amounts: AmountStep[]                              // crescente por fromDate; o primeiro é startDate
  /** De quem é: as cobranças geradas herdam. Ausente: minha. */
  personId?: number
  /** Mensal num dia útil: o N-ésimo do mês (1 a 20) ou o último (-1). Ausente: no dia da data de início. */
  businessDay?: number
}
export interface RecurrenceInput {
  kind: TxKind; accountId: number | null; cardId: number | null; destAccountId: number | null; categoryId: number | null
  description: string; notes: string; unit: RecurrenceUnit; every: number; startDate: ISODate; endDate: ISODate | null
  auto: boolean; amountCents: number                 // valor a partir de startDate (só na criação)
  /** De quem é: ausente = como estava (minha, numa nova); `null` = minha; um id = da pessoa. */
  personId?: number | null
  /**
   * Só no mensal: cobra no N-ésimo dia útil (1 a 20) ou no último (-1); ausente = como estava; `null` = no dia da data
   * de início. Numa nova, o início vai para a primeira cobrança pela regra (código `dia-util` fora da regra).
   */
  businessDay?: number | null
}
export type RecurrencePatch = Omit<RecurrenceInput, 'amountCents'>
/**
 * "Mudar o dia ou onde cobra" de uma conta fixa que já cobrou: a antiga para em `lastDate`, a nova nasce com
 * `input` (a data final é a da antiga) e recebe as mudanças de valor `steps`. Tudo ou nada.
 */
export interface RecurrenceMove { lastDate: ISODate; input: Omit<RecurrenceInput, 'endDate'>; steps: AmountStep[] }
export type RecurrenceState = 'ativa' | 'pausada' | 'encerrada'
export interface RecurrenceView extends Recurrence {
  state: RecurrenceState
  pausedReason: string | null                        // por que a geração está parada (conta, cartão ou categoria arquivados)
  currentAmountCents: number
  nextDate: ISODate | null
}
/** O que `removeRecurrence` tirou: a recorrência, as linhas apagadas e os ids das linhas que ficaram desligadas. */
export interface RecurrenceRemoval { recurrence: Recurrence; removed: Transaction[]; unlinked: number[] }
/**
 * O plano de uma conta: a meta (valor, data e ilustração `metas/*`), o rendimento estimado ao mês em centésimos de
 * ponto percentual (85 = 0,85%) e a reserva de emergência (`null`: pelo tipo, poupança e investimento entram).
 */
export interface AccountPlan {
  accountId: number; goalCents: number | null; goalDate: ISODate | null; goalArt: string | null
  yieldBp: number | null; reserve: boolean | null
  /** Dinheiro guardado (caixinha): o saldo fica fora do saldo total e as receitas e despesas dela fora das entradas e saídas. Ausente: não. */
  saved?: boolean
}
/** O que mudar no plano: chave ausente fica como está, `null` limpa. */
export type PlanPatch = Partial<Omit<AccountPlan, 'accountId'>>
/** O rendimento lançado de uma conta num mês. */
export interface YieldEntry { accountId: number; month: MonthKey; transactionId: number }
/** Uma compra parcelada no cartão ainda em andamento (com parcela depois de hoje). */
export interface InstallmentPlan {
  group: number; cardId: number
  /** A primeira parcela que ainda existe (para abrir o lançamento). */
  firstId: number
  description: string; categoryId: number | null; personId?: number
  count: number
  /** A parcela de hoje: a última com data até hoje (0 se a primeira ainda não chegou). */
  current: number
  /** O valor de cada parcela (o da última). */
  installmentCents: number
  /** O que falta: as parcelas com data depois de hoje, e quantas são. */
  remainingCents: number; remainingCount: number
  /** A data da última parcela e o vencimento da fatura dela. */
  lastDate: ISODate; lastDueDate: ISODate
}
/** As entradas e saídas de um mês (as de "Entradas e saídas" do Início). */
export interface MonthFlow { month: MonthKey; incomeCents: number; expenseCents: number }
/** Limite mensal de gasto de uma categoria principal de despesa. */
export interface Budget { categoryId: number; limitCents: number }
/** Uma pessoa que usa o cartão ou deve algo. */
export interface Person { id: number; name: string }
/** As contas de uma pessoa num mês (centavos; abaixo de zero, a pessoa tem crédito). */
export interface PersonSummary {
  personId: number; name: string
  /** "Neste mês": o que ela gastou com data no mês. */
  monthCents: number
  /** "Falta pagar": o gasto até o fim do mês menos os pagamentos até o fim do mês. */
  owedCents: number
  /** "A vir": o gasto com data depois do mês (parcelas futuras). */
  laterCents: number
  /** "Total": tudo o que ela gastou menos tudo o que pagou. */
  totalCents: number
  /** O que ela pagou no mês. */
  paidMonthCents: number
}
/** O que uma pessoa tem, para a pergunta antes de apagar. */
export interface PersonUsage { charges: number; payments: number; paymentsCents: number; recurrences: number }
