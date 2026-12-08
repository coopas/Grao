import { useId, useState, type ReactNode } from 'react'
import { addDays, isTxDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { RecurrenceSummary, Result } from '@shared/api'
import { nextOccurrence } from '@core/recurrence'
import { callApi, grao } from '../../api'
import { invalidateAll, useTransactions } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { Modal } from '../../ui/Modal'
import { MoneyInput } from '../../ui/MoneyInput'
import { useToast } from '../../ui/Toast'
import { DateInput } from './RecurrenceForm'
import { amountFloor, chargesThrough, dateWords } from './recurrenceText'
import styles from './RecurrenceDialogs.module.css'

/** As ações que pedem confirmação, cada uma dizendo antes o que acontece. */
export type BillAction = 'valor' | 'pausar' | 'retomar' | 'encerrar' | 'reativar' | 'excluir' | 'reparar'

interface Props {
  action: BillAction | null
  bill: RecurrenceSummary | null
  onClose(): void
  /** Excluída: a gaveta do detalhe fecha também. */
  onRemoved(): void
}

const TITLES: Record<BillAction, (name: string) => string> = {
  valor: () => 'Mudar o valor',
  pausar: (n) => `Pausar “${n}”?`,
  retomar: (n) => `Retomar “${n}”?`,
  encerrar: (n) => `Encerrar “${n}”?`,
  reativar: (n) => `Reativar “${n}”?`,
  excluir: (n) => `Excluir “${n}”?`,
  reparar: () => 'Voltar a cobrar?'
}

export function BillDialog({ action, bill, onClose, onRemoved }: Props) {
  return (
    <Modal open={action !== null && bill !== null} onClose={onClose} title={action && bill ? TITLES[action](bill.description) : ''}>
      {action && bill && <Body key={`${action}-${bill.id}`} action={action} bill={bill} onClose={onClose} onRemoved={onRemoved} />}
    </Modal>
  )
}

function Body({ action, bill, onClose, onRemoved }: { action: BillAction; bill: RecurrenceSummary; onClose(): void; onRemoved(): void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const name = `“${bill.description}”`

  /** Grava; com "Desfazer", o aviso sai antes da releitura (uma gravação feita enquanto relê nunca fica atrás dele). */
  async function run<T>(
    call: () => Promise<Result<T>>,
    done: (value: T) => { message: string; undo?: { call: () => Promise<Result<unknown>>; done: string } }
  ): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    try {
      const result = await callApi(call)
      if (!result.ok) {
        toast.show(result.error)
        await invalidateAll()
        return false
      }
      const { message, undo } = done(result.value)
      toast.show(
        message,
        undo && {
          label: 'Desfazer',
          run() {
            void (async () => {
              const back = await callApi(undo.call)
              toast.show(back.ok ? undo.done : back.error)
              await invalidateAll()
            })()
          }
        }
      )
      onClose()
      await invalidateAll()
      return true
    } finally {
      setBusy(false)
    }
  }

  if (action === 'valor') return <AmountBody bill={bill} busy={busy} run={run} onClose={onClose} />
  if (action === 'encerrar') return <EndBody bill={bill} busy={busy} run={run} onClose={onClose} />
  if (action === 'excluir') return <DeleteBody bill={bill} busy={busy} run={run} onClose={onClose} onRemoved={onRemoved} />

  const confirm = (label: string, onConfirm: () => void, text: ReactNode) => (
    <>
      <div className={styles.text}>{text}</div>
      <Footer onClose={onClose} busy={busy} label={label} onConfirm={onConfirm} />
    </>
  )

  if (action === 'pausar') {
    return confirm(
      'Pausar',
      () =>
        void run(
          () => grao.recurrences.setPaused(bill.id, true),
          () => ({
            message: `${name} foi pausada`,
            undo: { call: () => grao.recurrences.setPaused(bill.id, false), done: `${name} voltou a cobrar` }
          })
        ),
      <>
        <p>Enquanto estiver pausada, nenhuma cobrança é criada.</p>
        <p>
          Ao retomar, ela volta a cobrar da próxima data em diante: as datas do período pausado não são cobradas depois. O que já
          foi lançado continua como está.
        </p>
      </>
    )
  }

  if (action === 'retomar') {
    return confirm(
      'Retomar',
      () => void run(() => grao.recurrences.setPaused(bill.id, false), () => ({ message: `${name} voltou a cobrar` })),
      <ResumeText next={bill.nextDate} verb="pausada" />
    )
  }

  if (action === 'reativar') {
    return confirm(
      'Reativar',
      () => void run(() => grao.recurrences.end(bill.id, null), () => ({ message: `${name} voltou a cobrar` })),
      <ReactivateText bill={bill} />
    )
  }

  // reparar
  return confirm(
    'Voltar a cobrar',
    () => void run(() => grao.recurrences.repair(bill.id), () => ({ message: `${name} voltou a cobrar` })),
    <>
      <p>A partir de hoje, {name} volta a cobrar normalmente; se hoje é dia de cobrança, ela entra agora.</p>
      <p>
        As datas entre a última cobrança conferida e hoje não são cobradas. Se faltou alguma, confira em Lançamentos e lance à mão.
      </p>
    </>
  )
}

type Run = <T>(
  call: () => Promise<Result<T>>,
  done: (value: T) => { message: string; undo?: { call: () => Promise<Result<unknown>>; done: string } }
) => Promise<boolean>

function Footer({ onClose, busy, label, onConfirm, form }: { onClose(): void; busy: boolean; label: string; onConfirm?(): void; form?: string }) {
  return (
    <DialogFooter>
      <div className={styles.actions}>
        <Button variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button variant="primary" type={form ? 'submit' : 'button'} form={form} disabled={busy} onClick={onConfirm}>
          {label}
        </Button>
      </div>
    </DialogFooter>
  )
}

function ResumeText({ next, verb }: { next: ISODate | null; verb: string }) {
  const today = useToday()
  return (
    <>
      <p>
        {next === null
          ? 'Não há mais cobranças pela frente.'
          : next === today
            ? 'Volta a cobrar hoje: a cobrança de hoje entra agora.'
            : `Volta a cobrar em ${dateWords(next, today)}.`}
      </p>
      <p>As datas em que esteve {verb} não são cobradas depois: nada é lançado de uma vez ao voltar.</p>
    </>
  )
}

function ReactivateText({ bill }: { bill: RecurrenceSummary }) {
  const today = useToday()
  const next = nextOccurrence({ unit: bill.unit, every: bill.every, startDate: bill.startDate, endDate: null }, addDays(today, -1))
  return <ResumeText next={next} verb="encerrada" />
}

function AmountBody({ bill, busy, run, onClose }: { bill: RecurrenceSummary; busy: boolean; run: Run; onClose(): void }) {
  const today = useToday()
  const id = useId()
  const floor = amountFloor(bill)
  const [from, setFrom] = useState<ISODate>(bill.nextDate && bill.nextDate >= floor ? bill.nextDate : floor)
  const [cents, setCents] = useState<number | null>(null)
  const [error, setError] = useState<{ field: 'data' | 'valor'; text: string } | null>(null)
  const charged = bill.generatedThrough !== null && bill.generatedThrough >= bill.startDate

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!isTxDate(from) || from < floor) return setError({ field: 'data', text: `Escolha uma data a partir de ${dateWords(floor, today)}` })
    if (!cents) return setError({ field: 'valor', text: 'Informe o novo valor' })
    const value = cents
    await run(
      () => grao.recurrences.changeAmount(bill.id, from, value),
      () => ({ message: `A partir de ${dateWords(from, today)}, “${bill.description}” cobra ${formatBRL(value)}` })
    )
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={submit} noValidate>
      <p className={styles.text}>
        {charged
          ? `As cobranças até ${dateWords(bill.generatedThrough as ISODate, today)} já foram feitas e não mudam; o novo valor pode valer a partir de ${dateWords(floor, today)}.`
          : `Ainda não houve cobrança: o novo valor pode valer desde a primeira, em ${dateWords(floor, today)}.`}
      </p>
      <div className={styles.row}>
        <div className={styles.field} data-field>
          <label className={styles.label} htmlFor={`${id}-data`}>
            A partir de
          </label>
          <DateInput
            id={`${id}-data`}
            value={from}
            min={floor}
            invalid={error?.field === 'data'}
            onChange={(value) => {
              setFrom(value)
              setError(null)
            }}
          />
          {error?.field === 'data' && (
            <p className={styles.error} role="alert" data-field-error>
              {error.text}
            </p>
          )}
        </div>
        <div className={styles.field} data-field>
          <label className={styles.label} htmlFor={`${id}-valor`}>
            Novo valor
          </label>
          <MoneyInput
            id={`${id}-valor`}
            valueCents={cents}
            onChange={(value) => {
              setCents(value)
              setError(null)
            }}
          />
          {error?.field === 'valor' && (
            <p className={styles.error} role="alert" data-field-error>
              {error.text}
            </p>
          )}
        </div>
      </div>
      <p className={styles.preview} aria-live="polite">
        {cents && isTxDate(from) && from >= floor
          ? `A partir de ${dateWords(from, today)}: ${formatBRL(cents)} (até lá, ${formatBRL(bill.currentAmountCents)})`
          : `Hoje: ${formatBRL(bill.currentAmountCents)}`}
      </p>
      <Footer onClose={onClose} busy={busy} label="Mudar o valor" form={`${id}-form`} />
    </form>
  )
}

function EndBody({ bill, busy, run, onClose }: { bill: RecurrenceSummary; busy: boolean; run: Run; onClose(): void }) {
  const today = useToday()
  const id = useId()
  // A última cobrança não pode ficar antes do início: uma conta fixa que ainda não começou cobra ao menos a primeira.
  const afterStart = addDays(bill.startDate, 1)
  const earliest = afterStart > today ? afterStart : today
  const notStarted = bill.startDate >= today
  const [from, setFrom] = useState<ISODate>(addDays(today, 1) > earliest ? addDays(today, 1) : earliest)
  const [error, setError] = useState<string | null>(null)
  const valid = isTxDate(from) && from >= earliest
  const lastDate = valid ? addDays(from, -1) : null
  const done = lastDate ? chargesThrough(bill, bill.startDate, lastDate) : []
  const last = done.length > 0 ? done[done.length - 1] : null
  const past = last !== null && bill.generatedThrough !== null && last <= bill.generatedThrough

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!lastDate) return setError(`Escolha ${dateWords(earliest, today)} ou depois`)
    const previous = bill.endDate
    const end = lastDate
    await run(
      () => grao.recurrences.end(bill.id, end),
      () => ({
        message: `“${bill.description}” foi encerrada`,
        undo: { call: () => grao.recurrences.end(bill.id, previous), done: `“${bill.description}” voltou a cobrar` }
      })
    )
  }

  return (
    <form id={`${id}-form`} className={styles.form} onSubmit={submit} noValidate>
      <div className={styles.field} data-field>
        <label className={styles.label} htmlFor={`${id}-data`}>
          Sem cobranças a partir de
        </label>
        <DateInput
          id={`${id}-data`}
          value={from}
          min={earliest}
          invalid={!!error}
          onChange={(value) => {
            setFrom(value)
            setError(null)
          }}
        />
        {error && (
          <p className={styles.error} role="alert" data-field-error>
            {error}
          </p>
        )}
      </div>
      <div className={styles.text}>
        {lastDate && (
          <p>
            {last === null
              ? 'Nenhuma cobrança chega a ser feita.'
              : `A última cobrança ${past ? 'foi' : 'é'} a de ${dateWords(last, today)}.`}
          </p>
        )}
        <p>O que já foi lançado continua em Lançamentos, inclusive o que ainda está pendente. Dá para reativar depois.</p>
        {notStarted && <p className={styles.quiet}>Ela ainda não começou: para não cobrar nada, use “Excluir”.</p>}
      </div>
      <Footer onClose={onClose} busy={busy} label="Encerrar" form={`${id}-form`} />
    </form>
  )
}

function DeleteBody({ bill, busy, run, onClose, onRemoved }: { bill: RecurrenceSummary; busy: boolean; run: Run; onClose(): void; onRemoved(): void }) {
  // Os pendentes desta conta fixa (a lista não filtra por ela: lê os pendentes e separa aqui).
  const pending = useTransactions({ status: 'pendente' })
  const own = pending.rows.filter((t) => t.recurrence?.id === bill.id)
  const complete = !pending.isLoading && pending.rows.length >= pending.total
  const n = own.length

  async function remove(removeUnpaid: boolean): Promise<void> {
    const ok = await run(
      () => grao.recurrences.remove(bill.id, removeUnpaid),
      (removal) => ({
        message: removal.removed.length > 0 ? `“${bill.description}” e ${removal.removed.length} pendente(s) excluídos` : `“${bill.description}” foi excluída`,
        undo: { call: () => grao.recurrences.restore(removal), done: `“${bill.description}” voltou` }
      })
    )
    if (ok) onRemoved()
  }

  return (
    <>
      <div className={styles.text}>
        <p>Para de cobrar e sai da lista. Os lançamentos pagos ficam em Lançamentos.</p>
        {n > 0 && <p>{n === 1 ? 'Há 1 cobrança pendente dela.' : `Há ${n} cobranças pendentes dela.`} Você escolhe se ficam ou não.</p>}
        <p className={styles.quiet}>Para só parar de cobrar e guardar o histórico, use “Encerrar”.</p>
      </div>
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          {(n > 0 || !complete) && (
            <Button variant="secondary" disabled={busy} onClick={() => void remove(true)}>
              {complete ? `Excluir e apagar ${n} pendente${n === 1 ? '' : 's'}` : 'Excluir e apagar os pendentes'}
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={() => void remove(false)}>
            {n > 0 ? 'Excluir e manter os pendentes' : 'Excluir'}
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}
