import type { KeyboardEvent, ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'
import { splitInstallments } from '@core/installments'
import { addMonths, isTxDate, localDate, type ISODate } from '@shared/dates'
import { INSTALLMENTS_MAX } from '@shared/limits'
import { formatBRL } from '@shared/money'
import styles from './TransactionForm.module.css'

/** Texto do campo → número de parcelas; `NaN` para o que não é 1 a 24. */
export function installmentCount(text: string): number {
  const n = /^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN
  return n >= 1 && n <= INSTALLMENTS_MAX ? n : Number.NaN
}

const MONTH_YEAR = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })

/**
 * "3× · 1ª de R$ 33,35, depois R$ 33,33 · última em fevereiro de 2027" pela mesma divisão da api
 * (`splitInstallments`: os centavos que sobram vão na primeira); parcelas iguais, "4× de R$ 25,00 · …".
 */
export function installmentsPreview(totalCents: number | null, count: number, date: ISODate): string | null {
  if (!(count > 1)) return null
  const last = isTxDate(date) ? ` · última em ${MONTH_YEAR.format(localDate(addMonths(date, count - 1)))}` : ''
  if (totalCents === null) return `${count} parcelas${last}`
  const parts = splitInstallments(totalCents, count)
  if (!parts) return `O valor não dá ${count} parcelas de pelo menos R$ 0,01`
  const split =
    parts[0] === parts[1] ? `${count}× de ${formatBRL(parts[1])}` : `${count}× · 1ª de ${formatBRL(parts[0])}, depois ${formatBRL(parts[1])}`
  return split + last
}

interface InstallmentsFieldProps {
  id: string
  value: string
  onChange(text: string): void
  totalCents: number | null
  date: ISODate
  invalid: boolean
  errorId?: string
  children?: ReactNode
}

/** "Parcelas" de 1 a 24 (só em compra nova no cartão), com a divisão à vista. */
export function InstallmentsField({ id, value, onChange, totalCents, date, invalid, errorId, children }: InstallmentsFieldProps) {
  const n = installmentCount(value)
  const preview = installmentsPreview(totalCents, n, date)
  const step = (delta: number) => {
    const current = Number.isNaN(n) ? 1 : n
    onChange(String(Math.min(INSTALLMENTS_MAX, Math.max(1, current + delta))))
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      step(event.key === 'ArrowUp' ? 1 : -1)
    }
  }
  return (
    <div className={styles.field} data-field>
      <div className={styles.installments}>
        <label className={styles.label} htmlFor={id}>
          Parcelas
        </label>
        <div className={styles.stepper} data-invalid={invalid || undefined}>
          <button type="button" tabIndex={-1} className={styles.stepButton} aria-label="Menos uma parcela" onClick={() => step(-1)}>
            <Minus size={15} strokeWidth={1.75} aria-hidden />
          </button>
          <input
            id={id}
            className={styles.countInput}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            value={value}
            aria-invalid={invalid || undefined}
            aria-describedby={[errorId, preview ? `${id}-previa` : undefined].filter(Boolean).join(' ') || undefined}
            onKeyDown={onKeyDown}
            onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
          />
          <button type="button" tabIndex={-1} className={styles.stepButton} aria-label="Mais uma parcela" onClick={() => step(1)}>
            <Plus size={15} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
        {!preview && <span className={styles.hint}>à vista</span>}
      </div>
      {preview && (
        <p id={`${id}-previa`} className={styles.preview} aria-live="polite">
          {preview}
        </p>
      )}
      {children}
    </div>
  )
}
