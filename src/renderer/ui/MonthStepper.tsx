import { ChevronLeft, ChevronRight } from 'lucide-react'
import { addMonths } from '@shared/dates'
import type { MonthKey } from '@shared/types'
import { monthLabel } from '../features/transaction-list/days'
import styles from './MonthStepper.module.css'

/** O mês `AAAA-MM` mais `n` meses. */
export const stepMonthKey = (month: MonthKey, n: number): MonthKey => addMonths(`${month}-01`, n).slice(0, 7)

/** "‹ Dezembro de 2026 ›": o mês de uma visão mensal (Pessoas, Planejar), como o do Calendário. */
export function MonthStepper({ month, onChange }: { month: MonthKey; onChange(month: MonthKey): void }) {
  return (
    <div className={styles.month} role="group" aria-label="Mês">
      <button type="button" className={styles.step} aria-label="Mês anterior" onClick={() => onChange(stepMonthKey(month, -1))}>
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
      </button>
      <span className={styles.name} aria-live="polite">
        {monthLabel(`${month}-01`)}
      </span>
      <button type="button" className={styles.step} aria-label="Próximo mês" onClick={() => onChange(stepMonthKey(month, 1))}>
        <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  )
}
