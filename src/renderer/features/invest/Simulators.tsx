import { useId, useState } from 'react'
import type { ISODate } from '@shared/dates'
import type { Arrival, GoalInput, Position, PurchaseInput } from '@shared/invest'
import { formatBRL } from '@shared/money'
import { parseAnnual, shortDate } from '@core/invest'
import { formatPercentBp } from '@core/planning'
import { useGoalSimulation, usePurchaseSimulation } from '../../queries'
import { useToday } from '../../today'
import { DateInput } from '../../ui/DateInput'
import { MoneyInput } from '../../ui/MoneyInput'
import { Picker } from '../../ui/Picker'
import { Switch } from '../../ui/Switch'
import { Field, monthName, TextInput } from './form'
import { Money } from './Money'
import styles from './Invest.module.css'

function arrivalText(a: Arrival, today: ISODate, years: number): string {
  return a.date ? `em ${shortDate(a.date, today)}${a.months ? ` (${a.months} ${a.months === 1 ? 'aporte' : 'aportes'})` : ''}` : `não chega em ${years} anos`
}

/** Quanto falta por mês e quando a meta chega. */
export function GoalSimulator({ position }: { position: Position }) {
  const id = useId()
  const today = useToday()
  const [goal, setGoal] = useState<number | null>(position.goalCents)
  const [date, setDate] = useState<ISODate | ''>(position.goalDate ?? '')
  const [monthly, setMonthly] = useState<number | null>(null)
  const [rate, setRate] = useState('')
  const annual = rate.trim() === '' ? undefined : parseAnnual(rate)
  const input: GoalInput | null =
    goal === null || annual === null
      ? null
      : {
          accountId: position.accountId,
          goalCents: goal,
          ...(date === '' ? {} : { goalDate: date }),
          ...(monthly === null ? {} : { monthlyCents: monthly }),
          ...(annual === undefined ? {} : { annualPct: annual })
        }
  const sim = useGoalSimulation(input)
  const s = sim.data
  return (
    <div className={styles.form}>
      <div className={styles.fieldGrid}>
        <Field id={`${id}-meta`} label="Meta">
          <MoneyInput id={`${id}-meta`} valueCents={goal} onChange={setGoal} />
        </Field>
        <Field id={`${id}-data`} label="Até quando">
          <DateInput id={`${id}-data`} value={date} onChange={setDate} />
        </Field>
        <Field id={`${id}-mes`} label="Aporte por mês" hint="Em branco: o do plano.">
          <MoneyInput id={`${id}-mes`} valueCents={monthly} onChange={setMonthly} />
        </Field>
        <Field id={`${id}-taxa`} label="CDI ao ano" hint="Em branco: a última taxa." error={annual === null ? 'Por exemplo, 13,65' : undefined}>
          <TextInput id={`${id}-taxa`} value={rate} onChange={setRate} unit="%" inputMode="decimal" invalid={annual === null} />
        </Field>
      </div>
      {sim.isError && (
        <p className={styles.error} role="alert">
          {sim.error.message}
        </p>
      )}
      {s && (
        <div className={styles.result} aria-live="polite">
          {s.reached ? (
            <p className={styles.strong}>Meta atingida: não falta nada por mês.</p>
          ) : (
            <>
              <p className={styles.strong}>
                Faltam <Money cents={s.leftCents} />
                {s.perMonthCents !== null && s.contributionsLeft !== null && (
                  <>
                    {': '}
                    <Money cents={s.perMonthCents} /> por aporte, em {s.contributionsLeft} {s.contributionsLeft === 1 ? 'aporte' : 'aportes'}, sem contar rendimento.
                  </>
                )}
              </p>
              {s.pastDate && <p className={styles.warn}>{`A data da meta já passou.${s.suggestedDate ? ` Uma data possível: ${shortDate(s.suggestedDate, today)}.` : ''}`}</p>}
              {!s.pastDate && s.suggestedDate && <p className={styles.note}>{`No ritmo do plano, uma data possível é ${shortDate(s.suggestedDate, today)}.`}</p>}
              {s.overFreeCents !== null && s.overFreeCents > 0 && (
                <p className={styles.warn}>
                  Isso passa do livre de hoje em <Money cents={s.overFreeCents} />.
                </p>
              )}
              <dl className={styles.facts}>
                <div>
                  <dt>Só guardando, sem rendimento</dt>
                  <dd>{arrivalText(s.withoutYield, today, s.horizonMonths / 12)}</dd>
                </div>
                {s.withYield && (
                  <div>
                    <dt>{`Com o CDI em ${(s.annualPct ?? '').replace('.', ',')}% ao ano${s.cdiBp ? ` (${formatPercentBp(s.cdiBp)} dele)` : ''}`}</dt>
                    <dd>{arrivalText(s.withYield, today, s.horizonMonths / 12)}</dd>
                  </div>
                )}
              </dl>
            </>
          )}
          <p className={styles.hint}>
            {`Parte do ${s.savedBasis === 'liquido' ? 'líquido estimado' : 'principal'} de hoje.${s.withYield ? ' A taxa repetida é uma hipótese, não uma promessa; o imposto na data está descontado, com dias úteis pelo calendário bancário.' : ''}`}
          </p>
        </div>
      )}
    </div>
  )
}

/** O efeito de uma compra no livre de cada mês e, se a pessoa escolher, no aporte e no prazo da meta. */
export function PurchaseSimulator({ positions }: { positions: Position[] }) {
  const id = useId()
  const today = useToday()
  const [amount, setAmount] = useState<number | null>(null)
  const [installments, setInstallments] = useState(1)
  const [reduce, setReduce] = useState(false)
  const [box, setBox] = useState<number | null>(positions[0]?.accountId ?? null)
  const input: PurchaseInput | null =
    amount === null ? null : { amountCents: amount, installments, reduceContribution: reduce && box !== null, ...(box === null ? {} : { accountId: box }) }
  const sim = usePurchaseSimulation(input)
  const s = sim.data
  return (
    <div className={styles.form}>
      <div className={styles.fieldGrid}>
        <Field id={`${id}-valor`} label="Valor da compra">
          <MoneyInput id={`${id}-valor`} valueCents={amount} onChange={setAmount} />
        </Field>
        <Field id={`${id}-vezes`} label="Pagamento" group>
          <Picker<number>
            labelledBy={`${id}-vezes`}
            options={Array.from({ length: 24 }, (_, i) => ({ value: i + 1, label: i === 0 ? 'À vista' : `${i + 1} vezes` }))}
            value={installments}
            onChange={setInstallments}
            placeholder="À vista"
          />
        </Field>
      </div>
      {positions.length > 1 && (
        <Field id={`${id}-caixinha`} label="Caixinha" group>
          <Picker<number> labelledBy={`${id}-caixinha`} options={positions.map((p) => ({ value: p.accountId, label: p.name }))} value={box} onChange={setBox} placeholder="Escolha a caixinha" />
        </Field>
      )}
      {positions.length > 0 && (
        <Switch checked={reduce} onChange={setReduce}>
          Tirar a compra do aporte planejado
        </Switch>
      )}
      {sim.isError && (
        <p className={styles.error} role="alert">
          {sim.error.message}
        </p>
      )}
      {s && (
        <div className={styles.result} aria-live="polite">
          <p className={styles.strong}>
            {s.freeAfterCents < 0 ? 'Faltariam ' : 'O livre deste mês ficaria em '}
            <Money cents={Math.abs(s.freeAfterCents)} />
            <span className={styles.quiet}>
              {' '}
              (hoje <Money cents={s.freeBeforeCents} />)
            </span>
          </p>
          <ul className={styles.plainList}>
            {s.months.map((m) => (
              <li key={m.month}>
                <span>{monthName(m.month)}</span>
                <span>
                  livre <Money cents={-m.fromFreeCents} />
                  {m.fromContributionCents > 0 && (
                    <>
                      {' · aporte '}
                      <Money cents={-m.fromContributionCents} />
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {s.goalBefore && s.goalAfter && (
            <p className={styles.note}>
              {s.goalBefore === s.goalAfter
                ? `A meta continua para ${shortDate(s.goalBefore, today)}, sem contar rendimento.`
                : `A meta passaria de ${shortDate(s.goalBefore, today)} para ${shortDate(s.goalAfter, today)}, sem contar rendimento.`}
            </p>
          )}
          <p className={styles.hint}>Só uma simulação: nada é gravado.</p>
        </div>
      )}
    </div>
  )
}
