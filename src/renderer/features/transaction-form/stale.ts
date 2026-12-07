import type { Transaction } from '@shared/types'
import { grao } from '../../api'

export const GONE_MESSAGE = 'Esse lançamento já não existe.'

/**
 * Depois de uma falha ao editar ou excluir: o lançamento ainda está no banco?
 * (O processo principal devolve a mensagem genérica quando ele sumiu, por exemplo
 * num segundo clique em "Excluir".) Sem resposta, supõe que existe.
 */
export async function stillExists(tx: Pick<Transaction, 'id' | 'date'>): Promise<boolean> {
  try {
    const { rows } = await grao.transactions.list({ from: tx.date, to: tx.date, limit: 500 })
    return rows.some((r) => r.id === tx.id)
  } catch {
    return true
  }
}
