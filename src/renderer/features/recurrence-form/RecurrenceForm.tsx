import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import { addDays, addMonths, isTxDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { RecurrenceSummary, Result } from '@shared/api'
import type { AmountStep, Recurrence, RecurrenceInput, RecurrencePatch, RecurrenceUnit, TxKind } from '@shared/types'
import { amountOn } from '@core/recurrence'
import { BUSINESS_DAY_MAX, firstOnRule, LAST_BUSINESS_DAY, ruleWords } from '@core/businessDays'
import { RECURRENCE_BACKFILL_DAYS } from '@shared/limits'
import { validateRecurrence, type RecurrenceError } from '@shared/validate'
import { callApi, grao } from '../../api'
import { invalidateAll, useAccounts, useCards, useCategories, useInvoices, usePeople } from '../../queries'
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
import { accountOptions, categoryOptions, parseWhere, whereOptions, whereValue } from '../transaction-form/options'
import { repeatText } from '../transaction-form/RepeatField'
import { PersonField } from '../transaction-form/PersonField'
import { stateNote, useInvoiceChoices, WhereField } from '../transaction-form/WhereField'
import { movePlan, moveStart } from './movePlan'
import { lateChargeText, monthName, moveSentences, type LateHow } from './moveText'
import { chargesThrough, dateWords, datesSpan, firstChargeOn, parseDay, whenWords } from './recurrenceText'
import { isEnded } from './billInfo'
import { nthCharge, TERM_TIMES_MAX, termDates, termPreview, termTotal } from './term'
import { TermField, type TermKind } from './TermField'
import { useTakenAhead } from './useTerms'
import styles from './RecurrenceForm.module.css'
import { useAvailableBanks } from '../banks/useBanks'

/** O que o formulário faz: cria; edita nome, categoria e o lançar sozinho; ou muda o dia (ou onde cobra). */
export type RecurrenceFormMode =
  | { kind: 'new' }
  | { kind: 'edit'; stored: RecurrenceSummary }
  | { kind: 'move'; stored: RecurrenceSummary }

/** Erros mostrados junto de um campo (os da api e os daqui). O resto vira aviso. */
type FieldKey = 'valor' | 'nome' | 'conta' | 'destino' | 'categoria' | 'frequencia' | 'dia' | 'inicio' | 'plano' | 'prazo'

const FIELD_MESSAGES: Record<FieldKey, string> = {
  valor: 'Informe um valor',
  nome: 'Dê um nome (até 60 caracteres)',
  conta: 'Escolha a conta ou o cartão',
  destino: 'Escolha a conta de destino (diferente da origem)',
  categoria: 'Escolha uma categoria',
  frequencia: 'De 1 a 99',
  dia: 'Escolha um dia de 1 a 31',
  inicio: `Começa no máximo ${RECURRENCE_BACKFILL_DAYS} dias antes de hoje`,
  plano: 'A data final fica antes da primeira cobrança. Confira as datas antes de salvar.',
  prazo: `Escreva quantas vezes, de 1 a ${TERM_TIMES_MAX}`
}
const CARD_MESSAGE = 'Escolha um cartão ativo'
const UNREADABLE = 'Valor inválido'

/** Código da api (ou daqui) → campo do formulário. */
const FIELD_OF: Partial<Record<RecurrenceError | 'dia', FieldKey>> = {
  valor: 'valor', nome: 'nome', conta: 'conta', cartao: 'conta', destino: 'destino', categoria: 'categoria', frequencia: 'frequencia',
  'frequencia-paga': 'frequencia', inicio: 'inicio', dia: 'dia', fim: 'plano'
}

const KINDS = [
  { value: 'despesa', label: 'Despesa' },
  { value: 'receita', label: 'Receita' },
  { value: 'transferencia', label: 'Transferência' }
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
    day: `${id}-dia`, start: `${id}-inicio`, every: `${id}-cada`, startNote: `${id}-inicio-nota`, dest: `${id}-destino`
  }

  const storedFreq: Freq = !stored ? 'mes' : stored.every === 1 && stored.unit !== 'dia' ? stored.unit : 'outra'
  const [kind, setKind] = useState<TxKind>(stored?.kind ?? 'despesa')
  const [cents, setCents] = useState<number | null>(stored?.currentAmountCents ?? null)
  const [amountState, setAmountState] = useState<MoneyState>(stored ? 'ok' : 'vazio')
  const [description, setDescription] = useState(stored?.description ?? '')
  const [categoryId, setCategoryId] = useState<number | null>(stored?.categoryId ?? null)
  const [where, setWhere] = useState<string | null>(stored ? whereValue(stored) : null)
  /** Transferência: a conta que recebe. */
  const [destId, setDestId] = useState<number | null>(stored?.destAccountId ?? null)
  const [freq, setFreq] = useState<Freq>(storedFreq)
  const [every, setEvery] = useState(String(stored && storedFreq === 'outra' ? stored.every : 2))
  const [customUnit, setCustomUnit] = useState<RecurrenceUnit>(stored && storedFreq === 'outra' ? stored.unit : 'mes')
  const [dayText, setDayText] = useState(stored ? String(Number(stored.startDate.slice(8, 10))) : '')
  const [picked, setPicked] = useState<ISODate | null>(null)
  const [auto, setAuto] = useState(stored?.auto ?? false)
  // Mensal: no dia do mês (o padrão) ou num dia útil (o N-ésimo, ou o último).
  const [byBusiness, setByBusiness] = useState(stored?.businessDay != null)
  const [rule, setRule] = useState<number>(stored?.businessDay ?? 5)
  const [personId, setPersonId] = useState<number | null>(stored?.personId ?? null)
  const { data: people = [] } = usePeople()
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({})
  const [saving, setSaving] = useState(false)
  const [attempt, setAttempt] = useState(0)
  /** O mês que a antiga ainda ia cobrar, com o dia novo já passado: cobrar agora (padrão) ou começar no seguinte. */
  const [catchUp, setCatchUp] = useState(true)
  // "Até quando": a que já tem data final abre no número de vezes se o fim é uma cobrança dela; senão, na data.
  const [term, setTerm] = useState<{ kind: TermKind; times: string; until: ISODate | '' }>(() => {
    if (!stored?.endDate) return { kind: 'sem', times: '', until: '' }
    const dates = termDates(stored) ?? []
    return dates.length > 0 && dates.length <= TERM_TIMES_MAX && dates[dates.length - 1] === stored.endDate
      ? { kind: 'vezes', times: String(dates.length), until: stored.endDate }
      : { kind: 'data', times: '', until: stored.endDate }
  })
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

  // A primeira cobrança: escolhida à mão; ou, todo mês, a próxima no dia escolhido (ao mudar o dia de uma conta
  // mensal, no mês que a antiga ainda ia cobrar); nas outras frequências, a primeira depois de hoje (salvar não
  // cobra nada sem querer). A pergunta do mês e a regra dos meses curtos só valem com a antiga mensal também.
  const onBusinessDay = monthly && byBusiness && !editing
  const choice =
    !onBusinessDay && plan?.charged && plan.monthly && stored && monthly && everyN === 1 && !Number.isNaN(day)
      ? moveStart(stored, day, plan.floor)
      : null
  // A antiga encerra depois do que ainda vai cobrar: a de hoje, se já entrou, ou a do mês que a nova não pode cobrar.
  const lastDate = choice?.keepUntil ?? plan?.lastDate ?? today
  const derived: ISODate | null = onBusinessDay
    ? firstOnRule(plan ? plan.floor : today, Number.isNaN(everyN) ? 1 : everyN, rule)
    : monthly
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
  // Num dia útil, a data escolhida à mão vai para a primeira cobrança pela regra dali em diante (como a api grava).
  const start = editing
    ? (stored?.startDate ?? null)
    : picked !== null && onBusinessDay
      ? firstOnRule(picked, Number.isNaN(everyN) ? 1 : everyN, rule)
      : (picked ?? derived)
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
  // passa a valer de amanhã: nenhuma cobrança cai entre as duas datas, e a api só aceita valor novo depois de hoje
  // (`already`: a frase diz "já com o valor de", nunca "amanhã").
  const carried: (AmountStep & { already: boolean })[] = (() => {
    if (!moving || !stored || !startValid) return []
    const byDate = new Map<ISODate, AmountStep & { already: boolean }>()
    for (const a of [...stored.amounts].sort((x, y) => x.fromDate.localeCompare(y.fromDate))) {
      if (a.fromDate <= start) continue
      const already = a.fromDate <= today
      const fromDate = already ? addDays(today, 1) : a.fromDate
      byDate.set(fromDate, { fromDate, amountCents: a.amountCents, already })
    }
    return [...byDate.values()]
  })()
  const carriedSteps: AmountStep[] = carried.map(({ fromDate, amountCents }) => ({ fromDate, amountCents }))
  // "Até quando" (na nova e na edição de uma que ainda cobra): a data da última cobrança, contada pela agenda a
  // partir da primeira cobrança.
  const termShown = !moving && !(stored && isEnded(stored, today))
  const termSchedule =
    startValid && !Number.isNaN(editing && stored ? stored.every : everyN)
      ? {
          unit: editing && stored ? stored.unit : unit,
          every: editing && stored ? stored.every : everyN,
          startDate: start,
          businessDay: editing ? (stored?.businessDay ?? null) : onBusinessDay ? rule : null
        }
      : null
  const times = /^\d{1,3}$/.test(term.times) ? Number(term.times) : Number.NaN
  const timesOk = Number.isInteger(times) && times >= 1 && times <= TERM_TIMES_MAX
  const termEnd: ISODate | null =
    term.kind === 'vezes'
      ? termSchedule && timesOk
        ? nthCharge(termSchedule, times)
        : null
      : term.kind === 'data' && term.until !== '' && isTxDate(term.until)
        ? term.until
        : null
  // As datas do prazo, contadas uma vez por agenda e fim (um prazo diário longo tem milhares).
  const termUnit = termSchedule?.unit
  const termEvery = termSchedule?.every
  const termStart = termSchedule?.startDate
  const termList = useMemo(
    () =>
      termUnit && termEvery && termStart && termEnd && termEnd >= termStart
        ? chargesThrough({ unit: termUnit, every: termEvery, startDate: termStart, endDate: termEnd }, termStart, termEnd)
        : [],
    [termUnit, termEvery, termStart, termEnd]
  )
  const untilBefore = term.kind === 'data' && !!termSchedule && !!termEnd && termEnd < termSchedule.startDate
  /** O que não deixa salvar o prazo, numa frase; `null` se está certo. */
  const termProblem: string | null = (() => {
    if (!termShown || term.kind === 'sem') return null
    if (term.kind === 'vezes' && !timesOk) return FIELD_MESSAGES.prazo
    if (term.kind === 'vezes' && termSchedule && !termEnd) return 'Assim passa do ano 2999: escolha menos vezes.'
    if (term.kind === 'data' && !termEnd) return 'Escolha a data da última cobrança.'
    if (untilBefore && start) return `A data final fica antes da primeira cobrança (${dateWords(start, today)}). Escolha uma data depois dela.`
    // Na edição, a data final nova vale de ontem em diante (a regra de Encerrar).
    if (editing && termEnd && termEnd !== stored?.endDate && termEnd < addDays(today, -1)) {
      return term.kind === 'vezes'
        ? `A ${times}ª cobrança foi em ${dateWords(termEnd, today)}, que já passou. Para parar de cobrar agora, use Encerrar.`
        : 'Essa data já passou. Para parar de cobrar agora, use Encerrar.'
    }
    return null
  })()
  const termMoney = termList.length === 0 ? null : editing && stored ? termTotal(stored.amounts, termList) : cents !== null ? cents * termList.length : null

  // Mudar o dia de uma conta com prazo (o fim é uma cobrança dela): a nova faz o NÚMERO de cobranças que ainda vão
  // entrar, contadas na agenda nova; a data final da antiga não serve (o dia 10 → 20 com fim em 10 de março perderia
  // a de março). As que já têm lançamento (pagas antes do dia, em qualquer data) ficam com a antiga e não contam.
  // Um limite de data (Encerrar, ou "Até uma data" fora do dia de cobrança) continua sendo data: a nova o herda.
  // `moveLeft`: quantas faltam; `moveEnd`: a última delas no dia novo.
  const oldTerm = moving && stored && plan ? termDates(stored) : null
  const { taken, failed: takenFailed } = useTakenAhead(oldTerm ? (stored ?? null) : null, today)
  const termLoading = !!oldTerm && !taken
  const moveLeft =
    oldTerm && plan && taken ? oldTerm.filter((d) => (!plan.charged || d > lastDate) && !taken.has(d)).length : null
  const moveSchedule = moving && startValid && !Number.isNaN(everyN) ? { unit, every: everyN, startDate: start } : null
  const moveEnd = moveLeft && moveSchedule ? nthCharge(moveSchedule, moveLeft) : null
  // A data final que a nova recebe: a última que falta. Com cobrança feita, nunca antes do dia seguinte à última da
  // antiga (a api só aceita fim de ontem em diante): uma cobrança atrasada que entra agora e é a única que falta
  // termina ali, e qualquer data até a cobrança seguinte faz o mesmo (`moveKeepOk` confere).
  const afterOld = addDays(lastDate, 1)
  const moveKeepEnd = moveEnd && plan ? (plan.charged && moveEnd < afterOld ? afterOld : moveEnd) : null
  const moveKeepOk =
    !moveKeepEnd || !moveSchedule || chargesThrough({ ...moveSchedule, endDate: moveKeepEnd }, start ?? '', moveKeepEnd).length === moveLeft
  // A nova herda a data final da antiga (a api), e recusa começar depois dela. Com prazo, a nova começa até a última
  // cobrança da antiga (para cobrar depois, mais vezes em Editar); nada sobra para a nova (a última fica com a
  // antiga), ou o prazo não dá para levar: não salva. Com limite de data, a regra de sempre.
  const startsAfterEnd = moving && !!stored?.endDate && startValid && stored.endDate < start
  const termBlocked = moving && moveLeft !== null && startValid && (moveLeft === 0 || !moveEnd || !moveKeepOk)
  const endsBefore = startsAfterEnd || termBlocked
  const invoiceCard = catchUpDate && parsed?.cardId != null ? parsed.cardId : null
  const invoiceFor = useInvoiceChoices(invoiceCard, catchUpDate ?? today)
  const { data: invoiceViews } = useInvoices(invoiceCard)

  const banks = useAvailableBanks()
  const whereChoices = useMemo(
    () =>
      whereOptions(accounts ?? [], kind === 'receita' ? [] : (cards ?? []), kind, {
        accountId: stored?.accountId ?? null,
        cardId: stored?.cardId ?? null
      }, banks),
    [accounts, cards, kind, stored, banks]
  )
  // Para a conta: contas ativas (a guardada fica, mesmo arquivada), menos a de origem.
  const destChoices = useMemo(
    () => accountOptions(accounts ?? [], [stored?.destAccountId], banks).filter((o) => o.value !== parsed?.accountId),
    [accounts, stored, parsed?.accountId, banks]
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
      // A data final é a do "Até quando" (quando o campo está na tela); senão, a que vem da conta guardada.
      const field = code === 'prazo' || (code === 'fim' && termShown) ? 'prazo' : FIELD_OF[code as RecurrenceError]
      // Nenhum código fica sem lugar: o que não tem campo próprio aparece junto do que salvar vai fazer.
      if (!field) messages.plano ??= 'Não dá para salvar assim: confira a conta, a categoria e as datas.'
      else if (field === 'prazo') messages.prazo = termProblem ?? (code === 'fim' ? FIELD_MESSAGES.plano : FIELD_MESSAGES.prazo)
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
    clear('categoria', 'conta', 'destino')
    if (k !== 'transferencia') setDestId(null)
    // Receita e transferência são de uma conta: do cartão, volta para a primeira conta ativa.
    if (k !== 'despesa' && onCard) {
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
      destAccountId: transfer ? destId : null,
      categoryId: transfer ? null : categoryId,
      description: description.trim(),
      notes: stored?.notes ?? '',
      unit: editing && stored ? stored.unit : unit,
      every: editing && stored ? stored.every : everyN,
      startDate: start ?? '',
      // A nova e a edição: o "Até quando" (a encerrada guarda a que tem). Mudar o dia: a última das cobranças que
      // faltam, no dia novo (o pedido de mudar o dia não leva data final: ver `submit`).
      endDate: termShown ? termEnd : moving && moveKeepEnd ? moveKeepEnd : (stored?.endDate ?? null),
      // No cartão a cobrança entra sempre sozinha na fatura.
      auto: onCard || auto,
      amountCents: moveAmount ?? cents ?? 0,
      // Dia útil: só quando escolhido (ou, ao mudar o dia de uma que tinha, para tirar).
      ...(onBusinessDay ? { businessDay: rule } : moving && stored?.businessDay != null ? { businessDay: null } : {}),
      // Sem pessoas cadastradas o campo nem aparece, e não vai nada.
      ...(transfer || people.length === 0 ? {} : { personId: people.some((p) => p.id === personId) ? personId : null })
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
    if (!editing && monthly && !onBusinessDay && Number.isNaN(day)) codes.push('dia')
    if (!editing && Number.isNaN(everyN)) codes.push('frequencia')
    if (beforeFloor) codes.push('inicio')
    if (termProblem) codes.push('prazo')
    if (endsBefore && !codes.includes('fim')) codes.push('fim')
    return codes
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
      // Encerrar a antiga, criar a nova e passar as mudanças de valor: um pedido só, tudo ou nada. A nova herda a
      // data final da antiga; numa conta com prazo, a que conta é a das cobranças que faltam no dia novo
      // (`moveKeepEnd`). Se a herdada já dá o mesmo número, nada mais; senão, a nova recebe a data certa logo depois.
      const { endDate: _end, ...newBill } = input
      const oldEnd = stored.endDate
      const fixEnd =
        oldTerm && oldEnd !== null && moveKeepEnd !== null && moveSchedule && start
          ? chargesThrough({ ...moveSchedule, endDate: oldEnd }, start, oldEnd).length !== moveLeft
          : false
      const result = await callApi(() => grao.recurrences.move(stored.id, { lastDate, input: newBill, steps: carriedSteps }))
      if (result.ok) {
        const moved = `“${stored.description}” agora cobra a partir de ${dateWords(input.startDate, today)}`
        if (fixEnd && moveKeepEnd) {
          const fixed = await callApi(() => grao.recurrences.end(result.value.id, moveKeepEnd))
          if (!fixed.ok) {
            // A mudança ficou; só o fim não: dito com todas as letras, e onde acertar.
            toast.show(
              `${moved}, mas não deu para acertar quando ela termina: ficou para ${dateWords(oldEnd!, today)}. Para acertar, abra a conta fixa e use Editar.`
            )
            await invalidateAll()
            onClose()
            return
          }
        }
        toast.show(moved)
        await invalidateAll()
        onClose()
        return
      }
      if (result.codes?.includes('encerrada')) {
        // Já foi mudada por outro caminho (um envio repetido): a lista se atualiza e a gaveta fecha.
        toast.show(result.error)
        await invalidateAll()
        onClose()
      } else if (!showErrors(result.codes ?? [])) toast.show(result.error)
    } finally {
      setSaving(false)
    }
  }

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
  // Na fatura já fechada ou paga, as mesmas palavras do formulário de lançamento (para "esta cobrança").
  const earlierNote = earlierInvoice
    ? stateNote(invoiceViews?.find((v) => v.closeMonth === earlierInvoice.closeMonth), earlierInvoice.closingDate, today, 'cobrança')
    : null
  const lateHow: LateHow = onCard
    ? { kind: 'cartao', dueDate: earlierInvoice?.dueDate ?? null, note: earlierNote }
    : auto
      ? { kind: 'paga' }
      : { kind: 'pendente' }
  const monthChoice =
    askMonth && earlier && stored && choice ? (
      <div className={styles.choices} role="radiogroup" aria-label={`Cobrança de ${monthName(earlier.slice(0, 7))}`}>
        <button type="button" role="radio" aria-checked={catchUp} className={styles.choice} onClick={() => setCatchUp(true)}>
          <span className={styles.choiceTitle}>Cobrar {monthName(earlier.slice(0, 7))} também</span>
          <span className={styles.choiceText}>
            {lateChargeText(catchUpPrice ?? amountOn(stored.amounts, earlier), earlier, lateHow, today)}
          </span>
        </button>
        <button type="button" role="radio" aria-checked={!catchUp} className={styles.choice} onClick={() => setCatchUp(false)}>
          <span className={styles.choiceTitle}>Começar em {dateWords(choice.start, today)}</span>
          <span className={styles.choiceText}>{capital(monthName(earlier.slice(0, 7)))} fica sem cobrança.</span>
        </button>
      </div>
    ) : null

  // A data escolhida à mão depois da proposta: os meses da antiga que ficam sem cobrança, ditos.
  const skippedMonths =
    plan?.charged && stored && picked !== null && startValid
      ? [
          ...new Set(
            chargesThrough(stored, addDays(lastDate, 1), addDays(start, -1))
              .map((d) => d.slice(0, 7))
              .filter((m) => m < start.slice(0, 7))
          )
        ]
      : []
  // A data escolhida à mão que cobraria duas vezes um mês já cobrado pela antiga (as duas mensais).
  const doubleMonth = (() => {
    if (!plan?.charged || !plan.monthly || !stored || picked === null || !startValid || !monthly || everyN !== 1) return null
    const monthEnd = addDays(addMonths(`${lastDate.slice(0, 7)}-01`, 1), -1)
    const oldDates = chargesThrough(stored, `${start.slice(0, 7)}-01` > stored.startDate ? `${start.slice(0, 7)}-01` : stored.startDate, lastDate)
    const newDates = chargesThrough({ unit, every: everyN, startDate: start, endDate: null }, start, monthEnd)
    for (const newDate of newDates) {
      const oldDate = oldDates.find((d) => d.slice(0, 7) === newDate.slice(0, 7))
      if (oldDate) return { month: newDate.slice(0, 7), oldDate, newDate }
    }
    return null
  })()
  const sentences =
    moving && stored && plan && startValid
      ? moveSentences({
          name: stored.description,
          today,
          charged: plan.charged,
          start,
          simple: plan.charged && !plan.monthly,
          lastDate,
          chargedToday: plan.chargedToday,
          keepUntil: choice?.keepUntil ?? null,
          shortMonth: choice?.shortMonth
            ? { month: choice.shortMonth, day, paused: stored.state !== 'ativa' || stored.attention }
            : null,
          // A data atrasada entra agora: escolhida na pergunta do mês, ou proposta sem pergunta (aí, diz por quê).
          late: start < today && (catchingUp || overdueStart) ? { how: lateHow, why: overdueStart && !askMonth ? monthName(start.slice(0, 7)) : null } : null,
          steps: carried,
          term: moveLeft && moveEnd ? { left: moveLeft, last: moveEnd } : null,
          endDate: oldTerm ? null : stored.endDate,
          skippedMonths,
          doubleMonth
        })
      : []

  const personField =
    kind === 'transferencia' || people.length === 0 ? null : (
      <PersonField people={people} value={personId} onChange={setPersonId} payment={kind === 'receita' && !onCard} />
    )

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
          placeholder={kind === 'receita' ? 'Ex.: Salário' : kind === 'transferencia' ? 'Ex.: Guardar para a reserva' : 'Ex.: Internet, streaming, academia'}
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
      {editing && personField}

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
              if (parseWhere(value)?.accountId === destId) setDestId(null)
              clear('conta', 'destino')
            }}
            invalid={!!errors.conta}
            describedBy={describedBy('conta')}
          >
            {error('conta')}
          </WhereField>

          {kind === 'transferencia' && (
            <div className={styles.field} data-field>
              <span className={styles.label} id={ids.dest}>
                Para a conta
              </span>
              <Picker
                labelledBy={ids.dest}
                options={destChoices}
                value={destId}
                onChange={(v: number) => {
                  setDestId(v)
                  clear('destino')
                }}
                placeholder="Escolha a conta de destino"
                invalid={!!errors.destino}
                describedBy={describedBy('destino')}
                empty="Crie outra conta para transferir"
              />
              {error('destino')}
            </div>
          )}

          {categoryField}
          {personField}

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
              <span className={styles.label}>Cobra</span>
              <div className={styles.kind}>
                <Segmented
                  options={[
                    { value: 'dia', label: 'Num dia do mês' },
                    { value: 'util', label: 'Num dia útil' }
                  ]}
                  value={byBusiness ? 'util' : 'dia'}
                  onChange={(v) => {
                    setByBusiness(v === 'util')
                    setPicked(null)
                    clear('dia', 'inicio')
                  }}
                  label="Cobra"
                />
              </div>
            </div>
          )}

          {monthly && byBusiness && (
            <div className={styles.field}>
              <label className={styles.label} htmlFor={`${ids.day}-util`}>
                Dia útil
              </label>
              <select
                id={`${ids.day}-util`}
                className={styles.text}
                value={rule}
                onChange={(event) => {
                  setRule(Number(event.target.value))
                  setPicked(null)
                  clear('inicio')
                }}
              >
                {Array.from({ length: BUSINESS_DAY_MAX }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {ruleWords(n)}
                  </option>
                ))}
                <option value={LAST_BUSINESS_DAY}>{ruleWords(LAST_BUSINESS_DAY)}</option>
              </select>
              <p className={styles.hint}>Segunda a sexta, sem os feriados bancários (Carnaval, Sexta-feira Santa, Corpus Christi…).</p>
            </div>
          )}

          {monthly && !byBusiness && (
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

      {termShown && (
        <TermField
          id={id}
          kind={term.kind}
          onKind={(kind) => {
            // A data já escolhida fica; ao trocar para a data, ela começa na última cobrança do número de vezes.
            setTerm((t) => ({ ...t, kind, until: kind === 'data' && t.until === '' && termEnd ? termEnd : t.until }))
            clear('prazo')
          }}
          times={term.times}
          onTimes={(text) => {
            setTerm((t) => ({ ...t, times: text }))
            clear('prazo')
          }}
          until={term.until}
          onUntil={(date) => {
            setTerm((t) => ({ ...t, until: date }))
            clear('prazo')
          }}
          min={start === null ? undefined : editing && start < addDays(today, -1) ? addDays(today, -1) : start}
          invalid={!!errors.prazo || untilBefore}
          error={
            errors.prazo || untilBefore ? (
              <p id={`${id}-prazo-erro`} className={styles.error} role="alert" data-field-error>
                {untilBefore ? termProblem : errors.prazo}
              </p>
            ) : null
          }
          preview={termList.length > 0 ? termPreview(termList, termMoney, today, editing ? 'no total (desde a 1ª)' : 'no total') : null}
          note={editing && stored ? `Contando desde a 1ª cobrança, em ${dateWords(stored.startDate, today)}.` : null}
        />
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
          {!oldTerm
            ? `Esta conta termina em ${dateWords(stored.endDate, today)}, antes da primeira cobrança no novo dia. Se quer parar de cobrar, use Encerrar.`
            : moveLeft === 0
              ? `“${stored.description}” não tem mais cobranças depois de ${dateWords(lastDate, today)}: não sobra nenhuma para o novo dia. Se quer parar de cobrar, use Encerrar.`
              : startsAfterEnd && picked === null
                ? // A primeira cobrança foi o formulário que achou (o mês não tem o dia, por exemplo): diz por quê.
                  `A última cobrança desta conta é em ${dateWords(stored.endDate, today)}, antes ${
                    monthly ? `do primeiro dia ${day} possível` : 'da primeira cobrança possível no novo dia'
                  } (${dateWords(start, today)}). Para cobrar mais vezes, use Editar.`
                : startsAfterEnd
                ? `A última cobrança desta conta é em ${dateWords(stored.endDate, today)}: a nova tem de começar até lá. Para cobrar mais vezes, use Editar.`
                : `Não dá para levar as ${moveLeft} cobranças que faltam para o novo dia. Se quer parar de cobrar, use Encerrar.`}
        </p>
      )}
      {takenFailed && (
        <p className={styles.error} role="alert">
          Não deu para conferir as cobranças já pagas. Feche e abra de novo.
        </p>
      )}
      {errors.plano && !endsBefore && (
        <p className={styles.error} role="alert" data-field-error>
          {errors.plano}
        </p>
      )}

      {sentences.length > 0 && !beforeFloor && !endsBefore && (
        <p className={styles.consequence} role="note">
          <Info size={16} strokeWidth={1.75} aria-hidden />
          <span>{sentences.join(' ')}</span>
        </p>
      )}

      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={ids.form} disabled={saving || !accounts || !cards || !categories || endsBefore || termLoading}>
            {mode.kind === 'new' ? 'Criar conta fixa' : 'Salvar'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}
