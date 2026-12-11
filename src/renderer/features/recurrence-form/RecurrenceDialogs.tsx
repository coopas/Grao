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
import { DateInput } from '../../ui/DateInput'
import { isEnded } from './billInfo'
import { chargedToday } from './movePlan'
import { amountFloor, chargesThrough, dateWords, frequencyText } from './recurrenceText'
import styles from './RecurrenceDialogs.module.css'

/** As ações que pedem confirmação, cada uma dizendo antes o que acontece. */
export type BillAction = 'valor' | 'pausar' | 'retomar' | 'encerrar' | 'reativar' | 'excluir' | 'reparar'

interface Props {
  action: BillAction | null
  bill: RecurrenceSummary | null
  onClose(): void
  /** Excluída: a gaveta do detalhe fecha também. */
  onRemoved(): void
  /** Todas as contas fixas (reativar avisa se outra igual já está cobrando). */
  all?: RecurrenceSummary[]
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

export function BillDialog({ action, bill, onClose, onRemoved, all = [] }: Props) {
  return (
    <Modal open={action !== null && bill !== null} onClose={onClose} title={action && bill ? TITLES[action](bill.description) : ''}>
      {action && bill && <Body key={`${action}-${bill.id}`} action={action} bill={bill} all={all} onClose={onClose} onRemoved={onRemoved} />}
    </Modal>
  )
}

function Body({ action, bill, all, onClose, onRemoved }: { action: BillAction; bill: RecurrenceSummary; all: RecurrenceSummary[]; onClose(): void; onRemoved(): void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const name = `“${bill.description}”`

  /** Grava; com "Desfazer", o aviso sai antes da releitura (uma gravação feita enquanto relê nunca fica atrás dele). */
  async function run<T>(
    call: () => Promise<Result<T>>,
    done: (value: T) => { message: string; undo?: { call: () => Promise<Result<unknown>>; done: string } },
    /** Recusa que o diálogo mostra junto do campo (fica aberto); `false` vira aviso. */
    refused?: (result: { error: string; codes?: string[] }) => boolean
  ): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    try {
      const result = await callApi(call)
      if (!result.ok) {
        if (refused?.(result)) return false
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
        <p>Ao retomar, volta a cobrar das próximas datas. As datas do período pausado ficam sem cobrança. O que já foi lançado não muda.</p>
      </>
    )
  }

  if (action === 'retomar') {
    return confirm(
      'Retomar',
      () => void run(() => grao.recurrences.setPaused(bill.id, false), () => ({ message: `${name} voltou a cobrar` })),
      <ResumeText bill={bill} verb="pausada" />
    )
  }

  if (action === 'reativar') {
    return confirm(
      'Reativar',
      () => void run(() => grao.recurrences.end(bill.id, null), () => ({ message: `${name} voltou a cobrar` })),
      <ReactivateText bill={bill} all={all} />
    )
  }

  // reparar
  return confirm(
    'Voltar a cobrar',
    () => void run(() => grao.recurrences.repair(bill.id), () => ({ message: `${name} voltou a cobrar` })),
    <>
      <p>A partir de hoje, {name} volta a cobrar normalmente; se hoje é dia de cobrança, ela entra agora.</p>
      <p>Os dias em que ela ficou parada não são cobrados. Se faltou alguma conta, lance à mão em Lançamentos.</p>
    </>
  )
}

type Run = <T>(
  call: () => Promise<Result<T>>,
  done: (value: T) => { message: string; undo?: { call: () => Promise<Result<unknown>>; done: string } },
  refused?: (result: { error: string; codes?: string[] }) => boolean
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

/**
 * Retomar e reativar: o cursor volta para ontem e a geração roda, então hoje entra se for dia de cobrança e
 * ainda não tiver lançamento. A tela não sabe se a de hoje já existe: diz isso com cuidado.
 */
function ResumeText({ bill, verb }: { bill: RecurrenceSummary; verb: string }) {
  const today = useToday()
  const schedule = { unit: bill.unit, every: bill.every, startDate: bill.startDate, endDate: verb === 'encerrada' ? null : bill.endDate }
  const next = nextOccurrence(schedule, addDays(today, -1))
  const after = next === today ? nextOccurrence(schedule, today) : null
  return (
    <>
      <p>
        {next === null
          ? 'Não há mais cobranças pela frente.'
          : next === today
            ? `Volta a cobrar a partir de hoje. Hoje é dia de cobrança: se ela ainda não entrou, entra agora${
                after ? `; a seguinte é em ${dateWords(after, today)}` : ''
              }.`
            : `Volta a cobrar em ${dateWords(next, today)}.`}
      </p>
      <p>As datas em que esteve {verb} ficam sem cobrança: nada é lançado de uma vez ao voltar.</p>
    </>
  )
}

function ReactivateText({ bill, all }: { bill: RecurrenceSummary; all: RecurrenceSummary[] }) {
  const today = useToday()
  const name = bill.description.trim().toLocaleLowerCase('pt-BR')
  // Típico depois de "mudar o dia": a nova, com o mesmo nome, já está cobrando.
  const twin = all.find((r) => r.id !== bill.id && !isEnded(r, today) && r.description.trim().toLocaleLowerCase('pt-BR') === name)
  return (
    <>
      <ResumeText bill={bill} verb="encerrada" />
      {twin && (
        <p className={styles.warn}>
          Atenção: outra “{twin.description}” ({frequencyText(twin).toLocaleLowerCase('pt-BR')}) já está cobrando. Reativar esta faz as duas
          cobrarem.
        </p>
      )}
    </>
  )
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
      () => ({ message: `A partir de ${dateWords(from, today)}, “${bill.description}” cobra ${formatBRL(value)}` }),
      // A data ficou para trás (uma cobrança entrou enquanto o diálogo estava aberto): a mensagem vai para o campo.
      (refusal) => {
        if (!refusal.codes?.includes('valor-data')) return false
        setError({ field: 'data', text: refusal.error })
        return true
      }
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
          ? `A partir de ${dateWords(from, today)}: ${formatBRL(cents)} (até lá, nada muda)`
          : `Hoje: ${formatBRL(bill.currentAmountCents)}`}
      </p>
      <Footer onClose={onClose} busy={busy} label="Mudar o valor" form={`${id}-form`} />
    </form>
  )
}

function EndBody({ bill, busy, run, onClose }: { bill: RecurrenceSummary; busy: boolean; run: Run; onClose(): void }) {
  const today = useToday()
  const id = useId()
  // A última cobrança não pode ficar antes do início: uma conta fixa que ainda não começou cobra ao menos a
  // primeira. Num dia de cobrança com a de hoje já lançada, o mais cedo é amanhã (a de hoje fica).
  const todayIn = chargedToday(bill, today)
  const afterStart = addDays(bill.startDate, 1)
  const base = todayIn ? addDays(today, 1) : today
  const earliest = afterStart > base ? afterStart : base
  const notStarted = bill.startDate >= today
  const [from, setFrom] = useState<ISODate>(addDays(today, 1) > earliest ? addDays(today, 1) : earliest)
  const [error, setError] = useState<string | null>(null)
  const valid = isTxDate(from) && from >= earliest
  const lastDate = valid ? addDays(from, -1) : null
  // Só uma cobrança que ainda vai acontecer é dita pela data: as passadas podem ter sido puladas numa pausa.
  const ahead = lastDate && bill.state === 'ativa' ? chargesThrough(bill, addDays(today, 1), lastDate) : []
  const last = ahead.length > 0 ? ahead[ahead.length - 1] : null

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
            {last !== null
              ? `A última cobrança é a de ${dateWords(last, today)}.`
              : `Nada mais é cobrado depois de ${lastDate === today ? 'hoje' : dateWords(lastDate, today)}.`}
            {todayIn ? ' A de hoje já entrou e fica.' : ''}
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

  async function remove(removeUnpaid: boolean, removePaid = false): Promise<void> {
    const ok = await run(
      () => grao.recurrences.remove(bill.id, removeUnpaid, removePaid),
      (removal) => {
        const k = removal.removed.length
        const what = removePaid ? `${k} lançamento${k === 1 ? '' : 's'}` : `${k} pendente${k === 1 ? '' : 's'}`
        return {
          message: k > 0 ? `“${bill.description}” e ${what} excluídos` : `“${bill.description}” foi excluída`,
          undo: { call: () => grao.recurrences.restore(removal), done: `“${bill.description}” voltou` }
        }
      }
    )
    if (ok) onRemoved()
  }

  return (
    <>
      <div className={styles.text}>
        <p>Para de cobrar e sai da lista. Você escolhe o que acontece com o que ela já lançou:</p>
        <ul className={styles.choices}>
          <li>
            <strong>Apagar tudo:</strong> some com todos os lançamentos dela, pagos e pendentes. O saldo das contas volta a ser o
            de antes dela (use quando ela foi cadastrada por engano ou a dívida não existe mais).
          </li>
          {(n > 0 || !complete) && (
            <li>
              <strong>Apagar os pendentes:</strong>{' '}
              {complete ? (n === 1 ? 'a cobrança pendente dela sai' : `as ${n} cobranças pendentes dela saem`) : 'as cobranças pendentes dela saem'};
              os pagos ficam no saldo e em Lançamentos.
            </li>
          )}
          <li>
            <strong>Manter{n > 0 ? ' tudo' : ''}:</strong> os lançamentos {n > 0 ? 'pagos e pendentes ' : 'pagos '}ficam em Lançamentos e
            continuam contando no saldo.
          </li>
        </ul>
        <p className={styles.quiet}>Para só parar de cobrar e guardar o histórico, use “Encerrar”.</p>
      </div>
      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void remove(false)}>
            {n > 0 ? 'Manter tudo' : 'Manter os lançamentos'}
          </Button>
          {(n > 0 || !complete) && (
            <Button variant="secondary" disabled={busy} onClick={() => void remove(true)}>
              {complete ? `Apagar ${n} pendente${n === 1 ? '' : 's'}` : 'Apagar os pendentes'}
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={() => void remove(true, true)}>
            Apagar tudo
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}
