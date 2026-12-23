import { useEffect, useId, useState, type FormEvent } from 'react'
import { ArrowDownToLine, ArrowLeft, ArrowUpFromLine, CalendarClock, ClipboardCheck, Pencil } from 'lucide-react'
import type { Result } from '@shared/api'
import type { ISODate } from '@shared/dates'
import type { InvestEvent, Occurrence, Position } from '@shared/invest'
import { formatBRL } from '@shared/money'
import { shortDate } from '@core/invest'
import { formatPercentBp, parsePercentBp } from '@core/planning'
import { grao } from '../../api'
import { closeInvestment, type InvestAction } from '../../nav'
import { useInvestDetail } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { DateInput } from '../../ui/DateInput'
import { Modal } from '../../ui/Modal'
import { Switch } from '../../ui/Switch'
import { ScreenHeader } from '../../screens/ScreenHeader'
import { CheckDrawer } from './CheckDrawer'
import { ContributeDrawer, type ContributePreset } from './ContributeDrawer'
import { Field, monthName, TextInput, useSave } from './form'
import { GrowthChart } from './GrowthChart'
import { EditDrawer } from './LinkDrawer'
import { HideToggle, Money } from './Money'
import { OccurrenceDrawer, PlanDrawer } from './PlanDrawer'
import { GoalLine } from './PositionCard'
import { FinishDrawer, RedeemDrawer } from './RedeemDrawer'
import { GoalSimulator } from './Simulators'
import { eventText, liquidityText, needsCare, NET_REASON, OCCURRENCE, productText, shownCents, statusText, valueLabel } from './text'
import styles from './Invest.module.css'

const PAGE = 50

/** Um valor que o Grão pode não saber: diz que não sabe, nunca zero. */
const Maybe = ({ cents }: { cents: number | null }) => (cents === null ? <span className={styles.quiet}>sem estimativa</span> : <Money cents={cents} />)

function Facts({ position: p, today }: { position: Position; today: ISODate }) {
  const cdi = p.mode === 'cdi'
  return (
    <dl className={styles.facts}>
      <div>
        <dt>{cdi ? 'Aplicado (principal)' : 'Pelos lançamentos'}</dt>
        <dd>
          <Maybe cents={cdi ? p.principalCents : p.bookCents} />
        </dd>
      </div>
      {cdi && (
        <>
          <div>
            <dt>Bruto estimado</dt>
            <dd>
              <Money cents={p.grossCents} />
            </dd>
          </div>
          <div>
            <dt>IOF, se resgatasse hoje</dt>
            <dd>{p.iofCents === null ? <Maybe cents={null} /> : <Money cents={-p.iofCents} />}</dd>
          </div>
          <div>
            <dt>Imposto de renda, se resgatasse hoje</dt>
            <dd>{p.irCents === null ? <Maybe cents={null} /> : <Money cents={-p.irCents} />}</dd>
          </div>
        </>
      )}
      <div>
        <dt>Dá para resgatar agora</dt>
        <dd>
          <Maybe cents={p.availableCents} />
        </dd>
      </div>
      {p.blockedCents > 0 && (
        <div>
          <dt>Ainda bloqueado (bruto)</dt>
          <dd>
            <Money cents={p.blockedCents} />
          </dd>
        </div>
      )}
      {p.inTransitCents > 0 && (
        <div>
          <dt>{`A caminho${p.inTransitOn ? `, deve cair em ${shortDate(p.inTransitOn, today)}` : ''}`}</dt>
          <dd>
            <Money cents={p.inTransitCents} />
          </dd>
        </div>
      )}
      <div>
        <dt>{`${p.cutDate.slice(0, 7) === today.slice(0, 7) ? `Rendeu desde ${shortDate(p.cutDate, today)}` : 'Rendeu neste mês'}${cdi ? ' (bruto)' : ''}`}</dt>
        <dd>
          <Money cents={p.monthYieldCents} />
        </dd>
      </div>
      {cdi && p.versusCdiCents !== null && p.cdiBp !== 10_000 && (
        <div>
          <dt>Comparado a 100% do CDI, antes do imposto</dt>
          <dd>
            <Money cents={p.versusCdiCents} sign />
          </dd>
        </div>
      )}
    </dl>
  )
}

/** Mudar o percentual do CDI a partir de uma data. */
function RateModal({ position, onClose }: { position: Position | null; onClose(): void }) {
  const id = useId()
  const today = useToday()
  const { save, busy } = useSave()
  const [text, setText] = useState('')
  const [from, setFrom] = useState<ISODate>(today)
  const [existing, setExisting] = useState(true)
  const [error, setError] = useState('')
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const bp = parsePercentBp(text)
    if (!position) return
    if (bp === null || Number.isNaN(bp) || bp < 1 || bp > 50_000) return setError('De 0,01% a 500%')
    if (await save(() => grao.investments.changeRate({ accountId: position.accountId, from, cdiBp: bp, existing }), `Percentual novo a partir de ${shortDate(from, today)}`)) onClose()
  }
  return (
    <Modal open={position !== null} onClose={onClose} title="Mudar o percentual do CDI">
      <form className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
        <Field id={`${id}-pct`} label="Percentual novo" error={error || undefined}>
          <TextInput id={`${id}-pct`} value={text} onChange={setText} unit="% do CDI" inputMode="decimal" />
        </Field>
        <Field id={`${id}-de`} label="Vale a partir de" hint="Antes dessa data, vale o percentual antigo.">
          <DateInput id={`${id}-de`} value={from} onChange={setFrom} />
        </Field>
        <Switch checked={existing} onChange={setExisting}>
          Vale também para o que já está aplicado
        </Switch>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" disabled={busy}>
            Mudar
          </Button>
        </div>
      </form>
    </Modal>
  )
}

type Ask = { kind: 'reverter'; event: InvestEvent } | { kind: 'manual' | 'desvincular' | 'encerrar' }

/** As confirmações: o que muda, em palavras, antes de gravar. */
function AskModal({ ask, position: p, onClose }: { ask: Ask | null; position: Position; onClose(): void }) {
  const id = useId()
  const { save, busy } = useSave()
  const [reason, setReason] = useState('')
  const closed = p.state === 'encerrada'
  const text = {
    reverter: {
      title: 'Reverter o movimento?',
      body: 'Os lançamentos dele saem das contas e a caixinha volta ao que era antes. O movimento continua no histórico, marcado como revertido.',
      action: 'Reverter'
    },
    manual: {
      title: 'Voltar ao saldo manual?',
      body: 'O Grão para de calcular o rendimento. A caixinha fica com o valor estimado de hoje até você conferir com o banco. As aplicações e os movimentos ficam guardados.',
      action: 'Voltar ao manual'
    },
    desvincular: {
      title: 'Desvincular a conta?',
      body: 'Ela volta a ser uma conta comum, com os mesmos lançamentos e o saldo do livro. Só o contrato e as estimativas saem.',
      action: 'Desvincular'
    },
    encerrar: closed
      ? { title: 'Reabrir a caixinha?', body: 'Ela volta para a lista e aceita movimentos.', action: 'Reabrir' }
      : { title: 'Encerrar a caixinha?', body: 'Ela sai da lista. O histórico e os vínculos ficam. Só dá para encerrar sem dinheiro e sem resgate pendente.', action: 'Encerrar' }
  }[ask?.kind ?? 'encerrar']

  async function confirm(): Promise<void> {
    if (!ask) return
    const done = await save(
      (): Promise<Result<unknown>> => {
        switch (ask.kind) {
          case 'reverter':
            return grao.investments.revert(ask.event.id, reason.trim(), p.version)
          case 'manual':
            return grao.investments.toManual(p.accountId)
          case 'desvincular':
            return grao.investments.unlink(p.accountId)
          case 'encerrar':
            return grao.investments.setClosed(p.accountId, !closed)
        }
      },
      { reverter: 'Movimento revertido', manual: `${p.name} voltou ao saldo manual`, desvincular: `${p.name} voltou a ser uma conta comum`, encerrar: closed ? 'Caixinha reaberta' : 'Caixinha encerrada' }[ask.kind]
    )
    if (!done) return
    setReason('')
    onClose()
    if (ask.kind === 'desvincular' || (ask.kind === 'encerrar' && !closed)) closeInvestment()
  }

  return (
    <Modal open={ask !== null} onClose={onClose} title={text.title}>
      <div className={styles.form}>
        <p className={styles.note}>{text.body}</p>
        {ask?.kind === 'reverter' && (
          <Field id={`${id}-motivo`} label="Motivo (opcional)">
            <TextInput id={`${id}-motivo`} wide value={reason} onChange={setReason} maxLength={200} />
          </Field>
        )}
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
            {text.action}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

/** O detalhe de uma caixinha: valores, ações, plano, aplicações, movimentos, conferências e o contrato. */
export function PositionDetail({ accountId, action }: { accountId: number; action?: InvestAction }) {
  const today = useToday()
  const [page, setPage] = useState(0)
  const detail = useInvestDetail(accountId, page)
  const p = detail.data?.position
  const [contribute, setContribute] = useState<ContributePreset | null>(null)
  const [redeem, setRedeem] = useState<Position | null>(null)
  const [checking, setChecking] = useState<Position | null>(null)
  const [planning, setPlanning] = useState(false)
  const [editing, setEditing] = useState(false)
  const [rate, setRate] = useState<Position | null>(null)
  const [finish, setFinish] = useState<InvestEvent | null>(null)
  const [occurrence, setOccurrence] = useState<Occurrence | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [wholePlan, setWholePlan] = useState(false)
  const [pending, setPending] = useState(action)

  // Aberta com uma ação ("Retirar" em Metas, por exemplo): vale uma vez, quando a caixinha chega.
  useEffect(() => {
    if (!p || !pending) return
    setPending(undefined)
    if (pending === 'aporte') setContribute({ accountId })
    if (pending === 'resgate') setRedeem(p)
    if (pending === 'conferir') setChecking(p)
    if (pending === 'plano') setPlanning(true)
  }, [p, pending, accountId])

  const back = (
    <Button variant="ghost" icon={ArrowLeft} onClick={closeInvestment}>
      Investimentos
    </Button>
  )
  if (!p || !detail.data) {
    return (
      <>
        <ScreenHeader title="Caixinha" actions={back} launch="none" />
        {detail.isError && (
          <p className={styles.note} role="alert">
            {detail.error.message}
          </p>
        )}
      </>
    )
  }
  const d = detail.data
  const closed = p.state === 'encerrada'
  const allMonths = d.schedule.filter((o) => o.targetCents > 0 || o.confirmedCents > 0)
  const months = wholePlan ? allMonths : allMonths.slice(0, 3)

  return (
    <>
      <ScreenHeader
        title={p.name}
        subtitle={[p.institution, productText(p), closed ? 'Encerrada' : ''].filter(Boolean).join(' · ')}
        actions={
          <>
            {back}
            <HideToggle />
          </>
        }
        launch="none"
      />
      <div className={styles.columns}>
        <Card className={styles.panel}>
          <div>
            <p className={styles.big}>
              <Money cents={shownCents(p)} />
            </p>
            <p className={styles.quiet}>{valueLabel(p)}</p>
          </div>
          {p.netReason && p.mode === 'cdi' && <p className={styles.warn}>{`${NET_REASON[p.netReason]}.`}</p>}
          <GoalLine position={p} />
          <Facts position={p} today={today} />
          <p className={styles.quiet}>{liquidityText(p, today)}</p>
          <p className={styles.status} data-care={needsCare(p) || undefined}>
            {p.toReconcile ? 'Há um resgate a conciliar' : statusText(p, today)}
          </p>
          {!closed && (
            <div className={styles.buttons}>
              <Button variant="primary" icon={ArrowDownToLine} onClick={() => setContribute({ accountId })}>
                Registrar aporte
              </Button>
              <Button icon={ArrowUpFromLine} onClick={() => setRedeem(p)}>
                Simular resgate
              </Button>
              <Button icon={ClipboardCheck} onClick={() => setChecking(p)}>
                Conferir com o banco
              </Button>
            </div>
          )}
          <GrowthChart accountId={accountId} />
        </Card>

        <Card className={styles.panel}>
          <div className={styles.head}>
            <h2 className={styles.title}>Plano de aportes</h2>
            <Button variant="ghost" icon={CalendarClock} onClick={() => setPlanning(true)}>
              {d.plan ? 'Mudar plano' : 'Planejar aportes'}
            </Button>
          </div>
          {months.length === 0 ? (
            <p className={styles.note}>Sem aportes planejados. Com um plano, o “Meu mês” reserva o valor antes de mostrar o livre para gastar.</p>
          ) : (
            <ul className={styles.rows}>
              {months.map((o) => (
                <li key={o.month}>
                  <button type="button" className={styles.row} onClick={() => setOccurrence(o)} aria-label={`Rever o aporte de ${monthName(o.month)}`}>
                    <span className={styles.rowMain}>
                      <span>{monthName(o.month)}</span>
                      <span className={styles.quiet}>{`${OCCURRENCE[o.state]} · ${shortDate(o.date, today)}`}</span>
                    </span>
                    <span className={styles.rowEnd}>
                      <Money cents={o.targetCents} />
                      {o.confirmedCents > 0 && o.remainingCents > 0 && (
                        <span className={styles.quiet}>
                          faltam <Money cents={o.remainingCents} />
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {allMonths.length > 3 && (
            <Button variant="ghost" aria-expanded={wholePlan} onClick={() => setWholePlan(!wholePlan)}>
              {wholePlan ? 'Ver só os próximos' : `Ver os ${allMonths.length} meses`}
            </Button>
          )}
          <h2 className={styles.title}>Simular a meta</h2>
          <GoalSimulator key={`${p.goalCents}-${p.goalDate}`} position={p} />
        </Card>

        {d.unlinked.length > 0 && !closed && (
          <Card className={styles.panel}>
            <h2 className={styles.title}>Transferências sem aporte</h2>
            <p className={styles.note}>Entraram na conta por Lançamentos e ainda não contam como aplicação.</p>
            <ul className={styles.rows}>
              {d.unlinked.map((t) => (
                <li key={t.id} className={styles.row}>
                  <span className={styles.rowMain}>
                    <span>{t.description || 'Transferência'}</span>
                    <span className={styles.quiet}>{shortDate(t.date, today)}</span>
                  </span>
                  <span className={styles.rowEnd}>
                    <Money cents={t.amountCents} />
                    <Button variant="ghost" onClick={() => setContribute({ accountId, transaction: t })}>
                      Registrar como aporte
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {p.lots.length > 0 && (
          <Card className={styles.panel}>
            <h2 className={styles.title}>Aplicações</h2>
            <ul className={styles.rows}>
              {p.lots.map((l) => (
                <li key={l.id} className={styles.row}>
                  <span className={styles.rowMain}>
                    <span>{l.acquiredOn ? `Aplicado em ${shortDate(l.acquiredOn, today)}` : 'Sem data de aplicação'}</span>
                    <span className={styles.quiet}>
                      {`${formatPercentBp(l.cdiBp)} do CDI`}
                      {l.ageDays !== null && (l.ageDays === 0 ? ' · hoje' : ` · ${l.ageDays} ${l.ageDays === 1 ? 'dia' : 'dias'}`)}
                      {l.matured ? ' · vencida' : l.maturity ? ` · vence em ${shortDate(l.maturity, today)}` : ''}
                      {!l.available && l.graceUntil && l.graceUntil > today && ` · carência até ${shortDate(l.graceUntil, today)}`}
                    </span>
                  </span>
                  <span className={styles.rowEnd}>
                    <Money cents={l.netCents ?? l.grossCents} />
                    <span className={styles.quiet}>
                      {l.netCents === null ? 'bruto' : 'líquido'}
                      {l.costCents !== null && (
                        <>
                          {' · aplicado '}
                          <Money cents={l.costCents} />
                        </>
                      )}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card className={styles.panel}>
          <h2 className={styles.title}>Movimentos</h2>
          {d.events.length === 0 && <p className={styles.note}>Nenhum movimento registrado por aqui ainda.</p>}
          <ul className={styles.rows}>
            {d.events.map((e) => {
              const t = eventText(e, today)
              return (
                <li key={e.id} className={styles.row} data-off={e.state === 'revertido' || undefined}>
                  <span className={styles.rowMain}>
                    <span>{`${t.title} · ${shortDate(e.requestedOn, today)}`}</span>
                    {t.note && <span className={styles.quiet}>{t.note}</span>}
                    {e.iofCents !== null && e.irCents !== null && e.iofCents + e.irCents > 0 && (
                      <span className={styles.quiet}>
                        IOF <Money cents={e.iofCents} /> · IR <Money cents={e.irCents} />
                      </span>
                    )}
                    {e.note && <span className={styles.quiet}>{e.note}</span>}
                  </span>
                  <span className={styles.rowEnd}>
                    <Money cents={e.amountCents} />
                    {(e.state === 'transito' || e.state === 'conciliar') && (
                      <Button variant="ghost" onClick={() => setFinish(e)}>
                        {e.state === 'transito' ? 'Já caiu' : 'Conciliar'}
                      </Button>
                    )}
                    {e.kind !== 'abertura' && e.state !== 'revertido' && (
                      <Button variant="ghost" aria-label={`Reverter ${t.title.toLowerCase()} de ${formatBRL(e.amountCents)}`} onClick={() => setAsk({ kind: 'reverter', event: e })}>
                        Reverter
                      </Button>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
          {d.eventsTotal > PAGE && (
            <div className={styles.inlineActions}>
              <Button variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Mais recentes
              </Button>
              <Button variant="ghost" disabled={(page + 1) * PAGE >= d.eventsTotal} onClick={() => setPage(page + 1)}>
                Mais antigos
              </Button>
            </div>
          )}
        </Card>

        {d.checks.length > 0 && (
          <Card className={styles.panel}>
            <h2 className={styles.title}>Conferências com o banco</h2>
            <ul className={styles.rows}>
              {d.checks.map((c) => (
                <li key={c.id} className={styles.row}>
                  <span className={styles.rowMain}>
                    <span>{`${shortDate(c.date, today)} · ${c.basis === 'bruto' ? 'bruto' : 'líquido'}`}</span>
                    {c.reason && <span className={styles.quiet}>{c.reason}</span>}
                  </span>
                  <span className={styles.rowEnd}>
                    <Money cents={c.valueCents} />
                    {c.expectedCents !== null && (
                      <span className={styles.quiet}>
                        {c.valueCents === c.expectedCents ? (
                          'igual ao Grão'
                        ) : (
                          <>
                            <Money cents={c.valueCents - c.expectedCents} sign /> do Grão
                          </>
                        )}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card className={styles.panel}>
          <h2 className={styles.title}>Contrato</h2>
          <div className={styles.inlineActions}>
            {!closed && (
              <Button icon={Pencil} onClick={() => setEditing(true)}>
                Editar
              </Button>
            )}
            {!closed && p.mode === 'cdi' && <Button onClick={() => setRate(p)}>Mudar o percentual</Button>}
            {!closed && p.mode === 'cdi' && (
              <Button variant="ghost" onClick={() => setAsk({ kind: 'manual' })}>
                Voltar ao saldo manual
              </Button>
            )}
            {!closed && (
              <Button variant="ghost" onClick={() => setAsk({ kind: 'desvincular' })}>
                Desvincular
              </Button>
            )}
            <Button variant="ghost" onClick={() => setAsk({ kind: 'encerrar' })}>
              {closed ? 'Reabrir' : 'Encerrar'}
            </Button>
          </div>
          {p.mode === 'cdi' && (
            <p className={styles.hint}>
              Estimativas pela taxa DI diária (Banco Central, série 4389), com IOF nos primeiros 30 dias e imposto de renda de 22,5% a 15% conforme o prazo, para pessoa física. O valor
              certo é o do extrato do banco.
            </p>
          )}
        </Card>
      </div>

      <ContributeDrawer preset={contribute} onClose={() => setContribute(null)} />
      <RedeemDrawer position={redeem} onClose={() => setRedeem(null)} />
      <CheckDrawer position={checking} onClose={() => setChecking(null)} />
      <PlanDrawer target={planning ? { accountId, name: p.name, plan: d.plan } : null} onClose={() => setPlanning(false)} />
      <OccurrenceDrawer occurrence={occurrence} onClose={() => setOccurrence(null)} />
      <EditDrawer open={editing} position={p} onClose={() => setEditing(false)} />
      <FinishDrawer event={finish} onClose={() => setFinish(null)} />
      <RateModal key={`${p.version}-${rate ? 'a' : 'f'}`} position={rate} onClose={() => setRate(null)} />
      <AskModal ask={ask} position={p} onClose={() => setAsk(null)} />
    </>
  )
}
