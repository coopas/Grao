import { useMemo } from 'react'
import type { ISODate } from '@shared/dates'
import { dueText } from '../../dueText'
import { useTransactions } from '../../queries'

/** As cobranças de uma conta fixa que ficaram pendentes e já venceram: quantas e a mais antiga. */
export interface OverdueCharges {
  count: number
  oldest: ISODate
}

/**
 * Cobranças vencidas de cada conta fixa, pelos pendentes (uma consulta só, `status: 'pendente'`: a lista de
 * lançamentos não filtra por conta fixa, e a agenda do painel corta em 6). Ligadas pela recorrência do
 * lançamento; só as com data antes de hoje.
 */
export function useOverdueCharges(today: ISODate): Map<number, OverdueCharges> {
  const pending = useTransactions({ status: 'pendente' })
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
