import { useEffect, useMemo } from 'react'
import { addDays, type ISODate } from '@shared/dates'
import { dueText } from '../../dueText'
import { useTransactions } from '../../queries'

/** As cobranças de uma conta fixa que ficaram pendentes e já venceram: quantas e a mais antiga. */
export interface OverdueCharges {
  count: number
  oldest: ISODate
}

/**
 * Cobranças vencidas de cada conta fixa, pelos pendentes com data até ontem (`status: 'pendente'`, `to`: a lista
 * de lançamentos não filtra por conta fixa, e a agenda do painel corta em 6), lidos até a última página. Ligadas
 * pela recorrência do lançamento.
 */
export function useOverdueCharges(today: ISODate): Map<number, OverdueCharges> {
  const pending = useTransactions({ status: 'pendente', to: addDays(today, -1) })
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pending
  // Todas as páginas: uma vencida na segunda página também é dita.
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])
  return useMemo(() => {
    const out = new Map<number, OverdueCharges>()
    for (const tx of pending.rows) {
      if (!tx.recurrence || tx.date >= today) continue
      const prev = out.get(tx.recurrence.id)
      out.set(tx.recurrence.id, { count: (prev?.count ?? 0) + 1, oldest: prev && prev.oldest < tx.date ? prev.oldest : tx.date })
    }
    return out
  }, [pending.rows, today])
}

/** "uma cobrança pendente venceu há 18 dias", ou "2 cobranças pendentes; a mais antiga venceu há 40 dias". */
export function overdueText(o: OverdueCharges, today: ISODate): string {
  const when = dueText(o.oldest, today).text
  return o.count === 1 ? `uma cobrança pendente ${when}` : `${o.count} cobranças pendentes; a mais antiga ${when}`
}
