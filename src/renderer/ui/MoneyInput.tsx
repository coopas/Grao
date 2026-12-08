import { useEffect, useId, useRef, useState } from 'react'
import { formatBRL, parseBRL } from '@shared/money'
import styles from './MoneyInput.module.css'

/** `12.345,67` sem o prefixo, para o campo. */
function toFieldText(cents: number | null): string {
  return cents === null ? '' : formatBRL(cents).replace(/^R\$\s/, '')
}

/** Zero escrito por extenso ("0", "0,00", ",00", "R$ 0"): aceito só onde o campo permite. */
const ZERO = /^\s*(R\$)?\s*(0+([.,]0{1,2})?|[.,]0{1,2})\s*$/i

function parseField(text: string, allowZero = false): number | null {
  if (text.trim() === '') return null
  if (allowZero && ZERO.test(text)) return 0
  return parseBRL(text)
}

/** Estado do texto do campo: vazio, um valor aceito ou algo que não dá para ler como valor. */
export type MoneyState = 'vazio' | 'ok' | 'invalido'

function fieldState(text: string, cents: number | null): MoneyState {
  if (text.trim() === '') return 'vazio'
  return cents === null ? 'invalido' : 'ok'
}

interface MoneyInputProps {
  valueCents: number | null
  /** `null` tanto para vazio quanto para ilegível; `state` separa os dois. */
  onChange(cents: number | null, state: MoneyState): void
  /** Com `id`, o rótulo vem de um `<label htmlFor>` externo; sem ele, usa `label`. */
  id?: string
  label?: string
  autoFocus?: boolean
  /** Aceita R$ 0,00 (saldo inicial). Num lançamento, zero continua inválido. */
  allowZero?: boolean
}

export function MoneyInput({ valueCents, onChange, id, label = 'Valor', autoFocus, allowZero = false }: MoneyInputProps) {
  const [text, setText] = useState(() => toFieldText(valueCents))
  const textRef = useRef(text)
  textRef.current = text
  const fallbackId = useId()
  const inputId = id ?? fallbackId

  // Valor trocado por fora (ex.: editar outro lançamento): o campo acompanha.
  useEffect(() => {
    if (parseField(textRef.current, allowZero) !== valueCents) setText(toFieldText(valueCents))
  }, [valueCents, allowZero])

  const invalid = text.trim() !== '' && parseField(text, allowZero) === null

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
          const next = event.target.value
          const cents = parseField(next, allowZero)
          setText(next)
          onChange(cents, fieldState(next, cents))
        }}
        onBlur={() => {
          const cents = parseField(text, allowZero)
          if (cents !== null) setText(toFieldText(cents))
        }}
      />
    </div>
  )
}
