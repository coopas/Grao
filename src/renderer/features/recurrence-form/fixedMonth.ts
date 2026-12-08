import type { RecurrenceSummary } from '@shared/api'
import { useRecurrences } from '../../queries'

/**
 * O que as contas fixas (as despesas) cobram no mês de hoje, como a API conta cada uma (`monthCents`: o já
 * cobrado nele mais o que ainda cai nele). O total de "Contas fixas" e do Início: a soma é feita só aqui.
 */
export function fixedMonthCents(list: RecurrenceSummary[]): number {
  return list.filter((r) => r.kind === 'despesa').reduce((sum, r) => sum + r.monthCents, 0)
}

/** O total do mês das contas fixas, para outra tela: `null` enquanto carrega; a falha com "tentar de novo". */
export function useFixedMonth(): { cents: number | null; failed: boolean; retry(): void } {
  const query = useRecurrences()
  return {
    cents: query.data ? fixedMonthCents(query.data) : null,
    failed: query.isError && !query.data,
    retry: () => void query.refetch()
  }
}
