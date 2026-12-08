import { useEffect, useMemo } from 'react'
import type { Transaction } from '@shared/types'
import { useTransactions } from '../../queries'

/**
 * Esta parcela e as seguintes do mesmo grupo, todas: as linhas do cartão a partir da data dela (as parcelas
 * seguintes caem nos meses seguintes), lidas página por página até o fim. `null` enquanto carrega (ou sem
 * parcela): quem pergunta "esta e as próximas" espera, para nunca confirmar sem o número e o valor.
 * Usado pela exclusão (fatura e Lançamentos) e pela edição de uma parcela.
 */
export function useGroupFollowing(tx: Transaction | null): Transaction[] | null {
  const n = tx?.installment ?? null
  const list = useTransactions({ cardId: tx?.cardId ?? -1, from: tx?.date }, { enabled: n !== null && tx?.cardId != null })
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isSuccess, rows } = list
  // `rows.length` também: uma página que chega de uma vez pode não deixar ver `isFetchingNextPage` mudar.
  useEffect(() => {
    if (n && hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [n, hasNextPage, isFetchingNextPage, fetchNextPage, rows.length])
  return useMemo(() => {
    if (!n || !isSuccess || hasNextPage) return null
    return rows
      .filter((r) => r.installment?.group === n.group && r.installment.number >= n.number)
      .sort((a, b) => a.installment!.number - b.installment!.number)
  }, [n, isSuccess, hasNextPage, rows])
}
