import { useId, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { addMonths } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { AccountType } from '@shared/types'
import { formatTenths, reserveCoverage } from '@core/planning'
import { callApi, grao } from '../../api'
import { invalidateAll, useAccounts, useGoals, useInvestOverview } from '../../queries'
import { useToday } from '../../today'
import { Card } from '../../ui/Card'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import { ACCOUNT_TYPE_INFO } from '../account-form/accountTypes'
import own from './BudgetEditor.module.css'
import styles from './Planning.module.css'

/** A conta entra na reserva: a marca dela, ou pelo tipo (poupança e investimento). */
export const inReserve = (type: AccountType, reserve: boolean | null | undefined): boolean =>
  reserve ?? (type === 'poupanca' || type === 'investimento')

/** Os três meses inteiros antes do mês de hoje (a base da média dos gastos). */
export function lastThreeMonths(today: string): string {
  return addMonths(`${today.slice(0, 7)}-01`, -1).slice(0, 7)
}

/**
 * "Reserva de emergência": o saldo das contas marcadas (padrão: poupança e investimento) e quantos meses de gastos
 * ele cobre, pela média das saídas dos últimos 3 meses inteiros.
 */
export function Reserve() {
  const id = useId()
  const today = useToday()
  const toast = useToast()
  const { data: accounts } = useAccounts()
  const plans = useGoals()
  const end = lastThreeMonths(today)
  const months = useQuery({ queryKey: ['planning', 'months', end, 3], queryFn: () => grao.planning.months(end, 3) })
  const active = useMemo(() => (accounts ?? []).filter((a) => !a.archived), [accounts])
  const marked = (a: (typeof active)[number]) => inReserve(a.type, plans.data?.find((p) => p.accountId === a.id)?.reserve)
  // Com caixinhas, a reserva é a de Investimentos: o que dá para usar hoje, já sem imposto e sem o que está bloqueado.
  const invest = useInvestOverview().data
  const real = invest && invest.positions.length > 0 ? invest.reserve : null
  const total = real ? real.accessibleCents : active.filter(marked).reduce((sum, a) => sum + a.balanceCents, 0)
  const coverage = real
    ? { averageCents: real.monthlyCents ?? 0, tenths: real.tenths }
    : months.data
      ? reserveCoverage(total, months.data.map((m) => m.expenseCents))
      : null
  const basis = real?.monthlySource === 'informado' ? 'o gasto essencial informado' : 'a média dos últimos 3 meses'

  async function toggle(accountId: number, value: boolean): Promise<void> {
    const result = await callApi(() => grao.goals.set(accountId, { reserve: value }))
    if (!result.ok) return void toast.show(result.error)
    await invalidateAll()
  }

  return (
    <Card className={own.card} aria-labelledby={`${id}-titulo`}>
      <div className={own.head}>
        <h2 id={`${id}-titulo`} className={own.title}>
          Reserva de emergência
        </h2>
        <span className={own.total}>{formatBRL(total)}</span>
      </div>
      <p className={own.intro} aria-live="polite">
        {!coverage
          ? months.isError
            ? 'Não foi possível carregar os gastos dos últimos meses.'
            : ' '
          : coverage.tenths === null
            ? 'Sem gastos nos últimos 3 meses para comparar.'
            : `Cobre ${formatTenths(coverage.tenths)} ${coverage.tenths === 10 ? 'mês' : 'meses'} de gastos (${basis} é ${formatBRL(coverage.averageCents)}). O ideal costuma ser de 3 a 6.`}
      </p>
      <ul className={own.list}>
        {active.map((a) => (
          <li key={a.id} className={own.row}>
            <div className={own.body}>
              <div className={styles.budgetLine}>
                <span className={styles.budgetName}>{a.name}</span>
                <span className={styles.budgetAmounts}>{formatBRL(a.balanceCents)}</span>
              </div>
              <p className={styles.budgetNote}>{ACCOUNT_TYPE_INFO[a.type].label}</p>
            </div>
            <Switch checked={marked(a)} onChange={(v) => void toggle(a.id, v)}>
              Na reserva
            </Switch>
          </li>
        ))}
      </ul>
    </Card>
  )
}
