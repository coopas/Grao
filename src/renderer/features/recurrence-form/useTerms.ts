import { useMemo } from 'react'
import { useRecurrences } from '../../queries'
import { termLookup, type TermLookup } from './term'

/**
 * "2 de 3" para qualquer tela que mostra uma cobrança de conta fixa (a prevista, o pendente, o lançamento feito):
 * pela lista das contas fixas, a mesma que a tela delas usa. Sem a lista (ainda chegando, ou com erro), nada.
 */
export function useTerms(): TermLookup {
  const { data } = useRecurrences()
  return useMemo(() => termLookup(data ?? []), [data])
}
