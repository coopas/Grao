import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CreditCard } from 'lucide-react'
import { localDate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { InstallmentPlan } from '@shared/types'
import { installmentTotals } from '@core/planning'
import { grao } from '../../api'
import { useCards, usePeople } from '../../queries'
import { Art } from '../../ui/Art'
import { Card } from '../../ui/Card'
import { cardArt } from '../card-form/cardArt'
import { ProgressBar } from '../planning/BudgetRows'
import styles from './InstallmentPlans.module.css'
import { useAvailableBanks } from '../banks/useBanks'

const MONTH_YEAR = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })
/** "julho de 2027" (o mês do vencimento da última parcela). */
export const endMonth = (p: Pick<InstallmentPlan, 'lastDueDate'>): string => MONTH_YEAR.format(localDate(p.lastDueDate))

/** A frase de quanto se libera quando a primeira a terminar terminar. */
export function releaseText(plans: InstallmentPlan[]): string | null {
  const next = plans[0]
  if (!next) return null
  // Todas as que terminam no mesmo mês da primeira liberam juntas.
  const same = plans.filter((p) => p.lastDueDate.slice(0, 7) === next.lastDueDate.slice(0, 7))
  const cents = same.reduce((sum, p) => sum + p.installmentCents, 0)
  const what = same.length === 1 ? `“${next.description || 'a compra'}” terminar` : `${same.length} parcelamentos terminarem`
  return `Quando ${what} (${endMonth(next)}), você libera ${formatBRL(cents)} por mês.`
}

/**
 * "Parcelamentos em andamento" (tela Cartões): cada compra parcelada que ainda tem parcela pela frente — a parcela de
 * hoje, o valor, o que falta e o mês da última —, o total ainda a pagar e quanto se libera quando a próxima terminar.
 */
export function InstallmentPlans({ cardId }: { cardId?: number }) {
  const banks = useAvailableBanks()
  const query = useQuery({ queryKey: ['cards', 'installments'], queryFn: () => grao.cards.installments() })
  const { data: cards } = useCards()
  const { data: people } = usePeople()
  const plans = useMemo(() => (query.data ?? []).filter((p) => cardId === undefined || p.cardId === cardId), [query.data, cardId])
  if (plans.length === 0) return null
  const totals = installmentTotals(plans)
  const release = releaseText(plans)
  const cardOf = (id: number) => cards?.find((c) => c.id === id)
  const personOf = (id?: number) => (id === undefined ? undefined : people?.find((p) => p.id === id)?.name)
  return (
    <Card className={styles.box} aria-labelledby="parcelamentos-titulo">
      <div className={styles.head}>
        <h2 id="parcelamentos-titulo" className={styles.title}>
          Parcelamentos em andamento
        </h2>
        <span className={styles.total}>{`Falta pagar ${formatBRL(totals.remainingCents)}`}</span>
      </div>
      <p className={styles.sub}>{`As parcelas somam ${formatBRL(totals.monthlyCents)} por mês. ${release ?? ''}`}</p>
      <ul className={styles.list}>
        {plans.map((p) => {
          const card = cardOf(p.cardId)
          const person = personOf(p.personId)
          return (
            <li key={p.group} className={styles.row}>
              <Art name={cardArt(card?.artKey ?? null, banks)} size={28} fallbackIcon={CreditCard} label="" />
              <div className={styles.body}>
                <div className={styles.line}>
                  <span className={styles.name}>{p.description || 'Compra parcelada'}</span>
                  <span className={styles.amount}>{`${formatBRL(p.installmentCents)} por mês`}</span>
                </div>
                <ProgressBar percent={Math.floor((p.current * 100) / p.count)} label={`${p.description || 'Compra'}: parcela ${p.current} de ${p.count}`} />
                <p className={styles.note}>
                  {[
                    p.current === 0 ? `começa a cobrar; ${p.count} parcelas` : `parcela ${p.current} de ${p.count}`,
                    `falta ${formatBRL(p.remainingCents)}`,
                    `última em ${endMonth(p)}`,
                    cardId === undefined ? card?.name : undefined,
                    person ? `de ${person}` : undefined
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
