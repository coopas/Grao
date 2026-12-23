import { useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { MonthContribution, MonthSummary } from '@shared/invest'
import { shortDate } from '@core/invest'
import { go } from '../../nav'
import { useInvestOverview, useMyMonth } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { ContributeDrawer, type ContributePreset } from '../invest/ContributeDrawer'
import { HideToggle, Money } from '../invest/Money'
import { OccurrenceDrawer } from '../invest/PlanDrawer'
import { openQuickEntry } from '../transaction-form/QuickEntry'
import { blockState, HomeBlock } from './HomeBlock'
import styles from '../invest/Invest.module.css'

/** Uma linha grande: o nome, o valor e, ao tocar, o que entrou na conta. */
function Line({ label, value, strong, children }: { label: string; value: ReactNode; strong?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <li className={styles.monthLine} data-strong={strong || undefined}>
      <button type="button" className={styles.monthButton} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span>{label}</span>
        <span className={styles.monthValue}>{value}</span>
        <ChevronDown size={16} strokeWidth={1.75} data-open={open || undefined} aria-hidden />
      </button>
      {open && (
        <div id={id} className={styles.monthOpen}>
          {children}
        </div>
      )}
    </li>
  )
}

/** Uma parcela da conta do livre. */
const Part = ({ label, cents }: { label: string; cents: number }) => (
  <div>
    <dt>{label}</dt>
    <dd>
      <Money cents={cents} />
    </dd>
  </div>
)

function Bills({ m, today }: { m: MonthSummary; today: string }) {
  if (m.bills.length === 0) return <p className={styles.note}>Nenhuma conta neste mês.</p>
  return (
    <>
      <ul className={styles.plainList}>
        {m.bills.map((b, i) => (
          <li key={i} data-care={b.overdue || undefined}>
            <span>{`${shortDate(b.date, today)} · ${b.description}`}</span>
            <span>
              {`${b.paid ? 'pago' : b.overdue ? 'vencida' : 'a pagar'} · `}
              <Money cents={b.amountCents} />
            </span>
          </li>
        ))}
      </ul>
      {m.nextMonthBillsCents > 0 && (
        <p className={styles.hint}>
          Já marcado para o mês que vem, fora desta conta: <Money cents={m.nextMonthBillsCents} />.
        </p>
      )}
    </>
  )
}

/** "Meu mês": as contas, o aporte e o livre para gastar, com o que entrou em cada número. */
export function MyMonth() {
  const today = useToday()
  const query = useMyMonth()
  const overview = useInvestOverview()
  const [contribute, setContribute] = useState<ContributePreset | null>(null)
  const [review, setReview] = useState<MonthContribution | null>(null)
  const m = query.data

  function register(c: MonthContribution): void {
    const box = overview.data?.positions.some((p) => p.accountId === c.accountId)
    if (box) return setContribute({ accountId: c.accountId, amountCents: c.remainingCents || undefined, sourceAccountId: c.sourceAccountId })
    // Uma conta guardada que não é caixinha: o aporte é uma transferência comum.
    openQuickEntry({
      kind: 'transferencia',
      destAccountId: c.accountId,
      amountCents: c.remainingCents || undefined,
      description: `Guardar em ${c.name}`,
      ...(c.sourceAccountId === null ? {} : { accountId: c.sourceAccountId })
    })
  }

  const open = m?.contributions.filter((c) => c.remainingCents > 0) ?? []
  // Do plano, só o que foi para as caixinhas planejadas (até a meta de cada uma); o resto guardado é dito à parte.
  const onPlan = m?.contributions.reduce((n, c) => n + Math.min(c.confirmedCents, c.targetCents), 0) ?? 0
  const extra = (m?.confirmedContributionCents ?? 0) - onPlan
  const short = !!m && m.freeTodayCents < 0
  const reviewable = open[0]
  return (
    <HomeBlock title="Meu mês" state={blockState(query)} action={<span className={styles.toEnd}><HideToggle /></span>}>
      {m && (
        <div className={styles.month}>
          <ul className={styles.monthLines}>
            <Line label="Contas do mês" value={<Money cents={m.billsTotalCents} />}>
              <Bills m={m} today={today} />
            </Line>
            <Line label="Para a caixinha" value={<Money cents={m.plannedContributionCents} />}>
              {m.contributions.length === 0 ? (
                <p className={styles.note}>Nenhum aporte planejado para este mês.</p>
              ) : (
                <ul className={styles.plainList}>
                  {m.contributions.map((c) => (
                    <li key={c.accountId}>
                      <span>
                        {c.name}
                        <span className={styles.quiet}>
                          {' · '}
                          <Money cents={c.confirmedCents} /> de <Money cents={c.targetCents} />
                          {c.remainingCents > 0 && ` · até ${shortDate(c.date, today)}`}
                        </span>
                      </span>
                      <Button variant="ghost" aria-label={`Rever o aporte de ${c.name}`} onClick={() => setReview(c)}>
                        Rever
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <Button variant="ghost" onClick={() => go('investimentos')}>
                Ver investimentos
              </Button>
            </Line>
            <Line label={short ? 'Faltam' : 'Livre para gastar'} strong value={<Money cents={Math.abs(m.freeTodayCents)} />}>
              <dl className={styles.facts}>
                <Part label="Nas contas do dia a dia" cents={m.cashSettledCents} />
                <Part label={`Contas a pagar até ${shortDate(m.until, today)}`} cents={-m.billsPendingCents} />
                <Part label="Aportes que ainda faltam" cents={-m.remainingContributionCents} />
                {m.marginCents > 0 && <Part label="Margem protegida" cents={-m.marginCents} />}
                <div data-total>
                  <dt>{short ? 'Faltam hoje' : 'Livre hoje'}</dt>
                  <dd>
                    <Money cents={m.freeTodayCents} />
                  </dd>
                </div>
                {m.expectedIncomeCents > 0 && (
                  <>
                    <Part label="Se chegar o que está previsto para receber" cents={m.expectedIncomeCents} />
                    <Part label="Previsão no fim do mês" cents={m.monthEndCents} />
                  </>
                )}
                {m.inTransitCents > 0 && <Part label="Resgates a caminho (fora da conta)" cents={m.inTransitCents} />}
              </dl>
              {m.cash.length > 1 && (
                <p className={styles.hint}>
                  {'Contas do dia a dia: '}
                  {m.cash.map((c, i) => (
                    <span key={c.accountId}>
                      {i > 0 && ' · '}
                      {c.name} <Money cents={c.balanceCents} />
                    </span>
                  ))}
                </p>
              )}
              <p className={styles.hint}>Não entram: salário que ainda não caiu, limite do cartão e dinheiro guardado.</p>
            </Line>
          </ul>
          <p className={styles.note}>
            {m.status === 'sem-plano' && 'Planeje um aporte para reservar o dinheiro antes de gastar.'}
            {m.status === 'pendente' && (
              <>
                Ainda faltam <Money cents={m.remainingContributionCents} /> para a meta deste mês.
              </>
            )}
            {m.status === 'parcial' && (
              <>
                <Money cents={onPlan} /> de <Money cents={m.plannedContributionCents} /> guardados · faltam <Money cents={m.remainingContributionCents} />.
              </>
            )}
            {m.status === 'feito' && (
              <>
                Aporte do mês feito: <Money cents={onPlan} />.
              </>
            )}
            {extra > 0 && (
              <>
                {' Fora do plano, você guardou mais '}
                <Money cents={extra} />.
              </>
            )}{' '}
            <span className={styles.quiet}>{`Vale até ${shortDate(m.until, today)}.`}</span>
          </p>
          <div className={styles.inlineActions}>
            {reviewable ? (
              <>
                <Button variant={short ? 'secondary' : 'primary'} onClick={() => register(reviewable)}>
                  Registrar aporte
                </Button>
                {short && (
                  <Button variant="primary" onClick={() => setReview(reviewable)}>
                    Rever aporte
                  </Button>
                )}
              </>
            ) : (
              m.status === 'sem-plano' && <Button onClick={() => go('investimentos')}>Planejar aportes</Button>
            )}
          </div>
        </div>
      )}
      <ContributeDrawer preset={contribute} onClose={() => setContribute(null)} />
      <OccurrenceDrawer occurrence={review} onClose={() => setReview(null)} />
    </HomeBlock>
  )
}

