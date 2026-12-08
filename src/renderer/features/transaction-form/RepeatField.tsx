import type { ISODate } from '@shared/dates'
import styles from './TransactionForm.module.css'

interface RepeatFieldProps {
  on: boolean
  onToggle(on: boolean): void
  /** No cartão a recorrência é sempre automática (entra sozinha na fatura). */
  onCard: boolean
  auto: boolean
  onAuto(auto: boolean): void
  date: ISODate
}

function Switch({ checked, onChange, children }: { checked: boolean; onChange(v: boolean): void; children: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className={styles.switch} onClick={() => onChange(!checked)}>
      <span className={styles.track} aria-hidden>
        <span className={styles.thumb} />
      </span>
      {children}
    </button>
  )
}

/** Dia do mês em que a repetição cai, dito com o cuidado dos meses curtos. */
function dayText(date: ISODate): string {
  const day = Number(date.slice(8, 10))
  return day >= 29 ? `no dia ${day} (ou no último dia, nos meses mais curtos)` : `no dia ${day}`
}

/**
 * A linha que diz como cada cobrança mensal entra: no cartão, sozinha na fatura; na conta, paga (automática)
 * ou pendente para confirmar. A mesma frase no "Repetir todo mês" e no formulário de conta fixa.
 */
export function repeatText(onCard: boolean, auto: boolean, date: ISODate): string {
  const day = dayText(date)
  return onCard
    ? `Daqui em diante, entra sozinha na fatura todo mês, ${day}.`
    : auto
      ? `Daqui em diante, lança como paga ${day}, sem pedir confirmação.`
      : `Daqui em diante, lança como pendente ${day} para você confirmar.`
}

/**
 * "Repetir todo mês": depois de salvar, a recorrência nasce deste lançamento (`recurrences.fromTransaction`).
 * Uma linha diz o que acontece no mês que vem.
 */
export function RepeatField({ on, onToggle, onCard, auto, onAuto, date }: RepeatFieldProps) {
  const next = repeatText(onCard, auto, date)
  return (
    <div className={styles.field}>
      <div className={styles.repeat}>
        <Switch checked={on} onChange={onToggle}>
          Repetir todo mês
        </Switch>
        {on && !onCard && (
          <Switch checked={auto} onChange={onAuto}>
            Lançar automaticamente
          </Switch>
        )}
      </div>
      {on && <p className={styles.hint}>{next}</p>}
    </div>
  )
}
