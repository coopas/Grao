import type { ReactNode } from 'react'
import type { ISODate } from '@shared/dates'
import { DateInput } from '../../ui/DateInput'
import { Segmented } from '../../ui/Segmented'
import { TERM_TIMES_MAX } from './term'
import styles from './RecurrenceForm.module.css'

/** Até quando a conta fixa cobra: sem data para acabar (o padrão), um número de vezes ou até uma data. */
export type TermKind = 'sem' | 'vezes' | 'data'

const TERMS = [
  { value: 'sem', label: 'Sem fim' },
  { value: 'vezes', label: 'Número de vezes' },
  { value: 'data', label: 'Até uma data' }
]

interface Props {
  id: string
  kind: TermKind
  onKind(kind: TermKind): void
  times: string
  onTimes(text: string): void
  until: ISODate | ''
  onUntil(date: ISODate): void
  /** A primeira data que o campo de data oferece. */
  min: ISODate | undefined
  /** O erro do campo (já com o elemento), ou null. */
  error: ReactNode
  invalid: boolean
  /** A prévia: "3 cobranças: 10 de janeiro, 10 de fevereiro e 10 de março. R$ 1.500,00 no total." */
  preview: string | null
  /** Na edição, de onde se conta: "Contando desde a 1ª cobrança, em 10 de novembro." */
  note?: string | null
}

/**
 * "Até quando": um empréstimo de 3 parcelas fica 3 meses e para sozinho. O número de vezes vira a data da última
 * cobrança (quem chama conta pela agenda); a prévia diz as datas e o total antes de salvar.
 */
export function TermField({ id, kind, onKind, times, onTimes, until, onUntil, min, error, invalid, preview, note = null }: Props) {
  const ids = { times: `${id}-vezes`, until: `${id}-ate`, note: `${id}-prazo-nota` }
  return (
    <div className={styles.field}>
      <span className={styles.label}>Até quando</span>
      <div className={styles.kind}>
        <Segmented options={TERMS} value={kind} onChange={(v) => onKind(v as TermKind)} label="Até quando" />
      </div>
      {kind === 'sem' ? (
        <p className={styles.hint}>Cobra até você encerrar.</p>
      ) : (
        // O campo e a frase juntos: um erro leva o foco ao campo (`data-field`).
        <div className={styles.field} data-field>
          {kind === 'vezes' ? (
            <div className={styles.every}>
              <label className={styles.everyLabel} htmlFor={ids.times}>
                Quantas vezes
              </label>
              <input
                id={ids.times}
                className={`${styles.text} ${styles.everyInput}`}
                type="text"
                inputMode="numeric"
                maxLength={String(TERM_TIMES_MAX).length}
                value={times}
                aria-invalid={invalid ? true : undefined}
                aria-describedby={ids.note}
                onChange={(event) => onTimes(event.target.value.replace(/\D/g, ''))}
              />
            </div>
          ) : (
            <>
              <label className={styles.label} htmlFor={ids.until}>
                Última cobrança até
              </label>
              <DateInput id={ids.until} value={until} min={min} invalid={invalid} describedBy={ids.note} onChange={onUntil} />
            </>
          )}
          {kind === 'vezes' && note && <p className={styles.hint}>{note}</p>}
          <div id={ids.note} aria-live="polite">
            {error ?? (preview && <p className={styles.hint}>{preview}</p>)}
          </div>
        </div>
      )}
    </div>
  )
}
