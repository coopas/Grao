import { formatBRL } from '@shared/money'
import type { Transaction } from '@shared/types'

/**
 * Valor como aparece nas listas: receita com "+", despesa com "−", transferência sem sinal. Na lista de uma
 * fatura (`onInvoice`), a compra vai sem sinal (é o que a fatura soma, como no extrato) e o estorno com "+".
 */
export function amountText(tx: Transaction, options: { onInvoice?: boolean } = {}): string {
  if (tx.kind === 'receita') return formatBRL(tx.amountCents, { sign: true })
  if (tx.kind === 'despesa') return formatBRL(options.onInvoice ? tx.amountCents : -tx.amountCents)
  return formatBRL(tx.amountCents)
}
