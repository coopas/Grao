import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import { addDays, isTxDate, localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { RecurrenceSummary, Result } from '@shared/api'
import type { AmountStep, Recurrence, RecurrenceInput, RecurrencePatch, RecurrenceUnit, TxKind } from '@shared/types'
import { amountOn } from '@core/recurrence'
import { RECURRENCE_BACKFILL_DAYS } from '@shared/limits'
import { validateRecurrence, type RecurrenceError } from '@shared/validate'
import { callApi, grao } from '../../api'
import { invalidateAll, useAccounts, useCards, useCategories, useInvoices } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DateInput } from '../../ui/DateInput'
import { DayStepper } from '../../ui/DayStepper'
import { DialogFooter } from '../../ui/DialogFooter'
import { useFocusFirstError } from '../../ui/focusFirstError'
import { MoneyInput, type MoneyState } from '../../ui/MoneyInput'
import { Picker } from '../../ui/Picker'
import { Segmented } from '../../ui/Segmented'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import { categoryOptions, parseWhere, whereOptions, whereValue } from '../transaction-form/options'
import { repeatText } from '../transaction-form/RepeatField'
import { stateNote, useInvoiceChoices, WhereField } from '../transaction-form/WhereField'
import { movePlan, moveStart } from './movePlan'
import { moveDoneText, moveFinished, moveJob, moveRetryLabel, moveStateText, offerMoveRetry, runMove, type MoveJob } from './moveSequence'
import { chargesThrough, dateWords, datesSpan, firstChargeOn, parseDay, whenWords } from './recurrenceText'
import styles from './RecurrenceForm.module.css'

/** O que o formulário faz: cria; edita nome, categoria e o lançar sozinho; ou muda o dia (ou onde cobra). */
export type RecurrenceFormMode =
  | { kind: 'new' }
  | { kind: 'edit'; stored: RecurrenceSummary }
  | { kind: 'move'; stored: RecurrenceSummary }

/** Erros mostrados junto de um campo (os da api e os daqui). O resto vira aviso. */
type FieldKey = 'valor' | 'nome' | 'conta' | 'categoria' | 'frequencia' | 'dia' | 'inicio' | 'plano'

const FIELD_MESSAGES: Record<FieldKey, string> = {
  valor: 'Informe um valor',
  nome: 'Dê um nome (até 60 caracteres)',
  conta: 'Escolha a conta ou o cartão',
  categoria: 'Escolha uma categoria',
  frequencia: 'De 1 a 99',
  dia: 'Escolha um dia de 1 a 31',
  inicio: `Começa no máximo ${RECURRENCE_BACKFILL_DAYS} dias antes de hoje`,
  plano: 'A data final fica antes da primeira cobrança. Confira as datas antes de salvar.'
}
const CARD_MESSAGE = 'Escolha um cartão ativo'
const UNREADABLE = 'Valor inválido'

/** Código da api (ou daqui) → campo do formulário. */
const FIELD_OF: Partial<Record<RecurrenceError | 'dia', FieldKey>> = {
  valor: 'valor', nome: 'nome', conta: 'conta', cartao: 'conta', categoria: 'categoria', frequencia: 'frequencia',
  'frequencia-paga': 'frequencia', inicio: 'inicio', dia: 'dia', fim: 'plano'
}

const KINDS = [
  { value: 'despesa', label: 'Despesa' },
  { value: 'receita', label: 'Receita' }
]

type Freq = 'mes' | 'semana' | 'ano' | 'outra'
const FREQS = [
  { value: 'mes', label: 'Mensal' },
  { value: 'semana', label: 'Semanal' },
  { value: 'ano', label: 'Anual' },
  { value: 'outra', label: 'Outra' }
]
const CUSTOM_UNITS = [
  { value: 'dia', label: 'dias' },
  { value: 'semana', label: 'semanas' },
  { value: 'mes', label: 'meses' }
]

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long' })
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

interface Props {
  mode: RecurrenceFormMode
  onClose(): void
}

export function RecurrenceForm({ mode, onClose }: Props) {
  const toast = useToast()
  const today = useToday()
  const { data: accounts } = useAccounts()
  const { data: cards } = useCards()
  const { data: categories } = useCategories()
  const stored = mode.kind === 'new' ? undefined : mode.stored
  const editing = mode.kind === 'edit'
  const moving = mode.kind === 'move'
  const plan = stored && moving ? movePlan(stored, today) : null

  const id = useId()
  const ids = {
    form: `${id}-form`, amount: `${id}-valor`, description: `${id}-descricao`, where: `${id}-onde`, category: `${id}-categoria`,
    day: `${id}-dia`, start: `${id}-inicio`, every: `${id}-cada`, startNote: `${id}-inicio-nota`
  }

  const storedFreq: Freq = !stored ? 'mes' : stored.every === 1 && stored.unit !== 'dia' ? stored.unit : 'outra'
  const [kind, setKind] = useState<TxKind>(stored?.kind ?? 'despesa')
  const [cents, setCents] = useState<number | null>(stored?.currentAmountCents ?? null)
  const [amountState, setAmountState] = useState<MoneyState>(stored ? 'ok' : 'vazio')
  const [description, setDescription] = useState(stored?.description ?? '')
  const [categoryId, setCategoryId] = useState<number | null>(stored?.categoryId ?? null)
  const [where, setWhere] = useState<string | null>(stored ? whereValue(stored) : null)
  const [freq, setFreq] = useState<Freq>(storedFreq)
  const [every, setEvery] = useState(String(stored && storedFreq === 'outra' ? stored.every : 2))
  const [customUnit, setCustomUnit] = useState<RecurrenceUnit>(stored && storedFreq === 'outra' ? stored.unit : 'mes')
  const [dayText, setDayText] = useState(stored ? String(Number(stored.startDate.slice(8, 10))) : '')
  const [picked, setPicked] = useState<ISODate | null>(null)
  const [auto, setAuto] = useState(stored?.auto ?? false)
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({})
  const [saving, setSaving] = useState(false)
  const [attempt, setAttempt] = useState(0)
  /** "Mudar o dia": o pedido em passos (encerrar, criar, passar as mudanças de valor) e o que lembrar dele. */
  const jobRef = useRef<MoveJob | null>(null)
  /** Um passo falhou depois de a antiga ser encerrada: a mensagem (a faixa diz como ficou e oferece completar). */
  const [failure, setFailure] = useState<string | null>(null)
  /** O mês que a antiga ainda ia cobrar, com o dia novo já passado: cobrar agora (padrão) ou começar no seguinte. */
  const [catchUp, setCatchUp] = useState(true)
  const unmounted = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  useFocusFirstError(formRef, attempt)

  // Conta nova nasce na primeira conta ativa (ou no primeiro cartão, sem contas).
  useEffect(() => {
    if (stored || where !== null || !accounts || !cards) return
    const account = accounts.find((a) => !a.archived)
    const card = cards.find((c) => !c.archived)
    if (account) setWhere(`conta:${account.id}`)
    else if (card) setWhere(`cartao:${card.id}`)
  }, [stored, where, accounts, cards])

  const parsed = parseWhere(where)
  const onCard = kind !== 'transferencia' && parsed?.cardId != null
  const unit: RecurrenceUnit = freq === 'outra' ? customUnit : freq
  const everyN = freq === 'outra' ? (/^\d{1,2}$/.test(every.trim()) ? Number(every.trim()) : Number.NaN) : 1
  const monthly = unit === 'mes'
  const day = parseDay(dayText)

  // A primeira cobrança: escolhida à mão; ou, todo mês, a próxima no dia escolhido (ao mudar o dia, no mês que a
  // antiga ainda ia cobrar); nas outras frequências, a primeira depois de hoje (salvar não cobra nada sem querer).
  const choice =
    plan?.charged && stored && monthly && everyN === 1 && !Number.isNaN(day) ? moveStart(stored, day, plan.floor) : null
  // A antiga encerra depois do que ainda vai cobrar: a de hoje, se já entrou, ou a do mês que a nova não pode cobrar.
  const lastDate = choice?.keepUntil ?? plan?.lastDate ?? today
  const derived: ISODate | null = monthly
    ? Number.isNaN(day)
      ? null
      : choice
        ? choice.earlier && catchUp
          ? choice.earlier
          : choice.start
        : firstChargeOn(day, plan ? plan.floor : today)
    : plan
      ? stored?.nextDate && stored.nextDate >= plan.floor
        ? stored.nextDate
        : plan.floor
      : addDays(today, 1)
  const start = editing ? (stored?.startDate ?? null) : (picked ?? derived)
  const startValid = start !== null && isTxDate(start)
  const askMonth = !!choice?.earlier && picked === null
  const catchingUp = askMonth && start === choice?.earlier
  const tooOld = startValid && start < addDays(today, -RECURRENCE_BACKFILL_DAYS)
  // Uma data atrasada que a própria escolha do mês propôs (e que entra agora) não é erro; escolhida à mão, é.
  const beforeFloor = !!plan && startValid && start < plan.floor && !catchingUp && !(picked === null && choice !== null)
  // Ao mudar o dia, o valor de cada data vem da antiga: o da primeira cobrança e as mudanças marcadas depois dela.
  // Uma cobrança atrasada que entra agora (a escolha "cobrar o mês também", ou a data atrasada proposta sem
  // pergunta) toma o lugar da próxima da antiga: custa o que a antiga cobraria nela.
  const overdueStart = !!plan && !!choice && picked === null && startValid && start < plan.floor
  const catchUpDate = overdueStart ? start : askMonth ? (choice?.earlier ?? null) : null
  const catchUpPrice = stored && catchUpDate ? amountOn(stored.amounts, stored.nextDate ?? catchUpDate) : null
  const moveAmount = moving && stored && startValid ? (overdueStart && catchUpPrice !== null ? catchUpPrice : amountOn(stored.amounts, start)) : null
  // As mudanças de valor depois do início da nova. Uma marcada entre uma cobrança atrasada (que entra agora) e hoje
  // passa a valer de amanhã: nenhuma cobrança cai entre as duas datas, e a api só aceita valor novo depois de hoje.
  const carriedSteps: AmountStep[] = (() => {
    if (!moving || !stored || !startValid) return []
    const byDate = new Map<ISODate, AmountStep>()
    for (const a of [...stored.amounts].sort((x, y) => x.fromDate.localeCompare(y.fromDate))) {
      if (a.fromDate <= start) continue
      const fromDate = a.fromDate <= today ? addDays(today, 1) : a.fromDate
      byDate.set(fromDate, { fromDate, amountCents: a.amountCents })
    }
    return [...byDate.values()]
  })()
  // A data final que vem da antiga não pode ficar antes da primeira cobrança da nova.
  const endsBefore = moving && !!stored?.endDate && startValid && stored.endDate < start
  const invoiceCard = catchUpDate && parsed?.cardId != null ? parsed.cardId : null
  const invoiceFor = useInvoiceChoices(invoiceCard, catchUpDate ?? today)
  const { data: invoiceViews } = useInvoices(invoiceCard)

  const whereChoices = useMemo(
    () =>
      whereOptions(accounts ?? [], kind === 'receita' ? [] : (cards ?? []), kind, {
        accountId: stored?.accountId ?? null,
        cardId: stored?.cardId ?? null
      }),
    [accounts, cards, kind, stored]
  )
  const categoryChoices = useMemo(
    () => (kind === 'transferencia' ? [] : categoryOptions(categories ?? [], kind, stored?.categoryId)),
    [categories, kind, stored]
  )

  function clear(...fields: FieldKey[]): void {
    setErrors((current) => {
      const next = { ...current }
      for (const f of fields) delete next[f]
      return next
    })
  }

  function showErrors(codes: string[]): boolean {
    const messages: Partial<Record<FieldKey, string>> = {}
    for (const code of codes) {
      const field = FIELD_OF[code as RecurrenceError]
      // Nenhum código fica sem lugar: o que não tem campo próprio aparece junto do que salvar vai fazer.
      if (!field) messages.plano ??= 'Não dá para salvar assim: confira a conta, a categoria e as datas.'
      else messages[field] = code === 'cartao' ? CARD_MESSAGE : FIELD_MESSAGES[field]
    }
    if (messages.valor && amountState === 'invalido') messages.valor = UNREADABLE
    if (Object.keys(messages).length === 0) return false
    setErrors(messages)
    setAttempt((n) => n + 1)
    return true
  }

  function changeKind(next: string): void {
    const k = next as TxKind
    setKind(k)
    setCategoryId(null)
    clear('categoria', 'conta')
    // Receita entra numa conta: do cartão, volta para a primeira conta ativa.
    if (k === 'receita' && onCard) {
      const account = accounts?.find((a) => !a.archived)
      setWhere(account ? `conta:${account.id}` : null)
    }
  }

  function build(): RecurrenceInput {
    const transfer = kind === 'transferencia'
    return {
      kind,
      accountId: onCard ? null : (parsed?.accountId ?? null),
      cardId: onCard ? (parsed?.cardId ?? null) : null,
      destAccountId: transfer ? (stored?.destAccountId ?? null) : null,
      categoryId: transfer ? null : categoryId,
      description: description.trim(),
      notes: stored?.notes ?? '',
      unit: editing && stored ? stored.unit : unit,
      every: editing && stored ? stored.every : everyN,
      startDate: start ?? '',
      // Editar e mudar o dia guardam a data final que já havia.
      endDate: stored && mode.kind !== 'new' ? stored.endDate : null,
      // No cartão a cobrança entra sempre sozinha na fatura.
      auto: onCard || auto,
      amountCents: moveAmount ?? cents ?? 0
    }
  }

  function localErrors(input: RecurrenceInput): string[] {
    const codes: string[] = validateRecurrence(input, {
      accounts: accounts ?? [],
      categories: categories ?? [],
      cards: cards ?? [],
      today,
      stored: editing ? stored : undefined
    })
    if (!editing && monthly && Number.isNaN(day)) codes.push('dia')
    if (!editing && Number.isNaN(everyN)) codes.push('frequencia')
    if (beforeFloor) codes.push('inicio')
    if (endsBefore && !codes.includes('fim')) codes.push('fim')
    return codes
  }

  /** Roda (ou continua) "mudar o dia"; o que falhar depois de encerrar a antiga fica dito na faixa (ou no aviso). */
  async function finishMove(job: MoveJob): Promise<void> {
    const result = await runMove(job)
    if (result.ok) {
      jobRef.current = null
      toast.show(moveDoneText(job, today))
      await invalidateAll()
      if (!unmounted.current) onClose()
      return
    }
    if (result.stage === 'busy') return
    if (result.stage === 'end') {
      // Nada mudou: a antiga continua como estava.
      jobRef.current = null
      if (unmounted.current || !showErrors(result.codes ?? [])) toast.show(result.error)
      return
    }
    await invalidateAll()
    if (unmounted.current) return offerMoveRetry(job, toast, today)
    setFailure(result.error)
    if (result.stage === 'create') showErrors(result.codes ?? [])
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving || !accounts || !cards || !categories) return
    const input = build()
    if (showErrors(localErrors(input))) return
    setSaving(true)
    try {
      if (mode.kind === 'new') {
        const result = await callApi(() => grao.recurrences.create(input))
        if (result.ok) {
          toast.show('Conta fixa criada')
          await invalidateAll()
          onClose()
        } else if (!showErrors(result.codes ?? [])) toast.show(result.error)
        return
      }
      if (!stored) return
      if (editing || (moving && plan && !plan.charged)) {
        // Edição, ou mudança de dia antes de qualquer cobrança: a mesma conta fixa (com os valores marcados), sem encerrar.
        const { amountCents: _amount, ...patch } = input
        const result: Result<Recurrence> = await callApi(() => grao.recurrences.update(stored.id, patch as RecurrencePatch))
        if (result.ok) {
          toast.show(moving ? `“${stored.description}” agora cobra a partir de ${dateWords(input.startDate, today)}` : 'Conta fixa atualizada')
          await invalidateAll()
          onClose()
        } else if (!showErrors(result.codes ?? [])) toast.show(result.error)
        return
      }
      if (!plan) return
      let job = jobRef.current
      if (!job) job = jobRef.current = moveJob(stored.id, stored.description, lastDate, input, carriedSteps)
      else if (job.createdId === null) {
        // Ainda por criar: vale o que está no formulário agora.
        job.input = input
        job.steps = carriedSteps
      }
      await finishMove(job)
    } finally {
      if (!unmounted.current) setSaving(false)
    }
  }

  async function retry(): Promise<void> {
    const job = jobRef.current
    if (!job || saving) return
    setSaving(true)
    try {
      await finishMove(job)
    } finally {
      if (!unmounted.current) setSaving(false)
    }
  }

  // Fechou a gaveta no meio de "mudar o dia": o aviso diz como ficou e oferece completar (do passo que falta).
  // Com um passo ainda em andamento, quem avisa é ele mesmo ao terminar (nunca dois caminhos criando a nova).
  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
      const job = jobRef.current
      if (job && job.ended && !moveFinished(job) && !job.running) offerMoveRetry(job, toast, today)
    }
    // Só ao montar e desmontar.
  }, [])

  const error = (field: FieldKey) =>
    errors[field] ? (
      <p id={`${id}-${field}-erro`} className={styles.error} role="alert" data-field-error>
        {errors[field]}
      </p>
    ) : null
  const describedBy = (field: FieldKey) => (errors[field] ? `${id}-${field}-erro` : undefined)

  // O que a data da primeira cobrança faz ao salvar (antes de salvar, nunca um erro depois).
  const past = !editing && startValid && !tooOld ? chargesThrough({ unit, every: everyN, startDate: start, endDate: null }, start, addDays(today, -1)) : []
  const chargesToday = !editing && startValid && chargesThrough({ unit, every: everyN, startDate: start, endDate: null }, today, today).length > 0
  const how = (n: number) =>
    onCard ? (n === 1 ? ', na fatura da sua data' : ', cada um na fatura da sua data') : auto ? (n === 1 ? ', já pago' : ', já pagos') : n === 1 ? ', pendente para você confirmar' : ', pendentes para você confirmar'
  let startNote: ReactNode = null
  if (!editing) {
    if (!startValid) startNote = monthly ? 'Escolha o dia para ver quando é a primeira cobrança.' : null
    else if (tooOld) startNote = null
    else if (past.length > 0) {
      const n = past.length
      startNote = `Começa antes de hoje: ao salvar, ${n === 1 ? 'entra 1 lançamento de data passada' : `entram ${n} lançamentos de datas passadas`} (${datesSpan(past, today)})${how(n)}.${chargesToday ? ' A de hoje também entra.' : ''}`
    } else if (chargesToday) startNote = 'Primeira cobrança hoje: entra ao salvar.'
    else startNote = `Primeira cobrança em ${dateWords(start, today)}.`
  }

  const kindLocked = mode.kind !== 'new'
  const amountText = stored ? formatBRL(moveAmount ?? stored.currentAmountCents) : ''
  const modeLine = !startValid
    ? null
    : repeatText(onCard, onCard || auto, start, whenWords({ unit: editing && stored ? stored.unit : unit, every: editing && stored ? stored.every : everyN, startDate: start }))

  // O mês que a antiga ainda ia cobrar, com o dia novo já passado nele: as duas saídas, com o dinheiro dito.
  const earlier = choice?.earlier ?? null
  const earlierInvoice = invoiceFor.data?.options.find((o) => o.closeMonth === invoiceFor.data?.rule)
  // Na fatura já fechada ou paga, as mesmas palavras do formulário de lançamento.
  const earlierNote = earlierInvoice
    ? stateNote(invoiceViews?.find((v) => v.closeMonth === earlierInvoice.closeMonth), earlierInvoice.closingDate, today, false)
    : null
  const earlierHow = onCard
    ? `${earlierInvoice ? `na fatura que vence em ${dateWords(earlierInvoice.dueDate, today)}` : 'na fatura do cartão'}.${earlierNote ? ` ${earlierNote}` : ''}`
    : auto
      ? 'já paga.'
      : 'pendente para você confirmar.'
  const monthChoice =
    askMonth && earlier && stored && choice ? (
      <div className={styles.choices} role="radiogroup" aria-label={`Cobrança de ${MONTH.format(localDate(earlier))}`}>
        <button type="button" role="radio" aria-checked={catchUp} className={styles.choice} onClick={() => setCatchUp(true)}>
          <span className={styles.choiceTitle}>Cobrar {MONTH.format(localDate(earlier))} também</span>
          <span className={styles.choiceText}>
            Entra agora, com data de {dateWords(earlier, today)}: {formatBRL(catchUpPrice ?? amountOn(stored.amounts, earlier))}, {earlierHow}
          </span>
        </button>
        <button type="button" role="radio" aria-checked={!catchUp} className={styles.choice} onClick={() => setCatchUp(false)}>
          <span className={styles.choiceTitle}>Começar em {dateWords(choice.start, today)}</span>
          <span className={styles.choiceText}>{capital(MONTH.format(localDate(earlier)))} fica sem cobrança.</span>
        </button>
      </div>
    ) : null

  const carried = [
    ...carriedSteps.map((a) => `mantém a mudança de valor marcada para ${dateWords(a.fromDate, today)} (${formatBRL(a.amountCents)})`),
    ...(stored?.endDate ? [`termina, como a antiga, depois de ${dateWords(stored.endDate, today)}`] : [])
  ]
  const lastWords = lastDate === today ? 'hoje' : dateWords(lastDate, today)
  // A data escolhida à mão depois da proposta: os meses da antiga que ficam sem cobrança, ditos.
  const skippedMonths =
    plan?.charged && stored && picked !== null && startValid
      ? [
          ...new Set(
            chargesThrough(stored, addDays(lastDate, 1), addDays(start, -1))
              .map((d) => d.slice(0, 7))
              .filter((m) => m < start.slice(0, 7))
          )
        ].map((m) => MONTH.format(localDate(`${m}-01`)))
      : []
  const skippedText =
    skippedMonths.length === 0
      ? ''
      : ` ${capital(skippedMonths.length === 1 ? skippedMonths[0] : `${skippedMonths.slice(0, -1).join(', ')} e ${skippedMonths[skippedMonths.length - 1]}`)} ${
          skippedMonths.length === 1 ? 'fica' : 'ficam'
        } sem cobrança.`
  // A data atrasada sem pergunta: por que entra agora e, no cartão, em que fatura.
  const overdueWhy = overdueStart && !askMonth ? `, para ${MONTH.format(localDate(start))} não ficar sem cobrança` : ''
  const overdueCard = overdueStart && !askMonth && onCard ? ` Entra ${earlierHow}` : ''
  const shortNote = choice?.shortMonth ? ` (${MONTH.format(localDate(`${choice.shortMonth}-01`))} não tem dia ${day})` : ''

  const categoryField = kind === 'transferencia' ? null : (
    <div className={styles.field} data-field>
      <span className={styles.label} id={ids.category}>
        Categoria
      </span>
      <Picker
        labelledBy={ids.category}
        options={categoryChoices}
        value={categoryId}
        onChange={(v: number) => {
          setCategoryId(v)
          clear('categoria')
        }}
        placeholder="Escolha a categoria"
        searchable
        searchPlaceholder="Buscar categoria"
        invalid={!!errors.categoria}
        describedBy={describedBy('categoria')}
      />
      {error('categoria')}
    </div>
  )

  return (
    <form ref={formRef} id={ids.form} className={styles.form} onSubmit={submit} noValidate>
      {failure && jobRef.current && (
        <div className={styles.halfDone} role="alert">
          <p>{moveStateText(jobRef.current, failure, today)}</p>
          <Button variant="secondary" onClick={() => void retry()} disabled={saving}>
            {moveRetryLabel(jobRef.current)}
          </Button>
        </div>
      )}

      {!kindLocked && (
        <div className={styles.kind}>
          <Segmented options={KINDS} value={kind} onChange={changeKind} label="Tipo" />
        </div>
      )}

      {kindLocked ? (
        <div className={styles.field}>
          <span className={styles.label}>Valor</span>
          <p className={styles.fixed}>
            <span className={styles.amount}>{amountText}</span>
            <span className={styles.fixedHint}>para mudar, use “Mudar o valor”</span>
          </p>
        </div>
      ) : (
        <div className={styles.field}>
          <label className={styles.label} htmlFor={ids.amount}>
            Valor
          </label>
          <MoneyInput
            id={ids.amount}
            autoFocus
            valueCents={cents}
            onChange={(value, state) => {
              setCents(value)
              setAmountState(state)
              clear('valor')
            }}
          />
          {error('valor')}
        </div>
      )}

      <div className={styles.field}>
        <label className={styles.label} htmlFor={ids.description}>
          Descrição
        </label>
        <input
          id={ids.description}
          className={styles.text}
          type="text"
          autoComplete="off"
          autoFocus={kindLocked}
          placeholder={kind === 'receita' ? 'Ex.: Salário' : 'Ex.: Internet, streaming, academia'}
          value={description}
          aria-invalid={errors.nome ? true : undefined}
          aria-describedby={describedBy('nome')}
          onChange={(event) => {
            setDescription(event.target.value)
            clear('nome')
          }}
        />
        {error('nome')}
      </div>

      {editing && categoryField}

      {editing ? (
        <div className={styles.field}>
          <span className={styles.label}>Quando e onde</span>
          <p className={styles.fixedHint}>O dia e onde cobra mudam em “Mudar o dia ou onde cobra”.</p>
        </div>
      ) : (
        <>
          <WhereField
            labelId={ids.where}
            kind={kind}
            options={whereChoices}
            value={where}
            onChange={(value) => {
              setWhere(value)
              clear('conta')
            }}
            invalid={!!errors.conta}
            describedBy={describedBy('conta')}
            onGoCards={() => {}}
          >
            {error('conta')}
          </WhereField>

          {categoryField}

          <div className={styles.field}>
            <span className={styles.label}>Repete</span>
            <div className={styles.kind}>
              <Segmented
                options={FREQS}
                value={freq}
                onChange={(v) => {
                  setFreq(v as Freq)
                  setPicked(null)
                  clear('frequencia', 'dia', 'inicio')
                }}
                label="Repete"
              />
            </div>
            {freq === 'outra' && (
              <div className={styles.every} data-field>
                <label className={styles.everyLabel} htmlFor={ids.every}>
                  A cada
                </label>
                <input
                  id={ids.every}
                  className={`${styles.text} ${styles.everyInput}`}
                  type="text"
                  inputMode="numeric"
                  maxLength={2}
                  value={every}
                  aria-invalid={errors.frequencia ? true : undefined}
                  aria-describedby={describedBy('frequencia')}
                  onChange={(event) => {
                    setEvery(event.target.value.replace(/\D/g, ''))
                    clear('frequencia')
                  }}
                />
                <Segmented
                  options={CUSTOM_UNITS}
                  value={customUnit}
                  onChange={(v) => {
                    setCustomUnit(v as RecurrenceUnit)
                    setPicked(null)
                  }}
                  label="Unidade"
                />
                {error('frequencia')}
              </div>
            )}
          </div>

          {monthly && (
            <div className={styles.field}>
              <DayStepper
                id={ids.day}
                label="Dia da cobrança"
                value={dayText}
                invalid={!!errors.dia}
                describedBy={ids.startNote}
                onChange={(text) => {
                  setDayText(text)
                  setPicked(null)
                  clear('dia', 'inicio')
                }}
              >
                {error('dia')}
              </DayStepper>
              {!Number.isNaN(day) && day >= 29 && <p className={styles.hint}>Em meses mais curtos, cobra no último dia.</p>}
            </div>
          )}

          {monthChoice}

          <div className={styles.field}>
            <label className={styles.label} htmlFor={ids.start}>
              Primeira cobrança
            </label>
            <DateInput
              id={ids.start}
              value={start ?? ''}
              min={plan ? plan.floor : addDays(today, -RECURRENCE_BACKFILL_DAYS)}
              invalid={!!errors.inicio || tooOld || beforeFloor}
              describedBy={ids.startNote}
              onChange={(value) => {
                setPicked(value)
                if (monthly && isTxDate(value)) setDayText(String(Number(value.slice(8, 10))))
                clear('inicio', 'dia')
              }}
            />
            <div id={ids.startNote} aria-live="polite">
              {tooOld || errors.inicio || beforeFloor ? (
                <p className={styles.error} role="alert" data-field-error>
                  {beforeFloor && plan ? `A nova começa depois de ${dateWords(plan.lastDate, today)}` : FIELD_MESSAGES.inicio}
                </p>
              ) : (
                startNote && <p className={styles.hint}>{startNote}</p>
              )}
            </div>
          </div>
        </>
      )}

      {!onCard && (
        <div className={styles.field}>
          <Switch checked={auto} onChange={setAuto}>
            Lançar automaticamente
          </Switch>
          {modeLine && <p className={styles.hint}>{modeLine}</p>}
        </div>
      )}
      {onCard && modeLine && <p className={styles.hint}>{modeLine}</p>}

      {endsBefore && stored?.endDate && startValid && (
        <p className={styles.error} role="alert" data-field-error>
          Esta conta termina em {dateWords(stored.endDate, today)}, antes da primeira cobrança no novo dia. Se quer parar de cobrar, use
          Encerrar.
        </p>
      )}
      {errors.plano && !endsBefore && (
        <p className={styles.error} role="alert" data-field-error>
          {errors.plano}
        </p>
      )}

      {moving && stored && plan && startValid && !beforeFloor && !endsBefore && (
        <p className={styles.consequence} role="note">
          <Info size={16} strokeWidth={1.75} aria-hidden />
          <span>
            {plan.charged
              ? `Ao salvar, “${stored.description}” ${
                  choice?.keepUntil
                    ? `ainda faz a cobrança de ${dateWords(choice.keepUntil, today)}${shortNote} e depois é encerrada`
                    : `é encerrada: nada mais é cobrado por ela depois de ${lastWords}${plan.chargedToday ? ' (a de hoje já entrou e fica)' : ''}`
                }, e o que já foi lançado continua. Uma nova, com estes dados, ${
                  start < today
                    ? `começa com a cobrança de ${dateWords(start, today)}, que entra agora${overdueWhy}`
                    : `começa a cobrar em ${dateWords(start, today)}`
                }${choice?.shortMonth && !choice.keepUntil ? shortNote : ''}${carried.length > 0 ? ` e ${carried.join(' e ')}` : ''}.${overdueCard}${skippedText}`
              : `Ainda não houve cobrança: “${stored.description}” só muda, e a primeira passa a ser em ${dateWords(start, today)}.`}
          </span>
        </p>
      )}

      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={ids.form} disabled={saving || !accounts || !cards || !categories || endsBefore}>
            {mode.kind === 'new' ? 'Criar conta fixa' : 'Salvar'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}
