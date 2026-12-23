import { useMemo, useSyncExternalStore } from 'react'
import { keepPreviousData, QueryClient, useInfiniteQuery, useQuery, type InfiniteData, type Query } from '@tanstack/react-query'
import type { Result, SettingKey } from '@shared/api'
import type { ISODate, PeriodKind } from '@shared/dates'
import type { CurveRange, GoalInput, Horizon, LinkInput, PurchaseInput, SimulateInput } from '@shared/invest'
import type { MonthKey, Transaction, TxFilter } from '@shared/types'
import { grao } from './api'

/** Cliente único do app: `invalidateAll` precisa chegar nele fora de componentes. */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } }
})

/** Tamanho de cada página da lista de lançamentos. */
export const TX_PAGE_SIZE = 100

export const keys = {
  accounts: ['accounts'] as const,
  categories: ['categories'] as const,
  dashboard: (kind: PeriodKind, ref: ISODate) => ['dashboard', kind, ref] as const,
  transactions: (filter: Omit<TxFilter, 'limit' | 'offset'>) => ['transactions', filter] as const,
  tags: ['tags'] as const,
  tagsUsage: ['tags', 'usage'] as const,
  ultimaConta: ['settings', 'ultimaConta'] as const,
  ultimoOnde: ['settings', 'ultimoOnde'] as const,
  cards: ['cards'] as const,
  recurrences: ['recurrences'] as const,
  invoices: (cardId: number) => ['invoices', cardId] as const,
  paymentPreview: (cardId: number, cents: number, date: ISODate) => ['invoices', cardId, 'preview', cents, date] as const,
  calendar: (from: ISODate, to: ISODate) => ['calendar', from, to] as const,
  daySums: (from: ISODate, to: ISODate) => ['daySums', from, to] as const,
  people: ['people'] as const,
  budgets: ['budgets'] as const,
  goals: ['goals'] as const,
  setting: (key: SettingKey) => ['settings', key] as const,
  invest: ['invest'] as const,
  investDetail: (accountId: number, page: number) => ['invest', 'detail', accountId, page] as const,
  investCurve: (accountId: number | null, range: CurveRange) => ['invest', 'curve', accountId, range] as const,
  peopleSummary: (month: MonthKey) => ['people', 'summary', month] as const
}

/** O valor de uma resposta em envelope; uma recusa vira o erro da consulta, com a frase do backend. */
export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

/** Uma configuração guardada (texto), ou `null`. */
export function useSetting(key: SettingKey) {
  return useQuery({ queryKey: keys.setting(key), queryFn: () => grao.settings.get(key), retry: false })
}

/** As caixinhas de hoje, os totais, a reserva e a situação das taxas. */
export function useInvestOverview(enabled = true) {
  return useQuery({ queryKey: keys.invest, queryFn: async () => unwrap(await grao.investments.overview()), retry: false, enabled })
}

/** Uma caixinha: aplicações, movimentos (50 por página), conferências e o plano. */
export function useInvestDetail(accountId: number, page: number) {
  return useQuery({
    queryKey: keys.investDetail(accountId, page),
    queryFn: async () => unwrap(await grao.investments.detail(accountId, page)),
    placeholderData: keepPreviousData,
    retry: false
  })
}

/** A curva do principal e do bruto; só é pedida com o gráfico aberto. */
export function useInvestCurve(accountId: number | null, range: CurveRange) {
  return useQuery({
    queryKey: keys.investCurve(accountId, range),
    queryFn: async () => unwrap(await grao.investments.curve(accountId, range)),
    placeholderData: keepPreviousData,
    retry: false
  })
}

export function useInvestAlerts() {
  return useQuery({ queryKey: ['invest', 'alerts'], queryFn: async () => unwrap(await grao.investments.alerts()), retry: false })
}

/** Uma simulação de resgate; `null`: ainda falta algo no pedido. */
export function useRedeemSimulation(input: SimulateInput | null) {
  return useQuery({
    queryKey: ['invest', 'simulate', input],
    queryFn: async () => unwrap(await grao.investments.simulate(input as SimulateInput)),
    enabled: input !== null,
    retry: false
  })
}

export function useGoalSimulation(input: GoalInput | null) {
  return useQuery({
    queryKey: ['invest', 'goal', input],
    queryFn: async () => unwrap(await grao.investments.simulateGoal(input as GoalInput)),
    enabled: input !== null,
    retry: false
  })
}

export function usePurchaseSimulation(input: PurchaseInput | null) {
  return useQuery({
    queryKey: ['invest', 'purchase', input],
    queryFn: async () => unwrap(await grao.month.simulatePurchase(input as PurchaseInput)),
    enabled: input !== null,
    retry: false
  })
}

/** A prévia de um vínculo: os saldos antes e depois. */
export function useLinkPreview(input: LinkInput | null) {
  return useQuery({
    queryKey: ['invest', 'preview', input],
    queryFn: async () => unwrap(await grao.investments.previewLink(input as LinkInput)),
    enabled: input !== null,
    retry: false
  })
}

/** "Meu mês". Sem `horizon`, vale o escolhido em Configurações. */
export function useMyMonth(horizon?: Horizon, enabled = true) {
  return useQuery({ queryKey: ['invest', 'month', horizon ?? null], queryFn: async () => unwrap(await grao.month.summary(horizon)), retry: false, enabled })
}

/** Os limites do orçamento por categoria. */
export function useBudgets() {
  return useQuery({ queryKey: keys.budgets, queryFn: () => grao.budgets.list() })
}

/** Os planos das contas (meta, rendimento, reserva). */
export function useGoals() {
  return useQuery({ queryKey: keys.goals, queryFn: () => grao.goals.list() })
}

/** As pessoas, por nome. */
export function usePeople() {
  return useQuery({ queryKey: keys.people, queryFn: () => grao.people.list() })
}

/** As contas de cada pessoa no mês. */
export function usePeopleSummary(month: MonthKey) {
  return useQuery({ queryKey: keys.peopleSummary(month), queryFn: () => grao.people.summary(month), placeholderData: keepPreviousData })
}

/**
 * Itens de cada dia de `from` a `to` (pendentes, contas fixas feitas e previstas, fechamento e vencimento de
 * faturas) e o total de cada dia até hoje (`dia`).
 */
export function useCalendar(from: ISODate, to: ISODate) {
  return useQuery({ queryKey: keys.calendar(from, to), queryFn: () => grao.calendar.get(from, to, { days: true }) })
}

/** Todos os cartões, arquivados inclusive, com a posição de hoje (devido, comprometido, disponível). */
export function useCards() {
  return useQuery({ queryKey: keys.cards, queryFn: () => grao.cards.list() })
}

/** Contas fixas e outras recorrências, com o estado, a próxima cobrança e o que cobram no mês de hoje. */
export function useRecurrences() {
  return useQuery({ queryKey: keys.recurrences, queryFn: () => grao.recurrences.list() })
}

/** Faturas do cartão em ordem de fechamento. Uma recusa da ponte vira estado de erro. */
export function useInvoices(cardId: number | null) {
  return useQuery({
    queryKey: keys.invoices(cardId ?? -1),
    queryFn: async () => {
      const result = await grao.cards.invoices(cardId as number)
      if (!result.ok) throw new Error(result.error)
      return result.value
    },
    enabled: cardId !== null
  })
}

/**
 * Para onde iria um pagamento de `cents` no cartão, na data `date` (a regra das faturas, no backend).
 * Só com um valor e uma data que servem; a resposta anterior fica à vista enquanto a nova chega.
 */
export function usePaymentPreview(cardId: number, cents: number | null, date: ISODate, enabled: boolean) {
  return useQuery({
    queryKey: keys.paymentPreview(cardId, cents ?? 0, date),
    queryFn: async () => {
      const result = await grao.cards.previewPayment(cardId, cents as number, date)
      if (!result.ok) throw new Error(result.error)
      return result.value
    },
    enabled: enabled && cents !== null && cents > 0,
    placeholderData: keepPreviousData
  })
}

/** O total de cada dia de `from` a `to`, da API (o cabeçalho dos dias da lista sem filtro). */
export function useDaySums(from: ISODate, to: ISODate, enabled: boolean) {
  return useQuery({ queryKey: keys.daySums(from, to), queryFn: () => grao.transactions.daySums(from, to), enabled })
}

/** Todas as contas, arquivadas inclusive, cada uma com o saldo de hoje. */
export function useAccounts() {
  return useQuery({ queryKey: keys.accounts, queryFn: () => grao.accounts.list() })
}

export function useCategories() {
  return useQuery({ queryKey: keys.categories, queryFn: () => grao.categories.list() })
}

/** Ao trocar de período, o painel anterior fica na tela até o novo chegar (os números rolam de um ao outro). */
export function useDashboard(kind: PeriodKind, ref: ISODate, enabled = true) {
  return useQuery({
    queryKey: keys.dashboard(kind, ref),
    queryFn: () => grao.dashboard.get(kind, ref),
    placeholderData: keepPreviousData,
    enabled
  })
}

type TxPage = { rows: Transaction[]; total: number }

/** Lançamentos em páginas de 100 por `offset`; `total` é o do servidor para o filtro. */
export function useTransactions(filter: Omit<TxFilter, 'limit' | 'offset'> = {}, options: { enabled?: boolean } = {}) {
  const query = useInfiniteQuery({
    enabled: options.enabled ?? true,
    queryKey: keys.transactions(filter),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => grao.transactions.list({ ...filter, limit: TX_PAGE_SIZE, offset: pageParam }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.rows.length, 0)
      return last.rows.length === TX_PAGE_SIZE && loaded < last.total ? loaded : undefined
    }
  })
  const pages = query.data?.pages
  // Páginas por deslocamento podem se sobrepor quando o banco muda entre uma e outra:
  // uma linha nunca aparece duas vezes.
  const rows = useMemo(() => {
    const seen = new Set<number>()
    const out: Transaction[] = []
    for (const page of pages ?? []) for (const tx of page.rows) if (!seen.has(tx.id)) (seen.add(tx.id), out.push(tx))
    return out
  }, [pages])
  return {
    ...query,
    rows,
    total: pages && pages.length > 0 ? pages[pages.length - 1].total : 0
  }
}

/** Maior página que o backend aceita (o `MAX_LIMIT` de `repo/transactions.rs`, no grao-data). */
const SNAPSHOT_CHUNK = 500

// Enquanto uma lista é relida depois de uma gravação, ela não pede a próxima página
// (a releitura substituiria a página recém-chegada).
let refreshing = 0
const refreshListeners = new Set<() => void>()
function setRefreshing(delta: number): void {
  refreshing += delta
  refreshListeners.forEach((l) => l())
}

/** Verdadeiro enquanto alguma lista de lançamentos está sendo relida depois de uma gravação. */
export function useTransactionsRefreshing(): boolean {
  return useSyncExternalStore(
    (l) => {
      refreshListeners.add(l)
      return () => refreshListeners.delete(l)
    },
    () => refreshing > 0
  )
}

/**
 * Relê de uma vez todas as linhas que a lista já mostra (do início até onde a pessoa rolou),
 * em blocos de até 500, e só então troca o cache: um retrato consistente do banco, sem
 * encolher a lista no meio (a rolagem fica onde estava).
 */
async function refreshLoadedRange(query: Query): Promise<void> {
  const data = query.state.data as InfiniteData<TxPage, number> | undefined
  const filter = query.queryKey[1] as Omit<TxFilter, 'limit' | 'offset'>
  const loaded = Math.max(TX_PAGE_SIZE, (data?.pages ?? []).reduce((n, p) => n + p.rows.length, 0))
  const rows: Transaction[] = []
  let total = 0
  for (let offset = 0; offset < loaded; offset += SNAPSHOT_CHUNK) {
    const limit = Math.min(SNAPSHOT_CHUNK, loaded - offset)
    const chunk = await grao.transactions.list({ ...filter, limit, offset })
    rows.push(...chunk.rows)
    total = chunk.total
    if (chunk.rows.length < limit) break
  }
  const pages: TxPage[] = []
  const pageParams: number[] = []
  for (let i = 0; i === 0 || i < rows.length; i += TX_PAGE_SIZE) {
    pages.push({ rows: rows.slice(i, i + TX_PAGE_SIZE), total })
    pageParams.push(i)
  }
  queryClient.setQueryData<InfiniteData<TxPage, number>>(query.queryKey, { pages, pageParams })
}

const isTxList = (query: Query) => {
  const data = query.state.data as { pages?: unknown } | undefined
  return query.queryKey[0] === 'transactions' && Array.isArray(data?.pages)
}

/**
 * Chamar depois de qualquer gravação: saldos, painel e listas dependem uns dos outros.
 * Listas de lançamentos na tela são relidas por inteiro num retrato só (ver acima); o resto
 * é invalidado como de costume.
 */
export async function invalidateAll(): Promise<void> {
  const lists = queryClient
    .getQueryCache()
    .findAll({ queryKey: ['transactions'] })
    .filter((q) => isTxList(q) && q.getObserversCount() > 0)
  const others = queryClient.invalidateQueries({ predicate: (q) => !lists.includes(q) })
  setRefreshing(1)
  try {
    await Promise.all([
      others,
      ...lists.map((q) => refreshLoadedRange(q).catch(() => queryClient.invalidateQueries({ queryKey: q.queryKey, exact: true })))
    ])
  } finally {
    setRefreshing(-1)
  }
}
