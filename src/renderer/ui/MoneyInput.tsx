import { useEffect, useId, useRef, useState } from 'react'
import { formatBRL, parseBRL } from '@shared/money'
import styles from './MoneyInput.module.css'

/** `12.345,67` sem o prefixo, para o campo. */
function toFieldText(cents: number | null): string {
  return cents === null ? '' : formatBRL(cents).replace(/^R\$\s/, '')
}

function parseField(text: string): number | null {
  return text.trim() === '' ? null : parseBRL(text)
}

interface MoneyInputProps {
  valueCents: number | null
  onChange(cents: number | null): void
  /** Com `id`, o rótulo vem de um `<label htmlFor>` externo; sem ele, usa `label`. */
  id?: string
  label?: string
  autoFocus?: boolean
}

export function MoneyInput({ valueCents, onChange, id, label = 'Valor', autoFocus }: MoneyInputProps) {
  const [text, setText] = useState(() => toFieldText(valueCents))
  const textRef = useRef(text)
  textRef.current = text
  const fallbackId = useId()
  const inputId = id ?? fallbackId

  // Valor trocado por fora (ex.: editar outro lançamento): o campo acompanha.
  useEffect(() => {
    if (parseField(textRef.current) !== valueCents) setText(toFieldText(valueCents))
  }, [valueCents])

  const invalid = text.trim() !== '' && parseField(text) === null

  return (
    <div className={styles.field} data-invalid={invalid || undefined}>
      <span className={styles.prefix} aria-hidden>
        R$
      </span>
      <input
        id={inputId}
        className={styles.input}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        placeholder="0,00"
        aria-label={id ? undefined : label}
        aria-invalid={invalid || undefined}
        autoFocus={autoFocus}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          onChange(parseField(event.target.value))
        }}
        onBlur={() => {
          const cents = parseField(text)
          if (cents !== null) setText(toFieldText(cents))
        }}
      />
    </div>
  )
}
