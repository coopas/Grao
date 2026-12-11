import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Dashboard } from '@shared/api'
import { formatBRL } from '@shared/money'
import { monthEndForecast } from '@core/planning'
import { go } from '../../nav'
import { usePeopleSummary } from '../../queries'
import { useToday } from '../../today'
import { monthWords } from '../agenda/monthWords'
import { HomeBlock, type BlockState } from './HomeBlock'
import styles from './Home.module.css'

/** "Sobram R$ X" ou "Faltam R$ X". */
const verdict = (cents: number) => (cents >= 0 ? `Sobram ${formatBRL(cents)}` : `Faltam ${formatBRL(-cents)}`)
/** Só a primeira letra em minúscula: "Sobram R$ 10" → "sobram R$ 10" (o "R$" fica como é). */
const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase('pt-BR') + text.slice(1)

/**
 * "Previsto para o fim do mês" no Início: o saldo de hoje das contas, mais o que entra, menos o que sai até o fim do
 * mês (os mesmos números de "a pagar" e "a receber"). Tocar abre a conta, parcela por parcela; o que as pessoas
 * devem até o fim do mês vem à parte (só se pagarem).
 */
export function ForecastBlock({ data, state, className }: { data: Dashboard | undefined; state: BlockState; className?: string }) {
  const today = useToday()
  const month = today.slice(0, 7)
  const people = usePeopleSummary(month)
  const [open, setOpen] = useState(false)
  // O que a pessoa deve menos o que dela já está em "a receber" (senão o mesmo dinheiro entraria duas vezes).
  const expected = new Map((data?.peopleExpected ?? []).map((e) => [e.personId, e.cents]))
  const f = data ? monthEndForecast(data, (people.data ?? []).map((p) => p.owedCents - (expected.get(p.personId) ?? 0))) : null
  return (
    <HomeBlock title="Previsto para o fim do mês" hint={monthWords(month, today)} state={state} className={className}>
      {f && (
        <div className={styles.forecast}>
          <button
            type="button"
            className={styles.forecastFigure}
            data-negative={f.resultCents < 0 || undefined}
            aria-expanded={open}
            aria-controls="previsto-conta"
            onClick={() => setOpen(!open)}
          >
            {verdict(f.resultCents)}
            <ChevronDown size={16} strokeWidth={1.75} aria-hidden data-open={open || undefined} />
          </button>
          {open && (
            <dl id="previsto-conta" className={styles.forecastSum}>
              <div>
                <dt>Saldo de hoje nas contas</dt>
                <dd>{formatBRL(f.accountsCents)}</dd>
              </div>
              <div>
                <dt>+ A receber até o fim do mês</dt>
                <dd>{formatBRL(f.toReceiveCents)}</dd>
              </div>
              <div>
                <dt>− A pagar até o fim do mês</dt>
                <dd>{formatBRL(f.toPayCents)}</dd>
              </div>
              <div className={styles.forecastTotal}>
                <dt>= {f.resultCents >= 0 ? 'Sobram' : 'Faltam'}</dt>
                <dd>{formatBRL(Math.abs(f.resultCents))}</dd>
              </div>
              {!!data?.savedCents && (
                <div>
                  <dt>Guardado à parte (não entra na conta)</dt>
                  <dd>{formatBRL(data.savedCents)}</dd>
                </div>
              )}
            </dl>
          )}
          {f.peopleCents > 0 && (
            <p className={styles.quietNote}>
              {`Se as pessoas pagarem o que devem (${formatBRL(f.peopleCents)}): ${lowerFirst(verdict(f.withPeopleCents))}. `}
              <button type="button" className={styles.inlineLink} onClick={() => go('pessoas')}>
                Ver Pessoas
              </button>
            </p>
          )}
        </div>
      )}
    </HomeBlock>
  )
}
