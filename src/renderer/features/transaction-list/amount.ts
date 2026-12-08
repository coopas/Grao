import { formatBRL } from '@shared/money'
import type { Transaction } from '@shared/types'

/** Valor como aparece nas listas: receita com "+", despesa com "−", transferência sem sinal. */
export function amountText(tx: Transaction): string {
  if (tx.kind === 'receita') return formatBRL(tx.amountCents, { sign: true })
  if (tx.kind === 'despesa') return formatBRL(-tx.amountCents)
  return formatBRL(tx.amountCents)
}
