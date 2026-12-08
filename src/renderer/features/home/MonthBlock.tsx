import type { Dashboard } from '@shared/api'
import { formatBRL } from '@shared/money'
import { monthOf } from '../calendar/grid'
import { monthWords } from '../calendar/useMonthSummary'
import { beforeMonthNote } from '../../monthNote'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { useFixedMonth } from '../recurrence-form/fixedMonth'
import { HomeBlock, type BlockState } from './HomeBlock'
import styles from './Home.module.css'

interface Props {
  data: Dashboard | undefined
  state: BlockState
  /** "dezembro", "6 a 12 de dez", "hoje": o período de Entradas e Saídas. */
  hint: string
  className?: string
}

/**
 * Como vai o mês: Entradas e Saídas do período escolhido e, até o fim do mês de hoje, o que falta pagar e
 * receber (com a parte de antes do mês, a mesma frase do Calendário) e o que as contas fixas cobram nele. Os
 * números são os da API e do resumo das contas fixas; nada é somado aqui.
 */
export function MonthBlock({ data, state, hint, className }: Props) {
  const today = useToday()
  const words = monthWords(monthOf(today), today)
  const fixed = useFixedMonth()
  return (
    <HomeBlock title="Entradas e saídas" hint={hint} className={className} state={state}>
      {data && (
        <>
          <div className={styles.flows}>
            <div className={styles.flow}>
              <span className={styles.flowLabel}>Entradas</span>
              <span className={styles.flowFigure} data-tone={data.incomeCents > 0 ? 'positive' : undefined}>
                {formatBRL(data.incomeCents)}
              </span>
            </div>
            <div className={styles.flow}>
              <span className={styles.flowLabel}>Saídas</span>
              <span className={styles.flowFigure}>{formatBRL(data.expenseCents)}</span>
            </div>
          </div>
          <section className={styles.rest} aria-label={`Até o fim de ${words}`}>
            <h3 className={styles.restTitle}>Até o fim de {words}</h3>
            <dl className={styles.facts}>
              <Fact label="A pagar" cents={data.monthToPayCents} note={beforeMonthNote(data.overdueBeforeMonthCents, words, 'pagar')} />
              <Fact label="A receber" cents={data.monthToReceiveCents} note={beforeMonthNote(data.receiveOverdueBeforeMonthCents, words, 'receber')} />
              <div className={styles.fact}>
                <dt>Contas fixas</dt>
                <dd>
                  {fixed.failed ? (
                    <Button variant="ghost" className={styles.inlineRetry} onClick={fixed.retry}>
                      Tentar de novo
                    </Button>
                  ) : fixed.cents === null ? (
                    <span className={styles.factPending} aria-hidden>
                      —
                    </span>
                  ) : (
                    <span className={styles.factValue}>{formatBRL(fixed.cents)}</span>
                  )}
                </dd>
              </div>
            </dl>
          </section>
        </>
      )}
    </HomeBlock>
  )
}

function Fact({ label, cents, note }: { label: string; cents: number; note: string | null }) {
  return (
    <div className={styles.fact}>
      <dt>{label}</dt>
      <dd>
        <span className={styles.factValue}>{formatBRL(cents)}</span>
        {note && <small className={styles.factNote}>{note}</small>}
      </dd>
    </div>
  )
}
