import { localDate, TX_DATE_MAX, TX_DATE_MIN, yesterdayLocal, type ISODate } from '@shared/dates'
import { useToday } from '../../today'
import styles from './TransactionForm.module.css'

interface DateFieldProps {
  id: string
  value: ISODate
  onChange(value: ISODate): void
  invalid?: boolean
  describedBy?: string
  /** Última data aceita (ex.: hoje, num pagamento); sem ela, o limite geral dos lançamentos. */
  max?: ISODate
}

/** Campo de data do sistema (dd/mm/aaaa em pt-BR, com o calendário dele) e atalhos "Hoje" e "Ontem". */
export function DateField({ id, value, onChange, invalid, describedBy, max = TX_DATE_MAX }: DateFieldProps) {
  const today = useToday()
  const yesterday = yesterdayLocal(localDate(today))
  return (
    <div className={styles.dateRow}>
      <div className={styles.dateBox} data-invalid={invalid || undefined}>
        <input
          id={id}
          type="date"
          className={styles.dateInput}
          value={value}
          min={TX_DATE_MIN}
          max={max}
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
