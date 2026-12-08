import { TX_DATE_MAX, type ISODate } from '@shared/dates'
import styles from './DateInput.module.css'

interface DateInputProps {
  id: string
  value: ISODate
  onChange(value: ISODate): void
  min?: ISODate
  invalid?: boolean
  describedBy?: string
}

/** Campo de data do sistema (dd/mm/aaaa), sem atalhos: para datas que quase sempre estão no futuro. */
export function DateInput({ id, value, onChange, min, invalid, describedBy }: DateInputProps) {
  return (
    <div className={styles.dateBox} data-invalid={invalid || undefined}>
      <input
        id={id}
        type="date"
        className={styles.dateInput}
        value={value}
        min={min}
        max={TX_DATE_MAX}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}
