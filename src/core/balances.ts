import type { ISODate } from '@shared/dates'
import type { Account, Transaction } from '@shared/types'

/** Efeito de um lançamento pago sobre uma conta (positivo entra, negativo sai). */
function effectOn(accountId: number, t: Transaction): number {
  if (t.kind === 'receita') return t.accountId === accountId ? t.amountCents : 0
  if (t.kind === 'despesa') return t.accountId === accountId ? -t.amountCents : 0
  let delta = 0
  if (t.accountId === accountId) delta -= t.amountCents
  if (t.destAccountId === accountId) delta += t.amountCents
  return delta
}

/** Saldo inicial mais os lançamentos pagos com data até `asOf`. */
export function accountBalance(a: Account, txs: Transaction[], asOf: ISODate): number {
  let cents = a.initialBalanceCents
  for (const t of txs) {
    if (t.status === 'pago' && t.date <= asOf) cents += effectOn(a.id, t)
  }
  return cents
}

/** Soma das contas não arquivadas; transferência com conta arquivada conta só o lado ativo. */
export function totalBalance(accounts: Account[], txs: Transaction[], asOf: ISODate): number {
  return accounts.filter(a => !a.archived).reduce((sum, a) => sum + accountBalance(a, txs, asOf), 0)
}
