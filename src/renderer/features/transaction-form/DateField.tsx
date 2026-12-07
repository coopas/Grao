import { CalendarDays } from 'lucide-react'
import { todayLocal, type ISODate } from '@shared/dates'
import styles from './TransactionForm.module.css'

export function yesterdayLocal(now: Date = new Date()): ISODate {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  return todayLocal(d)
}

interface DateFieldProps {
  id: string
  value: ISODate
  onChange(value: ISODate): void
  invalid?: boolean
  describedBy?: string
}

/** Campo de data do sistema (dd/mm/aaaa em pt-BR) com atalhos "Hoje" e "Ontem". */
export function DateField({ id, value, onChange, invalid, describedBy }: DateFieldProps) {
  const today = todayLocal()
  const yesterday = yesterdayLocal()
  return (
    <div className={styles.dateRow}>
      <div className={styles.dateBox} data-invalid={invalid || undefined}>
        <CalendarDays size={17} strokeWidth={1.75} className={styles.dateIcon} aria-hidden />
        <input
          id={id}
          type="date"
          className={styles.dateInput}
          value={value}
          min="1900-01-01"
          max="2999-12-31"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      {[
        { label: 'Hoje', date: today },
        { label: 'Ontem', date: yesterday }
      ].map((chip) => (
        <button
          key={chip.label}
          type="button"
          className={styles.chip}
          aria-pressed={value === chip.date}
          onClick={() => onChange(chip.date)}
        >
          {chip.label}
        </button>
      ))}
    </div>
  )
}
