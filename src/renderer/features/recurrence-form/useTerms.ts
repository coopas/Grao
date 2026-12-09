import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { addDays, type ISODate } from '@shared/dates'
import { CALENDAR_SPAN_MAX } from '@shared/limits'
import type { RecurrenceView } from '@shared/types'
import { grao } from '../../api'
import { useRecurrences } from '../../queries'
import { isTerm, termLookup, type TermLookup } from './term'

/**
 * "2 de 3" para qualquer tela que mostra uma cobrança de conta fixa (a prevista, o pendente, o lançamento feito):
 * pela lista das contas fixas, a mesma que a tela delas usa. Sem a lista (ainda chegando, ou com erro), nada.
 */
export function useTerms(): TermLookup {
  const { data } = useRecurrences()
  return useMemo(() => termLookup(data ?? []), [data])
}

const NONE: ReadonlySet<ISODate> = new Set()

/**
 * As ocorrências de uma conta com prazo que já têm lançamento, de ontem até o fim (as pagas antes do dia, em
 * qualquer ordem). Vêm do calendário (`calendar.get`), que mostra a paga antes do dia no dia da ocorrência: é o
 * mesmo dado que a api usa para não cobrá-la de novo. Em pedaços de até `CALENDAR_SPAN_MAX` dias. `taken`:
 * `undefined` enquanto chega ou se o calendário falhou (`failed`, depois das novas tentativas); conta sem prazo
 * (ou já sem nada pela frente): vazio, sem pedido nenhum.
 */
export function useTakenAhead(
  bill: (Pick<RecurrenceView, 'id' | 'unit' | 'every' | 'startDate' | 'endDate'>) | null, today: ISODate
): { taken: ReadonlySet<ISODate> | undefined; failed: boolean } {
  const yesterday = addDays(today, -1)
  const from = bill && bill.startDate > yesterday ? bill.startDate : yesterday
  const to = bill?.endDate ?? null
  const enabled = !!bill && isTerm(bill) && to !== null && from <= to
  const query = useQuery({
    queryKey: ['termTaken', bill?.id ?? -1, from, to],
    enabled,
    queryFn: async () => {
      const taken: ISODate[] = []
      for (let start = from; to !== null && start <= to; start = addDays(start, CALENDAR_SPAN_MAX)) {
        const last = addDays(start, CALENDAR_SPAN_MAX - 1)
        const items = await grao.calendar.get(start, last < to ? last : to)
        for (const i of items) {
          const link = i.type === 'lancamento' ? i.tx.recurrence : null
          if (link && link.id === bill?.id) taken.push(link.date)
        }
      }
      return taken
    }
  })
  const taken = useMemo(() => (!enabled ? NONE : query.data ? new Set(query.data) : undefined), [enabled, query.data])
  return { taken, failed: enabled && query.isError }
}
