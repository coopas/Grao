import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import { addDays, isTxDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { RecurrenceSummary, Result } from '@shared/api'
import type { Recurrence, RecurrenceInput, RecurrencePatch, RecurrenceUnit, TxKind } from '@shared/types'
import { RECURRENCE_BACKFILL_DAYS } from '@shared/limits'
import { validateRecurrence, type RecurrenceError } from '@shared/validate'
import { callApi, grao } from '../../api'
import { invalidateAll, useAccounts, useCards, useCategories } from '../../queries'
import { useToday } from '../../today'
import { Button } from '../../ui/Button'
import { DialogFooter } from '../../ui/DialogFooter'
import { useFocusFirstError } from '../../ui/focusFirstError'
import { MoneyInput, type MoneyState } from '../../ui/MoneyInput'
import { Picker } from '../../ui/Picker'
import { Segmented } from '../../ui/Segmented'
import { useToast } from '../../ui/Toast'
import { DayStepper } from '../card-form/CardForm'
import { categoryOptions, parseWhere, whereOptions, whereValue } from '../transaction-form/options'
import { repeatText } from '../transaction-form/RepeatField'
import { WhereField } from '../transaction-form/WhereField'
import { chargesThrough, dateWords, datesSpan, firstChargeOn, parseDay } from './recurrenceText'
import styles from './RecurrenceForm.module.css'

/** O que o formulário faz: cria; edita nome, categoria e o lançar sozinho; ou muda o dia (ou onde cobra). */
export type RecurrenceFormMode =
  | { kind: 'new' }
  | { kind: 'edit'; stored: RecurrenceSummary }
  | { kind: 'move'; stored: RecurrenceSummary }

/** Erros mostrados junto de um campo (os da api e os daqui). O resto vira aviso. */
type FieldKey = 'valor' | 'nome' | 'conta' | 'categoria' | 'frequencia' | 'dia' | 'inicio'

const FIELD_MESSAGES: Record<FieldKey, string> = {
  valor: 'Informe um valor',
  nome: 'Dê um nome (até 60 caracteres)',
  conta: 'Escolha a conta ou o cartão',
  categoria: 'Escolha uma categoria',
  frequencia: 'De 1 a 99',
  dia: 'Escolha um dia de 1 a 31',
  inicio: `Começa no máximo ${RECURRENCE_BACKFILL_DAYS} dias antes de hoje`
}
const CARD_MESSAGE = 'Escolha um cartão ativo'
const UNREADABLE = 'Valor inválido'

/** Código da api (ou daqui) → campo do formulário. */
const FIELD_OF: Partial<Record<RecurrenceError | 'dia', FieldKey>> = {
  valor: 'valor', nome: 'nome', conta: 'conta', cartao: 'conta', categoria: 'categoria', frequencia: 'frequencia',
  'frequencia-paga': 'frequencia', inicio: 'inicio', dia: 'dia'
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

const firstOfMonth = (d: ISODate): ISODate => `${d.slice(0, 7)}-01`
const maxDate = (a: ISODate, b: ISODate): ISODate => (a > b ? a : b)

/**
 * "Mudar o dia ou onde cobra": a antiga para de cobrar em `lastDate` (o que já foi feito, ou ontem) e a nova
 * começa depois dela. Sem nenhuma cobrança feita ainda, a mesma conta fixa só muda (sem encerrar).
 */
export function movePlan(r: RecurrenceSummary, today: ISODate) {
  const yesterday = addDays(today, -1)
  const charged = r.generatedThrough !== null && r.generatedThrough >= r.startDate
  const cursor = r.generatedThrough === null ? yesterday : r.generatedThrough > today ? today : r.generatedThrough
  // Ontem, a não ser que hoje seja dia de cobrança e ela já tenha entrado (aí a de hoje fica com a antiga).
  const chargedToday = charged && cursor >= today && chargesThrough(r, today, today).length > 0
  const lastDate = chargedToday ? today : yesterday
  const done = charged ? chargesThrough(r, r.startDate, lastDate) : []
  const floor = charged ? addDays(lastDate, 1) : today
  return { charged, lastDate, lastCharge: done.length > 0 ? done[done.length - 1] : null, floor }
}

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
  /** "Mudar o dia": a antiga já foi encerrada e a nova ainda não existe (o que fazer ao tentar de novo). */
  const [halfDone, setHalfDone] = useState<{ input: RecurrenceInput; error: string } | null>(null)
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

  // A primeira cobrança: escolhida à mão, ou a próxima no dia escolhido (todo mês), ou hoje.
  const anchor = plan ? maxDate(plan.floor, firstOfMonth(stored?.nextDate ?? plan.floor)) : today
  const derived: ISODate | null = monthly
    ? Number.isNaN(day)
      ? null
      : firstChargeOn(day, anchor)
    : plan
      ? stored?.nextDate && stored.nextDate >= plan.floor
        ? stored.nextDate
        : plan.floor
      : today
  const start = editing ? (stored?.startDate ?? null) : (picked ?? derived)
  const startValid = start !== null && isTxDate(start)
  const tooOld = startValid && start < addDays(today, -RECURRENCE_BACKFILL_DAYS)
  const beforeFloor = !!plan && startValid && start < plan.floor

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
      if (!field) continue
      messages[field] = code === 'cartao' ? CARD_MESSAGE : FIELD_MESSAGES[field]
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
      endDate: editing && stored ? stored.endDate : null,
      // No cartão a cobrança entra sempre sozinha na fatura.
      auto: onCard || auto,
      amountCents: cents ?? 0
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
    return codes
  }

  /** Cria a nova (depois de encerrar a antiga, em "mudar o dia"); falhou: diz como ficou e deixa tentar de novo. */
  async function createNew(input: RecurrenceInput, afterEnd: boolean): Promise<void> {
    const result = await callApi(() => grao.recurrences.create(input))
    if (result.ok) {
      setHalfDone(null)
      toast.show(afterEnd && stored ? `“${stored.description}” agora cobra a partir de ${dateWords(input.startDate, today)}` : 'Conta fixa criada')
      await invalidateAll()
      onClose()
      return
    }
    if (afterEnd) {
      setHalfDone({ input, error: result.error })
      await invalidateAll()
    }
    if (!showErrors(result.codes ?? []) && !afterEnd) toast.show(result.error)
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving || !accounts || !cards || !categories) return
    const input = build()
    if (showErrors(localErrors(input))) return
    setSaving(true)
    try {
      if (halfDone) return await createNew(input, true)
      if (mode.kind === 'new') return await createNew(input, false)
      if (!stored) return
      if (editing || (moving && plan && !plan.charged)) {
        // Edição, ou mudança de dia antes de qualquer cobrança: a mesma conta fixa, sem encerrar.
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
      const ended = await callApi(() => grao.recurrences.end(stored.id, plan.lastDate))
      if (!ended.ok) {
        // Nada mudou: a antiga continua como estava.
        if (!showErrors(ended.codes ?? [])) toast.show(ended.error)
        return
      }
      await createNew(input, true)
    } finally {
      setSaving(false)
    }
  }

  async function retry(): Promise<void> {
    if (!halfDone || saving) return
    setSaving(true)
    try {
      await createNew(halfDone.input, true)
    } finally {
      setSaving(false)
    }
  }

  // Fechou a gaveta com a antiga encerrada e a nova por criar: o aviso diz como ficou e oferece completar.
  const pending = useRef<typeof halfDone>(null)
  pending.current = halfDone
  useEffect(
    () => () => {
      const left = pending.current
      if (!left || !stored) return
      toast.show(`“${stored.description}” foi encerrada e a nova não foi criada`, {
        label: 'Criar a nova',
        run() {
          void (async () => {
            const again = await callApi(() => grao.recurrences.create(left.input))
            toast.show(again.ok ? `“${stored.description}” agora cobra a partir de ${dateWords(left.input.startDate, today)}` : again.error)
            await invalidateAll()
          })()
        }
      })
    },
    // Só ao desmontar.
    []
  )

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
  const how = onCard ? ', cada um na fatura da sua data' : auto ? ', já pagos' : ', pendentes para você confirmar'
  let startNote: ReactNode = null
  if (!editing) {
    if (!startValid) startNote = monthly ? 'Escolha o dia para ver quando é a primeira cobrança.' : null
    else if (tooOld) startNote = null
    else if (past.length > 0) {
      const n = past.length
      startNote = `Começa antes de hoje: ao salvar, ${n === 1 ? 'entra 1 lançamento de data passada' : `entram ${n} lançamentos de datas passadas`} (${datesSpan(past, today)})${how}.${chargesToday ? ' A de hoje também entra.' : ''}`
    } else if (chargesToday) startNote = 'Primeira cobrança hoje: entra ao salvar.'
    else startNote = `Primeira cobrança em ${dateWords(start, today)}.`
  }

  const kindLocked = mode.kind !== 'new'
  const amountText = stored ? formatBRL(stored.currentAmountCents) : ''
  const modeLine = !startValid
    ? null
    : monthly && everyN === 1
      ? repeatText(onCard, onCard || auto, start)
      : onCard
        ? 'Cada cobrança entra sozinha na fatura.'
        : auto
          ? 'Cada cobrança entra como paga no dia, sem pedir confirmação.'
          : 'Cada cobrança aparece como pendente no dia para você confirmar.'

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
      {halfDone && stored && plan && (
        <div className={styles.halfDone} role="alert">
          <p>
            “{stored.description}” já foi encerrada
            {plan.lastCharge ? ` (a última cobrança foi a de ${dateWords(plan.lastCharge, today)})` : ''}, mas a nova ainda não foi
            criada: {halfDone.error} Até criar a nova, nada é cobrado.
          </p>
          <Button variant="secondary" onClick={() => void retry()} disabled={saving}>
            Criar a nova agora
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

      {moving && stored && plan && startValid && !beforeFloor && (
        <p className={styles.consequence} role="note">
          <Info size={16} strokeWidth={1.75} aria-hidden />
          <span>
            {plan.charged
              ? `Ao salvar, “${stored.description}” é encerrada: ${
                  plan.lastCharge ? `a última cobrança dela foi a de ${dateWords(plan.lastCharge, today)}` : 'ela ainda não tinha cobrado nada'
                }, e o que já foi lançado continua. Uma nova, com estes dados, começa a cobrar em ${dateWords(start, today)}.`
              : `Ainda não houve cobrança: “${stored.description}” só muda, e a primeira passa a ser em ${dateWords(start, today)}.`}
          </span>
        </p>
      )}

      <DialogFooter>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={ids.form} disabled={saving || !accounts || !cards || !categories}>
            {mode.kind === 'new' ? 'Criar conta fixa' : 'Salvar'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}

/** Interruptor de ligar e desligar (o mesmo jeito do "Repetir todo mês"). */
export function Switch({ checked, onChange, children }: { checked: boolean; onChange(v: boolean): void; children: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className={styles.switch} onClick={() => onChange(!checked)}>
      <span className={styles.track} aria-hidden>
        <span className={styles.thumb} />
      </span>
      {children}
    </button>
  )
}

interface DateInputProps {
  id: string
  value: ISODate
  onChange(value: ISODate): void
  min?: ISODate
  invalid?: boolean
  describedBy?: string
}

/** Campo de data do sistema (dd/mm/aaaa), sem atalhos: as datas daqui quase sempre estão no futuro. */
export function DateInput({ id, value, onChange, min, invalid, describedBy }: DateInputProps) {
  return (
    <div className={styles.dateBox} data-invalid={invalid || undefined}>
      <input
        id={id}
        type="date"
        className={styles.dateInput}
        value={value}
        min={min}
        max="2999-12-31"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}
