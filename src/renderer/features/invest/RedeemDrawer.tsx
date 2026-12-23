import { useId, useState, type FormEvent } from 'react'
import type { ISODate } from '@shared/dates'
import type { Effective, InvestEvent, Position, SimulateInput, Simulation, Want } from '@shared/invest'
import { formatBRL } from '@shared/money'
import { requestId, shortDate } from '@core/invest'
import { grao } from '../../api'
import { useRedeemSimulation } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DateInput } from '../../ui/DateInput'
import { DialogFooter } from '../../ui/DialogFooter'
import { Drawer } from '../../ui/Drawer'
import { MoneyInput } from '../../ui/MoneyInput'
import { Segmented } from '../../ui/Segmented'
import { Switch } from '../../ui/Switch'
import { AccountPicker, Field, useEverydayAccounts, useSave } from './form'
import { gapText } from './text'
import styles from './Invest.module.css'

const WANT: { value: Want; label: string }[] = [
  { value: 'total', label: 'Tudo' },
  { value: 'liquido', label: 'Líquido' },
  { value: 'bruto', label: 'Bruto' }
]

const orUnknown = (cents: number | null, minus = false) => (cents === null ? 'não dá para estimar' : formatBRL(minus ? -cents : cents))

/** A conta de um resgate, da soma dos lotes ao que cai na conta. */
export function SimulationSummary({ sim, today }: { sim: Simulation; today: ISODate }) {
  const manual = sim.lots.length === 0
  return (
    <div className={styles.result} aria-live="polite">
      <dl className={styles.facts}>
        {!manual && (
          <>
            <div>
              <dt>Valor bruto</dt>
              <dd>{formatBRL(sim.grossCents)}</dd>
            </div>
            <div data-quiet>
              <dt>Rendimento dentro dele</dt>
              <dd>{orUnknown(sim.gainCents)}</dd>
            </div>
            <div>
              <dt>IOF</dt>
              <dd>{orUnknown(sim.iofCents, true)}</dd>
            </div>
            <div>
              <dt>Imposto de renda</dt>
              <dd>{orUnknown(sim.irCents, true)}</dd>
            </div>
          </>
        )}
        <div data-total>
          <dt>{`Cai na conta em ${shortDate(sim.creditOn, today)}`}</dt>
          <dd>{orUnknown(sim.netCents)}</dd>
        </div>
        <div data-quiet>
          <dt>Continua aplicado (bruto)</dt>
          <dd>{formatBRL(sim.remainingGrossCents)}</dd>
        </div>
      </dl>
      {sim.gaps.includes('falta-taxa') && <p className={styles.note}>Faltam taxas do CDI até essa data: a conta usa as que já chegaram.</p>}
      {!manual && sim.netCents === null && <p className={styles.warn}>{`Simulação incompleta: ${gapText(sim).toLocaleLowerCase('pt-BR')}. Use o líquido do comprovante ao registrar.`}</p>}
      {sim.later && sim.netCents !== null && (
        <p className={styles.note}>
          {`Esperando até ${shortDate(sim.later.date, today)}, quando o imposto cai, o mesmo resgate daria cerca de ${formatBRL(sim.later.netCents)}, se o CDI continuar como está.`}
        </p>
      )}
      {sim.lots.length > 0 && (
        <details className={styles.details}>
          <summary>{sim.lots.length === 1 ? 'De 1 aplicação' : `De ${sim.lots.length} aplicações`}</summary>
          <ul className={styles.plainList}>
            {sim.lots.map((l) => (
              <li key={l.lotId}>
                <span>
                  {l.acquiredOn ? `Aplicado em ${shortDate(l.acquiredOn, today)}` : 'Sem data de aplicação'}
                  {l.ageDays !== null && ` · ${l.ageDays} ${l.ageDays === 1 ? 'dia' : 'dias'}`}
                  {!l.whole && ' · uma parte'}
                </span>
                <span>{formatBRL(l.netCents ?? l.grossCents)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className={styles.hint}>
        {manual
          ? 'No saldo manual não há imposto estimado: vale o valor que você informar.'
          : `Estimativa${sim.order === 'mais-antigos' ? ', tirando primeiro das aplicações mais antigas' : ''}${sim.assumedRate ? ', repetindo a última taxa do CDI até a data' : ''}. O valor certo é o do comprovante.`}
      </p>
    </div>
  )
}

/** O valor que caiu e, se a pessoa quiser, o bruto e os impostos do comprovante. */
function ReceiptFields({ id, net, setNet, extra, setExtra, error }: {
  id: string; net: number | null; setNet(v: number | null): void; error?: string
  extra: { gross: number | null; iof: number | null; ir: number | null }
  setExtra(patch: Partial<{ gross: number | null; iof: number | null; ir: number | null }>): void
}) {
  return (
    <>
      <Field id={`${id}-liquido`} label="Quanto caiu na conta" error={error}>
        <MoneyInput id={`${id}-liquido`} valueCents={net} onChange={setNet} />
      </Field>
      <details className={styles.details}>
        <summary>Informar bruto e impostos do comprovante</summary>
        <Field id={`${id}-bruto`} label="Bruto">
          <MoneyInput id={`${id}-bruto`} valueCents={extra.gross} onChange={(v) => setExtra({ gross: v })} />
        </Field>
        <Field id={`${id}-iof`} label="IOF">
          <MoneyInput id={`${id}-iof`} valueCents={extra.iof} allowZero onChange={(v) => setExtra({ iof: v })} />
        </Field>
        <Field id={`${id}-ir`} label="Imposto de renda">
          <MoneyInput id={`${id}-ir`} valueCents={extra.ir} allowZero onChange={(v) => setExtra({ ir: v })} />
        </Field>
      </details>
    </>
  )
}

const noExtra = { gross: null as number | null, iof: null as number | null, ir: null as number | null }

function effectiveOf(net: number, extra: typeof noExtra): Effective {
  return {
    netCents: net,
    ...(extra.gross === null ? {} : { grossCents: extra.gross }),
    ...(extra.iof === null ? {} : { iofCents: extra.iof }),
    ...(extra.ir === null ? {} : { irCents: extra.ir })
  }
}

function RedeemForm({ position, onClose }: { position: Position; onClose(): void }) {
  const id = useId()
  const today = useToday()
  const { save, busy } = useSave()
  const everyday = useEverydayAccounts()
  const [request] = useState(requestId)
  const [want, setWant] = useState<Want>('total')
  const [amount, setAmount] = useState<number | null>(null)
  const [date, setDate] = useState<ISODate>(today)
  const [choose, setChoose] = useState(false)
  const [lots, setLots] = useState<number[]>([])
  const [step, setStep] = useState<'simular' | 'registrar' | 'credito'>('simular')
  const [picked, setDest] = useState<number | null>(null)
  const dest = picked ?? (everyday.length === 1 ? everyday[0].id : null)
  const [arrived, setArrived] = useState(true)
  const [settledOn, setSettledOn] = useState<ISODate>(today)
  const [net, setNet] = useState<number | null>(null)
  const [extra, setExtra] = useState(noExtra)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const manual = position.mode === 'manual'
  const ready = date !== '' && (want === 'total' || amount !== null) && (!choose || lots.length > 0)
  const input: SimulateInput | null = ready
    ? { accountId: position.accountId, date, want, ...(want === 'total' ? {} : { amountCents: amount ?? 0 }), ...(choose ? { lotOrder: lots } : {}) }
    : null
  const sim = useRedeemSimulation(step === 'credito' ? null : input)

  function register(): void {
    setNet(sim.data?.netCents ?? null)
    setSettledOn(sim.data && sim.data.creditOn <= today ? sim.data.creditOn : today)
    setArrived(manual || !!sim.data && sim.data.creditOn <= today)
    setStep('registrar')
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const credit = step === 'credito'
    const found: Record<string, string> = {}
    if (dest === null) found.destino = 'Escolha a conta que recebe'
    if ((credit || arrived) && (settledOn === '' || settledOn > today)) found.caiu = 'Diga quando caiu (até hoje)'
    if ((credit || arrived) && net === null) found.liquido = 'Diga quanto caiu na conta'
    setErrors(found)
    if (Object.keys(found).length > 0 || dest === null) return
    const changed = net !== null && (net !== sim.data?.netCents || extra.gross !== null || extra.iof !== null || extra.ir !== null)
    const saved = await save(
      () =>
        grao.investments.redeem({
          accountId: position.accountId,
          destAccountId: dest,
          requestId: request,
          expectedVersion: position.version,
          ...(credit
            ? { want: 'liquido', amountCents: net ?? 0, onlyCredit: true, date: settledOn, settledOn }
            : {
                date,
                want,
                ...(want === 'total' ? {} : { amountCents: amount ?? 0 }),
                ...(choose ? { lotOrder: lots } : {}),
                ...(arrived ? { settledOn } : {}),
                ...(arrived && changed && net !== null ? { effective: effectiveOf(net, extra) } : {})
              })
        }),
      (m) =>
        m.event.state === 'transito'
          ? 'Resgate a caminho. Confirme quando cair na conta.'
          : m.event.state === 'conciliar'
            ? `${formatBRL(m.event.amountCents)} na conta. Falta dizer de quais aplicações saiu.`
            : `Resgate de ${formatBRL(m.event.amountCents)} registrado`
    )
    if (saved) onClose()
  }

  if (step === 'simular') {
    return (
      <div className={styles.form}>
        <Field
          id={`${id}-quanto`}
          label="Quanto quer retirar"
          group
          hint={want === 'liquido' ? 'O valor que deve cair na conta, já sem os impostos.' : want === 'bruto' ? 'O valor antes dos impostos.' : undefined}
        >
          <Segmented label="Quanto quer retirar" options={manual ? WANT.filter((w) => w.value !== 'bruto') : WANT} value={want} onChange={(v) => setWant(v as Want)} />
        </Field>
        {want !== 'total' && (
          <Field id={`${id}-valor`} label={want === 'liquido' ? 'Valor líquido' : 'Valor bruto'}>
            <MoneyInput id={`${id}-valor`} valueCents={amount} onChange={setAmount} autoFocus />
          </Field>
        )}
        <Field id={`${id}-data`} label="Data do pedido" hint="Numa data futura, vale a última taxa do CDI repetida.">
          <DateInput id={`${id}-data`} value={date} onChange={setDate} />
        </Field>
        {position.lots.length > 1 && (
          <Switch checked={choose} onChange={setChoose}>
            Escolher de quais aplicações
          </Switch>
        )}
        {choose && (
          <fieldset className={styles.box}>
            <legend className={styles.label}>Tirar de (na ordem em que marcar)</legend>
            {position.lots.map((l) => (
              <label key={l.id} className={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={lots.includes(l.id)}
                  onChange={(e) => setLots((all) => (e.target.checked ? [...all, l.id] : all.filter((x) => x !== l.id)))}
                />
                <span>{l.acquiredOn ? shortDate(l.acquiredOn, today) : 'Sem data'}</span>
                <span>{formatBRL(l.netCents ?? l.grossCents)}</span>
              </label>
            ))}
          </fieldset>
        )}
        {sim.isError && (
          <p className={styles.error} role="alert">
            {sim.error.message}
          </p>
        )}
        {sim.data && <SimulationSummary sim={sim.data} today={today} />}
        {!manual && (
          <Button variant="ghost" onClick={() => setStep('credito')}>
            Só sei quanto caiu na conta
          </Button>
        )}
        <DialogFooter>
          <div className={styles.actions}>
            <Button variant="ghost" onClick={onClose}>
              Fechar
            </Button>
            <Button variant="primary" disabled={!sim.data || date > today} title={date > today ? 'Só dá para registrar um pedido já feito' : undefined} onClick={register}>
              Registrar este resgate
            </Button>
          </div>
        </DialogFooter>
      </div>
    )
  }

  const credit = step === 'credito'
  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      {credit && (
        <p className={styles.note}>O dinheiro entra na conta agora, e a caixinha fica “a conciliar” até você dizer de quais aplicações ele saiu e quanto foi de imposto.</p>
      )}
      <Field id={`${id}-destino`} label="Cai na conta" group error={errors.destino}>
        <AccountPicker accounts={everyday} value={dest} onChange={setDest} labelledBy={`${id}-destino`} invalid={!!errors.destino} />
      </Field>
      {!credit && !manual && (
        <Segmented
          label="O dinheiro já caiu?"
          options={[
            { value: 'sim', label: 'Já caiu' },
            { value: 'nao', label: 'Ainda não caiu' }
          ]}
          value={arrived ? 'sim' : 'nao'}
          onChange={(v) => setArrived(v === 'sim')}
        />
      )}
      {credit || arrived ? (
        <>
          <Field id={`${id}-caiu`} label="Caiu em" error={errors.caiu}>
            <DateInput id={`${id}-caiu`} value={settledOn} onChange={setSettledOn} invalid={!!errors.caiu} />
          </Field>
          {credit || manual ? (
            <Field id={`${id}-liquido`} label="Quanto caiu na conta" error={errors.liquido}>
              <MoneyInput id={`${id}-liquido`} valueCents={net} onChange={setNet} />
            </Field>
          ) : (
            <ReceiptFields id={id} net={net} setNet={setNet} extra={extra} setExtra={(p) => setExtra((e) => ({ ...e, ...p }))} error={errors.liquido} />
          )}
        </>
      ) : (
        <p className={styles.note}>Enquanto não cair, o valor sai do disponível da caixinha e não entra no livre para gastar.</p>
      )}
      <p className={styles.hint}>O Grão só registra: o resgate é pedido no app do banco.</p>
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={() => setStep('simular')}>
            Voltar
          </Button>
          <Button variant="primary" type="submit" form={`${id}-form`} disabled={busy}>
            Registrar resgate
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function RedeemDrawer({ position, onClose }: { position: Position | null; onClose(): void }) {
  return (
    <Drawer open={position !== null} onClose={onClose} title={position ? `Resgate de ${position.name}` : 'Resgate'}>
      {position && <RedeemForm position={position} onClose={onClose} />}
    </Drawer>
  )
}

/** Um resgate a caminho que caiu, ou um "a conciliar" que se descobriu de onde saiu. */
function FinishForm({ event, onClose }: { event: InvestEvent; onClose(): void }) {
  const id = useId()
  const today = useToday()
  const { save, busy } = useSave()
  const transit = event.state === 'transito'
  const [date, setDate] = useState<ISODate>(event.settledOn && event.settledOn <= today ? event.settledOn : today)
  const [net, setNet] = useState<number | null>(event.amountCents)
  const [extra, setExtra] = useState(noExtra)
  const [total, setTotal] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault()
    if (transit && net === null) return setError('Diga quanto caiu na conta')
    const { netCents, ...receipt } = effectiveOf(net ?? event.amountCents, extra)
    const changed = netCents !== event.amountCents || Object.keys(receipt).length > 0
    const saved = await save(
      () =>
        transit
          ? grao.investments.settle({ eventId: event.id, settledOn: date, ...(changed ? { effective: { netCents, ...receipt } } : {}) })
          : grao.investments.reconcile({ eventId: event.id, total, ...receipt }),
      transit ? 'Dinheiro na conta' : 'Resgate conciliado'
    )
    if (saved) onClose()
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      {transit ? (
        <>
          <Field id={`${id}-data`} label="Caiu em">
            <DateInput id={`${id}-data`} value={date} onChange={setDate} />
          </Field>
          <ReceiptFields id={id} net={net} setNet={setNet} extra={extra} setExtra={(p) => setExtra((e) => ({ ...e, ...p }))} error={error || undefined} />
        </>
      ) : (
        <>
          <p className={styles.note}>{`Caíram ${formatBRL(event.amountCents)} na conta. Diga o que souber do comprovante; o resto o Grão estima, tirando primeiro das aplicações mais antigas.`}</p>
          <Switch checked={total} onChange={setTotal}>
            Foi o resgate de tudo
          </Switch>
          <Field id={`${id}-bruto`} label="Bruto (opcional)">
            <MoneyInput id={`${id}-bruto`} valueCents={extra.gross} onChange={(v) => setExtra((e) => ({ ...e, gross: v }))} />
          </Field>
          <Field id={`${id}-iof`} label="IOF (opcional)">
            <MoneyInput id={`${id}-iof`} valueCents={extra.iof} allowZero onChange={(v) => setExtra((e) => ({ ...e, iof: v }))} />
          </Field>
          <Field id={`${id}-ir`} label="Imposto de renda (opcional)">
            <MoneyInput id={`${id}-ir`} valueCents={extra.ir} allowZero onChange={(v) => setExtra((e) => ({ ...e, ir: v }))} />
          </Field>
        </>
      )}
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={`${id}-form`} disabled={busy}>
            {transit ? 'Confirmar' : 'Conciliar'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

export function FinishDrawer({ event, onClose }: { event: InvestEvent | null; onClose(): void }) {
  return (
    <Drawer open={event !== null} onClose={onClose} title={event?.state === 'conciliar' ? 'Conciliar resgate' : 'O dinheiro caiu'}>
      {event && <FinishForm key={event.id} event={event} onClose={onClose} />}
    </Drawer>
  )
}
