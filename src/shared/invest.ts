import type { ISODate } from './dates'
import type { MonthKey, Transaction } from './types'

// As caixinhas e os investimentos, como o backend (`grao-data/src/invest`) os entrega. Valores em centavos inteiros;
// `null` quer dizer que o Grão não sabe (nunca zero). Percentuais do CDI em centésimos de ponto (10000 = 100%).

export type Product = 'manual' | 'cdb' | 'rdb'
export type Liquidity = 'diaria' | 'carencia' | 'vencimento'
export type Basis = 'bruto' | 'liquido'
export type EventState = 'confirmado' | 'transito' | 'conciliar' | 'revertido'

export interface LotView {
  id: number
  eventId: number
  acquiredOn: ISODate | null
  yieldStart: ISODate
  ageDays: number | null
  costCents: number | null
  bookCents: number
  grossCents: number
  iofCents: number | null
  irCents: number | null
  netCents: number | null
  cdiBp: number
  maturity: ISODate | null
  graceUntil: ISODate | null
  matured: boolean
  /** Dá para resgatar hoje. */
  available: boolean
  /** O fator até `through`, em 8 casas. */
  factor: string
  through: ISODate
}

export interface Snapshot {
  id: number
  date: ISODate
  basis: Basis
  valueCents: number
  expectedCents: number | null
  lastRateDate: ISODate | null
  reason: string
}

export interface Position {
  accountId: number
  mode: 'manual' | 'cdi'
  product: Product
  institution: string
  objective: string
  liquidity: Liquidity
  settleDays: number
  partial: boolean
  cdiBp: number | null
  graceDays: number | null
  maturity: ISODate | null
  cutDate: ISODate
  state: 'ativa' | 'encerrada'
  taxRule: string
  version: number
  name: string
  bank: string | null
  archived: boolean
  saved: boolean
  reserve: boolean
  principalCents: number | null
  /** O saldo da conta no livro. */
  bookCents: number
  grossCents: number
  netCents: number | null
  /** Por que não há líquido. */
  netReason: 'falta-data' | 'falta-custo' | 'mesmo-dia' | 'saldo-bruto' | null
  iofCents: number | null
  irCents: number | null
  availableCents: number | null
  blockedCents: number
  inTransitCents: number
  inTransitOn: ISODate | null
  /** Há um resgate a conciliar. */
  toReconcile: boolean
  valueKind: 'livro' | 'conferido' | 'estimado'
  positionDate: ISODate
  lastRateDate: ISODate | null
  missingDates: ISODate[]
  status: 'manual' | 'vazia' | 'em-dia' | 'aguardando' | 'atrasada' | 'lacuna' | 'sem-taxa'
  monthYieldCents: number
  versusCdiCents: number | null
  goalCents: number | null
  goalDate: ISODate | null
  goalArt: string | null
  goalPercent: number | null
  goalBasis: 'liquido' | 'principal' | null
  unlinkedCents: number
  lastCheck: Snapshot | null
  lots: LotView[]
}

export interface RatesStatus {
  series: number
  unit: string
  source: string
  calendarVersion: string
  needed: boolean
  firstNeeded: ISODate | null
  lastRateDate: ISODate | null
  /** % ao ano, como publicada ("13.65"). */
  lastRatePct: string | null
  /** A última busca que deu certo (UTC). */
  fetchedAt: string | null
  missingDates: ISODate[]
}

export interface PlanStep { fromMonth: MonthKey; amountCents: number }
export type PlanPolicy = 'antes' | 'depois' | 'mesmo'
export interface ContributionPlan {
  accountId: number
  sourceAccountId: number | null
  day: number
  policy: PlanPolicy
  steps: PlanStep[]
  /** Os meses com valor próprio (zero: pulado). */
  only: PlanStep[]
}
export interface Occurrence {
  accountId: number
  month: MonthKey
  date: ISODate
  targetCents: number
  confirmedCents: number
  remainingCents: number
  state: 'sem-aporte' | 'feito' | 'parcial' | 'pendente' | 'atrasado' | 'futuro'
}

export interface InvestTotals {
  principalCents: number
  grossCents: number
  netCents: number
  /** O bruto das caixinhas sem líquido estimado (fora de `netCents`). */
  withoutNetCents: number
  withoutNetCount: number
  availableCents: number
  blockedCents: number
  inTransitCents: number
  inTransitOn: ISODate | null
  monthYieldCents: number
  incomplete: boolean
}

export interface ReserveView {
  accessibleCents: number
  unknownCount: number
  monthlyCents: number | null
  monthlySource: 'informado' | 'media' | null
  /** Décimos de mês. */
  tenths: number | null
}

export interface InvestOverview {
  date: ISODate
  positions: Position[]
  closed: Position[]
  /** Contas de dinheiro guardado que ainda não são caixinhas. */
  loose: { accountId: number; name: string; balanceCents: number }[]
  totals: InvestTotals
  reserve: ReserveView
  rates: RatesStatus
  plans: ContributionPlan[]
}

export interface Allocation {
  lotId: number
  costCents: number | null
  bookCents: number
  grossCents: number
  iofCents: number | null
  irCents: number | null
  source: 'estimado' | 'extrato'
}

export interface InvestEvent {
  id: number
  accountId: number
  kind: 'abertura' | 'aporte' | 'resgate'
  state: EventState
  requestedOn: ISODate
  settledOn: ISODate | null
  amountCents: number
  counterAccountId: number | null
  forecastNetCents: number | null
  grossCents: number | null
  costCents: number | null
  iofCents: number | null
  irCents: number | null
  note: string
  reason: string
  transactionIds: number[]
  allocations: Allocation[]
}

export interface InvestDetail {
  position: Position
  /** 50 por página, do mais recente para o mais antigo. */
  events: InvestEvent[]
  eventsTotal: number
  checks: Snapshot[]
  plan: ContributionPlan | null
  schedule: Occurrence[]
  /** Transferências para a caixinha sem aporte ligado. */
  unlinked: Transaction[]
}

export type CurveRange = '30d' | '6m' | '1a' | 'tudo'
export interface CurvePoint { date: ISODate; principalCents: number; grossCents: number }
export interface InvestCurve {
  points: CurvePoint[]
  flows: { date: ISODate; accountId: number; kind: InvestEvent['kind']; amountCents: number }[]
  partial: boolean
}

export interface ProfileInput {
  product: Product
  institution?: string
  objective?: string
  liquidity: Liquidity
  settleDays?: number
  partial?: boolean
  cdiBp?: number | null
  graceDays?: number | null
  maturity?: ISODate | null
}
export interface OpeningLot {
  acquiredOn: ISODate
  yieldStart?: ISODate
  costCents: number
  cdiBp?: number
  maturity?: ISODate
  graceUntil?: ISODate
}
export interface Verified { date: ISODate; basis: Basis; valueCents: number }
export interface LinkInput {
  /** A conta que já existe; ausente: cria uma com `name`. */
  accountId?: number
  name?: string
  bank?: string | null
  profile: ProfileInput
  goalCents?: number | null
  goalDate?: ISODate | null
  reserve?: boolean
  saved?: boolean
  lots?: OpeningLot[]
  verified?: Verified
}
export interface LinkPreview {
  bookBeforeCents: number
  bookAfterCents: number
  everydayBeforeCents: number
  everydayAfterCents: number
  recognizedCents: number
  position: Position
}
export interface EditInvestInput { accountId: number; profile: ProfileInput; expectedVersion?: number }

export interface ContributeInput {
  accountId: number
  sourceAccountId?: number
  amountCents: number
  date: ISODate
  yieldStart?: ISODate
  acquiredOn?: ISODate
  cdiBp?: number
  maturity?: ISODate
  graceUntil?: ISODate
  transactionId?: number
  allowNegative?: boolean
  note?: string
  requestId?: string
  expectedVersion?: number
}
export interface Moved { event: InvestEvent; transactions: Transaction[]; position: Position; repeated: boolean }

export type Want = 'total' | 'bruto' | 'liquido'
export interface SimulateInput { accountId: number; date?: ISODate; want: Want; amountCents?: number; lotOrder?: number[] }
export interface Simulation {
  accountId: number
  date: ISODate
  want: Want
  lots: {
    lotId: number; acquiredOn: ISODate | null; ageDays: number | null; costCents: number | null; bookCents: number
    grossCents: number; iofCents: number | null; irCents: number | null; netCents: number | null; whole: boolean
  }[]
  grossCents: number
  costCents: number | null
  bookCents: number
  gainCents: number | null
  iofCents: number | null
  irCents: number | null
  netCents: number | null
  creditOn: ISODate
  remainingGrossCents: number
  remainingPrincipalCents: number | null
  complete: boolean
  gaps: string[]
  order: 'mais-antigos' | 'escolhida'
  assumedRate: boolean
  lastRateDate: ISODate | null
  later: { date: ISODate; netCents: number } | null
  taxRule: string
  positionVersion: number
}
export interface Effective { netCents: number; grossCents?: number; iofCents?: number; irCents?: number }
export interface RedeemInput {
  accountId: number
  destAccountId: number
  date: ISODate
  want: Want
  amountCents?: number
  lotOrder?: number[]
  /** Ausente: ainda a caminho. */
  settledOn?: ISODate
  effective?: Effective
  onlyCredit?: boolean
  note?: string
  requestId?: string
  expectedVersion?: number
}
export interface SettleInput { eventId: number; settledOn: ISODate; effective?: Effective }
export interface ReconcileInput {
  eventId: number; total?: boolean; grossCents?: number; iofCents?: number; irCents?: number; lotOrder?: number[]; reason?: string
}
export interface CheckInput { accountId: number; date: ISODate; basis: Basis; valueCents: number; reason?: string; dry?: boolean }
export interface Checked {
  snapshot: Snapshot | null
  expectedCents: number | null
  /** Extrato menos Grão. */
  differenceCents: number | null
  review: boolean
  partial: boolean
  position: Position
}
export interface ChangeRateInput { accountId: number; from: ISODate; cdiBp: number; existing: boolean }

export interface GoalInput { accountId?: number; goalCents?: number; goalDate?: ISODate; monthlyCents?: number; annualPct?: string }
export interface Arrival { date: ISODate | null; months: number | null; amountCents: number | null; contributedCents: number }
export interface GoalSimulation {
  goalCents: number
  goalDate: ISODate | null
  savedCents: number
  savedBasis: 'liquido' | 'principal'
  leftCents: number
  reached: boolean
  pastDate: boolean
  contributionsLeft: number | null
  perMonthCents: number | null
  overFreeCents: number | null
  freeTodayCents: number
  withoutYield: Arrival
  withYield: Arrival | null
  annualPct: string | null
  cdiBp: number | null
  suggestedDate: ISODate | null
  horizonMonths: number
}

export interface InvestAlert {
  key: string
  kind: 'aporte' | 'saldo' | 'vencimento' | 'meta' | 'dados'
  accountId: number | null
  name: string | null
  title: string
  date: ISODate | null
}

export interface PlanInput { accountId: number; sourceAccountId: number | null; day: number; policy: PlanPolicy; steps: PlanStep[] }
export interface PlanView { plan: ContributionPlan | null; schedule: Occurrence[] }
export interface MonthAmountInput { accountId: number; month: MonthKey; amountCents: number; following?: boolean }

export type Horizon = 'mes' | 'proxima-renda'
export interface MonthBill {
  date: ISODate; description: string; amountCents: number; paid: boolean; overdue: boolean; kind: 'lancamento' | 'prevista' | 'fatura'
  transactionId: number | null; recurrenceId: number | null; invoiceId: number | null; cardId: number | null
}
export interface MonthContribution extends Occurrence {
  name: string; sourceAccountId: number | null; goalCents: number | null; savedCents: number
}
export interface MonthSummary {
  month: MonthKey
  horizon: Horizon
  /** O último dia que entra na conta do livre. */
  until: ISODate
  cashSettledCents: number
  cash: { accountId: number; name: string; balanceCents: number }[]
  billsTotalCents: number
  billsPaidCents: number
  /** Em aberto até `until`, vencidas inclusive. */
  billsPendingCents: number
  bills: MonthBill[]
  plannedContributionCents: number
  confirmedContributionCents: number
  remainingContributionCents: number
  contributions: MonthContribution[]
  marginCents: number
  /** Negativo: faltam. */
  freeTodayCents: number
  expectedIncomeCents: number
  monthEndCents: number
  nextIncomeOn: ISODate | null
  nextMonthBillsCents: number
  inTransitCents: number
  status: 'sem-plano' | 'pendente' | 'parcial' | 'feito'
}
export interface PurchaseInput {
  amountCents: number; installments?: number; firstMonth?: MonthKey; reduceContribution?: boolean; accountId?: number
}
export interface PurchaseSimulation {
  freeBeforeCents: number
  freeAfterCents: number
  months: { month: MonthKey; amountCents: number; fromContributionCents: number; fromFreeCents: number; contributionCents: number | null }[]
  goalBefore: ISODate | null
  goalAfter: ISODate | null
}
export interface RefreshOutcome { state: 'ok' | 'nada' | 'desligado' | 'sem-rede' | 'recusado'; added: number; revised: number }
