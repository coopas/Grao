import type { KeyboardEvent, ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'
import styles from './DayStepper.module.css'

/** Texto do campo de dia → número; qualquer coisa que não seja só algarismos vira NaN (o validador recusa). */
export const dayValue = (text: string): number => (/^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN)
export const validDay = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= 31

interface DayStepperProps {
  id: string
  label: string
  value: string
  invalid: boolean
  describedBy: string
  onChange(text: string): void
  children?: ReactNode
}

/** Dia de 1 a 31: digita, usa as setas do teclado ou os botões − e + (que dão a volta de 31 para 1). */
export function DayStepper({ id, label, value, invalid, describedBy, onChange, children }: DayStepperProps) {
  function step(delta: number): void {
    const n = dayValue(value)
    if (!validDay(n)) onChange(String(delta > 0 ? 1 : 31))
    else onChange(String(((n - 1 + delta + 31) % 31) + 1))
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      step(event.key === 'ArrowUp' ? 1 : -1)
    }
  }

  return (
    <div className={styles.dayField}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      <div className={styles.stepper} data-invalid={invalid || undefined}>
        <button type="button" tabIndex={-1} className={styles.stepButton} aria-label={`${label}: menos um`} onClick={() => step(-1)}>
          <Minus size={16} strokeWidth={1.75} aria-hidden />
        </button>
        <input
          id={id}
          className={styles.dayInput}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          placeholder="dia"
          value={value}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onKeyDown={onKeyDown}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
        />
        <button type="button" tabIndex={-1} className={styles.stepButton} aria-label={`${label}: mais um`} onClick={() => step(1)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {children}
    </div>
  )
}
