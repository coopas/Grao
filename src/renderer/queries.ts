import { useMemo } from 'react'
import { keepPreviousData, QueryClient, useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query'
import type { ISODate, PeriodKind } from '@shared/dates'
import type { Transaction, TxFilter } from '@shared/types'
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
  ultimaConta: ['settings', 'ultimaConta'] as const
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
export function useTransactions(filter: Omit<TxFilter, 'limit' | 'offset'> = {}) {
  const query = useInfiniteQuery({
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

/**
 * Chamar depois de qualquer gravação: saldos, painel e listas dependem uns dos outros.
 * As listas de lançamentos voltam à primeira página (as seguintes recarregam ao rolar),
 * em vez de buscar de novo todas as páginas já carregadas.
 */
export function invalidateAll(): Promise<void> {
  queryClient.setQueriesData<InfiniteData<TxPage, number>>({ queryKey: ['transactions'] }, (data) =>
    data && Array.isArray(data.pages) && data.pages.length > 1
      ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }
      : data
  )
  return queryClient.invalidateQueries()
}
